import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckSquare,
  FolderOpen,
  ImagePlus,
  Loader2,
  Map as MapIcon,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  ClusterCoverRule,
  FilterTab,
  MarkerMode,
  ParseProgress,
  PhotoRecord,
  SkippedFile,
} from './types/photo';
import {
  computeRoute,
  formatFileSize,
  isValidCoord,
  toLocalDateKey,
} from './utils/geo';
import { parsePhotoBatch } from './utils/photoParser';
import { createDemoPhotos } from './utils/demoData';
import {
  clearPersistedStorage,
  loadPersistedState,
  saveMetaToStorage,
  savePhotosToStorage,
} from './utils/storage';
import { FilterBar } from './components/FilterBar';
import { PhotoCard } from './components/PhotoCard';
import { PhotoMap } from './components/PhotoMap';

interface NoticeState {
  tone: 'info' | 'warning';
  message: string;
}

/**
 * Recursively extracts File objects from dropped DataTransfer items,
 * supporting both individual files and folders.
 */
async function extractDroppedFiles(dataTransfer: DataTransfer): Promise<File[]> {
  const items = Array.from(dataTransfer.items || []);
  const entries = items
    .map((item) => item.webkitGetAsEntry?.())
    .filter((e): e is FileSystemEntry => e !== null && e !== undefined);

  if (entries.length === 0) {
    return Array.from(dataTransfer.files || []);
  }

  const collected: File[] = [];

  const walk = async (entry: FileSystemEntry, prefix = ''): Promise<void> => {
    if (entry.isFile) {
      await new Promise<void>((resolve) => {
        (entry as FileSystemFileEntry).file(
          (file) => {
            if (prefix) {
              try {
                Object.defineProperty(file, 'webkitRelativePath', {
                  value: `${prefix}/${file.name}`,
                  configurable: true,
                });
              } catch {
                // Ignore if property is non-configurable in this browser
              }
            }
            collected.push(file);
            resolve();
          },
          () => resolve()
        );
      });
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
      await new Promise<void>((resolve) => {
        const readBatch = () => {
          reader.readEntries(
            async (batch) => {
              if (batch.length === 0) {
                resolve();
                return;
              }
              for (const child of batch) {
                await walk(child, nextPrefix);
              }
              readBatch();
            },
            () => resolve()
          );
        };
        readBatch();
      });
    }
  };

  for (const entry of entries) {
    await walk(entry);
  }

  return collected;
}

export function App() {
  const [photos, setPhotos] = useState<PhotoRecord[]>([]);
  const [skippedFiles, setSkippedFiles] = useState<SkippedFile[]>([]);
  const [tab, setTab] = useState<FilterTab>('all');
  const [keyword, setKeyword] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [showRoute, setShowRoute] = useState(true);
  const [markerMode, setMarkerMode] = useState<MarkerMode>('number');
  const [clusteringEnabled, setClusteringEnabled] = useState(true);
  const [clusterCoverRule, setClusterCoverRule] =
    useState<ClusterCoverRule>('earliest');
  const [preferredCoverIds, setPreferredCoverIds] = useState<string[]>([]);
  const [activePhotoId, setActivePhotoId] = useState<string | null>(null);
  const [pickingPhotoId, setPickingPhotoId] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<{
    id: string;
    nonce: number;
  } | null>(null);
  const [fitBoundsNonce, setFitBoundsNonce] = useState(0);
  const [parsing, setParsing] = useState<ParseProgress | null>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const dragCounterRef = useRef(0);
  const hasHydratedRef = useRef(false);

  // Restore saved photos & preferences from local IndexedDB on mount
  useEffect(() => {
    let active = true;
    void loadPersistedState().then((saved) => {
      if (!active) return;
      if (saved) {
        if (saved.photos.length > 0) {
          setPhotos(saved.photos);
          setFitBoundsNonce((n) => n + 1);
          setNotice({
            tone: 'info',
            message: `已自動還原上次匯入的 ${saved.photos.length} 張照片（本機 IndexedDB 快取，無須重新匯入）`,
          });
        }
        if (saved.skippedFiles.length > 0) {
          setSkippedFiles(saved.skippedFiles);
        }
        if (saved.prefs.preferredCoverIds) {
          setPreferredCoverIds(saved.prefs.preferredCoverIds);
        }
        if (saved.prefs.clusterCoverRule) {
          setClusterCoverRule(saved.prefs.clusterCoverRule);
        }
        if (saved.prefs.markerMode) {
          setMarkerMode(saved.prefs.markerMode);
        }
        if (typeof saved.prefs.clusteringEnabled === 'boolean') {
          setClusteringEnabled(saved.prefs.clusteringEnabled);
        }
        if (typeof saved.prefs.showRoute === 'boolean') {
          setShowRoute(saved.prefs.showRoute);
        }
      }
      hasHydratedRef.current = true;
    });
    return () => {
      active = false;
    };
  }, []);

  // Auto-save photos whenever list changes (after initial hydration)
  useEffect(() => {
    if (!hasHydratedRef.current) return;
    const timer = window.setTimeout(() => {
      void savePhotosToStorage(photos);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [photos]);

  // Auto-save preferences & skipped files whenever they change
  useEffect(() => {
    if (!hasHydratedRef.current) return;
    const timer = window.setTimeout(() => {
      void saveMetaToStorage(
        {
          preferredCoverIds,
          clusterCoverRule,
          markerMode,
          clusteringEnabled,
          showRoute,
        },
        skippedFiles
      );
    }, 250);
    return () => window.clearTimeout(timer);
  }, [
    preferredCoverIds,
    clusterCoverRule,
    markerMode,
    clusteringEnabled,
    showRoute,
    skippedFiles,
  ]);

  // Set non-standard folder selection attributes via DOM API for clean TS types
  useEffect(() => {
    const el = folderInputRef.current;
    if (el) {
      el.setAttribute('webkitdirectory', '');
      el.setAttribute('directory', '');
    }
  }, []);

  const ingestFiles = useCallback(
    async (incomingFiles: File[]) => {
      if (incomingFiles.length === 0) return;

      const existingIds = new Set<string>([
        ...photos.map((p) => p.id),
        ...skippedFiles.map((s) => s.id),
      ]);

      setNotice(null);
      setParsing({ done: 0, total: incomingFiles.length, currentName: '準備中...' });

      const result = await parsePhotoBatch(
        incomingFiles,
        existingIds,
        (progress) => setParsing(progress),
        4
      );

      setParsing(null);

      if (result.photos.length > 0) {
        setPhotos((prev) => [...prev, ...result.photos]);
        setFitBoundsNonce((n) => n + 1);
      }
      if (result.skipped.length > 0) {
        setSkippedFiles((prev) => [...prev, ...result.skipped]);
      }

      const locatedAdded = result.photos.filter((p) =>
        isValidCoord(p.lat, p.lng)
      ).length;
      const missingAdded = result.photos.length - locatedAdded;

      const parts: string[] = [];
      if (result.photos.length > 0) {
        parts.push(
          `新增 ${result.photos.length} 張照片（${locatedAdded} 張有定位、${missingAdded} 張無定位）`
        );
      }
      if (result.skipped.length > 0) {
        parts.push(`略過 ${result.skipped.length} 個不支援或無法讀取檔案`);
      }
      if (result.duplicateCount > 0) {
        parts.push(`已忽略 ${result.duplicateCount} 張重複檔案`);
      }
      if (parts.length === 0) {
        parts.push('沒有新檔案需要匯入');
      }

      setNotice({
        tone: result.skipped.length > 0 || missingAdded > 0 ? 'warning' : 'info',
        message: parts.join('・'),
      });
    },
    [photos, skippedFiles]
  );

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    void ingestFiles(files);
  };

  // Drag & Drop handlers on the app shell
  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current += 1;
    if (e.dataTransfer.types.includes('Files')) {
      setIsDragging(true);
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current = 0;
    setIsDragging(false);
    const files = await extractDroppedFiles(e.dataTransfer);
    await ingestFiles(files);
  };

  const handleLoadDemo = () => {
    const demo = createDemoPhotos();
    setPhotos((prev) => {
      const existing = new Set(prev.map((p) => p.id));
      const fresh = demo.filter((d) => !existing.has(d.id));
      return [...prev, ...fresh];
    });
    setTab('all');
    setFitBoundsNonce((n) => n + 1);
    setNotice({
      tone: 'info',
      message: '已載入 7 張台北範例資料（含 2 張同座標重疊照片、1 張無 GPS 照片）',
    });
  };

  // Apply keyword + date range filters (shared between sidebar & map route)
  const filteredPhotos = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return photos.filter((p) => {
      if (q) {
        const hay = `${p.name} ${p.relativePath}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (dateFrom || dateTo) {
        const key = toLocalDateKey(p.takenAt);
        if (!key) return false;
        if (dateFrom && key < dateFrom) return false;
        if (dateTo && key > dateTo) return false;
      }
      return true;
    });
  }, [photos, keyword, dateFrom, dateTo]);

  // Sort photos chronologically for the sidebar list (missing-time last)
  const sortedFilteredPhotos = useMemo(() => {
    return [...filteredPhotos].sort((a, b) => {
      const ta = a.takenAt ?? Number.MAX_SAFE_INTEGER;
      const tb = b.takenAt ?? Number.MAX_SAFE_INTEGER;
      if (ta !== tb) return ta - tb;
      return a.name.localeCompare(b.name, 'zh-Hant');
    });
  }, [filteredPhotos]);

  const counts = useMemo(() => {
    const located = filteredPhotos.filter((p) => isValidCoord(p.lat, p.lng)).length;
    const missing = filteredPhotos.length - located;
    return {
      all: filteredPhotos.length,
      located,
      missing,
      skipped: skippedFiles.length,
    };
  }, [filteredPhotos, skippedFiles.length]);

  const visibleListPhotos = useMemo(() => {
    if (tab === 'located') {
      return sortedFilteredPhotos.filter((p) => isValidCoord(p.lat, p.lng));
    }
    if (tab === 'missing') {
      return sortedFilteredPhotos.filter((p) => !isValidCoord(p.lat, p.lng));
    }
    return sortedFilteredPhotos;
  }, [sortedFilteredPhotos, tab]);

  // Compute map route strictly from filtered & selected geolocated photos
  const route = useMemo(() => computeRoute(filteredPhotos, 15), [filteredPhotos]);

  const routeInfoById = useMemo(() => {
    const map = new Map<string, (typeof route.orderedPhotos)[number]>();
    route.orderedPhotos.forEach((p) => map.set(p.id, p));
    return map;
  }, [route.orderedPhotos]);

  const pickingPhoto = useMemo(
    () => photos.find((p) => p.id === pickingPhotoId) ?? null,
    [photos, pickingPhotoId]
  );

  const handleToggleSelect = (id: string) => {
    setPhotos((prev) =>
      prev.map((p) => {
        if (p.id !== id) return p;
        if (!isValidCoord(p.lat, p.lng)) return p;
        return { ...p, selected: !p.selected };
      })
    );
  };

  const handleSetManualCoord = (id: string, lat: number, lng: number) => {
    setPhotos((prev) =>
      prev.map((p) =>
        p.id === id
          ? { ...p, lat, lng, coordSource: 'manual', selected: true }
          : p
      )
    );
    setPickingPhotoId(null);
    setActivePhotoId(id);
    setFocusRequest((prev) => ({ id, nonce: (prev?.nonce ?? 0) + 1 }));
    setNotice({
      tone: 'info',
      message: `已手動補上座標 (${lat.toFixed(5)}, ${lng.toFixed(5)})，並自動加入路線`,
    });
  };

  const handleClearManualCoord = (id: string) => {
    setPhotos((prev) =>
      prev.map((p) =>
        p.id === id
          ? { ...p, lat: null, lng: null, coordSource: 'none', selected: false }
          : p
      )
    );
    if (pickingPhotoId === id) setPickingPhotoId(null);
  };

  const handleRemovePhoto = (id: string) => {
    setPhotos((prev) => prev.filter((p) => p.id !== id));
    setPreferredCoverIds((prev) => prev.filter((x) => x !== id));
    if (activePhotoId === id) setActivePhotoId(null);
    if (pickingPhotoId === id) setPickingPhotoId(null);
  };

  const handleToggleCover = (id: string) => {
    setPreferredCoverIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleSetClusterCover = (id: string) => {
    // Move id to end so it takes highest priority inside its merged cluster
    setPreferredCoverIds((prev) => [...prev.filter((x) => x !== id), id]);
  };

  const handleBulkSelect = (selected: boolean) => {
    const visibleIds = new Set(
      visibleListPhotos
        .filter((p) => isValidCoord(p.lat, p.lng))
        .map((p) => p.id)
    );
    setPhotos((prev) =>
      prev.map((p) => (visibleIds.has(p.id) ? { ...p, selected } : p))
    );
  };

  const handleClearAll = () => {
    setPhotos([]);
    setSkippedFiles([]);
    setPreferredCoverIds([]);
    setActivePhotoId(null);
    setPickingPhotoId(null);
    setNotice(null);
    setKeyword('');
    setDateFrom('');
    setDateTo('');
    setTab('all');
    void clearPersistedStorage();
  };

  const handleFocusPhoto = (id: string) => {
    setActivePhotoId(id);
    setFocusRequest((prev) => ({ id, nonce: (prev?.nonce ?? 0) + 1 }));
  };

  const totalMissingAll = useMemo(
    () => photos.filter((p) => !isValidCoord(p.lat, p.lng)).length,
    [photos]
  );

  return (
    <div
      className="pm-shell"
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {/* Hidden file & folder inputs */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,.heic,.heif,.jpg,.jpeg,.png,.webp,.tif,.tiff"
        multiple
        hidden
        onChange={handleFileChange}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        hidden
        onChange={handleFileChange}
      />

      {/* Full-window drag overlay */}
      {isDragging && (
        <div className="pm-drop-overlay">
          <div className="pm-drop-box">
            <Upload size={36} />
            <h2>放開以匯入照片或資料夾</h2>
            <p>所有解析皆於瀏覽器本機完成，絕不上傳至外部伺服器</p>
          </div>
        </div>
      )}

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

        {/* Upload actions */}
        <div className="pm-upload-bar">
          <button
            type="button"
            className="pm-btn-primary"
            onClick={() => fileInputRef.current?.click()}
            disabled={Boolean(parsing)}
          >
            <ImagePlus size={15} />
            <span>選擇照片</span>
          </button>
          <button
            type="button"
            className="pm-btn-secondary"
            onClick={() => folderInputRef.current?.click()}
            disabled={Boolean(parsing)}
          >
            <FolderOpen size={15} />
            <span>選擇資料夾</span>
          </button>
          {photos.length === 0 && (
            <button
              type="button"
              className="pm-btn-demo"
              onClick={handleLoadDemo}
              title="載入台北一日行程範例資料"
            >
              <Sparkles size={14} />
              <span>範例</span>
            </button>
          )}
        </div>

        {/* Parsing progress */}
        {parsing && (
          <div className="pm-progress">
            <div className="pm-progress-head">
              <span>
                <Loader2 size={13} className="pm-spin" /> 正在解析 EXIF 與縮圖…
              </span>
              <strong>
                {parsing.done} / {parsing.total}
              </strong>
            </div>
            <div className="pm-progress-track">
              <div
                className="pm-progress-fill"
                style={{
                  width: `${Math.round((parsing.done / Math.max(1, parsing.total)) * 100)}%`,
                }}
              />
            </div>
            <div className="pm-progress-file">{parsing.currentName}</div>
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
                setKeyword('');
                setDateFrom('');
                setDateTo('');
              }}
            />

            {/* Bulk toolbar */}
            {tab !== 'skipped' && (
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
                <Upload size={26} />
              </div>
              <h3>匯入照片以建立地圖路線</h3>
              <p>
                支援多選照片、整個資料夾，或直接拖曳檔案至此視窗。將自動讀取 EXIF
                座標與拍攝時間，依序串連成路線。
              </p>
              <button
                type="button"
                className="pm-btn-demo-lg"
                onClick={handleLoadDemo}
              >
                <Sparkles size={15} />
                載入範例資料立即體驗
              </button>
              <div className="pm-empty-note">
                支援 JPG / PNG / WebP / HEIC / TIFF・無 GPS 照片也能手動補座標
              </div>
            </div>
          ) : tab === 'skipped' ? (
            <div className="pm-skipped-list">
              {skippedFiles.length === 0 ? (
                <div className="pm-list-empty">沒有被略過的檔案</div>
              ) : (
                skippedFiles.map((file) => (
                  <div key={file.id} className="pm-skipped-card">
                    <AlertTriangle size={16} className="pm-skipped-icon" />
                    <div className="pm-skipped-body">
                      <div className="pm-skipped-name" title={file.relativePath}>
                        {file.name}
                      </div>
                      <div className="pm-skipped-reason">{file.reason}</div>
                      <div className="pm-skipped-meta">
                        {formatFileSize(file.size)}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : (
            <div className="pm-card-list">
              {tab === 'missing' && visibleListPhotos.length > 0 && (
                <div className="pm-missing-alert">
                  <AlertTriangle size={14} />
                  <span>
                    這些照片不含有效 GPS 座標，預設<strong>略過不畫線</strong>。可點選下方按鈕直接在地圖上指定位置或輸入經緯度。
                  </span>
                </div>
              )}

              {tab === 'all' && totalMissingAll > 0 && (
                <button
                  type="button"
                  className="pm-missing-jump"
                  onClick={() => setTab('missing')}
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
                visibleListPhotos.map((photo) => (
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
                  />
                ))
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
          markerMode={markerMode}
          onChangeMarkerMode={setMarkerMode}
          clusteringEnabled={clusteringEnabled}
          onToggleClustering={() => setClusteringEnabled((v) => !v)}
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
        />
      </main>
    </div>
  );
}

export default App;
