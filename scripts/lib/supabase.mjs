import { authHeaders } from './env.mjs';

/**
 * place_shapes 的 REST 访问。刻意不实现 DELETE / upsert：
 * 这个 skill 的硬约束是「只新增，不覆盖、不删除既有场地」。
 * 唯一允许的写操作是 POST 一条新行。
 */

const TABLE = '/rest/v1/place_shapes';
const ROW_FIELDS = 'id,name,pts,bounds,polygon';

async function request(cfg, path, { method = 'GET', key, body, prefer, fetchImpl, timeoutMs = 15000 }) {
  const headers = {
    ...authHeaders(key),
    ...(body ? { 'Content-Type': 'application/json' } : {}),
    ...(prefer ? { Prefer: prefer } : {}),
  };
  let response;
  try {
    response = await fetchImpl(`${cfg.url}${TABLE}${path}`, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(`Supabase 请求失败：${error?.message ?? error}`);
  }
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* 保留原文给报错 */ }
  return { ok: response.ok, status: response.status, text, data };
}

function readKeyOf(cfg) {
  const key = cfg.readKey || cfg.writeKey;
  if (!key) throw new Error('缺少读库凭据：SUPABASE_SERVICE_ROLE_KEY 或 anon/publishable key');
  return key;
}

export async function findRowByNameNorm(cfg, nameNorm, fetchImpl) {
  const result = await request(cfg, `?name_norm=eq.${encodeURIComponent(nameNorm)}&select=id,name,pts&limit=1`, {
    key: readKeyOf(cfg), fetchImpl,
  });
  if (!result.ok) return null; // 读不确定时不写：宁可不补，也不覆盖
  return Array.isArray(result.data) && result.data.length > 0 ? result.data[0] : null;
}

export async function findRowById(cfg, id, fetchImpl) {
  const result = await request(cfg, `?id=eq.${encodeURIComponent(id)}&select=id,name,pts&limit=1`, {
    key: readKeyOf(cfg), fetchImpl,
  });
  if (!result.ok) return null;
  return Array.isArray(result.data) && result.data.length > 0 ? result.data[0] : null;
}

export async function insertPlaceRow(cfg, row, fetchImpl) {
  if (!cfg.writeKey) throw new Error('写库需要 SUPABASE_SERVICE_ROLE_KEY');
  return request(cfg, '', {
    method: 'POST',
    key: cfg.writeKey,
    body: JSON.stringify(row),
    prefer: 'return=representation',
    fetchImpl,
  });
}

export async function readPlaceRow(cfg, id, fetchImpl) {
  const result = await request(cfg, `?id=eq.${encodeURIComponent(id)}&select=${ROW_FIELDS}&limit=1`, {
    key: readKeyOf(cfg), fetchImpl,
  });
  if (!result.ok) throw new Error(`回读失败：HTTP ${result.status} ${result.text.slice(0, 160)}`);
  return Array.isArray(result.data) && result.data.length > 0 ? result.data[0] : null;
}

/** 只读探活：确认 URL、key 与表名可用，不暴露行数或内容。 */
export async function probeTable(cfg, fetchImpl) {
  const result = await request(cfg, '?select=id&limit=1', {
    key: readKeyOf(cfg),
    fetchImpl,
    timeoutMs: 10000,
  });
  return { ok: result.ok, status: result.status, text: result.text };
}
