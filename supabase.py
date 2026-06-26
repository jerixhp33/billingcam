"""
Supabase service layer.

Wraps all database access to the `products` table behind a small, typed
API so that routes/api.py never talks to Supabase directly. Uses the
official `supabase-py` client. Connection details are read from
environment variables (see .env / README.md):

    SUPABASE_URL
    SUPABASE_KEY   (service role key, used server-side only)

This module is intentionally defensive: every public method catches
client/network errors and re-raises a small SupabaseServiceError so the
Flask layer can convert it into a clean JSON error response instead of
leaking stack traces.
"""

from __future__ import annotations

import os
import logging
from typing import Optional

from supabase import create_client, Client

from models.product import Product, ProductValidationError

logger = logging.getLogger("billing.supabase")

PRODUCTS_TABLE = "products"


class SupabaseServiceError(Exception):
    """Raised when a Supabase operation fails or the client is misconfigured."""


class SupabaseService:
    """
    Thin, typed wrapper around the Supabase Python client for the
    `products` table. Instantiated once and shared across requests
    (the underlying client is safe for reuse).
    """

    def __init__(self, url: Optional[str] = None, key: Optional[str] = None) -> None:
        self.url = url or os.environ.get("SUPABASE_URL", "").strip()
        self.key = key or os.environ.get("SUPABASE_KEY", "").strip()
        self._client: Optional[Client] = None

        if not self.url or not self.key:
            logger.warning(
                "SUPABASE_URL / SUPABASE_KEY not set. "
                "SupabaseService will raise on first use until configured."
            )
            return

        try:
            self._client = create_client(self.url, self.key)
        except Exception as exc:  # pragma: no cover - defensive
            logger.error("Failed to initialize Supabase client: %s", exc)
            self._client = None

    # ------------------------------------------------------------------
    # Internal helpers
    # ------------------------------------------------------------------
    @property
    def client(self) -> Client:
        if self._client is None:
            raise SupabaseServiceError(
                "Supabase is not configured. Set SUPABASE_URL and SUPABASE_KEY "
                "in your environment (.env file)."
            )
        return self._client

    def is_configured(self) -> bool:
        return self._client is not None

    # ------------------------------------------------------------------
    # Read operations
    # ------------------------------------------------------------------
    def get_product_by_barcode(self, barcode: str) -> Optional[Product]:
        """
        Look up a single product by its exact barcode.
        Returns None if no product matches (this is a normal, expected
        outcome for an unknown scan, not an error).
        """
        barcode = (barcode or "").strip()
        if not barcode:
            raise SupabaseServiceError("barcode is required for lookup.")

        try:
            response = (
                self.client.table(PRODUCTS_TABLE)
                .select("*")
                .eq("barcode", barcode)
                .limit(1)
                .execute()
            )
        except Exception as exc:
            logger.error("Supabase lookup failed for barcode=%s: %s", barcode, exc)
            raise SupabaseServiceError(f"Database lookup failed: {exc}") from exc

        rows = response.data or []
        if not rows:
            return None
        return Product.from_row(rows[0])

    def search_products(self, query: str, limit: int = 20) -> list[Product]:
        """
        Search products by name or barcode (case-insensitive partial match).
        Used by the manual search fallback when scanning isn't available.
        """
        query = (query or "").strip()
        if not query:
            return []

        try:
            response = (
                self.client.table(PRODUCTS_TABLE)
                .select("*")
                .or_(f"product_name.ilike.%{query}%,barcode.ilike.%{query}%")
                .limit(limit)
                .execute()
            )
        except Exception as exc:
            logger.error("Supabase search failed for query=%s: %s", query, exc)
            raise SupabaseServiceError(f"Database search failed: {exc}") from exc

        return [Product.from_row(row) for row in (response.data or [])]

    def list_products(self, limit: int = 100, offset: int = 0) -> list[Product]:
        """List products with simple pagination, newest first."""
        try:
            response = (
                self.client.table(PRODUCTS_TABLE)
                .select("*")
                .order("created_at", desc=True)
                .range(offset, offset + limit - 1)
                .execute()
            )
        except Exception as exc:
            logger.error("Supabase list failed: %s", exc)
            raise SupabaseServiceError(f"Database list failed: {exc}") from exc

        return [Product.from_row(row) for row in (response.data or [])]

    # ------------------------------------------------------------------
    # Write operations
    # ------------------------------------------------------------------
    def create_product(self, payload: dict) -> Product:
        """Validate and insert a new product row."""
        try:
            clean = Product.validate_payload(payload)
        except ProductValidationError:
            raise

        try:
            response = self.client.table(PRODUCTS_TABLE).insert(clean).execute()
        except Exception as exc:
            logger.error("Supabase insert failed: %s", exc)
            raise SupabaseServiceError(f"Database insert failed: {exc}") from exc

        rows = response.data or []
        if not rows:
            raise SupabaseServiceError("Insert succeeded but no row was returned.")
        return Product.from_row(rows[0])

    def update_stock(self, barcode: str, new_stock: int) -> Product:
        """Update the stock quantity for a product identified by barcode."""
        barcode = (barcode or "").strip()
        if not barcode:
            raise SupabaseServiceError("barcode is required to update stock.")
        if new_stock < 0:
            raise SupabaseServiceError("stock cannot be negative.")

        try:
            response = (
                self.client.table(PRODUCTS_TABLE)
                .update({"stock": new_stock})
                .eq("barcode", barcode)
                .execute()
            )
        except Exception as exc:
            logger.error("Supabase stock update failed for barcode=%s: %s", barcode, exc)
            raise SupabaseServiceError(f"Database update failed: {exc}") from exc

        rows = response.data or []
        if not rows:
            raise SupabaseServiceError(f"No product found with barcode {barcode}.")
        return Product.from_row(rows[0])

    def decrement_stock_bulk(self, barcode_quantities: dict[str, int]) -> list[Product]:
        """
        Decrement stock for multiple barcodes in one logical operation,
        used after a sale completes. Each entry maps barcode -> quantity sold.
        Skips silently if a barcode is not found (defensive against stale carts).
        """
        updated: list[Product] = []
        for barcode, qty in barcode_quantities.items():
            try:
                current = self.get_product_by_barcode(barcode)
                if current is None:
                    continue
                new_stock = max(0, current.stock - int(qty))
                updated.append(self.update_stock(barcode, new_stock))
            except SupabaseServiceError as exc:
                logger.warning("Skipping stock decrement for %s: %s", barcode, exc)
                continue
        return updated

    def delete_product(self, product_id: str) -> bool:
        """Delete a product by its primary key id."""
        try:
            response = (
                self.client.table(PRODUCTS_TABLE).delete().eq("id", product_id).execute()
            )
        except Exception as exc:
            logger.error("Supabase delete failed for id=%s: %s", product_id, exc)
            raise SupabaseServiceError(f"Database delete failed: {exc}") from exc

        return bool(response.data)


# Module-level singleton, imported by routes/api.py
supabase_service = SupabaseService()
