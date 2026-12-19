export type CoordSource = 'exif' | 'manual' | 'none';
export type TimeSource = 'exif' | 'file';
export type FilterTab = 'all' | 'located' | 'missing' | 'skipped';
export type MarkerMode = 'number' | 'thumbnail';
export type MapStyleId = 'positron' | 'osm' | 'offline';
export type ClusterCoverRule = 'earliest' | 'latest';

export interface PhotoRecord {
  id: string;
  name: string;
  relativePath: string;
  size: number;
  mimeType: string;
  lat: number | null;
  lng: number | null;
  coordSource: CoordSource;
  takenAt: number | null;
  takenAtIso: string | null;
  timeSource: TimeSource;
  thumbnail: string | null;
  selected: boolean;
  cameraModel?: string;
  width?: number;
  height?: number;
  isDemo?: boolean;
  source?: 'upload' | 'folder' | 'demo';
}

export interface SkippedFile {
  id: string;
  name: string;
  relativePath: string;
  size: number;
  reason: string;
}

export interface OrderedPhoto extends PhotoRecord {
  lat: number;
  lng: number;
  order: number;        // 1-based chronological order
  clusterId: number;    // Shared id for photos at same/near-identical coordinates
  clusterIndex: number; // 0-based index within cluster
  clusterSize: number;  // Total photos in this cluster
}

export interface RouteCluster {
  clusterId: number;
  lat: number;
  lng: number;
  items: OrderedPhoto[];
}

export interface VisualCluster {
  visualId: string;
  lat: number;
  lng: number;
  items: OrderedPhoto[];
  coverPhoto: OrderedPhoto;
  isUserPinnedCover: boolean;
  minOrder: number;
  maxOrder: number;
}

export interface VisualRouteSegment {
  from: [number, number];
  to: [number, number];
  fromLabel: string;
  toLabel: string;
  distanceMeters: number;
}

export interface RouteStats {
  stopCount: number;
  distinctLocationCount: number;
  overlapClusterCount: number;
  totalDistanceMeters: number;
  startTime: number | null;
  endTime: number | null;
}

export interface ParseProgress {
  done: number;
  total: number;
  currentName: string;
}
