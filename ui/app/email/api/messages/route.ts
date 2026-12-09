import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import type mysql from "mysql2/promise";

const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:8000";

async function fetchMessagesForSeller(
  sellerId: string | number,
  date: string | null,
  limit: string,
  source: string | null
): Promise<unknown[]> {
  const params = new URLSearchParams({ seller: String(sellerId), limit });
  if (date)   params.set("date", date);
  if (source) params.set("source", source);
  try {
    const res = await fetch(`${AGENT_URL}/api/messages?${params}`);
    if (!res.ok) return [];
    const data = await res.json();
    const msgs: unknown[] = data.messages ?? [];
    // Tag each message with the seller_id it came from
    return msgs.map((m) =>
      typeof m === "object" && m !== null ? { ...m as object, seller_id: Number(sellerId) } : m
    );
  } catch {
    return [];
  }
}

async function resolveSellerIdsForShipment(
  shipmentId: string,
  entitySlug: string | null
): Promise<number[]> {
  try {
    const pool = await getPool();

    // Build entity filter clause
    const entityJoin = entitySlug
      ? `JOIN entity_types et ON et.id = s.entity_type_id AND et.slug = ?`
      : "";
    const entityParam = entitySlug ? [entitySlug] : [];

    // Find sellers whose wa_events have this shipment_id in metadata OR whose
    // wa_event_documents have this sh_id, scoped to sellers with a chat_id.
    const [rows] = await pool.execute<mysql.RowDataPacket[]>(
      `SELECT DISTINCT s.id
       FROM channels s
       ${entityJoin}
       WHERE s.external_ref IS NOT NULL
         AND (
           EXISTS (
             SELECT 1 FROM wa_events w
             WHERE w.client_id = s.id
               AND JSON_UNQUOTE(JSON_EXTRACT(w.metadata, '$.shipment_id')) = ?
           )
           OR EXISTS (
             SELECT 1 FROM wa_events w
             WHERE w.client_id = s.id
               AND JSON_CONTAINS(JSON_EXTRACT(w.metadata, '$.shipment_ids'), JSON_QUOTE(?))
           )
           OR EXISTS (
             SELECT 1 FROM wa_event_documents d
             JOIN wa_events w2 ON w2.id = d.event_id
             WHERE w2.client_id = s.id AND d.sh_id = ?
           )
         )`,
      [...entityParam, shipmentId, shipmentId, shipmentId]
    );
    return rows.map((r) => Number(r.id));
  } catch {
    return [];
  }
}

export async function GET(req: NextRequest) {
  const seller     = req.nextUrl.searchParams.get("seller");
  const shipmentId = req.nextUrl.searchParams.get("shipment_id");
  const date       = req.nextUrl.searchParams.get("date");
  const limit      = req.nextUrl.searchParams.get("limit") ?? "200";
  const source     = req.nextUrl.searchParams.get("source");
  const entity     = req.nextUrl.searchParams.get("entity");

  // Single-seller path (existing behaviour)
  if (seller) {
    const msgs = await fetchMessagesForSeller(seller, date, limit, source);
    // Preserve original response shape when called with a single seller
    try {
      const params = new URLSearchParams({ seller, limit });
      if (date)   params.set("date", date);
      if (source) params.set("source", source);
      const res = await fetch(`${AGENT_URL}/api/messages?${params}`);
      return NextResponse.json(await res.json(), { status: res.status });
    } catch (e) {
      return NextResponse.json({ messages: [], error: `Agent unreachable: ${e}` });
    }
  }

  // Shipment path: resolve all sellers, fan out, merge
  if (shipmentId) {
    const sellerIds = await resolveSellerIdsForShipment(shipmentId, entity);
    if (sellerIds.length === 0) {
      return NextResponse.json({ messages: [], shipment_id: shipmentId, seller_ids: [] });
    }

    const perSeller = await Promise.all(
      sellerIds.map((sid) => fetchMessagesForSeller(sid, date, limit, source))
    );

    const merged = perSeller
      .flat()
      .sort((a, b) => {
        const ta = (a as Record<string, unknown>).timestamp as string | undefined;
        const tb = (b as Record<string, unknown>).timestamp as string | undefined;
        if (!ta || !tb) return 0;
        return new Date(ta).getTime() - new Date(tb).getTime();
      });

    return NextResponse.json({
      messages:    merged,
      shipment_id: shipmentId,
      seller_ids:  sellerIds,
      total:       merged.length,
    });
  }

  return NextResponse.json({ messages: [] });
}
