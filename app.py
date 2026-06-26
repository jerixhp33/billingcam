"""
Barcode Billing POS — Flask application entrypoint.

Single-purpose app: serve the billing UI and expose the JSON API that
backs scanning, cart checkout, and receipt data. No auth, no dashboard,
no extra pages by design.

Run locally:
    pip install -r requirements.txt
    cp .env.example .env   # then fill in SUPABASE_URL / SUPABASE_KEY
    python app.py

Production:
    gunicorn -w 4 -b 0.0.0.0:8000 app:app
"""

from __future__ import annotations

import logging
import os

from flask import Flask, jsonify, render_template, request, send_from_directory
from flask_cors import CORS

from dotenv import load_dotenv

load_dotenv()  # loads .env into os.environ before anything reads it

from routes.api import api_bp  # noqa: E402  (import after load_dotenv on purpose)


def create_app() -> Flask:
    app = Flask(__name__, static_folder="static", template_folder="templates")

    app.config["JSON_SORT_KEYS"] = False
    app.config["MAX_CONTENT_LENGTH"] = 2 * 1024 * 1024  # 2MB JSON body cap

    log_level = os.environ.get("LOG_LEVEL", "INFO").upper()
    logging.basicConfig(
        level=log_level,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    )

    # CORS is permissive on /api/* only — this is a same-origin web app,
    # but kept open for local development against a separate dev server
    # (e.g. live-reload) and for the optional admin/seed script.
    CORS(app, resources={r"/api/*": {"origins": "*"}})

    app.register_blueprint(api_bp, url_prefix="/api")

    # ------------------------------------------------------------------
    # Page route — the entire UI is this one template.
    # ------------------------------------------------------------------
    @app.route("/")
    def index():
        return render_template("index.html")

    # ------------------------------------------------------------------
    # PWA assets served from project root (required to be at the root
    # scope, not under /static, for correct manifest/service-worker scope).
    # ------------------------------------------------------------------
    @app.route("/manifest.json")
    def manifest():
        return send_from_directory(app.static_folder, "manifest.json")

    @app.route("/service-worker.js")
    def service_worker():
        response = send_from_directory(app.static_folder, "service-worker.js")
        response.headers["Service-Worker-Allowed"] = "/"
        response.headers["Cache-Control"] = "no-cache"
        return response

    @app.after_request
    def add_security_headers(response):
        # Camera/microphone permissions are required for BarcodeDetector
        # scanning; everything else is locked down sensibly for a
        # same-origin POS app served over HTTPS.
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "SAMEORIGIN"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["Permissions-Policy"] = (
            "camera=(self), microphone=(), geolocation=(), "
            "bluetooth=(self), usb=(self)"
        )
        return response

    @app.errorhandler(404)
    def not_found(_exc):
        # /api/* 404s are already handled as JSON by api_bp's own
        # errorhandler. Any other unmatched route (e.g. a stale PWA
        # deep link) falls back to the app shell instead of a bare
        # error page, since this is a single-page application.
        if request.path.startswith("/api/"):
            return jsonify({"success": False, "error": "Resource not found."}), 404
        return render_template("index.html"), 200

    return app


app = create_app()


if __name__ == "__main__":
    debug = os.environ.get("FLASK_DEBUG", "false").lower() == "true"
    port = int(os.environ.get("PORT", 5000))
    host = os.environ.get("HOST", "0.0.0.0")
    app.run(host=host, port=port, debug=debug)
