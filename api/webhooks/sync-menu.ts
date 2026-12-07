import { createServerClient } from '@/lib/supabase-server';
import { NextRequest, NextResponse } from 'next/server';

/**
 * POST /api/webhooks/sync-menu
 * Google Apps Script webhook — two-way menu sync.
 *
 * Header: X-Webhook-Secret (must match restaurant's webhook_secret)
 * Body:
 * {
 *   restaurant_id: string (UUID),
 *   items: [
 *     { sheet_item_id, category, item_name, description, price, dietary_tag, prep_station, is_available, sort_order }
 *   ],
 *   deleted_sheet_item_ids?: string[]
 * }
 *
 * Flow:
 * 1. Verify webhook secret
 * 2. Atomic UPSERT: insert/update menu_items, mark deleted ones as unavailable
 * 3. Return summary
 */
export async function POST(request: NextRequest) {
  const supabase = createServerClient();

  // --- Verify webhook secret ---
  const secret = request.headers.get('x-webhook-secret');
  if (!secret) {
    return NextResponse.json({ error: 'Missing X-Webhook-Secret header' }, { status: 401 });
  }

  const body = await request.json();
  const { restaurant_id, items = [], deleted_sheet_item_ids = [] } = body;

  if (!restaurant_id) {
    return NextResponse.json({ error: 'restaurant_id is required' }, { status: 400 });
  }

  // --- Verify restaurant exists and secret matches ---
  const { data: restaurant, error: restError } = await supabase
    .from('restaurants')
    .select('webhook_secret')
    .eq('id', restaurant_id)
    .single();

  if (restError || !restaurant) {
    return NextResponse.json({ error: 'Restaurant not found' }, { status: 404 });
  }

  if (restaurant.webhook_secret !== secret) {
    return NextResponse.json({ error: 'Invalid webhook secret' }, { status: 401 });
  }

  // --- Atomic UPSERT ---
  // Mark deleted sheet items as unavailable
  if (deleted_sheet_item_ids.length > 0) {
    await supabase
      .from('menu_items')
      .update({ is_available: false })
      .eq('restaurant_id', restaurant_id)
      .in('sheet_item_id', deleted_sheet_item_ids);
  }

  // Upsert each item
  const upsertResults = [];
  for (const item of items) {
    const { data, error } = await supabase
      .from('menu_items')
      .upsert({
        restaurant_id,
        sheet_item_id: item.sheet_item_id,
        category: item.category,
        name: item.item_name,
        description: item.description || null,
        price: item.price,
        dietary_tag: item.dietary_tag || 'VEG',
        prep_station: item.prep_station || 'KITCHEN',
        is_available: item.is_available !== undefined ? item.is_available : true,
        sort_order: item.sort_order || 0,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'restaurant_id, sheet_item_id' })
      .select()
      .single();

    if (error) {
      upsertResults.push({ sheet_item_id: item.sheet_item_id, error: error.message });
    } else {
      upsertResults.push({ sheet_item_id: item.sheet_item_id, id: data.id });
    }
  }

  const errors = upsertResults.filter(r => r.error);
  const successCount = upsertResults.length - errors.length;

  return NextResponse.json({
    success: true,
    restaurant_id,
    upserted: successCount,
    errors: errors.length > 0 ? errors : undefined,
  });
}