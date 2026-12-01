import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bd09ToGcj02, boundsOf, isSimpleRing, mcToBd09, mcToGcj,
  normalizePlaceName, parseBaiduGeo, ringAreaM2,
} from '../scripts/lib/geo.mjs';
import { addPlace } from '../scripts/lib/pipeline.mjs';

const CFG = {
  url: 'https://demo.supabase.co',
  writeKey: 'service-key',
  readKey: 'service-key',
  canWrite: true,
};

const SUGGEST = {
  hangzhou: '杭州市$西湖区$$西湖风景区$179$UID_HZ$杭州市$西湖区$',
  shanghai: '上海市$浦东新区$$东方明珠广播电视塔$289$UID_SH$上海市$浦东新区$',
};

function ringGeo() {
  // 东方明珠附近一个约 100 m × 100 m 的四边形（MC 米）。
  const pts = '13526000,3642100,13526100,3642100,13526100,3642200,13526000,3642200';
  return `4|13526000,3642100;13526100,3642200|1-${pts}`;
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeFetch(state = {}) {
  const store = { posts: [], rows: [], ...state };
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    const method = init.method ?? 'GET';
    if (u.includes('map.baidu.com/su')) {
      const line = store.suggest ?? SUGGEST.hangzhou;
      return json({ s: [line] });
    }
    if (u.includes('qt=ext')) {
      if (store.extText != null) return new Response(store.extText, { status: 200 });
      return json({ content: { geo: store.geo ?? ringGeo(), uid: 'UID_HZ' } });
    }
    if (u.includes('/rest/v1/place_shapes')) {
      if (method === 'POST') {
        const row = JSON.parse(init.body);
        store.posts.push(row);
        if (store.postStatus && store.postStatus >= 400) {
          // 模拟「数据库已提交、响应超时」：行已落库，但接口报错。
          store.rows.push(row);
          if (store.postStatus === 409) return json({ message: 'duplicate key' }, 409);
          return json({ message: 'statement timeout' }, store.postStatus);
        }
        store.rows.push(row);
        return json([row]);
      }
      if (u.includes('name_norm=eq.')) {
        const norm = decodeURIComponent(u.match(/name_norm=eq\.([^&]+)/)[1]);
        return json(store.rows.filter(r => r.name_norm === norm).slice(0, 1));
      }
      if (u.includes('id=eq.')) {
        const id = decodeURIComponent(u.match(/id=eq\.([^&]+)/)[1]);
        return json(store.rows.filter(r => r.id === id).slice(0, 1));
      }
      if (u.includes('select=id&limit=1')) return json([]);
    }
    throw new Error(`unexpected request: ${method} ${u}`);
  };
  return { fetchImpl, store };
}

test('MC2LL + GCJ 换算落在东方明珠 20 m 内', () => {
  const [lng, lat] = mcToGcj(13526027.062171, 3642142.860446);
  assert.ok(Math.abs(lng - 121.4984) < 0.0005, `lng=${lng}`);
  assert.ok(Math.abs(lat - 31.2386) < 0.0005, `lat=${lat}`);
  const [bdLng, bdLat] = mcToBd09(13526027.062171, 3642142.860446);
  const [gLng, gLat] = bd09ToGcj02(bdLng, bdLat);
  assert.equal(Number(gLng.toFixed(6)), lng);
  assert.equal(Number(gLat.toFixed(6)), lat);
});

test('parseBaiduGeo 只取合法环并保留前缀', () => {
  const parsed = parseBaiduGeo(ringGeo());
  assert.equal(parsed.type, 4);
  assert.equal(parsed.rings.length, 1);
  assert.equal(parsed.rings[0].length, 4);
  assert.equal(parseBaiduGeo('4|1,2;3,4'), null);
});

test('normalizePlaceName 与线上 name_norm 同口径', () => {
  assert.equal(normalizePlaceName(' 杭州·西湖（风景区） '), '杭州西湖风景区');
  assert.equal(normalizePlaceName('A-B_C/D'), 'abcd');
  assert.equal(normalizePlaceName(''), '');
});

test('自交检测与面积计算', () => {
  const square = [[0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001]];
  assert.equal(isSimpleRing(square), true);
  const bowtie = [[0, 0], [0.001, 0.001], [0.001, 0], [0, 0.001]];
  assert.equal(isSimpleRing(bowtie), false);
  const area = ringAreaM2(square);
  assert.ok(area > 11_000 && area < 12_500, `area=${area}`);
  assert.deepEqual(boundsOf(square), [0, 0, 0.001, 0.001]);
});

test('addPlace：新增→回读通过→第二次变 existing', async () => {
  const { fetchImpl, store } = makeFetch();
  const first = await addPlace({ query: '西湖风景区', city: '杭州', cfg: CFG, fetchImpl });
  assert.equal(first.status, 'inserted');
  assert.equal(store.posts.length, 1);
  const row = store.posts[0];
  assert.equal(row.id, 'baidu:UID_HZ');
  assert.equal(row.kind, 'area');
  assert.equal(row.name, '西湖风景区');
  assert.equal(row.pts, 4);
  assert.equal(row.polygon.length, 4);

  const second = await addPlace({ query: '西湖风景区', city: '杭州', cfg: CFG, fetchImpl });
  assert.equal(second.status, 'existing');
  assert.equal(store.posts.length, 1, '不得重复插入');
});

test('addPlace：城市不匹配时不抓边界、不写库', async () => {
  const { fetchImpl, store } = makeFetch({ suggest: SUGGEST.shanghai });
  const result = await addPlace({ query: '东方明珠', city: '杭州', cfg: CFG, fetchImpl });
  assert.equal(result.status, 'city-mismatch');
  assert.equal(store.posts.length, 0);
});

test('addPlace：百度坏 JSON 记为 bad-response，不写库', async () => {
  const { fetchImpl, store } = makeFetch({ extText: '{"content":{"geo":"4|13526000,3642100;' });
  const result = await addPlace({ query: '西湖风景区', cfg: CFG, fetchImpl });
  assert.equal(result.status, 'bad-response');
  assert.equal(store.posts.length, 0);
});

test('addPlace：插入超时但回读已落库 → 记为 inserted（不重复写）', async () => {
  const { fetchImpl, store } = makeFetch({ postStatus: 500 });
  const result = await addPlace({ query: '西湖风景区', cfg: CFG, fetchImpl });
  assert.equal(result.status, 'inserted');
  assert.equal(result.recovered, true);
  assert.equal(store.posts.length, 1);
});

test('addPlace：回读点数不一致 → verify-failed', async () => {
  const { fetchImpl, store } = makeFetch();
  const original = store.rows.push.bind(store.rows);
  store.rows.push = row => { original({ ...row, pts: 3, polygon: [[120, 30], [120.001, 30], [120.001, 30.001]] }); };
  const result = await addPlace({ query: '西湖风景区', cfg: CFG, fetchImpl });
  assert.equal(result.status, 'verify-failed');
});
