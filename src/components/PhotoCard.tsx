import React, { useState } from 'react';
import {
  Camera,
  Clock,
  Crosshair,
  MapPin,
  MapPinOff,
  RotateCcw,
  Star,
  Trash2,
} from 'lucide-react';
import type { OrderedPhoto, PhotoRecord } from '../types/photo';
import {
  formatCoords,
  formatDateTime,
  isValidCoord,
} from '../utils/geo';

interface PhotoCardProps {
  photo: PhotoRecord;
  routeInfo?: OrderedPhoto;
  totalStops: number;
  isActive: boolean;
  isPicking: boolean;
  isPinnedCover: boolean;
  onToggleSelect: (id: string) => void;
  onToggleCover: (id: string) => void;
  onFocus: (id: string) => void;
  onStartPick: (id: string) => void;
  onSetManualCoord: (id: string, lat: number, lng: number) => void;
  onClearManualCoord: (id: string) => void;
  onRemove: (id: string) => void;
}

function getBadgeColor(order: number, total: number): string {
  if (total === 1) return '#0f766e';
  if (order === 1) return '#059669';
  if (order === total) return '#e11d48';
  return '#0f766e';
}

export const PhotoCard: React.FC<PhotoCardProps> = ({
  photo,
  routeInfo,
  totalStops,
  isActive,
  isPicking,
  isPinnedCover,
  onToggleSelect,
  onToggleCover,
  onFocus,
  onStartPick,
  onSetManualCoord,
  onClearManualCoord,
  onRemove,
}) => {
  const [manualOpen, setManualOpen] = useState(false);
  const [latInput, setLatInput] = useState(
    photo.lat !== null ? String(photo.lat) : ''
  );
  const [lngInput, setLngInput] = useState(
    photo.lng !== null ? String(photo.lng) : ''
  );
  const [coordError, setCoordError] = useState<string | null>(null);

  const hasCoord = isValidCoord(photo.lat, photo.lng);

  const handleApplyManual = (e: React.FormEvent) => {
    e.preventDefault();
    const lat = Number(latInput.trim());
    const lng = Number(lngInput.trim());
    if (!isValidCoord(lat, lng)) {
      setCoordError('請輸入有效緯度 (-90~90) 與經度 (-180~180)，且不可同時為 0');
      return;
    }
    setCoordError(null);
    onSetManualCoord(photo.id, Number(lat.toFixed(6)), Number(lng.toFixed(6)));
    setManualOpen(false);
  };

  return (
    <article
      className={`pm-card${isActive ? ' is-active' : ''}${
        !hasCoord ? ' is-missing' : ''
      }${isPicking ? ' is-picking' : ''}`}
      onClick={() => {
        if (hasCoord && photo.selected) onFocus(photo.id);
      }}
    >
      <div className="pm-card-main">
        <label
          className="pm-checkbox"
          onClick={(e) => e.stopPropagation()}
          title={hasCoord ? '在地圖與路線中顯示此照片' : '需先補上座標才可繪製於地圖'}
        >
          <input
            type="checkbox"
            checked={photo.selected && hasCoord}
            disabled={!hasCoord}
            onChange={() => onToggleSelect(photo.id)}
          />
        </label>

        <div className="pm-card-thumb">
          {photo.thumbnail ? (
            <img src={photo.thumbnail} alt={photo.name} loading="lazy" />
          ) : (
            <div className="pm-card-thumb-empty">
              <Camera size={18} />
            </div>
          )}
          {routeInfo && (
            <span
              className="pm-card-order"
              style={{
                background: getBadgeColor(routeInfo.order, totalStops),
              }}
            >
              {routeInfo.order}
            </span>
          )}
        </div>

        <div className="pm-card-info">
          <div className="pm-card-title-row">
            <h4 className="pm-card-name" title={photo.relativePath}>
              {photo.name}
            </h4>
            <div className="pm-card-head-btns">
              {hasCoord && (
                <button
                  type="button"
                  className={`pm-icon-btn pm-cover-btn${
                    isPinnedCover ? ' is-pinned' : ''
                  }`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleCover(photo.id);
                  }}
                  title={
                    isPinnedCover
                      ? '已設為區域聚合封面（點擊取消）'
                      : '設為此區域的聚合封面照片'
                  }
                >
                  <Star
                    size={13}
                    fill={isPinnedCover ? 'currentColor' : 'none'}
                  />
                </button>
              )}
              <button
                type="button"
                className="pm-icon-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove(photo.id);
                }}
                title="從清單移除"
              >
                <Trash2 size={13} />
              </button>
            </div>
          </div>

          <div className="pm-card-meta">
            <span className="pm-meta-line">
              <Clock size={11} />
              <span>{formatDateTime(photo.takenAt)}</span>
              {photo.timeSource === 'file' && (
                <em className="pm-tag is-subtle">檔案時間</em>
              )}
            </span>

            {hasCoord ? (
              <span className="pm-meta-line is-coord">
                <MapPin size={11} />
                <span className="pm-mono">
                  {formatCoords(photo.lat!, photo.lng!, 5)}
                </span>
              </span>
            ) : (
              <span className="pm-meta-line is-warn">
                <MapPinOff size={11} />
                <span>無定位資訊（預設略過不畫線）</span>
              </span>
            )}
          </div>

          <div className="pm-card-badges">
            {photo.coordSource === 'exif' && (
              <span className="pm-tag is-exif">EXIF GPS</span>
            )}
            {photo.coordSource === 'manual' && (
              <span className="pm-tag is-manual">手動座標</span>
            )}
            {photo.coordSource === 'none' && (
              <span className="pm-tag is-missing">略過路線</span>
            )}
            {routeInfo && routeInfo.clusterSize > 1 && (
              <span className="pm-tag is-overlap">
                重疊點 ×{routeInfo.clusterSize}
              </span>
            )}
            {isPinnedCover && hasCoord && (
              <span className="pm-tag is-cover">★ 封面</span>
            )}
            {photo.isDemo && <span className="pm-tag is-demo">範例</span>}
          </div>
        </div>
      </div>

      {/* Actions for missing-GPS or manual coordinates */}
      {(!hasCoord || photo.coordSource === 'manual') && (
        <div
          className="pm-card-actions"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className={`pm-action-btn${isPicking ? ' is-active' : ''}`}
            onClick={() => onStartPick(photo.id)}
          >
            <Crosshair size={12} />
            <span>{isPicking ? '請點選地圖...' : '點地圖補座標'}</span>
          </button>

          <button
            type="button"
            className="pm-action-btn"
            onClick={() => {
              setLatInput(photo.lat !== null ? String(photo.lat) : '');
              setLngInput(photo.lng !== null ? String(photo.lng) : '');
              setCoordError(null);
              setManualOpen((v) => !v);
            }}
          >
            <MapPin size={12} />
            <span>{manualOpen ? '收合輸入' : '輸入經緯度'}</span>
          </button>

          {photo.coordSource === 'manual' && (
            <button
              type="button"
              className="pm-action-btn is-danger"
              onClick={() => onClearManualCoord(photo.id)}
              title="清除手動座標，改回無定位"
            >
              <RotateCcw size={12} />
              <span>清除</span>
            </button>
          )}
        </div>
      )}

      {manualOpen && (
        <form
          className="pm-manual-form"
          onSubmit={handleApplyManual}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="pm-manual-inputs">
            <input
              type="number"
              step="any"
              placeholder="緯度 (例 25.0339)"
              value={latInput}
              onChange={(e) => setLatInput(e.target.value)}
            />
            <input
              type="number"
              step="any"
              placeholder="經度 (例 121.5644)"
              value={lngInput}
              onChange={(e) => setLngInput(e.target.value)}
            />
          </div>
          {coordError && <div className="pm-form-error">{coordError}</div>}
          <div className="pm-manual-submit">
            <button type="submit" className="pm-btn-primary-xs">
              套用座標
            </button>
            <button
              type="button"
              className="pm-btn-ghost-xs"
              onClick={() => setManualOpen(false)}
            >
              取消
            </button>
          </div>
        </form>
      )}
    </article>
  );
};
