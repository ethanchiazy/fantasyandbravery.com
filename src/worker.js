// Fantasy and Bravery (fantasyandbravery.com): one Cloudflare Worker.
//
//   Readers   GET /                 contents (published chapters only)
//             GET /chapter/<n>      a published chapter
//   Writer    /write/               the writing page (static files in public/write/)
//             /api/...              needs the password (WRITER_PASSWORD secret); see API below
//
// Drafts stay private until Publish. Every save is kept in the private writing history (store.js).

import * as store from "./store.js";
import * as auth from "./auth.js";
import * as reader from "./reader.js";

const HISTORY_GAP_MS = 60_000; // automatic saves: a history copy at most once a minute (manual saves always)
const LOGIN_LIMIT = 8; // wrong passwords allowed per address per window
const LOGIN_WINDOW_MS = 15 * 60_000;
const MAX_TITLE = 200;
const MAX_BODY = 1_000_000; // characters per chapter
const SOURCES = ["web", "palma"];

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (e) {
      console.error("error", e && e.stack ? e.stack : e);
      return plain("Something went wrong. Please try again.", 500);
    }
  },
};

function site(env) {
  return {
    title: env.SITE_TITLE || "Fantasy and Bravery",
    author: env.SITE_AUTHOR || "Ethan",
    domain: env.SITE_DOMAIN || "fantasyandbravery.com",
    blurb: env.SITE_BLURB || "",
  };
}

async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (url.hostname.startsWith("www.")) {
    url.hostname = url.hostname.slice(4);
    return Response.redirect(url.toString(), 301);
  }
  if (path.startsWith("/api/")) return api(request, env, path.slice(5));
  if (request.method !== "GET" && request.method !== "HEAD") return plain("Method not allowed", 405);

  if (path === "/") {
    const s = site(env);
    const [chapters, next] = await Promise.all([store.published(env), store.writingNext(env)]);
    return page(reader.contents(s, chapters, next), 200);
  }
  const m = path.match(/^\/chapter\/(\d{1,5})\/?$/);
  if (m) {
    const s = site(env);
    const num = Number(m[1]);
    const all = await store.published(env);
    const i = all.findIndex((c) => c.num === num);
    const c = i >= 0 ? await store.publishedChapter(env, num) : null;
    if (!c) return page(reader.notFound(s), 404);
    const nonce = b64(crypto.getRandomValues(new Uint8Array(16)));
    return page(reader.chapter(s, c, all[i - 1], all[i + 1], all.length, nonce), 200, nonce);
  }
  if (path === "/robots.txt") {
    return plain("User-agent: *\nDisallow: /write/\nDisallow: /api/\n", 200, { "Cache-Control": "public, max-age=3600" });
  }
  if (path === "/write") return Response.redirect(new URL("/write/", url).toString(), 301);
  if (env.ASSETS) {
    const r = await env.ASSETS.fetch(request);
    if (r.status !== 404) return r;
  }
  return page(reader.notFound(site(env)), 404);
}

// ------------------------------------------------------------------ API
//
//   POST /api/login                 {password}            -> {token} (and a cookie)
//   POST /api/logout
//   GET  /api/me                                          -> {ok}
//   GET  /api/chapters                                    -> [{id, num, title, words, version, status, ...}]
//   POST /api/chapters              {title?, source?}     -> chapter
//   GET  /api/chapters/<id>                               -> chapter with body
//   PUT  /api/chapters/<id>         {title, body, version, kind: "auto"|"save", source, keepCurrent?}
//                                   -> chapter, or 409 {conflict: chapter} if it was saved elsewhere since
//                                   (keepCurrent: keep the words being replaced in the history first)
//   POST /api/chapters/<id>/aside   {title, body, source}  keeps words in the history only (chapter unchanged)
//   POST /api/chapters/<id>/publish {source?}             -> chapter (readers see it now)
//   POST /api/chapters/<id>/unpublish {source?}           -> chapter (taken down; history kept)
//   GET  /api/chapters/<id>/history                       -> {count, first, last, saves: [...]} (no text)
//   GET  /api/saves/<id>                                  -> one old copy, with its text
//   GET  /api/export                                      -> everything, as a JSON file (backup)
//
// A browser sends JSON (Content-Type: application/json), which other sites can't make it do; the cookie is
// SameSite=Strict too. The Palma app sends "Authorization: Bearer <token>".

async function api(request, env, rest) {
  const method = request.method;
  if (!auth.enabled(env)) return json({ error: "Writing is switched off: the WRITER_PASSWORD secret isn't set." }, 503);
  if (method !== "GET" && method !== "HEAD") {
    const ct = request.headers.get("Content-Type") || "";
    if (!ct.toLowerCase().startsWith("application/json")) return json({ error: "Send JSON." }, 415);
  }

  if (rest === "login" && method === "POST") return login(request, env);
  if (rest === "logout" && method === "POST") {
    return json({ ok: true }, 200, { "Set-Cookie": auth.clearCookie() });
  }

  if (!(await auth.tokenOk(env, auth.tokenFrom(request)))) return json({ error: "Please log in." }, 401);

  if (rest === "me" && method === "GET") return json({ ok: true, site: site(env) });

  if (rest === "chapters") {
    if (method === "GET") return json(await store.list(env));
    if (method === "POST") {
      const b = await body(request);
      const c = await store.create(env, clip(b.title, MAX_TITLE), source(b));
      return json(store.view(c), 201);
    }
  }

  if (rest === "export" && method === "GET") {
    const day = new Date().toISOString().slice(0, 10);
    return json(await store.everything(env), 200, {
      "Content-Disposition": `attachment; filename="fantasyandbravery backup ${day}.json"`,
    });
  }

  let m = rest.match(/^saves\/(\d{1,12})$/);
  if (m && method === "GET") {
    const s = await store.oldCopy(env, Number(m[1]));
    return s ? json(s) : json({ error: "No such copy." }, 404);
  }

  m = rest.match(/^chapters\/(\d{1,12})(?:\/(publish|unpublish|history|aside))?$/);
  if (m) {
    const id = Number(m[1]);
    const action = m[2];
    if (!action && method === "GET") {
      const c = await store.get(env, id);
      return c ? json(store.view(c)) : json({ error: "No such chapter." }, 404);
    }
    if (!action && method === "PUT") {
      const b = await body(request);
      if (typeof b.body !== "string" || typeof b.title !== "string" || !Number.isInteger(b.version))
        return json({ error: "Send title, body and version." }, 400);
      if (b.body.length > MAX_BODY) return json({ error: "This chapter is too long to save in one piece." }, 413);
      const r = await store.save(env, id, {
        title: clip(b.title, MAX_TITLE),
        body: b.body.replace(/\r\n?/g, "\n"),
        version: b.version,
        kind: b.kind === "save" ? "save" : "auto",
        source: source(b),
        gapMs: HISTORY_GAP_MS,
        keepCurrent: b.keepCurrent === true,
      });
      if (r.missing) return json({ error: "No such chapter." }, 404);
      if (r.conflict) return json({ error: "Saved elsewhere since.", conflict: store.view(r.conflict) }, 409);
      return json({ ...store.view(r.chapter), kept: r.kept });
    }
    if (action === "publish" && method === "POST") {
      const b = await body(request);
      const c = await store.publish(env, id, source(b));
      return c ? json(store.view(c)) : json({ error: "No such chapter." }, 404);
    }
    if (action === "unpublish" && method === "POST") {
      const b = await body(request);
      const c = await store.unpublish(env, id, source(b));
      return c ? json(store.view(c)) : json({ error: "No such chapter." }, 404);
    }
    if (action === "aside" && method === "POST") {
      const b = await body(request);
      if (typeof b.body !== "string" || b.body.length > MAX_BODY) return json({ error: "Send the words." }, 400);
      const c = await store.setAside(env, id, { title: clip(b.title, MAX_TITLE), body: b.body.replace(/\r\n?/g, "\n"), source: source(b) });
      return c ? json({ ok: true }) : json({ error: "No such chapter." }, 404);
    }
    if (action === "history" && method === "GET") {
      const c = await store.get(env, id);
      return c ? json(await store.history(env, id)) : json({ error: "No such chapter." }, 404);
    }
  }
  return json({ error: "Not found." }, 404);
}

async function login(request, env) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  if ((await store.loginTries(env, ip, LOGIN_WINDOW_MS)) >= LOGIN_LIMIT)
    return json({ error: "Too many tries. Wait 15 minutes, then try again." }, 429);
  const b = await body(request);
  if (!(await auth.passwordOk(env, b.password))) {
    await store.loginFailed(env, ip);
    return json({ error: "Wrong password." }, 401);
  }
  await store.loginCleared(env, ip);
  const token = await auth.makeToken(env);
  return json({ ok: true, token }, 200, { "Set-Cookie": auth.cookie(token) });
}

// ------------------------------------------------------------------ helpers

async function body(request) {
  try {
    const b = await request.json();
    return b && typeof b === "object" ? b : {};
  } catch {
    return {};
  }
}

const clip = (v, n) => String(v ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, n);
const source = (b) => (SOURCES.includes(b.source) ? b.source : "web");

function b64(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

const SECURITY = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "interest-cohort=()",
};

function page(html, status, nonce) {
  return new Response(html, {
    status,
    headers: {
      ...SECURITY,
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": status === 200 ? "public, max-age=60" : "no-store",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" +
        (nonce ? `; script-src 'nonce-${nonce}'` : ""),
    },
  });
}

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...SECURITY, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra },
  });
}

function plain(text, status, extra = {}) {
  return new Response(text, {
    status,
    headers: { ...SECURITY, "Content-Type": "text/plain; charset=utf-8", ...extra },
  });
}
