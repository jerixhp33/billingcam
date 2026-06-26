"""
Product model.

Represents a single product row from the Supabase `products` table and
provides validation, normalization, and serialization helpers used by the
API layer. Kept dependency-free (no ORM) since Supabase is accessed via
the lightweight REST client in services/supabase.py.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Optional


class ProductValidationError(ValueError):
    """Raised when product input data fails validation."""


@dataclass
class Product:
    """
    Domain model for a product.

    Fields map 1:1 to the Supabase `products` table:
        id            -> uuid / bigint primary key (assigned by DB)
        barcode       -> unique scannable code (EAN-13, EAN-8, UPC, Code128, Code39, QR)
        product_name  -> human readable name
        category      -> free-text category label
        price         -> unit price (excluding GST), stored as a float (currency units)
        gst           -> GST percentage applied to this product (e.g. 18 for 18%)
        stock         -> current stock quantity on hand
        image         -> public URL to a product image (optional)
        created_at    -> ISO timestamp, assigned by the DB on insert
    """

    barcode: str
    product_name: str
    price: float
    gst: float = 0.0
    category: Optional[str] = None
    stock: int = 0
    image: Optional[str] = None
    id: Optional[str] = None
    created_at: Optional[str] = None

    # ------------------------------------------------------------------
    # Validation
    # ------------------------------------------------------------------
    @staticmethod
    def validate_payload(data: dict) -> dict:
        """
        Validate and normalize a raw dict (e.g. from a JSON request body)
        before it is persisted. Raises ProductValidationError on failure.
        Returns a cleaned dict safe to pass to the Supabase client.
        """
        if not isinstance(data, dict):
            raise ProductValidationError("Payload must be a JSON object.")

        barcode = str(data.get("barcode", "")).strip()
        product_name = str(data.get("product_name", "")).strip()

        if not barcode:
            raise ProductValidationError("barcode is required.")
        if len(barcode) > 64:
            raise ProductValidationError("barcode must be 64 characters or fewer.")
        if not product_name:
            raise ProductValidationError("product_name is required.")
        if len(product_name) > 256:
            raise ProductValidationError("product_name must be 256 characters or fewer.")

        try:
            price = float(data.get("price", 0))
        except (TypeError, ValueError):
            raise ProductValidationError("price must be a number.")
        if price < 0:
            raise ProductValidationError("price cannot be negative.")

        try:
            gst = float(data.get("gst", 0) or 0)
        except (TypeError, ValueError):
            raise ProductValidationError("gst must be a number.")
        if gst < 0 or gst > 100:
            raise ProductValidationError("gst must be between 0 and 100.")

        try:
            stock = int(data.get("stock", 0) or 0)
        except (TypeError, ValueError):
            raise ProductValidationError("stock must be an integer.")
        if stock < 0:
            raise ProductValidationError("stock cannot be negative.")

        category = data.get("category")
        category = str(category).strip() if category else None

        image = data.get("image")
        image = str(image).strip() if image else None

        return {
            "barcode": barcode,
            "product_name": product_name,
            "price": round(price, 2),
            "gst": round(gst, 2),
            "stock": stock,
            "category": category,
            "image": image,
        }

    # ------------------------------------------------------------------
    # Construction helpers
    # ------------------------------------------------------------------
    @classmethod
    def from_row(cls, row: dict) -> "Product":
        """Build a Product instance from a raw Supabase row dict."""
        return cls(
            id=row.get("id"),
            barcode=row.get("barcode", ""),
            product_name=row.get("product_name", ""),
            category=row.get("category"),
            price=float(row.get("price") or 0),
            gst=float(row.get("gst") or 0),
            stock=int(row.get("stock") or 0),
            image=row.get("image"),
            created_at=row.get("created_at"),
        )

    # ------------------------------------------------------------------
    # Serialization
    # ------------------------------------------------------------------
    def to_dict(self) -> dict:
        """Serialize to a plain dict suitable for JSON responses."""
        return {
            "id": self.id,
            "barcode": self.barcode,
            "product_name": self.product_name,
            "category": self.category,
            "price": round(float(self.price), 2),
            "gst": round(float(self.gst), 2),
            "stock": self.stock,
            "image": self.image,
            "created_at": self.created_at,
        }

    def price_with_gst(self) -> float:
        """Unit price including GST, rounded to 2 decimal places."""
        return round(self.price * (1 + (self.gst / 100.0)), 2)

    def gst_amount(self) -> float:
        """GST amount for a single unit, rounded to 2 decimal places."""
        return round(self.price * (self.gst / 100.0), 2)

    def is_in_stock(self) -> bool:
        return self.stock > 0


def utc_now_iso() -> str:
    """Current UTC timestamp in ISO-8601 format, used for invoice numbers etc."""
    return datetime.now(timezone.utc).isoformat()
