# System Architecture Specification: Lean QR-to-Kitchen POS

## 1. Architectural Philosophy & Key Decisions

### Decision 1: Hybrid Web PWA + Native Android Print Bridge
* **Context:** Mobile web browsers (especially iOS Safari and Android Chrome) do not reliably support **Bluetooth Classic (SPP)**, which is the protocol used by 90% of affordable 58mm/80mm thermal receipt printers. Furthermore, browsers suspend background tabs, causing missed kitchen alerts.
* **Decision:** Split the client architecture into two specialized surfaces:
  1. **Customer & Supervisor PWA:** Pure web application hosted on a global CDN for instant QR code loading and cross-platform access.
  2. **Kitchen Print & Display Bridge:** A lightweight Android application (Kotlin WebView or Capacitor wrapper) installed on a dedicated, plugged-in kitchen/counter tablet. It renders the `/kitchen` web UI while exposing a native JavaScript bridge (`window.AndroidPrinter.printKOT(jsonPayload)`) to communicate directly with paired Bluetooth Classic/BLE thermal printers.

### Decision 2: Google Sheets as Headless Menu CMS
* **Context:** Small restaurant operators struggle with complex admin portals but are comfortable editing spreadsheets.
* **Decision:** Use Google Sheets as the authoring interface, decoupled from runtime traffic. A Google Apps Script pushes structured JSON updates to the backend API on edit. Customers never query Google Sheets directly, eliminating rate limits and latency.

---

## 2. High-Level System Architecture

```
+-----------------------------------------------------------------------------------+
|                               RESTAURANT FLOOR & KITCHEN                          |
|                                                                                   |
|  [Table QR Sticker]       [Server Phone]           [Kitchen Android Tablet]       |
|         |                       |                  (Native Bluetooth Bridge)      |
|         v                       v                             ^                   |
|  +-----------------------------+                              |                   |
|  |   Customer / Server PWA     |                              | WebSocket         |
|  | (Service Worker + IndexedDB)|                              | (Realtime)        |
|  +-----------------------------+                              |                   |
|                 |                                             |                   |
|                 | HTTPS (REST / JSON)                         |                   |
+-----------------|---------------------------------------------|-------------------+
                  |                                             |
                  v                                             |
+-----------------------------------------------------------------------------------+
|                                  CLOUD BACKEND                                    |
|                                                                                   |
|  +------------------------+       +--------------------------------------------+  |
|  |  Edge CDN & API Layer  | ----> |       PostgreSQL + Realtime Engine         |  |
|  | (Vercel / Cloudflare)  |       |               (Supabase)                   |  |
|  +------------------------+       +--------------------------------------------+  |
|              ^                                 |                    |             |
|              | Webhook (POST)                  | DB Webhook         | pg_cron     |
|              |                                 v                    v             |
|  +------------------------+       +------------------------+  +----------------+  |
|  |  Google Apps Script    |       |  Telegram / WhatsApp   |  | Nightly Report |  |
|  | (Menu Sync & Reports)  |       |  Fallback Notifier     |  | & Forecast Job |  |
|  +------------------------+       +------------------------+  +----------------+  |
|              ^                                                        |           |
|              |                                                        v           |
|  +-----------------------------------------------------------------------------+  |
|  |                    Restaurant Manager's Google Sheet                        |  |
|  |               [Tab 1: Live_Menu]   [Tab 2: Daily_Reports]                  |  |
|  +-----------------------------------------------------------------------------+  |
+-----------------------------------------------------------------------------------+
```

---

## 3. Data Model (PostgreSQL Schema)

```sql
-- 1. Restaurants (Multi-tenant configuration)
CREATE TABLE restaurants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    slug TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    currency_symbol TEXT DEFAULT '₹',
    tax_rate NUMERIC(5,2) DEFAULT 5.00,
    order_mode TEXT CHECK (order_mode IN ('OPEN', 'DAILY_PIN', 'APPROVAL_REQUIRED')) DEFAULT 'OPEN',
    daily_pin TEXT,
    telegram_chat_id TEXT,
    webhook_secret TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 2. Menu Items (Synced from Google Sheets)
CREATE TABLE menu_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID REFERENCES restaurants(id) ON DELETE CASCADE,
    sheet_item_id TEXT NOT NULL,
    category TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    price NUMERIC(10,2) NOT NULL,
    dietary_tag TEXT CHECK (dietary_tag IN ('VEG', 'NON_VEG', 'EGG')) DEFAULT 'VEG',
    prep_station TEXT DEFAULT 'KITCHEN',
    is_available BOOLEAN DEFAULT TRUE,
    sort_order INT DEFAULT 0,
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(restaurant_id, sheet_item_id)
);

-- 3. Active Table Sessions (Groups multiple orders before final bill settlement)
CREATE TABLE table_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID REFERENCES restaurants(id) ON DELETE CASCADE,
    table_number TEXT NOT NULL,
    status TEXT CHECK (status IN ('ACTIVE', 'SETTLED', 'CANCELLED')) DEFAULT 'ACTIVE',
    payment_method TEXT,
    total_amount NUMERIC(10,2) DEFAULT 0.00,
    opened_at TIMESTAMPTZ DEFAULT NOW(),
    closed_at TIMESTAMPTZ
);

-- 4. Orders (Individual KOT submissions)
CREATE TABLE orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    idempotency_key UUID UNIQUE NOT NULL,
    restaurant_id UUID REFERENCES restaurants(id) ON DELETE CASCADE,
    session_id UUID REFERENCES table_sessions(id),
    table_number TEXT NOT NULL,
    kot_number SERIAL,
    placed_by TEXT CHECK (placed_by IN ('CUSTOMER', 'SERVER')) DEFAULT 'CUSTOMER',
    order_status TEXT CHECK (order_status IN ('NEW', 'PREPARING', 'SERVED', 'CANCELLED')) DEFAULT 'NEW',
    print_status TEXT CHECK (print_status IN ('PENDING', 'PRINTED', 'FAILED', 'FALLBACK_SENT')) DEFAULT 'PENDING',
    notes TEXT,
    subtotal NUMERIC(10,2) NOT NULL,
    tax_amount NUMERIC(10,2) NOT NULL,
    total_amount NUMERIC(10,2) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 5. Order Line Items
CREATE TABLE order_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID REFERENCES orders(id) ON DELETE CASCADE,
    menu_item_id UUID REFERENCES menu_items(id),
    item_name_snapshot TEXT NOT NULL,
    unit_price_snapshot NUMERIC(10,2) NOT NULL,
    quantity INT NOT NULL CHECK (quantity > 0),
    item_note TEXT
);

-- Indexes for fast live dashboard & historical reporting queries
CREATE INDEX idx_orders_restaurant_created ON orders(restaurant_id, created_at DESC);
CREATE INDEX idx_orders_active_status ON orders(restaurant_id, order_status) WHERE order_status IN ('NEW', 'PREPARING');
CREATE INDEX idx_menu_restaurant_avail ON menu_items(restaurant_id, is_available);
```

---

## 4. Core Sequence Workflows

### 4.1 Order Placement & Kitchen Print Pipeline
1. **Order Submission:** Customer/Server taps **Place Order** in the PWA. The client sends `POST /api/orders` with a locally generated `idempotency_key` (UUIDv4).
2. **Atomic Transaction:** The API validates item prices against `menu_items`, finds or creates an `ACTIVE` record in `table_sessions` for `table_number`, inserts the `orders` and `order_items` rows, and updates the session running total.
3. **Realtime Broadcast:** PostgreSQL emits an `INSERT` event over WebSockets to all subscribed clients (Kitchen Tablet & Supervisor Dashboard).
4. **Kitchen Execution:**
   * Kitchen Tablet plays `new_order.mp3` via Web Audio API.
   * Native Android bridge extracts the JSON ticket and writes ESC/POS bytes to the Bluetooth socket (`OutputStream`).
   * On hardware ACK, the tablet updates `print_status = 'PRINTED'`.
5. **Failure Recovery:** If the Bluetooth socket throws an `IOException` or `print_status` remains `'PENDING'` for `> 15 seconds`, a serverless edge function triggers a Telegram Bot API call sending the formatted text ticket to the kitchen group and sets `print_status = 'FALLBACK_SENT'`.

### 4.2 Google Sheets Two-Way Sync Pipeline
* **Inbound (Sheet $\rightarrow$ DB):**
  * Google Apps Script attaches an installable `onEdit` trigger (debounced via `CacheService` for 5 seconds) plus a manual UI menu action.
  * Script reads all rows from `Live_Menu`, constructs a JSON array, signs the request with `X-Webhook-Secret`, and calls `POST /api/webhooks/sync-menu`.
  * Backend performs an atomic `UPSERT` on `menu_items` and marks deleted sheet rows as `is_available = false`.
* **Outbound (DB $\rightarrow$ Sheet):**
  * A scheduled `pg_cron` job runs daily at 2:00 AM local restaurant time.
  * Aggregates the previous day's `SETTLED` orders and invokes a Google Apps Script Web App endpoint to append a summary row to `Daily_Reports` and refresh the `Prep_Forecast` tab.

---

## 5. Forecasting & Reporting SQL Logic

To provide actionable kitchen prep guidance without complex ML infrastructure, the system uses a **4-Week Day-of-Week Rolling Moving Average**:

```sql
-- Predict expected item demand for today's day-of-week based on the last 28 days
WITH historical_daily AS (
    SELECT 
        oi.item_name_snapshot AS item_name,
        DATE(o.created_at AT TIME ZONE 'Asia/Kolkata') AS order_date,
        EXTRACT(DOW FROM o.created_at AT TIME ZONE 'Asia/Kolkata') AS day_of_week,
        SUM(oi.quantity) AS daily_qty
    FROM order_items oi
    JOIN orders o ON oi.order_id = o.id
    WHERE o.restaurant_id = :restaurant_id
      AND o.order_status != 'CANCELLED'
      AND o.created_at >= NOW() - INTERVAL '28 days'
    GROUP BY 1, 2, 3
)
SELECT 
    item_name,
    ROUND(AVG(daily_qty), 1) AS predicted_qty_today,
    MAX(daily_qty) AS peak_qty_4wk
FROM historical_daily
WHERE day_of_week = EXTRACT(DOW FROM NOW() AT TIME ZONE 'Asia/Kolkata')
GROUP BY item_name
ORDER BY predicted_qty_today DESC;
```

---

## 6. Deployment & Infrastructure Stack (Low-Cost / Free-Tier Friendly)
* **Frontend PWA & Edge API:** Vercel or Cloudflare Pages (Zero-config SSL, global edge caching for menu JSON, automatic Git deployments).
* **Database, Auth & WebSockets:** Supabase (Managed PostgreSQL, built-in Realtime WebSockets, Row-Level Security, and `pg_cron`).
* **Kitchen Hardware:** Any budget Android tablet (~₹7,000–₹9,000 / $85–$110) + standard 80mm Bluetooth/USB Thermal Printer (~₹2,500–₹4,000 / $35–$50).
* **Estimated Monthly Operating Cost:** **$0 to $25/month** per restaurant depending on order volume.