import { NextRequest, NextResponse } from "next/server";
import {
  getSellerById,
  getSavedMembers,
  getSenderNamesForSeller,
  saveMembers,
} from "@/lib/db-utils";

const BOT_URL = "http://localhost:3001";

export type MemberRole = "seller" | "executive" | "other";
export interface Member { name: string; role: MemberRole; }

/** GET /api/members?seller=X */
export async function GET(req: NextRequest) {
  const sellerId = req.nextUrl.searchParams.get("seller");
  if (!sellerId) return NextResponse.json({ error: "seller required" }, { status: 400 });

  const seller = await getSellerById(sellerId);
  if (!seller) return NextResponse.json({ error: "seller not found" }, { status: 404 });

  // Primary: sender names from wa_events
  let senderNames: string[] = await getSenderNamesForSeller(sellerId);

  // Fallback for live sellers with no processed messages yet: ask the bot
  if (!senderNames.length && seller.source === "live" && seller.chat_id) {
    try {
      const botRes = await fetch(`${BOT_URL}/groups`, { signal: AbortSignal.timeout(8000) });
      if (botRes.ok) {
        const groups: Array<{ id: string; participants: Array<{ id: string }> }> = await botRes.json();
        const group = groups.find((g) => g.id === seller.chat_id);
        if (group) senderNames = group.participants.map((p) => p.id);
      }
    } catch { /* bot not running or group not found */ }
  }

  const saved = await getSavedMembers(sellerId);
  const savedByName = new Map(saved.map((m) => [m.name, m.role]));

  const members: Member[] = senderNames.map((name) => ({
    name,
    role: (savedByName.get(name) ?? "other") as MemberRole,
  }));

  // Include saved members not in sender list (e.g. manually added)
  for (const s of saved) {
    if (!members.find((m) => m.name === s.name)) {
      members.push({ name: s.name, role: s.role as MemberRole });
    }
  }

  return NextResponse.json({ members });
}

/** POST /api/members?seller=X */
export async function POST(req: NextRequest) {
  const sellerId = req.nextUrl.searchParams.get("seller");
  if (!sellerId) return NextResponse.json({ error: "seller required" }, { status: 400 });

  const body = await req.json().catch(() => ({}));
  const members: Member[] = Array.isArray(body.members) ? body.members : [];

  await saveMembers(sellerId, members);
  return NextResponse.json({ ok: true });
}
