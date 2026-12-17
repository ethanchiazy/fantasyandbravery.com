// The writer's login: one password (the Worker secret WRITER_PASSWORD). A login gives a signed token that lasts
// SESSION_DAYS, kept in a cookie for the browser and sent as "Authorization: Bearer <token>" by the Palma app.
// The token is signed with a key made from the password, so changing the password logs every device out.

export const COOKIE = "fb_session";
export const SESSION_DAYS = 30;

const enc = new TextEncoder();

function b64url(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function key(env) {
  const raw = await crypto.subtle.digest("SHA-256", enc.encode("fantasyandbravery session v1\n" + env.WRITER_PASSWORD));
  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

async function sign(env, text) {
  return b64url(await crypto.subtle.sign("HMAC", await key(env), enc.encode(text)));
}

/** Same length and contents, in time that doesn't depend on where they differ. */
function same(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function enabled(env) {
  return typeof env.WRITER_PASSWORD === "string" && env.WRITER_PASSWORD.length >= 8;
}

export async function passwordOk(env, given) {
  if (!enabled(env) || typeof given !== "string") return false;
  const h = async (s) => b64url(await crypto.subtle.digest("SHA-256", enc.encode(s)));
  return same(await h(given), await h(env.WRITER_PASSWORD));
}

export async function makeToken(env) {
  const exp = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
  const body = "v1." + exp;
  return body + "." + (await sign(env, body));
}

export async function tokenOk(env, token) {
  if (!enabled(env) || typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1" || !/^\d{1,12}$/.test(parts[1])) return false;
  if (Number(parts[1]) < Date.now() / 1000) return false;
  return same(parts[2], await sign(env, parts[0] + "." + parts[1]));
}

export function tokenFrom(request) {
  const h = request.headers.get("Authorization") || "";
  if (h.startsWith("Bearer ")) return h.slice(7).trim();
  const cookies = request.headers.get("Cookie") || "";
  for (const part of cookies.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return v.join("=");
  }
  return null;
}

export function cookie(token) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}`;
}

export function clearCookie() {
  return `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}
