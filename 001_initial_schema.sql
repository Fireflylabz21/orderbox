-- ============================================================================
-- Lean QR-to-Kitchen POS — Initial Database Schema
-- Phase 0: Foundation
-- ============================================================================

-- Enable required extensions
CREATE EXTENSION IF NOT EXISTS pgcrypto;      -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS pg_cron;       -- scheduled nightly jobs

-- ---------------------------------------------------------------------------
-- 1. Restaurants (Multi-tenant configuration)
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- 2. Menu Items (Synced from Google Sheets)
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- 3. Active Table Sessions (Groups multiple orders before final bill settlement)
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- 4. Orders (Individual KOT submissions)
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- 5. Order Line Items
-- ---------------------------------------------------------------------------
CREATE TABLE order_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID REFERENCES orders(id) ON DELETE CASCADE,
    menu_item_id UUID REFERENCES menu_items(id),
    item_name_snapshot TEXT NOT NULL,
    unit_price_snapshot NUMERIC(10,2) NOT NULL,
    quantity INT NOT NULL CHECK (quantity > 0),
    item_note TEXT
);

-- ============================================================================
-- Indexes
-- ============================================================================

-- Live dashboard & historical reporting queries
CREATE INDEX idx_orders_restaurant_created ON orders(restaurant_id, created_at DESC);
CREATE INDEX idx_orders_active_status ON orders(restaurant_id, order_status) WHERE order_status IN ('NEW', 'PREPARING');
CREATE INDEX idx_menu_restaurant_avail ON menu_items(restaurant_id, is_available);
CREATE INDEX idx_orders_session ON orders(session_id);
CREATE INDEX idx_order_items_order ON order_items(order_id);
CREATE INDEX idx_table_sessions_restaurant_status ON table_sessions(restaurant_id, status);

-- ============================================================================
-- Row-Level Security (RLS)
-- ============================================================================

ALTER TABLE restaurants ENABLE ROW LEVEL SECURITY;
ALTER TABLE menu_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE table_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;

-- Restaurants: public read (for menu lookup by slug), authenticated write
CREATE POLICY "Public can read active restaurants by slug" ON restaurants
    FOR SELECT USING (true);

CREATE POLICY "Authenticated users can manage their own restaurant" ON restaurants
    FOR ALL USING (auth.uid() = id);

-- Menu items: public read for available items of a restaurant
CREATE POLICY "Public can read available menu items" ON menu_items
    FOR SELECT USING (is_available = true);

CREATE POLICY "Authenticated users can manage menu items of their restaurant" ON menu_items
    FOR ALL USING (
        EXISTS (SELECT 1 FROM restaurants WHERE id = menu_items.restaurant_id AND auth.uid() = id)
    );

-- Table sessions: public read active sessions, authenticated write
CREATE POLICY "Public can read active table sessions" ON table_sessions
    FOR SELECT USING (status = 'ACTIVE');

CREATE POLICY "Authenticated users can manage table sessions of their restaurant" ON table_sessions
    FOR ALL USING (
        EXISTS (SELECT 1 FROM restaurants WHERE id = table_sessions.restaurant_id AND auth.uid() = id)
    );

-- Orders: public read own orders, authenticated write
CREATE POLICY "Public can read orders" ON orders
    FOR SELECT USING (true);

CREATE POLICY "Authenticated users can manage orders of their restaurant" ON orders
    FOR ALL USING (
        EXISTS (SELECT 1 FROM restaurants WHERE id = orders.restaurant_id AND auth.uid() = id)
    );

-- Order items: public read, authenticated write
CREATE POLICY "Public can read order items" ON order_items
    FOR SELECT USING (true);

CREATE POLICY "Authenticated users can manage order items of their restaurant" ON order_items
    FOR ALL USING (
        EXISTS (
            SELECT 1 FROM orders o
            JOIN restaurants r ON o.restaurant_id = r.id
            WHERE o.id = order_items.order_id AND auth.uid() = r.id
        )
    );

-- ============================================================================
-- Realtime (Supabase Realtime WebSocket broadcast)
-- ============================================================================

-- Enable Realtime on the orders table so kitchen tablet & dashboard get live updates
ALTER PUBLICATION supabase_realtime ADD TABLE orders;
ALTER PUBLICATION supabase_realtime ADD TABLE table_sessions;
ALTER PUBLICATION supabase_realtime ADD TABLE menu_items;

-- ============================================================================
-- Forecasting View (4-Week Day-of-Week Rolling Moving Average)
-- ============================================================================

CREATE OR REPLACE VIEW prep_forecast AS
WITH historical_daily AS (
    SELECT
        oi.item_name_snapshot AS item_name,
        DATE(o.created_at AT TIME ZONE 'Asia/Kolkata') AS order_date,
        EXTRACT(DOW FROM o.created_at AT TIME ZONE 'Asia/Kolkata') AS day_of_week,
        SUM(oi.quantity) AS daily_qty
    FROM order_items oi
    JOIN orders o ON oi.order_id = o.id
    WHERE o.order_status != 'CANCELLED'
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

-- ============================================================================
-- Comments for documentation
-- ============================================================================

COMMENT ON TABLE restaurants IS 'Multi-tenant restaurant configuration';
COMMENT ON TABLE menu_items IS 'Menu items synced from Google Sheets via Apps Script webhook';
COMMENT ON TABLE table_sessions IS 'Active table groups; multiple orders settle under one session';
COMMENT ON TABLE orders IS 'Individual KOT submissions with idempotency key for dedup';
COMMENT ON TABLE order_items IS 'Line items with price/name snapshots for immutable history';
COMMENT ON VIEW prep_forecast IS '4-week rolling day-of-week average for kitchen prep guidance';

-- ============================================================================
-- End of schema
-- ============================================================================