import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

/**
 * 读 .env.local / .env（当前目录），再叠加真实环境变量。
 * 只返回键值，不打印、不落盘、不回显值。
 */
export function loadEnv(cwd = process.cwd(), explicitFile = '') {
  const env = {};
  const files = explicitFile ? [explicitFile] : ['.env.local', '.env'];
  for (const name of files) {
    const path = resolve(cwd, name);
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
      const hit = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
      if (!hit) continue;
      env[hit[1]] ??= hit[2].trim().replace(/^["']|["']$/g, '');
    }
  }
  for (const [key, value] of Object.entries(process.env)) {
    if (value != null && value !== '') env[key] = value;
  }
  return env;
}

/**
 * 机器级长期配置：~/.config/place-aoi/config.json（Windows 也支持 %APPDATA%）。
 * 只放非敏感项，如 { "supabaseUrl": "https://xxx.supabase.co" }。
 * 密钥永远只从环境变量读，不写进这个文件。
 */
export function loadUserConfig() {
  const candidates = [
    resolve(homedir(), '.config', 'place-aoi', 'config.json'),
    ...(process.env.APPDATA ? [resolve(process.env.APPDATA, 'place-aoi', 'config.json')] : []),
  ];
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    } catch { /* 配置坏了就当没有 */ }
  }
  return {};
}

/**
 * Supabase 凭据。写库必须 service_role；读库允许 anon/publishable。
 * URL 优先级：--url > PLACE_AOI_SUPABASE_URL > SUPABASE_URL > NEXT_PUBLIC_SUPABASE_URL > 机器配置。
 */
export function resolveSupabase(env, overrides = {}) {
  const userConfig = overrides.config ?? {};
  const url = (overrides.url
    || env.PLACE_AOI_SUPABASE_URL
    || env.SUPABASE_URL
    || env.NEXT_PUBLIC_SUPABASE_URL
    || userConfig.supabaseUrl
    || '').replace(/\/$/, '');
  const writeKey = env.SUPABASE_SERVICE_ROLE_KEY || '';
  const readKey = writeKey
    || env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    || env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
    || env.SUPABASE_PUBLISHABLE_KEY
    || env.SUPABASE_ANON_KEY
    || '';
  return { url, writeKey, readKey, canWrite: Boolean(url && writeKey) };
}

/** 兼容新旧 Supabase key：JWT 形态才加 Authorization。 */
export function authHeaders(key) {
  return key.startsWith('eyJ')
    ? { apikey: key, Authorization: `Bearer ${key}` }
    : { apikey: key };
}
