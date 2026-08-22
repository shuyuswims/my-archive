'use strict';
/* MY ARCHIVE — Phase 1 静态原型逻辑（内存数据，无后端） */

const $ = (s) => document.querySelector(s);
const app = $('#app');
const modalRoot = $('#modal-root');
const toastRoot = $('#toast-root');

/* 本地持久化（原型临时方案：localStorage；Phase 2 由 SQLite 替代） */
const STORAGE_KEY = 'ma_items_v1';
function loadItems() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return arr;
    }
  } catch (_) {}
  return MOCK_ITEMS.map((x) => ({ ...x, tags: [...(x.tags || [])] }));
}
function saveItems() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(items)); } catch (_) {}
}

let items = loadItems();
const filters = { tags: [], source: '', from: '', to: '' };
let currentRoute = { name: 'home' };

let modal = null; // { type:'capture'|'intro', ... }
let selectMode = false;      // 首页多选模式
const selected = new Set();  // 多选已选的 id
const AI_POOLS = [
  ['写作', '文字', '表达'],
  ['人物', '人性', '命运'],
  ['审美', '生活', '感受'],
  ['小说', '故事', '时间'],
  ['商业', '选择', '长期'],
  ['哲学', '思考', '安静']
];

/* ---------------- utils ---------------- */
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* 富文本标签白名单：只保留加粗/斜体/下划线/换行/段落，其余标签一律剥离（防注入） */
const ALLOWED_TAGS = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'BR', 'P', 'DIV']);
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
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
};

function tagCounts() {
  const m = new Map();
  items.forEach((it) => (it.tags || []).forEach((t) => m.set(t, (m.get(t) || 0) + 1)));
  return m;
}
function tagList() {
  return [...tagCounts().entries()].sort((a, b) => b[1] - a[1]);
}
function timeGroups() {
  const m = new Map();
  items.forEach((it) => {
    const y = it.created.slice(0, 4);
    const mm = it.created.slice(5, 7);
    if (!m.has(y)) m.set(y, new Map());
    m.get(y).set(mm, (m.get(y).get(mm) || 0) + 1);
  });
  return [...m.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([y, months]) => ({
      year: y,
      months: [...months.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([mm, count]) => ({ mm, count }))
    }));
}
function monthOptions() {
  const set = new Set();
  items.forEach((it) => set.add(it.created.slice(0, 7)));
  return [...set].sort().reverse();
}

function matchQuery(it, q) {
  if (!q) return true;
  const hay = [it.content, it.excerpt, it.source, ...(it.tags || [])].join('\n').toLowerCase();
  return hay.includes(q.toLowerCase());
}
function applyFilters(list) {
  let out = list.slice();
  if (filters.tags.length) out = out.filter((it) => filters.tags.every((t) => (it.tags || []).includes(t)));
  if (filters.source) out = out.filter((it) => (it.source || '').toLowerCase().includes(filters.source.toLowerCase()));
  if (filters.from) out = out.filter((it) => it.created.slice(0, 7) >= filters.from);
  if (filters.to) out = out.filter((it) => it.created.slice(0, 7) <= filters.to);
  return out;
}

/* ---------------- 卡片刻画 ---------------- */
function cardHTML(it, opts = {}) {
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
  const src = it.source ? `<span>${esc(it.source)}</span><span class="dot">·</span>` : '';
  const chips = (it.tags || []).map((t) => `<span class="chip">${esc(t)}</span>`).join('');
  return `<article class="card${cls}" ${click}>
    ${check}
    <div class="card-text">${body}</div>
    <div class="card-meta">${src}<span>${fmtDate(it.created)}</span>${chips ? `<span class="chip-row">${chips}</span>` : ''}${tools}</div>
  </article>`;
}
function masonryHTML(list, emptyInner, opts = {}) {
  if (!list.length) {
    return `<div class="empty">${emptyInner || `<div class="empty-quote" onclick="openModal('create')">这里还很安静。复制一句让你心动的话，按 Ctrl+Shift+S 收藏它。</div><div class="empty-sub">COLLECT WHAT IS WORTH KEEPING.</div>`}</div>`;
  }
  return `<div class="masonry">${list.map((it) => cardHTML(it, opts)).join('')}</div>`;
}
function listHTML(list, opts = {}) {
  return `<div class="list-view">${list.map((it) => {
    const on = opts.selectMode && opts.selected.has(it.id);
    const cls = opts.selectMode ? `list-row sel ${on ? 'on' : ''}` : 'list-row';
    const click = opts.selectMode ? `onclick="toggleSelect('${it.id}')"` : `onclick="location.hash='#/item/${it.id}'"`;
    const check = opts.selectMode ? `<span class="check">✓</span>` : '';
    return `<div class="${cls}" ${click}>${check}
      <div class="list-text">${it.excerpt ? esc(it.excerpt) : sanitize(it.content)}</div>
      <div class="list-meta">${it.source ? esc(it.source) + ' · ' : ''}${fmtDate(it.created)}</div>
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
    home: 'all', tags: 'tags', 'tag-detail': 'tags', time: 'time',
    'month-detail': 'time', search: 'all', item: 'all'
  };
  const name =
    seg[0] === 'tags' && seg[1] ? 'tag-detail'
    : seg[0] === 'time' && seg[1] && seg[2] ? 'month-detail'
    : seg[0] || 'home';
  currentRoute = { name };

  document.querySelectorAll('#subnav a').forEach((a) => a.classList.toggle('on', a.dataset.nav === navMap[name]));

  const si = $('#search-input');
  if (document.activeElement !== si) si.value = params.get('q') || '';

  switch (name) {
    case 'home': renderHome(); break;
    case 'search': renderSearch(); break;
    case 'tags': renderTags(); break;
    case 'tag-detail': renderTagDetail(seg[1]); break;
    case 'time': renderTime(); break;
    case 'month-detail': renderMonth(seg[1], seg[2]); break;
    case 'item': renderDetail(seg[1]); break;
    default: renderHome();
  }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', render);

/* ---------------- 本地偏好（原型用 localStorage 记住视图选择） ---------------- */
function getPref(k, d) {
  try { return localStorage.getItem(k) ?? d; } catch (_) { return d; }
}
function setPref(k, v) {
  try { localStorage.setItem(k, v); } catch (_) {}
}

/* ---------------- 首页 ---------------- */
function renderHome() {
  const list = items.slice().sort((a, b) => (a.created < b.created ? 1 : -1));
  const view = getPref('ma_view', 'masonry');
  const collapsed = getPref('ma_collapsed', '0') === '1';
  const selOpts = { selectMode, selected };
  app.innerHTML = `
    <div class="section-head">
      <div class="section-title">全部收藏</div>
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
        : view === 'list' ? listHTML(list, selOpts) : masonryHTML(list, null, selOpts)}
    </div>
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
  const sdel = $('#sb-del');
  if (sdel) {
    let armedS = false;
    let sTimer = null;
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
function deleteSelected() {
  const removed = items
    .map((it, i) => ({ item: it, idx: i }))
    .filter((r) => selected.has(r.item.id))
    .sort((a, b) => b.idx - a.idx);
  removed.forEach((r) => items.splice(r.idx, 1));
  saveItems();
  const n = removed.length;
  selectMode = false;
  selected.clear();
  toast(`已删除 ${n} 条 · 撤销`, {
    label: '撤销', dur: 5000,
    onUndo: () => {
      removed.sort((a, b) => a.idx - b.idx).forEach((r) => items.splice(r.idx, 0, r.item));
      saveItems();
      toast('已恢复');
      render();
    }
  });
  render();
}

/* ---------------- 卡片快捷操作 ---------------- */
function editCard(id) {
  const it = items.find((x) => x.id === id);
  if (it) openModal('edit', it);
}
function delCard(id) {
  const idx = items.findIndex((x) => x.id === id);
  if (idx < 0) return;
  const removed = items.splice(idx, 1)[0];
  saveItems();
  toast('已删除 · 撤销', {
    label: '撤销', dur: 5000,
    onUndo: () => {
      items.splice(Math.min(idx, items.length), 0, removed);
      saveItems();
      toast('已恢复');
      render();
    }
  });
  render();
}
function goSearch(q) {
  location.hash = `#/search?q=${encodeURIComponent(q || '')}`;
}

/* ---------------- 搜索页 ---------------- */
function renderSearch() {
  const { params } = parseRoute();
  const q = params.get('q') || '';
  const opts = monthOptions();
  app.innerHTML = `
    <div class="search-head">
      <input id="search-big" class="search-big" type="text" placeholder="搜索收藏的文字、摘录、来源或标签…" value="${esc(q)}">
      <button id="btn-filter" class="filter-toggle">筛选</button>
    </div>
    <div id="search-count" class="count"></div>
    <div id="filters-panel" class="filters" hidden></div>
    <div id="search-results"></div>`;
  $('#btn-filter').addEventListener('click', () => {
    const p = $('#filters-panel');
    p.hidden = !p.hidden;
    if (!p.hidden) renderFiltersPanel(opts);
  });
  const big = $('#search-big');
  let timer = null;
  big.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      syncQ(big.value);
      updateSearchResults(() => big.value);
    }, 250);
  });
  updateSearchResults(() => q);
}
function syncQ(q) {
  try { history.replaceState(null, '', `#/search?q=${encodeURIComponent(q || '')}`); } catch (_) { /* file:// 下个别浏览器不允许 replaceState，忽略 */ }
  const si = $('#search-input');
  if (document.activeElement !== si) si.value = q;
}
function renderFiltersPanel(opts) {
  const panel = $('#filters-panel');
  const topTags = tagList().slice(0, 12);
  panel.innerHTML = `
    <div class="filters-row">
      <span class="filters-label">标签</span>
      <div class="filter-chips">
        ${topTags.map(([t, n]) => `<span class="chip ${filters.tags.includes(t) ? 'on' : ''}" data-tag="${esc(t)}">${esc(t)}<span class="n">${n}</span></span>`).join('')}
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
      renderFiltersPanel(opts);
      updateSearchResults(() => $('#search-big').value);
    });
  });
  $('#f-source').addEventListener('input', () => {
    filters.source = $('#f-source').value;
    updateSearchResults(() => $('#search-big').value);
  });
  $('#f-from').addEventListener('change', () => { filters.from = $('#f-from').value; updateSearchResults(() => $('#search-big').value); });
  $('#f-to').addEventListener('change', () => { filters.to = $('#f-to').value; updateSearchResults(() => $('#search-big').value); });
}
function updateSearchResults(getQ) {
  const q = getQ();
  const list = applyFilters(items).filter((it) => matchQuery(it, q));
  $('#search-count').textContent = `找到 ${list.length} 条`;
  $('#search-results').innerHTML = masonryHTML(list,
    `<div class="empty-quote">没有找到与 “${esc(q)}” 相关的文字。</div>`);
}

/* ---------------- 标签页 ---------------- */
function renderTags() {
  const list = tagList();
  app.innerHTML = `<div class="section-title">标签</div>
    <div class="taglist">${list.map(([t, n]) => `
      <div class="tag-row" onclick="location.hash='#/tags/${encodeURIComponent(t)}'">
        <span class="name">${esc(t)}</span><span class="n">${n}</span>
      </div>`).join('')}</div>`;
}
function renderTagDetail(name) {
  const t = decodeURIComponent(name);
  const list = items.filter((it) => (it.tags || []).includes(t)).sort((a, b) => (a.created < b.created ? 1 : -1));
  app.innerHTML = `<div class="context-head"><a class="back" href="#/tags">← 返回</a>
      <span class="t">标签 · ${esc(t)}</span><span class="n">${list.length} 条</span></div>
    ${masonryHTML(list)}`;
}

/* ---------------- 时间页 ---------------- */
function renderTime() {
  const groups = timeGroups();
  app.innerHTML = `<div class="section-title">时间档案</div><div class="timeline">${groups.map((g) => `
    <div class="year-title">${g.year}</div>
    ${g.months.map((m) => `
      <div class="month-row" onclick="location.hash='#/time/${g.year}/${m.mm}'">
        <span class="m">${Number(m.mm)}月</span><span class="c">${m.count}</span>
      </div>`).join('')}`).join('')}</div>`;
}
function renderMonth(year, mm) {
  const ym = `${year}-${mm}`;
  const list = items.filter((it) => it.created.slice(0, 7) === ym).sort((a, b) => (a.created < b.created ? 1 : -1));
  app.innerHTML = `<div class="context-head"><a class="back" href="#/time">← 返回</a>
      <span class="t">${year} · ${Number(mm)}月</span><span class="n">${list.length} 条</span></div>
    ${masonryHTML(list)}`;
}

/* ---------------- 详情页 ---------------- */
function renderDetail(id) {
  const it = items.find((x) => x.id === id);
  if (!it) { app.innerHTML = `<div class="empty"><div class="empty-quote">这条收藏不存在或已删除。</div></div>`; return; }
  const src = it.source ? `${esc(it.source)} · ${fmtDate(it.created)}` : fmtDate(it.created);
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
      <div class="detail-actions">
        <button class="text-btn" id="btn-edit">✎ 编辑</button>
        <button class="text-btn" id="btn-delete">⌫ 删除</button>
      </div>
    </div>`;
  $('#btn-edit').addEventListener('click', () => openModal('edit', it));
  let armed = false, timer = null;
  $('#btn-delete').addEventListener('click', () => {
    if (!armed) {
      armed = true;
      $('#btn-delete').textContent = '确认删除？';
      $('#btn-delete').classList.add('danger');
      timer = setTimeout(() => { armed = false; resetBtn(); }, 3000);
    } else {
      clearTimeout(timer);
      deleteItem(it.id, items.indexOf(it));
    }
  });
  const resetBtn = () => {
    const b = $('#btn-delete');
    if (!b) return;
    b.textContent = '⌫ 删除';
    b.classList.remove('danger');
  };
  const rm = $('#rm-excerpt');
  if (rm) rm.addEventListener('click', () => { it.excerpt = null; saveItems(); toast('已移除摘录'); render(); });
}

function deleteItem(id, idx) {
  const removed = items.splice(idx, 1)[0];
  saveItems();
  toast('已删除 · 撤销', {
    label: '撤销', dur: 5000,
    onUndo: () => { items.splice(Math.min(idx, items.length), 0, removed); saveItems(); toast('已恢复'); render(); }
  });
  location.hash = '#/';
}

/* ---------------- 摘录浮动 ---------------- */
const excerptFloat = $('#excerpt-float');
document.addEventListener('selectionchange', () => {
  const sel = document.getSelection();
  const content = $('#detail-content');
  const ok = content && sel && !sel.isCollapsed && sel.anchorNode && content.contains(sel.anchorNode);
  excerptFloat.hidden = !ok;
});
$('#btn-excerpt-save').addEventListener('click', () => {
  const sel = document.getSelection();
  const it = items.find((x) => x.id === parseRoute().seg[1]);
  if (!it || !sel || sel.isCollapsed) return;
  const txt = sel.toString().trim();
  if (!txt) return;
  it.excerpt = txt.slice(0, 500);
  saveItems();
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
          <li>2. 回到这里，按 <kbd>Ctrl/⌘ + Shift + S</kbd>，或点右上角 <b>＋ 收藏</b></li>
          <li>3. 文字已经帮你填好 —— 按 <kbd>Enter</kbd> 就收藏完成了</li>
        </ol>
        <p class="intro-note">点击任意卡片查看全文 · 顶栏搜索框全文查找 ·「标签」「时间」回看过去的自己收藏了什么。</p>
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
          <input id="m-source" type="text" list="source-list" placeholder="可选：小红书 / @xxx / 朋友聊天…" value="${esc(item ? (item.source || '') : '')}">
          <datalist id="source-list">${[...new Set(items.map((i) => i.source).filter(Boolean))].map((s) => `<option value="${esc(s)}">`).join('')}</datalist>
        </div>
        <div class="row" id="ai-row">
          <span class="lab">AI 推荐</span>
          <div class="ai-chips" id="ai-chips" style="flex:1">
            <button class="recommend-btn" id="btn-recommend">推荐标签</button>
            <span class="chip add">＋</span>
            <input class="tag-inline" placeholder="新标签" style="display:none">
          </div>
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
  // 真实剪贴板预填见 Phase 4（navigator.clipboard.readText）；原型阶段弹窗为空，由用户粘贴/输入
  ed.addEventListener('input', () => autogrow(ed));
  ed.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) e.preventDefault(); });
  const syncFmt = () => {
    document.querySelectorAll('.fmt-btn').forEach((b) => b.classList.toggle('on', document.queryCommandState(b.dataset.cmd)));
  };
  document.querySelectorAll('.fmt-btn').forEach((b) => {
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => { ed.focus(); document.execCommand(b.dataset.cmd, false, null); syncFmt(); });
  });
  ed.addEventListener('keyup', syncFmt);
  ed.addEventListener('mouseup', syncFmt);
  // 编辑时：已有标签以「已选中」chip 预置
  if (isEdit && item && item.tags.length) {
    const host = $('#ai-chips');
    item.tags.forEach((t) => {
      const c = document.createElement('span');
      c.className = 'chip on';
      c.dataset.tag = t;
      c.textContent = t;
      host.insertBefore(c, $('#btn-recommend'));
      bindTagChip(c, t);
    });
  }
  // 手动添加标签（＋ 常驻可用）
  const chipsHost = $('#ai-chips');
  const addChip = chipsHost.querySelector('.chip.add');
  const tagInput = chipsHost.querySelector('.tag-inline');
  addChip.addEventListener('click', () => { tagInput.style.display = 'inline-block'; tagInput.focus(); });
  tagInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && tagInput.value.trim()) {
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
  $('#btn-recommend').addEventListener('click', requestTags);
  $('#btn-cancel').addEventListener('click', closeModal);
  $('#btn-save').addEventListener('click', saveModal);
  $('#overlay').addEventListener('mousedown', (e) => { if (e.target === e.currentTarget) closeModal(); });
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
function autogrow(ta) {
  ta.style.height = 'auto';
  ta.style.height = Math.min(ta.scrollHeight + 2, window.innerHeight * 0.55) + 'px';
}
function requestTags() {
  if (modal.aiRequested) return;
  modal.aiRequested = true;
  const btn = $('#btn-recommend');
  btn.textContent = '…';
  btn.classList.add('loading');
  setTimeout(() => {
    // 模拟 Phase 5 的 /api/ai/suggest-tags 返回
    const text = $('#m-content').textContent || '';
    let pool = AI_POOLS[0];
    if (/写|文字|表达|小说|文笔/.test(text)) pool = AI_POOLS[0];
    else if (/人物|人|命运|人性/.test(text)) pool = AI_POOLS[1];
    else if (/审美|美|生活|黄昏|雨|灯/.test(text)) pool = AI_POOLS[2];
    else if (/故事|小说|游戏/.test(text)) pool = AI_POOLS[3];
    else if (/商业|选择|长期|价值/.test(text)) pool = AI_POOLS[4];
    modal.aiSuggest = pool.slice(0, 3);
    const host = $('#ai-chips');
    const addChip = host.querySelector('.chip.add');
    modal.aiSuggest.forEach((t) => {
      if (modal.aiTags.includes(t)) return; // 已有同名选中芯片则不重复
      const c = document.createElement('span');
      c.className = 'chip';
      c.dataset.tag = t;
      c.textContent = t;
      host.insertBefore(c, addChip);
      bindTagChip(c, t);
    });
    btn.remove(); // 推荐完成，按钮功成身退
  }, 900);
}
function saveModal() {
  const ed = $('#m-content');
  if (!ed.textContent.trim()) { ed.focus(); return; }
  const content = sanitize(ed.innerHTML);
  const tags = modal.aiTags.filter(Boolean);
  const source = $('#m-source').value.trim() || null;
  if (modal.mode === 'edit') {
    Object.assign(modal.item, { content, source, tags, updated: new Date().toISOString() });
    saveItems();
    toast('已保存');
    closeModal();
    render();
  } else {
    items.unshift({
      id: 'u' + Date.now(), content, source, tags,
      excerpt: null, created: new Date().toISOString()
    });
    saveItems();
    toast('已收藏');
    closeModal();
    // 修复：若本来就停在首页，hash 不变不会触发刷新，必须手动重绘
    if (currentRoute.name === 'home') render();
    else location.hash = '#/';
  }
}
function closeModal() {
  modal = null;
  modalRoot.innerHTML = '';
}

/* ---------------- 全局键盘 ---------------- */
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'S' || e.key === 's')) {
    e.preventDefault();
    if (!modal) openModal('create');
    return;
  }
  if (!modal) return;
  if (e.key === 'Escape') {
    if (modal.type === 'intro') closeIntro(); else closeModal();
    return;
  }
  if (e.key === 'Enter' && !e.shiftKey && modal.type === 'capture') {
    const t = e.target;
    if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.id === 'm-content')) {
      e.preventDefault();
      saveModal();
    }
  }
});

/* ---------------- 主题皮肤与全局字体 ---------------- */
function updateSkinPanel() {
  const th = document.documentElement.dataset.theme || 'warm';
  const ft = document.documentElement.dataset.font || 'serif';
  const sz = document.documentElement.dataset.size || 'm';
  document.querySelectorAll('#skin-panel .skin-chip[data-theme]').forEach((c) => c.classList.toggle('on', c.dataset.theme === th));
  document.querySelectorAll('#skin-panel .skin-chip[data-font]').forEach((c) => c.classList.toggle('on', c.dataset.font === ft));
  document.querySelectorAll('#skin-panel .skin-chip[data-size]').forEach((c) => c.classList.toggle('on', c.dataset.size === sz));
}
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  setPref('ma_theme', t);
  updateSkinPanel();
}
function applyFont(f) {
  document.documentElement.dataset.font = f;
  setPref('ma_font', f);
  updateSkinPanel();
}
function applyFontSize(s) {
  document.documentElement.dataset.size = s;
  setPref('ma_fontsize', s);
  updateSkinPanel();
}
$('#btn-skin').addEventListener('click', (e) => {
  e.stopPropagation();
  const p = $('#skin-panel');
  p.hidden = !p.hidden;
  if (!p.hidden) updateSkinPanel();
});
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
    syncQ($('#search-input').value);
    updateSearchResults(() => $('#search-input').value);
  } else {
    goSearch($('#search-input').value);
  }
});
$('#search-input').addEventListener('focus', () => {
  const r = parseRoute();
  if (r.seg[0] !== 'search') goSearch($('#search-input').value);
});

applyTheme(getPref('ma_theme', 'warm'));
applyFont(getPref('ma_font', 'serif'));
applyFontSize(getPref('ma_fontsize', 'm'));
render();
try { if (!localStorage.getItem('ma_intro_seen')) openIntro(); } catch (_) { openIntro(); }
