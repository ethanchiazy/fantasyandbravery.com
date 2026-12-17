// The database (Cloudflare D1, binding DB). The Worker makes its own tables on first use.
//
// chapters: one row per chapter. `title`/`body` are the working draft; `pub_title`/`pub_body` are what readers
//           see (copied on Publish). A chapter is live when pub_body is set and hidden = 0.
// saves:    the private writing history: a full copy of the chapter at that moment, with a SHA-256 fingerprint.
//           Never changed or deleted by the site.
// logins:   failed password tries, for the login limit.

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS chapters (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     num INTEGER NOT NULL,
     title TEXT NOT NULL DEFAULT '',
     body TEXT NOT NULL DEFAULT '',
     version INTEGER NOT NULL DEFAULT 1,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     pub_title TEXT,
     pub_body TEXT,
     published_at TEXT,
     pub_updated_at TEXT,
     hidden INTEGER NOT NULL DEFAULT 0,
     updated_by TEXT NOT NULL DEFAULT 'web'
   )`,
  `CREATE TABLE IF NOT EXISTS saves (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     chapter_id INTEGER NOT NULL,
     at TEXT NOT NULL,
     version INTEGER NOT NULL,
     kind TEXT NOT NULL,
     source TEXT NOT NULL,
     words INTEGER NOT NULL,
     sha256 TEXT NOT NULL,
     title TEXT NOT NULL,
     body TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS saves_by_chapter ON saves (chapter_id, at)`,
  `CREATE TABLE IF NOT EXISTS logins (ip TEXT NOT NULL, at INTEGER NOT NULL)`,
];

// Added after the first version: tried one by one, and "already there" is fine.
const LATER = [
  `ALTER TABLE saves ADD COLUMN received_at TEXT`, // copies from the Palma: when the site got them (at = when written)
  `ALTER TABLE saves ADD COLUMN copy_key TEXT`, // the Palma's name for a copy, so a copy sent twice is kept once
  `CREATE UNIQUE INDEX IF NOT EXISTS saves_by_copy_key ON saves (copy_key)`,
  `ALTER TABLE chapters ADD COLUMN client_key TEXT`, // the Palma's name for a chapter it started, so it's made once
  `CREATE UNIQUE INDEX IF NOT EXISTS chapters_by_client_key ON chapters (client_key)`,
];

let ready = null;

/** The database, with its tables in place. */
export async function db(env) {
  if (!env.DB) throw new Error("No database: the D1 binding DB is missing");
  if (!ready) {
    ready = (async () => {
      await env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)));
      for (const s of LATER) {
        try {
          await env.DB.prepare(s).run();
        } catch (e) {
          if (!/duplicate column|already exists/i.test(String(e && e.message))) throw e;
        }
      }
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  await ready;
  return env.DB;
}

/** For tests: forget that the tables were made (a new database). */
export function resetForTests() {
  ready = null;
}

export const now = () => new Date().toISOString();

export function words(text) {
  const m = String(text || "").match(/\S+/g);
  return m ? m.length : 0;
}

export async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** draft | published | changed (live, with newer words in the draft) */
export function status(c) {
  if (c.pub_body == null || c.hidden) return "draft";
  return c.pub_title === c.title && c.pub_body === c.body ? "published" : "changed";
}

// ---- readers

export async function published(env) {
  const d = await db(env);
  const { results } = await d
    .prepare(
      `SELECT num, pub_title AS title, published_at, pub_updated_at FROM chapters
       WHERE pub_body IS NOT NULL AND hidden = 0 ORDER BY num`,
    )
    .all();
  return results || [];
}

export async function publishedChapter(env, num) {
  const d = await db(env);
  return d
    .prepare(
      `SELECT num, pub_title AS title, pub_body AS body, published_at, pub_updated_at FROM chapters
       WHERE num = ? AND pub_body IS NOT NULL AND hidden = 0`,
    )
    .bind(num)
    .first();
}

/** True when a chapter is being written after the last live one (shown on the contents page as "Being written"). */
export async function writingNext(env) {
  const d = await db(env);
  const row = await d
    .prepare(
      `SELECT COUNT(*) AS n FROM chapters
       WHERE (pub_body IS NULL OR hidden = 1)
         AND num > COALESCE((SELECT MAX(num) FROM chapters WHERE pub_body IS NOT NULL AND hidden = 0), 0)`,
    )
    .first();
  return !!(row && row.n);
}

// ---- the writer

export async function list(env) {
  const d = await db(env);
  const { results } = await d
    .prepare(
      `SELECT id, num, title, body, version, updated_at, pub_title, pub_body, published_at, pub_updated_at, hidden
       FROM chapters ORDER BY num`,
    )
    .all();
  return (results || []).map((c) => ({
    id: c.id,
    num: c.num,
    title: c.title,
    words: words(c.body),
    version: c.version,
    status: status(c),
    updated_at: c.updated_at,
    published_at: c.published_at,
  }));
}

export async function get(env, id) {
  const d = await db(env);
  return d.prepare(`SELECT * FROM chapters WHERE id = ?`).bind(id).first();
}

export function view(c) {
  return {
    id: c.id,
    num: c.num,
    title: c.title,
    body: c.body,
    version: c.version,
    status: status(c),
    words: words(c.body),
    updated_at: c.updated_at,
    published_at: c.published_at,
    pub_updated_at: c.pub_updated_at,
  };
}

async function addSave(d, c, kind, source, at) {
  // c can be a chapter row or {id, version, title, body}
  await d
    .prepare(
      `INSERT INTO saves (chapter_id, at, version, kind, source, words, sha256, title, body)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(c.id, at, c.version, kind, source, words(c.body), await sha256(c.title + "\n\n" + c.body), c.title, c.body)
    .run();
}

export async function create(env, title, source, clientKey) {
  const d = await db(env);
  if (clientKey) {
    const had = await d.prepare(`SELECT * FROM chapters WHERE client_key = ?`).bind(clientKey).first();
    if (had) return had;
  }
  const t = now();
  const top = await d.prepare(`SELECT COALESCE(MAX(num), 0) AS n FROM chapters`).first();
  const num = (top ? top.n : 0) + 1;
  const r = await d
    .prepare(
      `INSERT INTO chapters (num, title, body, version, created_at, updated_at, updated_by, client_key) VALUES (?, ?, '', 1, ?, ?, ?, ?)`,
    )
    .bind(num, title, t, t, source, clientKey || null)
    .run();
  const c = await get(env, r.meta.last_row_id);
  await addSave(d, c, "new", source, t);
  return c;
}

/**
 * Saves the draft. `version` must be the version the writer last had, so a save made elsewhere (the Palma, another
 * tab) isn't silently overwritten: then { conflict: current } comes back. A history copy is kept for every manual
 * save, and for automatic saves at most once a minute.
 */
export async function save(env, id, { title, body, version, kind, source, gapMs, keepCurrent }) {
  const d = await db(env);
  const c = await get(env, id);
  if (!c) return { missing: true };
  if (version !== c.version) return { conflict: c };
  const t = now();
  // About to replace words saved somewhere else (after a "saved somewhere else" choice): keep them in the history first.
  if (keepCurrent) {
    const h = await sha256(c.title + "\n\n" + c.body);
    const had = await d.prepare(`SELECT 1 AS x FROM saves WHERE chapter_id = ? AND sha256 = ? LIMIT 1`).bind(id, h).first();
    if (!had) await addSave(d, c, "auto", c.updated_by || "web", c.updated_at);
  }
  const r = await d
    .prepare(
      `UPDATE chapters SET title = ?, body = ?, version = version + 1, updated_at = ?, updated_by = ? WHERE id = ? AND version = ?`,
    )
    .bind(title, body, t, source, id, version)
    .run();
  if (!r.meta.changes) return { conflict: await get(env, id) };
  const fresh = await get(env, id);
  // "sync": the Palma sends its own dated copies (addCopies), so none is kept here
  let kept = kind === "save";
  if (!kept && kind !== "sync") {
    const last = await d.prepare(`SELECT MAX(at) AS at FROM saves WHERE chapter_id = ?`).bind(id).first();
    kept = !last || !last.at || Date.parse(t) - Date.parse(last.at) >= gapMs;
  }
  if (kept) await addSave(d, fresh, kind === "save" ? "save" : "auto", source, t);
  return { chapter: fresh, kept };
}

/**
 * Copies written on the Palma, with the time each was written (Palma clock) and the time the site got them.
 * Each has the Palma's key, so a copy sent twice is kept once. Returns how many were new.
 */
export async function addCopies(env, id, copies, source) {
  const d = await db(env);
  const c = await get(env, id);
  if (!c) return null;
  const got = now();
  let added = 0;
  for (const k of copies) {
    const r = await d
      .prepare(
        `INSERT OR IGNORE INTO saves (chapter_id, at, version, kind, source, words, sha256, title, body, received_at, copy_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, k.at, c.version, k.kind, source, words(k.body), await sha256(k.title + "\n\n" + k.body), k.title, k.body, got, k.key)
      .run();
    added += r.meta.changes || 0;
  }
  return { added };
}

/** Keeps words in the history without changing the chapter (words set aside after "use the other copy"). */
export async function setAside(env, id, { title, body, source }) {
  const d = await db(env);
  const c = await get(env, id);
  if (!c) return null;
  await addSave(d, { id: c.id, version: c.version, title, body }, "aside", source, now());
  return c;
}

export async function publish(env, id, source) {
  const d = await db(env);
  const c = await get(env, id);
  if (!c) return null;
  const t = now();
  await d
    .prepare(
      `UPDATE chapters SET pub_title = title, pub_body = body, hidden = 0,
         published_at = COALESCE(published_at, ?), pub_updated_at = ? WHERE id = ?`,
    )
    .bind(t, t, id)
    .run();
  const fresh = await get(env, id);
  await addSave(d, fresh, "publish", source, t);
  return fresh;
}

export async function unpublish(env, id, source) {
  const d = await db(env);
  const c = await get(env, id);
  if (!c) return null;
  await d.prepare(`UPDATE chapters SET hidden = 1 WHERE id = ?`).bind(id).run();
  const fresh = await get(env, id);
  await addSave(d, fresh, "unpublish", source, now());
  return fresh;
}

export async function history(env, id) {
  const d = await db(env);
  const { results } = await d
    .prepare(
      `SELECT id, at, version, kind, source, words, sha256, received_at FROM saves WHERE chapter_id = ? ORDER BY at DESC, id DESC LIMIT 2000`,
    )
    .bind(id)
    .all();
  const all = await d
    .prepare(`SELECT COUNT(*) AS n, MIN(at) AS first, MAX(at) AS last FROM saves WHERE chapter_id = ?`)
    .bind(id)
    .first();
  return { count: all ? all.n : 0, first: all && all.first, last: all && all.last, saves: results || [] };
}

export async function oldCopy(env, saveId) {
  const d = await db(env);
  return d.prepare(`SELECT * FROM saves WHERE id = ?`).bind(saveId).first();
}

/** Everything, for a backup download. */
export async function everything(env) {
  const d = await db(env);
  const chapters = (await d.prepare(`SELECT * FROM chapters ORDER BY num`).all()).results || [];
  const saves = (await d.prepare(`SELECT * FROM saves ORDER BY chapter_id, at, id`).all()).results || [];
  return { exported_at: now(), chapters, saves };
}

// ---- the login limit

export async function loginTries(env, ip, windowMs) {
  const d = await db(env);
  const since = Date.now() - windowMs;
  await d.prepare(`DELETE FROM logins WHERE at < ?`).bind(since).run();
  const r = await d.prepare(`SELECT COUNT(*) AS n FROM logins WHERE ip = ? AND at >= ?`).bind(ip, since).first();
  return r ? r.n : 0;
}

export async function loginFailed(env, ip) {
  const d = await db(env);
  await d.prepare(`INSERT INTO logins (ip, at) VALUES (?, ?)`).bind(ip, Date.now()).run();
}

export async function loginCleared(env, ip) {
  const d = await db(env);
  await d.prepare(`DELETE FROM logins WHERE ip = ?`).bind(ip).run();
}
