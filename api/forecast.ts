import { createServerClient } from '@/lib/supabase-server';
import { NextRequest, NextResponse } from 'next/server';

/**
 * GET /api/forecast?restaurant_id=...
 * Returns 4-week rolling day-of-week average for prep guidance.
 */
export async function GET(request: NextRequest) {
  const supabase = createServerClient();
  const { searchParams } = new URL(request.url);
  const restaurantId = searchParams.get('restaurant_id');

  if (!restaurantId) {
    return NextResponse.json({ error: 'restaurant_id is required' }, { status: 400 });
  }

  // 4-week rolling day-of-week moving average
  const { data, error } = await supabase
    .from('order_items')
    .select(`
      item_name_snapshot,
      quantity,
      orders!inner(created_at, order_status, restaurant_id)
    `)
    .eq('orders.restaurant_id', restaurantId)
    .neq('orders.order_status', 'CANCELLED')
    .gte('orders.created_at', new Date(Date.now() - 28 * 24 * 60 * 60 * 1000).toISOString());

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const items = data ?? [];

  // Group by item_name + day_of_week (Kolkata timezone)
  const dailyMap: Record<string, Record<number, number>> = {};

  items.forEach((row: any) => {
    const order = row.orders;
    if (!order) return;

    const orderDate = new Date(order.created_at);
    const kolkataOffset = 5.5 * 60 * 60 * 1000;
    const kolkataTime = new Date(orderDate.getTime() + kolkataOffset);
    const dayOfWeek = kolkataTime.getUTCDay();

    const itemName = row.item_name_snapshot;
    if (!dailyMap[itemName]) dailyMap[itemName] = {};
    dailyMap[itemName][dayOfWeek] = (dailyMap[itemName][dayOfWeek] || 0) + (row.quantity || 0);
  });

  // Today's day of week in Kolkata
  const now = new Date();
  const kolkataNow = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  const todayDow = kolkataNow.getUTCDay();

  const forecast = Object.entries(dailyMap)
    .map(([itemName, daily]) => {
      const qtyToday = daily[todayDow] || 0;
      const allDays = Object.values(daily);
      const avgQty = allDays.reduce((a, b) => a + b, 0) / allDays.length;
      const peakQty = Math.max(...allDays);
      return {
        item_name: itemName,
        predicted_qty_today: Math.round(avgQty * 10) / 10,
        peak_qty_4wk: peakQty,
      };
    })
    .sort((a: any, b: any) => b.predicted_qty_today - a.predicted_qty_today);

  return NextResponse.json({ forecast });
}