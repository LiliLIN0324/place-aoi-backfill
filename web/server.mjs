#!/usr/bin/env node
/**
 * 可视化补库页：查一个地点 → 看边界 → 确认写入 Supabase。
 *
 *   node web/server.mjs [--port 8787]
 *
 * 本地默认只监听 127.0.0.1；托管平台通过 HOST=0.0.0.0 + PORT 注入。
 * 绑定非回环地址时必须设置 PLACE_AOI_ACCESS_KEY，否则拒绝启动。
 * service_role key 只留在服务端，浏览器拿不到。
 */
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv, loadUserConfig, resolveSupabase } from '../scripts/lib/env.mjs';
import { addPlace } from '../scripts/lib/pipeline.mjs';
import { probeTable } from '../scripts/lib/supabase.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(ROOT, 'public');
const MAX_BODY = 64 * 1024;

/** 展示页配置：仓库地址、skill 名。不存在时用默认值。 */
async function readSiteConfig() {
  const defaults = {
    skillName: 'place-aoi-backfill',
    githubRepo: 'https://github.com/LiliLIN0324/place-aoi-backfill',
  };
  try {
    const parsed = JSON.parse(await readFile(join(ROOT, 'config.json'), 'utf8'));
    return { ...defaults, ...parsed };
  } catch {
    return defaults;
  }
}

const site = await readSiteConfig();
let version = '';
try {
  version = JSON.parse(await readFile(join(ROOT, '..', 'package.json'), 'utf8')).version ?? '';
} catch { /* 没版本号也能跑 */ }

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/** 从当前目录向上找 .env.local / .env，root 仓的密钥不用复制。 */
function loadEnvUpwards(start, depth = 5) {
  let dir = resolve(start);
  let merged = {};
  for (let i = 0; i < depth; i += 1) {
    const env = loadEnv(dir);
    merged = { ...env, ...merged };
    if (env.SUPABASE_SERVICE_ROLE_KEY && (env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL)) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return merged;
}

const env = loadEnvUpwards(process.cwd());
const config = loadUserConfig();
const ACCESS_KEY = String(env.PLACE_AOI_ACCESS_KEY || '').trim();
const HOST = String(env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1'));
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

if (!LOOPBACK.has(HOST) && !ACCESS_KEY) {
  console.error('拒绝启动：绑定公网地址时必须设置 PLACE_AOI_ACCESS_KEY。');
  process.exit(1);
}

function authorized(req) {
  if (!ACCESS_KEY) return true;
  const given = req.headers['x-place-aoi-key'];
  if (typeof given !== 'string' || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(ACCESS_KEY);
  return a.length === b.length && timingSafeEqual(a, b);
}

function configFor(urlOverride = '') {
  return resolveSupabase(env, { url: urlOverride, config });
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('请求体过大');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  return JSON.parse(text);
}

async function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : normalize(pathname).replace(/^([/\\])+/, '');
  if (rel.includes('..')) return sendJson(res, 400, { error: 'bad path' });
  const file = join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC)) return sendJson(res, 400, { error: 'bad path' });
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error('not file');
    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(body);
    return true;
  } catch {
    return false;
  }
}

function pickInput(body) {
  return {
    query: String(body.query ?? '').trim(),
    city: String(body.city ?? '').trim(),
    name: String(body.name ?? '').trim(),
    uid: String(body.uid ?? '').trim(),
    exact: Boolean(body.exact),
  };
}

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  const url = new URL(req.url, 'http://127.0.0.1');
  const pathname = decodeURIComponent(url.pathname);

  res.on('finish', () => {
    if (pathname.startsWith('/api/')) {
      console.log(`${req.method} ${pathname} → ${res.statusCode} (${Date.now() - started} ms)`);
    }
  });

  try {
    if (pathname === '/api/meta' && req.method === 'GET') {
      return sendJson(res, 200, { skill: site.skillName, version, repo: site.githubRepo });
    }

    if (pathname === '/skill.md' && req.method === 'GET') {
      try {
        const body = await readFile(join(ROOT, '..', 'SKILL.md'));
        res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(body);
      } catch {
        sendJson(res, 404, { error: 'SKILL.md not found' });
      }
      return;
    }

    if (pathname === '/api/health' && req.method === 'GET') {
      if (!authorized(req)) {
        return sendJson(res, 200, {
          ok: false,
          authRequired: true,
          canWrite: false,
          table: 'place_shapes',
          message: '需要访问口令',
        });
      }
      const cfg = configFor();
      const probe = cfg.url && cfg.readKey ? await probeTable(cfg, fetch) : { ok: false, status: 0, text: '缺少配置' };
      return sendJson(res, 200, {
        ok: probe.ok,
        authRequired: Boolean(ACCESS_KEY),
        url: cfg.url || null,
        canWrite: cfg.canWrite,
        table: 'place_shapes',
        message: probe.ok ? '已连接' : probe.text.slice(0, 160),
      });
    }

    if (pathname === '/api/preview' && req.method === 'POST') {
      if (!authorized(req)) return sendJson(res, 401, { status: 'error', error: 'unauthorized', message: '需要访问口令' });
      const input = pickInput(await readBody(req));
      if (!input.query) return sendJson(res, 400, { status: 'error', message: '缺少地点名' });
      const cfg = configFor();
      const result = await addPlace({ ...input, dryRun: true, cfg });
      return sendJson(res, 200, result);
    }

    if (pathname === '/api/insert' && req.method === 'POST') {
      if (!authorized(req)) return sendJson(res, 401, { status: 'error', error: 'unauthorized', message: '需要访问口令' });
      const input = pickInput(await readBody(req));
      if (!input.query) return sendJson(res, 400, { status: 'error', message: '缺少地点名' });
      const cfg = configFor();
      if (!cfg.canWrite) return sendJson(res, 400, { status: 'error', message: '服务端缺少写库凭据' });
      const result = await addPlace({ ...input, dryRun: false, cfg });
      return sendJson(res, 200, result);
    }

    if (pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'not found' });

    if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
    const served = await serveStatic(req, res, pathname);
    if (!served) sendJson(res, 404, { error: 'not found' });
  } catch (error) {
    sendJson(res, 500, { status: 'error', message: error?.message ?? String(error) });
  }
});

function argValue(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? Number(process.argv[index + 1]) : fallback;
}

let port = Number(process.env.PORT) || argValue('--port', 8787);
let attempts = 0;

server.on('error', error => {
  if (error.code === 'EADDRINUSE' && attempts < 10) {
    attempts += 1;
    port += 1;
    server.listen(port, HOST);
    return;
  }
  console.error(error.message);
  process.exitCode = 1;
});

server.listen(port, HOST, () => {
  const cfg = configFor();
  const shown = HOST === '0.0.0.0' ? `0.0.0.0:${port}` : `127.0.0.1:${port}`;
  console.log(`AOI 补库页：http://${shown}`);
  console.log(`访问口令：${ACCESS_KEY ? '已启用' : '未启用（仅本机）'}`);
  console.log(`Supabase：${cfg.url || '未配置 URL'}｜写权限：${cfg.canWrite ? '有' : '无'}｜表：place_shapes`);
});
