// Runs the site on this computer for trying it out: node --no-warnings test/serve.js [port]
// The database lives in memory and is gone when this stops. Password: try-it-locally
import http from "node:http";
import { readFile } from "node:fs/promises";
import { join, normalize, extname } from "node:path";
import worker from "../src/worker.js";
import { fakeD1 } from "./fake-d1.js";

const PORT = Number(process.argv[2] || 8787);
const ROOT = new URL("../public/", import.meta.url).pathname;
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };

// the /write/* rules from public/_headers
const headersFile = await readFile(join(ROOT, "_headers"), "utf8");
const writeHeaders = Object.fromEntries(
  headersFile.split("\n").filter((l) => /^\s+\S/.test(l)).map((l) => l.trim().split(/:\s(.+)/).slice(0, 2)),
);

async function asset(request) {
  const url = new URL(request.url);
  let p = url.pathname;
  if (p.endsWith("/")) p += "index.html";
  const file = normalize(join(ROOT, p));
  if (!file.startsWith(ROOT) || p.includes("_headers")) return new Response("Not found", { status: 404 });
  try {
    const data = await readFile(file);
    const h = { "Content-Type": TYPES[extname(file)] || "application/octet-stream" };
    if (url.pathname.startsWith("/write/")) Object.assign(h, writeHeaders);
    return new Response(data, { headers: h });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

const env = {
  DB: fakeD1(),
  WRITER_PASSWORD: "try-it-locally",
  SITE_TITLE: "Fantasy and Bravery",
  SITE_AUTHOR: "Ethan",
  SITE_DOMAIN: "fantasyandbravery.com",
  ASSETS: { fetch: asset },
};

http
  .createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const url = `https://fantasyandbravery.com${req.url}`;
    // files in public/ are served before the Worker, as on Cloudflare
    let r = req.method === "GET" ? await asset(new Request(url)) : null;
    if (!r || r.status === 404) {
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (k !== "host") headers.set(k, Array.isArray(v) ? v.join(", ") : v);
      headers.set("CF-Connecting-IP", "127.0.0.1");
      r = await worker.fetch(
        new Request(url, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined, redirect: "manual" }),
        env,
      );
    }
    const out = {};
    r.headers.forEach((v, k) => {
      // the local server is plain http, so the cookie can't be Secure here
      out[k] = k === "set-cookie" ? v.replace("; Secure", "") : k === "location" ? v.replace("https://fantasyandbravery.com", "") : v;
    });
    res.writeHead(r.status, out);
    res.end(Buffer.from(await r.arrayBuffer()));
  })
  .listen(PORT, () => console.log(`http://localhost:${PORT}/  (writing: /write/, password try-it-locally)`));
