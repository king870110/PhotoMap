import type {
  OrderedPhoto,
  PhotoRecord,
  RouteCluster,
  RouteStats,
} from '../types/photo';

const EARTH_RADIUS_M = 6371000;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function toDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

/**
 * Validates latitude/longitude bounds and rejects exact (0, 0),
 * which cameras commonly write when GPS fails to lock.
 */
export function isValidCoord(
  lat: number | null | undefined,
  lng: number | null | undefined
): lat is number {
  if (
    typeof lat !== 'number' ||
    typeof lng !== 'number' ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng)
  ) {
    return false;
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return false;
  }
  if (lat === 0 && lng === 0) {
    return false;
  }
  return true;
}

export function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_M * c;
}

/**
 * Initial compass bearing (degrees clockwise from north, 0-360)
 * between two coordinates.
 */
export function computeBearingDeg(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dLambda = toRad(lng2 - lng1);
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export function formatDistance(meters: number): string {
  if (meters < 1000) {
    return `${Math.round(meters)} m`;
  }
  return `${(meters / 1000).toFixed(2)} km`;
}

export function formatCoords(lat: number, lng: number, decimals = 6): string {
  return `${lat.toFixed(decimals)}, ${lng.toFixed(decimals)}`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDateTime(timestamp: number | null): string {
  if (timestamp === null || !Number.isFinite(timestamp)) {
    return '未知時間';
  }
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return '未知時間';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatTimeShort(timestamp: number | null): string {
  if (timestamp === null || !Number.isFinite(timestamp)) return '--:--';
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return '--:--';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatDuration(ms: number): string {
  if (ms <= 0) return '0 分';
  const totalMinutes = Math.round(ms / 60000);
  if (totalMinutes < 60) return `${totalMinutes} 分`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours < 24) return mins > 0 ? `${hours} 小時 ${mins} 分` : `${hours} 小時`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days} 天 ${remHours} 小時` : `${days} 天`;
}

export function toLocalDateKey(timestamp: number | null): string | null {
  if (timestamp === null || !Number.isFinite(timestamp)) return null;
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export interface RouteSegment {
  from: [number, number];
  to: [number, number];
  fromOrder: number;
  toOrder: number;
  distanceMeters: number;
}

export interface ComputedRoute {
  orderedPhotos: OrderedPhoto[];
  clusters: RouteCluster[];
  segments: RouteSegment[];
  stats: RouteStats;
}

/**
 * Sorts selected geolocated photos chronologically (oldest -> newest),
 * groups overlapping/very close coordinates into clusters so markers can fan out cleanly,
 * and skips zero-length polyline segments between identical clusters.
 */
export function computeRoute(
  photos: PhotoRecord[],
  overlapThresholdMeters = 15
): ComputedRoute {
  const located = photos
    .filter(
      (p): p is PhotoRecord & { lat: number; lng: number } =>
        p.selected && isValidCoord(p.lat, p.lng)
    )
    .sort((a, b) => {
      const ta = a.takenAt ?? Number.MAX_SAFE_INTEGER;
      const tb = b.takenAt ?? Number.MAX_SAFE_INTEGER;
      if (ta !== tb) return ta - tb;
      const nameCmp = a.name.localeCompare(b.name, 'zh-Hant');
      if (nameCmp !== 0) return nameCmp;
      return a.id.localeCompare(b.id);
    });

  // First pass: assign each photo to an existing nearby cluster or create a new one
  const clusterAnchors: { clusterId: number; lat: number; lng: number; members: number[] }[] = [];
  const photoClusterIds: number[] = [];

  for (let i = 0; i < located.length; i++) {
    const p = located[i];
    let matchedCluster = clusterAnchors.find(
      (c) => haversineMeters(c.lat, c.lng, p.lat, p.lng) <= overlapThresholdMeters
    );
    if (!matchedCluster) {
      matchedCluster = {
        clusterId: clusterAnchors.length,
        lat: p.lat,
        lng: p.lng,
        members: [],
      };
      clusterAnchors.push(matchedCluster);
    }
    matchedCluster.members.push(i);
    photoClusterIds.push(matchedCluster.clusterId);
  }

  const orderedPhotos: OrderedPhoto[] = located.map((p, idx) => {
    const clusterId = photoClusterIds[idx];
    const cluster = clusterAnchors[clusterId];
    return {
      ...p,
      order: idx + 1,
      clusterId,
      clusterIndex: cluster.members.indexOf(idx),
      clusterSize: cluster.members.length,
    };
  });

  const clusters: RouteCluster[] = clusterAnchors.map((c) => ({
    clusterId: c.clusterId,
    lat: c.lat,
    lng: c.lng,
    items: c.members.map((idx) => orderedPhotos[idx]),
  }));

  // Build route segments connecting distinct consecutive locations
  const segments: RouteSegment[] = [];
  let totalDistanceMeters = 0;
  for (let i = 1; i < orderedPhotos.length; i++) {
    const prev = orderedPhotos[i - 1];
    const curr = orderedPhotos[i];
    if (prev.clusterId === curr.clusterId) {
      // Same spot — skip overlapping zero-length segment
      continue;
    }
    const dist = haversineMeters(prev.lat, prev.lng, curr.lat, curr.lng);
    totalDistanceMeters += dist;
    segments.push({
      from: [prev.lat, prev.lng],
      to: [curr.lat, curr.lng],
      fromOrder: prev.order,
      toOrder: curr.order,
      distanceMeters: dist,
    });
  }

  const validTimes = orderedPhotos
    .map((p) => p.takenAt)
    .filter((t): t is number => t !== null && Number.isFinite(t));

  const stats: RouteStats = {
    stopCount: orderedPhotos.length,
    distinctLocationCount: clusters.length,
    overlapClusterCount: clusters.filter((c) => c.items.length > 1).length,
    totalDistanceMeters,
    startTime: validTimes.length > 0 ? validTimes[0] : null,
    endTime: validTimes.length > 0 ? validTimes[validTimes.length - 1] : null,
  };

  return { orderedPhotos, clusters, segments, stats };
}
