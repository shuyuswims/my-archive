'use strict';
/* MY ARCHIVE — 单用户本地服务
   零依赖：Node 内置 http + node:sqlite（Node >= 22.5）
   数据：data/archive.db（单文件，可整体备份） */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 5177;
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const DB_PATH = process.env.MY_ARCHIVE_DB || path.join(DATA_DIR, 'archive.db');

/* ---------------- 数据库 ---------------- */
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS items (
    id          TEXT PRIMARY KEY,
    content     TEXT NOT NULL,
    excerpt     TEXT,
    source      TEXT,
    annotations TEXT,                 -- 个人批注 JSON 数组 [{id,text,created_at}]
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_items_created ON items(created_at DESC);

  CREATE TABLE IF NOT EXISTS tags (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS item_tags (
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    tag_id  TEXT NOT NULL REFERENCES tags(id)  ON DELETE CASCADE,
    PRIMARY KEY (item_id, tag_id)
  );

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);
/* 旧库迁移：补 annotations 列 */
{
  const cols = db.prepare('PRAGMA table_info(items)').all().map((c) => c.name);
  if (!cols.includes('annotations')) db.exec('ALTER TABLE items ADD COLUMN annotations TEXT');
}

const localISO = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
const escLike = (s) => s.replace(/[\\%_]/g, (m) => '\\' + m);

/* ------------- 自动备份（本地版无脑保存：每次改动 → 桌面 MY ARCHIVE 备份 一份快照） ------------- */
const BACKUP_NAME = 'MY ARCHIVE 备份';
const BACKUP_KEEP = 30;
function backupDir() {
  const home = os.homedir();
  const cands = [
    path.join(home, 'Desktop'),
    path.join(home, 'OneDrive', 'Desktop'),
    path.join(home, 'Documents'),
    home
  ];
  for (const c of cands) {
    try { if (fs.existsSync(c)) return path.join(c, BACKUP_NAME); } catch (_) {}
  }
  return path.join(DATA_DIR, 'backups');
}
function backupFiles() {
  try {
    const dir = backupDir();
    return fs.existsSync(dir)
      ? fs.readdirSync(dir).filter((f) => /^archive-.*\.db$/.test(f)).sort()
      : [];
  } catch (_) { return []; }
}
function doBackup() {
  try {
    const dir = backupDir();
    fs.mkdirSync(dir, { recursive: true });
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const ts = localISO().replace(/[-:T]/g, '');
    const file = path.join(dir, `archive-${ts}.db`);
    fs.copyFileSync(DB_PATH, file);
    const files = backupFiles();
    while (files.length > BACKUP_KEEP) fs.unlinkSync(path.join(dir, files.shift()));
    db.prepare(`INSERT INTO settings (key, value) VALUES ('last_backup_at', ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(String(Date.now()));
    return file;
  } catch (e) {
    console.error('自动备份失败：', e.message);
    return null;
  }
}
let backupDebounce = null;
function scheduleBackup() {
  clearTimeout(backupDebounce);
  backupDebounce = setTimeout(() => doBackup(), 1500);
}

/* ---------------- 通用查询 ---------------- */
function withTags(rows) {
  if (!rows.length) return rows;
  const ph = rows.map(() => '?').join(',');
  const tagRows = db
    .prepare(`SELECT it.item_id AS itemId, tg.name FROM item_tags it JOIN tags tg ON tg.id = it.tag_id
              WHERE it.item_id IN (${ph}) ORDER BY tg.name`)
    .all(...rows.map((r) => r.id));
  const map = new Map(rows.map((r) => [r.id, []]));
  for (const t of tagRows) map.get(t.itemId).push(t.name);
  const parseAnno = (v) => {
    try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch (_) { return []; }
  };
  return rows.map((r) => ({ ...r, annotations: parseAnno(r.annotations), tags: map.get(r.id) }));
}

function listItems(qs) {
  const where = [];
  const params = [];
  if (qs.q) {
    const like = `%${escLike(qs.q)}%`;
    where.push(`(i.content LIKE ? ESCAPE '\\' OR IFNULL(i.excerpt,'') LIKE ? ESCAPE '\\'
        OR IFNULL(i.source,'') LIKE ? ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM item_tags it JOIN tags tg ON tg.id = it.tag_id
                   WHERE it.item_id = i.id AND tg.name LIKE ? ESCAPE '\\'))`);
    params.push(like, like, like, like);
  }
  if (qs.tag) {
    for (const name of qs.tag.split(',').map((s) => s.trim()).filter(Boolean)) {
      where.push('EXISTS (SELECT 1 FROM item_tags it JOIN tags tg ON tg.id = it.tag_id WHERE it.item_id = i.id AND tg.name = ?)');
      params.push(name);
    }
  }
  if (qs.source) {
    where.push(`IFNULL(i.source,'') LIKE ? ESCAPE '\\'`);
    params.push(`%${escLike(qs.source)}%`);
  }
  if (qs.sourceExact) {
    where.push('i.source = ?');
    params.push(qs.sourceExact);
  }
  if (qs.month) {
    where.push('substr(i.created_at, 1, 7) = ?');
    params.push(qs.month);
  } else {
    if (qs.from) { where.push('substr(i.created_at, 1, 7) >= ?'); params.push(qs.from); }
    if (qs.to) { where.push('substr(i.created_at, 1, 7) <= ?'); params.push(qs.to); }
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(Number(qs.limit) || 60, 500);
  const page = Math.max(Number(qs.page) || 1, 1);
  const offset = (page - 1) * limit;

  const total = db.prepare(`SELECT COUNT(*) AS n FROM items i ${whereSql}`).get(...params).n;
  const rows = db
    .prepare(`SELECT i.* FROM items i ${whereSql} ORDER BY i.created_at DESC, i.id DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset);
  const list = withTags(rows);
  // 按收藏时间升序的全局序号（最早收藏 = 1），分页下也稳定
  const rankStmt = db.prepare('SELECT COUNT(*) AS c FROM items WHERE created_at < ? OR (created_at = ? AND id < ?)');
  for (const it of list) it.rank = rankStmt.get(it.created_at, it.created_at, it.id).c + 1;
  return { items: list, total, page, limit };
}

function getItem(id) {
  const row = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
  if (!row) return null;
  return withTags([row])[0];
}

function linkTags(itemId, names) {
  const clean = [...new Set(names.map((t) => String(t).trim()).filter((t) => t && t.length <= 40))];
  for (const name of clean) {
    let tag = db.prepare('SELECT id FROM tags WHERE name = ? COLLATE NOCASE').get(name);
    if (!tag) {
      tag = { id: crypto.randomUUID() };
      db.prepare('INSERT INTO tags (id, name, created_at) VALUES (?, ?, ?)').run(tag.id, name, localISO());
    }
    db.prepare('INSERT OR IGNORE INTO item_tags (item_id, tag_id) VALUES (?, ?)').run(itemId, tag.id);
  }
}

function readSettings() {
  const defaults = { theme: 'warm', font: 'serif', fontsize: 'm', aiBase: 'https://api.deepseek.com', aiKey: '', aiModel: 'deepseek-chat', removed_sources: '', removed_tags: '' };
  for (const row of db.prepare('SELECT key, value FROM settings').all()) defaults[row.key] = row.value;
  const files = backupFiles();
  defaults.backup_dir = backupDir();
  defaults.backup_count = files.length;
  defaults.backup_latest = files.length ? files[files.length - 1] : '';
  defaults.backup_enabled = '1';
  return defaults;
}

/* ---------------- HTTP ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2'
};

function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 4 * 1024 * 1024) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(new Error('JSON 解析失败')); }
    });
    req.on('error', reject);
  });
}

async function handleApi(req, res, pathname, qs) {
  const seg = pathname.replace(/^\/api\//, '').split('/').filter(Boolean);
  const method = req.method;

  /* 收藏列表 */
  /* 批量删除（先于 /items/:id 匹配） */
  if (method === 'POST' && seg.length === 2 && seg[0] === 'items' && seg[1] === 'batch-delete') {
    const body = await readBody(req);
    if (!Array.isArray(body.ids) || !body.ids.length) return sendJson(res, 400, { error: 'ids 不能为空' });
    const stmt = db.prepare('DELETE FROM items WHERE id = ?');
    let n = 0;
    db.exec('BEGIN');
    try { for (const id of body.ids) n += stmt.run(String(id)).changes; db.exec('COMMIT'); }
    catch (e) { db.exec('ROLLBACK'); throw e; }
    if (n) scheduleBackup();
    return sendJson(res, 200, { deleted: n });
  }
  if (method === 'GET' && seg.length === 1 && seg[0] === 'items') {
    return sendJson(res, 200, listItems(qs));
  }
  if (method === 'POST' && seg.length === 1 && seg[0] === 'items') {
    const b = await readBody(req);
    const content = String(b.content ?? '').trim();
    if (!content) return sendJson(res, 400, { error: 'content 不能为空' });
    const id = crypto.randomUUID();
    const now = localISO();
    const createdAt = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(String(b.created_at || '')) ? String(b.created_at) : now;
    db.exec('BEGIN');
    try {
      db.prepare('INSERT INTO items (id, content, excerpt, source, annotations, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
        .run(id, content, b.excerpt ? String(b.excerpt) : null, b.source ? String(b.source).trim() : null,
          JSON.stringify(Array.isArray(b.annotations) ? b.annotations : []), createdAt, now);
      if (Array.isArray(b.tags)) linkTags(id, b.tags);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    scheduleBackup();
    return sendJson(res, 201, getItem(id));
  }

  /* /api/items/:id */
  if (seg.length === 2 && seg[0] === 'items') {
    const id = String(seg[1]);
    if (method === 'GET') {
      const it = getItem(id);
      return it ? sendJson(res, 200, it) : sendJson(res, 404, { error: '未找到' });
    }
    if (method === 'PUT') {
      const b = await readBody(req);
      const it = getItem(id);
      if (!it) return sendJson(res, 404, { error: '未找到' });
      const content = b.content !== undefined ? String(b.content) : it.content;
      if (!String(content).trim()) return sendJson(res, 400, { error: 'content 不能为空' });
      db.exec('BEGIN');
      try {
        db.prepare('UPDATE items SET content = ?, excerpt = ?, source = ?, annotations = COALESCE(?, annotations), updated_at = ? WHERE id = ?')
          .run(content,
            b.excerpt !== undefined ? (b.excerpt ? String(b.excerpt) : null) : it.excerpt,
            b.source !== undefined ? (b.source ? String(b.source).trim() : null) : it.source,
            b.annotations !== undefined ? JSON.stringify(Array.isArray(b.annotations) ? b.annotations : []) : null,
            localISO(), id);
        if (b.tags !== undefined) {
          db.prepare('DELETE FROM item_tags WHERE item_id = ?').run(id);
          if (Array.isArray(b.tags)) linkTags(id, b.tags);
        }
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      scheduleBackup();
      return sendJson(res, 200, getItem(id));
    }
    if (method === 'DELETE') {
      const r = db.prepare('DELETE FROM items WHERE id = ?').run(id);
      if (r.changes) scheduleBackup();
      return r.changes ? sendJson(res, 200, { deleted: true }) : sendJson(res, 404, { error: '未找到' });
    }
  }

  /* 导出全部为 JSON */
  if (method === 'GET' && seg.length === 1 && seg[0] === 'export') {
    const list = db.prepare('SELECT * FROM items ORDER BY created_at DESC, id DESC').all();
    const payload = {
      app: 'my-archive',
      version: '1.0.0',
      exported_at: localISO(),
      settings: readSettings(),
      items: withTags(list)
    };
    const fname = `my-archive-${localISO().slice(0, 10)}.json`;
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="${fname}"`,
      'Cache-Control': 'no-cache'
    });
    return res.end(JSON.stringify(payload, null, 2));
  }
  /* 导入（按 id 合并/覆盖） */
  if (method === 'POST' && seg.length === 1 && seg[0] === 'import') {
    const b = await readBody(req);
    const list = Array.isArray(b.items) ? b.items : [];
    let n = 0;
    db.exec('BEGIN');
    try {
      for (const it of list) {
        if (!it || typeof it.content !== 'string' || !it.content.trim()) continue;
        const id = String(it.id || crypto.randomUUID());
        const now = localISO();
        const created = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(String(it.created_at || '')) ? String(it.created_at) : now;
        db.prepare(`INSERT INTO items (id, content, excerpt, source, annotations, created_at, updated_at) VALUES (?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET content=excluded.content, excerpt=excluded.excerpt, source=excluded.source,
            annotations=excluded.annotations, updated_at=excluded.updated_at`)
          .run(id, String(it.content), it.excerpt ? String(it.excerpt) : null, it.source ? String(it.source).trim() : null,
            JSON.stringify(Array.isArray(it.annotations) ? it.annotations : []), created, now);
        db.prepare('DELETE FROM item_tags WHERE item_id = ?').run(id);
        if (Array.isArray(it.tags)) linkTags(id, it.tags);
        n++;
      }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    if (n) scheduleBackup();
    return sendJson(res, 200, { imported: n });
  }
  /* 立即备份 */
  if (method === 'POST' && seg.length === 1 && seg[0] === 'backup') {
    const file = doBackup();
    return file ? sendJson(res, 200, { ok: true, file: path.basename(file), dir: backupDir() })
                : sendJson(res, 500, { error: '备份失败' });
  }
  /* 标签 / 时间线 / 设置 */
  if (method === 'GET' && seg.length === 1 && seg[0] === 'tags') {
    const rows = db.prepare(
      'SELECT tg.name, COUNT(it.item_id) AS count FROM tags tg LEFT JOIN item_tags it ON it.tag_id = tg.id GROUP BY tg.id HAVING count > 0 ORDER BY count DESC, tg.name'
    ).all();
    return sendJson(res, 200, rows);
  }
  /* 来源统计（分类页用） */
  if (method === 'GET' && seg.length === 1 && seg[0] === 'sources') {
    const rows = db.prepare(
      "SELECT source AS name, COUNT(*) AS count FROM items WHERE source IS NOT NULL AND trim(source) != '' GROUP BY source ORDER BY count DESC, source"
    ).all();
    return sendJson(res, 200, rows);
  }
  if (method === 'GET' && seg.length === 1 && seg[0] === 'timeline') {
    const rows = db.prepare(
      "SELECT substr(created_at,1,4) AS year, substr(created_at,6,2) AS month, COUNT(*) AS count FROM items GROUP BY year, month ORDER BY year DESC, month DESC"
    ).all();
    return sendJson(res, 200, rows);
  }
  if (seg.length === 1 && seg[0] === 'settings') {
    if (method === 'GET') return sendJson(res, 200, readSettings());
    if (method === 'PUT') {
      const b = await readBody(req);
      const keys = ['theme', 'font', 'fontsize', 'aiBase', 'aiKey', 'aiModel', 'removed_sources', 'removed_tags'];
      db.exec('BEGIN');
      try {
        for (const k of keys) {
          if (b[k] !== undefined && typeof b[k] === 'string') {
            db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, b[k]);
          }
        }
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      return sendJson(res, 200, readSettings());
    }
  }
  /* AI 推荐标签（Phase 5） */
  if (method === 'POST' && seg.length === 2 && seg[0] === 'ai' && seg[1] === 'suggest-tags') {
    const b = await readBody(req);
    const content = String(b.content || '').trim();
    if (content.length < 10) return sendJson(res, 400, { error: '文字太短，多写一点再推荐' });
    const st = readSettings();
    if (!st.aiKey) return sendJson(res, 400, { error: '尚未配置 AI：点右上角「Aa」填写 API Key' });
    const base = String(st.aiBase || 'https://api.deepseek.com').replace(/\/+$/, '');
    const model = st.aiModel || 'deepseek-chat';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
      const r = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${st.aiKey}` },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: '你是标签推荐助手。为下面这段文字推荐 3-5 个中文短标签，每个标签不超过 6 个字。只输出 JSON 数组，例如 ["写作","人性"]，不要输出任何其它内容。' },
            { role: 'user', content: content.slice(0, 4000) }
          ],
          temperature: 0.3,
          max_tokens: 200
        }),
        signal: ctrl.signal
      });
      if (!r.ok) return sendJson(res, 502, { error: `AI 服务返回 ${r.status}` });
      const j = await r.json();
      const text = String(j?.choices?.[0]?.message?.content || '');
      const m = text.match(/\[[\s\S]*\]/);
      let tags = [];
      if (m) { try { tags = JSON.parse(m[0]); } catch (_) {} }
      tags = tags.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim().slice(0, 20)).slice(0, 6);
      return sendJson(res, 200, { tags });
    } catch (e) {
      return sendJson(res, 502, { error: 'AI 调用失败：' + (e.name === 'AbortError' ? '超时' : String(e.message || e)) });
    } finally {
      clearTimeout(timer);
    }
  }
  return sendJson(res, 404, { error: '未知接口' });
}

function serveStatic(res, urlPath) {
  let p = decodeURIComponent(urlPath.split('?')[0]);
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403).end('Forbidden'); return; }
  fs.readFile(file, (err, buf) => {
    if (err) {
      // hash 路由：未知路径回退到 index.html
      fs.readFile(path.join(PUBLIC, 'index.html'), (e2, html) => {
        if (e2) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not Found'); return; }
        res.writeHead(200, { 'Content-Type': MIME['.html'] }).end(html);
      });
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const pathname = u.pathname;
  try {
    if (pathname.startsWith('/api/')) return await handleApi(req, res, pathname, Object.fromEntries(u.searchParams));
    return serveStatic(res, pathname);
  } catch (e) {
    return sendJson(res, 500, { error: String(e.message || e) });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  doBackup(); // 启动即保存一份备份
  console.log('┌──────────────────────────────────────────────┐');
  console.log('│  MY ARCHIVE · Collect what is worth keeping. │');
  console.log(`│  已启动  http://127.0.0.1:${PORT}  （仅本机可访问）  │`);
  console.log(`│  数据库  ${DB_PATH}          │`);
  console.log('│  关闭窗口即停；数据保存在 data/archive.db     │');
  console.log('└──────────────────────────────────────────────┘');
  if (process.platform === 'win32' && !process.env.MA_NO_OPEN) {
    require('node:child_process').exec(`start "" http://127.0.0.1:${PORT}`);
  }
});
