#!/usr/bin/env python3
"""Local server for the Travian Off Planner.

Serves the planner files and lets the page save plans into ./plans/.

    python3 server.py            # http://localhost:8000
    python3 server.py 8080       # other port

Endpoints:
    GET    /api/plans          -> saved plan files with name / land time
    PUT    /api/plans/<name>   body = plan JSON  -> writes plans/<name>.json
    DELETE /api/plans/<name>   -> deletes plans/<name>.json
The plan files themselves are served as static files under /plans/.
Only listens on 127.0.0.1.
"""
import json
import re
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parent
PLANS = ROOT / "plans"
MAX_BODY = 5 * 1024 * 1024


def safe_name(name: str) -> str:
    """Turn a plan name into a safe file name (no paths, no odd characters)."""
    name = re.sub(r"[^\w.\- ]+", "_", name).strip(" .")
    return name[:100] or "plan"


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        # Always revalidate, so the browser never runs a stale mix of old and new files
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def _json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.rstrip("/") == "/api/plans":
            PLANS.mkdir(exist_ok=True)
            plans = []
            for p in sorted(PLANS.glob("*.json")):
                try:
                    data = json.loads(p.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    continue
                if not isinstance(data, dict) or data.get("format") != "travian-off-plan":
                    continue
                plans.append({
                    "file": p.name,
                    "name": data.get("name") or p.stem,
                    "landMs": data.get("landMs"),
                    "savedAt": data.get("exportedAt") or int(p.stat().st_mtime * 1000),
                })
            return self._json(200, {"ok": True, "plans": plans})
        return super().do_GET()

    def do_DELETE(self):
        m = re.fullmatch(r"/api/plans/([^/]+)", self.path)
        if not m:
            return self._json(404, {"ok": False, "error": "not found"})
        path = PLANS / (safe_name(unquote(m.group(1))) + ".json")
        if not path.is_file():
            return self._json(404, {"ok": False, "error": "no such plan"})
        path.unlink()
        return self._json(200, {"ok": True})

    def do_PUT(self):
        m = re.fullmatch(r"/api/plans/([^/]+)", self.path)
        if not m:
            return self._json(404, {"ok": False, "error": "not found"})
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY:
            return self._json(400, {"ok": False, "error": "bad size"})
        try:
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict) or data.get("format") != "travian-off-plan":
                raise ValueError("not a plan")
        except ValueError as e:
            return self._json(400, {"ok": False, "error": str(e)})
        PLANS.mkdir(exist_ok=True)
        path = PLANS / (safe_name(unquote(m.group(1))) + ".json")
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
        tmp.replace(path)
        return self._json(200, {"ok": True, "file": f"plans/{path.name}"})


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"Off Planner on http://localhost:{port}  (plans are saved to {PLANS})")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
