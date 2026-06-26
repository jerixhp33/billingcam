/**
 * cart.js
 * ----------------------------------------------------------------------
 * Owns all cart state: line items, quantities, discount, and derived
 * totals (subtotal / GST / grand total). Emits a 'cart:change' custom
 * event on every mutation so app.js / index.html can react (badge
 * counts, checkout button state, rendering) without this module
 * knowing about the DOM at all.
 * ----------------------------------------------------------------------
 */

const Cart = (() => {
  /** @type {Map<string, {barcode, product_name, category, price, gst, image, quantity, stock}>} */
  const items = new Map();
  let discount = 0;

  const STORAGE_KEY = 'billing_cart_v1';

  // ------------------------------------------------------------------
  // Persistence (survives accidental reload mid-bill).
  // ------------------------------------------------------------------
  function persist() {
    try {
      const data = {
        items: Array.from(items.values()),
        discount,
      };
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      /* storage unavailable (private mode etc.) — fail silently */
    }
  }

  function restore() {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const data = JSON.parse(raw);
      (data.items || []).forEach((item) => items.set(item.barcode, item));
      discount = Number(data.discount) || 0;
    } catch {
      /* corrupted or unavailable — start fresh */
    }
  }

  function emitChange() {
    persist();
    document.dispatchEvent(new CustomEvent('cart:change', { detail: getSummary() }));
  }

  // ------------------------------------------------------------------
  // Mutations
  // ------------------------------------------------------------------

  /**
   * Add a product to the cart, or increment quantity if it already
   * exists. Returns { isNew, item } so callers can show different
   * feedback for "added" vs "quantity increased".
   */
  function addProduct(product, qty = 1) {
    const barcode = product.barcode;
    const existing = items.get(barcode);

    if (existing) {
      existing.quantity += qty;
      emitChange();
      return { isNew: false, item: existing };
    }

    const item = {
      barcode: product.barcode,
      product_name: product.product_name,
      category: product.category || null,
      price: Number(product.price) || 0,
      gst: Number(product.gst) || 0,
      image: product.image || null,
      stock: Number.isFinite(product.stock) ? product.stock : null,
      quantity: qty,
    };
    items.set(barcode, item);
    emitChange();
    return { isNew: true, item };
  }

  function increment(barcode, by = 1) {
    const item = items.get(barcode);
    if (!item) return;
    item.quantity += by;
    emitChange();
  }

  function decrement(barcode, by = 1) {
    const item = items.get(barcode);
    if (!item) return;
    item.quantity -= by;
    if (item.quantity <= 0) {
      items.delete(barcode);
    }
    emitChange();
  }

  function setQuantity(barcode, qty) {
    const item = items.get(barcode);
    if (!item) return;
    if (qty <= 0) {
      items.delete(barcode);
    } else {
      item.quantity = qty;
    }
    emitChange();
  }

  function removeItem(barcode) {
    items.delete(barcode);
    emitChange();
  }

  function clear() {
    items.clear();
    discount = 0;
    emitChange();
  }

  function setDiscount(value) {
    const num = Number(value);
    discount = Number.isFinite(num) && num >= 0 ? num : 0;
    emitChange();
  }

  function getDiscount() {
    return discount;
  }

  // ------------------------------------------------------------------
  // Derived data
  // ------------------------------------------------------------------
  function getItems() {
    return Array.from(items.values());
  }

  function hasItem(barcode) {
    return items.has(barcode);
  }

  function getItem(barcode) {
    return items.get(barcode) || null;
  }

  function isEmpty() {
    return items.size === 0;
  }

  function round2(n) {
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  /**
   * Computes subtotal, GST, item count, and grand total from current
   * line items. Mirrors the server-side calculation in routes/api.py
   * so the UI can show a live total before checkout confirms it.
   */
  function getSummary() {
    let subtotal = 0;
    let gstTotal = 0;
    let itemCount = 0;

    for (const item of items.values()) {
      const lineSubtotal = item.price * item.quantity;
      const lineGst = item.price * (item.gst / 100) * item.quantity;
      subtotal += lineSubtotal;
      gstTotal += lineGst;
      itemCount += item.quantity;
    }

    subtotal = round2(subtotal);
    gstTotal = round2(gstTotal);
    const safeDiscount = Math.min(discount, subtotal + gstTotal);
    const grandTotal = round2(subtotal + gstTotal - safeDiscount);

    return {
      items: getItems(),
      itemCount,
      subtotal,
      gstTotal,
      discount: round2(safeDiscount),
      grandTotal,
      isEmpty: items.size === 0,
    };
  }

  /** Builds the payload shape expected by POST /api/checkout */
  function toCheckoutPayload(cashier) {
    return {
      items: getItems().map((i) => ({ barcode: i.barcode, quantity: i.quantity })),
      discount: getDiscount(),
      cashier: cashier || 'Counter 1',
    };
  }

  restore();

  return {
    addProduct,
    increment,
    decrement,
    setQuantity,
    removeItem,
    clear,
    setDiscount,
    getDiscount,
    getItems,
    hasItem,
    getItem,
    isEmpty,
    getSummary,
    toCheckoutPayload,
  };
})();

window.Cart = Cart;
