import { NextRequest, NextResponse } from "next/server";
import { getActionsForSeller, createAction } from "@/lib/db-utils";

export async function GET(req: NextRequest) {
  const seller = req.nextUrl.searchParams.get("seller");
  if (!seller) return NextResponse.json({ actions: [], open_count: 0 });
  try {
    const actions = await getActionsForSeller(seller, 50, undefined, "whatsapp");
    const open_count = actions.filter(a => a.status === "open").length;
    return NextResponse.json({ actions, open_count });
  } catch (e) {
    return NextResponse.json({ actions: [], open_count: 0, error: `DB error: ${e}` });
  }
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const { seller, type, description, material, reference } = body;
  if (!seller || !type || !description) {
    return NextResponse.json({ error: "seller, type, and description required" }, { status: 400 });
  }
  try {
    const today = new Date().toISOString().slice(0, 10);
    const actionId = await createAction(seller, type, description, today, material, reference);
    return NextResponse.json({ id: actionId, status: "created" });
  } catch (e) {
    return NextResponse.json({ error: `DB error: ${e}` }, { status: 500 });
  }
}
