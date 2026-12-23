"""Tiny URL shortener API (l.cm style) - Python stdlib only, no dependencies.

Endpoints:
  POST /api/shorten   {"url": "https://..."}  -> {"short": "...", "code": "...", "original": "..."}
  GET  /<code>        -> 302 redirect to the original URL
  GET  /api/stats/<code> -> {"code": ..., "url": ..., "clicks": n}

CORS is open (Access-Control-Allow-Origin: *) so ANY website can call this API.
"""
import json
import random
import string
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

STORE = {}  # code -> {"url": str, "clicks": int}
LOCK = threading.Lock()
HOST, PORT = "localhost", 8765
BASE = f"http://{HOST}:{PORT}"


def gen_code(n=5):
    return "".join(random.choices(string.ascii_letters + string.digits, k=n))


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, body, ctype="application/json"):
        data = body.encode() if isinstance(body, str) else body
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()
        if data:
            self.wfile.write(data)

    def do_OPTIONS(self):  # CORS preflight
        self._send(204, "")

    def do_GET(self):
        path = self.path.strip("/")
        if path.startswith("api/stats/"):
            code = path[len("api/stats/"):]
            with LOCK:
                rec = STORE.get(code)
            if not rec:
                return self._send(404, json.dumps({"error": "short code not found"}))
            return self._send(200, json.dumps({"code": code, **rec}))
        if not path or "/" in path:
            return self._send(404, json.dumps({"error": "not found"}))
        code = path
        with LOCK:
            if code not in STORE:
                return self._send(404, json.dumps({"error": "short code not found"}))
            STORE[code]["clicks"] += 1
            url = STORE[code]["url"]
        self.send_response(302)
        self.send_header("Location", url)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_POST(self):
        if self.path != "/api/shorten":
            return self._send(404, json.dumps({"error": "use POST /api/shorten"}))
        length = int(self.headers.get("Content-Length", 0) or 0)
        try:
            body = json.loads(self.rfile.read(length) or b"{}")
        except Exception:
            return self._send(400, json.dumps({"error": "invalid JSON body"}))
        url = str(body.get("url") or "").strip()
        if not url.startswith(("http://", "https://")):
            return self._send(400, json.dumps({"error": "url must start with http:// or https://"}))
        code = str(body.get("code") or "").strip() or gen_code()
        with LOCK:
            if code in STORE:
                return self._send(409, json.dumps({"error": "code already taken, pick another"}))
            STORE[code] = {"url": url, "clicks": 0}
        return self._send(201, json.dumps({"short": f"{BASE}/{code}", "code": code, "original": url}))

    def log_message(self, fmt, *args):  # quiet logs
        pass


if __name__ == "__main__":
    server = HTTPServer((HOST, PORT), Handler)
    print(f"Shortener API running at {BASE}")
    server.serve_forever()