'use strict';
/* MY ARCHIVE — 前端逻辑（Phase 2：数据来自本机服务 /api，SQLite 落盘） */

const $ = (s) => document.querySelector(s);
const app = $('#app');
const modalRoot = $('#modal-root');
const toastRoot = $('#toast-root');

/* ---------------- 状态 ---------------- */
let items = [];            // 首页分页缓存
let totalItems = 0;
let homePage = 1;
let homeHasMore = false;
let homeLoaded = false;
let homeLoading = false;
const PAGE_SIZE = 60;

let selectMode = false;
const selected = new Set();
const filters = { tags: [], source: '', from: '', to: '' };
let currentRoute = { name: 'home' };
let modal = null;
let searchQ = '';

const ALLOWED_TAGS = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'BR', 'P', 'DIV']);

/* ---------------- 工具 ---------------- */
/* 双模式：MA_REMOTE=true（本机服务托管）走 /api SQLite；
   否则为纯静态网页版（GitHub Pages 等），数据存访客自己的浏览器 localStorage */
const IS_LOCAL = !window.MA_REMOTE;
const DEFAULT_SETTINGS = { theme: 'warm', font: 'serif', fontsize: 'm', aiBase: 'https://api.deepseek.com', aiKey: '', aiModel: 'deepseek-chat' };
const LKEY_ITEMS = 'ma_web_items_v1';
const LKEY_SET = 'ma_web_settings_v1';
const localNow = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
function readLocalItems() {
  try { const a = JSON.parse(localStorage.getItem(LKEY_ITEMS) || '[]'); return Array.isArray(a) ? a : []; }
  catch (_) { return []; }
}
function writeLocalItems(list) {
  try { localStorage.setItem(LKEY_ITEMS, JSON.stringify(list)); } catch (_) {}
  debounceBackup();
}
function readLocalSettings() {
  try { return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(LKEY_SET) || '{}') }; }
  catch (_) { return { ...DEFAULT_SETTINGS }; }
}
function writeLocalSettings(s) {
  try { localStorage.setItem(LKEY_SET, JSON.stringify(s)); } catch (_) {}
  debounceBackup();
}
function localUid() {
  return 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
/* 网页版数据层：与 /api 返回结构完全一致 */
async function localApi(path, opts = {}) {
  const method = opts.method || 'GET';
  const body = opts.body ? JSON.parse(opts.body) : null;
  const [pathname, qs] = path.split('?');
  const seg = pathname.replace(/^\//, '').split('/');

  if (seg[0] === 'items' && seg.length === 1) {
    if (method === 'GET') {
      const params = new URLSearchParams(qs || '');
      let list = readLocalItems();
      const q = params.get('q');
      if (q) list = list.filter((it) => [it.content, it.excerpt, it.source, ...(it.tags || [])].join('\n').toLowerCase().includes(q.toLowerCase()));
      const tag = params.get('tag');
      if (tag) { const names = tag.split(',').filter(Boolean); list = list.filter((it) => names.every((n) => (it.tags || []).includes(n))); }
      const source = params.get('source');
      if (source) list = list.filter((it) => (it.source || '').toLowerCase().includes(source.toLowerCase()));
      const sourceExact = params.get('sourceExact');
      if (sourceExact) list = list.filter((it) => it.source === sourceExact);
      const month = params.get('month');
      if (month) list = list.filter((it) => String(it.created_at).slice(0, 7) === month);
      const from = params.get('from'), to = params.get('to');
      if (from) list = list.filter((it) => String(it.created_at).slice(0, 7) >= from);
      if (to) list = list.filter((it) => String(it.created_at).slice(0, 7) <= to);
      list = list.sort((a, b) => (String(a.created_at) < String(b.created_at) ? 1 : -1));
      // 按收藏时间升序的全局序号（最早收藏 = 1）
      const ascSorted = readLocalItems().sort((a, b) =>
        String(a.created_at) === String(b.created_at)
          ? (String(a.id) < String(b.id) ? -1 : 1)
          : (String(a.created_at) < String(b.created_at) ? -1 : 1));
      const rankOf = new Map(ascSorted.map((it, i) => [it.id, i + 1]));
      const limit = Math.min(Number(params.get('limit')) || 60, 500);
      const page = Math.max(Number(params.get('page')) || 1, 1);
      const pageItems = list.slice((page - 1) * limit, page * limit).map((it) => ({ ...it, rank: rankOf.get(it.id) || 0 }));
      return { items: pageItems, total: list.length, page, limit };
    }
    if (method === 'POST') { // 新建（含撤销恢复）
      const now = localNow();
      const it = {
        id: localUid(),
        content: String(body.content || ''),
        excerpt: body.excerpt ? String(body.excerpt) : null,
        source: body.source ? String(body.source).trim() : null,
        tags: [...new Set((body.tags || []).map(String))],
        annotations: Array.isArray(body.annotations) ? body.annotations : [],
        created_at: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(String(body.created_at || '')) ? String(body.created_at) : now,
        updated_at: now
      };
      const list = readLocalItems();
      list.unshift(it);
      writeLocalItems(list);
      return it;
    }
  }
  if (seg[0] === 'items' && seg.length === 2 && seg[1] === 'batch-delete' && method === 'POST') {
    const ids = body.ids || [];
    writeLocalItems(readLocalItems().filter((it) => !ids.includes(it.id)));
    return { deleted: ids.length };
  }
  if (seg[0] === 'items' && seg.length === 2) {
    const id = String(seg[1]);
    const list = readLocalItems();
    if (method === 'GET') {
      const it = list.find((x) => x.id === id);
      if (!it) throw new Error('未找到');
      return it;
    }
    if (method === 'PUT') {
      const i = list.findIndex((x) => x.id === id);
      if (i < 0) throw new Error('未找到');
      const old = list[i];
      const it = {
        ...old,
        content: body.content !== undefined ? String(body.content) : old.content,
        excerpt: body.excerpt !== undefined ? (body.excerpt ? String(body.excerpt) : null) : old.excerpt,
        source: body.source !== undefined ? (body.source ? String(body.source).trim() : null) : old.source,
        tags: body.tags !== undefined ? [...new Set((body.tags || []).map(String))] : old.tags,
        annotations: body.annotations !== undefined ? (Array.isArray(body.annotations) ? body.annotations : []) : (old.annotations || []),
        updated_at: localNow()
      };
      list[i] = it;
      writeLocalItems(list);
      return it;
    }
    if (method === 'DELETE') {
      writeLocalItems(list.filter((x) => x.id !== id));
      return { deleted: true };
    }
  }
  if (seg[0] === 'tags' && method === 'GET') {
    const m = new Map();
    readLocalItems().forEach((it) => (it.tags || []).forEach((t) => m.set(t, (m.get(t) || 0) + 1)));
    return [...m.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }
  if (seg[0] === 'sources' && method === 'GET') {
    const m = new Map();
    readLocalItems().forEach((it) => { if (it.source && it.source.trim()) m.set(it.source, (m.get(it.source) || 0) + 1); });
    return [...m.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }
  if (seg[0] === 'timeline' && method === 'GET') {
    const m = new Map();
    readLocalItems().forEach((it) => {
      const k = String(it.created_at).slice(0, 7);
      m.set(k, (m.get(k) || 0) + 1);
    });
    return [...m.entries()].map(([ym, count]) => ({ year: ym.slice(0, 4), month: ym.slice(5, 7), count }))
      .sort((a, b) => ((a.year + a.month) < (b.year + b.month) ? 1 : -1));
  }
  if (seg[0] === 'settings') {
    if (method === 'GET') return readLocalSettings();
    if (method === 'PUT') {
      const s = readLocalSettings();
      for (const k of ['theme', 'font', 'fontsize', 'aiBase', 'aiKey', 'aiModel', 'removed_sources', 'removed_tags']) {
        if (body[k] !== undefined && typeof body[k] === 'string') s[k] = body[k];
      }
      writeLocalSettings(s);
      return s;
    }
  }
  if (seg[0] === 'export' && method === 'GET') {
    return { app: 'my-archive', version: '1.0.0', exported_at: localNow(), settings: readLocalSettings(), items: readLocalItems() };
  }
  if (seg[0] === 'import' && method === 'POST') {
    let n = 0;
    const list = readLocalItems();
    for (const raw of (body.items || [])) {
      if (!raw || typeof raw.content !== 'string' || !raw.content.trim()) continue;
      const now = localNow();
      const it = {
        id: String(raw.id || localUid()),
        content: raw.content,
        excerpt: raw.excerpt ? String(raw.excerpt) : null,
        source: raw.source ? String(raw.source).trim() : null,
        tags: [...new Set((Array.isArray(raw.tags) ? raw.tags : []).map(String))],
        annotations: Array.isArray(raw.annotations) ? raw.annotations : [],
        created_at: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(String(raw.created_at || '')) ? String(raw.created_at) : now,
        updated_at: now
      };
      const i = list.findIndex((x) => x.id === it.id);
      if (i >= 0) list[i] = it; else list.unshift(it);
      n++;
    }
    writeLocalItems(list);
    return { imported: n };
  }
  if (seg[0] === 'ai' && seg[1] === 'suggest-tags' && method === 'POST') {
    const st = readLocalSettings();
    if (!st.aiKey) throw new Error('尚未配置 AI：点右上角「设置」填写 API Key');
    // 静态版无法代理请求，尝试浏览器直连（部分网关不支持跨域；失败时前端自动降级本地推荐）
    const base = String(st.aiBase || 'https://api.deepseek.com').replace(/\/+$/, '');
    const r = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${st.aiKey}` },
      body: JSON.stringify({
        model: st.aiModel || 'deepseek-chat',
        messages: [
          { role: 'system', content: '你是标签推荐助手。为下面这段文字推荐 3-5 个中文短标签，每个标签不超过 6 个字。只输出 JSON 数组，例如 ["写作","人性"]，不要输出任何其它内容。' },
          { role: 'user', content: String(body.content || '').slice(0, 4000) }
        ],
        temperature: 0.3,
        max_tokens: 200
      })
    });
    if (!r.ok) throw new Error('AI 服务返回 ' + r.status);
    const j = await r.json();
    const text = String(j?.choices?.[0]?.message?.content || '');
    const m = text.match(/\[[\s\S]*\]/);
    let tags = [];
    if (m) { try { tags = JSON.parse(m[0]); } catch (_) {} }
    return { tags: tags.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim().slice(0, 20)).slice(0, 6) };
  }
  throw new Error('未知接口');
}
async function api(path, opts = {}) {
  if (IS_LOCAL) return localApi(path, opts);
  const res = await fetch('/api' + path, { headers: { 'Content-Type': 'application/json' }, ...opts });
  let data = null;
  try { data = await res.json(); } catch (_) { /* 空响应 */ }
  if (!res.ok) throw new Error((data && data.error) || '请求失败');
  return data;
}
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function sanitize(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = String(html ?? '');
  const walk = (node) => {
    [...node.childNodes].forEach((child) => {
      if (child.nodeType !== 1) return;
      if (!ALLOWED_TAGS.has(child.tagName)) {
        while (child.firstChild) node.insertBefore(child.firstChild, child);
        child.remove();
        return;
      }
      [...child.attributes].forEach((a) => child.removeAttribute(a.name));
      walk(child);
    });
  };
  walk(tpl.content);
  return tpl.innerHTML;
}

const fmtDate = (iso) => {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
};
const fmtDateTime = (iso) => {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return `${fmtDate(iso)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const safeAnno = (v) => (Array.isArray(v) ? v : []);
const sortByNew = (list) => list.slice().sort((a, b) => (a.created_at < b.created_at ? 1 : -1));

function getPref(k, d) {
  try { return localStorage.getItem(k) ?? d; } catch (_) { return d; }
}
function setPref(k, v) {
  try { localStorage.setItem(k, v); } catch (_) {}
}
function sourceList() {
  return [...new Set(items.map((i) => i.source).filter(Boolean))];
}

/* ---------------- 卡片刻画 ---------------- */
function cardHTML(it, opts = {}, idx = 0) {
  const body = it.excerpt ? esc(it.excerpt) : sanitize(it.content);
  const on = opts.selectMode && opts.selected.has(it.id);
  const cls = opts.selectMode ? ` sel ${on ? 'on' : ''}` : '';
  const click = opts.selectMode
    ? `onclick="toggleSelect('${it.id}')"`
    : `onclick="location.hash='#/item/${it.id}'"`;
  const tools = opts.selectMode ? '' : `<div class="card-tools">
      <button class="card-btn" onclick="event.stopPropagation();editCard('${it.id}')" title="编辑">✎</button>
      <button class="card-btn" onclick="event.stopPropagation();delCard('${it.id}')" title="删除">⌫</button>
    </div>`;
  const check = opts.selectMode ? `<span class="check">✓</span>` : '';
  const no = opts.numbered && !opts.selectMode ? `<span class="card-no">${String(it.rank || idx + 1).padStart(2, '0')}</span>` : '';
  const src = it.source ? `<span>${esc(it.source)}</span><span class="dot">·</span>` : '';
  const chips = (it.tags || []).map((t) => `<span class="chip">${esc(t)}</span>`).join('');
  const an = (it.annotations || []).length ? `<span>批注 ${(it.annotations || []).length}</span>` : '';
  return `<article class="card${cls}" ${click}>
    ${check}${no}
    <div class="card-text">${body}</div>
    <div class="card-meta">${src}<span>${fmtDate(it.created_at)}</span>${chips ? `<span class="chip-row">${chips}</span>` : ''}${an}${tools}</div>
  </article>`;
}
function masonryCols() {
  if (window.innerWidth <= 720) return 1;
  if (window.innerWidth <= 1200) return 2;
  return 3;
}
/* 确定性瀑布流：按顺序把卡片放入当前最短的列，视觉顺序 = DOM 顺序，不随浏览器列平衡变化 */
function masonryHTML(list, emptyInner, opts = {}) {
  if (!list.length) {
    return `<div class="empty">${emptyInner || `<div class="empty-quote" onclick="openModal('create')">这里还很安静。复制一句让你心动的话，点右上角「＋ 收藏」把它留下来。</div><div class="empty-sub">COLLECT WHAT IS WORTH KEEPING.</div>`}</div>`;
  }
  const cols = masonryCols();
  const buckets = Array.from({ length: cols }, () => []);
  const heights = new Array(cols).fill(0);
  list.forEach((it, i) => {
    const textLen = (it.excerpt || String(it.content || '').replace(/<[^>]+>/g, '')).length;
    const h = textLen / 22 + 2.5 + ((it.tags && it.tags.length) ? 0.8 : 0) + ((it.annotations || []).length ? 0.5 : 0);
    let best = 0;
    for (let c = 1; c < cols; c++) if (heights[c] < heights[best]) best = c;
    buckets[best].push(cardHTML(it, opts, i));
    heights[best] += h;
  });
  return `<div class="masonry">${buckets.map((b) => `<div class="mcol">${b.join('')}</div>`).join('')}</div>`;
}
function listHTML(list, opts = {}) {
  return `<div class="list-view">${list.map((it) => {
    const on = opts.selectMode && opts.selected.has(it.id);
    const cls = opts.selectMode ? `list-row sel ${on ? 'on' : ''}` : 'list-row';
    const click = opts.selectMode ? `onclick="toggleSelect('${it.id}')"` : `onclick="location.hash='#/item/${it.id}'"`;
    const check = opts.selectMode ? `<span class="check">✓</span>` : '';
    return `<div class="${cls}" ${click}>${check}
      <div class="list-text">${it.excerpt ? esc(it.excerpt) : sanitize(it.content)}</div>
      <div class="list-meta">${it.source ? esc(it.source) + ' · ' : ''}${fmtDate(it.created_at)}${(it.annotations || []).length ? ' · 批注 ' + (it.annotations || []).length : ''}</div>
    </div>`;
  }).join('')}</div>`;
}

/* ---------------- toast ---------------- */
function toast(msg, { label, onUndo, dur = 2500 } = {}) {
  const el = document.createElement('div');
  el.className = 'toast';
  const body = document.createElement('span');
  body.textContent = msg;
  el.appendChild(body);
  if (label && onUndo) {
    const b = document.createElement('button');
    b.className = 'undo';
    b.textContent = label;
    b.addEventListener('click', () => { onUndo(); el.remove(); });
    el.appendChild(b);
  }
  toastRoot.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 250); }, dur);
}

/* ---------------- 数据获取 ---------------- */
async function loadHome(reset) {
  if (homeLoading) return;
  homeLoading = true;
  try {
    const page = reset ? 1 : homePage + 1;
    const data = await api(`/items?page=${page}&limit=${PAGE_SIZE}`);
    const list = data.items.map((x) => ({ ...x, tags: x.tags || [], annotations: safeAnno(x.annotations) }));
    if (reset) { items = list; homePage = 1; }
    else { items.push(...list); homePage = page; }
    totalItems = data.total;
    homeHasMore = items.length < data.total;
    homeLoaded = true;
    if (currentRoute.name === 'home') renderHome();
  } catch (e) {
    toast('加载失败：' + e.message);
  } finally {
    homeLoading = false;
  }
}
async function fetchTagList() {
  return api('/tags');
}
async function fetchTimeline() {
  return api('/timeline');
}
async function undoRestore(list) {
  for (const it of list) {
    try {
      await api('/items', { method: 'POST', body: JSON.stringify({
        content: it.content, excerpt: it.excerpt, source: it.source,
        tags: it.tags || [], created_at: it.created_at
      }) });
    } catch (_) { /* 单条失败不阻断整体恢复 */ }
  }
  await loadHome(true);
  if (currentRoute.name === 'home') renderHome();
}

/* ---------------- 路由 ---------------- */
function parseRoute() {
  const h = location.hash.replace(/^#/, '') || '/';
  const [path, qs] = h.split('?');
  const params = new URLSearchParams(qs || '');
  const seg = path.split('/').filter(Boolean);
  return { path, params, seg };
}
function render() {
  const { params, seg } = parseRoute();
  const navMap = {
    home: 'all', tags: 'sort', 'tag-detail': 'sort', 'source-detail': 'sort', time: 'time',
    'month-detail': 'time', search: 'all', item: 'all'
  };
  const name =
    seg[0] === 'tags' && seg[1] ? 'tag-detail'
    : seg[0] === 'sources' && seg[1] ? 'source-detail'
    : seg[0] === 'time' && seg[1] && seg[2] ? 'month-detail'
    : seg[0] || 'home';
  currentRoute = { name };

  document.querySelectorAll('#subnav a').forEach((a) => a.classList.toggle('on', a.dataset.nav === navMap[name]));

  const si = $('#search-input');
  if (document.activeElement !== si) si.value = params.get('q') || '';

  switch (name) {
    case 'home':
      if (!homeLoaded) {
        app.innerHTML = '<div class="empty">加载中…</div>';
        loadHome(true);
      } else renderHome();
      break;
    case 'search': renderSearch(params.get('q') || ''); break;
    case 'tags': renderCategory(); break;
    case 'source-detail': renderSourceDetail(seg[1]); break;
    case 'tag-detail': renderTagDetail(seg[1]); break;
    case 'time': renderTime(); break;
    case 'month-detail': renderMonth(seg[1], seg[2]); break;
    case 'item': renderDetail(seg[1]); break;
    default: renderHome();
  }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', render);
let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (currentRoute.name === 'home') renderHome();
    else if (currentRoute.name === 'search') runSearch();
    else render();
  }, 300);
});

/* ---------------- 首页 ---------------- */
let io = null, ioPrev = null;
function renderHome() {
  const list = sortByNew(items);
  const view = getPref('ma_view', 'masonry');
  const collapsed = getPref('ma_collapsed', '0') === '1';
  const selOpts = { selectMode, selected };
  app.innerHTML = `
    ${backupBannerHTML()}
    <div class="section-head">
      <div class="section-title">全部收藏${totalItems ? ` · ${totalItems} 条` : ''}</div>
      <div class="section-tools">
        <div class="seg">
          <button class="seg-btn ${view === 'masonry' ? 'on' : ''}" data-view="masonry">瀑布流</button>
          <button class="seg-btn ${view === 'list' ? 'on' : ''}" data-view="list">列表</button>
        </div>
        <button class="fold-btn" id="btn-fold">${collapsed ? '展开' : '收起'}</button>
        ${collapsed ? '' : `<button class="fold-btn" id="btn-select">${selectMode ? '完成' : '多选'}</button>`}
      </div>
    </div>
    <div class="${selectMode ? 'selecting' : ''}">
      ${collapsed
        ? `<div class="fold-bar" id="fold-bar">收藏已收起 · 共 <b>${list.length}</b> 条 · 点击「展开」查看</div>`
        : view === 'list' ? listHTML(list, selOpts) : masonryHTML(list, null, { ...selOpts, numbered: true })}
    </div>
    ${homeHasMore && !collapsed ? '<div id="sentinel" style="height:1px"></div>' : ''}
    ${selectMode ? selectBarHTML() : ''}`;
  app.querySelectorAll('.seg-btn').forEach((b) => {
    b.addEventListener('click', () => { setPref('ma_view', b.dataset.view); renderHome(); });
  });
  $('#btn-fold').addEventListener('click', () => {
    setPref('ma_collapsed', collapsed ? '0' : '1');
    renderHome();
  });
  const sb = $('#btn-select');
  if (sb) sb.addEventListener('click', () => {
    selectMode = !selectMode;
    selected.clear();
    renderHome();
  });
  const fb = $('#fold-bar');
  if (fb) fb.addEventListener('click', () => { setPref('ma_collapsed', '0'); renderHome(); });
  const bbExport = $('#bb-export');
  if (bbExport) bbExport.addEventListener('click', exportNow);
  const bbClose = $('#bb-close');
  if (bbClose) bbClose.addEventListener('click', () => {
    try { localStorage.setItem('ma_banner_dismissed', String(Date.now())); } catch (_) {}
    renderHome();
  });
  const sdel = $('#sb-del');
  if (sdel) {
    let armedS = false, sTimer = null;
    sdel.addEventListener('click', () => {
      if (!armedS) {
        armedS = true;
        sdel.textContent = `确认删除 ${selected.size} 条？`;
        sTimer = setTimeout(() => { armedS = false; sdel.textContent = '删除'; }, 3000);
      } else {
        clearTimeout(sTimer);
        deleteSelected();
      }
    });
    $('#sb-cancel').addEventListener('click', () => { selectMode = false; selected.clear(); renderHome(); });
  }
  // 无限滚动
  const el = $('#sentinel');
  if (el) {
    if (!io) io = new IntersectionObserver((es) => {
      if (es[0].isIntersecting && homeHasMore && !homeLoading) loadHome(false);
    }, { rootMargin: '500px' });
    if (ioPrev) io.unobserve(ioPrev);
    ioPrev = el;
    io.observe(el);
  }
}
function selectBarHTML() {
  return `<div class="select-bar">
    <span>已选 <b>${selected.size}</b> 条</span>
    <button class="sb-danger" id="sb-del" ${selected.size ? '' : 'disabled'}>删除</button>
    <button class="sb-cancel" id="sb-cancel">取消</button>
  </div>`;
}
function toggleSelect(id) {
  if (selected.has(id)) selected.delete(id);
  else selected.add(id);
  renderHome();
}
async function deleteSelected() {
  const ids = [...selected];
  try { await api('/items/batch-delete', { method: 'POST', body: JSON.stringify({ ids }) }); }
  catch (e) { toast('删除失败：' + e.message); return; }
  const removed = items.filter((it) => ids.includes(it.id));
  items = items.filter((it) => !ids.includes(it.id));
  totalItems = Math.max(0, totalItems - removed.length);
  const n = removed.length;
  selectMode = false;
  selected.clear();
  toast(`已删除 ${n} 条 · 撤销`, {
    label: '撤销', dur: 5000,
    onUndo: async () => { await undoRestore(removed); toast('已恢复'); render(); }
  });
  render();
}

/* ---------------- 卡片快捷操作 ---------------- */
function editCard(id) {
  const it = items.find((x) => x.id === id);
  if (it) openModal('edit', it);
}
async function delCard(id) {
  const idx = items.findIndex((x) => x.id === id);
  const removed = idx >= 0 ? items[idx] : null;
  try { await api('/items/' + id, { method: 'DELETE' }); }
  catch (e) { toast('删除失败：' + e.message); return; }
  if (idx >= 0) items.splice(idx, 1);
  totalItems = Math.max(0, totalItems - 1);
  toast('已删除 · 撤销', {
    label: '撤销', dur: 5000,
    onUndo: async () => { if (removed) await undoRestore([removed]); toast('已恢复'); render(); }
  });
  render();
  if (currentRoute.name === 'item') location.hash = '#/';
}
async function deleteItem(id) {
  const removed = items.find((x) => x.id === id);
  try { await api('/items/' + id, { method: 'DELETE' }); }
  catch (e) { toast('删除失败：' + e.message); return; }
  items = items.filter((x) => x.id !== id);
  totalItems = Math.max(0, totalItems - 1);
  toast('已删除 · 撤销', {
    label: '撤销', dur: 5000,
    onUndo: async () => { if (removed) await undoRestore([removed]); toast('已恢复'); render(); }
  });
  location.hash = '#/';
}

/* ---------------- 搜索页 ---------------- */
async function runSearch() {
  const p = new URLSearchParams();
  if (searchQ) p.set('q', searchQ);
  if (filters.tags.length) p.set('tag', filters.tags.join(','));
  if (filters.source) p.set('source', filters.source);
  if (filters.from) p.set('from', filters.from);
  if (filters.to) p.set('to', filters.to);
  p.set('limit', '500');
  try {
    const data = await api('/items?' + p.toString());
    const list = data.items.map((x) => ({ ...x, tags: x.tags || [], annotations: safeAnno(x.annotations) }));
    $('#search-count').textContent = `找到 ${data.total} 条`;
    $('#search-results').innerHTML = masonryHTML(list,
      `<div class="empty-quote">没有找到与 “${esc(searchQ)}” 相关的文字。</div>`);
  } catch (e) {
    $('#search-count').textContent = '';
    $('#search-results').innerHTML = `<div class="empty"><div class="empty-quote">搜索失败：${esc(e.message)}</div></div>`;
  }
}
function syncQ(q) {
  try { history.replaceState(null, '', `#/search?q=${encodeURIComponent(q || '')}`); } catch (_) {}
  const si = $('#search-input');
  if (document.activeElement !== si) si.value = q;
}
async function renderSearch(initQ) {
  searchQ = initQ;
  const opts = (await fetchTimeline().catch(() => [])).map((r) => `${r.year}-${r.month}`);
  app.innerHTML = `
    <div class="search-head">
      <input id="search-big" class="search-big" type="text" placeholder="搜索收藏的文字、摘录、来源或标签…" value="${esc(searchQ)}">
      <button id="btn-filter" class="filter-toggle">筛选</button>
    </div>
    <div id="search-count" class="count"></div>
    <div id="filters-panel" class="filters" hidden></div>
    <div id="search-results"></div>`;
  $('#btn-filter').addEventListener('click', async () => {
    const panel = $('#filters-panel');
    panel.hidden = !panel.hidden;
    if (!panel.hidden) await renderFiltersPanel();
  });
  const big = $('#search-big');
  let timer = null;
  big.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => { searchQ = big.value; syncQ(searchQ); runSearch(); }, 250);
  });
  runSearch();
}
async function renderFiltersPanel() {
  const tags = await fetchTagList();
  const tl = await fetchTimeline();
  const opts = tl.map((r) => `${r.year}-${r.month}`);
  const panel = $('#filters-panel');
  panel.innerHTML = `
    <div class="filters-row">
      <span class="filters-label">标签</span>
      <div class="filter-chips">
        ${tags.map((t) => `<span class="chip ${filters.tags.includes(t.name) ? 'on' : ''}" data-tag="${esc(t.name)}">${esc(t.name)}<span class="n">${t.count}</span></span>`).join('')}
      </div>
    </div>
    <div class="filters-row">
      <span class="filters-label">来源</span>
      <input id="f-source" type="text" placeholder="来源包含…" value="${esc(filters.source)}">
    </div>
    <div class="filters-row">
      <span class="filters-label">时间</span>
      <select id="f-from"><option value="">不限</option>${opts.map((m) => `<option value="${m}" ${filters.from === m ? 'selected' : ''}>${m}</option>`).join('')}</select>
      <span style="color:var(--muted);font-size:12px">至</span>
      <select id="f-to"><option value="">不限</option>${opts.map((m) => `<option value="${m}" ${filters.to === m ? 'selected' : ''}>${m}</option>`).join('')}</select>
    </div>`;
  panel.querySelectorAll('.filter-chips .chip').forEach((c) => {
    c.addEventListener('click', () => {
      const t = c.dataset.tag;
      const i = filters.tags.indexOf(t);
      if (i >= 0) filters.tags.splice(i, 1); else filters.tags.push(t);
      renderFiltersPanel().then(runSearch);
    });
  });
  $('#f-source').addEventListener('input', () => {
    filters.source = $('#f-source').value;
    runSearch();
  });
  $('#f-from').addEventListener('change', () => { filters.from = $('#f-from').value; runSearch(); });
  $('#f-to').addEventListener('change', () => { filters.to = $('#f-to').value; runSearch(); });
}

/* ---------------- 分类页（按标签 / 按来源并列，可分别进入） ---------------- */
async function renderCategory() {
  try {
    const [tags, sources] = await Promise.all([fetchTagList(), fetchSources()]);
    app.innerHTML = `
      <div class="section-title">分类</div>
      <div class="cat-sec-title">按标签</div>
      ${tags.length ? `<div class="taglist">${tags.map((t) => `
        <div class="tag-row" onclick="location.hash='#/tags/${encodeURIComponent(t.name)}'">
          <span class="name">${esc(t.name)}</span><span class="n">${t.count}</span>
        </div>`).join('')}</div>` : `<div class="cat-empty">还没有标签——收藏时点一点就会有</div>`}
      <div class="cat-sec-title">按来源</div>
      ${sources.length ? `<div class="taglist">${sources.map((s) => `
        <div class="tag-row" onclick="location.hash='#/sources/${encodeURIComponent(s.name)}'">
          <span class="name">${esc(s.name)}</span><span class="n">${s.count}</span>
        </div>`).join('')}</div>` : `<div class="cat-empty">还没有来源——收藏时选一个（如小红书）就会有</div>`}
      <div class="cat-note">想同时按「标签 + 来源」并行筛选？用顶栏搜索 → 点「筛选」，标签与来源可以一起勾选。</div>`;
  } catch (e) {
    app.innerHTML = `<div class="empty"><div class="empty-quote">加载失败：${esc(e.message)}</div></div>`;
  }
}
async function fetchSources() {
  return api('/sources');
}
async function renderSourceDetail(name) {
  const s = decodeURIComponent(name);
  try {
    const data = await api('/items?sourceExact=' + encodeURIComponent(s) + '&limit=500');
    const list = data.items.map((x) => ({ ...x, tags: x.tags || [], annotations: safeAnno(x.annotations) }));
    app.innerHTML = `<div class="context-head"><a class="back" href="#/tags">← 返回</a>
        <span class="t">来源 · ${esc(s)}</span><span class="n">${data.total} 条</span></div>
      ${masonryHTML(list)}`;
  } catch (e) {
    app.innerHTML = `<div class="empty"><div class="empty-quote">加载失败：${esc(e.message)}</div></div>`;
  }
}
async function renderTagDetail(name) {
  const t = decodeURIComponent(name);
  try {
    const data = await api('/items?tag=' + encodeURIComponent(t) + '&limit=500');
    const list = data.items.map((x) => ({ ...x, tags: x.tags || [], annotations: safeAnno(x.annotations) }));
    app.innerHTML = `<div class="context-head"><a class="back" href="#/tags">← 返回</a>
        <span class="t">标签 · ${esc(t)}</span><span class="n">${data.total} 条</span></div>
      ${masonryHTML(list)}`;
  } catch (e) {
    app.innerHTML = `<div class="empty"><div class="empty-quote">加载失败：${esc(e.message)}</div></div>`;
  }
}

/* ---------------- 时间页 ---------------- */
async function renderTime() {
  try {
    const rows = await fetchTimeline();
    if (!rows.length) {
      app.innerHTML = `<div class="empty"><div class="empty-quote">时间档案还空着。从今天开始收藏，这里会慢慢长成一页档案。</div></div>`;
      return;
    }
    const groups = [];
    for (const r of rows) {
      let g = groups[groups.length - 1];
      if (!g || g.year !== r.year) { g = { year: r.year, months: [] }; groups.push(g); }
      g.months.push(r);
    }
    app.innerHTML = `<div class="section-title">时间档案</div><div class="timeline">${groups.map((g) => `
      <div class="year-title">${g.year}</div>
      ${g.months.map((m) => `
        <div class="month-row" onclick="location.hash='#/time/${g.year}/${m.month}'">
          <span class="m">${Number(m.month)}月</span><span class="c">${m.count}</span>
        </div>`).join('')}`).join('')}</div>`;
  } catch (e) {
    app.innerHTML = `<div class="empty"><div class="empty-quote">加载失败：${esc(e.message)}</div></div>`;
  }
}
async function renderMonth(year, mm) {
  const ym = `${year}-${mm}`;
  try {
    const data = await api('/items?month=' + ym + '&limit=500');
    const list = data.items.map((x) => ({ ...x, tags: x.tags || [], annotations: safeAnno(x.annotations) }));
    app.innerHTML = `<div class="context-head"><a class="back" href="#/time">← 返回</a>
        <span class="t">${year} · ${Number(mm)}月</span><span class="n">${data.total} 条</span></div>
      ${masonryHTML(list)}`;
  } catch (e) {
    app.innerHTML = `<div class="empty"><div class="empty-quote">加载失败：${esc(e.message)}</div></div>`;
  }
}

/* ---------------- 详情页 ---------------- */
async function renderDetail(id) {
  let it = items.find((x) => x.id === id);
  if (!it) {
    try { it = await api('/items/' + id); it.tags = it.tags || []; it.annotations = safeAnno(it.annotations); }
    catch (_) { it = null; }
  }
  if (!it) { app.innerHTML = `<div class="empty"><div class="empty-quote">这条收藏不存在或已删除。</div></div>`; return; }
  const src = it.source ? `${esc(it.source)} · ${fmtDate(it.created_at)}` : fmtDate(it.created_at);
  app.innerHTML = `
    <div class="detail-wrap">
      <a class="back" href="#/" onclick="event.stopPropagation();if(history.length>1){history.back();}else{location.hash='#/';}return false;">← 返回</a>
      <div class="detail-content" id="detail-content">${sanitize(it.content)}</div>
      <div class="detail-meta">${src}</div>
      <div class="detail-tags">${(it.tags || []).map((t) => `<span class="chip" onclick="location.hash='#/tags/${encodeURIComponent(t)}'">${esc(t)}</span>`).join('')}</div>
      ${it.excerpt ? `
      <div class="excerpt-block">
        <div class="excerpt-head">摘录<span class="rm" id="rm-excerpt">移除摘录</span></div>
        <div class="excerpt-text">${esc(it.excerpt)}</div>
      </div>` : ''}
      <div class="anno-block">
        <div class="anno-head">我的批注${(it.annotations || []).length ? ` · ${(it.annotations || []).length}` : ''}</div>
        ${(it.annotations || []).map((a) => `
          <div class="anno-row">
            <div class="anno-text">${esc(a.text)}</div>
            <div class="anno-meta">${fmtDateTime(a.created_at)}<span class="rm" data-aid="${esc(a.id)}">删除</span></div>
          </div>`).join('')}
        <div class="anno-add">
          <input id="anno-input" placeholder="写一句你的看法…">
          <button class="btn-primary" id="anno-add-btn">添加</button>
        </div>
      </div>
      <div class="detail-actions">
        <button class="text-btn" id="btn-edit">✎ 编辑</button>
        <button class="text-btn" id="btn-delete">⌫ 删除</button>
      </div>
    </div>`;
  $('#btn-edit').addEventListener('click', () => openModal('edit', it));
  let armed = false, timer = null;
  const resetBtn = () => {
    const b = $('#btn-delete');
    if (!b) return;
    b.textContent = '⌫ 删除';
    b.classList.remove('danger');
  };
  $('#btn-delete').addEventListener('click', () => {
    if (!armed) {
      armed = true;
      $('#btn-delete').textContent = '确认删除？';
      $('#btn-delete').classList.add('danger');
      timer = setTimeout(() => { armed = false; resetBtn(); }, 3000);
    } else {
      clearTimeout(timer);
      deleteItem(it.id);
    }
  });
  const rm = $('#rm-excerpt');
  if (rm) rm.addEventListener('click', async () => {
    try {
      await api('/items/' + it.id, { method: 'PUT', body: JSON.stringify({ excerpt: null }) });
      it.excerpt = null;
      toast('已移除摘录');
      render();
    } catch (e) { toast('操作失败：' + e.message); }
  });
  /* 批注：可多次添加、按时间累积、可删除 */
  const annoUpsert = async (annos) => {
    try {
      await api('/items/' + it.id, { method: 'PUT', body: JSON.stringify({ annotations: annos }) });
      it.annotations = annos;
      toast('已更新批注');
      render();
    } catch (e) { toast('操作失败：' + e.message); }
  };
  const annoInput = $('#anno-input');
  const annoAddBtn = $('#anno-add-btn');
  if (annoAddBtn) {
    const addAnno = () => {
      const txt = annoInput.value.trim();
      if (!txt) return;
      annoUpsert([...(it.annotations || []), { id: 'a' + Date.now().toString(36), text: txt, created_at: localNow() }]);
    };
    annoAddBtn.addEventListener('click', addAnno);
    annoInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !(e.isComposing || e.keyCode === 229)) { e.preventDefault(); addAnno(); }
    });
    document.querySelectorAll('.anno-row .rm').forEach((el) => {
      el.addEventListener('click', () => {
        annoUpsert((it.annotations || []).filter((a) => a.id !== el.dataset.aid));
      });
    });
  }
}
const excerptFloat = $('#excerpt-float');
document.addEventListener('selectionchange', () => {
  const sel = document.getSelection();
  const content = $('#detail-content');
  const ok = content && sel && !sel.isCollapsed && sel.anchorNode && content.contains(sel.anchorNode);
  excerptFloat.hidden = !ok;
});
$('#btn-excerpt-save').addEventListener('click', async () => {
  const sel = document.getSelection();
  const id = parseRoute().seg[1];
  const it = items.find((x) => x.id === id);
  if (!it || !sel || sel.isCollapsed) return;
  const txt = sel.toString().trim();
  if (!txt) return;
  try {
    await api('/items/' + it.id, { method: 'PUT', body: JSON.stringify({ excerpt: txt.slice(0, 500) }) });
    it.excerpt = txt.slice(0, 500);
  } catch (e) { toast('保存失败：' + e.message); return; }
  excerptFloat.hidden = true;
  toast('已保存摘录');
  render();
});

/* ---------------- 使用说明弹窗 ---------------- */
function openIntro() {
  modal = { type: 'intro' };
  modalRoot.innerHTML = `
    <div class="overlay" id="overlay">
      <div class="dialog intro-dialog">
        <div class="intro-brand">MY ARCHIVE</div>
        <div class="intro-sub">COLLECT WHAT IS WORTH KEEPING.</div>
        <p class="intro-lead">把喜欢的文字留下来，就这么三步：</p>
        <ol class="intro-steps">
          <li>1. 在任意地方复制一句让你心动的话</li>
          <li>2. 回到这里，点右上角 <b>＋ 收藏</b></li>
          <li>3. 粘贴文字 —— 按 <kbd>Enter</kbd> 就收藏完成了</li>
        </ol>
        <div class="intro-tips-title">一些小贴士</div>
        <ul class="intro-tips">
          <li>卡片左上角的序号 = 收藏时间顺序（最早收藏是 01），无论页面怎么排，序号不变</li>
          <li>鼠标悬停卡片右下角 → ✎ 编辑 / ⌫ 删除；删除后有 <b>5 秒可以撤销</b></li>
          <li>想批量清理？首页「多选」→ 勾选 → 一键删除（同样可撤销）</li>
          <li>「分类」页有 按标签 / 按来源 两种目录；顶栏搜索 →「筛选」可并行组合（标签+来源+时间）</li>
          <li>详情页选中一段文字可「保存为摘录」；还可以随时补写「我的批注」（按时间累积）</li>
          ${IS_LOCAL
            ? '<li>数据自动保存在本机，并自动备份到桌面「MY ARCHIVE 备份」文件夹——什么都不用管</li>'
            : '<li>你的数据只存在你自己的浏览器里——到「设置 → 连接文件夹自动保存」，清缓存也不怕</li>'}
          <li><b>页面乱了（顺序不对、样式异常）？按 <kbd>Ctrl + Shift + R</kbd> 强制刷新即可</b></li>
        </ul>
        <p class="intro-note">${IS_LOCAL
          ? '点击任意卡片查看全文 · 悬停卡片可编辑/删除（删除有 5 秒撤销）· 顶栏搜索全文 ·「分类」「时间」回看。你的数据只保存在你自己的浏览器里，与别人无关；连接文件夹可自动保存备份。'
          : '点击任意卡片查看全文 · 悬停卡片可编辑 / 删除（删除有 5 秒撤销，手滑也不怕）· 顶栏搜索框全文查找 ·「标签」「时间」回看过去的自己收藏了什么。'}</p>
        <div class="dialog-actions">
          <button class="btn-primary" id="btn-intro-ok">开始使用</button>
        </div>
      </div>
    </div>`;
  $('#btn-intro-ok').addEventListener('click', closeIntro);
  $('#overlay').addEventListener('mousedown', (e) => { if (e.target === e.currentTarget) closeIntro(); });
}
function closeIntro() {
  try { localStorage.setItem('ma_intro_seen', '1'); } catch (_) {}
  closeModal();
}

const SUGGESTED_SOURCES = ['小红书', '公众号', 'Twitter', '朋友聊天', '小说', '播客', '电影', '游戏', '文章', '摘抄'];
function sourceSuggestions(removed) {
  const gone = new Set(removed || []);
  const base = SUGGESTED_SOURCES.filter((s) => !gone.has(s));
  const others = sourceList().filter((s) => !gone.has(s) && !base.includes(s));
  return [...base, ...others].slice(0, 12);
}
/* 记忆移除（标签/来源建议里点 × 后不再出现，可被新数据重新唤醒） */
const parseList = (v) => {
  try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch (_) { return []; }
};
let removedSources = [];
let removedTags = [];
function initRemoved() {
  removedSources = parseList(settingsCache.removed_sources);
  removedTags = parseList(settingsCache.removed_tags);
}
async function saveRemoved(kind, list) {
  const key = kind === 'source' ? 'removed_sources' : 'removed_tags';
  const payload = {};
  payload[key] = JSON.stringify(list);
  settingsCache = { ...settingsCache, ...payload };
  if (kind === 'source') removedSources = list; else removedTags = list;
  try { await api('/settings', { method: 'PUT', body: JSON.stringify(payload) }); } catch (_) {}
}
function sourceChipsHTML() {
  return sourceSuggestions(removedSources).map((s) =>
    `<span class="chip sug" data-src="${esc(s)}">${esc(s)}<i class="k" title="从记忆中移除">×</i></span>`).join('');
}
function bindSourceChips() {
  document.querySelectorAll('#source-sugs .sug').forEach((c) => {
    const k = c.querySelector('.k');
    if (k) k.addEventListener('click', async (e) => {
      e.stopPropagation();
      const name = c.dataset.src;
      await saveRemoved('source', [...new Set([...removedSources, name])]);
      $('#source-sugs').innerHTML = sourceChipsHTML();
      bindSourceChips();
      toast('已从记忆中移除「' + name + '」');
    });
    c.addEventListener('click', (e) => {
      if (e.target.classList.contains('k')) return;
      const inp = $('#m-source');
      inp.value = c.dataset.src;
      inp.focus();
    });
  });
}
async function loadTagHistory() {
  if (!modal) return;
  try {
    const tags = await fetchTagList();
    const hist = tags.map((t) => t.name).filter((n) => !removedTags.includes(n)).slice(0, 15);
    const host = $('#ai-chips');
    if (!host) return;
    const addChip = host.querySelector('.chip.add');
    for (const t of hist) {
      const c = document.createElement('span');
      c.className = 'chip hist';
      c.dataset.tag = t;
      c.textContent = t;
      const k = document.createElement('i');
      k.className = 'k';
      k.title = '从记忆中移除';
      k.textContent = '×';
      c.appendChild(k);
      host.insertBefore(c, addChip);
      bindTagChip(c, t);
    }
    host.querySelectorAll('.chip.hist').forEach((c) => {
      const k = c.querySelector('.k');
      if (k) k.addEventListener('click', async (e) => {
        e.stopPropagation();
        const t = c.dataset.tag;
        await saveRemoved('tag', [...new Set([...removedTags, t])]);
        if (c.classList.contains('on')) modal.aiTags = modal.aiTags.filter((x) => x !== t);
        c.remove();
        toast('已从记忆中移除「' + t + '」');
      });
    });
  } catch (_) {}
}

/* ---------------- 收藏 / 编辑弹窗 ---------------- */
function openModal(mode, item) {
  modal = { type: 'capture', mode, item: item || null, aiRequested: false, aiTags: [], aiSuggest: [] };
  const isEdit = mode === 'edit';
  modalRoot.innerHTML = `
    <div class="overlay" id="overlay">
      <div class="dialog">
        <div class="dialog-title">${isEdit ? '编辑收藏' : '收藏文字'}</div>
        <div class="editor-bar">
          <button class="fmt-btn" data-cmd="bold" title="加粗"><b>B</b></button>
          <button class="fmt-btn" data-cmd="italic" title="斜体"><i>I</i></button>
          <button class="fmt-btn" data-cmd="underline" title="下划线"><u>U</u></button>
        </div>
        <div class="editor" id="m-content" contenteditable="true" data-placeholder="粘贴或输入想保存的文字…">${item ? sanitize(item.content) : ''}</div>
        <div class="row">
          <span class="lab">来源</span>
          <input id="m-source" type="text" list="source-list" placeholder="可选：小红书 / 公众号 / 朋友聊天…" value="${esc(item ? (item.source || '') : '')}">
          <datalist id="source-list">${[...new Set(SUGGESTED_SOURCES.concat(sourceList()))].map((s) => `<option value="${esc(s)}">`).join('')}</datalist>
        </div>
        <div class="source-sugs" id="source-sugs"></div>
        <div class="row" id="ai-row">
          <span class="lab">标签</span>
          <div class="ai-chips" id="ai-chips" style="flex:1">
            <button class="recommend-btn" id="btn-recommend">推荐标签</button>
            <span class="chip add">＋</span>
            <input class="tag-inline" placeholder="新标签" style="display:none">
          </div>
        </div>
        <div class="modal-tips">
          小提示：来源可以点下面的选项直接选，也可以自己敲——<b>用过的来源会自动出现在选项里</b>，下次点一下就行。标签可以不填；点「推荐标签」自动生成，没配 AI 也能用（内置推荐）。
        </div>
        <div class="dialog-actions">
          <button class="btn-ghost" id="btn-cancel">取消</button>
          <button class="btn-primary" id="btn-save">保存</button>
        </div>
      </div>
    </div>`;
  const ed = $('#m-content');
  autogrow(ed);
  if (isEdit || !ed.textContent.trim()) ed.focus();
  const chipsHost = $('#ai-chips');
  if (isEdit && item && item.tags.length) {
    item.tags.forEach((t) => {
      const c = document.createElement('span');
      c.className = 'chip on';
      c.dataset.tag = t;
      c.textContent = t;
      chipsHost.insertBefore(c, chipsHost.querySelector('.chip.add'));
      bindTagChip(c, t);
    });
  }
  const addChip = chipsHost.querySelector('.chip.add');
  const tagInput = chipsHost.querySelector('.tag-inline');
  addChip.addEventListener('click', () => { tagInput.style.display = 'inline-block'; tagInput.focus(); });
  tagInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && tagInput.value.trim() && !(e.isComposing || e.keyCode === 229)) {
      const t = tagInput.value.trim();
      tagInput.value = '';
      const c = document.createElement('span');
      c.className = 'chip on';
      c.dataset.tag = t;
      c.textContent = t;
      chipsHost.insertBefore(c, addChip);
      modal.aiTags.push(t);
      bindTagChip(c, t);
      e.stopPropagation();
    }
  });
  // 来源快捷选项：历史记忆（用过的自动出现）+ 预设，可点选填入、可 × 移除
  $('#source-sugs').innerHTML = sourceChipsHTML();
  bindSourceChips();
  ed.addEventListener('input', () => autogrow(ed));
  ed.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !(e.isComposing || e.keyCode === 229)) e.preventDefault(); });
  const syncFmt = () => {
    document.querySelectorAll('.fmt-btn').forEach((b) => b.classList.toggle('on', document.queryCommandState(b.dataset.cmd)));
  };
  document.querySelectorAll('.fmt-btn').forEach((b) => {
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => { ed.focus(); document.execCommand(b.dataset.cmd, false, null); syncFmt(); });
  });
  ed.addEventListener('keyup', syncFmt);
  ed.addEventListener('mouseup', syncFmt);
  $('#btn-recommend').addEventListener('click', requestTags);
  $('#btn-cancel').addEventListener('click', closeModal);
  $('#btn-save').addEventListener('click', saveModal);
  $('#overlay').addEventListener('mousedown', (e) => { if (e.target === e.currentTarget) closeModal(); });
  loadTagHistory(); // 常用标签历史记忆
}
/* 标签 chip：点击即切换选中，保存的 = 当前选中的集合 */
function bindTagChip(chipEl, t) {
  chipEl.addEventListener('click', () => {
    const on = chipEl.classList.toggle('on');
    if (on) {
      if (!modal.aiTags.includes(t)) modal.aiTags.push(t);
    } else {
      modal.aiTags = modal.aiTags.filter((x) => x !== t);
    }
  });
}
/* 本地内置推荐（零配置可用；配置 AI Key 后优先 AI，失败自动降级） */
const LOCAL_POOLS = [
  { re: /写|文字|表达|文笔/, tags: ['写作', '文字', '表达'] },
  { re: /人物|角色|命运/, tags: ['人物', '命运', '人性'] },
  { re: /人性|人心|温柔|孤独|失眠/, tags: ['人性', '情感'] },
  { re: /审美|美|黄昏|雨|灯|街/, tags: ['审美', '生活'] },
  { re: /商业|选择|长期|价值/, tags: ['商业', '选择'] },
  { re: /小说|故事|游戏|支线/, tags: ['小说', '故事'] },
  { re: /哲学|思考|意义|时间/, tags: ['哲学', '思考'] },
  { re: /生活|情感|成长|朋友/, tags: ['生活', '情感'] }
];
const LOCAL_FALLBACK = ['文字', '生活', '感受'];
async function localSuggest(text) {
  let tags = [];
  for (const p of LOCAL_POOLS) {
    if (p.re.test(text)) { tags = tags.concat(p.tags); break; }
  }
  // 文字中命中的已有标签也加入（推荐越来越懂你）
  try {
    const all = await fetchTagList();
    for (const t of all) {
      if (tags.length >= 5) break;
      if (t.name && text.includes(t.name) && !tags.includes(t.name)) tags.push(t.name);
    }
  } catch (_) {}
  const uni = [...new Set(tags)];
  return uni.length ? uni.slice(0, 5) : LOCAL_FALLBACK.slice();
}
/* AI 推荐标签：点「推荐」才调用；无 Key / 失败 → 内置本地推荐 */
async function requestTags() {
  if (modal.aiRequested) return;
  modal.aiRequested = true;
  const btn = $('#btn-recommend');
  btn.textContent = '…';
  btn.classList.add('loading');
  btn.disabled = true;
  const text = $('#m-content').textContent || '';
  let tags = [];
  let viaAi = false;
  if (settingsCache.aiKey) {
    try {
      const r = await api('/ai/suggest-tags', { method: 'POST', body: JSON.stringify({ content: text }) });
      tags = (r.tags || []).filter(Boolean);
      viaAi = true;
    } catch (_) {
      tags = [];
      viaAi = false;
    }
  }
  try {
    if (!tags.length) {
      tags = await localSuggest(text);
      if (settingsCache.aiKey) toast('AI 暂不可用，已用内置推荐');
    }
    const host = $('#ai-chips');
    const addChip = host.querySelector('.chip.add');
    for (const t of tags) {
      if (!t || modal.aiTags.includes(t)) continue;
      const c = document.createElement('span');
      c.className = 'chip';
      c.dataset.tag = t;
      c.textContent = t;
      host.insertBefore(c, addChip);
      bindTagChip(c, t);
    }
    btn.remove();
  } catch (e) {
    toast(e.message);
    btn.textContent = '推荐标签';
    btn.classList.remove('loading');
    btn.disabled = false;
    modal.aiRequested = false;
  }
}
function autogrow(el) {
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight + 2, window.innerHeight * 0.46) + 'px';
}
async function saveModal() {
  const ed = $('#m-content');
  if (!ed.textContent.trim()) { ed.focus(); return; }
  const content = sanitize(ed.innerHTML);
  const tags = modal.aiTags.filter(Boolean);
  // 输入框里打了字但没按 Enter 提交的标签，保存时兜底带上
  const manualTag = $('.tag-inline').value.trim();
  if (manualTag && !tags.includes(manualTag)) tags.push(manualTag);
  const source = $('#m-source').value.trim() || null;
  const btn = $('#btn-save');
  btn.disabled = true;
  try {
    if (modal.mode === 'edit') {
      const updated = await api('/items/' + modal.item.id, {
        method: 'PUT',
        body: JSON.stringify({ content, source, tags })
      });
      const tIndex = items.findIndex((x) => x.id === updated.id);
      if (tIndex >= 0) items[tIndex] = { ...updated, tags: updated.tags || [] };
      toast('已保存');
      closeModal();
      render();
    } else {
      const created = await api('/items', {
        method: 'POST',
        body: JSON.stringify({ content, source, tags, excerpt: null })
      });
      created.tags = created.tags || [];
      items.unshift(created);
      totalItems++;
      toast('已收藏');
      closeModal();
      if (currentRoute.name === 'home') renderHome();
      else location.hash = '#/';
    }
  } catch (e) {
    toast('保存失败：' + e.message);
  } finally {
    btn.disabled = false;
  }
}
function closeModal() {
  modal = null;
  modalRoot.innerHTML = '';
}

/* ---------------- 全局键盘（无快捷键收藏；弹窗内 Enter 保存 / Esc 取消） ---------------- */
document.addEventListener('keydown', (e) => {
  if (!modal) return;
  if (e.key === 'Escape') {
    if (modal.type === 'intro') closeIntro(); else closeModal();
    return;
  }
  if (e.key === 'Enter' && !e.shiftKey && modal.type === 'capture') {
    if (e.isComposing || e.keyCode === 229) return; // 中文输入法组词中，不拦截
    const t = e.target;
    if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.id === 'm-content')) {
      e.preventDefault();
      saveModal();
    }
  }
});

/* ---------------- 主题皮肤与全局字体（服务器 settings 持久化） ---------------- */
let settingsCache = { theme: 'warm', font: 'serif', fontsize: 'm', aiKey: '', aiModel: 'deepseek-chat', aiBase: 'https://api.deepseek.com' };
async function loadSettings() {
  try {
    const s = await api('/settings');
    settingsCache = { ...settingsCache, ...s };
    fillAiFields();
  } catch (_) {}
}
function fillAiFields() {
  const map = { aiKey: '#set-ai-key', aiModel: '#set-ai-model', aiBase: '#set-ai-base' };
  for (const [k, sel] of Object.entries(map)) {
    const el = $(sel);
    if (el && document.activeElement !== el) el.value = settingsCache[k] || '';
  }
}
function updateSkinPanel() {
  const th = document.documentElement.dataset.theme || 'warm';
  const ft = document.documentElement.dataset.font || 'serif';
  const sz = document.documentElement.dataset.size || 'm';
  document.querySelectorAll('#skin-panel .skin-chip[data-theme]').forEach((c) => c.classList.toggle('on', c.dataset.theme === th));
  document.querySelectorAll('#skin-panel .skin-chip[data-font]').forEach((c) => c.classList.toggle('on', c.dataset.font === ft));
  document.querySelectorAll('#skin-panel .skin-chip[data-size]').forEach((c) => c.classList.toggle('on', c.dataset.size === sz));
}
function setTheme(t) { document.documentElement.dataset.theme = t; updateSkinPanel(); }
function setFont(f) { document.documentElement.dataset.font = f; updateSkinPanel(); }
function setFontSize(s) { document.documentElement.dataset.size = s; updateSkinPanel(); }
function applyTheme(t) {
  setTheme(t);
  api('/settings', { method: 'PUT', body: JSON.stringify({ theme: t }) }).catch(() => {});
}
function applyFont(f) {
  setFont(f);
  api('/settings', { method: 'PUT', body: JSON.stringify({ font: f }) }).catch(() => {});
}
function applyFontSize(s) {
  setFontSize(s);
  api('/settings', { method: 'PUT', body: JSON.stringify({ fontsize: s }) }).catch(() => {});
}
$('#btn-skin').addEventListener('click', (e) => {
  e.stopPropagation();
  const p = $('#skin-panel');
  p.hidden = !p.hidden;
  if (!p.hidden) { updateSkinPanel(); loadSettings(); }
});
$('#btn-ai-save').addEventListener('click', async () => {
  const s = {
    aiKey: $('#set-ai-key').value.trim(),
    aiModel: $('#set-ai-model').value.trim() || 'deepseek-chat',
    aiBase: $('#set-ai-base').value.trim() || 'https://api.deepseek.com'
  };
  try {
    const r = await api('/settings', { method: 'PUT', body: JSON.stringify(s) });
    settingsCache = { ...settingsCache, ...r };
    const st = $('#ai-status');
    st.textContent = '已保存';
    setTimeout(() => { st.textContent = ''; }, 2000);
  } catch (_) {
    $('#ai-status').textContent = '保存失败';
  }
});
async function exportNow() {
  try {
    const data = IS_LOCAL
      ? await api('/export')
      : await (async () => {
          const res = await fetch('/api/export');
          if (!res.ok) throw new Error('导出失败');
          return res.json();
        })();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `my-archive-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(a.href);
    if (IS_LOCAL) {
      try { localStorage.setItem('ma_last_export_web', String(Date.now())); } catch (_) {}
      if (currentRoute.name === 'home') renderHome();
    }
    toast('已导出 JSON 备份');
  } catch (e) {
    toast(e.message);
  }
}
$('#btn-export').addEventListener('click', exportNow);
/* 网页版备份提醒（仅静态模式显示）：未备份或距上次导出超过 7 天 */
function backupBannerHTML() {
  if (!IS_LOCAL || fsActive) return '';
  try {
    if (!items.length) return '';
    const last = Number(localStorage.getItem('ma_last_export_web') || 0);
    if (last && Date.now() - last < 7 * 86400000) return '';
    const dismissed = Number(localStorage.getItem('ma_banner_dismissed') || 0);
    if (dismissed && Date.now() - dismissed < 7 * 86400000) return '';
    const days = last ? Math.floor((Date.now() - last) / 86400000) : 0;
    return `<div class="backup-banner" id="backup-banner">
      <span>${last ? `距上次备份已 ${days} 天` : '还未备份过'}——浏览器缓存被清理后，收藏会丢失。建议定期导出 JSON。</span>
      <button class="bb-btn" id="bb-export">去导出</button>
      <button class="bb-x" id="bb-close" title="先不提醒">×</button>
    </div>`;
  } catch (_) { return ''; }
}
$('#btn-import').addEventListener('click', () => $('#import-file').click());
$('#btn-backup').addEventListener('click', async () => {
  try {
    const r = await api('/backup', { method: 'POST', body: '{}' });
    toast('已保存一份备份到「' + r.dir + '」');
    await refreshBackupStatus();
  } catch (e) { toast('备份失败：' + e.message); }
});
$('#import-file').addEventListener('change', async (e) => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  try {
    const payload = JSON.parse(await f.text());
    if (!payload || !Array.isArray(payload.items)) throw new Error('文件格式不对（应为导出的 JSON）');
    const r = await api('/import', { method: 'POST', body: JSON.stringify({ items: payload.items }) });
    toast(`已导入 ${r.imported} 条`);
    await loadHome(true);
    render();
  } catch (err) {
    toast('导入失败：' + err.message);
  } finally {
    e.target.value = '';
  }
});
/* ---------------- 自动保存到文件夹（网页版 · Chrome/Edge） ---------------- */
const fsSupported = typeof window.showDirectoryPicker === 'function';
let fsDir = null;        // 写入目录（自动创建的子文件夹 MY ARCHIVE 备份）
let fsRootName = '';     // 用户选择的根目录名（如 桌面）
let fsActive = false;
let fsLast = 0;
try { fsLast = Number(localStorage.getItem('ma_fs_last') || 0); } catch (_) {}
try { fsRootName = localStorage.getItem('ma_fs_root_name') || ''; } catch (_) {}
try { if (fsSupported && IS_LOCAL) { const b = $('#btn-folder'); if (b) b.hidden = false; } } catch (_) {}
const FS_SUBDIR = 'MY ARCHIVE 备份';

function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('ma_fs', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbSet(k, v) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(v, k);
    tx.oncomplete = res;
    tx.onerror = () => rej(tx.error);
  });
}
async function idbGet(k) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction('kv');
    const rq = tx.objectStore('kv').get(k);
    rq.onsuccess = () => res(rq.result || null);
    rq.onerror = () => rej(rq.error);
  });
}
const fmtClock = (ms) => {
  const d = new Date(ms);
  if (isNaN(d.getTime())) return '—';
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
function updateExportNote() {
  const el = $('#export-note');
  if (!el) return;
  if (!IS_LOCAL) { el.textContent = '每次收藏自动备份到桌面「MY ARCHIVE 备份」（保留最近 30 份）；恢复：停止服务后，把任一备份文件复制为 data/archive.db。'; return; }
  if (fsActive) el.textContent = '已连接自动保存：每次收藏都会自动写入所选文件夹。注意：网页版与电脑上的本地版是两套独立数据，互不相通。';
  else if (fsSupported) el.textContent = '点「连接文件夹」选一个文件夹（如桌面/网盘文件夹），之后每次收藏都会自动保存进去。注意：网页版与本地版数据互相独立，不自动同步。';
  else el.textContent = '当前浏览器不支持自动保存，请点「下载备份」定期保存（注意：网页版与本地版数据互相独立）。';
}
const fmtBackupName = (f) => {
  const m = /^archive-(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\.db$/.exec(f || '');
  return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}` : '';
};
function updateFsStatus() {
  const el = $('#fs-status');
  if (!el) return;
  if (!IS_LOCAL) {
    // 本地版：自动备份到桌面文件夹
    const cnt = Number(settingsCache.backup_count || 0);
    const latest = fmtBackupName(settingsCache.backup_latest);
    const dirShow = /(Desktop|OneDrive)/.test(String(settingsCache.backup_dir || '')) ? '桌面\\MY ARCHIVE 备份' : String(settingsCache.backup_dir || '');
    if (cnt) el.textContent = `自动保存已开启：${dirShow} · 已存 ${cnt} 份 · 最新 ${latest}`;
    else el.textContent = '自动保存已开启：下次收藏时自动保存到「' + dirShow + '」';
    el.style.color = 'var(--muted)';
    return;
  }
  if (fsActive && fsDir) el.textContent = `已连接「${fsRootName || ''}${fsRootName ? '/' : ''}${FS_SUBDIR}」· 上次自动保存 ${fmtClock(fsLast) || '—'}`;
  else el.textContent = '';
  updateExportNote();
}
function showBackupBtn() {
  const b = $('#btn-backup');
  if (b) b.hidden = IS_LOCAL;
}
async function refreshBackupStatus() {
  try {
    const s = await api('/settings');
    settingsCache = { ...settingsCache, ...s };
    updateFsStatus();
  } catch (_) {}
}
async function writeBackupFile(silent) {
  if (!fsDir || !fsActive) return;
  try {
    const fh = await fsDir.getFileHandle('my-archive-backup.json', { create: true });
    const w = await fh.createWritable();
    await w.write(JSON.stringify({ app: 'my-archive', version: '1.0.0', exported_at: localNow(), settings: readLocalSettings(), items: readLocalItems() }, null, 2));
    await w.close();
    fsLast = Date.now();
    try { localStorage.setItem('ma_fs_last', String(fsLast)); } catch (_) {}
    updateFsStatus();
    if (!silent) toast('已保存到「' + fsDir.name + '」');
  } catch (e) {
    if (!silent) toast('自动保存失败：' + e.message);
  }
}
let fsTimer = null;
function debounceBackup() {
  if (!IS_LOCAL || !fsActive) return;
  clearTimeout(fsTimer);
  fsTimer = setTimeout(() => writeBackupFile(true), 2500);
}
$('#btn-folder').addEventListener('click', async () => {
  try {
    let dir;
    try { dir = await window.showDirectoryPicker({ mode: 'readwrite', startIn: 'desktop' }); }
    catch (e) {
      if (e && e.name === 'TypeError') dir = await window.showDirectoryPicker({ mode: 'readwrite' });
      else throw e;
    }
    // 自动新建子文件夹（选桌面即可，无需手动新建）
    let bd;
    try { bd = await dir.getDirectoryHandle(FS_SUBDIR, { create: true }); } catch (_) { bd = dir; }
    fsDir = bd;
    fsRootName = dir.name;
    try { localStorage.setItem('ma_fs_root_name', fsRootName); } catch (_) {}
    fsActive = true;
    try { await idbSet('dir', dir); } catch (_) {}
    // 若之前备份过且本地是空的 → 直接找回
    if (!readLocalItems().length) {
      try {
        const fh = await fsDir.getFileHandle('my-archive-backup.json');
        const d = JSON.parse(await (await fh.getFile()).text());
        if (Array.isArray(d.items) && d.items.length && confirm('已经在「' + fsRootName + '/' + FS_SUBDIR + '」找到 ' + d.items.length + ' 条收藏，恢复它们吗？')) {
          writeLocalItems(d.items);
          toast('已恢复 ' + d.items.length + ' 条');
          await loadHome(true);
          render();
        }
      } catch (_) { /* 没有备份文件，正常开始 */ }
    }
    await writeBackupFile(false);
    updateFsStatus();
    if (currentRoute.name === 'home') renderHome();
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    toast('连接失败：请换一个普通文件夹（如「桌面」）。系统文件夹（如 Windows/Program Files）浏览器不允许授权。' + (e && e.message ? '（' + e.message + '）' : ''));
  }
});
// 数据区说明按模式显示
updateExportNote();
document.addEventListener('click', (e) => {
  const p = $('#skin-panel');
  if (!p.hidden && !p.contains(e.target) && e.target !== $('#btn-skin')) p.hidden = true;
});
document.querySelectorAll('#skin-panel .skin-chip[data-theme]').forEach((c) => c.addEventListener('click', () => applyTheme(c.dataset.theme)));
document.querySelectorAll('#skin-panel .skin-chip[data-font]').forEach((c) => c.addEventListener('click', () => applyFont(c.dataset.font)));
document.querySelectorAll('#skin-panel .skin-chip[data-size]').forEach((c) => c.addEventListener('click', () => applyFontSize(c.dataset.size)));

/* ---------------- 顶栏 ---------------- */
$('#btn-capture').addEventListener('click', () => openModal('create'));
$('#btn-help').addEventListener('click', () => openIntro());
$('#search-input').addEventListener('input', () => {
  const r = parseRoute();
  if (r.seg[0] === 'search') {
    searchQ = $('#search-input').value;
    syncQ(searchQ);
    runSearch();
  } else {
    location.hash = `#/search?q=${encodeURIComponent($('#search-input').value)}`;
  }
});
$('#search-input').addEventListener('focus', () => {
  const r = parseRoute();
  if (r.seg[0] !== 'search') location.hash = `#/search?q=${encodeURIComponent($('#search-input').value)}`;
});

/* ---------------- 启动 ---------------- */
(async function init() {
  if (IS_LOCAL && fsSupported) {
    try {
      const root = await idbGet('dir');
      if (root) {
        fsRootName = root.name;
        fsDir = await root.getDirectoryHandle(FS_SUBDIR, { create: true });
        fsActive = true;
        try { localStorage.setItem('ma_fs_root_name', fsRootName); } catch (_) {}
      }
    } catch (_) { fsDir = null; fsActive = false; }
  }
  try {
    const s = await api('/settings');
    settingsCache = { ...settingsCache, ...s };
    setTheme(s.theme || 'warm');
    setFont(s.font || 'serif');
    setFontSize(s.fontsize || 'm');
  } catch (_) { /* 默认值 */ }
  initRemoved();
  showBackupBtn();
  updateFsStatus();
  render();
  try { if (!localStorage.getItem('ma_intro_seen')) openIntro(); } catch (_) { openIntro(); }
})();
