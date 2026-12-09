import { NextRequest, NextResponse } from "next/server";
import type mysql from "mysql2/promise";
import { getPool } from "@/lib/db";
import { getSessionUser } from "@/lib/session";

type Ctx = { params: Promise<{ id: string }> };

async function listLinks(pool: mysql.Pool, channelId: number) {
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    `SELECT cp.party_ref, cp.role, cp.match_method, cp.linked_by, cp.linked_at,
            p.source, p.party_type, p.party_id, p.business_name, p.business_vertical, p.status
       FROM channel_parties cp JOIN parties p ON p.id = cp.party_ref
      WHERE cp.channel_id = ?
      ORDER BY cp.linked_at`,
    [channelId]
  );
  return rows;
}

/** GET /whatsapp/api/channels/:id/parties — businesses linked to this channel. */
export async function GET(req: NextRequest, ctx: Ctx) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  const channelId = Number((await ctx.params).id);
  return NextResponse.json(await listLinks(await getPool(), channelId));
}

/**
 * POST /whatsapp/api/channels/:id/parties  { party_ref, replace? }
 * Links a business. With replace=true, existing links are removed first ("Change").
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  const channelId = Number((await ctx.params).id);
  const body = await req.json().catch(() => ({}));
  const partyRef = Number(body.party_ref);
  if (!partyRef) return NextResponse.json({ error: "party_ref required" }, { status: 400 });

  const pool = await getPool();
  const [parties] = await pool.execute<mysql.RowDataPacket[]>(
    "SELECT id, party_type FROM parties WHERE id = ?", [partyRef]
  );
  if (!parties[0]) return NextResponse.json({ error: "party not found" }, { status: 404 });

  const [ch] = await pool.execute<mysql.RowDataPacket[]>("SELECT id FROM channels WHERE id = ?", [channelId]);
  if (!ch[0]) return NextResponse.json({ error: "channel not found" }, { status: 404 });

  if (body.replace) {
    await pool.execute("DELETE FROM channel_parties WHERE channel_id = ?", [channelId]);
  }
  await pool.execute(
    `INSERT INTO channel_parties (channel_id, party_ref, role, match_method, confidence, linked_by)
     VALUES (?, ?, ?, 'manual', 1.00, ?)
     ON DUPLICATE KEY UPDATE role = VALUES(role), match_method = 'manual', linked_by = VALUES(linked_by), linked_at = NOW()`,
    [channelId, partyRef, parties[0].party_type, user.id]
  );
  return NextResponse.json(await listLinks(pool, channelId), { status: 201 });
}

/** DELETE /whatsapp/api/channels/:id/parties?party_ref= — unlink one business. */
export async function DELETE(req: NextRequest, ctx: Ctx) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  const channelId = Number((await ctx.params).id);
  const partyRef = Number(req.nextUrl.searchParams.get("party_ref"));
  if (!partyRef) return NextResponse.json({ error: "party_ref required" }, { status: 400 });
  const pool = await getPool();
  await pool.execute("DELETE FROM channel_parties WHERE channel_id = ? AND party_ref = ?", [channelId, partyRef]);
  return NextResponse.json(await listLinks(pool, channelId));
}
