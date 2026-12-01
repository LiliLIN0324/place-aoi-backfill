/**
 * 百度 AOI 几何：BD09MC（墨卡托米）→ BD09 → GCJ-02，以及边界质量判定。
 *
 * 为什么不用线性拟合：仓库里旧脚本按杭州三点标定了一条直线（残差 ±50 m），
 * 出了杭州就会漂——天安门、广州塔实测偏差可达公里级。这里改用百度官方的
 * MC2LL 分段多项式常量，实测东方明珠/天安门/广州塔均落在 20–45 m 内。
 */

const PI = Math.PI;
const X_PI = (PI * 3000) / 180;

/** 百度 BD09MC → BD09LL 的分段系数（百度官方 convertor 常量）。 */
const MC2LL = [
  [1.410526172116255e-8, 8.98305509648872e-6, -1.9939833816331, 200.9824383106796, -187.2403703815547, 91.6087516669843, -23.38765649603339, 2.57121317296198, -0.03801003308653, 17337981.2],
  [-7.435856389565537e-9, 8.983055097726239e-6, -0.78625201886289, 96.32687599759846, -1.85204757529826, -59.36935905485877, 47.40033549296737, -16.50741931063887, 2.28786674699375, 10260144.86],
  [-3.030883460898826e-8, 8.98305509983578e-6, 0.30071316287616, 59.74293618442277, 7.357984074871, -25.38371002664745, 13.45380521110908, -3.29883767235584, 0.32710905363475, 6856817.37],
  [-1.981981304930552e-8, 8.983055099779535e-6, 0.03278182852591, 40.31678527705744, 0.65659298677277, -4.44255534477492, 0.85341911805263, 0.12923347998204, -0.04625736007561, 4482777.06],
  [3.09191371068437e-9, 8.983055096812155e-6, 6.995724062e-5, 23.10934304144901, -2.3663490511e-4, -0.6321817810242, -0.00663494467273, 0.03430082397953, -0.00466043876332, 2555164.4],
  [2.890871144776878e-9, 8.983055095805407e-6, -3.068298e-8, 7.47137025468032, -3.53937994e-6, -0.02145144861037, -1.234426596e-5, 1.0322952773e-4, -3.23890364e-6, 826088.5],
];

const MC_BANDS = [12890594.86, 8362377.87, 5591021, 3481989.83, 1678043.12, 0];

/** 边界质量门槛：比 MIN 小的多半是亭子/门牌，比 MAX 大的多半是区域级地块。 */
export const MIN_AREA_M2 = 200;
export const MAX_AREA_M2 = 5_000_000;
export const MIN_POINTS = 3;

/** BD09MC 米制坐标 → BD09 经纬度。 */
export function mcToBd09(x, y) {
  let row = MC2LL[MC2LL.length - 1];
  for (let i = 0; i < MC_BANDS.length; i += 1) {
    if (Math.abs(y) >= MC_BANDS[i]) { row = MC2LL[i]; break; }
  }
  const lng = row[0] + row[1] * Math.abs(x);
  const t = Math.abs(y) / row[9];
  const lat = row[2] + row[3] * t + row[4] * t ** 2 + row[5] * t ** 3
    + row[6] * t ** 4 + row[7] * t ** 5 + row[8] * t ** 6;
  return [Math.sign(x) * lng, Math.sign(y) * lat];
}

/** BD09 → GCJ-02（标准反偏移，与高德/腾讯口径一致）。 */
export function bd09ToGcj02(lng, lat) {
  const x = lng - 0.0065;
  const y = lat - 0.006;
  const z = Math.sqrt(x * x + y * y) - 0.00002 * Math.sin(y * X_PI);
  const theta = Math.atan2(y, x) - 0.000003 * Math.cos(x * X_PI);
  return [z * Math.cos(theta), z * Math.sin(theta)];
}

/** BD09MC → GCJ-02，保留 6 位小数。 */
export function mcToGcj(x, y) {
  const [lng, lat] = mcToBd09(x, y);
  const [gLng, gLat] = bd09ToGcj02(lng, lat);
  return [Number(gLng.toFixed(6)), Number(gLat.toFixed(6))];
}

/**
 * 百度 `qt=ext` 的 geo 字段：
 * `4|x1,y1;x2,y2|1-x1,y1,x2,y2,...|2-...`
 * 返回所有环（MC 米），每个环是 [{x,y}, ...]。
 */
export function parseBaiduGeo(geo) {
  const parts = String(geo ?? '').split('|');
  if (parts.length < 3) return null;
  const rings = [];
  for (const segment of parts.slice(2)) {
    for (const chunk of segment.split(';')) {
      const cleaned = chunk.replace(/^\d+-/, '').trim();
      if (!cleaned) continue;
      const nums = cleaned.split(',').map(Number);
      if (nums.length < MIN_POINTS * 2 || nums.length % 2 !== 0) continue;
      const ring = [];
      for (let i = 0; i < nums.length; i += 2) {
        if (!Number.isFinite(nums[i]) || !Number.isFinite(nums[i + 1])) continue;
        ring.push({ x: nums[i], y: nums[i + 1] });
      }
      if (ring.length >= MIN_POINTS) rings.push(ring);
    }
  }
  if (rings.length === 0) return null;
  return { type: Number(parts[0]), rings };
}

/** 墨卡托米环面积，只用来挑最大的环。 */
export function mcRingArea(ring) {
  let twice = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    twice += a.x * b.y - b.x * a.y;
  }
  return Math.abs(twice) / 2;
}

/** GCJ 环面积（米²，等距圆柱近似）。 */
export function ringAreaM2(polygon) {
  if (polygon.length < 3) return 0;
  const lat0 = polygon[0][1];
  const kx = Math.cos((lat0 * PI) / 180) * 111320;
  let twice = 0;
  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    twice += (a[0] * kx) * (b[1] * 110540) - (b[0] * kx) * (a[1] * 110540);
  }
  return Math.abs(twice) / 2;
}

/** 自交检测（轻量版，与线上 simpleFootprint 同口径）。 */
export function isSimpleRing(polygon) {
  const pts = polygon.length > 3
    && polygon[0][0] === polygon[polygon.length - 1][0]
    && polygon[0][1] === polygon[polygon.length - 1][1]
    ? polygon.slice(0, -1)
    : polygon;
  if (pts.length < 3) return false;
  if (new Set(pts.map(p => `${p[0]},${p[1]}`)).size !== pts.length) return false;
  const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  for (let i = 0; i < pts.length; i += 1) {
    for (let j = i + 2; j < pts.length; j += 1) {
      if (i === 0 && j === pts.length - 1) continue;
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const c = pts[j];
      const d = pts[(j + 1) % pts.length];
      if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return false;
    }
  }
  return true;
}

/** 去闭合点：库里既有行存的是不闭合环。 */
export function openRing(polygon) {
  if (polygon.length > 3) {
    const head = polygon[0];
    const tail = polygon[polygon.length - 1];
    if (head[0] === tail[0] && head[1] === tail[1]) return polygon.slice(0, -1);
  }
  return polygon;
}

/** [west, south, east, north]，6 位小数。 */
export function boundsOf(polygon) {
  let west = Infinity; let south = Infinity; let east = -Infinity; let north = -Infinity;
  for (const [lng, lat] of polygon) {
    west = Math.min(west, lng);
    east = Math.max(east, lng);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  return [west, south, east, north].map(v => Number(v.toFixed(6)));
}

/**
 * 与线上 `normalizeShapeName` 完全一致：
 * 小写、去掉空白与常见分隔符。改这里等于改库里的 name_norm 口径。
 */
export function normalizePlaceName(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[\s\u3000·．.,，()（）\-—_/]+/g, '');
}

/** 城市名归一：去掉末尾的「市」。 */
export function normalizeCityName(value) {
  return String(value ?? '').replace(/市$/, '').trim();
}
