import { NextRequest, NextResponse } from "next/server";
import { resolveAction } from "../../../../../lib/db-utils";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ actionId: string }> }) {
  const { actionId } = await params;
  const body = await req.json().catch(() => ({}));
  const { resolved_reason } = body;
  if (!resolved_reason) {
    return NextResponse.json({ error: "resolved_reason required" }, { status: 400 });
  }
  try {
    const today = new Date().toISOString();
    const updated = await resolveAction(actionId, today, resolved_reason, "user");
    if (!updated) {
      return NextResponse.json({ error: "Action not found or already resolved" }, { status: 400 });
    }
    return NextResponse.json({ status: "resolved", id: actionId });
  } catch (e) {
    return NextResponse.json({ error: `DB error: ${e}` }, { status: 500 });
  }
}
