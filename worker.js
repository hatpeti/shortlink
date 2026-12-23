// Cloudflare Worker — short link click tracker → Telegram channel
// On click: sends a screenshot of the target page + click info to the Telegram channel.
//
// POST /track  {"code":"...","url":"..."}
// Screenshot sources (first real JPEG/PNG/WebP wins):
//   1. mshots (WordPress)  — needs 1-2 tries; rate-limits (429) quickly on fresh URLs
//   2. thum.io fullpage    — real PNG even for fresh URLs
//   3. microlink           — real PNG screenshot (rate-limited occasionally)
// Fallback: sendMessage text.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

// Only accept real JPEG / PNG / WebP bytes (reject "Generating Preview" GIFs / HTML errors)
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

export default {
  async fetch(request, env) {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== "POST") {
      return new Response("POST /track", { status: 405, headers: cors });
    }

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

    // Fallback: plain text message if the screenshot could not be sent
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

    return new Response(JSON.stringify({ ok, mode }), {
      status: 200,
      headers: { ...cors, "Content-Type": "application/json" },
    });
  },
};
