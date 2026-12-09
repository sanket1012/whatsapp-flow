import { NextRequest, NextResponse } from "next/server";
import { getActionHistory } from "../../../../../lib/db-utils";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ actionId: string }> },
) {
  const { actionId } = await params;
  try {
    const history = await getActionHistory(actionId);
    return NextResponse.json({ action_id: actionId, history });
  } catch (e) {
    return NextResponse.json({ history: [], error: `DB error: ${e}` });
  }
}
