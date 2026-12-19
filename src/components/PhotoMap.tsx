import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  Crosshair,
  Eye,
  EyeOff,
  Hash,
  Image as ImageIcon,
  Layers,
  Maximize2,
  X,
} from 'lucide-react';
import type {
  MapStyleId,
  MarkerMode,
  OrderedPhoto,
  PhotoRecord,
} from '../types/photo';
import {
  computeBearingDeg,
  formatCoords,
  formatDateTime,
  formatDistance,
  formatDuration,
  type ComputedRoute,
} from '../utils/geo';

interface PhotoMapProps {
  route: ComputedRoute;
  showRoute: boolean;
  onToggleRoute: () => void;
  markerMode: MarkerMode;
  onChangeMarkerMode: (mode: MarkerMode) => void;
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

export const PhotoMap: React.FC<PhotoMapProps> = ({
  route,
  showRoute,
  onToggleRoute,
  markerMode,
  onChangeMarkerMode,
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
  const markersByIdRef = useRef<Map<string, L.Marker>>(new Map());
  const pickingPhotoRef = useRef<PhotoRecord | null>(null);
  const onPickRef = useRef(onPickCoordinate);
  const onSelectRef = useRef(onSelectPhoto);
  const lastFitSignatureRef = useRef<string>('');
  const lastFitNonceRef = useRef<number>(0);

  const [mapStyle, setMapStyle] = useState<MapStyleId>('osm');
  const [styleMenuOpen, setStyleMenuOpen] = useState(false);
  const [zoomVersion, setZoomVersion] = useState(0);

  pickingPhotoRef.current = pickingPhoto;
  onPickRef.current = onPickCoordinate;
  onSelectRef.current = onSelectPhoto;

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
    const tetherLayer = L.layerGroup().addTo(map);
    const markerLayer = L.layerGroup().addTo(map);

    mapRef.current = map;
    tileLayerRef.current = tiles;
    routeLayerRef.current = routeLayer;
    tetherLayerRef.current = tetherLayer;
    markerLayerRef.current = markerLayer;

    map.on('zoomend', () => {
      setZoomVersion((v) => v + 1);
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

    // Delegate click event for popup "Copy coordinates" button
    const onContainerClick = (evt: MouseEvent) => {
      const target = evt.target as HTMLElement | null;
      const btn = target?.closest<HTMLButtonElement>('[data-copy-coord]');
      if (!btn) return;
      const coord = btn.getAttribute('data-copy-coord');
      if (!coord) return;
      navigator.clipboard?.writeText(coord).then(
        () => {
          btn.textContent = '已複製！';
          btn.classList.add('is-copied');
          window.setTimeout(() => {
            btn.textContent = '複製經緯度';
            btn.classList.remove('is-copied');
          }, 1400);
        },
        () => {
          btn.textContent = '複製失敗';
        }
      );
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

  // Render route polylines & directional arrows
  useEffect(() => {
    const map = mapRef.current;
    const routeLayer = routeLayerRef.current;
    if (!map || !routeLayer) return;

    routeLayer.clearLayers();
    if (!showRoute || route.segments.length === 0) return;

    route.segments.forEach((seg) => {
      const latlngs: [number, number][] = [seg.from, seg.to];

      // Subtle white casing for crisp contrast on busy streets
      L.polyline(latlngs, {
        color: '#ffffff',
        weight: 6.5,
        opacity: 0.85,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false,
      }).addTo(routeLayer);

      // Primary route line
      L.polyline(latlngs, {
        color: '#0f766e',
        weight: 3.5,
        opacity: 0.92,
        dashArray: '8 7',
        lineCap: 'round',
        lineJoin: 'round',
      })
        .bindTooltip(
          `#${seg.fromOrder} → #${seg.toOrder}・${formatDistance(seg.distanceMeters)}`,
          { sticky: true, direction: 'top', className: 'pm-seg-tooltip' }
        )
        .addTo(routeLayer);

      // Directional chevron at segment midpoint if segment spans enough screen pixels
      const p1 = map.latLngToLayerPoint(seg.from);
      const p2 = map.latLngToLayerPoint(seg.to);
      const pixelLen = p1.distanceTo(p2);
      if (pixelLen >= 48) {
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
  }, [route, showRoute, zoomVersion]);

  // Render markers with screen-pixel fan-out for overlapping/very close coordinates
  useEffect(() => {
    const map = mapRef.current;
    const markerLayer = markerLayerRef.current;
    const tetherLayer = tetherLayerRef.current;
    if (!map || !markerLayer || !tetherLayer) return;

    markerLayer.clearLayers();
    tetherLayer.clearLayers();
    markersByIdRef.current.clear();

    const total = route.orderedPhotos.length;
    if (total === 0) return;

    const ringRadiusPx = markerMode === 'thumbnail' ? 36 : 26;

    route.clusters.forEach((cluster) => {
      const count = cluster.items.length;
      const anchorLatLng = L.latLng(cluster.lat, cluster.lng);
      const anchorPt = map.latLngToLayerPoint(anchorLatLng);

      // Draw exact GPS anchor dot & subtle tether lines when multiple photos overlap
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
          // Fan out evenly in a circle (or spiral ring if > 8 photos) around true anchor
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

          // Connecting tether back to true GPS position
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
          zIndexOffset: isActive ? 1000 : photo.order === total ? 200 : photo.order,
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
  }, [route, markerMode, activePhotoId, zoomVersion]);

  // Fit bounds automatically when route membership changes meaningfully or user requests fit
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

    const targetZoom = Math.max(map.getZoom(), 15);
    map.flyTo([target.lat, target.lng], targetZoom, { duration: 0.55 });

    window.setTimeout(() => {
      const marker = markersByIdRef.current.get(target.id);
      if (marker) marker.openPopup();
    }, 320);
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

  return (
    <div className={`pm-map-stage${pickingPhoto ? ' is-picking' : ''}`}>
      <div ref={containerRef} className="pm-map-canvas" />

      {/* Top-center coordinate picking banner */}
      {pickingPhoto && (
        <div className="pm-pick-banner" role="status">
          <Crosshair size={16} />
          <span>
            請在地圖上點擊位置，為 <strong>{pickingPhoto.name}</strong> 指定座標（按 Esc 取消）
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
            onClick={() => setStyleMenuOpen((v) => !v)}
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

      {/* Bottom-left route summary pill */}
      {route.stats.stopCount > 0 && (
        <div className="pm-stats-pill">
          <div className="pm-stat">
            <span className="pm-stat-label">標記照片</span>
            <strong>{route.stats.stopCount} 張</strong>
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
          {route.stats.overlapClusterCount > 0 && (
            <>
              <div className="pm-stat-divider" />
              <div className="pm-stat">
                <span className="pm-stat-label">重疊展開</span>
                <strong>{route.stats.overlapClusterCount} 群</strong>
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
