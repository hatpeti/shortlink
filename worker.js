// Cloudflare Worker — l.cm-style short link backend (KV) + click tracker → Telegram
//
// KV binding: KV   (namespace id 1805968029b94aca8e13765ca03ab5fb)
// Key: link:<code>  → JSON { u:url, t:title, p:password_hash, e:expiry_ms, clicks, created, updated }
//
// Routes:
//   GET  /                     → API info
//   POST /track {code,url}     → screenshot + click info to Telegram channel
//   POST /short {url,...}      → create short link (API, same as POST /api/links)
//   GET  /api/links            → list all links (global)
//   POST /api/links {url, code?, password?, title?, expiry?}   → create link
//   PUT  /api/links/:code {url?, title?, password?, clearPassword?, expiry?} → edit link
//   DELETE /api/links/:code    → delete link
//   POST /api/resolve {code, ph?} → resolve link (password/expiry check + click count)
//   GET  /r/:code              → direct redirect (no password) / redirect to site for password
//
// Short link format (code in URL):  https://hatpeti.github.io/shortlink/#<code>

const SITE = "https://liilill.cv/";
const SITE_HTML_URL = "https://hatpeti.github.io/shortlink/index.html";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
function html(body, status = 200) {
  return new Response(body, { status, headers: { ...CORS, "Content-Type": "text/html; charset=utf-8" } });
}

// ---------- helpers ----------
async function sha256hex(s) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, "0")).join("");
}
function randHex(n) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return Array.from(a).map((x) => x.toString(16).padStart(2, "0")).join("");
}
const CODE_RE = /^[A-Za-z0-9_-]{1,32}$/;
const ALPHA = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

function parseExpiry(v) {
  if (v === null || v === undefined || v === "") return 0;
  if (typeof v === "number") return v > 1e12 ? v : v * 1000;
  const n = Number(v);
  if (!isNaN(n) && String(v).trim() !== "") return n > 1e12 ? n : n * 1000;
  const t = Date.parse(String(v));
  return isNaN(t) ? 0 : t;
}
function metaOf(lk) {
  return { u: lk.u, t: lk.t || "", e: lk.e || 0, c: lk.clicks || 0, h: lk.p ? 1 : 0, cr: lk.created || 0 };
}
async function getLink(env, code) {
  const raw = await env.KV.get("link:" + code);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}
async function putLink(env, code, lk) {
  await env.KV.put("link:" + code, JSON.stringify(lk), { metadata: metaOf(lk) });
}
async function bumpClicks(env, code, lk) {
  lk.clicks = (lk.clicks || 0) + 1;
  lk.updated = Date.now();
  await putLink(env, code, lk);
}
async function listLinks(env) {
  const out = [];
  let cursor;
  for (let i = 0; i < 5; i++) {
    const res = await env.KV.list({ prefix: "link:", cursor });
    for (const k of res.keys) {
      const m = k.metadata || {};
      out.push({ code: k.name.slice(5), u: m.u || "", t: m.t || "", e: m.e || 0, clicks: m.c || 0, h: !!m.h, created: m.cr || 0 });
    }
    if (res.list_complete) break;
    cursor = res.cursor;
  }
  out.sort((a, b) => (b.created || 0) - (a.created || 0));
  return out;
}
function normUrl(u) {
  u = String(u || "").trim();
  if (!u) return "";
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  try {
    const x = new URL(u);
    if (x.protocol !== "http:" && x.protocol !== "https:") return "";
    return x.href;
  } catch (e) { return ""; }
}
function siteOrigin(request) {
  return new URL(request.url).origin;
}
function errPage(title, msg) {
  return html(
    '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + title + '</title><style>body{font-family:system-ui,sans-serif;background:#f6f8fb;color:#1a2233;display:grid;place-items:center;min-height:100vh;margin:0}' +
    '.b{background:#fff;border:1px solid #e5e9f2;border-radius:18px;padding:28px;max-width:360px;text-align:center;box-shadow:0 12px 40px rgba(23,43,99,.12)}' +
    'a{color:#2f6bff;font-weight:700;text-decoration:none}</style></head><body><div class="b"><h2>' + title + '</h2><p>' + msg + '</p>' +
    '<p><a href="' + SITE + '">← Go to shortener</a></p></div></body></html>', 404
  );
}

// ---------- screenshot → Telegram ----------
function realImageType(buf) {
  const b = new Uint8Array(buf.slice(0, 12));
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return "image/png";
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  return "";
}
async function fetchImage(url) {
  try {
    const resp = await fetch(url, { headers: { "User-Agent": UA } });
    const ct = (resp.headers.get("content-type") || "").toLowerCase();
    if (resp.ok && /image\/(jpeg|jpg|png|webp)/.test(ct)) {
      const buf = await resp.arrayBuffer();
      const type = realImageType(buf);
      if (type && buf.byteLength > 15000) return { ok: true, bytes: buf, type };
    }
  } catch (e) {}
  return { ok: false };
}
async function tryMsShots(url) {
  const base = "https://s.wordpress.com/mshots/v1/" + encodeURIComponent(url) + "?w=800&h=500";
  for (let i = 0; i < 3; i++) {
    const r = await fetchImage(i === 0 ? base : base + "&r=" + i);
    if (r.ok) return r;
    await sleep(2000);
  }
  return { ok: false };
}
async function tryThum(url) {
  const base = "https://image.thum.io/get/fullpage/width/800/" + url;
  for (let i = 0; i < 2; i++) {
    const r = await fetchImage(i === 0 ? base : base + "?r=" + i);
    if (r.ok) return r;
    await sleep(2500);
  }
  return { ok: false };
}
async function tryMicrolink(url) {
  const u = "https://api.microlink.io/?url=" + encodeURIComponent(url) + "&screenshot=true&meta=false&embed=screenshot.url";
  for (let i = 0; i < 2; i++) {
    const r = await fetchImage(u);
    if (r.ok) return r;
    await sleep(2000);
  }
  return { ok: false };
}

async function trackClick(request, env) {
  let data = {};
  try { data = await request.json(); } catch (e) {}
  const code = String(data.code || "?").slice(0, 40);
  const url = String(data.url || "?").slice(0, 500);
  const ip = request.headers.get("CF-Connecting-IP") || "?";
  const country = request.headers.get("CF-IPCountry") || "?";

  const caption =
    "🔗 New click!\n" +
    "🏷 Code: " + code + "\n" +
    "🌐 Link: " + url + "\n" +
    "📍 " + country + " · " + ip;

  const api = "https://api.telegram.org/bot" + env.BOT_TOKEN;
  let ok = false;
  let mode = "text";

  if (/^https?:\/\//i.test(url)) {
    let shot = await tryMsShots(url);
    if (!shot.ok) shot = await tryThum(url);
    if (!shot.ok) shot = await tryMicrolink(url);
    if (shot.ok) {
      try {
        const ext = shot.type === "image/png" ? "png" : (shot.type === "image/webp" ? "webp" : "jpg");
        const form = new FormData();
        form.append("chat_id", env.CHAT_ID);
        form.append("caption", caption);
        form.append("photo", new Blob([shot.bytes], { type: shot.type }), "screenshot." + ext);
        const pr = await fetch(api + "/sendPhoto", { method: "POST", body: form });
        const pj = await pr.json().catch(() => ({}));
        ok = !!pj.ok;
        if (ok) mode = "photo";
      } catch (e) {}
    }
  }

  if (!ok) {
    try {
      const mr = await fetch(api + "/sendMessage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: env.CHAT_ID, text: caption, disable_web_page_preview: true }),
      });
      const mj = await mr.json().catch(() => ({}));
      ok = !!mj.ok;
    } catch (e) {}
  }
  return json({ ok, mode });
}

// ---------- link CRUD ----------
async function createLink(request, env) {
  if (!env.KV) return json({ ok: false, error: "kv_not_bound" }, 500);
  let b = {};
  try { b = await request.json(); } catch (e) { return json({ ok: false, error: "bad_json" }, 400); }

  const url = normUrl(b.url);
  if (!url) return json({ ok: false, error: "invalid_url" }, 400);

  let code = String(b.code || "").trim();
  if (code) {
    if (!CODE_RE.test(code)) return json({ ok: false, error: "invalid_code" }, 400);
    if (await getLink(env, code)) return json({ ok: false, error: "code_taken" }, 409);
  } else {
    for (let i = 0; i < 8; i++) {
      let c = "";
      for (let j = 0; j < 6; j++) c += ALPHA[Math.floor(Math.random() * ALPHA.length)];
      if (!(await getLink(env, c))) { code = c; break; }
    }
    if (!code) return json({ ok: false, error: "code_gen_failed" }, 500);
  }

  const now = Date.now();
  const lk = { u: url, t: String(b.title || "").trim().slice(0, 60), p: "", e: parseExpiry(b.expiry), clicks: 0, created: now, updated: now };
  if (b.password) lk.p = await sha256hex(String(b.password));
  await putLink(env, code, lk);

  return json({
    ok: true,
    code,
    short: SITE + code,
    direct: SITE + code,
    url: lk.u,
  });
}

async function editLink(request, env, code, body) {
  if (!env.KV) return json({ ok: false, error: "kv_not_bound" }, 500);
  if (!CODE_RE.test(code)) return json({ ok: false, error: "invalid_code" }, 400);
  const lk = await getLink(env, code);
  if (!lk) return json({ ok: false, error: "not_found" }, 404);

  let b = body;
  if (!b) { try { b = await request.json(); } catch (e) { b = {}; } }

  if ("url" in b) {
    const u = normUrl(b.url);
    if (!u) return json({ ok: false, error: "invalid_url" }, 400);
    lk.u = u;
  }
  if ("title" in b) lk.t = String(b.title || "").trim().slice(0, 60);
  if ("expiry" in b) lk.e = parseExpiry(b.expiry);
  if (b.clearPassword) lk.p = "";
  else if (b.password) lk.p = await sha256hex(String(b.password));
  lk.updated = Date.now();
  await putLink(env, code, lk);
  return json({ ok: true, code, url: lk.u });
}

async function deleteLink(env, code) {
  if (!env.KV) return json({ ok: false, error: "kv_not_bound" }, 500);
  if (!CODE_RE.test(code)) return json({ ok: false, error: "invalid_code" }, 400);
  const lk = await getLink(env, code);
  if (!lk) return json({ ok: false, error: "not_found" }, 404);
  await env.KV.delete("link:" + code);
  return json({ ok: true, code });
}

async function resolveLink(request, env) {
  if (!env.KV) return json({ ok: false, error: "kv_not_bound" }, 500);
  let b = {};
  try { b = await request.json(); } catch (e) { return json({ ok: false, error: "bad_json" }, 400); }
  const code = String(b.code || "").trim();
  if (!CODE_RE.test(code)) return json({ ok: false, error: "not_found" }, 404);
  const lk = await getLink(env, code);
  if (!lk) return json({ ok: false, error: "not_found" }, 404);
  if (lk.e && Date.now() > lk.e) return json({ ok: false, error: "expired" }, 200);
  if (lk.p) {
    const ph = String(b.ph || "");
    if (!ph) return json({ ok: false, needPassword: true, title: lk.t || "" });
    if (ph !== lk.p) return json({ ok: false, needPassword: true, wrong: true, title: lk.t || "" });
  }
  await bumpClicks(env, code, lk);
  return json({ ok: true, url: lk.u, clicks: lk.clicks });
}


async function serveSite() {
  try {
    const r = await fetch(SITE_HTML_URL, { cf: { cacheTtl: 60, cacheEverything: true } });
    if (r.ok) {
      return new Response(await r.text(), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=60" } });
    }
  } catch (e) {}
  return html("<!DOCTYPE html><html><head><meta charset='utf-8'><title>liilill.cv</title></head><body><h2>liilill.cv</h2><p>Site temporarily unavailable.</p></body></html>");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    if (method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    if (path === "/track") {
      if (method !== "POST") return new Response("POST /track", { status: 405, headers: CORS });
      return trackClick(request, env);
    }

    if (path === "/" || path === "/index.html") {
      if (method === "GET" && url.hostname.endsWith("liilill.cv")) return serveSite();
      return json({
        ok: true,
        service: "lcm.link shortener API",
        site: SITE,
        endpoints: {
          "POST /short": "{url, code?, password?, title?, expiry?} → create short link",
          "GET /api/links": "list all links",
          "POST /api/links": "create link",
          "PUT /api/links/:code": "edit link {url?, title?, password?, clearPassword?, expiry?}",
          "DELETE /api/links/:code": "delete link",
          "POST /api/resolve": "{code, ph?} → resolve link",
          "GET /r/:code": "direct redirect",
          "POST /track": "send click screenshot to Telegram",
        },
      });
    }

    if (path === "/short" && method === "POST") return createLink(request, env);

    if (path === "/api/links") {
      if (method === "GET") {
        if (!env.KV) return json({ ok: false, error: "kv_not_bound" }, 500);
        const links = await listLinks(env);
        return json({ ok: true, links });
      }
      if (method === "POST") {
        let peek = {};
        try { peek = await request.clone().json(); } catch (e) {}
        if (peek && peek.edit && peek.code) return editLink(request, env, String(peek.code).trim(), peek);
        return createLink(request, env);
      }
      return json({ ok: false, error: "method_not_allowed" }, 405);
    }

    if (path.startsWith("/api/links/")) {
      const code = decodeURIComponent(path.slice("/api/links/".length));
      if (method === "PUT" || method === "PATCH") return editLink(request, env, code, null);
      if (method === "DELETE") return deleteLink(env, code);
      if (method === "GET") {
        if (!env.KV) return json({ ok: false, error: "kv_not_bound" }, 500);
        const lk = await getLink(env, code);
        if (!lk) return json({ ok: false, error: "not_found" }, 404);
        return json({ ok: true, code, u: lk.u, t: lk.t || "", e: lk.e || 0, clicks: lk.clicks || 0, h: !!lk.p, created: lk.created || 0 });
      }
      return json({ ok: false, error: "method_not_allowed" }, 405);
    }

    if (path === "/api/resolve" && method === "POST") return resolveLink(request, env);

    if (path.startsWith("/r/") && method === "GET") {
      const code = decodeURIComponent(path.slice(3));
      if (!CODE_RE.test(code) || !env.KV) return errPage("Link not found", "This short link does not exist.");
      const lk = await getLink(env, code);
      if (!lk) return errPage("Link not found", "This short link does not exist.");
      if (lk.e && Date.now() > lk.e) return errPage("Link expired", "This short link is no longer active.");
      if (lk.p) return Response.redirect(SITE + "#" + code, 302);
      await bumpClicks(env, code, lk);
      return new Response(null, { status: 302, headers: { Location: lk.u, "Cache-Control": "no-store" } });
    }

    // Clean short link: /<code> → redirect (l.cm style)
    if (method === "GET" && !path.startsWith("/api/") && !path.startsWith("/r/") && path.length > 1) {
      const seg = path.slice(1);
      if (CODE_RE.test(seg) && env.KV) {
        const lk = await getLink(env, seg);
        if (!lk) return errPage("Link not found", "This short link does not exist.");
        if (lk.e && Date.now() > lk.e) return errPage("Link expired", "This short link is no longer active.");
        if (lk.p) return Response.redirect(SITE + "#" + seg, 302);
        await bumpClicks(env, seg, lk);
        return new Response(null, { status: 302, headers: { Location: lk.u, "Cache-Control": "no-store" } });
      }
      if (CODE_RE.test(seg)) return errPage("Link not found", "This short link does not exist.");
    }

    return json({ ok: false, error: "not_found" }, 404);
  },
};
