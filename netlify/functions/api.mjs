// 3BodyFlix accounts API: sign up / sign in / sign out / change password / per-account data sync.
// Storage: Netlify Blobs store "accounts".
//   id:<uid>    -> { id, email, username, salt, hash, created }
//   u:<name>    -> uid        e:<email> -> uid
//   s:<token>   -> { uid, exp }
//   d:<uid>     -> { profiles, data, at }   (profiles + per-profile watch progress and lists)
//   f:<login>   -> { n, t }  failed sign-in counter (brute-force brake)
//   g:addons    -> { addons, musicAddons, tvAddons, avatars, at }  addons every user gets (set by the "3body" account only)
import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";

const ORIGINS = ["https://3bodyflix.netlify.app", "https://xt11x.github.io"];
const USERNAME = /^[a-z0-9_.]{3,20}$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;
const SESSION_MS = 1000 * 60 * 60 * 24 * 90;
const MAX_BODY = 600000;
const ADMIN = "3body"; // the account that manages the addons every user gets

function headers(req) {
  const o = req.headers.get("origin");
  const h = { "content-type": "application/json", "cache-control": "no-store" };
  if (o && ORIGINS.includes(o)) {
    h["access-control-allow-origin"] = o;
    h["access-control-allow-headers"] = "content-type, authorization";
    h["access-control-allow-methods"] = "GET, POST, PUT, OPTIONS";
    h["vary"] = "origin";
  }
  return h;
}
const reply = (req, status, body) => new Response(JSON.stringify(body), { status, headers: headers(req) });

const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 }).toString("hex");
function sameHash(a, b) {
  const x = Buffer.from(a, "hex"), y = Buffer.from(b, "hex");
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
async function readJson(req) {
  try {
    const t = await req.text();
    if (t.length > MAX_BODY) return null;
    const v = JSON.parse(t);
    return v && typeof v === "object" ? v : null;
  } catch { return null; }
}
async function newSession(store, uid) {
  const token = crypto.randomBytes(32).toString("hex");
  await store.setJSON("s:" + token, { uid, exp: Date.now() + SESSION_MS });
  return token;
}
async function currentSession(req, store) {
  const auth = req.headers.get("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const s = await store.get("s:" + token, { type: "json" });
  if (!s || s.exp < Date.now()) return null;
  return { token, uid: s.uid };
}
function validPassword(pw) { return typeof pw === "string" && pw.length >= 8 && pw.length <= 200; }

export default async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: headers(req) });
  const path = new URL(req.url).pathname.replace(/^\/api\/?/, "").replace(/\/$/, "");
  const store = getStore({ name: "accounts", consistency: "strong" });

  try {
    if (req.method === "POST" && path === "signup") {
      const b = await readJson(req);
      if (!b) return reply(req, 400, { error: "Bad request." });
      const email = String(b.email || "").trim().toLowerCase();
      const username = String(b.username || "").trim().toLowerCase();
      if (!EMAIL.test(email)) return reply(req, 400, { error: "Enter a valid email address." });
      if (!USERNAME.test(username)) return reply(req, 400, { error: "Username: 3-20 characters, letters, numbers, _ or ." });
      if (!validPassword(b.password)) return reply(req, 400, { error: "Password must be at least 8 characters." });
      if (await store.get("u:" + username)) return reply(req, 409, { error: "This username is already taken." });
      if (await store.get("e:" + email)) return reply(req, 409, { error: "An account with this email already exists." });
      const id = crypto.randomUUID(), salt = crypto.randomBytes(16).toString("hex");
      await store.setJSON("id:" + id, { id, email, username, salt, hash: hashPw(b.password, salt), created: Date.now() });
      await store.set("u:" + username, id);
      await store.set("e:" + email, id);
      const token = await newSession(store, id);
      return reply(req, 200, { token, user: { username, email } });
    }

    if (req.method === "POST" && path === "login") {
      const b = await readJson(req);
      if (!b) return reply(req, 400, { error: "Bad request." });
      const login = String(b.login || "").trim().toLowerCase();
      const fk = "f:" + crypto.createHash("sha256").update(login).digest("hex").slice(0, 32);
      const f = (await store.get(fk, { type: "json" })) || { n: 0, t: 0 };
      if (f.n >= 8 && Date.now() - f.t < 15 * 60 * 1000) return reply(req, 429, { error: "Too many attempts. Try again in 15 minutes." });
      const id = login ? await store.get((login.includes("@") ? "e:" : "u:") + login) : null;
      const u = id ? await store.get("id:" + id, { type: "json" }) : null;
      if (!u || !sameHash(hashPw(String(b.password || ""), u.salt), u.hash)) {
        await store.setJSON(fk, { n: (Date.now() - f.t < 15 * 60 * 1000 ? f.n : 0) + 1, t: Date.now() });
        return reply(req, 401, { error: "Wrong email/username or password." });
      }
      await store.delete(fk);
      const token = await newSession(store, u.id);
      return reply(req, 200, { token, user: { username: u.username, email: u.email } });
    }

    if (req.method === "GET" && path === "global") return reply(req, 200, (await store.get("g:addons", { type: "json" })) || {});

    const s = await currentSession(req, store);
    if (!s) return reply(req, 401, { error: "Please sign in again." });

    if (req.method === "GET" && path === "me") {
      const u = await store.get("id:" + s.uid, { type: "json" });
      if (!u) return reply(req, 401, { error: "Please sign in again." });
      const data = await store.get("d:" + s.uid, { type: "json" });
      return reply(req, 200, { user: { username: u.username, email: u.email }, data: data || null });
    }
    if (req.method === "PUT" && path === "data") {
      const b = await readJson(req);
      if (!b) return reply(req, 400, { error: "Bad data." });
      const profiles = Array.isArray(b.profiles) ? b.profiles.slice(0, 5) : [];
      const data = b.data && typeof b.data === "object" && !Array.isArray(b.data) ? b.data : {};
      await store.setJSON("d:" + s.uid, { profiles, data, at: Date.now() });
      return reply(req, 200, { ok: true });
    }
    if (req.method === "PUT" && path === "global") {
      const u = await store.get("id:" + s.uid, { type: "json" });
      if (!u || u.username !== ADMIN) return reply(req, 403, { error: "Only the 3body account can change this." });
      const b = await readJson(req);
      if (!b) return reply(req, 400, { error: "Bad data." });
      const objs = (v) => (Array.isArray(v) ? v : []).filter((x) => x && typeof x === "object" && typeof x.id === "string" && /^https?:\/\//.test(String(x.base))).slice(0, 50);
      const addons = (Array.isArray(b.addons) ? b.addons : []).filter((x) => typeof x === "string" && /^https?:\/\/\S+$/.test(x)).slice(0, 50);
      // profile pictures for everyone: small JPEG/PNG pictures only (the site resizes them to 200x200 before sending)
      const avatars = (Array.isArray(b.avatars) ? b.avatars : []).filter((x) => typeof x === "string" && x.length < 60000 && /^data:image\/(jpeg|png);base64,[A-Za-z0-9+\/=]+$/.test(x)).slice(0, 24);
      await store.setJSON("g:addons", { addons, musicAddons: objs(b.musicAddons), tvAddons: objs(b.tvAddons), avatars, at: Date.now() });
      return reply(req, 200, { ok: true });
    }
    if (req.method === "POST" && path === "logout") {
      await store.delete("s:" + s.token);
      return reply(req, 200, { ok: true });
    }
    if (req.method === "POST" && path === "password") {
      const b = await readJson(req);
      const u = await store.get("id:" + s.uid, { type: "json" });
      if (!b || !u) return reply(req, 400, { error: "Bad request." });
      if (!sameHash(hashPw(String(b.current || ""), u.salt), u.hash)) return reply(req, 401, { error: "Current password is wrong." });
      if (!validPassword(b.next)) return reply(req, 400, { error: "New password must be at least 8 characters." });
      u.salt = crypto.randomBytes(16).toString("hex");
      u.hash = hashPw(b.next, u.salt);
      await store.setJSON("id:" + s.uid, u);
      return reply(req, 200, { ok: true });
    }
    return reply(req, 404, { error: "Not found." });
  } catch (e) {
    console.error(e);
    return reply(req, 500, { error: "Server error. Try again." });
  }
};

export const config = { path: "/api/*" };
