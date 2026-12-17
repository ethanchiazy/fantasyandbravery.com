// The writing page for Fantasy and Bravery, in the look and feel of Desk Wāpuro E-ink.
//
//   Writing screen   Esc chapters · ⌘S save · ⌘P publish
//   Chapters window  ↑↓ choose · Enter open · N new chapter · H writing history · E download everything · L log out
//
// Saving: about 1.5 seconds after you stop typing, every 50 keystrokes while you type, when you leave the page, and
// with ⌘S. The words are also kept in this browser until the site has them, so nothing is lost when the connection
// drops. The site keeps a dated copy at least once a minute while you write (your private writing history).
"use strict";

(function () {
  const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const MOD = MAC ? "⌘" : "Ctrl+";
  const IDLE_MS = 1500;
  const SAVE_EVERY = 50;
  const RETRY_MS = 10000;
  const LOCAL = "fb:unsaved:"; // + chapter id -> {title, body, version, at}
  const LAST = "fb:last";

  const $ = (id) => document.getElementById(id);
  const ui = {
    where: $("where"), state: $("state"), keys: $("keys"),
    login: $("login"), loginForm: $("loginForm"), password: $("password"), loginNote: $("loginNote"),
    editor: $("editor"), label: $("label"), title: $("title"), text: $("text"),
    win: $("window"), winTitle: $("windowTitle"), winBody: $("windowBody"),
  };

  let site = { title: "Fantasy and Bravery", domain: "fantasyandbravery.com" };
  let chapters = [];
  let cur = null; // {id, num, title, body, version, status, words}
  let keepCurrentNext = false; // the next save replaces words from somewhere else: keep those in the history
  let dirty = false, keysSince = 0, saving = false, again = null, idleTimer = 0, retryTimer = 0, localTimer = 0;
  let win = null; // the open window: {keys(e), ...}
  let flashTimer = 0;
  let loading = 0; // while a window or chapter loads, keys wait (so a fast Enter can't land in the old window)

  async function load(p) {
    loading++;
    try { return await p; } finally { loading--; }
  }

  // ------------------------------------------------------------ small helpers

  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === "class") e.className = v;
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) e.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : String(c));
    return e;
  }

  function key(k, label, onClick) {
    return el("button", { type: "button", class: "key", onclick: onClick }, el("span", { class: "k" }, k), label);
  }

  function setKeys(...buttons) {
    ui.keys.replaceChildren(...buttons);
  }

  async function api(method, path, data, keepalive) {
    const opt = { method, credentials: "same-origin", headers: {}, keepalive: !!keepalive };
    if (data !== undefined) {
      opt.headers["Content-Type"] = "application/json";
      opt.body = JSON.stringify(data);
    }
    let r;
    try {
      r = await fetch("/api/" + path, opt);
    } catch (e) {
      return { status: 0, data: { error: "No connection." } };
    }
    let d = {};
    try { d = await r.json(); } catch (e) { /* not JSON */ }
    if (r.status === 401 && path !== "login") showLogin("Please log in again.");
    return { status: r.status, data: d };
  }

  const count = (s) => (String(s || "").match(/\S+/g) || []).length;
  const fmt = (n) => n.toLocaleString("en-GB");
  const plural = (n, one, many) => fmt(n) + " " + (n === 1 ? one : many);
  const when = (iso) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
  const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "");
  const statusWord = (s) => (s === "published" ? "Published" : s === "changed" ? "Edits not live" : "Draft");
  const shortStatus = (s) => (s === "published" ? "Published" : s === "changed" ? "Edits not live" : "Draft");

  function flash(text) {
    ui.state.textContent = text;
    ui.state.classList.add("flash");
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { ui.state.classList.remove("flash"); showState(); }, 1800);
  }

  function showWhere() {
    ui.where.textContent = cur ? `Chapter ${cur.num} · ${statusWord(cur.status)}` : site.title;
  }

  function showState(note) {
    if (ui.state.classList.contains("flash")) return;
    if (!cur) { ui.state.textContent = ""; return; }
    const w = count(ui.text.value);
    const s = note || (saving ? "saving…" : dirty ? "not saved yet" : "saved");
    ui.state.textContent = `${plural(w, "word", "words")} · ${s}`;
  }

  function autosize() {
    ui.text.style.height = "auto";
    ui.text.style.height = ui.text.scrollHeight + "px";
  }

  // ------------------------------------------------------------ start

  async function boot() {
    const r = await api("GET", "me");
    if (r.status === 200) {
      if (r.data.site) site = r.data.site;
      ui.login.hidden = true;
      await loadList();
      const last = Number(localStorage.getItem(LAST));
      if (last && chapters.some((c) => c.id === last)) await openChapter(last);
      else openList();
    } else if (r.status === 401) {
      showLogin("");
    } else {
      showLogin(r.data.error || "The site isn't answering. Try again in a moment.");
    }
  }

  function showLogin(note) {
    closeWindow();
    cur = null;
    ui.editor.hidden = true;
    ui.login.hidden = false;
    ui.loginNote.textContent = note || "";
    showWhere();
    ui.state.textContent = "Writing";
    setKeys(key("Enter", "Log in", () => ui.loginForm.requestSubmit()));
    setTimeout(() => ui.password.focus(), 0);
  }

  ui.loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    ui.loginNote.textContent = "Checking…";
    const r = await api("POST", "login", { password: ui.password.value });
    if (r.status === 200) {
      ui.password.value = "";
      ui.loginNote.textContent = "";
      boot();
    } else {
      ui.loginNote.textContent = r.data.error || "Couldn't log in.";
      ui.password.select();
    }
  });

  async function loadList() {
    const r = await api("GET", "chapters");
    if (r.status === 200) chapters = r.data;
    return r.status === 200;
  }

  // ------------------------------------------------------------ the writing screen

  async function openChapter(id) {
    if (dirty) await load(save("auto"));
    const r = await load(api("GET", "chapters/" + id));
    if (r.status !== 200) { flash(r.data.error || "Couldn't open it."); return; }
    cur = r.data;
    localStorage.setItem(LAST, String(cur.id));
    closeWindow();
    ui.login.hidden = true;
    ui.editor.hidden = false;
    ui.label.textContent = "CHAPTER " + cur.num;
    ui.title.value = cur.title;
    ui.text.value = cur.body;
    dirty = false; keysSince = 0;
    autosize();
    showWhere(); showState();
    editorKeys();
    ui.text.focus();
    ui.text.setSelectionRange(ui.text.value.length, ui.text.value.length);
    // words kept in this browser that never reached the site?
    const local = readLocal(cur.id);
    if (local && (local.title !== cur.title || local.body !== cur.body)) offerLocal(local);
  }

  function editorKeys() {
    setKeys(
      key("Esc", "Chapters", openList),
      key(MOD + "S", "Save", () => save("save", true)),
      key(MOD + "P", "Publish", openPublish),
    );
  }

  function edited() {
    if (!cur) return;
    dirty = true;
    keysSince++;
    autosize();
    showState();
    clearTimeout(localTimer);
    localTimer = setTimeout(keepLocal, 300);
    clearTimeout(idleTimer);
    if (keysSince >= SAVE_EVERY) save("auto");
    else idleTimer = setTimeout(() => save("auto"), IDLE_MS);
  }
  ui.text.addEventListener("input", edited);
  ui.title.addEventListener("input", edited);
  ui.title.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); ui.text.focus(); }
  });

  function keepLocal() {
    if (!cur || !dirty) return;
    try {
      localStorage.setItem(LOCAL + cur.id, JSON.stringify({ title: ui.title.value, body: ui.text.value, version: cur.version, at: new Date().toISOString() }));
    } catch (e) { /* storage full: the site copy still saves */ }
  }
  function readLocal(id) {
    try { return JSON.parse(localStorage.getItem(LOCAL + id) || "null"); } catch (e) { return null; }
  }
  function dropLocal(id) {
    localStorage.removeItem(LOCAL + id);
  }

  /** Sends the words to the site. kind: "auto" or "save" (⌘S: always kept in the history). */
  async function save(kind, loud) {
    if (!cur) return true;
    if (saving) { again = again === "save" || kind === "save" ? "save" : "auto"; return false; }
    if (!dirty && kind !== "save") return true;
    clearTimeout(idleTimer); clearTimeout(retryTimer);
    saving = true; keysSince = 0;
    const sent = { title: ui.title.value, body: ui.text.value };
    const forId = cur.id;
    showState();
    const keepCurrent = keepCurrentNext;
    keepCurrentNext = false;
    const r = await api("PUT", "chapters/" + forId, { ...sent, version: cur.version, kind, source: "web", keepCurrent });
    saving = false;
    if (!cur || cur.id !== forId) return false;
    if (r.status === 200) {
      cur.version = r.data.version;
      cur.status = r.data.status;
      cur.title = sent.title; cur.body = sent.body;
      dirty = ui.title.value !== sent.title || ui.text.value !== sent.body;
      if (!dirty) dropLocal(forId);
      const c = chapters.find((x) => x.id === forId);
      if (c) Object.assign(c, { title: sent.title, words: r.data.words, version: r.data.version, status: r.data.status, updated_at: r.data.updated_at });
      showWhere(); showState();
      if (loud) flash("Saved");
    } else if (r.status === 409) {
      keepLocal();
      showState("not saved · saved somewhere else");
      showConflict(r.data.conflict);
    } else {
      keepLocal();
      if (keepCurrent) keepCurrentNext = true;
      showState(r.status === 0 ? "not saved · offline, kept here" : "not saved · " + (r.data.error || "try again"));
      retryTimer = setTimeout(() => save("auto"), RETRY_MS);
      return false;
    }
    if (again) { const k = again; again = null; return save(k); }
    return r.status === 200;
  }

  window.addEventListener("beforeunload", (e) => {
    if (!cur || !dirty) return;
    keepLocal();
    api("PUT", "chapters/" + cur.id, { title: ui.title.value, body: ui.text.value, version: cur.version, kind: "auto", source: "web" }, true);
    e.preventDefault();
    e.returnValue = "";
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && dirty) save("auto");
  });

  // ------------------------------------------------------------ windows

  function openWindow(title, body, w) {
    ui.winTitle.textContent = title;
    ui.winBody.replaceChildren(...[].concat(body));
    ui.win.hidden = false;
    win = w || {};
    if (w && w.keys) setKeys(...w.keys);
  }
  function closeWindow() {
    ui.win.hidden = true;
    win = null;
    if (cur) { editorKeys(); ui.text.focus(); }
  }

  // Chapters (Esc)
  async function openList(pick) {
    if (dirty) save("auto");
    await load(loadList());
    let sel = Math.max(0, chapters.findIndex((c) => (pick ? c.id === pick : cur && c.id === cur.id)));
    const totalWords = chapters.reduce((a, c) => a + c.words, 0);
    ui.where.textContent = site.title;
    ui.state.textContent = `${plural(chapters.length, "chapter", "chapters")} · ${plural(totalWords, "word", "words")}`;
    const rows = chapters.map((c, i) =>
      el("li", {}, el("button", { type: "button", class: "item" + (i === sel ? " on" : ""), onclick: () => openChapter(c.id) },
        el("span", { class: "n" }, c.num),
        el("span", { class: "t" }, c.title || "Untitled"),
        el("span", { class: "dots", "aria-hidden": "true" }),
        el("span", { class: "s" }, shortStatus(c.status)),
        el("span", { class: "d" }, day(c.updated_at)))));
    const list = el("ol", { class: "list" }, rows);
    const body = chapters.length ? list : el("p", {}, "No chapters yet. Press N to start the first one.");
    const mark = () => [...list.querySelectorAll(".item")].forEach((b, i) => b.classList.toggle("on", i === sel));
    openWindow("Chapters", body, {
      keys: [
        key("↑↓", "Choose", () => {}),
        key("Enter", "Open", () => chapters[sel] && openChapter(chapters[sel].id)),
        key("N", "New chapter", newChapter),
        key("H", "History", () => chapters[sel] && openHistory(chapters[sel])),
        key("E", "Download everything", exportAll),
        key("L", "Log out", logout),
        key("Esc", "Back", () => (cur ? closeWindow() : null)),
      ],
      handle(e) {
        if (e.key === "ArrowDown") { sel = Math.min(chapters.length - 1, sel + 1); mark(); return true; }
        if (e.key === "ArrowUp") { sel = Math.max(0, sel - 1); mark(); return true; }
        if (e.key === "Enter" && chapters[sel]) { openChapter(chapters[sel].id); return true; }
        const k = e.key.toLowerCase();
        if (k === "n") { newChapter(); return true; }
        if (k === "h" && chapters[sel]) { openHistory(chapters[sel]); return true; }
        if (k === "e") { exportAll(); return true; }
        if (k === "l") { logout(); return true; }
        if (e.key === "Escape") { if (cur) closeWindow(); return true; }
        return false;
      },
    });
  }

  async function newChapter() {
    const r = await api("POST", "chapters", { title: "", source: "web" });
    if (r.status === 201) { await loadList(); openChapter(r.data.id); }
    else flash(r.data.error || "Couldn't make a new chapter.");
  }

  function exportAll() {
    window.location.href = "/api/export";
  }

  async function logout() {
    if (dirty) await save("auto");
    await api("POST", "logout", {});
    showLogin("Logged out.");
  }

  // Writing history (H, in the chapters window)
  async function openHistory(c) {
    const r = await load(api("GET", "chapters/" + c.id + "/history"));
    if (r.status !== 200) { flash(r.data.error || "Couldn't load the history."); return; }
    const h = r.data;
    let sel = 0;
    const kinds = { new: "started", auto: "while writing", save: "saved", publish: "published", unpublish: "taken down", aside: "set aside" };
    const what = (s) => (kinds[s.kind] || s.kind) + (s.source === "palma" ? " · Palma" : "");
    const rows = h.saves.map((s, i) =>
      el("li", {}, el("button", { type: "button", class: "item" + (i === 0 ? " on" : ""), onclick: () => showCopy(c, s.id) },
        el("span", { class: "t" }, when(s.at)),
        el("span", { class: "dots", "aria-hidden": "true" }),
        el("span", { class: "s" }, what(s)),
        el("span", { class: "d" }, fmt(s.words)))));
    const list = el("ol", { class: "list" }, rows);
    const mark = () => [...list.querySelectorAll(".item")].forEach((b, i) => b.classList.toggle("on", i === sel));
    openWindow(`Writing history · Chapter ${c.num}`, [
      el("p", {}, `${plural(h.count, "copy", "copies")} kept, from ${when(h.first)} to ${when(h.last)}. Only you can see these.`),
      list,
    ], {
      keys: [key("↑↓", "Choose", () => {}), key("Enter", "Read this copy", () => h.saves[sel] && showCopy(c, h.saves[sel].id)), key("Esc", "Back", () => openList(c.id))],
      handle(e) {
        if (e.key === "ArrowDown") { sel = Math.min(h.saves.length - 1, sel + 1); mark(); return true; }
        if (e.key === "ArrowUp") { sel = Math.max(0, sel - 1); mark(); return true; }
        if (e.key === "Enter" && h.saves[sel]) { showCopy(c, h.saves[sel].id); return true; }
        if (e.key === "Escape") { openList(c.id); return true; }
        return false;
      },
    });
  }

  async function showCopy(c, saveId) {
    const r = await load(api("GET", "saves/" + saveId));
    if (r.status !== 200) { flash("Couldn't load that copy."); return; }
    const s = r.data;
    openWindow(`Chapter ${c.num} · ${when(s.at)}`, [
      el("p", { class: "small" }, `${plural(s.words, "word", "words")} · fingerprint ${s.sha256.slice(0, 16)}…`),
      el("p", {}, s.title || "Untitled"),
      el("div", { style: "white-space: pre-wrap" }, s.body),
    ], {
      keys: [key("Esc", "Back", () => openHistory(c))],
      handle(e) { if (e.key === "Escape") { openHistory(c); return true; } return false; },
    });
  }

  // Publish (⌘P)
  function openPublish() {
    if (!cur) return;
    const live = cur.status !== "draft";
    const where = `${site.domain}/chapter/${cur.num}`;
    const text = cur.status === "published" && !dirty
      ? `Chapter ${cur.num} is live, and readers see exactly this. Take it down?`
      : live
        ? `Update chapter ${cur.num} for readers? They'll see these words at ${where}.`
        : `Publish chapter ${cur.num}? Readers will see it at ${where}.`;
    const ks = [];
    if (!(cur.status === "published" && !dirty)) ks.push(key("Enter", live ? "Update" : "Publish", doPublish));
    if (live) ks.push(key("U", "Take it down", doUnpublish));
    ks.push(key("Esc", "Cancel", closeWindow));
    openWindow(live ? "Published chapter" : "Publish", el("p", {}, text), {
      keys: ks,
      handle(e) {
        if (e.key === "Enter" && !(cur.status === "published" && !dirty)) { doPublish(); return true; }
        if (e.key.toLowerCase() === "u" && live) { doUnpublish(); return true; }
        if (e.key === "Escape") { closeWindow(); return true; }
        return false;
      },
    });
  }

  async function doPublish() {
    while (saving) await new Promise((r) => setTimeout(r, 100));
    if (!(await save("save"))) { closeWindow(); flash("Not published: couldn't save first"); return; }
    const r = await api("POST", "chapters/" + cur.id + "/publish", { source: "web" });
    closeWindow();
    if (r.status === 200) { cur.status = r.data.status; showWhere(); flash("Published"); }
    else flash(r.data.error || "Couldn't publish.");
  }

  async function doUnpublish() {
    const r = await api("POST", "chapters/" + cur.id + "/unpublish", { source: "web" });
    closeWindow();
    if (r.status === 200) { cur.status = r.data.status; showWhere(); flash("Taken down"); }
    else flash(r.data.error || "Couldn't take it down.");
  }

  // Saved elsewhere (the Palma, another window) after this was opened
  function showConflict(theirs) {
    const keepMine = () => { cur.version = theirs.version; keepCurrentNext = true; closeWindow(); dirty = true; save("save", true); };
    const useTheirs = async () => {
      const r = await load(api("POST", "chapters/" + cur.id + "/aside", { title: ui.title.value, body: ui.text.value, source: "web" }));
      if (r.status !== 200) { flash("Couldn't keep these words: try again"); return; }
      dropLocal(cur.id);
      dirty = false;
      openChapter(cur.id);
    };
    openWindow("Saved somewhere else", [
      el("p", {}, `Chapter ${cur.num} was saved somewhere else (the Palma, or another window) after you opened it here.`),
      el("p", { class: "small" }, `Here: ${plural(count(ui.text.value), "word", "words")}. There: ${plural(theirs.words, "word", "words")}, ${when(theirs.updated_at)}. Both stay in the writing history.`),
    ], {
      keys: [key("Enter", "Keep the words here", keepMine), key("Esc", "Use the other copy", useTheirs)],
      handle(e) {
        if (e.key === "Enter") { keepMine(); return true; }
        if (e.key === "Escape") { useTheirs(); return true; }
        return false;
      },
    });
  }

  // Words kept in this browser that never reached the site
  function offerLocal(local) {
    const use = () => {
      closeWindow();
      ui.title.value = local.title; ui.text.value = local.body;
      dirty = true; autosize(); showState(); save("save", true);
    };
    const drop = () => { dropLocal(cur.id); closeWindow(); };
    openWindow("Words not saved", [
      el("p", {}, `This browser has words for chapter ${cur.num} from ${when(local.at)} that never reached the site.`),
      el("p", { class: "small" }, `Kept here: ${plural(count(local.body), "word", "words")}. On the site: ${plural(count(cur.body), "word", "words")}.`),
    ], {
      keys: [key("Enter", "Use the words kept here", use), key("Esc", "Use the site's copy", drop)],
      handle(e) {
        if (e.key === "Enter") { use(); return true; }
        if (e.key === "Escape") { drop(); return true; }
        return false;
      },
    });
  }

  // ------------------------------------------------------------ keys

  document.addEventListener("keydown", (e) => {
    const mod = MAC ? e.metaKey : e.ctrlKey;
    if (loading) { if (mod || win || e.key === "Escape") e.preventDefault(); return; }
    if (win) {
      if (mod) { e.preventDefault(); return; }
      if (win.handle && win.handle(e)) e.preventDefault();
      return;
    }
    if (!cur || ui.editor.hidden) return;
    if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); save("save", true); return; }
    if (mod && e.key.toLowerCase() === "p") { e.preventDefault(); openPublish(); return; }
    if (e.key === "Escape") { e.preventDefault(); openList(); }
  });

  window.addEventListener("resize", autosize);
  boot();
})();
