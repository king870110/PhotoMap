import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
	AlertTriangle,
	CheckSquare,
	FolderOpen,
	Loader2,
	Map as MapIcon,
	RefreshCw,
	ShieldCheck,
	Square,
	Trash2,
	X,
} from "lucide-react"
import type {
	ClusterCoverRule,
	FilterTab,
	ParseProgress,
	PhotoRecord,
	SkippedFile,
} from "./types/photo"
import {
	computeRoute,
	formatFileSize,
	isValidCoord,
	toLocalDateKey,
} from "./utils/geo"
import { buildFileId, parsePhotoBatch } from "./utils/photoParser"
import {
	clearDirectoryHandle,
	clearPersistedStorage,
	loadDirectoryHandle,
	loadPersistedState,
	saveDirectoryHandle,
	saveMetaToStorage,
	savePhotosToStorage,
} from "./utils/storage"
import { syncMountedFolder } from "./utils/folderSync"
import {
	collectFolderImageFiles,
	pickDirectory,
	queryDirectoryPermission,
	requestDirectoryPermission,
	supportsDirectoryPicker,
} from "./utils/localFolder"
import { FilterBar } from "./components/FilterBar"
import { PhotoCard } from "./components/PhotoCard"
import { PhotoMap } from "./components/PhotoMap"

interface NoticeState {
	tone: "info" | "warning"
	message: string
}

function isDemoPhoto(photo: PhotoRecord): boolean {
	return Boolean(photo.isDemo || photo.source === "demo")
}

export function App() {
	const [photos, setPhotos] = useState<PhotoRecord[]>([])
	const [skippedFiles, setSkippedFiles] = useState<SkippedFile[]>([])
	const [tab, setTab] = useState<FilterTab>("all")
	const [keyword, setKeyword] = useState("")
	const [dateFrom, setDateFrom] = useState("")
	const [dateTo, setDateTo] = useState("")
	const [showRoute, setShowRoute] = useState(true)
	const [clusterCoverRule, setClusterCoverRule] =
		useState<ClusterCoverRule>("earliest")
	const [preferredCoverIds, setPreferredCoverIds] = useState<string[]>([])
	const [activePhotoId, setActivePhotoId] = useState<string | null>(null)
	const [pickingPhotoId, setPickingPhotoId] = useState<string | null>(null)
	const [focusRequest, setFocusRequest] = useState<{
		id: string
		nonce: number
	} | null>(null)
	const [fitBoundsNonce, setFitBoundsNonce] = useState(0)
	const [parsing, setParsing] = useState<ParseProgress | null>(null)
	const [pendingMapRefresh, setPendingMapRefresh] = useState<{
		photos: PhotoRecord[]
		skippedFiles: SkippedFile[]
		preferredCoverIds: string[]
	} | null>(null)
	const [notice, setNotice] = useState<NoticeState | null>(null)
	const [folderName, setFolderName] = useState<string | null>(null)
	const [folderNeedsGrant, setFolderNeedsGrant] = useState(false)
	const [previewPhotoId, setPreviewPhotoId] = useState<string | null>(null)
	const [previewClusterIds, setPreviewClusterIds] = useState<string[] | null>(null)
	const [listLimit, setListLimit] = useState(100)
	const [mountedFolderAvailable, setMountedFolderAvailable] = useState(false)

	const folderInputRef = useRef<HTMLInputElement | null>(null)
	const folderHandleRef = useRef<FileSystemDirectoryHandle | null>(null)
	const hasHydratedRef = useRef(false)
	const scanGenRef = useRef(0)

	const applyImageFiles = useCallback(
		async (
			files: File[],
			label: string,
			baselinePhotos: PhotoRecord[],
			baselineSkipped: SkippedFile[],
			preferredCoverIds: string[],
			preserveEdits: boolean,
			scanGeneration?: number,
		) => {
			const generation = scanGeneration ?? ++scanGenRef.current
			setNotice(null)
			setPendingMapRefresh(null)

			const demoPhotos = baselinePhotos.filter(isDemoPhoto)
			const previous = preserveEdits
				? baselinePhotos.filter((photo) => !isDemoPhoto(photo))
				: []
			const fileIds = new Set(files.map((file) => buildFileId(file)))
			const kept = previous.filter((photo) => fileIds.has(photo.id))
			const keptIds = new Set<string>([
				...kept.map((photo) => photo.id),
				...(preserveEdits
					? baselineSkipped
							.filter((file) => fileIds.has(file.id))
							.map((file) => file.id)
					: []),
			])
			const filesToParse = files.filter(
				(file) => !keptIds.has(buildFileId(file)),
			)
			const keptSkipped = preserveEdits
				? baselineSkipped.filter((file) => fileIds.has(file.id))
				: []

			const mapPreferredCoverIds = (photosToApply: PhotoRecord[]) => {
				const pathByOldId = new Map(
					previous.map((photo) => [photo.id, photo.relativePath]),
				)
				const idByPath = new Map(
					photosToApply.map((photo) => [photo.relativePath, photo.id]),
				)
				const alive = new Set(photosToApply.map((photo) => photo.id))
				return preferredCoverIds
					.map((id) => {
						const path = pathByOldId.get(id)
						if (!path) return id
						return idByPath.get(path) ?? id
					})
					.filter(
						(id, index, ids) =>
							alive.has(id) && ids.indexOf(id) === index,
					)
			}

			let stagedNewPhotos: PhotoRecord[] = []
			let stagedSkippedFiles: SkippedFile[] = []
			const updatePendingMapRefresh = () => {
				const stagedPhotos = [
					...demoPhotos,
					...kept.map((photo) => ({ ...photo, source: "folder" as const })),
					...stagedNewPhotos,
				]
				setPendingMapRefresh({
					photos: stagedPhotos,
					skippedFiles: [...keptSkipped, ...stagedSkippedFiles],
					preferredCoverIds: mapPreferredCoverIds(stagedPhotos),
				})
			}

			if (filesToParse.length > 0) {
				setParsing({
					done: 0,
					total: filesToParse.length,
					currentName: "正在讀取新增照片…",
				})
			} else {
				setParsing(null)
			}
			updatePendingMapRefresh()

			const originalUrlById = new Map(
				files.map((file) => [buildFileId(file), URL.createObjectURL(file)]),
			)

			const result = await parsePhotoBatch(
				filesToParse,
				keptIds,
				(progress) => {
					if (generation !== scanGenRef.current) return
					setParsing(progress)
				},
				2,
				(photo, skippedFile) => {
					if (generation !== scanGenRef.current) return
					if (photo) {
						const tagged: PhotoRecord = {
							...photo,
							source: "folder",
							originalUrl: originalUrlById.get(photo.id),
						}
						const previousEdit = previous.find(
							(item) => item.relativePath === photo.relativePath,
						)
						if (
							previousEdit?.coordSource === "manual" &&
							isValidCoord(previousEdit.lat, previousEdit.lng)
						) {
							tagged.lat = previousEdit.lat
							tagged.lng = previousEdit.lng
							tagged.coordSource = "manual"
							tagged.selected = previousEdit.selected
						} else if (previousEdit) {
							tagged.selected = previousEdit.selected
						}
						stagedNewPhotos = [...stagedNewPhotos, tagged]
					}
					if (skippedFile) {
						stagedSkippedFiles = [...stagedSkippedFiles, skippedFile]
					}
					updatePendingMapRefresh()
				},
			)

			if (generation !== scanGenRef.current) return

			const mergedNew = result.photos.map((photo) => {
				const tagged: PhotoRecord = {
					...photo,
					source: "folder",
					originalUrl: originalUrlById.get(photo.id),
				}
				if (!preserveEdits) return tagged
				const prev = previous.find(
					(item) => item.relativePath === photo.relativePath,
				)
				if (!prev) return tagged
				if (prev.coordSource === "manual" && isValidCoord(prev.lat, prev.lng)) {
					return {
						...tagged,
						lat: prev.lat,
						lng: prev.lng,
						coordSource: "manual" as const,
						selected: prev.selected,
					}
				}
				return { ...tagged, selected: prev.selected }
			})

			const nextPhotos = [
				...demoPhotos,
				...kept.map((photo) => ({ ...photo, source: "folder" as const })),
				...mergedNew,
			]
			const nextSkipped = [...keptSkipped, ...result.skipped]

			setPendingMapRefresh({
				photos: nextPhotos,
				skippedFiles: nextSkipped,
				preferredCoverIds: mapPreferredCoverIds(nextPhotos),
			})

			setParsing(null)

			const folderPhotos = nextPhotos.filter((photo) => !isDemoPhoto(photo))
			const located = folderPhotos.filter((photo) =>
				isValidCoord(photo.lat, photo.lng),
			).length
			const missing = folderPhotos.length - located
			if (folderPhotos.length === 0) {
				setNotice({
					tone: "warning",
					message: `資料夾「${label}」裡沒有可讀取的照片（支援 JPG / PNG / WebP / HEIC / TIFF）`,
				})
				return
			}
			const parts = [
				`已讀取資料夾「${label}」：${folderPhotos.length} 張照片（${located} 張有定位${
					missing > 0 ? `、${missing} 張無定位` : ""
				}）`,
			]
			if (result.skipped.length > 0) {
				parts.push(`略過 ${result.skipped.length} 個無法讀取的檔案`)
			}
			setNotice({
				tone: result.skipped.length > 0 || missing > 0 ? "warning" : "info",
				message: parts.join("・"),
			})
		},
		[],
	)

	const scanMountedFolder = useCallback(
		async (
			baselinePhotos: PhotoRecord[],
			baselineSkipped: SkippedFile[],
			preferredCoverIds: string[],
			preserveEdits = true,
		) => {
			const generation = ++scanGenRef.current
			setParsing({ done: 0, total: 0, currentName: "正在掃描固定資料夾…" })
			setPendingMapRefresh(null)
			const result = await syncMountedFolder(
				baselinePhotos,
				baselineSkipped,
				(progress) => {
					if (generation === scanGenRef.current) setParsing(progress)
				},
			)
			if (generation !== scanGenRef.current) return

			setParsing(null)
			if (!result.available) {
				setMountedFolderAvailable(false)
				return
			}

			setMountedFolderAvailable(true)
			setFolderName("固定資料夾 / photos")
			setFolderNeedsGrant(false)

			const removed = new Set(result.removedIds)
			const kept = preserveEdits
				? baselinePhotos.filter(
						(photo) => !isDemoPhoto(photo) && !removed.has(photo.id),
					)
				: []
			const newPhotos = result.newPhotos
			const photosById = new Map(kept.map((photo) => [photo.id, photo]))
			for (const photo of newPhotos) photosById.set(photo.id, photo)
			const nextPhotos = Array.from(photosById.values())
			const keptSkipped = baselineSkipped.filter(
				(file) => !removed.has(file.id),
			)
			const nextSkipped = [...keptSkipped, ...result.newSkipped]

			setPendingMapRefresh({
				photos: nextPhotos,
				skippedFiles: nextSkipped,
				preferredCoverIds,
			})

			const located = nextPhotos.filter((photo) =>
				isValidCoord(photo.lat, photo.lng),
			).length
			setNotice({
				tone:
					result.newSkipped.length > 0 ||
					result.fetchFailedCount > 0 ||
					located < nextPhotos.length
						? "warning"
						: "info",
				message:
					`固定資料夾「photos」已掃描：${nextPhotos.length} 張照片（${located} 張有定位）` +
					(result.removedIds.length > 0
						? `・移除 ${result.removedIds.length} 個已不存在的項目`
						: "") +
					(result.fetchFailedCount > 0
						? `・${result.fetchFailedCount} 個檔案讀取失敗`
						: ""),
			})
		},
		[],
	)

	// Restore saved photos, then reopen the remembered folder when permission allows.
	useEffect(() => {
		let active = true
		void (async () => {
			const [saved, handle] = await Promise.all([
				loadPersistedState(),
				loadDirectoryHandle(),
			])
			if (!active) return

			const baselinePhotos = saved?.photos ?? []
			const baselineSkipped = saved?.skippedFiles ?? []
			if (saved) {
				if (baselinePhotos.length > 0) {
					setPhotos(baselinePhotos)
				}
				if (baselineSkipped.length > 0) {
					setSkippedFiles(baselineSkipped)
				}
				if (saved.prefs.preferredCoverIds) {
					setPreferredCoverIds(saved.prefs.preferredCoverIds)
				}
				if (saved.prefs.clusterCoverRule) {
					setClusterCoverRule(saved.prefs.clusterCoverRule)
				}
				if (typeof saved.prefs.showRoute === "boolean") {
					setShowRoute(saved.prefs.showRoute)
				}
			}
			hasHydratedRef.current = true

			if (!handle) {
				await scanMountedFolder(
					baselinePhotos,
					baselineSkipped,
					saved?.prefs.preferredCoverIds ?? [],
					true,
				)
				return
			}

			folderHandleRef.current = handle
			setFolderName(handle.name)
			const generation = ++scanGenRef.current
			let permission: PermissionState = "prompt"
			try {
				permission = await queryDirectoryPermission(handle)
			} catch {
				permission = "prompt"
			}
			if (!active || generation !== scanGenRef.current) return
			if (permission === "granted") {
				let files: File[] = []
				try {
					setParsing({ done: 0, total: 0, currentName: "正在掃描資料夾…" })
					files = await collectFolderImageFiles(handle, (name, count) => {
						if (!active || generation !== scanGenRef.current) return
						setParsing({
							done: 0,
							total: 0,
							currentName: `正在掃描資料夾… ${name}（${count}）`,
						})
					})
				} catch {
					if (!active || generation !== scanGenRef.current) return
					setParsing(null)
					setFolderNeedsGrant(true)
					setNotice({
						tone: "warning",
						message: `無法讀取資料夾「${handle.name}」，請按「繼續使用此資料夾」重新授權。`,
					})
					return
				}
				if (!active || generation !== scanGenRef.current) return
				await applyImageFiles(
					files,
					handle.name,
					baselinePhotos,
					baselineSkipped,
					saved?.prefs.preferredCoverIds ?? [],
					true,
					generation,
				)
				return
			}

			setFolderNeedsGrant(true)
			setNotice({
				tone: "info",
				message: `已記住資料夾「${handle.name}」。按下「繼續使用此資料夾」即可重新讀取。`,
			})
		})()
		return () => {
			active = false
			scanGenRef.current += 1
		}
	}, [applyImageFiles, scanMountedFolder])

	// Auto-save photos whenever list changes (after initial hydration)
	useEffect(() => {
		if (!hasHydratedRef.current) return
		const timer = window.setTimeout(() => {
			void savePhotosToStorage(photos)
		}, 250)
		return () => window.clearTimeout(timer)
	}, [photos])

	// Auto-save preferences & skipped files whenever they change
	useEffect(() => {
		if (!hasHydratedRef.current) return
		const timer = window.setTimeout(() => {
			void saveMetaToStorage(
				{
					preferredCoverIds,
					clusterCoverRule,
					markerMode: "thumbnail",
					clusteringEnabled: true,
					showRoute,
				},
				skippedFiles,
			)
		}, 250)
		return () => window.clearTimeout(timer)
	}, [preferredCoverIds, clusterCoverRule, showRoute, skippedFiles])

	// Set non-standard folder selection attributes via DOM API for clean TS types
	useEffect(() => {
		const el = folderInputRef.current
		if (el) {
			el.setAttribute("webkitdirectory", "")
			el.setAttribute("directory", "")
		}
	}, [])

	const scanHandle = useCallback(
		async (handle: FileSystemDirectoryHandle, preserveEdits: boolean) => {
			const generation = ++scanGenRef.current
			setParsing({ done: 0, total: 0, currentName: "正在掃描資料夾…" })
			let files: File[]
			try {
				files = await collectFolderImageFiles(handle, (name, count) => {
					if (generation !== scanGenRef.current) return
					setParsing({
						done: 0,
						total: 0,
						currentName: `正在掃描資料夾… ${name}（${count}）`,
					})
				})
			} catch {
				if (generation !== scanGenRef.current) return
				setParsing(null)
				setFolderNeedsGrant(true)
				setNotice({
					tone: "warning",
					message: `無法讀取資料夾「${handle.name}」，請重新授權或改選其他資料夾。`,
				})
				return
			}
			if (generation !== scanGenRef.current) return
			await applyImageFiles(
				files,
				handle.name,
				photos,
				skippedFiles,
				preferredCoverIds,
				preserveEdits,
				generation,
			)
		},
		[applyImageFiles, photos, skippedFiles],
	)

	const handlePickFolder = async () => {
		if (!supportsDirectoryPicker()) {
			folderInputRef.current?.click()
			return
		}
		let handle: FileSystemDirectoryHandle | null
		try {
			handle = await pickDirectory()
		} catch {
			setNotice({
				tone: "warning",
				message: "無法開啟資料夾選擇器，請改用 Chrome 或 Edge。",
			})
			return
		}
		if (!handle) return

		const previous = folderHandleRef.current
		let sameFolder = false
		if (previous) {
			try {
				sameFolder = await previous.isSameEntry(handle)
			} catch {
				sameFolder = false
			}
		}
		folderHandleRef.current = handle
		setFolderName(handle.name)
		setMountedFolderAvailable(false)
		setFolderNeedsGrant(false)
		await saveDirectoryHandle(handle)
		await scanHandle(handle, sameFolder)
	}

	const handleResumeFolder = async () => {
		const handle = folderHandleRef.current
		if (!handle) {
			await handlePickFolder()
			return
		}
		const permission = await requestDirectoryPermission(handle).catch(
			() => "denied" as PermissionState,
		)
		if (permission !== "granted") {
			setNotice({
				tone: "warning",
				message: `尚未允許讀取資料夾「${handle.name}」。`,
			})
			return
		}
		setFolderNeedsGrant(false)
		await scanHandle(handle, true)
	}

	const handleRescanFolder = async () => {
		const handle = folderHandleRef.current
		if (!handle && mountedFolderAvailable) {
			await scanMountedFolder(photos, skippedFiles, preferredCoverIds, true)
			return
		}
		if (!handle) {
			await handlePickFolder()
			return
		}
		const permission = await queryDirectoryPermission(handle).catch(
			() => "prompt" as PermissionState,
		)
		if (permission !== "granted") {
			setFolderNeedsGrant(true)
			await handleResumeFolder()
			return
		}
		await scanHandle(handle, true)
	}

	const handleApplyPendingMapRefresh = () => {
		const snapshot = pendingMapRefresh ?? {
			photos,
			skippedFiles,
			preferredCoverIds,
		}
		setPhotos(snapshot.photos)
		setSkippedFiles(snapshot.skippedFiles)
		setPreferredCoverIds(snapshot.preferredCoverIds)
		if (!parsing) setPendingMapRefresh(null)
		setFitBoundsNonce((nonce) => nonce + 1)
	}

	const handleFallbackFolderChange = (
		e: React.ChangeEvent<HTMLInputElement>,
	) => {
		const files = e.target.files ? Array.from(e.target.files) : []
		e.target.value = ""
		if (files.length === 0) return
		const rootName =
			(
				files[0] as File & { webkitRelativePath?: string }
			).webkitRelativePath?.split("/")[0] || "所選資料夾"
		folderHandleRef.current = null
		setFolderName(rootName)
		setMountedFolderAvailable(false)
		setFolderNeedsGrant(false)
		void clearDirectoryHandle()
		void applyImageFiles(
			files,
			rootName,
			photos,
			skippedFiles,
			preferredCoverIds,
			false,
		).then(
			() => {
				setNotice((current) =>
					current
						? {
								...current,
								message: `${current.message}・此瀏覽器無法記住資料夾，下次開啟需要再選一次`,
							}
						: current,
				)
			},
		)
	}

	// Apply keyword + date range filters (shared between sidebar & map route)
	const filteredPhotos = useMemo(() => {
		const q = keyword.trim().toLowerCase()
		return photos.filter((p) => {
			if (q) {
				const hay = `${p.name} ${p.relativePath}`.toLowerCase()
				if (!hay.includes(q)) return false
			}
			if (dateFrom || dateTo) {
				const key = toLocalDateKey(p.takenAt)
				if (!key) return false
				if (dateFrom && key < dateFrom) return false
				if (dateTo && key > dateTo) return false
			}
			return true
		})
	}, [photos, keyword, dateFrom, dateTo])

	// Sort photos chronologically for the sidebar list (missing-time last)
	const sortedFilteredPhotos = useMemo(() => {
		return [...filteredPhotos].sort((a, b) => {
			const ta = a.takenAt ?? Number.MAX_SAFE_INTEGER
			const tb = b.takenAt ?? Number.MAX_SAFE_INTEGER
			if (ta !== tb) return ta - tb
			return a.name.localeCompare(b.name, "zh-Hant")
		})
	}, [filteredPhotos])

	const counts = useMemo(() => {
		const located = filteredPhotos.filter((p) =>
			isValidCoord(p.lat, p.lng),
		).length
		const missing = filteredPhotos.length - located
		return {
			all: filteredPhotos.length,
			located,
			missing,
			skipped: skippedFiles.length,
		}
	}, [filteredPhotos, skippedFiles.length])

	useEffect(() => {
		setListLimit(100)
	}, [tab, keyword, dateFrom, dateTo])

	const visibleListPhotos = useMemo(() => {
		if (tab === "located") {
			return sortedFilteredPhotos.filter((p) => isValidCoord(p.lat, p.lng))
		}
		if (tab === "missing") {
			return sortedFilteredPhotos.filter((p) => !isValidCoord(p.lat, p.lng))
		}
		return sortedFilteredPhotos
	}, [sortedFilteredPhotos, tab])

	// Compute map route strictly from filtered & selected geolocated photos
	const route = useMemo(
		() => computeRoute(filteredPhotos, 15),
		[filteredPhotos],
	)

	const routeInfoById = useMemo(() => {
		const map = new Map<string, (typeof route.orderedPhotos)[number]>()
		route.orderedPhotos.forEach((p) => map.set(p.id, p))
		return map
	}, [route.orderedPhotos])

	const pickingPhoto = useMemo(
		() => photos.find((p) => p.id === pickingPhotoId) ?? null,
		[photos, pickingPhotoId],
	)

	const handleToggleSelect = (id: string) => {
		setPhotos((prev) =>
			prev.map((p) => {
				if (p.id !== id) return p
				if (!isValidCoord(p.lat, p.lng)) return p
				return { ...p, selected: !p.selected }
			}),
		)
	}

	const handleSetManualCoord = (id: string, lat: number, lng: number) => {
		setPhotos((prev) =>
			prev.map((p) =>
				p.id === id
					? { ...p, lat, lng, coordSource: "manual", selected: true }
					: p,
			),
		)
		setPickingPhotoId(null)
		setActivePhotoId(id)
		setFocusRequest((prev) => ({ id, nonce: (prev?.nonce ?? 0) + 1 }))
		setNotice({
			tone: "info",
			message: `已手動補上座標 (${lat.toFixed(5)}, ${lng.toFixed(5)})，並自動加入路線`,
		})
	}

	const handleClearManualCoord = (id: string) => {
		setPhotos((prev) =>
			prev.map((p) =>
				p.id === id
					? { ...p, lat: null, lng: null, coordSource: "none", selected: false }
					: p,
			),
		)
		if (pickingPhotoId === id) setPickingPhotoId(null)
	}

	const handleRemovePhoto = (id: string) => {
		setPhotos((prev) => prev.filter((p) => p.id !== id))
		setPreferredCoverIds((prev) => prev.filter((x) => x !== id))
		if (activePhotoId === id) setActivePhotoId(null)
		if (pickingPhotoId === id) setPickingPhotoId(null)
	}

	const handleToggleCover = (id: string) => {
		setPreferredCoverIds((prev) =>
			prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
		)
	}

	const handleSetClusterCover = (id: string) => {
		// Move id to end so it takes highest priority inside its merged cluster
		setPreferredCoverIds((prev) => [...prev.filter((x) => x !== id), id])
	}

	const handleBulkSelect = (selected: boolean) => {
		const visibleIds = new Set(
			visibleListPhotos
				.filter((p) => isValidCoord(p.lat, p.lng))
				.map((p) => p.id),
		)
		setPhotos((prev) =>
			prev.map((p) => (visibleIds.has(p.id) ? { ...p, selected } : p)),
		)
	}

	const handleClearAll = () => {
		scanGenRef.current += 1
		folderHandleRef.current = null
		setPhotos([])
		setSkippedFiles([])
		setPreferredCoverIds([])
		setActivePhotoId(null)
		setPickingPhotoId(null)
		setPendingMapRefresh(null)
		setNotice(null)
		setFolderName(null)
		setFolderNeedsGrant(false)
		setMountedFolderAvailable(false)
		setParsing(null)
		setKeyword("")
		setDateFrom("")
		setDateTo("")
		setTab("all")
		void clearPersistedStorage()
	}

	const handleFocusPhoto = (id: string) => {
		setActivePhotoId(id)
		setFocusRequest((prev) => ({ id, nonce: (prev?.nonce ?? 0) + 1 }))
	}

	const totalMissingAll = useMemo(
		() => photos.filter((p) => !isValidCoord(p.lat, p.lng)).length,
		[photos],
	)
	const previewPhoto = useMemo(
		() => photos.find((photo) => photo.id === previewPhotoId) ?? null,
		[photos, previewPhotoId],
	)
	const handleOpenPreview = useCallback(
		(id: string, clusterPhotoIds?: string[]) => {
			setPreviewPhotoId(id)
			setPreviewClusterIds(
				clusterPhotoIds && clusterPhotoIds.length > 1
					? clusterPhotoIds
					: null,
			)
		},
		[],
	)
	const [previewUrl, setPreviewUrl] = useState<string | null>(null)
	const [previewScale, setPreviewScale] = useState(1)
	const navigatePreview = useCallback(
		(delta: -1 | 1) => {
			if (!previewPhotoId) return
			let clusterIds = previewClusterIds
			if (!clusterIds) {
				const routeCluster = route.clusters.find((item) =>
					item.items.some((photo) => photo.id === previewPhotoId),
				)
				clusterIds = routeCluster?.items.map((photo) => photo.id) ?? null
			}
			if (!clusterIds || clusterIds.length < 2) return

			const index = clusterIds.indexOf(previewPhotoId)
			if (index < 0) return
			const nextIndex =
				(index + delta + clusterIds.length) % clusterIds.length
			const nextPhotoId = clusterIds[nextIndex]
			const nextPhoto = photos.find((photo) => photo.id === nextPhotoId)
			if (!nextPhoto) return

			setPreviewPhotoId(nextPhotoId)
			setActivePhotoId(nextPhotoId)
			setPreferredCoverIds((prev) => [
				...prev.filter((id) => id !== nextPhotoId),
				nextPhotoId,
			])

			window.dispatchEvent(
				new CustomEvent("photomap-preview-navigation", {
					detail: { photoId: nextPhotoId },
				}),
			)
		},
		[photos, previewClusterIds, previewPhotoId, route.clusters],
	)

	useEffect(() => {
		if (!previewPhoto) {
			setPreviewUrl(null)
			setPreviewScale(1)
			setPreviewClusterIds(null)
			return
		}

		setPreviewScale(1)
		let cancelled = false
		let convertedUrl: string | null = null
		const lowerName = previewPhoto.name.toLowerCase()
		const isHeic = lowerName.endsWith(".heic") || lowerName.endsWith(".heif")

		if (previewPhoto.originalUrl && !isHeic) {
			setPreviewUrl(previewPhoto.originalUrl)
		} else if (!previewPhoto.originalUrl) {
			setPreviewUrl(previewPhoto.thumbnail)
		} else {
			setPreviewUrl(null)
		}
		if (previewPhoto.originalUrl && isHeic) {
			void (async () => {
				try {
					const response = await fetch(previewPhoto.originalUrl!)
					const blob = await response.blob()
					const { default: heic2any } = await import("heic2any")
					const converted = await heic2any({
						blob,
						toType: "image/png",
						quality: 1,
					})
					const jpegBlob = Array.isArray(converted) ? converted[0] : converted
					if (!cancelled && jpegBlob instanceof Blob) {
						convertedUrl = URL.createObjectURL(jpegBlob)
						setPreviewUrl(convertedUrl)
					}
				} catch {
					if (!cancelled) setPreviewUrl(null)
				}
			})()
		}

		return () => {
			cancelled = true
			if (convertedUrl) URL.revokeObjectURL(convertedUrl)
		}
	}, [previewPhoto])

	useEffect(() => {
		window.dispatchEvent(
			new CustomEvent("photomap-preview-state", {
				detail: { open: Boolean(previewPhotoId) },
			}),
		)
		if (!previewPhotoId) return
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				setPreviewPhotoId(null)
				setPreviewClusterIds(null)
				return
			}
			if (event.key === "ArrowLeft") {
				event.preventDefault()
				event.stopPropagation()
				navigatePreview(-1)
				return
			}
			if (event.key === "ArrowRight") {
				event.preventDefault()
				event.stopPropagation()
				navigatePreview(1)
				return
			}
		}
		window.addEventListener("keydown", handleKeyDown, true)
		return () => window.removeEventListener("keydown", handleKeyDown, true)
	}, [navigatePreview, previewPhotoId])

	return (
		<div className="pm-shell">
			{previewPhoto && (previewPhoto.originalUrl || previewPhoto.thumbnail) && (
				<div
					role="dialog"
					aria-modal="true"
					className="pm-photo-preview"
					onKeyDown={(event) => {
						if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
							event.preventDefault()
							event.stopPropagation()
							navigatePreview(event.key === "ArrowLeft" ? -1 : 1)
						}
					}}
					onClick={() => {
						setPreviewPhotoId(null)
						setPreviewClusterIds(null)
					}}
				>
					<div
						className="pm-photo-preview-toolbar"
						onClick={(event) => event.stopPropagation()}
					>
						<button
							type="button"
							onClick={() => navigatePreview(-1)}
							title="上一張重疊照片"
						>
							←
						</button>
						<button
							type="button"
							onClick={() =>
								setPreviewScale((scale) => Math.max(0.5, scale - 0.25))
							}
							title="縮小"
						>
							−
						</button>
						<button
							type="button"
							onClick={() => setPreviewScale(1)}
							title="適應螢幕"
						>
							{Math.round(previewScale * 100)}%
						</button>
						<button
							type="button"
							onClick={() =>
								setPreviewScale((scale) => Math.min(3, scale + 0.25))
							}
							title="放大"
						>
							＋
						</button>
						<button
							type="button"
							onClick={() => navigatePreview(1)}
							title="下一張重疊照片"
						>
							→
						</button>
					</div>
					<button
						type="button"
						className="pm-photo-preview-close"
						onClick={() => {
							setPreviewPhotoId(null)
							setPreviewClusterIds(null)
						}}
						aria-label="關閉放大照片"
					>
						<X size={20} />
					</button>
					<img
						className="pm-photo-preview-image"
						style={{
							transform: `scale(${previewScale})`,
						}}
						src={
							previewUrl ??
							(previewPhoto.originalUrl || previewPhoto.thumbnail) ??
							undefined
						}
						alt={previewPhoto.name}
						onError={() => {
							if (!previewPhoto.originalUrl && previewPhoto.thumbnail) {
								setPreviewUrl(previewPhoto.thumbnail)
							}
						}}
						onClick={(event) => event.stopPropagation()}
					/>
				</div>
			)}
			{/* Fallback folder input for browsers without the File System Access API */}
			<input
				ref={folderInputRef}
				type="file"
				multiple
				hidden
				onChange={handleFallbackFolderChange}
			/>

			{/* Left Sidebar */}
			<aside className="pm-sidebar">
				<header className="pm-header">
					<div className="pm-brand">
						<div className="pm-logo">
							<MapIcon size={18} />
						</div>
						<div>
							<h1>PhotoMap</h1>
							<p>本機照片地圖與路線工具</p>
						</div>
					</div>
					<span className="pm-local-badge" title="所有照片僅在瀏覽器本機解析">
						<ShieldCheck size={12} /> 本機離線處理
					</span>
				</header>

				{/* Fixed folder */}
				<div className="pm-upload-bar pm-folder-bar">
					{folderName && (
						<div className="pm-folder-current" title={folderName}>
							<FolderOpen size={14} />
							<span className="pm-folder-name">{folderName}</span>
						</div>
					)}
					<div className="pm-folder-actions">
						{folderNeedsGrant ? (
							<button
								type="button"
								className="pm-btn-primary"
								onClick={() => void handleResumeFolder()}
								disabled={Boolean(parsing)}
							>
								<FolderOpen size={15} />
								<span>繼續使用此資料夾</span>
							</button>
						) : folderName ? (
							<button
								type="button"
								className="pm-btn-primary"
								onClick={() => void handleRescanFolder()}
								disabled={Boolean(parsing)}
							>
								<RefreshCw size={15} />
								<span>重新掃描</span>
							</button>
						) : (
							<button
								type="button"
								className="pm-btn-primary"
								onClick={() => void handlePickFolder()}
								disabled={Boolean(parsing)}
							>
								<FolderOpen size={15} />
								<span>選擇資料夾</span>
							</button>
						)}
						{folderName && (
							<button
								type="button"
								className="pm-btn-secondary"
								onClick={() => void handlePickFolder()}
								disabled={Boolean(parsing)}
							>
								<span>更換資料夾</span>
							</button>
						)}
					</div>
				</div>

				{/* Parsing progress */}
				{parsing && (
					<div className="pm-progress">
						<div className="pm-progress-head">
							<span>
								<Loader2 size={13} className="pm-spin" /> 正在解析 EXIF 與縮圖…
							</span>
							<strong>
								{parsing.total > 0
									? `${parsing.done} / ${parsing.total}`
									: "掃描中"}
							</strong>
						</div>
						<div className="pm-progress-track">
							<div
								className="pm-progress-fill"
								style={{
									width:
										parsing.total > 0
											? `${Math.round((parsing.done / parsing.total) * 100)}%`
											: "35%",
								}}
							/>
						</div>
						<div className="pm-progress-file">
							<span>{parsing.currentName}</span>
						</div>
					</div>
				)}
				{/* Notice banner */}
				{notice && (
					<div className={`pm-notice is-${notice.tone}`}>
						<span>{notice.message}</span>
						<button
							type="button"
							onClick={() => setNotice(null)}
							aria-label="關閉提示"
						>
							<X size={13} />
						</button>
					</div>
				)}

				{/* Filters */}
				{(photos.length > 0 || skippedFiles.length > 0) && (
					<>
						<FilterBar
							tab={tab}
							onChangeTab={setTab}
							keyword={keyword}
							onChangeKeyword={setKeyword}
							dateFrom={dateFrom}
							dateTo={dateTo}
							onChangeDateFrom={setDateFrom}
							onChangeDateTo={setDateTo}
							counts={counts}
							onClearFilters={() => {
								setKeyword("")
								setDateFrom("")
								setDateTo("")
							}}
						/>

						{/* Bulk toolbar */}
						{tab !== "skipped" && (
							<div className="pm-bulk-bar">
								<div className="pm-bulk-left">
									<button
										type="button"
										className="pm-bulk-btn"
										onClick={() => handleBulkSelect(true)}
									>
										<CheckSquare size={12} /> 全選
									</button>
									<button
										type="button"
										className="pm-bulk-btn"
										onClick={() => handleBulkSelect(false)}
									>
										<Square size={12} /> 全取消
									</button>
								</div>
								<button
									type="button"
									className="pm-bulk-btn is-danger"
									onClick={handleClearAll}
								>
									<Trash2 size={12} /> 清空清單
								</button>
							</div>
						)}
					</>
				)}

				{/* Main scrollable photo / skipped list */}
				<div className="pm-list-scroll">
					{photos.length === 0 && skippedFiles.length === 0 ? (
						<div className="pm-empty">
							<div className="pm-empty-icon">
								<FolderOpen size={26} />
							</div>
							<h3>選擇一個照片資料夾</h3>
							<p>
								指定固定資料夾後，會讀取其中的照片（含子資料夾），並在下次開啟時繼續使用同一個資料夾。
							</p>
							<button
								type="button"
								className="pm-btn-primary pm-empty-pick"
								onClick={() => void handlePickFolder()}
								disabled={Boolean(parsing)}
							>
								<FolderOpen size={15} />
								選擇資料夾
							</button>
							<div className="pm-empty-note">
								支援 JPG / PNG / WebP / HEIC / TIFF・無 GPS 照片也能手動補座標
							</div>
						</div>
					) : tab === "skipped" ? (
						<div className="pm-skipped-list">
							{skippedFiles.length === 0 ? (
								<div className="pm-list-empty">沒有被略過的檔案</div>
							) : (
								<>
									{skippedFiles.slice(0, listLimit).map((file) => (
										<div key={file.id} className="pm-skipped-card">
											<AlertTriangle size={16} className="pm-skipped-icon" />
											<div className="pm-skipped-body">
												<div
													className="pm-skipped-name"
													title={file.relativePath}
												>
													{file.name}
												</div>
												<div className="pm-skipped-reason">{file.reason}</div>
												<div className="pm-skipped-meta">
													{formatFileSize(file.size)}
												</div>
											</div>
										</div>
									))}
									{skippedFiles.length > listLimit && (
										<button
											type="button"
											className="pm-missing-jump"
											onClick={() => setListLimit((limit) => limit + 100)}
										>
											載入更多略過檔案（已顯示{" "}
											{Math.min(listLimit, skippedFiles.length)} /{" "}
											{skippedFiles.length}）
										</button>
									)}
								</>
							)}
						</div>
					) : (
						<div className="pm-card-list">
							{tab === "missing" && visibleListPhotos.length > 0 && (
								<div className="pm-missing-alert">
									<AlertTriangle size={14} />
									<span>
										這些照片不含有效 GPS 座標，預設<strong>略過不畫線</strong>
										。可點選下方按鈕直接在地圖上指定位置或輸入經緯度。
									</span>
								</div>
							)}

							{tab === "all" && totalMissingAll > 0 && (
								<button
									type="button"
									className="pm-missing-jump"
									onClick={() => setTab("missing")}
								>
									<AlertTriangle size={13} />
									<span>尚有 {totalMissingAll} 張照片缺少 GPS 定位資訊</span>
									<span className="pm-jump-cta">前往處理 →</span>
								</button>
							)}

							{visibleListPhotos.length === 0 ? (
								<div className="pm-list-empty">
									目前篩選條件下沒有符合的照片
								</div>
							) : (
								visibleListPhotos
									.slice(0, listLimit)
									.map((photo) => (
										<PhotoCard
											key={photo.id}
											photo={photo}
											routeInfo={routeInfoById.get(photo.id)}
											totalStops={route.orderedPhotos.length}
											isActive={activePhotoId === photo.id}
											isPicking={pickingPhotoId === photo.id}
											isPinnedCover={preferredCoverIds.includes(photo.id)}
											onToggleSelect={handleToggleSelect}
											onToggleCover={handleToggleCover}
											onFocus={handleFocusPhoto}
											onStartPick={(id) =>
												setPickingPhotoId((prev) => (prev === id ? null : id))
											}
											onSetManualCoord={handleSetManualCoord}
											onClearManualCoord={handleClearManualCoord}
											onRemove={handleRemovePhoto}
											onOpenPreview={handleOpenPreview}
										/>
									))
							)}
							{visibleListPhotos.length > listLimit && (
								<button
									type="button"
									className="pm-missing-jump"
									onClick={() => setListLimit((limit) => limit + 100)}
								>
									載入更多（已顯示{" "}
									{Math.min(listLimit, visibleListPhotos.length)} /{" "}
									{visibleListPhotos.length}）
								</button>
							)}
						</div>
					)}
				</div>
			</aside>

			{/* Right Interactive Map */}
			<main className="pm-main">
				<PhotoMap
					route={route}
					showRoute={showRoute}
					onToggleRoute={() => setShowRoute((v) => !v)}
					coverRule={clusterCoverRule}
					onChangeCoverRule={setClusterCoverRule}
					preferredCoverIds={preferredCoverIds}
					onSetClusterCover={handleSetClusterCover}
					activePhotoId={activePhotoId}
					onSelectPhoto={(id) => setActivePhotoId(id)}
					pickingPhoto={pickingPhoto}
					onPickCoordinate={handleSetManualCoord}
					onCancelPick={() => setPickingPhotoId(null)}
					focusRequest={focusRequest}
					fitBoundsNonce={fitBoundsNonce}
					onOpenPreview={handleOpenPreview}
					showMapRefresh={Boolean(pendingMapRefresh || parsing)}
					onRefreshMap={handleApplyPendingMapRefresh}
				/>
			</main>
		</div>
	)
}

export default App
