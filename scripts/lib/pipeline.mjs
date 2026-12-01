import { BaiduError, fetchAoi, suggestPlace } from './baidu.mjs';
import {
  MAX_AREA_M2, MIN_AREA_M2, boundsOf, normalizeCityName, normalizePlaceName, ringAreaM2,
} from './geo.mjs';
import { findRowById, findRowByNameNorm, insertPlaceRow, readPlaceRow } from './supabase.mjs';

/**
 * 一个地点走完整条链：
 * 百度建议 → 城市/名称门槛 → AOI 面 → 面积与自交门槛 →
 * 查重（name_norm + id）→ 插入 → 回读核对。
 *
 * 返回 status 而不是抛异常，调用方（CLI/agent）按状态汇报。
 */
export const STATUS = Object.freeze({
  inserted: '已新增并回读通过',
  existing: '库里已有，未覆盖',
  ready: '可入库（预演）',
  'no-match': '百度没有匹配地点',
  'city-mismatch': '百度结果不在指定城市',
  'name-mismatch': '百度规范名与输入不一致',
  'no-aoi': '没有 AOI 面（只有点位）',
  'too-small': 'AOI 面积过小',
  'too-large': 'AOI 面积过大',
  'self-intersect': '边界自交',
  'bad-response': '百度返回坏响应',
  'verify-failed': '已写入但回读不一致',
  error: '失败',
});

function samePoint(a, b) {
  return Array.isArray(a) && Array.isArray(b)
    && Math.abs(Number(a[0]) - Number(b[0])) < 1e-6
    && Math.abs(Number(a[1]) - Number(b[1])) < 1e-6;
}

function matchesRow(row, expected) {
  if (!row) return false;
  if (row.name !== expected.name) return false;
  if (Number(row.pts) !== expected.polygon.length) return false;
  const bounds = Array.isArray(row.bounds) ? row.bounds.map(Number) : [];
  if (bounds.length !== 4 || bounds.some((v, i) => Math.abs(v - expected.bounds[i]) > 1e-6)) return false;
  if (Array.isArray(row.polygon) && row.polygon.length > 0) {
    if (!samePoint(row.polygon[0], expected.polygon[0])) return false;
    if (!samePoint(row.polygon[row.polygon.length - 1], expected.polygon[expected.polygon.length - 1])) return false;
  }
  return true;
}

export async function addPlace(options) {
  const {
    query, city = '', exact = false, uid = '', name = '',
    dryRun = false, cfg, fetchImpl = globalThis.fetch, timeoutMs = 20000,
  } = options;
  const started = Date.now();
  const base = { query, city, dryRun };
  const done = (status, extra = {}) => ({
    status,
    label: STATUS[status] ?? status,
    ms: Date.now() - started,
    ...base,
    ...extra,
  });

  const text = String(query ?? '').trim();
  if (text.length < 2 || text.length > 80) {
    return done('error', { message: '地点名长度需在 2–80 字之间' });
  }

  try {
    const suggestion = uid
      ? { uid, label: name || text, city: '', district: '' }
      : await suggestPlace(text, fetchImpl, timeoutMs);
    if (!suggestion) return done('no-match', { message: '百度建议为空' });

    if (city) {
      const wanted = normalizeCityName(city);
      const got = normalizeCityName(suggestion.city);
      if (wanted && got && !got.includes(wanted) && !wanted.includes(got)) {
        return done('city-mismatch', {
          matchedName: suggestion.label,
          actualCity: suggestion.city,
          message: `百度结果在「${suggestion.city}」，不是「${city}」`,
        });
      }
    }

    if (exact && !uid) {
      const a = normalizePlaceName(suggestion.label);
      const b = normalizePlaceName(text);
      if (a !== b) {
        return done('name-mismatch', {
          matchedName: suggestion.label,
          message: `百度规范名是「${suggestion.label}」，与输入不一致`,
        });
      }
    }

    const targetName = (name || suggestion.label).trim();
    const nameNorm = normalizePlaceName(targetName);
    const id = `baidu:${suggestion.uid}`;

    const aoi = await fetchAoi(suggestion.uid, fetchImpl, timeoutMs);
    const polygon = aoi.polygon;
    const areaM2 = Math.round(ringAreaM2(polygon));
    const bounds = boundsOf(polygon);
    const summary = {
      name: targetName,
      nameNorm,
      id,
      uid: suggestion.uid,
      matchedName: suggestion.label,
      actualCity: [suggestion.city, suggestion.district].filter(Boolean).join(' '),
      points: polygon.length,
      areaM2,
      bounds,
      polygon,
    };

    if (areaM2 < MIN_AREA_M2) return done('too-small', { ...summary, message: `面积 ${areaM2} ㎡，小于 ${MIN_AREA_M2} ㎡` });
    if (areaM2 > MAX_AREA_M2) return done('too-large', { ...summary, message: `面积 ${areaM2} ㎡，超过 ${MAX_AREA_M2} ㎡` });

    if (!cfg?.url) {
      if (dryRun) return done('ready', { ...summary, message: '预演模式：未配置 Supabase，未做查重' });
      return done('error', { ...summary, message: '缺少 SUPABASE_URL' });
    }

    let existingByName = null;
    let existingById = null;
    if (cfg.readKey || cfg.writeKey) {
      existingByName = await findRowByNameNorm(cfg, nameNorm, fetchImpl);
      if (existingByName) {
        return done('existing', { ...summary, existingId: existingByName.id, existingPoints: existingByName.pts });
      }
      existingById = await findRowById(cfg, id, fetchImpl);
      if (existingById) {
        return done('existing', { ...summary, existingId: existingById.id, existingPoints: existingById.pts });
      }
    }

    if (dryRun) return done('ready', summary);
    if (!cfg.canWrite) {
      return done('error', { ...summary, message: '写库需要 SUPABASE_SERVICE_ROLE_KEY' });
    }

    const row = {
      id,
      name: targetName,
      name_norm: nameNorm,
      kind: 'area',
      center_lng: Number(((bounds[0] + bounds[2]) / 2).toFixed(6)),
      center_lat: Number(((bounds[1] + bounds[3]) / 2).toFixed(6)),
      polygon,
      bounds,
      pts: polygon.length,
    };

    const inserted = await insertPlaceRow(cfg, row, fetchImpl);
    let note = '';
    if (!inserted.ok) {
      // 2026-11-27 的教训：插入超时不代表没写进去。先回读，再判失败。
      const afterFailure = await readPlaceRow(cfg, id, fetchImpl).catch(() => null);
      if (matchesRow(afterFailure, summary)) {
        return done('inserted', { ...summary, message: '插入响应异常，但回读确认已落库', recovered: true });
      }
      if (inserted.status === 409) {
        return done('existing', { ...summary, message: 'id 已存在（并发或重复写入）' });
      }
      return done('error', {
        ...summary,
        message: `写入失败 HTTP ${inserted.status}：${inserted.text.slice(0, 160)}`,
      });
    }

    const stored = await readPlaceRow(cfg, id, fetchImpl);
    if (!matchesRow(stored, summary)) {
      return done('verify-failed', {
        ...summary,
        storedPoints: stored?.pts ?? null,
        message: '已写入，但回读的名称/点数/边界不一致，需人工核对',
      });
    }
    return done('inserted', { ...summary, note });
  } catch (error) {
    if (error instanceof BaiduError) {
      const status = error.code === 'self-intersect' ? 'self-intersect'
        : error.code === 'bad-response' ? 'bad-response'
          : error.code === 'no-aoi' ? 'no-aoi'
            : 'error';
      return done(status, { message: error.message });
    }
    return done('error', { message: error?.message ?? String(error) });
  }
}
