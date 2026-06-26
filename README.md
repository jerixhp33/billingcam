# Billing — Premium Barcode Billing POS

A mobile-first, single-purpose barcode billing point-of-sale. Open the app,
the camera starts automatically, scan a product, it lands in the cart,
totals update instantly, checkout and print a receipt — that's the whole
product. No login, no dashboard, no extra pages.

Built with a liquid-glass / white-marble visual language: frosted glass
cards, soft shadows, gradient borders, and smooth 60fps motion throughout.

---

## Tech Stack

| Layer        | Technology                                                        |
|--------------|---------------------------------------------------------------------|
| Frontend     | HTML5, CSS3, Vanilla JavaScript (ES6, no build step)                |
| Backend      | Python 3.11+, Flask                                                  |
| Database     | Supabase (PostgreSQL)                                                |
| Scanning     | Native `BarcodeDetector` API, with a ZXing-js fallback               |
| Printing     | Web Bluetooth (ESC/POS), WebUSB (ESC/POS), browser `window.print()`  |

---

## Project Structure

```
billing-system/
├── app.py                  # Flask entrypoint — page route + API blueprint registration
├── requirements.txt
├── .env                     # Supabase credentials & store defaults (fill in your own)
├── README.md
├── templates/
│   └── index.html           # The entire UI — single page
├── static/
│   ├── css/style.css        # Glassmorphism / marble design system
│   ├── js/
│   │   ├── api.js           # Fetch wrapper for the Flask API
│   │   ├── cart.js          # Cart state, totals, persistence
│   │   ├── scanner.js       # Camera + BarcodeDetector/ZXing engine
│   │   ├── print.js         # Receipt rendering + Bluetooth/USB/browser printing
│   │   └── app.js           # Orchestrator — wires DOM, gestures, sheets, toasts
│   ├── sounds/
│   │   ├── scan.mp3
│   │   └── success.mp3
│   ├── manifest.json        # PWA manifest
│   └── service-worker.js    # App-shell caching (API calls are never cached)
├── services/
│   └── supabase.py          # All Supabase reads/writes live here
├── routes/
│   └── api.py                # /api/* endpoints (lookup, search, checkout, etc.)
└── models/
    └── product.py            # Product dataclass + validation
```

---

## 1. Supabase Setup

Create a new Supabase project, then run this SQL in the SQL Editor to
create the `products` table:

```sql
create table public.products (
  id           uuid primary key default gen_random_uuid(),
  barcode      text not null unique,
  product_name text not null,
  category     text,
  price        numeric(10, 2) not null check (price >= 0),
  gst          numeric(5, 2) not null default 0 check (gst >= 0 and gst <= 100),
  stock        integer not null default 0 check (stock >= 0),
  image        text,
  created_at   timestamptz not null default now()
);

create index products_barcode_idx on public.products (barcode);
create index products_name_trgm_idx on public.products using gin (product_name gin_trgm_ops);

-- Optional: enable the trigram extension for fast ILIKE search
create extension if not exists pg_trgm;
```

Grab your **Project URL** and **service_role key** from
Project Settings → API, and place them in `.env`:

```
SUPABASE_URL=https://your-project-ref.supabase.co
SUPABASE_KEY=your-service-role-key
```

> The service role key is used server-side only (in `services/supabase.py`)
> and is never sent to the browser.

### Seeding sample products

You can insert products directly in the Supabase Table Editor, via SQL,
or by calling the app's own API once it's running:

```bash
curl -X POST http://localhost:5000/api/products \
  -H "Content-Type: application/json" \
  -d '{
    "barcode": "8901030875027",
    "product_name": "Parle-G Biscuits 100g",
    "category": "Snacks",
    "price": 10,
    "gst": 18,
    "stock": 100
  }'
```

The billing screen itself also lets a cashier add a brand-new product on
the spot the first time an unrecognized barcode is scanned.

---

## 2. Run Locally

```bash
cd billing-system
python3 -m venv venv
source venv/bin/activate          # Windows: venv\Scripts\activate

pip install -r requirements.txt

cp .env .env.local                 # or just edit .env directly
# fill in SUPABASE_URL and SUPABASE_KEY

python app.py
```

Open **http://localhost:5000** — on first load your browser will ask for
camera permission once; grant it and the scanner starts immediately.

> **HTTPS note:** Camera access, Web Bluetooth, and WebUSB all require a
> secure context. `localhost` is treated as secure by browsers, so local
> development works over plain HTTP. For real device testing (a phone on
> your Wi-Fi network), serve over HTTPS or use a tunnel such as `ngrok`.

---

## 3. Production Deployment

```bash
pip install -r requirements.txt
gunicorn -w 4 -b 0.0.0.0:8000 app:app
```

Put this behind a reverse proxy (nginx, Caddy, or your platform's load
balancer) terminating TLS — HTTPS is mandatory for the camera and printer
APIs to work on a real device.

Environment variables to set in production:

| Variable        | Purpose                                  |
|------------------|--------------------------------------------|
| `SUPABASE_URL`   | Your Supabase project URL                  |
| `SUPABASE_KEY`   | Supabase service role key                  |
| `FLASK_DEBUG`    | Leave unset or `false`                     |
| `LOG_LEVEL`      | `INFO` (or `WARNING` to reduce noise)      |
| `PORT` / `HOST`  | Only used by the `python app.py` dev runner; gunicorn binds via `-b` |

---

## 4. How Scanning Works

1. On load, `scanner.js` requests camera permission exactly once and
   opens the back camera (`facingMode: environment`) at 1280×720.
2. It detects whether the browser supports the native `BarcodeDetector`
   API (Chrome, Edge, Samsung Internet, Brave on Android). If so, it
   scans every animation frame using hardware-accelerated decoding.
3. If `BarcodeDetector` is unavailable (Safari/iOS, Firefox), it falls
   back to **ZXing-js**, decoding frames pulled onto an offscreen canvas
   roughly 5–6 times per second — fast enough for a held-still barcode
   while keeping CPU usage low on older phones.
4. A 1.5-second duplicate-suppression window prevents the same barcode
   from being added twice from a single, lingering scan.
5. Every successful scan triggers: a green pulse animation on the scan
   frame, a short vibration (`navigator.vibrate`), and a scan beep.
6. The decoded barcode is sent to `GET /api/products/lookup?barcode=...`.
   A match is added straight to the cart (or its quantity is bumped if
   already present); no match opens a "product not found" sheet so the
   cashier can add it on the spot.

Supported symbologies: **EAN-13, EAN-8, UPC-A, UPC-E, Code128, Code39, QR.**

---

## 5. How Printing Works

`print.js` tries three paths, in order, every time "Print Receipt" is
tapped:

1. **Bluetooth** — if a printer was paired earlier from the Settings
   sheet (Web Bluetooth), raw ESC/POS bytes are streamed to its writable
   GATT characteristic in small chunks.
2. **USB** — if a printer was paired via WebUSB, the same ESC/POS byte
   stream is sent to the device's OUT endpoint.
3. **Browser print** — the universal fallback. Renders an HTML receipt
   sized exactly to 58mm or 80mm (configurable in Settings) and calls
   `window.print()`, which works with literally any printer the OS can
   see, thermal or otherwise.

The receipt includes: store name, GSTIN, address, invoice number, date,
time, cashier, every line item with quantity/price/GST, subtotal, GST,
discount, grand total, a scan-style QR graphic referencing the invoice
number, and a thank-you message.

---

## 6. API Reference

| Method | Endpoint                          | Purpose                                  |
|--------|------------------------------------|-------------------------------------------|
| GET    | `/api/health`                      | Service + Supabase configuration status   |
| GET    | `/api/products/lookup?barcode=`    | Core scan → product lookup                 |
| GET    | `/api/products/search?q=`          | Manual name/barcode search                 |
| GET    | `/api/products?limit=&offset=`     | List products (pagination)                 |
| POST   | `/api/products`                    | Create a new product                       |
| POST   | `/api/checkout`                    | Validates cart server-side, decrements stock, returns the invoice |

All checkout math (subtotal, GST, discount, grand total) is **recomputed
and re-validated server-side** against current Supabase prices and stock
at the moment of checkout — the client-side cart total shown while
shopping is a live preview, never the source of truth for the final bill.

---

## 7. Mobile & Accessibility Notes

- Pinch-zoom and double-tap zoom are disabled (`user-scalable=no` +
  `touch-action`) so the camera frame stays stable while scanning.
- `env(safe-area-inset-*)` is respected throughout, so the UI sits
  correctly behind notches/punch-holes/home indicators on modern phones.
- Below 720px width, the cart collapses into a draggable bottom sheet
  with a persistent total/handle bar; above that (tablets, desktop,
  landscape phones) scanner and cart sit side-by-side.
- All interactive targets are at least 40×40px (most are 48–58px).
- Focus rings are preserved (`:focus-visible`) for keyboard navigation,
  and `prefers-reduced-motion` disables non-essential animation.
