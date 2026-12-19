import React from 'react';
import { Camera, Pause, Play, RotateCcw, X } from 'lucide-react';
import type { OrderedPhoto } from '../types/photo';
import { formatDateTime } from '../utils/geo';

interface RoutePlayerProps {
  orderedPhotos: OrderedPhoto[];
  isOpen: boolean;
  isPlaying: boolean;
  progress: number; // 0 .. orderedPhotos.length - 1
  speed: number;
  onOpen: () => void;
  onClose: () => void;
  onTogglePlay: () => void;
  onReset: () => void;
  onSeek: (value: number) => void;
  onCycleSpeed: () => void;
}

export const RoutePlayer: React.FC<RoutePlayerProps> = ({
  orderedPhotos,
  isOpen,
  isPlaying,
  progress,
  speed,
  onOpen,
  onClose,
  onTogglePlay,
  onReset,
  onSeek,
  onCycleSpeed,
}) => {
  if (orderedPhotos.length < 2) return null;

  if (!isOpen) {
    return (
      <button
        type="button"
        className="pm-play-fab"
        onClick={onOpen}
        title="依時間順序播放路線動畫"
      >
        <Play size={15} fill="currentColor" />
        <span>播放路線動畫</span>
      </button>
    );
  }

  const maxProgress = orderedPhotos.length - 1;
  const clampedProgress = Math.max(0, Math.min(maxProgress, progress));
  const currentIdx = Math.min(maxProgress, Math.floor(clampedProgress));
  const currentPhoto = orderedPhotos[currentIdx];
  const isAtEnd = clampedProgress >= maxProgress - 0.001;

  return (
    <div className="pm-player" role="region" aria-label="路線時間動畫播放器">
      <div className="pm-player-preview">
        <div className="pm-player-thumb">
          {currentPhoto.thumbnail ? (
            <img src={currentPhoto.thumbnail} alt={currentPhoto.name} />
          ) : (
            <Camera size={16} />
          )}
        </div>
        <div className="pm-player-info">
          <div className="pm-player-title">
            <span className="pm-player-order">
              #{currentPhoto.order} / {orderedPhotos.length}
            </span>
            <strong title={currentPhoto.name}>{currentPhoto.name}</strong>
          </div>
          <div className="pm-player-time">
            {formatDateTime(currentPhoto.takenAt)}
          </div>
        </div>
      </div>

      <div className="pm-player-controls">
        <button
          type="button"
          className="pm-player-play"
          onClick={onTogglePlay}
          title={isPlaying ? '暫停' : isAtEnd ? '重新播放' : '播放'}
        >
          {isPlaying ? (
            <Pause size={15} fill="currentColor" />
          ) : (
            <Play size={15} fill="currentColor" />
          )}
        </button>

        <input
          type="range"
          className="pm-player-slider"
          min={0}
          max={maxProgress}
          step={0.005}
          value={clampedProgress}
          onChange={(e) => onSeek(Number(e.target.value))}
          aria-label="路線時間進度"
        />

        <button
          type="button"
          className="pm-player-chip"
          onClick={onCycleSpeed}
          title="切換播放速度"
        >
          {speed}×
        </button>

        <button
          type="button"
          className="pm-player-icon"
          onClick={onReset}
          title="回到起點"
        >
          <RotateCcw size={14} />
        </button>

        <button
          type="button"
          className="pm-player-icon"
          onClick={onClose}
          title="關閉動畫列"
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
};
