import { createServerClient } from '@/lib/supabase-server';
import { NextRequest, NextResponse } from 'next/server';

/**
 * PATCH /api/orders/[id]/print-status
 * Kitchen tablet updates the print_status of an order.
 *
 * Body:
 * {
 *   print_status: 'PENDING' | 'PRINTED' | 'FAILED' | 'FALLBACK_SENT'
 * }
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  const supabase = createServerClient();
  const orderId = params.id;
  const body = await request.json();

  const { print_status } = body;

  if (!print_status || !['PENDING', 'PRINTED', 'FAILED', 'FALLBACK_SENT'].includes(print_status)) {
    return NextResponse.json(
      { error: 'Invalid print_status. Must be PENDING, PRINTED, FAILED, or FALLBACK_SENT' },
      { status: 400 }
    );
  }

  const { data, error } = await supabase
    .from('orders')
    .update({ print_status })
    .eq('id', orderId)
    .select()
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  if (!data) {
    return NextResponse.json({ error: 'Order not found' }, { status: 404 });
  }

  return NextResponse.json({ order: data });
}