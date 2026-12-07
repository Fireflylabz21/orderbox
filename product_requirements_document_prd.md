# Product Requirements Document (PRD): Lean QR-to-Kitchen POS

## 1. Executive Summary & Vision
Small and mid-sized restaurants need a fast, low-cost, zero-maintenance ordering system that eliminates order-taking bottlenecks without requiring expensive proprietary POS hardware. 

This system enables customers and servers to scan a table QR code to open an instant Progressive Web App (PWA) menu, place orders directly into the kitchen queue, trigger automated Bluetooth thermal printing (with messaging fallback), provide a live operational dashboard for supervisors, and maintain historical data for daily/weekly reporting and prep forecasting—all managed effortlessly via Google Sheets.

---

## 2. User Personas & Roles
1. **Diner (Customer):** Scans the QR code on the table using their personal smartphone browser (iOS Safari / Android Chrome). Wants zero app downloads, fast loading on cellular/Wi-Fi, clear dietary indicators, and instant order confirmation.
2. **Server / Captain:** Uses their own phone or a shared floor tablet in "Server Mode" to punch in orders rapidly for tables that prefer assisted ordering, apply special kitchen notes, or modify active table orders.
3. **Kitchen Staff / Chef:** Monitors incoming Kitchen Order Tickets (KOTs) via an always-on kitchen display tablet and physical 58mm/80mm thermal receipt tickets. Needs loud audio alerts and zero missed tickets.
4. **Supervisor / Restaurant Manager:** Updates menu prices and out-of-stock items via Google Sheets, monitors live table status and order aging timers on a mobile/desktop dashboard, handles order cancellations, and reviews daily sales/forecasting summaries.

---

## 3. Functional Requirements

### 3.1 QR Code & Table Context
* **FR-1.1 Static Table QR Codes:** Each table shall have a unique static QR code encoding the restaurant slug and table identifier (e.g., `https://order.app.com/r/spice-hub?t=04`).
* **FR-1.2 Session & Anti-Prank Guardrails:** 
  * Configurable restaurant mode: **Open Self-Order**, **Daily Counter PIN Verification** (3-digit rotating code shown at the counter), or **Supervisor Approval Required** before printing.
  * Support for **Server Mode** (PIN-unlocked) allowing staff to switch between tables freely without scanning QR codes.

### 3.2 Google Sheets Menu Synchronization
* **FR-2.1 Spreadsheet as Single Source of Truth:** Supervisors manage the menu in a structured Google Sheet (`item_id`, `category`, `item_name`, `description`, `price`, `dietary_tag` [Veg/Non-Veg/Egg], `prep_station` [Kitchen/Bar/Dessert], `is_available`).
* **FR-2.2 Instant & Manual Sync:** Changes made in the Google Sheet shall sync to the backend database automatically on edit (debounced) and via a custom **"Publish Menu to App"** menu button inside Google Sheets.
* **FR-2.3 Stock Toggles:** Marking an item `FALSE` in `is_available` must hide or gray out the item on the Customer PWA within 15 seconds.

### 3.3 Customer & Server Ordering PWA
* **FR-3.1 Zero-Install PWA:** Must load in `< 1.5s` on 4G networks, support offline menu browsing via Service Worker caching, and be installable to the home screen for servers.
* **FR-3.2 Menu Discovery:** Category quick-jump tabs, Veg/Non-Veg filter toggle, search bar, and item customization notes (e.g., *"Less spicy"*, *"No onions"*).
* **FR-3.3 Cart & Idempotent Submission:** Clear itemized cart with tax calculation, special instructions field, and client-generated UUID (`idempotency_key`) to prevent duplicate orders during flaky network retries.
* **FR-3.4 Running Tab Support:** Multiple orders placed from the same table during a session shall group under an active Table Session until settled by the supervisor.

### 3.4 Kitchen Routing, Printing & Messaging Fallback
* **FR-4.1 Real-Time Kitchen Queue:** New orders must appear on the Kitchen Terminal within `2 seconds` of placement, accompanied by an audible chime/buzzer.
* **FR-4.2 Automated Bluetooth Thermal Printing:** The dedicated Kitchen Terminal app must automatically format and send raw ESC/POS commands to a paired 58mm or 80mm Bluetooth thermal printer.
* **FR-4.3 Print Reliability & Retry State:** Every order tracks `print_status` (`pending`, `printed`, `failed`). Failed prints must retry automatically 3 times and expose a manual **"Reprint KOT"** button.
* **FR-4.4 Messaging Fallback:** If a print job remains `failed` after retries (e.g., paper out, printer disconnected) or if the restaurant operates without a printer, the backend shall immediately dispatch a formatted KOT message to a designated **Telegram Group** or **WhatsApp Business** number.

### 3.5 Live Supervisor Dashboard
* **FR-5.1 Live Order Board:** Real-time Kanban or grid view showing active orders grouped by status (`New`, `Preparing`, `Ready/Served`, `Completed`, `Cancelled`).
* **FR-5.2 Order Aging Alerts:** Visual color-coded timers on active tickets (Green: `< 10m`, Amber: `10–20m`, Red: `> 20m`).
* **FR-5.3 Table & Billing Management:** View running total per table, add discount/service charge, mark table as `Settled (Cash/UPI/Card)`, and clear the table session for the next guests.

### 3.6 Historical Storage, Reporting & Forecasting
* **FR-6.1 Immutable Order Ledger:** All orders, line items, timestamps, and status transitions must be stored permanently in PostgreSQL.
* **FR-6.2 Daily & Weekly Reports:** Automated end-of-day summary pushed back to a `Daily_Reports` tab in the owner's Google Sheet, displaying gross sales, order count, average order value (AOV), payment mode breakdown, and top/bottom selling items.
* **FR-6.3 Prep Demand Forecasting:** Calculate a 4-week rolling moving average of item quantities sold segmented by **Day of Week** and **Shift (Lunch vs. Dinner)** to guide morning kitchen prep quantities.

---

## 4. Non-Functional Requirements
* **Availability:** `99.9%` uptime during peak dining hours (11:30 AM – 3:30 PM and 7:00 PM – 11:00 PM).
* **Latency:** Order placement to Kitchen Terminal audio alert `< 2.5 seconds`.
* **Device Compatibility:** 
  * Customer PWA: iOS 15+, Android 10+ (Chrome, Safari, Edge).
  * Kitchen Print Bridge: Android 9+ tablet/phone supporting Bluetooth Classic (SPP) and BLE.
* **Resilience:** Graceful degradation when internet drops—PWA queues cart state locally; Kitchen Terminal caches active orders offline and auto-reconnects WebSockets when connectivity resumes.
* **Security:** Row-Level Security (RLS) isolating multi-tenant restaurant data; HMAC/Bearer token authentication for Google Apps Script webhooks; PIN/Auth protection for Supervisor and Kitchen views.

---

## 5. Out of Scope (Phase 1)
* Direct consumer online payment gateway integration inside the QR menu (settlement happens at table/counter via UPI QR/Cash/POS terminal to avoid payment gateway fees and failed-payment food prep disputes).
* Multi-warehouse raw ingredient inventory deduction.
* Third-party delivery aggregator (Swiggy/Zomato) API ingestion.