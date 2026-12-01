#!/usr/bin/env node
/**
 * place-aoi：给一个地点/地址，抓百度真实 AOI 边界，写进 Supabase place_shapes。
 *
 *   node scripts/place-aoi.mjs add "杭州西湖风景区" --city 杭州
 *   node scripts/place-aoi.mjs lookup "上海东方明珠"        # 只预演，不写库
 *   node scripts/place-aoi.mjs batch cities/hangzhou.txt --apply
 *   node scripts/place-aoi.mjs check
 *
 * 硬约束：只新增。没有删除、没有覆盖、没有 upsert；库里已有 name_norm 或 id 就跳过。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadEnv, loadUserConfig, resolveSupabase } from './lib/env.mjs';
import { addPlace, STATUS } from './lib/pipeline.mjs';
import { probeTable } from './lib/supabase.mjs';

const HELP = `place-aoi — 地点 → 百度 AOI → Supabase place_shapes

用法：
  node scripts/place-aoi.mjs add "地点或地址" [选项]
  node scripts/place-aoi.mjs lookup "地点或地址"        # = add --dry-run
  node scripts/place-aoi.mjs batch <文件> [--apply]      # 一行一个地点
  node scripts/place-aoi.mjs check                       # 检查凭据与表连通

选项：
  --city <城市>     要求百度结果的所在城市匹配（如 杭州）
  --exact           要求百度规范名与输入完全一致（去掉空格/标点后）
  --name <名称>     入库名与查重名改为指定值（默认用百度规范名）
  --uid <uid>       直接指定百度 POI uid，跳过建议词
  --dry-run         只预演，不写库（lookup 默认）
  --json            输出 JSON（每个地点一行）
  --out <文件>      batch：把结果写成 JSON
  --geojson <文件>  把可用边界导出为 GeoJSON
  --limit <n>       最多处理 n 条
  --delay <ms>      batch 每条之间的间隔，默认 500
  --url <url>       Supabase 项目 URL（覆盖 SUPABASE_URL）
  --env-file <文件> 指定 env 文件（默认 .env.local / .env）
  -h, --help

退出码：0 成功/已有；2 百度侧不匹配或无面；3 写入或回读失败；4 配置缺失。
`;

function parseArgs(argv) {
  const out = {
    command: '', target: '', city: '', exact: false, name: '', uid: '',
    dryRun: false, json: false, out: '', geojson: '', limit: 0, delay: 500,
    envFile: '', apply: false, help: false, url: '',
  };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => String(argv[++i] ?? '');
    if (arg === '--city') out.city = next();
    else if (arg === '--exact') out.exact = true;
    else if (arg === '--name') out.name = next();
    else if (arg === '--uid') out.uid = next();
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--apply') out.apply = true;
    else if (arg === '--json') out.json = true;
    else if (arg === '--out') out.out = resolve(process.cwd(), next());
    else if (arg === '--geojson') out.geojson = resolve(process.cwd(), next());
    else if (arg === '--limit') out.limit = Math.max(0, Number(next()) || 0);
    else if (arg === '--delay') out.delay = Math.max(0, Number(next()) || 0);
    else if (arg === '--url') out.url = next();
    else if (arg === '--env-file') out.envFile = next();
    else if (arg === '-h' || arg === '--help') out.help = true;
    else if (arg.startsWith('--')) throw new Error(`未知参数：${arg}`);
    else positional.push(arg);
  }
  out.command = positional.shift() ?? '';
  out.target = (positional.shift() ?? '').trim();
  return out;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const km2 = area => (area / 1_000_000).toFixed(2);

function printResult(result, json) {
  if (json) {
    const { polygon, ...rest } = result;
    console.log(JSON.stringify(rest));
    return;
  }
  const head = result.status === 'inserted' || result.status === 'existing' || result.status === 'ready' ? '✓' : '✗';
  const bits = [];
  if (result.areaM2) bits.push(`${km2(result.areaM2)} km²`);
  if (result.points) bits.push(`${result.points} 点`);
  if (result.actualCity) bits.push(result.actualCity);
  if (result.id) bits.push(result.id);
  const detail = bits.length ? `（${bits.join('，')}）` : '';
  const who = result.name || result.matchedName || result.query;
  console.log(`${head} ${result.label}：${who}${detail}`);
  if (result.message) console.log(`  ${result.message}`);
}

function toGeojson(results) {
  return {
    type: 'FeatureCollection',
    features: results
      .filter(r => Array.isArray(r.polygon) && r.polygon.length >= 3)
      .map(r => ({
        type: 'Feature',
        properties: {
          name: r.name, matchedName: r.matchedName, baiduUid: r.uid,
          source: 'baidu-aoi', crs: 'gcj-02', areaM2: r.areaM2, status: r.status,
        },
        geometry: { type: 'Polygon', coordinates: [[...r.polygon, r.polygon[0]]] },
      })),
  };
}

function readTargets(file) {
  const text = readFileSync(file, 'utf8').trim();
  const names = [];
  if (text.startsWith('[')) {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        const name = String(typeof item === 'string' ? item : item?.name ?? '').trim();
        if (name) names.push(name);
      }
      return names;
    }
  }
  for (const line of text.split(/\r?\n/)) {
    const value = line.trim();
    if (!value || value.startsWith('#')) continue;
    if (value.startsWith('{')) {
      try {
        const name = String(JSON.parse(value)?.name ?? '').trim();
        if (name) { names.push(name); continue; }
      } catch { /* 当普通名字 */ }
    }
    names.push(value);
  }
  return names;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.command) {
    console.log(HELP);
    return 0;
  }

  const env = loadEnv(process.cwd(), args.envFile);
  const cfg = resolveSupabase(env, { url: args.url, config: loadUserConfig() });

  if (args.command === 'check') {
    const info = {
      supabaseUrl: cfg.url || null,
      canWrite: cfg.canWrite,
      canRead: Boolean(cfg.readKey),
      table: 'place_shapes',
    };
    if (!cfg.url || !cfg.readKey) {
      console.log(JSON.stringify({ ...info, ok: false, message: '缺少 SUPABASE_URL 或读库 key' }, null, 2));
      return 4;
    }
    const probe = await probeTable(cfg, fetch);
    console.log(JSON.stringify({ ...info, ok: probe.ok, status: probe.status, message: probe.ok ? '表可读' : probe.text.slice(0, 160) }, null, 2));
    return probe.ok ? 0 : 3;
  }

  if (args.command === 'add' || args.command === 'lookup') {
    if (!args.target) {
      console.error('缺少地点名。示例：add "杭州西湖风景区" --city 杭州');
      return 4;
    }
    const dryRun = args.dryRun || args.command === 'lookup';
    const result = await addPlace({
      query: args.target,
      city: args.city,
      exact: args.exact,
      name: args.name,
      uid: args.uid,
      dryRun,
      cfg,
    });
    printResult(result, args.json);
    if (args.geojson) {
      writeFileSync(args.geojson, JSON.stringify(toGeojson([result]), null, 1), 'utf8');
      console.log(`GeoJSON → ${args.geojson}`);
    }
    if (result.status === 'inserted' || result.status === 'existing' || result.status === 'ready') return 0;
    if (result.status === 'error' || result.status === 'verify-failed' || result.status === 'bad-response') return 3;
    return 2;
  }

  if (args.command === 'batch') {
    if (!args.target) {
      console.error('缺少名单文件。示例：batch places.txt --apply');
      return 4;
    }
    const file = resolve(process.cwd(), args.target);
    const names = [...new Set(readTargets(file).filter(n => n.length >= 2 && n.length <= 80))];
    const targets = args.limit > 0 ? names.slice(0, args.limit) : names;
    if (targets.length === 0) {
      console.error('名单为空。');
      return 4;
    }
    if (args.apply && !cfg.canWrite) {
      console.error('写库需要 SUPABASE_SERVICE_ROLE_KEY。');
      return 4;
    }
    const results = [];
    for (let i = 0; i < targets.length; i += 1) {
      const query = targets[i];
      const result = await addPlace({
        query,
        city: args.city,
        exact: args.exact,
        dryRun: !args.apply,
        cfg,
      });
      results.push(result);
      printResult(result, args.json);
      if (i < targets.length - 1 && args.delay) await sleep(args.delay);
    }
    const counts = {};
    for (const r of results) counts[r.status] = (counts[r.status] ?? 0) + 1;
    if (args.out) {
      writeFileSync(args.out, JSON.stringify(results.map(({ polygon, ...rest }) => rest), null, 1), 'utf8');
    }
    if (args.geojson) {
      writeFileSync(args.geojson, JSON.stringify(toGeojson(results), null, 1), 'utf8');
    }
    console.log(`\n合计 ${results.length} 条：` + Object.entries(counts).map(([k, v]) => `${STATUS[k] ?? k} ${v}`).join('，'));
    return 0;
  }

  console.error(`未知命令：${args.command}\n`);
  console.log(HELP);
  return 4;
}

main()
  .then(code => { process.exitCode = code; })
  .catch(error => {
    console.error(error?.message ?? error);
    process.exitCode = 3;
  });
