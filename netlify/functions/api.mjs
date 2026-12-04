// 3BodyFlix accounts API: sign up / sign in / sign out / change password / per-account data sync / 3body admin management.
// Storage: Netlify Blobs store "accounts".
//   id:<uid>    -> { id, email, username, salt, hash, created, disabled }
//   u:<name>    -> uid        e:<email> -> uid
//   s:<token>   -> { uid, exp }
//   d:<uid>     -> { profiles, data, at }   (profiles + per-profile watch progress and lists)
//   f:<login>   -> { n, t }  failed sign-in counter (brute-force brake)
//   g:addons    -> { addons, musicAddons, tvAddons, m3u, avatars, notice, customRows, at }  global site config (set by "3body" admin only)
import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";

const ORIGINS = ["https://3bodyflix.netlify.app", "https://xt11x.github.io"];
const USERNAME = /^[a-z0-9_.]{3,20}$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;
const SESSION_MS = 1000 * 60 * 60 * 24 * 90;
const MAX_BODY = 600000;
const ADMIN = "3body"; // the primary admin account that manages users, global addons, and site content

function headers(req) {
  const o = req.headers.get("origin");
  const h = { "content-type": "application/json", "cache-control": "no-store" };
  const okOrigin = o && (ORIGINS.includes(o) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(o));
  if (okOrigin) {
    h["access-control-allow-origin"] = o;
    h["access-control-allow-headers"] = "content-type, authorization";
    h["access-control-allow-methods"] = "GET, POST, PUT, DELETE, OPTIONS";
    h["vary"] = "origin";
  }
  return h;
}
const reply = (req, status, body) => new Response(JSON.stringify(body), { status, headers: headers(req) });

function sanitizeGlobal(b) {
  const objs = (v) => (Array.isArray(v) ? v : []).filter((x) => x && typeof x === "object" && typeof x.id === "string" && /^https?:\/\//.test(String(x.base))).slice(0, 50);
  const addons = (Array.isArray(b.addons) ? b.addons : []).filter((x) => typeof x === "string" && /^https?:\/\/\S+$/.test(x)).slice(0, 50);
  const m3u = (Array.isArray(b.m3u) ? b.m3u : []).filter((x) => x && typeof x === "object" && /^https?:\/\/\S+$/.test(String(x.url || ""))).slice(0, 50).map((x) => ({
    url: String(x.url),
    name: String(x.name || "Playlist").slice(0, 80),
    count: x.count ? Number(x.count) || 0 : undefined,
    direct: !!x.direct
  }));
  const avatars = (Array.isArray(b.avatars) ? b.avatars : []).filter((x) => typeof x === "string" && x.length < 60000 && /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(x)).slice(0, 24);
  const notice = b.notice && typeof b.notice === "object" && String(b.notice.text || "").trim()
    ? { text: String(b.notice.text).trim().slice(0, 300), tone: String(b.notice.tone || "info").slice(0, 20) }
    : null;
  const customRows = (Array.isArray(b.customRows) ? b.customRows : []).slice(0, 12).map((row) => {
    if (!row || typeof row !== "object" || !String(row.title || "").trim()) return null;
    const items = (Array.isArray(row.items) ? row.items : []).slice(0, 30).filter((it) => it && typeof it === "object" && it.name).map((it) => ({
      id: String(it.id || "").slice(0, 80),
      tmdb: it.tmdb ? Number(it.tmdb) || undefined : undefined,
      type: String(it.type || "movie").slice(0, 20),
      name: String(it.name || "").slice(0, 120),
      poster: String(it.poster || "").slice(0, 300),
      background: String(it.background || "").slice(0, 300),
      releaseInfo: String(it.releaseInfo || "").slice(0, 20),
      imdbRating: String(it.imdbRating || "").slice(0, 10),
      url: /^https?:\/\//i.test(String(it.url || "")) ? String(it.url).slice(0, 400) : ""
    }));
    return { title: String(row.title).trim().slice(0, 80), items };
  }).filter(Boolean);
  return { addons, musicAddons: objs(b.musicAddons), tvAddons: objs(b.tvAddons), m3u, avatars, notice, customRows, at: Date.now() };
}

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
      return reply(req, 200, { token, user: { username, email, role: username === ADMIN ? "admin" : "user" } });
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
      if (u.disabled) return reply(req, 403, { error: "This account has been suspended by an administrator." });
      await store.delete(fk);
      const token = await newSession(store, u.id);
      return reply(req, 200, { token, user: { username: u.username, email: u.email, role: u.username === ADMIN ? "admin" : "user" } });
    }

    if ((req.method === "GET" || req.method === "POST" || req.method === "HEAD") && path === "proxy") {
      const reqUrl = new URL(req.url);
      let rawTarget = String(reqUrl.searchParams.get("url") || "").trim();
      let rawHdrs = String(reqUrl.searchParams.get("h") || "").trim();
      let fwdMethod = req.method === "HEAD" ? "HEAD" : "GET", fwdBody = undefined, postHdrs = null;
      if (req.method === "POST") {
        const b = await readJson(req);
        if (!b || !b.url) return reply(req, 400, { error: "Missing url." });
        rawTarget = String(b.url).trim();
        fwdMethod = String(b.method || "GET").toUpperCase();
        if (!["GET", "POST", "HEAD"].includes(fwdMethod)) fwdMethod = "GET";
        if (b.headers && typeof b.headers === "object") postHdrs = b.headers;
        if (b.body !== undefined && fwdMethod === "POST") fwdBody = typeof b.body === "string" ? b.body : JSON.stringify(b.body);
      }
      let target;
      try { target = new URL(rawTarget); } catch { return reply(req, 400, { error: "Invalid url." }); }
      if (target.protocol !== "http:" && target.protocol !== "https:") return reply(req, 400, { error: "Only http/https supported." });
      const host = target.hostname.toLowerCase();
      const priv = host === "localhost" || host.endsWith(".local") || /^127\.|^10\.|^192\.168\.|^169\.254\.|^0\.|^172\.(1[6-9]|2\d|3[01])\.|^::1$|^fc|^fd/i.test(host);
      if (priv) return reply(req, 403, { error: "Private host blocked." });

      const fwdHeaders = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36" };
      let hdrObj = postHdrs;
      if (!hdrObj && rawHdrs) {
        try { hdrObj = JSON.parse(Buffer.from(rawHdrs, "base64url").toString("utf8")); } catch {}
      }
      if (hdrObj && typeof hdrObj === "object") {
        for (const k of Object.keys(hdrObj)) {
          if (/^(referer|referrer|origin|user-agent|cookie|accept|content-type|authorization|x-[a-z0-9-]+)$/i.test(k) && typeof hdrObj[k] === "string" && hdrObj[k].length < 1200) {
            fwdHeaders[k] = hdrObj[k];
          }
        }
      }
      const rng = req.headers.get("range");
      if (rng) fwdHeaders.Range = rng;

      const up = await fetch(target.href, { method: fwdMethod, headers: fwdHeaders, body: fwdBody, redirect: "follow" });
      const finalUrl = up.url || target.href;
      let ct = String(up.headers.get("content-type") || "application/octet-stream");
      if (/^application\/octet-stream\b|^binary\/octet-stream\b|^text\/plain\b/i.test(ct)) {
        const cleanP = finalUrl.split("?")[0].split("#")[0].toLowerCase();
        const extMap = {
          ".flac": "audio/flac", ".m4a": "audio/mp4", ".mp3": "audio/mpeg", ".aac": "audio/aac",
          ".ogg": "audio/ogg", ".wav": "audio/wav", ".mp4": "video/mp4", ".m4v": "video/mp4",
          ".webm": "video/webm", ".mkv": "video/x-matroska", ".ts": "video/mp2t", ".vtt": "text/vtt"
        };
        const em = /(\.[a-z0-9]+)$/.exec(cleanP);
        if (em && extMap[em[1]]) ct = extMap[em[1]];
      }
      const outH = {
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "range, content-type",
        "access-control-expose-headers": "content-length, content-range, accept-ranges, content-type",
        "cache-control": "no-store"
      };
      const isM3u8Res = req.method === "GET" && (/\.m3u8?(\?|$)/i.test(finalUrl) || /mpegurl|vnd\.apple\.mpegurl/i.test(ct));
      if (isM3u8Res && up.ok) {
        const txt = await up.text();
        if (/#EXTM3U/i.test(txt)) {
          const proxyBase = reqUrl.origin + "/api/proxy?url=";
          const hSuffix = rawHdrs ? "&h=" + encodeURIComponent(rawHdrs) : "";
          const wrapUrl = (u) => {
            try { return proxyBase + encodeURIComponent(new URL(u, finalUrl).href) + hSuffix; } catch { return u; }
          };
          const rewritten = txt.replace(/\r/g, "").split("\n").map((line) => {
            const tr = line.trim();
            if (!tr) return line;
            if (tr.startsWith("#")) return line.replace(/URI=(["'])([^"']+)\1/gi, (_, q, u) => `URI=${q}${wrapUrl(u)}${q}`);
            return wrapUrl(tr);
          }).join("\n");
          outH["content-type"] = "application/vnd.apple.mpegurl; charset=utf-8";
          return new Response(rewritten, { status: up.status, headers: outH });
        }
        outH["content-type"] = ct;
        return new Response(txt, { status: up.status, headers: outH });
      }
      outH["content-type"] = ct;
      for (const hk of ["content-length", "content-range", "accept-ranges"]) {
        const hv = up.headers.get(hk);
        if (hv) outH[hk] = hv;
      }
      return new Response(req.method === "HEAD" ? null : up.body, { status: up.status, headers: outH });
    }

    if (req.method === "GET" && path === "global") return reply(req, 200, (await store.get("g:addons", { type: "json" })) || {});

    const s = await currentSession(req, store);
    if (!s) return reply(req, 401, { error: "Please sign in again." });
    const meUser = await store.get("id:" + s.uid, { type: "json" });
    if (!meUser) return reply(req, 401, { error: "Please sign in again." });
    if (meUser.disabled) return reply(req, 403, { error: "This account has been suspended by an administrator." });
    const isAdmin = meUser.username === ADMIN;

    if (req.method === "GET" && path === "me") {
      const data = await store.get("d:" + s.uid, { type: "json" });
      return reply(req, 200, { user: { username: meUser.username, email: meUser.email, role: isAdmin ? "admin" : "user" }, data: data || null });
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
      if (!isAdmin) return reply(req, 403, { error: "Only the 3body admin account can change global config." });
      const b = await readJson(req);
      if (!b) return reply(req, 400, { error: "Bad data." });
      const cleanGlobal = sanitizeGlobal(b);
      await store.setJSON("g:addons", cleanGlobal);
      return reply(req, 200, { ok: true, global: cleanGlobal });
    }
    if (path.startsWith("admin/")) {
      if (!isAdmin) return reply(req, 403, { error: "Admin access requires the 3body account." });
      const reqUrl = new URL(req.url);

      if (req.method === "GET" && path === "admin/users") {
        const listed = await store.list({ prefix: "id:" });
        const blobs = (listed && listed.blobs) || [];
        const users = [];
        for (const item of blobs) {
          const u = await store.get(item.key, { type: "json" });
          if (!u || !u.id) continue;
          const d = (await store.get("d:" + u.id, { type: "json" })) || {};
          const st = (d.data && d.data._settings) || {};
          users.push({
            id: u.id,
            username: u.username,
            email: u.email,
            role: u.username === ADMIN ? "admin" : "user",
            disabled: !!u.disabled,
            created: u.created || 0,
            lastSync: d.at || 0,
            profileCount: Array.isArray(d.profiles) ? d.profiles.length : 0,
            addonsCount: Array.isArray(st.addons) ? st.addons.length : 0,
            tvAddonsCount: Array.isArray(st.tvAddons) ? st.tvAddons.length : 0,
            musicAddonsCount: Array.isArray(st.musicAddons) ? st.musicAddons.length : 0,
            m3uCount: Array.isArray(st.m3u) ? st.m3u.length : 0
          });
        }
        users.sort((a, b) => (b.username === ADMIN) - (a.username === ADMIN) || (b.lastSync || b.created) - (a.lastSync || a.created));
        return reply(req, 200, { users });
      }

      if (req.method === "GET" && path === "admin/user") {
        let uid = String(reqUrl.searchParams.get("id") || "").trim();
        const uname = String(reqUrl.searchParams.get("username") || "").trim().toLowerCase();
        if (!uid && uname) uid = await store.get("u:" + uname);
        const u = uid ? await store.get("id:" + uid, { type: "json" }) : null;
        if (!u) return reply(req, 404, { error: "User not found." });
        const d = (await store.get("d:" + u.id, { type: "json" })) || { profiles: [], data: {} };
        return reply(req, 200, {
          user: { id: u.id, username: u.username, email: u.email, role: u.username === ADMIN ? "admin" : "user", disabled: !!u.disabled, created: u.created || 0, lastSync: d.at || 0 },
          profiles: Array.isArray(d.profiles) ? d.profiles : [],
          settings: (d.data && d.data._settings) || {}
        });
      }

      if (req.method === "PUT" && path === "admin/user") {
        const b = await readJson(req);
        if (!b || !b.id) return reply(req, 400, { error: "User id required." });
        const u = await store.get("id:" + String(b.id), { type: "json" });
        if (!u) return reply(req, 404, { error: "User not found." });
        if (typeof b.disabled === "boolean") {
          if (u.username === ADMIN && b.disabled) return reply(req, 400, { error: "Cannot suspend the primary 3body admin account." });
          u.disabled = b.disabled;
        }
        if (b.newPassword) {
          if (!validPassword(b.newPassword)) return reply(req, 400, { error: "New password must be at least 8 characters." });
          u.salt = crypto.randomBytes(16).toString("hex");
          u.hash = hashPw(b.newPassword, u.salt);
        }
        await store.setJSON("id:" + u.id, u);

        const d = (await store.get("d:" + u.id, { type: "json" })) || { profiles: [], data: {} };
        d.data = d.data && typeof d.data === "object" ? d.data : {};
        d.data._settings = d.data._settings && typeof d.data._settings === "object" ? d.data._settings : {};
        if (Array.isArray(b.profiles)) d.profiles = b.profiles.slice(0, 5);
        if (b.settingsPatch && typeof b.settingsPatch === "object") {
          for (const k of ["addons", "musicAddons", "tvAddons", "m3u", "homeCats", "nuvioPrefs"]) {
            if (Array.isArray(b.settingsPatch[k])) d.data._settings[k] = b.settingsPatch[k].slice(0, 80);
          }
        }
        d.at = Date.now();
        await store.setJSON("d:" + u.id, d);
        return reply(req, 200, { ok: true, user: { id: u.id, username: u.username, email: u.email, disabled: !!u.disabled }, profiles: d.profiles, settings: d.data._settings });
      }

      if (req.method === "POST" && path === "admin/broadcast-addons") {
        const b = await readJson(req);
        const kind = b && b.kind;
        const val = b && b.value;
        if (!["addons", "tvAddons", "musicAddons", "m3u"].includes(kind) || !val) return reply(req, 400, { error: "Invalid broadcast payload." });
        const listed = await store.list({ prefix: "id:" });
        const blobs = (listed && listed.blobs) || [];
        let updatedUsers = 0;
        const keyOf = (x) => (typeof x === "string" ? x : x && (x.id || x.url || x.base));
        const valKey = keyOf(val);
        for (const item of blobs) {
          const uid = item.key.slice(3);
          const d = (await store.get("d:" + uid, { type: "json" })) || { profiles: [], data: {} };
          d.data = d.data && typeof d.data === "object" ? d.data : {};
          d.data._settings = d.data._settings && typeof d.data._settings === "object" ? d.data._settings : {};
          const arr = Array.isArray(d.data._settings[kind]) ? d.data._settings[kind] : [];
          if (!arr.some((x) => keyOf(x) === valKey)) {
            arr.push(val);
            d.data._settings[kind] = arr.slice(0, 80);
            d.at = Date.now();
            await store.setJSON("d:" + uid, d);
            updatedUsers++;
          }
        }
        return reply(req, 200, { ok: true, updatedUsers });
      }

      if (req.method === "DELETE" && path === "admin/user") {
        const uid = String(reqUrl.searchParams.get("id") || "").trim();
        const u = uid ? await store.get("id:" + uid, { type: "json" }) : null;
        if (!u) return reply(req, 404, { error: "User not found." });
        if (u.username === ADMIN) return reply(req, 400, { error: "Cannot delete the primary 3body admin account." });
        await store.delete("id:" + u.id);
        await store.delete("d:" + u.id);
        await store.delete("u:" + u.username);
        await store.delete("e:" + u.email);
        return reply(req, 200, { ok: true });
      }

      return reply(req, 404, { error: "Unknown admin endpoint." });
    }
    if (req.method === "POST" && path === "logout") {
      await store.delete("s:" + s.token);
      return reply(req, 200, { ok: true });
    }
    if (req.method === "POST" && path === "password") {
      const b = await readJson(req);
      if (!b) return reply(req, 400, { error: "Bad request." });
      if (!sameHash(hashPw(String(b.current || ""), meUser.salt), meUser.hash)) return reply(req, 401, { error: "Current password is wrong." });
      if (!validPassword(b.next)) return reply(req, 400, { error: "New password must be at least 8 characters." });
      meUser.salt = crypto.randomBytes(16).toString("hex");
      meUser.hash = hashPw(b.next, meUser.salt);
      await store.setJSON("id:" + meUser.id, meUser);
      return reply(req, 200, { ok: true });
    }
    return reply(req, 404, { error: "Not found." });
  } catch (e) {
    console.error(e);
    return reply(req, 500, { error: "Server error. Try again." });
  }
};

export const config = { path: "/api/*" };
