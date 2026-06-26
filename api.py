"""
API routes for the Barcode Billing POS.

All endpoints are JSON in / JSON out and mounted under /api by app.py.
Kept deliberately small in surface area to match the app's single
purpose: scan -> look up -> bill -> print. No auth, no dashboards.
"""

from __future__ import annotations

import itertools
import logging
import threading
from datetime import datetime, timezone

from flask import Blueprint, jsonify, request

from models.product import Product, ProductValidationError
from services.supabase import supabase_service, SupabaseServiceError

logger = logging.getLogger("billing.api")

api_bp = Blueprint("api", __name__)

# ----------------------------------------------------------------------
# In-memory invoice counter.
#
# This gives every checkout a human-friendly, incrementing invoice number
# (e.g. INV-20260626-0001) without requiring a dedicated Supabase
# sequence table. It resets when the process restarts, which is
# acceptable for a single-till POS; for multi-till deployments, back
# this with a Supabase RPC/sequence instead.
# ----------------------------------------------------------------------
_invoice_lock = threading.Lock()
_invoice_counter = itertools.count(1)
_invoice_day_stamp = {"date": None, "counter": None}


def _next_invoice_number() -> str:
    today = datetime.now(timezone.utc).strftime("%Y%m%d")
    with _invoice_lock:
        if _invoice_day_stamp["date"] != today:
            _invoice_day_stamp["date"] = today
            _invoice_day_stamp["counter"] = itertools.count(1)
        seq = next(_invoice_day_stamp["counter"])
    return f"INV-{today}-{seq:04d}"


def _error_response(message: str, status: int = 400, **extra):
    payload = {"success": False, "error": message}
    payload.update(extra)
    return jsonify(payload), status


# ----------------------------------------------------------------------
# Health
# ----------------------------------------------------------------------
@api_bp.route("/health", methods=["GET"])
def health():
    return jsonify(
        {
            "success": True,
            "status": "ok",
            "supabase_configured": supabase_service.is_configured(),
            "server_time": datetime.now(timezone.utc).isoformat(),
        }
    )


# ----------------------------------------------------------------------
# Product lookup (the core scan -> result flow)
# ----------------------------------------------------------------------
@api_bp.route("/products/lookup", methods=["GET"])
def lookup_product():
    """
    GET /api/products/lookup?barcode=XXXX

    Returns the matching product, or a structured 404 if the barcode
    is not recognized so the frontend can prompt to add it.
    """
    barcode = request.args.get("barcode", "").strip()
    if not barcode:
        return _error_response("Query parameter 'barcode' is required.", 400)

    try:
        product = supabase_service.get_product_by_barcode(barcode)
    except SupabaseServiceError as exc:
        logger.error("Lookup failed: %s", exc)
        return _error_response(str(exc), 503)

    if product is None:
        return _error_response(
            "Product not found for this barcode.",
            404,
            barcode=barcode,
        )

    return jsonify({"success": True, "product": product.to_dict()})


@api_bp.route("/products/search", methods=["GET"])
def search_products():
    """GET /api/products/search?q=milk — manual search fallback."""
    query = request.args.get("q", "").strip()
    if not query:
        return jsonify({"success": True, "products": []})

    try:
        results = supabase_service.search_products(query, limit=25)
    except SupabaseServiceError as exc:
        return _error_response(str(exc), 503)

    return jsonify(
        {"success": True, "products": [p.to_dict() for p in results]}
    )


@api_bp.route("/products", methods=["GET"])
def list_products():
    """GET /api/products?limit=50&offset=0 — used by an optional catalog view."""
    try:
        limit = max(1, min(int(request.args.get("limit", 50)), 200))
        offset = max(0, int(request.args.get("offset", 0)))
    except ValueError:
        return _error_response("limit and offset must be integers.", 400)

    try:
        products = supabase_service.list_products(limit=limit, offset=offset)
    except SupabaseServiceError as exc:
        return _error_response(str(exc), 503)

    return jsonify(
        {"success": True, "products": [p.to_dict() for p in products], "count": len(products)}
    )


@api_bp.route("/products", methods=["POST"])
def create_product():
    """
    POST /api/products
    Body: { barcode, product_name, price, gst, category, stock, image }

    Convenience endpoint for seeding/managing the catalog from an admin
    tool or curl, independent of the billing UI itself.
    """
    data = request.get_json(silent=True) or {}
    try:
        product = supabase_service.create_product(data)
    except ProductValidationError as exc:
        return _error_response(str(exc), 422)
    except SupabaseServiceError as exc:
        return _error_response(str(exc), 503)

    return jsonify({"success": True, "product": product.to_dict()}), 201


# ----------------------------------------------------------------------
# Checkout
# ----------------------------------------------------------------------
@api_bp.route("/checkout", methods=["POST"])
def checkout():
    """
    POST /api/checkout
    Body: {
        "items": [
            { "barcode": "8901030875027", "quantity": 2 },
            ...
        ],
        "discount": 0,
        "cashier": "Counter 1"
    }

    Re-validates every line item's price/GST/stock against Supabase at
    checkout time (never trusts cart totals computed on the client),
    computes the final bill server-side, decrements stock, and returns
    an invoice payload ready for receipt rendering/printing.
    """
    data = request.get_json(silent=True) or {}
    items = data.get("items")
    cashier = str(data.get("cashier") or "Counter 1").strip()

    try:
        discount = float(data.get("discount", 0) or 0)
    except (TypeError, ValueError):
        return _error_response("discount must be a number.", 400)

    if discount < 0:
        return _error_response("discount cannot be negative.", 400)

    if not items or not isinstance(items, list):
        return _error_response("items must be a non-empty array.", 400)

    line_items = []
    subtotal = 0.0
    gst_total = 0.0
    barcode_quantities: dict[str, int] = {}

    for raw in items:
        barcode = str((raw or {}).get("barcode", "")).strip()
        try:
            quantity = int((raw or {}).get("quantity", 0))
        except (TypeError, ValueError):
            return _error_response(f"Invalid quantity for item {barcode!r}.", 400)

        if not barcode:
            return _error_response("Every item must include a barcode.", 400)
        if quantity <= 0:
            return _error_response(f"Quantity for {barcode} must be positive.", 400)

        try:
            product = supabase_service.get_product_by_barcode(barcode)
        except SupabaseServiceError as exc:
            return _error_response(str(exc), 503)

        if product is None:
            return _error_response(
                f"Product with barcode {barcode} no longer exists.", 409
            )

        if product.stock < quantity:
            return _error_response(
                f"Insufficient stock for '{product.product_name}'. "
                f"Available: {product.stock}, requested: {quantity}.",
                409,
                barcode=barcode,
                available_stock=product.stock,
            )

        line_subtotal = round(product.price * quantity, 2)
        line_gst = round(product.gst_amount() * quantity, 2)

        subtotal += line_subtotal
        gst_total += line_gst
        barcode_quantities[barcode] = barcode_quantities.get(barcode, 0) + quantity

        line_items.append(
            {
                "barcode": product.barcode,
                "product_name": product.product_name,
                "category": product.category,
                "quantity": quantity,
                "unit_price": product.price,
                "gst_percent": product.gst,
                "gst_amount": line_gst,
                "line_subtotal": line_subtotal,
                "line_total": round(line_subtotal + line_gst, 2),
            }
        )

    subtotal = round(subtotal, 2)
    gst_total = round(gst_total, 2)

    if discount > subtotal + gst_total:
        return _error_response("Discount cannot exceed the bill total.", 400)

    grand_total = round(subtotal + gst_total - discount, 2)
    item_count = sum(barcode_quantities.values())

    # Decrement stock now that the bill is confirmed valid.
    try:
        supabase_service.decrement_stock_bulk(barcode_quantities)
    except SupabaseServiceError as exc:
        logger.error("Stock decrement failed post-checkout: %s", exc)
        # We still return the invoice — the sale is valid even if the
        # stock write had a transient failure; this is logged for
        # reconciliation rather than blocking the cashier.

    invoice_number = _next_invoice_number()
    now = datetime.now(timezone.utc)

    invoice = {
        "invoice_number": invoice_number,
        "date": now.strftime("%Y-%m-%d"),
        "time": now.strftime("%H:%M:%S"),
        "timestamp": now.isoformat(),
        "cashier": cashier,
        "items": line_items,
        "item_count": item_count,
        "subtotal": subtotal,
        "gst_total": gst_total,
        "discount": round(discount, 2),
        "grand_total": grand_total,
    }

    return jsonify({"success": True, "invoice": invoice}), 201


# ----------------------------------------------------------------------
# Error handlers scoped to this blueprint
# ----------------------------------------------------------------------
@api_bp.errorhandler(404)
def _not_found(_exc):
    return _error_response("Resource not found.", 404)


@api_bp.errorhandler(405)
def _method_not_allowed(_exc):
    return _error_response("Method not allowed.", 405)


@api_bp.errorhandler(500)
def _server_error(exc):
    logger.exception("Unhandled API error: %s", exc)
    return _error_response("Internal server error.", 500)
