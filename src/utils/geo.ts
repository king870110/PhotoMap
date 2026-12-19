import type {
	ClusterCoverRule,
	OrderedPhoto,
	PhotoRecord,
	RouteCluster,
	RouteStats,
	VisualCluster,
	VisualRouteSegment,
} from "../types/photo"

const EARTH_RADIUS_M = 6371000

function toRad(deg: number): number {
	return (deg * Math.PI) / 180
}

function toDeg(rad: number): number {
	return (rad * 180) / Math.PI
}

/**
 * Validates latitude/longitude bounds and rejects exact (0, 0),
 * which cameras commonly write when GPS fails to lock.
 */
export function isValidCoord(
	lat: number | null | undefined,
	lng: number | null | undefined,
): lat is number {
	if (
		typeof lat !== "number" ||
		typeof lng !== "number" ||
		!Number.isFinite(lat) ||
		!Number.isFinite(lng)
	) {
		return false
	}
	if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
		return false
	}
	if (lat === 0 && lng === 0) {
		return false
	}
	return true
}

export function haversineMeters(
	lat1: number,
	lng1: number,
	lat2: number,
	lng2: number,
): number {
	const dLat = toRad(lat2 - lat1)
	const dLng = toRad(lng2 - lng1)
	const a =
		Math.sin(dLat / 2) ** 2 +
		Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2
	const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
	return EARTH_RADIUS_M * c
}

/**
 * Initial compass bearing (degrees clockwise from north, 0-360)
 * between two coordinates.
 */
export function computeBearingDeg(
	lat1: number,
	lng1: number,
	lat2: number,
	lng2: number,
): number {
	const phi1 = toRad(lat1)
	const phi2 = toRad(lat2)
	const dLambda = toRad(lng2 - lng1)
	const y = Math.sin(dLambda) * Math.cos(phi2)
	const x =
		Math.cos(phi1) * Math.sin(phi2) -
		Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda)
	return (toDeg(Math.atan2(y, x)) + 360) % 360
}

export function formatDistance(meters: number): string {
	if (meters < 1000) {
		return `${Math.round(meters)} m`
	}
	return `${(meters / 1000).toFixed(2)} km`
}

export function formatCoords(lat: number, lng: number, decimals = 6): string {
	return `${lat.toFixed(decimals)}, ${lng.toFixed(decimals)}`
}

export function formatFileSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function formatDateTime(timestamp: number | null): string {
	if (timestamp === null || !Number.isFinite(timestamp)) {
		return "未知時間"
	}
	const d = new Date(timestamp)
	if (Number.isNaN(d.getTime())) return "未知時間"
	const pad = (n: number) => String(n).padStart(2, "0")
	return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(
		d.getHours(),
	)}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export function formatTimeShort(timestamp: number | null): string {
	if (timestamp === null || !Number.isFinite(timestamp)) return "--:--"
	const d = new Date(timestamp)
	if (Number.isNaN(d.getTime())) return "--:--"
	const pad = (n: number) => String(n).padStart(2, "0")
	return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function formatDuration(ms: number): string {
	if (ms <= 0) return "0 分"
	const totalMinutes = Math.round(ms / 60000)
	if (totalMinutes < 60) return `${totalMinutes} 分`
	const hours = Math.floor(totalMinutes / 60)
	const mins = totalMinutes % 60
	if (hours < 24) return mins > 0 ? `${hours} 小時 ${mins} 分` : `${hours} 小時`
	const days = Math.floor(hours / 24)
	const remHours = hours % 24
	return remHours > 0 ? `${days} 天 ${remHours} 小時` : `${days} 天`
}

export function toLocalDateKey(timestamp: number | null): string | null {
	if (timestamp === null || !Number.isFinite(timestamp)) return null
	const d = new Date(timestamp)
	if (Number.isNaN(d.getTime())) return null
	const pad = (n: number) => String(n).padStart(2, "0")
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export interface RouteSegment {
	from: [number, number]
	to: [number, number]
	fromOrder: number
	toOrder: number
	distanceMeters: number
}

export interface ComputedRoute {
	orderedPhotos: OrderedPhoto[]
	clusters: RouteCluster[]
	segments: RouteSegment[]
	stats: RouteStats
}

/**
 * Sorts selected geolocated photos chronologically (oldest -> newest),
 * groups overlapping/very close coordinates into clusters so markers can fan out cleanly,
 * and skips zero-length polyline segments between identical clusters.
 */
export function computeRoute(
	photos: PhotoRecord[],
	overlapThresholdMeters = 15,
): ComputedRoute {
	const located = photos
		.filter(
			(p): p is PhotoRecord & { lat: number; lng: number } =>
				p.selected && isValidCoord(p.lat, p.lng),
		)
		.sort((a, b) => {
			const ta = a.takenAt ?? Number.MAX_SAFE_INTEGER
			const tb = b.takenAt ?? Number.MAX_SAFE_INTEGER
			if (ta !== tb) return ta - tb
			const nameCmp = a.name.localeCompare(b.name, "zh-Hant")
			if (nameCmp !== 0) return nameCmp
			return a.id.localeCompare(b.id)
		})

	// First pass: assign each photo to an existing nearby cluster or create a new one
	const clusterAnchors: {
		clusterId: number
		lat: number
		lng: number
		members: number[]
	}[] = []
	const photoClusterIds: number[] = []
	const spatialGrid = new Map<string, number[]>()
	const latCell = 0.002

	for (let i = 0; i < located.length; i++) {
		const p = located[i]
		const lngCell = latCell
		const latIndex = Math.floor(p.lat / latCell)
		const lngIndex = Math.floor(p.lng / lngCell)
		const candidates = new Set<number>()

		for (let latOffset = -1; latOffset <= 1; latOffset++) {
			for (let lngOffset = -1; lngOffset <= 1; lngOffset++) {
				const key = `${latIndex + latOffset},${lngIndex + lngOffset}`
				for (const clusterId of spatialGrid.get(key) ?? [])
					candidates.add(clusterId)
			}
		}

		let matchedCluster: (typeof clusterAnchors)[number] | undefined
		let nearestDistance = Infinity
		for (const clusterId of candidates) {
			const candidate = clusterAnchors[clusterId]
			const distance = haversineMeters(
				candidate.lat,
				candidate.lng,
				p.lat,
				p.lng,
			)
			if (distance <= overlapThresholdMeters && distance < nearestDistance) {
				matchedCluster = candidate
				nearestDistance = distance
			}
		}
		if (!matchedCluster) {
			matchedCluster = {
				clusterId: clusterAnchors.length,
				lat: p.lat,
				lng: p.lng,
				members: [],
			}
			clusterAnchors.push(matchedCluster)
		}
		matchedCluster.members.push(i)
		photoClusterIds.push(matchedCluster.clusterId)

		const memberLatIndex = Math.floor(matchedCluster.lat / latCell)
		const memberLngIndex = Math.floor(matchedCluster.lng / latCell)
		const memberKey = `${memberLatIndex},${memberLngIndex}`
		const memberIds = spatialGrid.get(memberKey)
		if (memberIds) {
			if (!memberIds.includes(matchedCluster.clusterId))
				memberIds.push(matchedCluster.clusterId)
		} else {
			spatialGrid.set(memberKey, [matchedCluster.clusterId])
		}
	}

	const orderedPhotos: OrderedPhoto[] = located.map((p, idx) => {
		const clusterId = photoClusterIds[idx]
		const cluster = clusterAnchors[clusterId]
		return {
			...p,
			order: idx + 1,
			clusterId,
			clusterIndex: cluster.members.indexOf(idx),
			clusterSize: cluster.members.length,
		}
	})

	const clusters: RouteCluster[] = clusterAnchors.map((c) => ({
		clusterId: c.clusterId,
		lat: c.lat,
		lng: c.lng,
		items: c.members.map((idx) => orderedPhotos[idx]),
	}))

	// Build route segments connecting distinct consecutive locations
	const segments: RouteSegment[] = []
	let totalDistanceMeters = 0
	for (let i = 1; i < orderedPhotos.length; i++) {
		const prev = orderedPhotos[i - 1]
		const curr = orderedPhotos[i]
		if (prev.clusterId === curr.clusterId) {
			// Same spot — skip overlapping zero-length segment
			continue
		}
		const dist = haversineMeters(prev.lat, prev.lng, curr.lat, curr.lng)
		totalDistanceMeters += dist
		segments.push({
			from: [prev.lat, prev.lng],
			to: [curr.lat, curr.lng],
			fromOrder: prev.order,
			toOrder: curr.order,
			distanceMeters: dist,
		})
	}

	const validTimes = orderedPhotos
		.map((p) => p.takenAt)
		.filter((t): t is number => t !== null && Number.isFinite(t))

	const stats: RouteStats = {
		stopCount: orderedPhotos.length,
		distinctLocationCount: clusters.length,
		overlapClusterCount: clusters.filter((c) => c.items.length > 1).length,
		totalDistanceMeters,
		startTime: validTimes.length > 0 ? validTimes[0] : null,
		endTime: validTimes.length > 0 ? validTimes[validTimes.length - 1] : null,
	}

	return { orderedPhotos, clusters, segments, stats }
}

/**
 * Projects a geographic coordinate into Web Mercator world pixel space
 * at the given zoom level (256px tile convention).
 */
export function latLngToWorldPx(
	lat: number,
	lng: number,
	zoom: number,
): [number, number] {
	const scale = 256 * Math.pow(2, zoom)
	const sinLat = Math.sin((lat * Math.PI) / 180)
	const clampedSin = Math.max(-0.9999, Math.min(0.9999, sinLat))
	const x = ((lng + 180) / 360) * scale
	const y =
		(0.5 - Math.log((1 + clampedSin) / (1 - clampedSin)) / (4 * Math.PI)) *
		scale
	return [x, y]
}

function pickCoverPhoto(
	items: OrderedPhoto[],
	coverRule: ClusterCoverRule,
	preferredCoverIds: string[],
): { coverPhoto: OrderedPhoto; isUserPinnedCover: boolean } {
	// Check most recently pinned cover photo first
	for (let i = preferredCoverIds.length - 1; i >= 0; i--) {
		const pinnedId = preferredCoverIds[i]
		const match = items.find((item) => item.id === pinnedId)
		if (match) {
			return { coverPhoto: match, isUserPinnedCover: true }
		}
	}

	// Fallback to earliest/latest, preferring a photo with a valid thumbnail
	if (coverRule === "latest") {
		const withThumb = [...items]
			.reverse()
			.find((item) => Boolean(item.thumbnail))
		return {
			coverPhoto: withThumb ?? items[items.length - 1],
			isUserPinnedCover: false,
		}
	}

	const withThumb = items.find((item) => Boolean(item.thumbnail))
	return {
		coverPhoto: withThumb ?? items[0],
		isUserPinnedCover: false,
	}
}

export interface VisualClusterResult {
	visualClusters: VisualCluster[]
	visualSegments: VisualRouteSegment[]
}

/**
 * Groups ordered photos into screen-space clusters at the current zoom level.
 * Zooming out merges nearby photos into a single marker with a selectable cover image;
 * zooming in splits clusters apart into individual stops.
 */
export function computeVisualClusters(
	orderedPhotos: OrderedPhoto[],
	zoom: number,
	radiusPx: number,
	coverRule: ClusterCoverRule,
	preferredCoverIds: string[],
): VisualClusterResult {
	if (orderedPhotos.length === 0) {
		return { visualClusters: [], visualSegments: [] }
	}

	const groups: {
		anchorX: number
		anchorY: number
		sumLat: number
		sumLng: number
		items: OrderedPhoto[]
	}[] = []

	const spatialGrid = new Map<string, (typeof groups)[number][]>()

	for (const photo of orderedPhotos) {
		const [px, py] = latLngToWorldPx(photo.lat, photo.lng, zoom)
		const cellX = Math.floor(px / radiusPx)
		const cellY = Math.floor(py / radiusPx)
		let bestGroup: (typeof groups)[number] | null = null
		let bestDist = Infinity

		for (let offsetY = -1; offsetY <= 1; offsetY++) {
			for (let offsetX = -1; offsetX <= 1; offsetX++) {
				const candidates =
					spatialGrid.get(`${cellX + offsetX},${cellY + offsetY}`) ?? []
				for (const g of candidates) {
					const dx = g.anchorX - px
					const dy = g.anchorY - py
					const dist = Math.hypot(dx, dy)
					if (dist <= radiusPx && dist < bestDist) {
						bestDist = dist
						bestGroup = g
					}
				}
			}
		}

		if (bestGroup) {
			bestGroup.sumLat += photo.lat
			bestGroup.sumLng += photo.lng
			bestGroup.items.push(photo)
		} else {
			const newGroup = {
				anchorX: px,
				anchorY: py,
				sumLat: photo.lat,
				sumLng: photo.lng,
				items: [photo],
			}
			groups.push(newGroup)
			const newCellX = Math.floor(px / radiusPx)
			const newCellY = Math.floor(py / radiusPx)
			const key = `${newCellX},${newCellY}`
			const bucket = spatialGrid.get(key)
			if (bucket) bucket.push(newGroup)
			else spatialGrid.set(key, [newGroup])
		}
	}

	const clusterByPhotoId = new Map<string, VisualCluster>()

	const visualClusters: VisualCluster[] = groups.map((g) => {
		const items = g.items
		const count = items.length
		const lat = g.sumLat / count
		const lng = g.sumLng / count
		const visualId = items.map((i) => i.id).join("|")
		const { coverPhoto, isUserPinnedCover } = pickCoverPhoto(
			items,
			coverRule,
			preferredCoverIds,
		)
		const minOrder = items[0].order
		const maxOrder = items[items.length - 1].order

		const cluster: VisualCluster = {
			visualId,
			lat,
			lng,
			items,
			coverPhoto,
			isUserPinnedCover,
			minOrder,
			maxOrder,
		}

		for (const item of items) {
			clusterByPhotoId.set(item.id, cluster)
		}
		return cluster
	})

	// Build route segments between distinct visual clusters in chronological order
	const visualSegments: VisualRouteSegment[] = []
	for (let i = 1; i < orderedPhotos.length; i++) {
		const prevCluster = clusterByPhotoId.get(orderedPhotos[i - 1].id)
		const currCluster = clusterByPhotoId.get(orderedPhotos[i].id)
		if (!prevCluster || !currCluster) continue
		if (prevCluster.visualId === currCluster.visualId) continue

		const fromLabel =
			prevCluster.items.length === 1
				? `#${prevCluster.minOrder}`
				: `#${prevCluster.minOrder}–${prevCluster.maxOrder}`
		const toLabel =
			currCluster.items.length === 1
				? `#${currCluster.minOrder}`
				: `#${currCluster.minOrder}–${currCluster.maxOrder}`

		visualSegments.push({
			from: [prevCluster.lat, prevCluster.lng],
			to: [currCluster.lat, currCluster.lng],
			fromLabel,
			toLabel,
			distanceMeters: haversineMeters(
				prevCluster.lat,
				prevCluster.lng,
				currCluster.lat,
				currCluster.lng,
			),
		})
	}

	return { visualClusters, visualSegments }
}
