import type { PhotoRecord } from '../types/photo';

function makeDemoThumbnail(
  title: string,
  subtitle: string,
  gradientFrom: string,
  gradientTo: string,
  accentColor: string
): string {
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="240" height="168" viewBox="0 0 240 168">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="${gradientFrom}" />
          <stop offset="100%" stop-color="${gradientTo}" />
        </linearGradient>
      </defs>
      <rect width="240" height="168" fill="url(#g)" />
      <circle cx="186" cy="42" r="24" fill="${accentColor}" opacity="0.35" />
      <path d="M0 128 Q60 88 118 114 T240 100 L240 168 L0 168 Z" fill="#0f172a" opacity="0.22" />
      <path d="M0 142 Q78 112 152 132 T240 118 L240 168 L0 168 Z" fill="#0f172a" opacity="0.30" />
      <rect x="14" y="14" width="54" height="20" rx="10" fill="rgba(255,255,255,0.26)" />
      <text x="41" y="28" text-anchor="middle" font-family="system-ui, sans-serif" font-size="10" font-weight="600" fill="#ffffff">DEMO</text>
      <text x="16" y="132" font-family="system-ui, sans-serif" font-size="18" font-weight="700" fill="#ffffff">${title}</text>
      <text x="16" y="152" font-family="system-ui, sans-serif" font-size="11" fill="rgba(255,255,255,0.88)">${subtitle}</text>
    </svg>
  `.trim();
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

/**
 * Generates sample local photos along a Taipei day-trip route, including
 * overlapping coordinates and a photo without GPS so every feature can be tested immediately.
 */
export function createDemoPhotos(): PhotoRecord[] {
  const baseDate = new Date();
  baseDate.setHours(9, 0, 0, 0);

  const atOffset = (minutes: number) => {
    const t = baseDate.getTime() + minutes * 60_000;
    return { takenAt: t, takenAtIso: new Date(t).toISOString() };
  };

  return [
    {
      id: 'demo::01_taipei_main.jpg',
      name: '01_台北車站集合.jpg',
      relativePath: '範例行程/01_台北車站集合.jpg',
      size: 2_418_000,
      mimeType: 'image/jpeg',
      lat: 25.0478,
      lng: 121.5170,
      coordSource: 'exif',
      ...atOffset(0),
      timeSource: 'exif',
      thumbnail: makeDemoThumbnail('台北車站', '晨光出發', '#0f766e', '#115e59', '#99f6e4'),
      selected: true,
      cameraModel: 'Demo Camera',
      isDemo: true,
    },
    {
      id: 'demo::02_chiang_kai_shek.jpg',
      name: '02_中正紀念堂廣場.jpg',
      relativePath: '範例行程/02_中正紀念堂廣場.jpg',
      size: 3_102_000,
      mimeType: 'image/jpeg',
      lat: 25.0345,
      lng: 121.5218,
      coordSource: 'exif',
      ...atOffset(42),
      timeSource: 'exif',
      thumbnail: makeDemoThumbnail('自由廣場', '藍天倒影', '#0284c7', '#1d4ed8', '#bae6fd'),
      selected: true,
      cameraModel: 'Demo Camera',
      isDemo: true,
    },
    {
      id: 'demo::03_daan_park.jpg',
      name: '03_大安森林公園散步.jpg',
      relativePath: '範例行程/03_大安森林公園散步.jpg',
      size: 2_874_000,
      mimeType: 'image/jpeg',
      lat: 25.0298,
      lng: 121.5356,
      coordSource: 'exif',
      ...atOffset(95),
      timeSource: 'exif',
      thumbnail: makeDemoThumbnail('大安森林公園', '林蔭步道', '#15803d', '#0f766e', '#bbf7d0'),
      selected: true,
      cameraModel: 'Demo Camera',
      isDemo: true,
    },
    {
      id: 'demo::04_taipei101_a.jpg',
      name: '04_台北101_仰望視角.jpg',
      relativePath: '範例行程/04_台北101_仰望視角.jpg',
      size: 3_520_000,
      mimeType: 'image/jpeg',
      lat: 25.033964,
      lng: 121.564472,
      coordSource: 'exif',
      ...atOffset(165),
      timeSource: 'exif',
      thumbnail: makeDemoThumbnail('台北 101', '同座標 #1', '#4338ca', '#1e40af', '#c7d2fe'),
      selected: true,
      cameraModel: 'Demo Camera',
      isDemo: true,
    },
    {
      id: 'demo::05_taipei101_b.jpg',
      name: '05_台北101_廣場咖啡.jpg',
      relativePath: '範例行程/05_台北101_廣場咖啡.jpg',
      size: 2_980_000,
      mimeType: 'image/jpeg',
      lat: 25.03398,
      lng: 121.56449,
      coordSource: 'exif',
      ...atOffset(178),
      timeSource: 'exif',
      thumbnail: makeDemoThumbnail('廣場咖啡', '同座標 #2', '#7c2d12', '#b45309', '#fed7aa'),
      selected: true,
      cameraModel: 'Demo Camera',
      isDemo: true,
    },
    {
      id: 'demo::06_elephant_mountain.jpg',
      name: '06_象山六巨石夕陽.jpg',
      relativePath: '範例行程/06_象山六巨石夕陽.jpg',
      size: 4_120_000,
      mimeType: 'image/jpeg',
      lat: 25.0274,
      lng: 121.5761,
      coordSource: 'exif',
      ...atOffset(250),
      timeSource: 'exif',
      thumbnail: makeDemoThumbnail('象山步道', '黃昏市景', '#be123c', '#9a3412', '#fecdd3'),
      selected: true,
      cameraModel: 'Demo Camera',
      isDemo: true,
    },
    {
      id: 'demo::07_indoor_dinner.jpg',
      name: '07_夜市晚餐_無GPS.jpg',
      relativePath: '範例行程/07_夜市晚餐_無GPS.jpg',
      size: 1_940_000,
      mimeType: 'image/jpeg',
      lat: null,
      lng: null,
      coordSource: 'none',
      ...atOffset(325),
      timeSource: 'file',
      thumbnail: makeDemoThumbnail('無定位照片', '可手動補座標', '#475569', '#334155', '#fbbf24'),
      selected: false,
      cameraModel: 'Demo Camera',
      isDemo: true,
    },
  ];
}
