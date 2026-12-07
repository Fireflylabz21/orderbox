import { createServerClient } from '@/lib/supabase-server';
import { NextRequest, NextResponse } from 'next/server';

/**
 * GET /api/table-sessions?restaurant_id=...
 * Fetch all table sessions for a restaurant.
 */
export async function GET(request: NextRequest) {
  const supabase = createServerClient();
  const { searchParams } = new URL(request.url);
  const restaurantId = searchParams.get('restaurant_id');

  if (!restaurantId) {
    return NextResponse.json({ error: 'restaurant_id is required' }, { status: 400 });
  }

  const { data, error } = await supabase
    .from('table_sessions')
    .select('*')
    .eq('restaurant_id', restaurantId)
    .order('opened_at', { ascending: false });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ sessions: data ?? [] });
}