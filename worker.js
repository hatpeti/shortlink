// Cloudflare Worker â€” short link click tracker â†’ Telegram channel
// Deploy at: Workers & Pages â†’ Create Worker â†’ paste this â†’ Deploy
// Add secrets/vars: BOT_TOKEN (your bot token), CHAT_ID (-1006064149398)
//
// POST /track  {"code":"...","url":"..."}
// â†’ sends:  ðŸ”— Click! code=<code> url=<url>  to the Telegram channel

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

    const text =
      "ðŸ”— Short link clicked\n" +
      "ðŸ·ï¸ Code: " + code + "\n" +
      "ðŸŒ Target: " + url + "\n" +
      "ðŸ“ Country: " + country + " | IP: " + ip;

    const tg = await fetch(
      "https://api.telegram.org/bot" + env.BOT_TOKEN + "/sendMessage",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: env.CHAT_ID, text: text, disable_web_page_preview: true }),
      }
    );

    return new Response(JSON.stringify({ ok: tg.ok }), {
      status: 200,
      headers: { ...cors, "Content-Type": "application/json" },
    });
  },
};
