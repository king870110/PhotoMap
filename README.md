# PhotoMap — 本機照片地圖與路線工具

一個 100% 在瀏覽器本機運行的「自選照片＋地圖標記＋路線連線」小工具。所有照片解析、EXIF 讀取、縮圖壓縮與路線排序皆在本機完成，**絕不上傳至任何外部伺服器**。

## 技術架構與精簡依賴

- **前端框架**：React 19 + TypeScript + Vite
- **地圖引擎**：Leaflet（直接以 React Ref 封裝，零額外 peer dependency 問題）
- **EXIF 解析**：`exifr`（支援 JPG / PNG / WebP / HEIC / TIFF）
- **圖示**：`lucide-react`

```
PhotoMap/
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
└── src/
    ├── main.tsx                # 應用程式進入點
    ├── index.css               # 完整 UI 與地圖標記樣式
    ├── App.tsx                 # 主狀態管理、匯入、篩選、拖曳與協調邏輯
    ├── types/
    │   └── photo.ts            # PhotoRecord / SkippedFile / OrderedPhoto 型別
    ├── utils/
    │   ├── geo.ts              # 座標驗證、Haversine 距離、方位角、時間排序與重疊分群
    │   ├── photoParser.ts      # EXIF 解析、時間退回策略、Canvas 縮圖壓縮與批次併發
    │   └── demoData.ts         # 台北一日行程內建範例資料（含重疊點與無 GPS 照片）
    └── components/
        ├── FilterBar.tsx       # 關鍵字 / 日期區間篩選與狀態分頁
        ├── PhotoCard.tsx       # 照片清單卡片、勾選開關、手動補座標表單
        └── PhotoMap.tsx        # Leaflet 地圖、路線箭頭、重疊展開與點地圖補座標模式
```

## 核心資料模型

```ts
export interface PhotoRecord {
  id: string;                 // 穩定去重鍵值 (relativePath::size::lastModified)
  name: string;               // 檔名
  relativePath: string;       // 資料夾相對路徑
  size: number;               // 檔案大小 (bytes)
  mimeType: string;
  lat: number | null;         // 緯度（無定位時為 null）
  lng: number | null;         // 經度（無定位時為 null）
  coordSource: 'exif' | 'manual' | 'none';
  takenAt: number | null;     // 拍攝時間戳 (ms)
  takenAtIso: string | null;
  timeSource: 'exif' | 'file';// 優先 EXIF 拍攝時間，若無退回檔案修改時間
  thumbnail: string | null;   // Canvas 縮小後的 JPEG Data URL (≤ 240px)
  selected: boolean;          // 是否參與地圖標記與路線連線
  cameraModel?: string;
  width?: number;
  height?: number;
  isDemo?: boolean;
}
```

## 安裝與啟動

> 需求：Node.js 18+（已驗證於 macOS / Windows 桌面瀏覽器）

```bash
# 1. 安裝依賴
npm install

# 2. 啟動開發伺服器（瀏覽器自動開啟 http://localhost:5173）
npm run dev

# 3. 型別檢查與正式建置
npm run typecheck
npm run build

# 4. 預覽正式建置結果
npm run preview
```

## Docker 啟動方式（免安裝 Node.js）

專案提供多階段建置的 [Dockerfile](Dockerfile)（Node 22 建置 + Nginx Alpine 提供靜態檔案，所有照片解析依然 100% 在瀏覽器本機執行）。

### 使用 Docker Compose（推薦）

```bash
# 建置並於背景啟動（預設監聽 http://localhost:8080）
docker compose up -d --build

# 如需自訂埠號（例如 3000）
PORT=3000 docker compose up -d --build

# 查看狀態 / 日誌 / 停止並移除容器
docker compose ps
docker compose logs -f
docker compose down
```

### 僅使用 Docker 指令

```bash
docker build -t photomap:local .
docker run -d --name photomap -p 8080:80 photomap:local
```

> 瀏覽器開啟 `http://localhost:8080` 即可使用（健康檢查端點：`http://localhost:8080/healthz`）。

## 功能亮點

1. **多方式匯入照片**：支援多選照片檔案、選擇整個資料夾（`webkitdirectory`），以及全視窗拖曳檔案／資料夾匯入。
2. **即時篩選與同步更新**：關鍵字、日期區間與勾選狀態變動時，地圖標記與路線會即時重算同步，且不重複掃描原圖。
3. **標記與預覽**：支援「編號圓點」與「縮圖氣泡」雙模式切換；起點（綠）、途經（青）、終點（紅）色彩區分；Hover 顯示精簡預覽，點擊顯示詳細卡片並支援一鍵複製經緯度。
4. **時間排序與路線連線**：自動依拍攝時間由舊到新連線，附上行進方向箭頭、距離與時間跨度統計，支援顯示／隱藏路線切換。
5. **動態縮放聚合與自訂封面**：地圖縮小時自動將相近照片聚合成單一代表縮圖（並顯示張數與順序區間），放大時逐步拆開顯示更多點位；支援切換預設封面規則（最早／最新一張），也可點擊聚合點彈窗或左側清單 ★ 指定任一張照片為區域封面。
6. **重疊座標展開處理**：放大至近距離（Z18+）或關閉聚合模式時，距離小於 15 公尺的相近／相同座標會以螢幕像素扇形展開並以虛線連回真實 GPS 圓點。
6. **無 GPS 與異常檔案處理**：無定位照片獨立列出於「無定位」分頁，預設略過不畫線，並直接支援「點地圖補座標」與「輸入經緯度」；不支援或損毀檔案會跳過並顯示友善說明於「已略過」分頁。
7. **OpenStreetMap 預設底圖與離線網格**：預設採用 OpenStreetMap（`tile.openstreetmap.org`），並保留 CartoDB 簡潔淺色底圖與無外部連線的「離線網格」模式供切換。
8. **本機自動保存（IndexedDB）**：匯入過的照片縮圖、座標、自訂封面與偏好設定會自動儲存在瀏覽器本機 IndexedDB，重新整理或重開分頁無須重新匯入（點擊「清空清單」可一併清除快取）。
9. **路線時間動畫播放**：點擊地圖下方「播放路線動畫」即可依拍攝時間順序平滑推進，支援播放／暫停、拖曳時間進度條、速度切換（`0.5×` / `1×` / `2×` / `4×`）與即時照片預覽。
10. **內建範例資料**：點擊「載入範例資料立即體驗」即可立刻測試路線連線、縮放聚合、自訂封面、時間動畫與手動補座標流程。

## 注意事項

- 桌面版 Chrome / Firefox 通常不支援直接解碼 HEIC 圖片縮圖，但 `exifr` 仍可嘗試讀取其 GPS 與拍攝時間；若無法產生縮圖，會以相機圖示佔位並正常標記於地圖上。
- 外部地圖圖磚（CartoDB / OpenStreetMap）需要網路連線才能載入街道背景；若處於完全離線環境，請將右上角底圖切換為「離線網格」。
