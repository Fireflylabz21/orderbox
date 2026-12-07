import { createServerClient } from '@/lib/supabase-server';
import { NextRequest, NextResponse } from 'next/server';

/**
 * GET /api/reports/daily?restaurant_id=...&date=YYYY-MM-DD
 * Returns aggregated daily sales report for a given date.
 */
export async function GET(request: NextRequest) {
  const supabase = createServerClient();
  const { searchParams } = new URL(request.url);
  const restaurantId = searchParams.get('restaurant_id');
  const date = searchParams.get('date'); // YYYY-MM-DD

  if (!restaurantId || !date) {
    return NextResponse.json({ error: 'restaurant_id and date are required' }, { status: 400 });
  }

  // Start and end of day in Asia/Kolkata
  const startOfDay = new Date(`${date}T00:00:00+05:30`);
  const endOfDay = new Date(`${date}T23:59:59+05:30`);

  const { data: orders, error } = await supabase
    .from('orders')
    .select('*, order_items(*), table_sessions(payment_method)')
    .eq('restaurant_id', restaurantId)
    .gte('created_at', startOfDay.toISOString())
    .lte('created_at', endOfDay.toISOString())
    .eq('order_status', 'SETTLED');

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const settledOrders = orders ?? [];
  let grossSales = 0;
  let orderCount = settledOrders.length;
  let cashSales = 0;
  let upiSales = 0;
  let cardSales = 0;

  const itemQtyMap: Record<string, number> = {};

  settledOrders.forEach((o: any) => {
    grossSales += Number(o.total_amount || 0);
    const pm = o.table_sessions?.payment_method || 'CASH';
    if (pm === 'CASH') cashSales += Number(o.total_amount || 0);
    if (pm === 'UPI') upiSales += Number(o.total_amount || 0);
    if (pm === 'CARD') cardSales += Number(o.total_amount || 0);

    o.order_items?.forEach((oi: any) => {
      const name = oi.item_name_snapshot;
      itemQtyMap[name] = (itemQtyMap[name] || 0) + (oi.quantity || 0);
    });
  });

  const aov = orderCount > 0 ? grossSales / orderCount : 0;

  // Top and bottom selling items
  const itemsSorted = Object.entries(itemQtyMap)
    .sort(([, a], [, b]) => (b as number) - (a as number));
  const topItem = itemsSorted.length > 0 ? itemsSorted[0][0] : '—';
  const bottomItem = itemsSorted.length > 0 ? itemsSorted[itemsSorted.length - 1][0] : '—';

  return NextResponse.json({
    date,
    total_sales: Math.round(grossSales * 100) / 100,
    order_count: orderCount,
    average_order_value: Math.round(aov * 100) / 100,
    cash_sales: Math.round(cashSales * 100) / 100,
    upi_sales: Math.round(upiSales * 100) / 100,
    card_sales: Math.round(cardSales * 100) / 100,
    top_item: topItem,
    bottom_item: bottomItem,
  });
}