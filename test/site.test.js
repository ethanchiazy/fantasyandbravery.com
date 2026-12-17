import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.js";
import * as store from "../src/store.js";
import { fakeD1 } from "./fake-d1.js";

const PASSWORD = "brave-and-true-42";
const BASE = "https://fantasyandbravery.com";

function freshEnv(extra = {}) {
  store.resetForTests();
  return {
    DB: fakeD1(),
    WRITER_PASSWORD: PASSWORD,
    SITE_TITLE: "Fantasy and Bravery",
    SITE_AUTHOR: "Ethan",
    ASSETS: { fetch: async () => new Response("asset", { status: 404 }) },
    ...extra,
  };
}

function call(env, method, path, { body, token, cookie, ip = "1.2.3.4", type } = {}) {
  const headers = { "CF-Connecting-IP": ip };
  if (body !== undefined) headers["Content-Type"] = type || "application/json";
  if (token) headers.Authorization = "Bearer " + token;
  if (cookie) headers.Cookie = cookie;
  return worker.fetch(
    new Request(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
    env,
  );
}

async function login(env) {
  const r = await call(env, "POST", "/api/login", { body: { password: PASSWORD } });
  assert.equal(r.status, 200);
  return (await r.json()).token;
}

test("readers see nothing until a chapter is published", async () => {
  const env = freshEnv();
  const t = await login(env);
  const c = await (await call(env, "POST", "/api/chapters", { token: t, body: { title: "The Gate" } })).json();
  const s = await call(env, "PUT", `/api/chapters/${c.id}`, {
    token: t,
    body: { title: "The Gate", body: "A secret first line.", version: c.version, kind: "save" },
  });
  assert.equal(s.status, 200);

  let home = await (await call(env, "GET", "/")).text();
  assert.ok(!home.includes("The Gate"), "draft title must not show");
  assert.ok(home.includes("Being written"));
  assert.equal((await call(env, "GET", "/chapter/1")).status, 404);

  const p = await call(env, "POST", `/api/chapters/${c.id}/publish`, { token: t, body: {} });
  assert.equal((await p.json()).status, "published");
  home = await (await call(env, "GET", "/")).text();
  assert.ok(home.includes("The Gate"));
  const ch = await call(env, "GET", "/chapter/1");
  assert.equal(ch.status, 200);
  const html = await ch.text();
  assert.ok(html.includes("A secret first line."));
  const csp = ch.headers.get("Content-Security-Policy");
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'nonce-/);

  // later edits stay private until published again
  const cur = await (await call(env, "GET", `/api/chapters/${c.id}`, { token: t })).json();
  await call(env, "PUT", `/api/chapters/${c.id}`, {
    token: t,
    body: { title: "The Gate", body: "A secret first line. And a new private one.", version: cur.version, kind: "save" },
  });
  const after = await (await call(env, "GET", "/chapter/1")).text();
  assert.ok(!after.includes("new private one"));
  const list = await (await call(env, "GET", "/api/chapters", { token: t })).json();
  assert.equal(list[0].status, "changed");

  // take it down
  await call(env, "POST", `/api/chapters/${c.id}/unpublish`, { token: t, body: {} });
  assert.equal((await call(env, "GET", "/chapter/1")).status, 404);
});

test("the writing area needs the password", async () => {
  const env = freshEnv();
  assert.equal((await call(env, "GET", "/api/chapters")).status, 401);
  assert.equal((await call(env, "GET", "/api/chapters", { token: "v1.9999999999999.bad" })).status, 401);
  const wrong = await call(env, "POST", "/api/login", { body: { password: "nope-nope" } });
  assert.equal(wrong.status, 401);
  const r = await call(env, "POST", "/api/login", { body: { password: PASSWORD } });
  const setCookie = r.headers.get("Set-Cookie");
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /Secure/);
  assert.match(setCookie, /SameSite=Strict/);
  const cookie = setCookie.split(";")[0];
  assert.equal((await call(env, "GET", "/api/me", { cookie })).status, 200);
  // a changed password logs everyone out
  const env2 = { ...env, WRITER_PASSWORD: "a-whole-new-password" };
  assert.equal((await call(env2, "GET", "/api/me", { cookie })).status, 401);
});

test("no password set: writing is switched off", async () => {
  const env = freshEnv({ WRITER_PASSWORD: "" });
  assert.equal((await call(env, "POST", "/api/login", { body: { password: "" } })).status, 503);
  assert.equal((await call(env, "GET", "/")).status, 200);
});

test("too many wrong passwords: wait", async () => {
  const env = freshEnv();
  for (let i = 0; i < 8; i++) {
    assert.equal((await call(env, "POST", "/api/login", { body: { password: "wrong-" + i } })).status, 401);
  }
  assert.equal((await call(env, "POST", "/api/login", { body: { password: PASSWORD } })).status, 429);
  // another address is fine
  assert.equal((await call(env, "POST", "/api/login", { ip: "5.6.7.8", body: { password: PASSWORD } })).status, 200);
});

test("changes need JSON (other sites can't post forms here)", async () => {
  const env = freshEnv();
  const t = await login(env);
  const r = await call(env, "POST", "/api/chapters", { token: t, body: {}, type: "text/plain" });
  assert.equal(r.status, 415);
});

test("a save from somewhere else is never overwritten", async () => {
  const env = freshEnv();
  const t = await login(env);
  const c = await (await call(env, "POST", "/api/chapters", { token: t, body: { title: "One" } })).json();
  const palma = await call(env, "PUT", `/api/chapters/${c.id}`, {
    token: t,
    body: { title: "One", body: "Written on the Palma.", version: c.version, kind: "save", source: "palma" },
  });
  assert.equal(palma.status, 200);
  const web = await call(env, "PUT", `/api/chapters/${c.id}`, {
    token: t,
    body: { title: "One", body: "Written on the Mac.", version: c.version, kind: "auto" },
  });
  assert.equal(web.status, 409);
  const j = await web.json();
  assert.equal(j.conflict.body, "Written on the Palma.");

  // the Palma saves again quickly (an automatic save: not in the history on its own) ...
  const p2 = await (
    await call(env, "PUT", `/api/chapters/${c.id}`, {
      token: t,
      body: { title: "One", body: "Written on the Palma, then more.", version: j.conflict.version, kind: "auto", source: "palma" },
    })
  ).json();
  assert.equal(p2.kept, false);
  // ... then the Mac keeps its own words: the Palma's words go into the history first
  const keep = await call(env, "PUT", `/api/chapters/${c.id}`, {
    token: t,
    body: { title: "One", body: "Written on the Mac.", version: p2.version, kind: "save", keepCurrent: true },
  });
  assert.equal(keep.status, 200);
  // and words set aside ("use the other copy") are kept too
  assert.equal(
    (await call(env, "POST", `/api/chapters/${c.id}/aside`, { token: t, body: { title: "One", body: "Words from another tab." } })).status,
    200,
  );
  const h = await (await call(env, "GET", `/api/chapters/${c.id}/history`, { token: t })).json();
  const texts = [];
  for (const s of h.saves) texts.push((await (await call(env, "GET", `/api/saves/${s.id}`, { token: t })).json()).body);
  for (const want of ["Written on the Palma.", "Written on the Palma, then more.", "Written on the Mac.", "Words from another tab."])
    assert.ok(texts.includes(want), "history has: " + want);
  const palmaCopy = h.saves.find((s) => s.source === "palma" && s.kind === "auto");
  assert.ok(palmaCopy, "the Palma's words are marked as from the Palma");
  const now = await (await call(env, "GET", `/api/chapters/${c.id}`, { token: t })).json();
  assert.equal(now.body, "Written on the Mac.");
});

test("writing history: every manual save kept, automatic ones once a minute, with fingerprints", async () => {
  const env = freshEnv();
  const t = await login(env);
  const c = await (await call(env, "POST", "/api/chapters", { token: t, body: { title: "History" } })).json();
  let v = c.version;
  for (let i = 1; i <= 5; i++) {
    const r = await (
      await call(env, "PUT", `/api/chapters/${c.id}`, {
        token: t,
        body: { title: "History", body: "word ".repeat(i), version: v, kind: "auto" },
      })
    ).json();
    v = r.version;
  }
  await call(env, "PUT", `/api/chapters/${c.id}`, {
    token: t,
    body: { title: "History", body: "word ".repeat(9), version: v, kind: "save" },
  });
  const h = await (await call(env, "GET", `/api/chapters/${c.id}/history`, { token: t })).json();
  // "new" + one manual save (the quick automatic saves fall within the same minute)
  assert.equal(h.count, 2);
  assert.deepEqual(h.saves.map((s) => s.kind), ["save", "new"]);
  assert.equal(h.saves[0].words, 9);
  assert.match(h.saves[0].sha256, /^[0-9a-f]{64}$/);
  assert.equal(h.saves[0].body, undefined, "the list doesn't carry the text");
  const copy = await (await call(env, "GET", `/api/saves/${h.saves[0].id}`, { token: t })).json();
  assert.equal(copy.body.trim().split(" ").length, 9);

  const exp = await call(env, "GET", "/api/export", { token: t });
  assert.match(exp.headers.get("Content-Disposition"), /attachment/);
  const all = await exp.json();
  assert.equal(all.chapters.length, 1);
  assert.equal(all.saves.length, 2);
});

test("reader pages: escaping, scene breaks, next and previous, www and robots", async () => {
  const env = freshEnv();
  const t = await login(env);
  for (const [title, body] of [
    ["<script>alert(1)</script>", "First <b>bold</b> line.\nSecond line.\n\n***\n\nAfter the break."],
    ["Two", "The second chapter."],
  ]) {
    const c = await (await call(env, "POST", "/api/chapters", { token: t, body: { title } })).json();
    await call(env, "PUT", `/api/chapters/${c.id}`, { token: t, body: { title, body, version: c.version, kind: "save" } });
    await call(env, "POST", `/api/chapters/${c.id}/publish`, { token: t, body: {} });
  }
  const one = await (await call(env, "GET", "/chapter/1")).text();
  assert.ok(!one.includes("<script>alert"), "titles are escaped");
  assert.ok(one.includes("&lt;b&gt;bold&lt;/b&gt;"));
  assert.ok(one.includes("⁂") || one.includes("break"), "scene break shown");
  assert.ok(one.includes('href="/chapter/2"'));
  const two = await (await call(env, "GET", "/chapter/2")).text();
  assert.ok(two.includes('href="/chapter/1"'));
  assert.ok(two.includes("[END]"));

  const www = await worker.fetch(new Request("https://www.fantasyandbravery.com/chapter/2"), env);
  assert.equal(www.status, 301);
  assert.equal(www.headers.get("Location"), "https://fantasyandbravery.com/chapter/2");
  const robots = await (await call(env, "GET", "/robots.txt")).text();
  assert.match(robots, /Disallow: \/write\//);
  assert.equal((await call(env, "GET", "/no-such-page")).status, 404);
});

test("the Palma: write-only login for a year, can't publish or download everything", async () => {
  const env = freshEnv();
  const r = await call(env, "POST", "/api/login", { body: { password: PASSWORD, device: "palma" } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Set-Cookie"), null, "no cookie for the Palma");
  const j = await r.json();
  assert.equal(j.scope, "write");
  const parts = j.token.split(".");
  assert.equal(parts[0], "v2");
  assert.ok(Number(parts[1]) > Date.now() / 1000 + 360 * 86400, "lasts about a year");
  const t = j.token;
  assert.equal((await (await call(env, "GET", "/api/me", { token: t })).json()).scope, "write");

  const c = await (await call(env, "POST", "/api/chapters", { token: t, body: { title: "Palma", source: "palma", key: "p1-abc" } })).json();
  const again = await (await call(env, "POST", "/api/chapters", { token: t, body: { title: "Palma", source: "palma", key: "p1-abc" } })).json();
  assert.equal(again.id, c.id, "a chapter started on the Palma is made once");
  const put = await call(env, "PUT", `/api/chapters/${c.id}`, {
    token: t,
    body: { title: "Palma", body: "Words.", version: c.version, kind: "sync", source: "palma" },
  });
  assert.equal(put.status, 200);
  assert.equal((await put.json()).kept, false, "sync saves keep no copy (the Palma sends its own)");

  assert.equal((await call(env, "POST", `/api/chapters/${c.id}/publish`, { token: t, body: {} })).status, 403);
  assert.equal((await call(env, "POST", `/api/chapters/${c.id}/unpublish`, { token: t, body: {} })).status, 403);
  assert.equal((await call(env, "GET", "/api/export", { token: t })).status, 403);
  assert.equal((await call(env, "GET", "/chapter/1")).status, 404, "nothing published");

  // a forged write token isn't accepted, and a browser token still does everything
  const forged = ["v2", parts[1], "a", parts[3]].join(".");
  assert.equal((await call(env, "GET", "/api/me", { token: forged })).status, 401);
  const full = await login(env);
  assert.equal((await call(env, "POST", `/api/chapters/${c.id}/publish`, { token: full, body: {} })).status, 200);
});

test("the Palma's dated copies: real times kept, a copy sent twice kept once", async () => {
  const env = freshEnv();
  const t = (await (await call(env, "POST", "/api/login", { body: { password: PASSWORD, device: "palma" } })).json()).token;
  const c = await (await call(env, "POST", "/api/chapters", { token: t, body: { title: "Offline", source: "palma" } })).json();
  const copies = [
    { key: "p1-1000", at: "2026-12-17T01:00:00.000Z", kind: "auto", title: "Offline", body: "One." },
    { key: "p1-2000", at: "2026-12-17T01:01:00.000Z", kind: "save", title: "Offline", body: "One. Two." },
  ];
  const r1 = await (await call(env, "POST", `/api/chapters/${c.id}/copies`, { token: t, body: { copies, source: "palma" } })).json();
  assert.equal(r1.added, 2);
  const r2 = await (await call(env, "POST", `/api/chapters/${c.id}/copies`, { token: t, body: { copies, source: "palma" } })).json();
  assert.equal(r2.added, 0, "sent again after a lost answer: not kept twice");

  const full = await login(env);
  const h = await (await call(env, "GET", `/api/chapters/${c.id}/history`, { token: full })).json();
  const mine = h.saves.filter((s) => s.source === "palma" && s.kind !== "new");
  assert.deepEqual(mine.map((s) => s.at), ["2026-12-17T01:01:00.000Z", "2026-12-17T01:00:00.000Z"]);
  assert.ok(mine.every((s) => s.received_at && s.received_at > s.at), "when the site got them is kept too");

  const bad = async (k) =>
    (await call(env, "POST", `/api/chapters/${c.id}/copies`, { token: t, body: { copies: [k], source: "palma" } })).status;
  assert.equal(await bad({ key: "x", at: "2099-01-01T00:00:00Z", kind: "auto", title: "", body: "" }), 400, "not in the future");
  assert.equal(await bad({ key: "x", at: "2026-12-17T01:00:00Z", kind: "publish", title: "", body: "" }), 400);
  assert.equal(await bad({ key: "../x", at: "2026-12-17T01:00:00Z", kind: "auto", title: "", body: "" }), 400);
  assert.equal(await bad({ at: "2026-12-17T01:00:00Z", kind: "auto", title: "", body: "" }), 400);
});

test("an older database gets the new columns", async () => {
  const env = freshEnv();
  // the first version's tables, made by hand
  await env.DB.prepare(`CREATE TABLE chapters (id INTEGER PRIMARY KEY AUTOINCREMENT, num INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, pub_title TEXT, pub_body TEXT, published_at TEXT, pub_updated_at TEXT, hidden INTEGER NOT NULL DEFAULT 0, updated_by TEXT NOT NULL DEFAULT 'web')`).run();
  await env.DB.prepare(`CREATE TABLE saves (id INTEGER PRIMARY KEY AUTOINCREMENT, chapter_id INTEGER NOT NULL, at TEXT NOT NULL, version INTEGER NOT NULL, kind TEXT NOT NULL, source TEXT NOT NULL, words INTEGER NOT NULL, sha256 TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL)`).run();
  const t = await login(env);
  const c = await (await call(env, "POST", "/api/chapters", { token: t, body: { title: "Old", key: "k1" } })).json();
  assert.equal(c.num, 1);
  const r = await call(env, "POST", `/api/chapters/${c.id}/copies`, {
    token: t,
    body: { copies: [{ key: "k1-1", at: "2026-12-17T01:00:00Z", kind: "auto", title: "Old", body: "x" }], source: "palma" },
  });
  assert.equal(r.status, 200);
  store.resetForTests();
  assert.equal((await call(env, "GET", "/api/chapters", { token: t })).status, 200, "and starting again is fine");
});
