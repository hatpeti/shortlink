// Cloudflare Worker — short link click tracker → Telegram channel
// On click: fetches a real screenshot of the target page (retries while mshots
// returns its "Generating Preview..." GIF placeholder), then sends the JPEG
// + click info caption to the Telegram channel. Falls back to a text message.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getRealScreenshot(url) {
  const shotUrl = "https://s.wordpress.com/mshots/v1/" + encodeURIComponent(url) + "?w=800&h=500";
  for (let i = 0; i < 8; i++) {
    try {
      // Cache-buster only on retries so the first new URL gets generated
      const resp = await fetch(i === 0 ? shotUrl : shotUrl + "&r=" + i, { cf: { cacheTtl: 0, cacheEverything: false } });
      const ct = (resp.headers.get("content-type") || "").toLowerCase();
      if (resp.ok && /image\/(jpeg|jpg|png|webp)/.test(ct)) {
        const buf = await resp.arrayBuffer();
        if (buf.byteLength > 12000) {   // placeholder GIF is ~8.7 KB
          return { ok: true, bytes: buf, type: ct.split(";")[0], tries: i + 1 };
        }
      }
    } catch (e) {}
    await sleep(2500);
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
    let shotInfo = "none";

    if (/^https?:\/\//i.test(url)) {
      try {
        const shot = await getRealScreenshot(url);
        shotInfo = shot.ok ? ("jpeg " + shot.bytes.byteLength + "B tries=" + shot.tries) : "not-ready";
        if (shot.ok) {
          const form = new FormData();
          form.append("chat_id", env.CHAT_ID);
          form.append("caption", caption);
          form.append("photo", new Blob([shot.bytes], { type: shot.type || "image/jpeg" }), "screenshot.jpg");
          const pr = await fetch(api + "/sendPhoto", { method: "POST", body: form });
          const pj = await pr.json().catch(() => ({}));
          ok = !!pj.ok;
        }
      } catch (e) { shotInfo = "error:" + e.message; }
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

    return new Response(JSON.stringify({ ok, shot: shotInfo }), {
      status: 200,
      headers: { ...cors, "Content-Type": "application/json" },
    });
  },
};
