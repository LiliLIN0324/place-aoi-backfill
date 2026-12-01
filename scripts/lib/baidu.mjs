import { mcRingArea, mcToGcj, openRing, parseBaiduGeo, isSimpleRing } from './geo.mjs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
const HEADERS = { 'User-Agent': UA, Referer: 'https://map.baidu.com/' };

/** 百度侧的可分类失败：调用方据此决定「不写库」，而不是抛栈。 */
export class BaiduError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'BaiduError';
    this.code = code;
  }
}

async function getJson(url, fetchImpl, timeoutMs) {
  let response;
  try {
    response = await fetchImpl(url, {
      headers: HEADERS,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new BaiduError('network', `百度请求失败：${error?.message ?? error}`);
  }
  const text = await response.text();
  if (!response.ok) throw new BaiduError('http', `百度返回 HTTP ${response.status}`);
  try {
    return JSON.parse(text);
  } catch {
    // 2026-11-27 富阳银泰就是这种：连续返回坏转义 JSON。绝不能猜内容写库。
    throw new BaiduError('bad-response', `百度返回的不是可解析 JSON：${text.slice(0, 120)}`);
  }
}

/**
 * 名称/地址 → 百度建议第一条。
 * 字段：city$district$$label$type$uid$city$district$
 */
export async function suggestPlace(query, fetchImpl, timeoutMs = 20000) {
  const url = `https://map.baidu.com/su?wd=${encodeURIComponent(query)}&cid=289&type=0&pc_ver=2&newmap=1&ie=utf-8&oue=1&fromproduct=jsapi&res=api`;
  const body = await getJson(url, fetchImpl, timeoutMs);
  const first = (body?.s ?? [])[0];
  if (!first) return null;
  const fields = String(first).split('$');
  const uid = fields[5];
  const label = (fields[3] ?? '').trim();
  if (!uid || !label) return null;
  return {
    uid,
    label,
    city: (fields[0] ?? '').trim(),
    district: (fields[1] ?? '').trim(),
  };
}

/** uid → 最大环的 GCJ-02 边界；没有面就抛 no-aoi。 */
export async function fetchAoi(uid, fetchImpl, timeoutMs = 25000) {
  const body = await getJson(
    `https://map.baidu.com/?qt=ext&uid=${uid}&ext_ver=new&l=18`,
    fetchImpl,
    timeoutMs,
  );
  const geo = body?.content?.geo;
  if (!geo) throw new BaiduError('no-aoi', '这个 POI 只有点位，没有 AOI 面');
  const parsed = parseBaiduGeo(geo);
  if (!parsed) throw new BaiduError('no-aoi', 'geo 字段解析不出可用环');
  const rings = parsed.rings
    .map(ring => ({ ring, area: mcRingArea(ring) }))
    .sort((a, b) => b.area - a.area);
  const polygon = openRing(rings[0].ring.map(point => mcToGcj(point.x, point.y)));
  if (polygon.length < 3) throw new BaiduError('no-aoi', `边界只有 ${polygon.length} 点`);
  if (!isSimpleRing(polygon)) throw new BaiduError('self-intersect', '边界自交，不能用');
  return {
    polygon,
    ringCount: rings.length,
    geoType: parsed.type,
  };
}
