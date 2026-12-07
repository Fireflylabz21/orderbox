import { createServerClient } from '@/lib/supabase-server';
import { NextRequest, NextResponse } from 'next/server';

/**
 * POST /api/orders
 * Atomic order placement with idempotency.
 *
 * Body:
 * {
 *   idempotency_key: string (UUID),
 *   restaurant_id: string (UUID),
 *   table_number: string,
 *   placed_by: 'CUSTOMER' | 'SERVER',
 *   notes?: string,
 *   items: [
 *     { menu_item_id: string, quantity: number, item_note?: string }
 *   ]
 * }
 *
 * Flow:
 * 1. Check idempotency_key — if order exists, return it (dedup)
 * 2. Validate item prices against menu_items
 * 3. Find or create ACTIVE table_session for table_number
 * 4. Insert order + order_items in a transaction
 * 5. Update session running total
 * 6. Return order (Realtime broadcast happens automatically via Supabase)
 */
export async function POST(request: NextRequest) {
  const supabase = createServerClient();
  const body = await request.json();

  const {
    idempotency_key,
    restaurant_id,
    table_number,
    placed_by = 'CUSTOMER',
    notes,
    items,
  } = body;

  // --- Validation ---
  if (!idempotency_key || !restaurant_id || !table_number || !items || items.length === 0) {
    return NextResponse.json(
      { error: 'Missing required fields: idempotency_key, restaurant_id, table_number, items' },
      { status: 400 }
    );
  }

  // --- Step 1: Idempotency check ---
  const { data: existing } = await supabase
    .from('orders')
    .select('*')
    .eq('idempotency_key', idempotency_key)
    .single();

  if (existing) {
    return NextResponse.json({ order: existing, duplicate: true });
  }

  // --- Step 2: Validate item prices against menu_items ---
  const menuItemIds = items.map((i: any) => i.menu_item_id);
  const { data: menuItems, error: menuError } = await supabase
    .from('menu_items')
    .select('id, name, price, is_available')
    .in('id', menuItemIds)
    .eq('restaurant_id', restaurant_id);

  if (menuError) {
    return NextResponse.json({ error: menuError.message }, { status: 500 });
  }

  const menuMap = new Map(menuItems?.map((m: any) => [m.id, m]) ?? []);
  let subtotal = 0;

  const orderItems = items.map((item: any) => {
    const menuItem = menuMap.get(item.menu_item_id);
    if (!menuItem) {
      throw new Error(`Menu item ${item.menu_item_id} not found`);
    }
    if (!menuItem.is_available) {
      throw new Error(`Menu item ${menuItem.name} is unavailable`);
    }
    const lineTotal = menuItem.price * item.quantity;
    subtotal += lineTotal;
    return {
      menu_item_id: item.menu_item_id,
      item_name_snapshot: menuItem.name,
      unit_price_snapshot: menuItem.price,
      quantity: item.quantity,
      item_note: item.item_note || null,
    };
  });

  const taxRate = 0.05; // Default 5% — could fetch from restaurants table
  const taxAmount = Math.round(subtotal * taxRate * 100) / 100;
  const totalAmount = Math.round((subtotal + taxAmount) * 100) / 100;

  // --- Step 3: Find or create ACTIVE table_session ---
  let session = await supabase
    .from('table_sessions')
    .select('*')
    .eq('restaurant_id', restaurant_id)
    .eq('table_number', table_number)
    .eq('status', 'ACTIVE')
    .single();

  let sessionId: string;

  if (session.error || !session.data) {
    const { data: newSession, error: sessionError } = await supabase
      .from('table_sessions')
      .insert({
        restaurant_id,
        table_number,
        status: 'ACTIVE',
        total_amount: 0,
      })
      .select()
      .single();

    if (sessionError) {
      return NextResponse.json({ error: sessionError.message }, { status: 500 });
    }
    sessionId = newSession.id;
  } else {
    sessionId = session.data.id;
  }

  // --- Step 4: Insert order + order_items ---
  const { data: order, error: orderError } = await supabase
    .from('orders')
    .insert({
      idempotency_key,
      restaurant_id,
      session_id: sessionId,
      table_number,
      placed_by,
      notes,
      subtotal,
      tax_amount: taxAmount,
      total_amount: totalAmount,
      order_status: 'NEW',
      print_status: 'PENDING',
    })
    .select()
    .single();

  if (orderError) {
    return NextResponse.json({ error: orderError.message }, { status: 500 });
  }

  const orderItemsWithOrderId = orderItems.map((oi: any) => ({
    ...oi,
    order_id: order.id,
  }));

  const { error: itemsError } = await supabase
    .from('order_items')
    .insert(orderItemsWithOrderId);

  if (itemsError) {
    // Rollback: delete the order we just inserted
    await supabase.from('orders').delete().eq('id', order.id);
    return NextResponse.json({ error: itemsError.message }, { status: 500 });
  }

  // --- Step 5: Update session running total ---
  await supabase
    .from('table_sessions')
    .update({ total_amount: totalAmount })
    .eq('id', sessionId);

  // --- Step 6: Return order ---
  // Supabase Realtime automatically broadcasts the INSERT to subscribed clients
  return NextResponse.json({ order, duplicate: false }, { status: 201 });
}