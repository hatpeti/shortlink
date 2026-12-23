// Cloudflare Worker — short link click tracker → Telegram channel
// On click: sends a screenshot of the target page + click info to the Telegram channel.
//
// POST /track  {"code":"...","url":"..."}
// → sendPhoto(screenshot of url via mshots, caption = click info) ; fallback to sendMessage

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

    // Screenshot of the target page (free mshots service) → sendPhoto
    if (/^https?:\/\//i.test(url)) {
      try {
        const shot = "https://s.wordpress.com/mshots/v1/" + encodeURIComponent(url) + "?w=800&h=500";
        const pr = await fetch(api + "/sendPhoto", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: env.CHAT_ID, photo: shot, caption: caption }),
        });
        const pj = await pr.json().catch(() => ({}));
        ok = !!pj.ok;
      } catch (e) {}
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

    return new Response(JSON.stringify({ ok }), {
      status: 200,
      headers: { ...cors, "Content-Type": "application/json" },
    });
  },
};
