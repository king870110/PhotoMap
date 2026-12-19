import exifr from "exifr"
import type { ParseProgress, PhotoRecord, SkippedFile } from "../types/photo"
import { isValidCoord } from "./geo"

const SUPPORTED_EXTENSIONS = new Set([
	".jpg",
	".jpeg",
	".png",
	".webp",
	".heic",
	".heif",
	".tif",
	".tiff",
	".gif",
	".bmp",
	".avif",
])

const MAX_THUMBNAIL_PX = 256
const THUMBNAIL_QUALITY = 0.6

export interface ParseBatchResult {
	photos: PhotoRecord[]
	skipped: SkippedFile[]
	duplicateCount: number
}

function getExtension(filename: string): string {
	const dot = filename.lastIndexOf(".")
	if (dot < 0) return ""
	return filename.slice(dot).toLowerCase()
}

const relativePathOverrides = new WeakMap<File, string>()

/** Remembers a folder-relative path when the browser will not let us set webkitRelativePath. */
export function assignRelativePath(file: File, relativePath: string): void {
	relativePathOverrides.set(file, relativePath)
	try {
		Object.defineProperty(file, "webkitRelativePath", {
			value: relativePath,
			configurable: true,
		})
	} catch {
		// WeakMap above is the source of truth in that case.
	}
}

export function fileRelativePath(file: File): string {
	return (
		relativePathOverrides.get(file) ||
		(file as File & { webkitRelativePath?: string }).webkitRelativePath ||
		file.name
	)
}

export function buildFileId(file: File): string {
	const rel = fileRelativePath(file)
	return `${rel || file.name}::${file.size}::${file.lastModified}`
}

export function isSupportedImageName(filename: string): boolean {
	return SUPPORTED_EXTENSIONS.has(getExtension(filename))
}

function isSupportedImageFile(file: File): boolean {
	if (isSupportedImageName(file.name)) return true
	if (file.type && file.type.startsWith("image/")) return true
	return false
}

function parseExifDate(value: unknown): number | null {
	if (value instanceof Date && !Number.isNaN(value.getTime())) {
		return value.getTime()
	}
	if (typeof value === "string") {
		const trimmed = value.trim()
		if (!trimmed) return null
		// Handle standard EXIF format: "YYYY:MM:DD HH:mm:ss"
		const match = trimmed.match(
			/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/,
		)
		if (match) {
			const [, y, m, d, hh, mm, ss] = match
			const date = new Date(
				Number(y),
				Number(m) - 1,
				Number(d),
				Number(hh),
				Number(mm),
				Number(ss),
			)
			if (!Number.isNaN(date.getTime())) return date.getTime()
		}
		const parsed = Date.parse(trimmed)
		if (!Number.isNaN(parsed)) return parsed
	}
	return null
}

interface ThumbnailResult {
	dataUrl: string | null
	width?: number
	height?: number
	decoded: boolean
}

async function generateThumbnail(file: File): Promise<ThumbnailResult> {
	// Fast path: createImageBitmap with EXIF orientation support
	if (typeof createImageBitmap === "function") {
		try {
			const bitmap = await createImageBitmap(file, {
				imageOrientation: "from-image",
			})
			const width = bitmap.width
			const height = bitmap.height
			const scale = Math.min(1, MAX_THUMBNAIL_PX / Math.max(width, height, 1))
			const targetW = Math.max(1, Math.round(width * scale))
			const targetH = Math.max(1, Math.round(height * scale))

			const canvas = document.createElement("canvas")
			canvas.width = targetW
			canvas.height = targetH
			const ctx = canvas.getContext("2d")
			if (ctx) {
				ctx.drawImage(bitmap, 0, 0, targetW, targetH)
			}
			bitmap.close()
			return {
				dataUrl: canvas.toDataURL("image/jpeg", THUMBNAIL_QUALITY),
				width,
				height,
				decoded: true,
			}
		} catch {
			// Fall through to HEIC/HEIF conversion and HTML image decoding
		}
	}

	const lowerName = file.name.toLowerCase()
	if (lowerName.endsWith(".heic") || lowerName.endsWith(".heif")) {
		try {
			const { default: heic2any } = await import("heic2any")
			const converted = await heic2any({
				blob: file,
				toType: "image/jpeg",
				quality: THUMBNAIL_QUALITY,
			})
			const jpegBlob = Array.isArray(converted) ? converted[0] : converted
			if (jpegBlob instanceof Blob) {
				const jpegFile = new File(
					[jpegBlob],
					`${file.name.replace(/\.(heic|heif)$/i, "")}.jpg`,
					{ type: "image/jpeg", lastModified: file.lastModified },
				)
				return generateThumbnail(jpegFile)
			}
		} catch {
			// Fall through to the HTML image decoder below
		}
	}

	// Fallback path: HTMLImageElement + Object URL (revoked immediately after draw)
	return new Promise<ThumbnailResult>((resolve) => {
		const objectUrl = URL.createObjectURL(file)
		const img = new Image()
		const cleanup = () => URL.revokeObjectURL(objectUrl)

		img.onload = () => {
			try {
				const width = img.naturalWidth
				const height = img.naturalHeight
				const scale = Math.min(1, MAX_THUMBNAIL_PX / Math.max(width, height, 1))
				const targetW = Math.max(1, Math.round(width * scale))
				const targetH = Math.max(1, Math.round(height * scale))
				const canvas = document.createElement("canvas")
				canvas.width = targetW
				canvas.height = targetH
				const ctx = canvas.getContext("2d")
				if (ctx) {
					ctx.drawImage(img, 0, 0, targetW, targetH)
				}
				cleanup()
				resolve({
					dataUrl: canvas.toDataURL("image/jpeg", THUMBNAIL_QUALITY),
					width,
					height,
					decoded: true,
				})
			} catch {
				cleanup()
				resolve({ dataUrl: null, decoded: false })
			}
		}

		img.onerror = () => {
			cleanup()
			resolve({ dataUrl: null, decoded: false })
		}

		img.src = objectUrl
	})
}

function buildCameraModel(make?: unknown, model?: unknown): string | undefined {
	const m1 = typeof make === "string" ? make.trim() : ""
	const m2 = typeof model === "string" ? model.trim() : ""
	if (!m1 && !m2) return undefined
	if (m2 && m1 && m2.toLowerCase().startsWith(m1.toLowerCase())) return m2
	return [m1, m2].filter(Boolean).join(" ")
}

interface ParsedExifData {
	lat: number | null
	lng: number | null
	takenAt: number | null
	cameraModel?: string
	width?: number
	height?: number
	exifParsed: boolean
}

async function extractExif(file: File): Promise<ParsedExifData> {
	try {
		const data = await exifr.parse(file, {
			gps: true,
			tiff: true,
			exif: true,
			mergeOutput: true,
		})

		if (!data || typeof data !== "object") {
			return {
				lat: null,
				lng: null,
				takenAt: null,
				exifParsed: false,
			}
		}

		const record = data as Record<string, unknown>
		const rawLat = typeof record.latitude === "number" ? record.latitude : null
		const rawLng =
			typeof record.longitude === "number" ? record.longitude : null
		const validGps = isValidCoord(rawLat, rawLng)

		const takenAt =
			parseExifDate(record.DateTimeOriginal) ??
			parseExifDate(record.CreateDate) ??
			parseExifDate(record.ModifyDate)

		const width =
			typeof record.ExifImageWidth === "number"
				? record.ExifImageWidth
				: typeof record.ImageWidth === "number"
					? record.ImageWidth
					: undefined

		const height =
			typeof record.ExifImageHeight === "number"
				? record.ExifImageHeight
				: typeof record.ImageHeight === "number"
					? record.ImageHeight
					: undefined

		return {
			lat: validGps ? rawLat : null,
			lng: validGps ? rawLng : null,
			takenAt,
			cameraModel: buildCameraModel(record.Make, record.Model),
			width,
			height,
			exifParsed: true,
		}
	} catch {
		return {
			lat: null,
			lng: null,
			takenAt: null,
			exifParsed: false,
		}
	}
}

async function parseSingleFile(
	file: File,
): Promise<{ photo?: PhotoRecord; skipped?: SkippedFile }> {
	const id = buildFileId(file)
	const relativePath = fileRelativePath(file)

	if (!isSupportedImageFile(file)) {
		return {
			skipped: {
				id,
				name: file.name,
				relativePath,
				size: file.size,
				reason:
					"不支援的檔案格式（僅支援 JPG / PNG / WebP / HEIC / TIFF 等圖片）",
			},
		}
	}

	if (file.size === 0) {
		return {
			skipped: {
				id,
				name: file.name,
				relativePath,
				size: file.size,
				reason: "檔案內容為空，無法讀取",
			},
		}
	}

	const [exifInfo, thumbInfo] = await Promise.all([
		extractExif(file),
		generateThumbnail(file),
	])

	// If neither EXIF nor image decode succeeded, treat as corrupt/unreadable
	if (!exifInfo.exifParsed && !thumbInfo.decoded) {
		return {
			skipped: {
				id,
				name: file.name,
				relativePath,
				size: file.size,
				reason:
					"無法解析圖片內容或 EXIF（檔案可能已損毀，或瀏覽器不支援此格式編碼）",
			},
		}
	}

	const fallbackTime =
		typeof file.lastModified === "number" && file.lastModified > 0
			? file.lastModified
			: null
	const takenAt = exifInfo.takenAt ?? fallbackTime
	const timeSource = exifInfo.takenAt !== null ? "exif" : "file"
	const hasGps = isValidCoord(exifInfo.lat, exifInfo.lng)

	return {
		photo: {
			id,
			name: file.name,
			relativePath,
			size: file.size,
			mimeType: file.type || "image/*",
			lat: hasGps ? exifInfo.lat : null,
			lng: hasGps ? exifInfo.lng : null,
			coordSource: hasGps ? "exif" : "none",
			takenAt,
			takenAtIso: takenAt !== null ? new Date(takenAt).toISOString() : null,
			timeSource,
			thumbnail: thumbInfo.dataUrl,
			selected: hasGps, // Auto-select geolocated photos; missing-GPS await user action
			cameraModel: exifInfo.cameraModel,
			width: thumbInfo.width ?? exifInfo.width,
			height: thumbInfo.height ?? exifInfo.height,
		},
	}
}

/**
 * Parses a batch of files with bounded concurrency and deduplication against
 * already-loaded photo IDs so existing files are never re-scanned.
 */
export async function parsePhotoBatch(
	files: File[],
	existingIds: Set<string>,
	onProgress?: (progress: ParseProgress) => void,
	concurrency = 2,
	onParsed?: (photo?: PhotoRecord, skipped?: SkippedFile) => void,
): Promise<ParseBatchResult> {
	const photos: PhotoRecord[] = []
	const skipped: SkippedFile[] = []
	let duplicateCount = 0

	const uniqueFiles: File[] = []
	const batchSeen = new Set<string>()

	for (const file of files) {
		const id = buildFileId(file)
		if (existingIds.has(id) || batchSeen.has(id)) {
			duplicateCount += 1
			continue
		}
		batchSeen.add(id)
		uniqueFiles.push(file)
	}

	const total = uniqueFiles.length
	if (total === 0) {
		return { photos, skipped, duplicateCount }
	}

	let done = 0
	let cursor = 0

	const worker = async () => {
		while (cursor < uniqueFiles.length) {
			const idx = cursor++
			const file = uniqueFiles[idx]
			const result = await parseSingleFile(file)
			if (result.photo) {
				photos.push(result.photo)
				onParsed?.(result.photo, undefined)
			} else if (result.skipped) {
				skipped.push(result.skipped)
				onParsed?.(undefined, result.skipped)
			}
			done += 1
			onProgress?.({ done, total, currentName: file.name })
		}
	}

	const workerCount = Math.min(concurrency, uniqueFiles.length)
	await Promise.all(Array.from({ length: workerCount }, () => worker()))

	return { photos, skipped, duplicateCount }
}
