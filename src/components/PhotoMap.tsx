import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  Crosshair,
  Eye,
  EyeOff,
  Grid2x2,
  Hash,
  Image as ImageIcon,
  Layers,
  Maximize2,
  Star,
  X,
} from 'lucide-react';
import type {
  ClusterCoverRule,
  MapStyleId,
  MarkerMode,
  OrderedPhoto,
  PhotoRecord,
  VisualCluster,
} from '../types/photo';
import {
  computeBearingDeg,
  computeVisualClusters,
  formatCoords,
  formatDateTime,
  formatDistance,
  formatDuration,
  haversineMeters,
  type ComputedRoute,
} from '../utils/geo';
import { RoutePlayer } from './RoutePlayer';

interface PhotoMapProps {
  route: ComputedRoute;
  showRoute: boolean;
  onToggleRoute: () => void;
  markerMode: MarkerMode;
  onChangeMarkerMode: (mode: MarkerMode) => void;
  clusteringEnabled: boolean;
  onToggleClustering: () => void;
  coverRule: ClusterCoverRule;
  onChangeCoverRule: (rule: ClusterCoverRule) => void;
  preferredCoverIds: string[];
  onSetClusterCover: (photoId: string) => void;
  activePhotoId: string | null;
  onSelectPhoto: (id: string) => void;
  pickingPhoto: PhotoRecord | null;
  onPickCoordinate: (photoId: string, lat: number, lng: number) => void;
  onCancelPick: () => void;
  focusRequest: { id: string; nonce: number } | null;
  fitBoundsNonce: number;
}

const DEFAULT_CENTER: [number, number] = [25.035, 121.545];
const DEFAULT_ZOOM = 13;
const CLUSTER_RADIUS_PX = 72;
const UNCLUSTER_ZOOM = 18; // At zoom 18+, show all points individually (and fan out exact overlaps)
const SPEED_OPTIONS = [0.5, 1, 2, 4];

function computeLegDurationsSec(photos: OrderedPhoto[]): number[] {
  const durations: number[] = [];
  for (let i = 0; i < photos.length - 1; i++) {
    const a = photos[i];
    const b = photos[i + 1];
    const dist = haversineMeters(a.lat, a.lng, b.lat, b.lng);
    if (dist < 15) {
      // Same spot: brief pause so the photo transition is still visible
      durations.push(0.7);
      continue;
    }
    if (
      a.takenAt !== null &&
      b.takenAt !== null &&
      b.takenAt > a.takenAt
    ) {
      const minutes = (b.takenAt - a.takenAt) / 60_000;
      const weighted = Math.sqrt(minutes) * 0.18;
      durations.push(Math.max(0.85, Math.min(2.6, weighted)));
    } else {
      durations.push(1.1);
    }
  }
  return durations;
}

function buildTravelerIcon(photo: OrderedPhoto): L.DivIcon {
  const inner = photo.thumbnail
    ? `<img src="${escapeHtml(photo.thumbnail)}" alt="" />`
    : `<span>${photo.order}</span>`;
  return L.divIcon({
    className: 'pm-traveler-wrapper',
    html: `
      <div class="pm-traveler">
        <div class="pm-traveler-pulse"></div>
        <div class="pm-traveler-core">${inner}</div>
        <span class="pm-traveler-badge">#${photo.order}</span>
      </div>
    `,
    iconSize: [44, 44],
    iconAnchor: [22, 22],
  });
}

// Inline SVG grid tile data URI so the map remains usable completely offline
const OFFLINE_GRID_TILE = `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
    <rect width="256" height="256" fill="#f1f5f9"/>
    <path d="M64 0V256M128 0V256M192 0V256M0 64H256M0 128H256M0 192H256" stroke="#e2e8f0" stroke-width="1"/>
    <path d="M0 0H256V256" fill="none" stroke="#cbd5e1" stroke-width="1.5"/>
  </svg>`
)}`;

const MAP_STYLE_LABELS: Record<MapStyleId, string> = {
  osm: 'OpenStreetMap',
  positron: '簡潔淺色',
  offline: '離線網格',
};

const COVER_RULE_LABELS: Record<ClusterCoverRule, string> = {
  earliest: '封面：最早',
  latest: '封面：最新',
};

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getMarkerColor(order: number, total: number): string {
  if (total === 1) return '#0f766e';
  if (order === 1) return '#059669'; // start
  if (order === total) return '#e11d48'; // end
  return '#0f766e'; // middle
}

function getClusterAccentColor(cluster: VisualCluster, total: number): string {
  if (cluster.minOrder === 1 && cluster.maxOrder < total) return '#059669';
  if (cluster.maxOrder === total && cluster.minOrder > 1) return '#e11d48';
  return '#0f766e';
}

function createTileLayer(style: MapStyleId): L.TileLayer {
  if (style === 'osm') {
    return L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
    });
  }
  if (style === 'offline') {
    return L.tileLayer(OFFLINE_GRID_TILE, {
      maxZoom: 19,
      attribution: '離線網格底圖（無外部連線）',
    });
  }
  return L.tileLayer(
    'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
    {
      maxZoom: 20,
      subdomains: 'abcd',
      attribution: '&copy; OpenStreetMap &copy; CARTO',
    }
  );
}

function buildMarkerIcon(
  photo: OrderedPhoto,
  total: number,
  mode: MarkerMode,
  isActive: boolean
): L.DivIcon {
  const color = getMarkerColor(photo.order, total);
  const activeClass = isActive ? ' is-active' : '';
  const manualClass = photo.coordSource === 'manual' ? ' is-manual' : '';

  if (mode === 'thumbnail' && photo.thumbnail) {
    return L.divIcon({
      className: 'pm-marker-wrapper',
      html: `
        <div class="pm-thumb-marker${activeClass}${manualClass}" style="--pin-color:${color}">
          <img src="${escapeHtml(photo.thumbnail)}" alt="${escapeHtml(photo.name)}" />
          <span class="pm-thumb-order">${photo.order}</span>
        </div>
      `,
      iconSize: [46, 46],
      iconAnchor: [23, 23],
      popupAnchor: [0, -26],
      tooltipAnchor: [0, -24],
    });
  }

  return L.divIcon({
    className: 'pm-marker-wrapper',
    html: `
      <div class="pm-num-marker${activeClass}${manualClass}" style="--pin-color:${color}">
        <span>${photo.order}</span>
      </div>
    `,
    iconSize: [32, 32],
    iconAnchor: [16, 16],
    popupAnchor: [0, -18],
    tooltipAnchor: [0, -16],
  });
}

function buildClusterIcon(
  cluster: VisualCluster,
  total: number,
  isActive: boolean
): L.DivIcon {
  const color = getClusterAccentColor(cluster, total);
  const cover = cluster.coverPhoto;
  const count = cluster.items.length;
  const activeClass = isActive ? ' is-active' : '';
  const pinnedDot = cluster.isUserPinnedCover
    ? `<span class="pm-cluster-pin" title="已自訂封面">★</span>`
    : '';
  const rangeLabel =
    cluster.minOrder === cluster.maxOrder
      ? `#${cluster.minOrder}`
      : `#${cluster.minOrder}–${cluster.maxOrder}`;

  const media = cover.thumbnail
    ? `<img src="${escapeHtml(cover.thumbnail)}" alt="${escapeHtml(cover.name)}" />`
    : `<div class="pm-cluster-noimg">${count}</div>`;

  return L.divIcon({
    className: 'pm-marker-wrapper',
    html: `
      <div class="pm-cluster-marker${activeClass}" style="--pin-color:${color}">
        <div class="pm-cluster-stack"></div>
        <div class="pm-cluster-card">
          ${media}
          ${pinnedDot}
          <span class="pm-cluster-range">${rangeLabel}</span>
        </div>
        <span class="pm-cluster-count">${count}</span>
      </div>
    `,
    iconSize: [58, 58],
    iconAnchor: [29, 29],
    popupAnchor: [0, -32],
    tooltipAnchor: [0, -30],
  });
}

function buildTooltipHtml(photo: OrderedPhoto, total: number): string {
  const color = getMarkerColor(photo.order, total);
  const thumb = photo.thumbnail
    ? `<img class="pm-tt-thumb" src="${escapeHtml(photo.thumbnail)}" alt="" />`
    : `<div class="pm-tt-thumb pm-tt-empty">無縮圖</div>`;
  return `
    <div class="pm-tooltip">
      ${thumb}
      <div class="pm-tt-info">
        <div class="pm-tt-title">
          <span class="pm-tt-badge" style="background:${color}">#${photo.order}</span>
          <span>${escapeHtml(photo.name)}</span>
        </div>
        <div class="pm-tt-time">${escapeHtml(formatDateTime(photo.takenAt))}</div>
        <div class="pm-tt-coord">${formatCoords(photo.lat, photo.lng, 5)}</div>
      </div>
    </div>
  `;
}

function buildClusterTooltipHtml(cluster: VisualCluster, total: number): string {
  const color = getClusterAccentColor(cluster, total);
  const cover = cluster.coverPhoto;
  const thumb = cover.thumbnail
    ? `<img class="pm-tt-thumb" src="${escapeHtml(cover.thumbnail)}" alt="" />`
    : `<div class="pm-tt-thumb pm-tt-empty">${cluster.items.length}張</div>`;
  return `
    <div class="pm-tooltip">
      ${thumb}
      <div class="pm-tt-info">
        <div class="pm-tt-title">
          <span class="pm-tt-badge" style="background:${color}">${cluster.items.length} 張</span>
          <span>區域聚合點</span>
        </div>
        <div class="pm-tt-time">順序 #${cluster.minOrder} – #${cluster.maxOrder}・點擊可選擇封面</div>
        <div class="pm-tt-coord">目前封面：${escapeHtml(cover.name)}</div>
      </div>
    </div>
  `;
}

function buildPopupHtml(photo: OrderedPhoto, total: number): string {
  const color = getMarkerColor(photo.order, total);
  const coordText = formatCoords(photo.lat, photo.lng, 6);
  const coordBadge =
    photo.coordSource === 'manual'
      ? '<span class="pm-pop-chip is-manual">手動座標</span>'
      : '<span class="pm-pop-chip is-exif">EXIF 定位</span>';
  const timeBadge =
    photo.timeSource === 'file'
      ? '<span class="pm-pop-chip is-file-time">檔案時間</span>'
      : '<span class="pm-pop-chip is-exif-time">EXIF 時間</span>';
  const clusterNotice =
    photo.clusterSize > 1
      ? `<div class="pm-pop-cluster">此位置共有 ${photo.clusterSize} 張相近照片（目前展開顯示第 ${photo.clusterIndex + 1} 張）</div>`
      : '';
  const cameraRow = photo.cameraModel
    ? `<div class="pm-pop-row"><span>裝置</span><strong>${escapeHtml(photo.cameraModel)}</strong></div>`
    : '';
  const thumbBlock = photo.thumbnail
    ? `<img class="pm-pop-img" src="${escapeHtml(photo.thumbnail)}" alt="${escapeHtml(photo.name)}" />`
    : `<div class="pm-pop-img pm-pop-noimg">瀏覽器無法預覽此格式縮圖</div>`;

  return `
    <div class="pm-popup">
      <div class="pm-pop-media">
        ${thumbBlock}
        <span class="pm-pop-order" style="background:${color}">#${photo.order} / ${total}</span>
      </div>
      <div class="pm-pop-body">
        <div class="pm-pop-name" title="${escapeHtml(photo.name)}">${escapeHtml(photo.name)}</div>
        <div class="pm-pop-chips">${coordBadge}${timeBadge}</div>
        ${clusterNotice}
        <div class="pm-pop-meta">
          <div class="pm-pop-row"><span>時間</span><strong>${escapeHtml(formatDateTime(photo.takenAt))}</strong></div>
          <div class="pm-pop-row">
            <span>座標</span>
            <strong class="pm-pop-mono">${coordText}</strong>
          </div>
          ${cameraRow}
        </div>
        <button type="button" class="pm-copy-btn" data-copy-coord="${coordText}">複製經緯度</button>
      </div>
    </div>
  `;
}

function buildClusterPopupHtml(cluster: VisualCluster, total: number): string {
  const color = getClusterAccentColor(cluster, total);
  const encodedClusterId = escapeHtml(cluster.visualId);

  const itemsHtml = cluster.items
    .map((item) => {
      const isCover = item.id === cluster.coverPhoto.id;
      const thumb = item.thumbnail
        ? `<img class="pm-cl-thumb" src="${escapeHtml(item.thumbnail)}" alt="" />`
        : `<div class="pm-cl-thumb pm-cl-empty">無圖</div>`;
      const encodedId = escapeHtml(item.id);
      return `
        <div class="pm-cl-item${isCover ? ' is-cover' : ''}">
          <div class="pm-cl-thumb-wrap" data-focus-photo="${encodedId}" title="放大檢視此張">
            ${thumb}
            <span class="pm-cl-num" style="background:${getMarkerColor(item.order, total)}">${item.order}</span>
          </div>
          <div class="pm-cl-meta" data-focus-photo="${encodedId}">
            <div class="pm-cl-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</div>
            <div class="pm-cl-time">${escapeHtml(formatDateTime(item.takenAt))}</div>
          </div>
          <button
            type="button"
            class="pm-cl-cover-btn${isCover ? ' is-active' : ''}"
            data-set-cover="${encodedId}"
            data-cluster-id="${encodedClusterId}"
            title="${isCover ? '目前封面照片' : '設為此區封面照片'}"
          >
            ${isCover ? '★ 封面' : '設封面'}
          </button>
        </div>
      `;
    })
    .join('');

  return `
    <div class="pm-cluster-popup">
      <div class="pm-cl-head">
        <div>
          <span class="pm-cl-badge" style="background:${color}">${cluster.items.length} 張照片</span>
          <strong>區域聚合預覽</strong>
        </div>
        <span class="pm-cl-range-txt">#${cluster.minOrder} – #${cluster.maxOrder}</span>
      </div>
      <div class="pm-cl-hint">點「設封面」可切換此聚合點顯示的代表圖片</div>
      <div class="pm-cl-list">${itemsHtml}</div>
      <button type="button" class="pm-cl-zoom-btn" data-zoom-cluster="${encodedClusterId}">
        放大展開此區域（顯示更多點）
      </button>
    </div>
  `;
}

export const PhotoMap: React.FC<PhotoMapProps> = ({
  route,
  showRoute,
  onToggleRoute,
  markerMode,
  onChangeMarkerMode,
  clusteringEnabled,
  onToggleClustering,
  coverRule,
  onChangeCoverRule,
  preferredCoverIds,
  onSetClusterCover,
  activePhotoId,
  onSelectPhoto,
  pickingPhoto,
  onPickCoordinate,
  onCancelPick,
  focusRequest,
  fitBoundsNonce,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const routeLayerRef = useRef<L.LayerGroup | null>(null);
  const tetherLayerRef = useRef<L.LayerGroup | null>(null);
  const markerLayerRef = useRef<L.LayerGroup | null>(null);
  const animLayerRef = useRef<L.LayerGroup | null>(null);
  const animHaloRef = useRef<L.Polyline | null>(null);
  const animTrailRef = useRef<L.Polyline | null>(null);
  const animTravelerRef = useRef<L.Marker | null>(null);
  const animLastStopIdxRef = useRef<number>(-1);
  const animProgressRef = useRef<number>(0);
  const animRafRef = useRef<number | null>(null);
  const animLastFrameRef = useRef<number | null>(null);
  const animLastUiSyncRef = useRef<number>(0);

  const markersByIdRef = useRef<Map<string, L.Marker>>(new Map());
  const clusterMarkersByIdRef = useRef<Map<string, L.Marker>>(new Map());
  const visualClustersByIdRef = useRef<Map<string, VisualCluster>>(new Map());
  const pendingReopenClusterRef = useRef<string | null>(null);
  const pendingFocusPhotoRef = useRef<string | null>(null);

  const pickingPhotoRef = useRef<PhotoRecord | null>(null);
  const onPickRef = useRef(onPickCoordinate);
  const onSelectRef = useRef(onSelectPhoto);
  const onSetCoverRef = useRef(onSetClusterCover);
  const orderedPhotosRef = useRef<OrderedPhoto[]>([]);
  const lastFitSignatureRef = useRef<string>('');
  const lastFitNonceRef = useRef<number>(0);

  const [mapStyle, setMapStyle] = useState<MapStyleId>('osm');
  const [styleMenuOpen, setStyleMenuOpen] = useState(false);
  const [coverMenuOpen, setCoverMenuOpen] = useState(false);
  const [currentZoom, setCurrentZoom] = useState(DEFAULT_ZOOM);
  const [playerOpen, setPlayerOpen] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playProgress, setPlayProgress] = useState(0);
  const [playSpeed, setPlaySpeed] = useState(1);

  const legDurations = useMemo(
    () => computeLegDurationsSec(route.orderedPhotos),
    [route.orderedPhotos]
  );
  const legDurationsRef = useRef(legDurations);
  legDurationsRef.current = legDurations;
  const playSpeedRef = useRef(playSpeed);
  playSpeedRef.current = playSpeed;

  pickingPhotoRef.current = pickingPhoto;
  onPickRef.current = onPickCoordinate;
  onSelectRef.current = onSelectPhoto;
  onSetCoverRef.current = onSetClusterCover;
  orderedPhotosRef.current = route.orderedPhotos;

  const isClusteringActive = clusteringEnabled && currentZoom < UNCLUSTER_ZOOM;

  const visualData = useMemo(() => {
    if (!isClusteringActive) {
      return null;
    }
    return computeVisualClusters(
      route.orderedPhotos,
      currentZoom,
      CLUSTER_RADIUS_PX,
      coverRule,
      preferredCoverIds
    );
  }, [
    isClusteringActive,
    route.orderedPhotos,
    currentZoom,
    coverRule,
    preferredCoverIds,
  ]);

  // Initialize Leaflet map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      zoomControl: false,
    });

    L.control.zoom({ position: 'bottomright' }).addTo(map);

    const tiles = createTileLayer('osm').addTo(map);
    const routeLayer = L.layerGroup().addTo(map);
    const animLayer = L.layerGroup().addTo(map);
    const tetherLayer = L.layerGroup().addTo(map);
    const markerLayer = L.layerGroup().addTo(map);

    mapRef.current = map;
    tileLayerRef.current = tiles;
    routeLayerRef.current = routeLayer;
    animLayerRef.current = animLayer;
    tetherLayerRef.current = tetherLayer;
    markerLayerRef.current = markerLayer;

    map.on('zoomend', () => {
      setCurrentZoom(map.getZoom());
    });

    map.on('click', (e: L.LeafletMouseEvent) => {
      const target = pickingPhotoRef.current;
      if (!target) return;
      onPickRef.current(
        target.id,
        Number(e.latlng.lat.toFixed(6)),
        Number(e.latlng.lng.toFixed(6))
      );
    });

    // Delegate click events for buttons inside Leaflet popups
    const onContainerClick = (evt: MouseEvent) => {
      const target = evt.target as HTMLElement | null;
      if (!target) return;

      const copyBtn = target.closest<HTMLButtonElement>('[data-copy-coord]');
      if (copyBtn) {
        const coord = copyBtn.getAttribute('data-copy-coord');
        if (!coord) return;
        navigator.clipboard?.writeText(coord).then(
          () => {
            copyBtn.textContent = '已複製！';
            copyBtn.classList.add('is-copied');
            window.setTimeout(() => {
              copyBtn.textContent = '複製經緯度';
              copyBtn.classList.remove('is-copied');
            }, 1400);
          },
          () => {
            copyBtn.textContent = '複製失敗';
          }
        );
        return;
      }

      const coverBtn = target.closest<HTMLButtonElement>('[data-set-cover]');
      if (coverBtn) {
        const photoId = coverBtn.getAttribute('data-set-cover');
        const clusterId = coverBtn.getAttribute('data-cluster-id');
        if (photoId) {
          if (clusterId) pendingReopenClusterRef.current = clusterId;
          onSetCoverRef.current(photoId);
        }
        return;
      }

      const zoomClusterBtn =
        target.closest<HTMLButtonElement>('[data-zoom-cluster]');
      if (zoomClusterBtn) {
        const clusterId = zoomClusterBtn.getAttribute('data-zoom-cluster');
        if (!clusterId) return;
        const cluster = visualClustersByIdRef.current.get(clusterId);
        if (!cluster) return;
        map.closePopup();

        const bounds = L.latLngBounds(
          cluster.items.map((p) => [p.lat, p.lng] as [number, number])
        );
        const isTightOverlap =
          bounds.getNorthEast().distanceTo(bounds.getSouthWest()) < 25;
        if (isTightOverlap) {
          map.flyTo([cluster.lat, cluster.lng], UNCLUSTER_ZOOM, {
            duration: 0.45,
          });
        } else {
          const nextZoom = Math.min(
            UNCLUSTER_ZOOM,
            Math.max(map.getZoom() + 2, map.getBoundsZoom(bounds, false, L.point(80, 80)))
          );
          map.flyTo(bounds.getCenter(), nextZoom, { duration: 0.45 });
        }
        return;
      }

      const focusEl = target.closest<HTMLElement>('[data-focus-photo]');
      if (focusEl) {
        const photoId = focusEl.getAttribute('data-focus-photo');
        if (!photoId) return;
        const photo = orderedPhotosRef.current.find((p) => p.id === photoId);
        if (!photo) return;
        onSelectRef.current(photo.id);
        map.closePopup();
        pendingFocusPhotoRef.current = photo.id;
        map.flyTo([photo.lat, photo.lng], UNCLUSTER_ZOOM, { duration: 0.45 });
        window.setTimeout(() => {
          if (pendingFocusPhotoRef.current === photo.id) {
            markersByIdRef.current.get(photo.id)?.openPopup();
            pendingFocusPhotoRef.current = null;
          }
        }, 520);
      }
    };

    const el = containerRef.current;
    el.addEventListener('click', onContainerClick);

    return () => {
      el.removeEventListener('click', onContainerClick);
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Swap tile layer when style changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
    }
    tileLayerRef.current = createTileLayer(mapStyle).addTo(map);
    tileLayerRef.current.bringToBack();
  }, [mapStyle]);

  // Escape key exits coordinate picking mode
  useEffect(() => {
    if (!pickingPhoto) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCancelPick();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pickingPhoto, onCancelPick]);

  // Render route polylines & directional arrows (cluster-aware when zoomed out)
  useEffect(() => {
    const map = mapRef.current;
    const routeLayer = routeLayerRef.current;
    if (!map || !routeLayer) return;

    routeLayer.clearLayers();
    if (!showRoute || playerOpen) return;

    const segmentsToDraw = visualData
      ? visualData.visualSegments.map((s) => ({
          from: s.from,
          to: s.to,
          label: `${s.fromLabel} → ${s.toLabel}・${formatDistance(s.distanceMeters)}`,
        }))
      : route.segments.map((s) => ({
          from: s.from,
          to: s.to,
          label: `#${s.fromOrder} → #${s.toOrder}・${formatDistance(s.distanceMeters)}`,
        }));

    segmentsToDraw.forEach((seg) => {
      const latlngs: [number, number][] = [seg.from, seg.to];

      L.polyline(latlngs, {
        color: '#ffffff',
        weight: 6.5,
        opacity: 0.85,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false,
      }).addTo(routeLayer);

      L.polyline(latlngs, {
        color: '#0f766e',
        weight: 3.5,
        opacity: 0.92,
        dashArray: '8 7',
        lineCap: 'round',
        lineJoin: 'round',
      })
        .bindTooltip(seg.label, {
          sticky: true,
          direction: 'top',
          className: 'pm-seg-tooltip',
        })
        .addTo(routeLayer);

      const p1 = map.latLngToLayerPoint(seg.from);
      const p2 = map.latLngToLayerPoint(seg.to);
      if (p1.distanceTo(p2) >= 54) {
        const midLat = (seg.from[0] + seg.to[0]) / 2;
        const midLng = (seg.from[1] + seg.to[1]) / 2;
        const bearing = computeBearingDeg(
          seg.from[0],
          seg.from[1],
          seg.to[0],
          seg.to[1]
        );
        const arrowIcon = L.divIcon({
          className: 'pm-arrow-wrapper',
          html: `<div class="pm-arrow" style="transform: rotate(${bearing}deg)">▲</div>`,
          iconSize: [14, 14],
          iconAnchor: [7, 7],
        });
        L.marker([midLat, midLng], {
          icon: arrowIcon,
          interactive: false,
          keyboard: false,
        }).addTo(routeLayer);
      }
    });
  }, [route, visualData, showRoute, playerOpen, currentZoom]);

  // Render markers: either zoom-clustered cover badges OR expanded individual/fanned markers
  useEffect(() => {
    const map = mapRef.current;
    const markerLayer = markerLayerRef.current;
    const tetherLayer = tetherLayerRef.current;
    if (!map || !markerLayer || !tetherLayer) return;

    markerLayer.clearLayers();
    tetherLayer.clearLayers();
    markersByIdRef.current.clear();
    clusterMarkersByIdRef.current.clear();
    visualClustersByIdRef.current.clear();

    const total = route.orderedPhotos.length;
    if (total === 0) return;

    if (visualData) {
      visualData.visualClusters.forEach((cluster) => {
        visualClustersByIdRef.current.set(cluster.visualId, cluster);

        if (cluster.items.length === 1) {
          const photo = cluster.items[0];
          const isActive = photo.id === activePhotoId;
          const marker = L.marker([photo.lat, photo.lng], {
            icon: buildMarkerIcon(photo, total, markerMode, isActive),
            zIndexOffset:
              isActive ? 1000 : photo.order === total ? 200 : photo.order,
          });
          marker.bindTooltip(buildTooltipHtml(photo, total), {
            direction: 'top',
            offset: [0, -6],
            className: 'pm-tooltip-shell',
            opacity: 1,
          });
          marker.bindPopup(buildPopupHtml(photo, total), {
            maxWidth: 270,
            className: 'pm-popup-shell',
          });
          marker.on('click', () => {
            if (pickingPhotoRef.current) return;
            onSelectRef.current(photo.id);
          });
          marker.addTo(markerLayer);
          markersByIdRef.current.set(photo.id, marker);
        } else {
          const containsActive = cluster.items.some(
            (i) => i.id === activePhotoId
          );
          const marker = L.marker([cluster.lat, cluster.lng], {
            icon: buildClusterIcon(cluster, total, containsActive),
            zIndexOffset: containsActive ? 900 : 300 + cluster.items.length,
          });
          marker.bindTooltip(buildClusterTooltipHtml(cluster, total), {
            direction: 'top',
            offset: [0, -8],
            className: 'pm-tooltip-shell',
            opacity: 1,
          });
          marker.bindPopup(buildClusterPopupHtml(cluster, total), {
            maxWidth: 310,
            className: 'pm-popup-shell pm-cluster-popup-shell',
          });
          marker.addTo(markerLayer);
          clusterMarkersByIdRef.current.set(cluster.visualId, marker);
        }
      });

      // Re-open cluster popup seamlessly after user picks a new cover image
      if (pendingReopenClusterRef.current) {
        const reopenId = pendingReopenClusterRef.current;
        pendingReopenClusterRef.current = null;
        const targetMarker = clusterMarkersByIdRef.current.get(reopenId);
        if (targetMarker) {
          targetMarker.openPopup();
        }
      }
      return;
    }

    // Fully expanded mode (clustering disabled OR zoom >= UNCLUSTER_ZOOM)
    const ringRadiusPx = markerMode === 'thumbnail' ? 36 : 26;

    route.clusters.forEach((cluster) => {
      const count = cluster.items.length;
      const anchorLatLng = L.latLng(cluster.lat, cluster.lng);
      const anchorPt = map.latLngToLayerPoint(anchorLatLng);

      if (count > 1) {
        L.circleMarker(anchorLatLng, {
          radius: 4.5,
          fillColor: '#0f172a',
          color: '#ffffff',
          weight: 2,
          fillOpacity: 0.9,
          interactive: false,
        }).addTo(tetherLayer);
      }

      cluster.items.forEach((photo, idx) => {
        let displayLatLng = L.latLng(photo.lat, photo.lng);

        if (count > 1) {
          const ringIndex = Math.floor(idx / 8);
          const idxInRing = idx % 8;
          const itemsInRing = Math.min(8, count - ringIndex * 8);
          const angle =
            (2 * Math.PI * idxInRing) / itemsInRing - Math.PI / 2;
          const radius = ringRadiusPx + ringIndex * (ringRadiusPx * 0.9);
          const offsetPt = L.point(
            anchorPt.x + Math.cos(angle) * radius,
            anchorPt.y + Math.sin(angle) * radius
          );
          displayLatLng = map.layerPointToLatLng(offsetPt);

          L.polyline([anchorLatLng, displayLatLng], {
            color: '#475569',
            weight: 1.5,
            opacity: 0.65,
            dashArray: '3 3',
            interactive: false,
          }).addTo(tetherLayer);
        }

        const isActive = photo.id === activePhotoId;
        const marker = L.marker(displayLatLng, {
          icon: buildMarkerIcon(photo, total, markerMode, isActive),
          zIndexOffset:
            isActive ? 1000 : photo.order === total ? 200 : photo.order,
        });

        marker.bindTooltip(buildTooltipHtml(photo, total), {
          direction: 'top',
          offset: [0, -6],
          className: 'pm-tooltip-shell',
          opacity: 1,
        });

        marker.bindPopup(buildPopupHtml(photo, total), {
          maxWidth: 270,
          className: 'pm-popup-shell',
        });

        marker.on('click', () => {
          if (pickingPhotoRef.current) return;
          onSelectRef.current(photo.id);
        });

        marker.addTo(markerLayer);
        markersByIdRef.current.set(photo.id, marker);
      });
    });

    if (pendingFocusPhotoRef.current) {
      const targetMarker = markersByIdRef.current.get(
        pendingFocusPhotoRef.current
      );
      if (targetMarker) {
        targetMarker.openPopup();
        pendingFocusPhotoRef.current = null;
      }
    }
  }, [route, visualData, markerMode, activePhotoId, currentZoom]);

  // Fit bounds automatically on initial import or explicit fit trigger
  const fitSignature = useMemo(
    () =>
      route.orderedPhotos
        .map((p) => `${p.id}:${p.lat.toFixed(5)},${p.lng.toFixed(5)}`)
        .join('|'),
    [route.orderedPhotos]
  );

  useEffect(() => {
    const map = mapRef.current;
    if (!map || route.orderedPhotos.length === 0) return;

    const shouldAutoFit =
      fitSignature !== lastFitSignatureRef.current &&
      lastFitSignatureRef.current === '';
    const forceFit = fitBoundsNonce > lastFitNonceRef.current;

    if (shouldAutoFit || forceFit) {
      const bounds = L.latLngBounds(
        route.orderedPhotos.map((p) => [p.lat, p.lng] as [number, number])
      );
      map.fitBounds(bounds, {
        padding: [56, 56],
        maxZoom: 16,
      });
      lastFitNonceRef.current = fitBoundsNonce;
    }
    lastFitSignatureRef.current = fitSignature;
  }, [fitSignature, fitBoundsNonce, route.orderedPhotos]);

  // Focus & open popup when a photo is clicked in the sidebar
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusRequest) return;
    const target = route.orderedPhotos.find((p) => p.id === focusRequest.id);
    if (!target) return;

    const alreadySingleMarker = markersByIdRef.current.has(target.id);
    const targetZoom = alreadySingleMarker
      ? Math.max(map.getZoom(), 15)
      : UNCLUSTER_ZOOM;

    pendingFocusPhotoRef.current = target.id;
    map.flyTo([target.lat, target.lng], targetZoom, { duration: 0.5 });

    window.setTimeout(() => {
      const marker = markersByIdRef.current.get(target.id);
      if (marker) {
        marker.openPopup();
        pendingFocusPhotoRef.current = null;
      }
    }, 560);
  }, [focusRequest, route.orderedPhotos]);

  const handleFitBounds = () => {
    const map = mapRef.current;
    if (!map || route.orderedPhotos.length === 0) return;
    const bounds = L.latLngBounds(
      route.orderedPhotos.map((p) => [p.lat, p.lng] as [number, number])
    );
    map.fitBounds(bounds, { padding: [56, 56], maxZoom: 16 });
  };

  const durationText =
    route.stats.startTime !== null && route.stats.endTime !== null
      ? formatDuration(route.stats.endTime - route.stats.startTime)
      : null;

  // Reset player if route drops below 2 stops
  useEffect(() => {
    if (route.orderedPhotos.length < 2) {
      setIsPlaying(false);
      setPlayerOpen(false);
      setPlayProgress(0);
      animProgressRef.current = 0;
    } else if (animProgressRef.current > route.orderedPhotos.length - 1) {
      setIsPlaying(false);
      setPlayProgress(0);
      animProgressRef.current = 0;
    }
  }, [route.orderedPhotos.length]);

  // Helper that paints the animated trail & moving marker directly onto Leaflet at 60fps
  const renderAnimationAt = (value: number, panIfOutside: boolean) => {
    const map = mapRef.current;
    const photos = orderedPhotosRef.current;
    if (!map || photos.length < 2) return;

    const maxVal = photos.length - 1;
    const clamped = Math.max(0, Math.min(maxVal, value));
    const legIdx = Math.min(maxVal - 1, Math.floor(clamped));
    const frac = clamped - legIdx;
    const from = photos[legIdx];
    const to = photos[legIdx + 1];
    const currLat = from.lat + (to.lat - from.lat) * frac;
    const currLng = from.lng + (to.lng - from.lng) * frac;

    const trailCoords: [number, number][] = [];
    for (let i = 0; i <= legIdx; i++) {
      trailCoords.push([photos[i].lat, photos[i].lng]);
    }
    trailCoords.push([currLat, currLng]);

    animHaloRef.current?.setLatLngs(trailCoords);
    animTrailRef.current?.setLatLngs(trailCoords);

    const traveler = animTravelerRef.current;
    if (traveler) {
      traveler.setLatLng([currLat, currLng]);
      const stopIdx = Math.min(maxVal, Math.floor(clamped + 0.0001));
      if (stopIdx !== animLastStopIdxRef.current) {
        animLastStopIdxRef.current = stopIdx;
        traveler.setIcon(buildTravelerIcon(photos[stopIdx]));
        onSelectRef.current(photos[stopIdx].id);
      }
    }

    if (panIfOutside && !map.getBounds().pad(-0.18).contains([currLat, currLng])) {
      map.panTo([currLat, currLng], { animate: true, duration: 0.35 });
    }
  };

  // Initialize / teardown animation overlay layers when playerOpen toggles
  useEffect(() => {
    const animLayer = animLayerRef.current;
    const photos = route.orderedPhotos;
    if (!animLayer) return;

    animLayer.clearLayers();
    animHaloRef.current = null;
    animTrailRef.current = null;
    animTravelerRef.current = null;
    animLastStopIdxRef.current = -1;

    if (!playerOpen || photos.length < 2) return;

    // Soft full-route guide line in background
    L.polyline(
      photos.map((p) => [p.lat, p.lng] as [number, number]),
      {
        color: '#64748b',
        weight: 3,
        opacity: 0.35,
        dashArray: '6 8',
        interactive: false,
      }
    ).addTo(animLayer);

    animHaloRef.current = L.polyline([], {
      color: '#ffffff',
      weight: 8,
      opacity: 0.9,
      lineCap: 'round',
      lineJoin: 'round',
      interactive: false,
    }).addTo(animLayer);

    animTrailRef.current = L.polyline([], {
      color: '#0d9488',
      weight: 4.5,
      opacity: 1,
      lineCap: 'round',
      lineJoin: 'round',
      interactive: false,
    }).addTo(animLayer);

    animTravelerRef.current = L.marker([photos[0].lat, photos[0].lng], {
      icon: buildTravelerIcon(photos[0]),
      zIndexOffset: 2000,
      interactive: false,
    }).addTo(animLayer);

    renderAnimationAt(animProgressRef.current, false);
  }, [playerOpen, route.orderedPhotos]);

  // Smooth requestAnimationFrame loop driving chronological playback
  useEffect(() => {
    if (!playerOpen || !isPlaying || route.orderedPhotos.length < 2) {
      if (animRafRef.current !== null) {
        cancelAnimationFrame(animRafRef.current);
        animRafRef.current = null;
      }
      animLastFrameRef.current = null;
      return;
    }

    const maxVal = route.orderedPhotos.length - 1;
    const step = (now: number) => {
      if (animLastFrameRef.current === null) {
        animLastFrameRef.current = now;
      }
      const dtSec = Math.min(0.1, (now - animLastFrameRef.current) / 1000);
      animLastFrameRef.current = now;

      let curr = animProgressRef.current;
      if (curr >= maxVal) {
        animProgressRef.current = maxVal;
        setPlayProgress(maxVal);
        setIsPlaying(false);
        return;
      }

      const legIdx = Math.min(maxVal - 1, Math.floor(curr));
      const legSec = legDurationsRef.current[legIdx] ?? 1.1;
      curr = Math.min(maxVal, curr + (dtSec * playSpeedRef.current) / legSec);
      animProgressRef.current = curr;

      renderAnimationAt(curr, true);

      if (now - animLastUiSyncRef.current >= 45 || curr >= maxVal) {
        animLastUiSyncRef.current = now;
        setPlayProgress(curr);
      }

      if (curr >= maxVal) {
        setIsPlaying(false);
        return;
      }

      animRafRef.current = requestAnimationFrame(step);
    };

    animRafRef.current = requestAnimationFrame(step);
    return () => {
      if (animRafRef.current !== null) {
        cancelAnimationFrame(animRafRef.current);
        animRafRef.current = null;
      }
      animLastFrameRef.current = null;
    };
  }, [playerOpen, isPlaying, route.orderedPhotos.length]);

  const handleOpenPlayer = () => {
    const map = mapRef.current;
    if (map && route.orderedPhotos.length >= 2) {
      const bounds = L.latLngBounds(
        route.orderedPhotos.map((p) => [p.lat, p.lng] as [number, number])
      );
      map.fitBounds(bounds, { padding: [64, 64], maxZoom: 16 });
    }
    animProgressRef.current = 0;
    setPlayProgress(0);
    setPlayerOpen(true);
    setIsPlaying(true);
  };

  const handleClosePlayer = () => {
    setIsPlaying(false);
    setPlayerOpen(false);
    animProgressRef.current = 0;
    setPlayProgress(0);
  };

  const handleTogglePlay = () => {
    const maxVal = route.orderedPhotos.length - 1;
    if (!isPlaying && animProgressRef.current >= maxVal - 0.001) {
      animProgressRef.current = 0;
      setPlayProgress(0);
      renderAnimationAt(0, true);
    }
    setIsPlaying((v) => !v);
  };

  const handleResetPlayer = () => {
    setIsPlaying(false);
    animProgressRef.current = 0;
    setPlayProgress(0);
    renderAnimationAt(0, true);
  };

  const handleSeekPlayer = (value: number) => {
    animProgressRef.current = value;
    setPlayProgress(value);
    renderAnimationAt(value, true);
  };

  const handleCycleSpeed = () => {
    setPlaySpeed((prev) => {
      const idx = SPEED_OPTIONS.indexOf(prev);
      return SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length];
    });
  };

  const visibleMarkerCount = visualData
    ? visualData.visualClusters.length
    : route.orderedPhotos.length;
  const isCurrentlyMerged = visibleMarkerCount < route.orderedPhotos.length;

  return (
    <div className={`pm-map-stage${pickingPhoto ? ' is-picking' : ''}`}>
      <div ref={containerRef} className="pm-map-canvas" />

      {/* Top-center coordinate picking banner */}
      {pickingPhoto && (
        <div className="pm-pick-banner" role="status">
          <Crosshair size={16} />
          <span>
            請在地圖上點擊位置，為 <strong>{pickingPhoto.name}</strong>{' '}
            指定座標（按 Esc 取消）
          </span>
          <button type="button" onClick={onCancelPick} className="pm-pick-cancel">
            <X size={14} /> 取消
          </button>
        </div>
      )}

      {/* Top-right map toolbar */}
      <div className="pm-map-controls">
        <button
          type="button"
          className={`pm-ctrl-btn${clusteringEnabled ? ' is-active' : ''}`}
          onClick={onToggleClustering}
          title="放大顯示更多點，縮小自動聚合成單一代表圖"
        >
          <Grid2x2 size={15} />
          <span>{clusteringEnabled ? '區域聚合' : '全部展開'}</span>
        </button>

        {clusteringEnabled && (
          <div className="pm-style-picker">
            <button
              type="button"
              className="pm-ctrl-btn"
              onClick={() => {
                setCoverMenuOpen((v) => !v);
                setStyleMenuOpen(false);
              }}
              title="設定聚合點預設顯示的封面照片規則"
            >
              <Star size={14} />
              <span>{COVER_RULE_LABELS[coverRule]}</span>
            </button>
            {coverMenuOpen && (
              <div className="pm-style-menu">
                {(Object.keys(COVER_RULE_LABELS) as ClusterCoverRule[]).map(
                  (rule) => (
                    <button
                      key={rule}
                      type="button"
                      className={coverRule === rule ? 'is-active' : ''}
                      onClick={() => {
                        onChangeCoverRule(rule);
                        setCoverMenuOpen(false);
                      }}
                    >
                      {rule === 'earliest'
                        ? '最早一張（預設）'
                        : '最新一張'}
                    </button>
                  )
                )}
                <div className="pm-menu-note">
                  也可點選聚合點或清單 ★ 指定單張封面
                </div>
              </div>
            )}
          </div>
        )}

        <button
          type="button"
          className={`pm-ctrl-btn${showRoute ? ' is-active' : ''}`}
          onClick={onToggleRoute}
          title={showRoute ? '隱藏路線' : '顯示路線'}
        >
          {showRoute ? <Eye size={15} /> : <EyeOff size={15} />}
          <span>{showRoute ? '顯示路線' : '隱藏路線'}</span>
        </button>

        <div className="pm-segmented" role="group" aria-label="標記樣式">
          <button
            type="button"
            className={markerMode === 'number' ? 'is-active' : ''}
            onClick={() => onChangeMarkerMode('number')}
            title="編號圓點"
          >
            <Hash size={14} />
            <span>編號</span>
          </button>
          <button
            type="button"
            className={markerMode === 'thumbnail' ? 'is-active' : ''}
            onClick={() => onChangeMarkerMode('thumbnail')}
            title="縮圖氣泡"
          >
            <ImageIcon size={14} />
            <span>縮圖</span>
          </button>
        </div>

        <button
          type="button"
          className="pm-ctrl-btn"
          onClick={handleFitBounds}
          disabled={route.orderedPhotos.length === 0}
          title="縮放至全部標記"
        >
          <Maximize2 size={15} />
          <span>全覽</span>
        </button>

        <div className="pm-style-picker">
          <button
            type="button"
            className="pm-ctrl-btn"
            onClick={() => {
              setStyleMenuOpen((v) => !v);
              setCoverMenuOpen(false);
            }}
            title="切換底圖"
          >
            <Layers size={15} />
            <span>{MAP_STYLE_LABELS[mapStyle]}</span>
          </button>
          {styleMenuOpen && (
            <div className="pm-style-menu">
              {(Object.keys(MAP_STYLE_LABELS) as MapStyleId[]).map((id) => (
                <button
                  key={id}
                  type="button"
                  className={mapStyle === id ? 'is-active' : ''}
                  onClick={() => {
                    setMapStyle(id);
                    setStyleMenuOpen(false);
                  }}
                >
                  {MAP_STYLE_LABELS[id]}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Route Playback Player (bottom-center) */}
      <RoutePlayer
        orderedPhotos={route.orderedPhotos}
        isOpen={playerOpen}
        isPlaying={isPlaying}
        progress={playProgress}
        speed={playSpeed}
        onOpen={handleOpenPlayer}
        onClose={handleClosePlayer}
        onTogglePlay={handleTogglePlay}
        onReset={handleResetPlayer}
        onSeek={handleSeekPlayer}
        onCycleSpeed={handleCycleSpeed}
      />

      {/* Bottom-left route summary pill */}
      {route.stats.stopCount > 0 && (
        <div className="pm-stats-pill">
          <div className="pm-stat">
            <span className="pm-stat-label">
              {isCurrentlyMerged ? '顯示點 / 總數' : '標記照片'}
            </span>
            <strong>
              {isCurrentlyMerged
                ? `${visibleMarkerCount} / ${route.stats.stopCount} 張`
                : `${route.stats.stopCount} 張`}
            </strong>
          </div>
          <div className="pm-stat-divider" />
          <div className="pm-stat">
            <span className="pm-stat-label">縮放層級</span>
            <strong>Z{currentZoom}</strong>
          </div>
          <div className="pm-stat-divider" />
          <div className="pm-stat">
            <span className="pm-stat-label">路線距離</span>
            <strong>{formatDistance(route.stats.totalDistanceMeters)}</strong>
          </div>
          {durationText && (
            <>
              <div className="pm-stat-divider" />
              <div className="pm-stat">
                <span className="pm-stat-label">時間跨度</span>
                <strong>{durationText}</strong>
              </div>
            </>
          )}
        </div>
      )}

      {/* Map legend hint */}
      {route.stats.stopCount >= 2 && (
        <div className="pm-legend">
          <span>
            <i style={{ background: '#059669' }} /> 起點
          </span>
          <span>
            <i style={{ background: '#0f766e' }} /> 途經
          </span>
          <span>
            <i style={{ background: '#e11d48' }} /> 終點
          </span>
        </div>
      )}
    </div>
  );
};
