import { createServerClient } from '@/lib/supabase-server';
import { NextRequest, NextResponse } from 'next/server';

/**
 * PATCH /api/table-sessions/[id]
 * Update table session status (e.g., SETTLED), payment_method, total_amount.
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  const supabase = createServerClient();
  const sessionId = params.id;
  const body = await request.json();

  const { status, payment_method, total_amount } = body;

  const updateData: any = {};
  if (status) updateData.status = status;
  if (payment_method) updateData.payment_method = payment_method;
  if (total_amount !== undefined) updateData.total_amount = total_amount;
  if (status === 'SETTLED') updateData.closed_at = new Date().toISOString();

  const { data, error } = await supabase
    .from('table_sessions')
    .update(updateData)
    .eq('id', sessionId)
    .select()
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  if (!data) {
    return NextResponse.json({ error: 'Table session not found' }, { status: 404 });
  }

  return NextResponse.json({ session: data });
}