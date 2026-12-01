const $ = id => document.getElementById(id);

const els = {
  form: $('search-form'),
  query: $('query'),
  city: $('city'),
  exact: $('exact'),
  name: $('name'),
  previewBtn: $('preview-btn'),
  resetBtn: $('reset-btn'),
  status: $('status'),
  writeBtn: $('write-btn'),
  map: $('map'),
  stage: $('stage'),
  layer: $('layer'),
  overlay: $('overlay'),
  conn: $('conn'),
  starLink: $('star-link'),
  starCount: $('star-count'),
  repoLink: $('repo-link'),
  copySkill: $('copy-skill'),
  metaVersion: $('meta-version'),
  toast: $('toast'),
  qactions: document.querySelector('.qactions'),
  keyWrap: $('key-wrap'),
  accessKey: $('access-key'),
};

const state = {
  result: null,
  z: null,
  busy: false,
  pan: { x: 0, y: 0 },
};

const TILE_HOSTS = ['webrd01', 'webrd02', 'webrd03', 'webrd04'];
const KEY_STORAGE = 'place-aoi-key';

function storedKey() {
  try { return sessionStorage.getItem(KEY_STORAGE) || ''; } catch { return ''; }
}

function showKey(show) {
  els.keyWrap.classList.toggle('hidden', !show);
}

function failKey(error) {
  if (error?.code !== 'unauthorized') return false;
  showKey(true);
  els.accessKey.focus();
  setStatus('err', '需要访问口令');
  return true;
}

function projectAt(lng, lat, z) {
  const size = 256 * Math.pow(2, z);
  const s = Math.max(-0.9999, Math.min(0.9999, Math.sin((lat * Math.PI) / 180)));
  return {
    x: ((lng + 180) / 360) * size,
    y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size,
  };
}

function fitZoom(bounds, width, height) {
  for (let z = 18; z >= 3; z -= 1) {
    const a = projectAt(bounds[0], bounds[3], z);
    const b = projectAt(bounds[2], bounds[1], z);
    if (Math.abs(b.x - a.x) <= width * 0.76 && Math.abs(b.y - a.y) <= height * 0.76) return z;
  }
  return 3;
}

function clearMap() {
  els.layer.replaceChildren();
  els.overlay.replaceChildren();
  els.stage.style.transform = 'translate(0px, 0px)';
}

function renderMap() {
  const result = state.result;
  if (!result || !Array.isArray(result.polygon) || result.polygon.length < 3) {
    clearMap();
    return;
  }
  const width = els.map.clientWidth;
  const height = els.map.clientHeight;
  if (!width || !height) return;

  const bounds = result.bounds;
  const z = state.z ?? fitZoom(bounds, width, height);
  state.z = z;

  const center = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
  const centerPx = projectAt(center[0], center[1], z);

  const left = centerPx.x - width / 2;
  const top = centerPx.y - height / 2;
  const startX = Math.floor(left / 256);
  const endX = Math.floor((left + width) / 256);
  const startY = Math.floor(top / 256);
  const endY = Math.floor((top + height) / 256);
  const maxTile = Math.pow(2, z) - 1;

  const layer = document.createDocumentFragment();
  for (let tx = startX; tx <= endX; tx += 1) {
    for (let ty = startY; ty <= endY; ty += 1) {
      if (ty < 0 || ty > maxTile) continue;
      const wrappedX = ((tx % (maxTile + 1)) + maxTile + 1) % (maxTile + 1);
      const img = document.createElement('img');
      const host = TILE_HOSTS[(wrappedX + ty) % TILE_HOSTS.length];
      img.src = `https://${host}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x=${wrappedX}&y=${ty}&z=${z}`;
      img.alt = '';
      img.style.left = `${tx * 256 - left}px`;
      img.style.top = `${ty * 256 - top}px`;
      img.addEventListener('error', () => img.remove());
      layer.appendChild(img);
    }
  }
  els.layer.replaceChildren(layer);

  const svgNs = 'http://www.w3.org/2000/svg';
  const svg = els.overlay;
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  const points = result.polygon
    .map(([lng, lat]) => {
      const p = projectAt(lng, lat, z);
      return `${(p.x - left).toFixed(1)},${(p.y - top).toFixed(1)}`;
    })
    .join(' ');
  const polygon = document.createElementNS(svgNs, 'polygon');
  polygon.setAttribute('points', points);
  const dot = document.createElementNS(svgNs, 'circle');
  const centerPoint = projectAt(center[0], center[1], z);
  dot.setAttribute('cx', (centerPoint.x - left).toFixed(1));
  dot.setAttribute('cy', (centerPoint.y - top).toFixed(1));
  dot.setAttribute('r', '4');
  svg.replaceChildren(polygon, dot);

  els.stage.style.transform = `translate(${state.pan.x}px, ${state.pan.y}px)`;
}

function setStatus(kind, text) {
  els.status.className = `status ${kind || ''}`.trim();
  els.status.textContent = text || '';
  els.status.title = text || '';
}

function shortId(id) {
  const value = String(id || '');
  const cut = value.indexOf(':');
  if (cut < 0) return value;
  const rest = value.slice(cut + 1);
  return rest.length > 16 ? `${value.slice(0, cut)}:…${rest.slice(-8)}` : value;
}

function text(el, value) {
  const shown = value == null || value === '' ? '—' : String(value);
  el.textContent = shown;
  el.title = shown;
}

function setWrite(label, mode, disabled) {
  els.writeBtn.textContent = label;
  els.writeBtn.disabled = disabled;
  els.writeBtn.className = `write${mode ? ` ${mode}` : ''}`;
}

function renderResult(result) {
  state.result = result;
  state.pan = { x: 0, y: 0 };
  state.z = null;

  text($('f-matched'), result.matchedName || result.name);
  text($('f-city'), result.actualCity);
  text($('f-area'), result.areaM2 != null ? `${(result.areaM2 / 1e6).toFixed(2)} km²（${result.areaM2.toLocaleString()} ㎡）` : '—');
  text($('f-points'), result.points != null ? `${result.points} 个顶点` : '—');
  text($('f-bounds'), Array.isArray(result.bounds) ? result.bounds.map(v => v.toFixed(5)).join(', ') : '—');
  text($('f-id'), result.id || result.existingId);

  if (result.status === 'ready') {
    setStatus('ok', `可写入 · ${result.name}`);
    setWrite('写入', 'ready', false);
  } else if (result.status === 'existing') {
    setStatus('warn', `已有记录 ${shortId(result.existingId || result.id)}，不覆盖`);
    setWrite('已有记录', 'skip', true);
  } else if (result.status === 'inserted') {
    setStatus('ok', `已写入并回读通过 · ${shortId(result.id)}`);
    setWrite('已写入', 'done', true);
  } else {
    setStatus('err', `${result.label || '失败'}${result.message ? `：${result.message}` : ''}`);
    setWrite('写入', 'fail', true);
  }

  renderMap();
}

async function requestJson(url, options) {
  const headers = new Headers(options?.headers || {});
  const key = storedKey();
  if (key) headers.set('x-place-aoi-key', key);
  const response = await fetch(url, { ...options, headers });
  const body = await response.json().catch(() => ({}));
  if (response.status === 401) {
    const error = new Error(body.message || '需要访问口令');
    error.code = 'unauthorized';
    throw error;
  }
  if (!response.ok) throw new Error(body.message || body.error || `HTTP ${response.status}`);
  return body;
}

function payload() {
  return {
    query: els.query.value.trim(),
    city: els.city.value.trim(),
    exact: els.exact.checked,
    name: els.name.value.trim(),
  };
}

async function preview() {
  if (state.busy) return;
  const data = payload();
  if (!data.query) {
    els.query.focus();
    return;
  }
  state.busy = true;
  els.previewBtn.disabled = true;
  setStatus('info', '正在查询百度 AOI…');
  try {
    const result = await requestJson('/api/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    renderResult(result);
    const params = new URLSearchParams({ q: data.query });
    if (data.city) params.set('city', data.city);
    history.replaceState(null, '', `/?${params.toString()}`);
  } catch (error) {
    if (failKey(error)) return;
    setStatus('err', `查询失败：${error.message}`);
  } finally {
    state.busy = false;
    els.previewBtn.disabled = false;
  }
}

async function write() {
  const result = state.result;
  if (!result || result.status !== 'ready' || state.busy) return;
  const ok = window.confirm(
    `将写入 place_shapes：\n\n${result.name}\n${(result.areaM2 / 1e6).toFixed(2)} km²，${result.points} 点\n${result.id}\n\n只新增，不覆盖。`,
  );
  if (!ok) return;

  state.busy = true;
  els.writeBtn.disabled = true;
  setStatus('info', '正在写入并回读核对…');
  try {
    const saved = await requestJson('/api/insert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload(), uid: result.uid, name: result.name }),
    });
    renderResult(saved);
  } catch (error) {
    if (failKey(error)) {
      setWrite('写入', 'ready', false);
      return;
    }
    setStatus('err', `写入失败：${error.message}`);
    setWrite('写入', 'ready', false);
  } finally {
    state.busy = false;
  }
}

async function health() {
  try {
    const info = await requestJson('/api/health');
    if (info.authRequired) {
      showKey(true);
      if (!storedKey()) {
        els.conn.className = 'conn readonly';
        els.conn.textContent = '需要访问口令';
        return;
      }
      if (info.message === '需要访问口令') {
        els.conn.className = 'conn err';
        els.conn.textContent = '口令不正确';
        return;
      }
    }
    if (!info.url) {
      els.conn.className = 'conn err';
      els.conn.textContent = '未配置 Supabase';
    } else if (info.ok && info.canWrite) {
      els.conn.className = 'conn ok';
      els.conn.textContent = 'Supabase 可写';
    } else if (info.ok) {
      els.conn.className = 'conn readonly';
      els.conn.textContent = 'Supabase 只读';
    } else {
      els.conn.className = 'conn err';
      els.conn.textContent = 'Supabase 连接异常';
      els.conn.title = info.message || '';
    }
  } catch {
    els.conn.className = 'conn err';
    els.conn.textContent = '服务未响应';
  }
}

function toast(message) {
  els.toast.textContent = message;
  els.toast.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => els.toast.classList.remove('show'), 2200);
}

function setRepoLinks(repo) {
  if (!repo) return;
  els.starLink.href = repo;
  els.repoLink.href = repo;
}

async function loadStarCount(repo) {
  const match = String(repo).match(/github\.com\/([^/]+)\/([^/#?]+)/);
  if (!match) return;
  try {
    const response = await fetch(`https://api.github.com/repos/${match[1]}/${match[2]}`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!response.ok) return;
    const data = await response.json();
    const count = Number(data.stargazers_count);
    if (Number.isFinite(count)) {
      els.starCount.textContent = count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count);
      els.starLink.title = `${count} 个 star`;
    }
  } catch { /* 仓库未建时保持 Star */ }
}

async function loadMeta() {
  try {
    const info = await requestJson('/api/meta');
    els.metaVersion.textContent = info.version ? `v${info.version}` : '';
    setRepoLinks(info.repo);
    if (info.repo) loadStarCount(info.repo);
  } catch { /* 使用页面默认值 */ }
}

async function copySkill() {
  const original = els.copySkill.textContent;
  els.copySkill.disabled = true;
  try {
    const response = await fetch('/skill.md', { cache: 'no-store' });
    if (!response.ok) throw new Error('读取 SKILL.md 失败');
    const markdown = await response.text();
    if (!(await writeClipboard(markdown))) throw new Error('浏览器拒绝了剪贴板写入');
    els.copySkill.textContent = '已复制 ✓';
    toast('SKILL.md 已复制');
  } catch (error) {
    toast(`复制失败：${error.message}`);
  } finally {
    setTimeout(() => {
      els.copySkill.textContent = original;
      els.copySkill.disabled = false;
    }, 1800);
  }
}

async function writeClipboard(value) {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch { /* 回退到 execCommand */ }
  const area = document.createElement('textarea');
  area.value = value;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  area.remove();
  return ok;
}

els.form.addEventListener('submit', event => {
  event.preventDefault();
  preview();
});

els.writeBtn.addEventListener('click', write);

els.resetBtn.addEventListener('click', () => {
  els.form.reset();
  state.result = null;
  state.z = null;
  state.pan = { x: 0, y: 0 };
  ['f-matched', 'f-city', 'f-area', 'f-points', 'f-bounds', 'f-id'].forEach(id => text($(id), '—'));
  setStatus('', '');
  setWrite('写入', '', true);
  clearMap();
  els.query.focus();
});

document.querySelectorAll('[data-zoom]').forEach(button => {
  button.addEventListener('click', () => {
    if (!state.result) return;
    const action = button.dataset.zoom;
    if (action === 'fit') {
      state.z = null;
      state.pan = { x: 0, y: 0 };
    } else {
      const current = state.z ?? 15;
      state.z = Math.max(3, Math.min(18, current + (action === 'in' ? 1 : -1)));
      state.pan = { x: 0, y: 0 };
    }
    renderMap();
  });
});

let drag = null;
els.map.addEventListener('pointerdown', event => {
  if (!state.result || event.button !== 0) return;
  drag = { x: event.clientX, y: event.clientY, baseX: state.pan.x, baseY: state.pan.y };
  els.map.classList.add('dragging');
  els.map.setPointerCapture(event.pointerId);
});
els.map.addEventListener('pointermove', event => {
  if (!drag) return;
  state.pan.x = drag.baseX + (event.clientX - drag.x);
  state.pan.y = drag.baseY + (event.clientY - drag.y);
  els.stage.style.transform = `translate(${state.pan.x}px, ${state.pan.y}px)`;
});
function endDrag() {
  drag = null;
  els.map.classList.remove('dragging');
}
els.map.addEventListener('pointerup', endDrag);
els.map.addEventListener('pointercancel', endDrag);

if (window.ResizeObserver) {
  new ResizeObserver(() => renderMap()).observe(els.map);
}

els.copySkill.addEventListener('click', copySkill);

function applyKey() {
  const value = els.accessKey.value.trim();
  try {
    if (value) sessionStorage.setItem(KEY_STORAGE, value);
    else sessionStorage.removeItem(KEY_STORAGE);
  } catch { /* 无痕模式不保存，本次仍可用 */ }
  health();
}
els.accessKey.addEventListener('change', applyKey);
els.accessKey.addEventListener('keydown', event => {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  applyKey();
});

const narrowQuery = window.matchMedia('(max-width: 1000px)');
function placeStatus() {
  if (narrowQuery.matches) {
    if (els.status.parentElement !== els.qactions) els.qactions.appendChild(els.status);
  } else if (els.status.previousElementSibling !== els.form) {
    els.form.after(els.status);
  }
}
placeStatus();
narrowQuery.addEventListener('change', placeStatus);

health();
loadMeta();
els.accessKey.value = storedKey();
els.query.focus();

const initial = new URLSearchParams(location.search);
if (initial.get('q')) {
  els.query.value = initial.get('q');
  els.city.value = initial.get('city') || '';
  preview();
}
