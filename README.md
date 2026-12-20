# PhotoMap

PhotoMap 是一個在瀏覽器本機執行的照片地圖與路線工具。使用者指定固定資料夾後，系統會讀取照片的 EXIF 定位、拍攝時間與縮圖，並在地圖上標記、篩選與串聯路線。

照片不會上傳至後端伺服器；解析、縮圖、座標手動修正與偏好設定均在瀏覽器本機處理。

## 功能

- 固定資料夾來源：Docker 掛載的 `/photos` 資料夾會自動掃描，瀏覽器模式可選擇並記住資料夾。
- 子資料夾支援：會遞迴讀取資料夾內的圖片。
- 格式支援：JPG、JPEG、PNG、WebP、HEIC、HEIF、TIFF、GIF、BMP 與 AVIF。
- HEIC 預覽：瀏覽器無法原生解碼時會使用 `heic2any` 轉換後預覽。
- EXIF 定位與時間：優先讀取 GPS 與拍攝時間，缺少時間時退回檔案修改時間。
- 地圖路線：依拍攝時間排序選取的定位照片。
- 地圖聚合：依縮放層級合併相近點，放大後展開個別照片。
- 畫面上限：聚合與展開模式每次最多建立 100 個地圖標記。
- 左側清單分批載入：每次顯示 100 筆，可繼續載入更多。
- 照片放大：點選卡片或地圖照片可開啟燈箱，支援 `−`／`＋` 縮放與適應螢幕。
- 原圖來源：Docker 模式可直接載入 `/photos/...` 原圖；瀏覽器模式可在資料夾仍授權時由原始檔案建立預覽連結。
- 無 GPS 處理：可在地圖點選位置或手動輸入經緯度。
- 本機快取：照片縮圖、座標修正與偏好設定會保存於 IndexedDB。
- 路線動畫：支援播放、暫停、進度拖曳、重置與 `0.5×` 至 `64×` 速度切換。

## 技術架構

- React 19
- TypeScript
- Vite
- Leaflet
- `exifr`
- `heic2any`
- IndexedDB
- Nginx Docker 靜態服務

主要目錄：

```text
src/
├── App.tsx                 主畫面與資料夾流程
├── components/
│   ├── FilterBar.tsx       篩選與分頁工具列
│   ├── PhotoCard.tsx       左側照片卡片
│   ├── PhotoMap.tsx        地圖、聚合、燈箱互動與路線動畫
│   └── RoutePlayer.tsx     路線動畫播放器
├── types/                  PhotoRecord 與地圖型別
└── utils/
    ├── folderSync.ts       掛載資料夾掃描與同步
    ├── geo.ts              路線、座標與聚合演算法
    ├── localFolder.ts      瀏覽器資料夾選擇與權限
    ├── photoParser.ts      EXIF 與縮圖解析
    └── storage.ts          IndexedDB 本機快取
```

## 本機開發

需求：Node.js 18 或以上。

```bash
npm install
npm run dev
npm run typecheck
npm run build
npm run preview
```

預設開發網址：`http://localhost:5173`

## Docker 啟動

### Docker Compose

專案可將任意本機資料夾掛載到容器的 `/photos`。

預設掛載 `./photos`：

```bash
# 建置並於背景啟動
docker compose up -d --build

# 檢查狀態
docker compose ps

# 查看日誌
docker compose logs -f

# 停止容器
docker compose down
```

瀏覽器開啟：`http://localhost:8080`

健康檢查：`http://localhost:8080/healthz`

## GitHub Pages 部署

GitHub Pages 建置會使用專案頁路徑 `/PhotoMap/`；Docker 與本機建置預設使用根路徑 `/`。將變更推送到 `main` 後，GitHub Actions 會自動建置並部署網站；也可在 Actions 頁面手動執行 `Deploy to GitHub Pages`。

首次部署前，請至儲存庫 **Settings → Pages**，將 **Build and deployment → Source** 設為 **GitHub Actions**。部署完成後可透過 `https://king870110.github.io/PhotoMap/` 開啟。

若資料夾位於其他位置，可建立 `.env`：

```env
PHOTOS_DIR=/Users/your-name/Pictures
PORT=8080
```

再啟動：

```bash
docker compose up -d --build
```

### 只使用 Docker

```bash
docker build -t photomap:local .
docker run -d --name photomap -p 8080:80 \
  -v /absolute/path/to/photos:/usr/share/nginx/photos:ro \
  photomap:local
```

## 固定資料夾操作

### Docker 模式

將照片放入掛載資料夾後，重新整理頁面或點「重新掃描」即可更新。容器只負責讀取與提供原圖，EXIF 與縮圖解析仍在瀏覽器執行。

### 一般瀏覽器模式

點「選擇資料夾」並授權資料夾讀取。支援 File System Access API 的瀏覽器可記住資料夾，並下次重新授權後繼續使用。

瀏覽器模式支援動態掃描資料夾，但關閉分頁、重新整理或瀏覽器結束後，解析中的批次會中止。Docker 持續運行不代表瀏覽器解析會在背景持續執行。

## HEIC / HEIF

HEIC 可讀取 EXIF，但瀏覽器縮圖支援取決於瀏覽器與作業系統：

- 已支援 HEIC 解碼：可直接產生縮圖。
- 未支援：系統會嘗試 `heic2any` 在瀏覽器中轉換。
- 放大預覽：會嘗試讀取原圖並轉換，不使用縮圖做放大來源。

HEIC 選擇與轉換不會修改原始檔案。

## 資料保存與刪除

- 照片資料與偏好會儲存在瀏覽器 IndexedDB。
- 點左側垃圾桶只移除瀏覽器清單中的紀錄，不刪除磁碟原檔。
- 「清空清單」會清除快取紀錄；不會刪除掛載或本機資料夾中的照片。
- 原始照片仍由資料夾或瀏覽器檔案來源提供。

## 隱私與資料處理

- 相片、縮圖、GPS、拍攝時間與編輯資料預設只在瀏覽器或已掛載的本機資料夾處理。
- 專案不包含相片上傳 API，也不會主動把原始照片傳送至第三方伺服器。
- 地圖底圖載入時瀏覽器會向圖磚服務提供一般網路請求資訊，例如 IP 位址與瀏覽的地圖座標範圍。
- IndexedDB 快取可能包含縮圖、座標與偏好設定；使用「清空清單」可清除本機照片快取，但不會刪除原始檔案。
- 若使用外部地圖圖磚、分析工具或自行部署代理，請依該服務條款另行評估隱私需求。

## 第三方授權與相依性

本專案使用 React、Vite、Leaflet、Exifr、heic2any、Lucide 與 Nginx 等第三方元件。這些元件各自受其原始授權條款約束；發行修改版或 Docker 映像時請保留其授權與 NOTICE。

## 貢獻

歡迎提交錯誤回報、功能需求與 Pull Request。

- 提交前請執行 `npm run typecheck` 與 `npm run build`。
- 不要提交相片、個人 GPS 資料、`.env`、瀏覽器快取或大型媒體檔案。
- HEIC、地圖、資料夾權限與解析效能變更請附最小可重現案例。
- 請勿將未授權的照片、商標、地圖資料或其他受版權保護內容加入測試資料。

## 安全回報

若發現安全問題，請透過私人管道聯繫維護者，不要公開張貼可直接利用的弱點細節、憑證或個人資料。請附影響範圍、重現步驟、版本與修復建議。

## 授權與商用限制

本專案採用 [Non-Commercial Source License](LICENSE)：僅允許個人、教育、研究與其他非商業用途使用、修改與散布。

未經著作權人事先書面許可，不得將本專案或其修改版用於營利、銷售、付費服務、商業產品或其他為牟利目的的服務。

若需商業授權，請在發布或部署前聯繫專案維護者取得書面授權。

## 注意事項

- 瀏覽器解析需要頁面保持開啟；Docker 容器不會代替瀏覽器執行 EXIF／縮圖解析。
- Chrome 或 Edge 可透過資料夾記憶功能較完整使用固定資料夾；Safari／Firefox 的支援與權限行為可能不同。
- OpenStreetMap 圖磚需要網路連線；離線時可切換為離線網格底圖。
- 原圖放大品質取決於原始檔案及瀏覽器的 HEIC 解碼／轉換能力。
