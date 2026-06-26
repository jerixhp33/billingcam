/**
 * api.js
 * ----------------------------------------------------------------------
 * Thin fetch wrapper around the Flask JSON API. No external dependencies.
 * Every method returns a parsed JS object and throws an ApiError on
 * failure so callers can branch on `.status` / `.payload`.
 * ----------------------------------------------------------------------
 */

class ApiError extends Error {
  constructor(message, status, payload) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload || null;
  }
}

const BillingAPI = (() => {
  const BASE = '/api';
  const DEFAULT_TIMEOUT_MS = 10000;

  async function request(path, options = {}) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), options.timeout || DEFAULT_TIMEOUT_MS);

    let response;
    try {
      response = await fetch(`${BASE}${path}`, {
        method: options.method || 'GET',
        headers: {
          'Content-Type': 'application/json',
          ...(options.headers || {}),
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timeoutId);
      if (err.name === 'AbortError') {
        throw new ApiError('Request timed out. Check your connection.', 0, null);
      }
      throw new ApiError('Network error — server unreachable.', 0, null);
    }
    clearTimeout(timeoutId);

    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok) {
      const message = (data && data.error) || `Request failed (${response.status}).`;
      throw new ApiError(message, response.status, data);
    }

    return data;
  }

  return {
    /** GET /api/health */
    health() {
      return request('/health');
    },

    /** GET /api/products/lookup?barcode=... — core scan-to-product flow */
    lookupByBarcode(barcode) {
      const q = encodeURIComponent(barcode);
      return request(`/products/lookup?barcode=${q}`);
    },

    /** GET /api/products/search?q=... — manual fallback search */
    searchProducts(query) {
      const q = encodeURIComponent(query);
      return request(`/products/search?q=${q}`);
    },

    /** GET /api/products?limit=&offset= */
    listProducts(limit = 50, offset = 0) {
      return request(`/products?limit=${limit}&offset=${offset}`);
    },

    /** POST /api/products — create a new catalog entry */
    createProduct(payload) {
      return request('/products', { method: 'POST', body: payload });
    },

    /**
     * POST /api/checkout
     * payload: { items: [{barcode, quantity}], discount, cashier }
     */
    checkout(payload) {
      return request('/checkout', { method: 'POST', body: payload, timeout: 15000 });
    },
  };
})();

window.BillingAPI = BillingAPI;
window.ApiError = ApiError;
