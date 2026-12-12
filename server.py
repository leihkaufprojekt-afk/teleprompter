#!/usr/bin/env python3
"""Lokaler Server für den Teleprompter auf dem Laptop.

Liefert die App aus und speichert jede Aufnahme direkt in den Ordner
TELEPROMPTER/Aufnahmen. Nur von diesem Rechner aus erreichbar (127.0.0.1).
"""
import json
import os
import re
import sys
import threading
import time
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

ROOT = os.path.dirname(os.path.abspath(__file__))
SAVE_DIR = os.path.join(ROOT, "Aufnahmen")
PORT = int(os.environ.get("PORT", "8765"))

# Selbst-Beenden: Die geöffnete Seite meldet sich regelmäßig ("Herzschlag").
# Wird der Tab geschlossen, schickt sie "bye" – dann endet der Server nach kurzer Zeit.
STATE = {"last": time.time(), "bye": None, "uploads": 0}
BYE_GRACE = 5         # Sekunden nach dem Schließen des Tabs (Neuladen bleibt möglich)
IDLE_TIMEOUT = 240    # Sekunden ohne Lebenszeichen -> beenden


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def _json(self, code, data):
        body = json.dumps(data).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/alive":  # Abfrage der Dock-App: zählt nicht als Lebenszeichen der Seite
            return self._json(200, {"ok": True})
        STATE["last"] = time.time()
        STATE["bye"] = None
        if path == "/api/ping":
            return self._json(200, {"ok": True, "folder": SAVE_DIR})
        return super().do_GET()

    def do_POST(self):
        url = urlparse(self.path)
        STATE["last"] = time.time()
        if url.path == "/api/bye":
            STATE["bye"] = time.time()
            return self._json(200, {"ok": True})
        if url.path == "/api/quit":
            self._json(200, {"ok": True})
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return
        STATE["bye"] = None
        if url.path != "/api/save":
            return self._json(404, {"ok": False})
        name = parse_qs(url.query).get("name", ["aufnahme.webm"])[0]
        name = re.sub(r"[^A-Za-z0-9._-]", "_", os.path.basename(name)) or "aufnahme.webm"
        if not name.lower().endswith((".mp4", ".webm", ".mov")):
            name += ".webm"
        length = int(self.headers.get("Content-Length", "0"))
        os.makedirs(SAVE_DIR, exist_ok=True)
        path = os.path.join(SAVE_DIR, name)
        base, ext = os.path.splitext(path)
        i = 2
        while os.path.exists(path):
            path = f"{base}-{i}{ext}"
            i += 1
        remaining = length
        STATE["uploads"] += 1
        try:
            self._receive(path, remaining)
        finally:
            STATE["uploads"] -= 1
            STATE["last"] = time.time()
        print(f"Gespeichert: {path}")
        return self._json(200, {"ok": True, "path": path, "file": os.path.basename(path)})

    def _receive(self, path, remaining):
        with open(path, "wb") as f:
            while remaining > 0:
                chunk = self.rfile.read(min(1 << 20, remaining))
                if not chunk:
                    break
                f.write(chunk)
                remaining -= len(chunk)

    def log_message(self, fmt, *args):
        pass


def watchdog(server):
    while True:
        time.sleep(1)
        if STATE["uploads"]:
            continue
        now = time.time()
        bye = STATE["bye"]
        if (bye and now - bye > BYE_GRACE) or now - STATE["last"] > IDLE_TIMEOUT:
            print("Teleprompter geschlossen – Server beendet.")
            server.shutdown()
            return


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    threading.Thread(target=watchdog, args=(server,), daemon=True).start()
    url = f"http://localhost:{PORT}/"
    print(f"Teleprompter läuft auf {url}")
    print(f"Aufnahmen werden gespeichert in: {SAVE_DIR}")
    print("Der Server beendet sich, sobald du den Teleprompter-Tab schließt.")
    if "--open" in sys.argv:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
