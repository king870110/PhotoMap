import type { ParseProgress, PhotoRecord, SkippedFile } from "../types/photo"
import { assignRelativePath, parsePhotoBatch } from "./photoParser"

const FOLDER_PREFIX = "自動資料夾"
const PHOTOS_BASE_URL = "/photos/"

interface NginxAutoIndexEntry {
	name: string
	type: "file" | "directory" | "other"
	mtime?: string
	size?: number
}

export interface RemoteFolderEntry {
	id: string
	name: string
	relativePath: string // e.g. "day1/IMG_001.jpg"
	displayPath: string // e.g. "自動資料夾/day1/IMG_001.jpg"
	url: string
	size: number
	mtimeMs: number
}

export interface FolderSyncResult {
	available: boolean
	totalRemoteFiles: number
	newPhotos: PhotoRecord[]
	newSkipped: SkippedFile[]
	removedIds: string[]
	fetchFailedCount: number
}

function encodePathSegments(path: string): string {
	return path
		.split("/")
		.filter(Boolean)
		.map((seg) => encodeURIComponent(seg))
		.join("/")
}

function isHiddenName(name: string): boolean {
	return name.startsWith(".") || name.startsWith("._") || name === "@eaDir"
}

function buildDisplayPath(relativePath: string): string {
	return `${FOLDER_PREFIX}/${relativePath}`
}

export function buildFolderFileId(
	relativePath: string,
	size: number,
	mtimeMs: number,
): string {
	return `${buildDisplayPath(relativePath)}::${size}::${mtimeMs}`
}

async function fetchDirectoryListing(
	dirUrl: string,
): Promise<NginxAutoIndexEntry[] | null> {
	try {
		const res = await fetch(dirUrl, { cache: "no-store" })
		if (!res.ok) return null
		const contentType = res.headers.get("content-type") || ""
		if (!contentType.includes("application/json")) return null
		const data = await res.json()
		if (!Array.isArray(data)) return null
		return data as NginxAutoIndexEntry[]
	} catch {
		return null
	}
}

/**
 * Recursively crawls the Nginx-mounted `/photos/` directory using JSON autoindex.
 * Returns null if `/photos/` is not exposed (e.g. running pure Vite dev server without Docker).
 */
export async function listMountedFolderFiles(): Promise<
	RemoteFolderEntry[] | null
> {
	const rootListing = await fetchDirectoryListing(PHOTOS_BASE_URL)
	if (rootListing === null) {
		return null
	}

	const files: RemoteFolderEntry[] = []
	const queue: { relDir: string; entries: NginxAutoIndexEntry[] }[] = [
		{ relDir: "", entries: rootListing },
	]

	while (queue.length > 0) {
		const current = queue.shift()!
		for (const entry of current.entries) {
			if (!entry.name || isHiddenName(entry.name)) continue

			const relPath = current.relDir
				? `${current.relDir}/${entry.name}`
				: entry.name

			if (entry.type === "directory") {
				const subUrl = `${PHOTOS_BASE_URL}${encodePathSegments(relPath)}/`
				const subListing = await fetchDirectoryListing(subUrl)
				if (subListing) {
					queue.push({ relDir: relPath, entries: subListing })
				}
			} else if (entry.type === "file") {
				const size = typeof entry.size === "number" ? entry.size : 0
				const parsedTime = entry.mtime ? Date.parse(entry.mtime) : NaN
				const mtimeMs = Number.isFinite(parsedTime) ? parsedTime : 0
				files.push({
					id: buildFolderFileId(relPath, size, mtimeMs),
					name: entry.name,
					relativePath: relPath,
					displayPath: buildDisplayPath(relPath),
					url: `${PHOTOS_BASE_URL}${encodePathSegments(relPath)}`,
					size,
					mtimeMs,
				})
			}
		}
	}

	return files
}

/**
 * Incrementally syncs the mounted `/photos/` folder against already-cached records.
 * - Existing files matching (path, size, mtime) are NOT re-downloaded or re-parsed.
 * - Files removed from disk are returned in `removedIds` so stale folder entries disappear.
 * - New files are fetched locally with bounded concurrency and parsed via `parsePhotoBatch`.
 */
export async function syncMountedFolder(
	existingPhotos: PhotoRecord[],
	existingSkipped: SkippedFile[],
	onProgress?: (progress: ParseProgress) => void,
	fetchConcurrency = 2,
): Promise<FolderSyncResult> {
	const remoteFiles = await listMountedFolderFiles()
	if (remoteFiles === null) {
		return {
			available: false,
			totalRemoteFiles: 0,
			newPhotos: [],
			newSkipped: [],
			removedIds: [],
			fetchFailedCount: 0,
		}
	}

	const remoteIds = new Set(remoteFiles.map((f) => f.id))
	const existingFolderPhotoIds = new Set(
		existingPhotos
			.filter(
				(p) => p.source === "folder" || p.id.startsWith(`${FOLDER_PREFIX}/`),
			)
			.map((p) => p.id),
	)
	const existingAllIds = new Set([
		...existingPhotos.map((p) => p.id),
		...existingSkipped.map((s) => s.id),
	])

	// Identify folder-sourced photos/skipped files removed from the mounted directory
	const removedIds: string[] = []
	for (const id of existingFolderPhotoIds) {
		if (!remoteIds.has(id)) {
			removedIds.push(id)
		}
	}
	for (const s of existingSkipped) {
		if (s.id.startsWith(`${FOLDER_PREFIX}/`) && !remoteIds.has(s.id)) {
			removedIds.push(s.id)
		}
	}

	const existingPhotoById = new Map(
		existingPhotos.map((photo) => [photo.id, photo]),
	)
	const toFetch = remoteFiles.filter((file) => {
		if (!existingAllIds.has(file.id)) return true
		const existing = existingPhotoById.get(file.id)
		return Boolean(existing && !existing.thumbnail)
	})
	if (toFetch.length === 0) {
		const urlById = new Map(remoteFiles.map((file) => [file.id, file.url]))
		const refreshedPhotos = existingPhotos
			.filter((photo) => urlById.has(photo.id))
			.map((photo) => ({
				...photo,
				originalUrl: urlById.get(photo.id),
			}))
		return {
			available: true,
			totalRemoteFiles: remoteFiles.length,
			newPhotos: refreshedPhotos,
			newSkipped: [],
			removedIds,
			fetchFailedCount: 0,
		}
	}

	const downloadedFiles: File[] = []
	let fetchFailedCount = 0
	let fetchedDone = 0
	let cursor = 0

	const worker = async () => {
		while (cursor < toFetch.length) {
			const idx = cursor++
			const item = toFetch[idx]
			try {
				const res = await fetch(item.url, { cache: "no-cache" })
				if (!res.ok) {
					fetchFailedCount += 1
				} else {
					const blob = await res.blob()
					const file = new File([blob], item.name, {
						type: blob.type || "",
						lastModified: item.mtimeMs,
					})
					// Match deterministic ID in parsePhotoBatch (`${relativePath}::${size}::${lastModified}`)
					assignRelativePath(file, item.displayPath)
					downloadedFiles.push(file)
				}
			} catch {
				fetchFailedCount += 1
			} finally {
				fetchedDone += 1
				onProgress?.({
					done: fetchedDone,
					total: toFetch.length,
					currentName: `讀取資料夾：${item.name}`,
				})
			}
		}
	}

	await Promise.all(
		Array.from({ length: Math.min(fetchConcurrency, toFetch.length) }, () =>
			worker(),
		),
	)

	const parsed = await parsePhotoBatch(
		downloadedFiles,
		existingAllIds,
		onProgress,
		2,
	)

	// Mark parsed photos as coming from the mounted folder for clean future sync/pruning
	const urlByDisplayPath = new Map(
		remoteFiles.map((file) => [file.displayPath, file.url]),
	)
	const taggedPhotos: PhotoRecord[] = parsed.photos.map((p) => ({
		...p,
		source: "folder",
		originalUrl: urlByDisplayPath.get(p.relativePath),
	}))

	return {
		available: true,
		totalRemoteFiles: remoteFiles.length,
		newPhotos: taggedPhotos,
		newSkipped: parsed.skipped,
		removedIds,
		fetchFailedCount,
	}
}
