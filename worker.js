// Cloudflare Worker — short link click tracker → Telegram channel
// On click: sends a screenshot of the target page + click info to the Telegram channel.
//
// POST /track  {"code":"...","url":"..."}
// → screenshot (mshots with browser UA; retries while "Generating Preview" placeholder)
//   + caption → sendPhoto; fallback: thum.io; final fallback: sendMessage text.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

async function tryMsShots(url) {
  const base = "https://s.wordpress.com/mshots/v1/" + encodeURIComponent(url) + "?w=800&h=500";
  for (let i = 0; i < 6; i++) {
    try {
      const resp = await fetch(i === 0 ? base : base + "&r=" + i, { headers: { "User-Agent": UA } });
      const ct = (resp.headers.get("content-type") || "").toLowerCase();
      if (resp.ok && /image\/(jpeg|jpg|png|webp)/.test(ct)) {
        const buf = await resp.arrayBuffer();
        if (buf.byteLength > 12000) {   // placeholder "Generating Preview..." GIF is ~8.7 KB
          return { ok: true, bytes: buf, type: ct.split(";")[0] };
        }
      }
    } catch (e) {}
    await sleep(2500);
  }
  return { ok: false };
}

async function tryThum(url) {
  try {
    const resp = await fetch("https://image.thum.io/get/nojs/width/800/" + url, { headers: { "User-Agent": UA } });
    const ct = (resp.headers.get("content-type") || "").toLowerCase();
    if (resp.ok && ct.startsWith("image/")) {
      const buf = await resp.arrayBuffer();
      if (buf.byteLength > 12000) return { ok: true, bytes: buf, type: ct.split(";")[0] };
    }
  } catch (e) {}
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
      if (shot.ok) {
        try {
          const form = new FormData();
          form.append("chat_id", env.CHAT_ID);
          form.append("caption", caption);
          form.append("photo", new Blob([shot.bytes], { type: shot.type || "image/jpeg" }), "screenshot.jpg");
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
