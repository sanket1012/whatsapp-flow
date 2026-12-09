import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { getSessionUser } from "@/lib/session";
import type mysql from "mysql2/promise";

interface ShipmentGroup {
  shipment_id: string | null;
  seller_ids: number[];
  thread_count: number;
  message_count: number;
  shipment_message_count: number;
  last_message_at: string | null;
  source: "live" | "recent" | "dump";
  seller_status: string | null;
  last_classified_count: number;
  new_messages: number;
  chat_id: string | null;  // thread ID for unassigned rows (seller_ids.length === 1)
}

export async function GET(req: NextRequest) {
  try {
    const pool = await getPool();
    const entitySlug = req.nextUrl.searchParams.get("entity");
    const user = await getSessionUser(req);
    const ownerClause = user && !user.isAdmin ? " AND s.owner_user_id = ?" : "";
    const ownerParams: string[] = user && !user.isAdmin ? [user.id] : [];

    // Step 1: fetch all seller rows with message counts and job status
    const baseJoins = `
       LEFT JOIN wa_events w ON CAST(w.client_id AS UNSIGNED) = s.id
       LEFT JOIN (
         SELECT p.seller_id, p.status, p.classified_messages
         FROM processing_jobs p
         JOIN (
           SELECT seller_id, MAX(started_at) AS started_at
           FROM processing_jobs
           GROUP BY seller_id
         ) latest ON latest.seller_id = p.seller_id AND latest.started_at = p.started_at
       ) pj ON pj.seller_id = s.id`;

    let query: string;
    let params: (string | number)[];

    if (entitySlug) {
      query = `SELECT s.id, s.name, s.external_ref AS chat_id,
                COALESCE(s.status, 'dump') AS source,
                COALESCE(COUNT(w.id), 0) AS message_count,
                MAX(w.created_at) AS last_message_at,
                pj.status AS job_status,
                COALESCE(pj.classified_messages, 0) AS classified_messages
         FROM channels s
         LEFT JOIN entity_types et ON et.id = s.entity_type_id
         ${baseJoins}
         WHERE s.external_ref IS NOT NULL
           AND (et.slug = ? OR s.entity_type_id IS NULL)${ownerClause}
         GROUP BY s.id, s.name, s.external_ref, s.status, pj.status, pj.classified_messages
         HAVING message_count > 0
         ORDER BY s.created_at DESC`;
      params = [entitySlug, ...ownerParams];
    } else {
      query = `SELECT s.id, s.name, s.external_ref AS chat_id,
                COALESCE(s.status, 'dump') AS source,
                COALESCE(COUNT(w.id), 0) AS message_count,
                MAX(w.created_at) AS last_message_at,
                pj.status AS job_status,
                COALESCE(pj.classified_messages, 0) AS classified_messages
         FROM channels s
         ${baseJoins}
         WHERE s.external_ref IS NOT NULL${ownerClause}
         GROUP BY s.id, s.name, s.external_ref, s.status, pj.status, pj.classified_messages
         HAVING message_count > 0
         ORDER BY s.created_at DESC`;
      params = ownerParams;
    }

    const [rows] = await pool.execute<mysql.RowDataPacket[]>(query, params);

    // Step 2: build per-seller stats map
    interface SellerStats {
      message_count: number;
      last_message_at: string | null;
      source: "live" | "recent" | "dump";
      job_status: string;
      classified_messages: number;
      chat_id: string | null;
    }
    const sellerStats = new Map<number, SellerStats>();
    for (const row of rows) {
      const src = row.source === "live" ? "live" : row.source === "recent" ? "recent" : "dump";
      sellerStats.set(Number(row.id), {
        message_count: Number(row.message_count ?? 0),
        last_message_at: row.last_message_at
          ? new Date(row.last_message_at).toISOString()
          : null,
        source: src,
        job_status: String(row.job_status ?? ""),
        classified_messages: Number(row.classified_messages ?? 0),
        chat_id: row.chat_id ? String(row.chat_id) : null,
      });
    }

    // Step 3: fetch shipment IDs per seller from both sources
    const sellerIds = rows.map((r) => Number(r.id)).filter(Boolean);
    // shipmentMap: seller_id -> Set of shipment IDs
    const shipmentMap = new Map<number, Set<string>>();

    if (sellerIds.length > 0) {
      const placeholders = sellerIds.map(() => "?").join(",");

      // Source 1: metadata JSON -> shipment_ids array (new multi-SH format via JSON_TABLE)
      const [metaArrayRows] = await pool.execute<mysql.RowDataPacket[]>(
        `SELECT w.client_id, jt.sh_id
         FROM wa_events w,
         JSON_TABLE(
           JSON_EXTRACT(w.metadata, '$.shipment_ids'),
           '$[*]' COLUMNS (sh_id VARCHAR(30) PATH '$')
         ) jt
         WHERE w.client_id IN (${placeholders})
           AND w.event_source = 'email'
           AND jt.sh_id IS NOT NULL AND jt.sh_id != '' AND jt.sh_id != 'null'`,
        sellerIds
      );
      for (const r of metaArrayRows) {
        const sid = Number(r.client_id);
        if (!shipmentMap.has(sid)) shipmentMap.set(sid, new Set());
        shipmentMap.get(sid)!.add(String(r.sh_id));
      }

      // Source 2: metadata JSON -> shipment_id scalar (backwards compat for already-stored events)
      const [metaScalarRows] = await pool.execute<mysql.RowDataPacket[]>(
        `SELECT client_id, JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.shipment_id')) AS shipment_id
         FROM wa_events
         WHERE client_id IN (${placeholders})
           AND event_source = 'email'
           AND JSON_EXTRACT(metadata, '$.shipment_id') IS NOT NULL
           AND JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.shipment_id')) NOT IN ('null', '')
           AND (JSON_EXTRACT(metadata, '$.shipment_ids') IS NULL OR JSON_EXTRACT(metadata, '$.shipment_ids') = 'null' OR JSON_EXTRACT(metadata, '$.shipment_ids') = '[]')`,
        sellerIds
      );
      for (const r of metaScalarRows) {
        const sid = Number(r.client_id);
        if (!shipmentMap.has(sid)) shipmentMap.set(sid, new Set());
        // scalar may be a comma-separated string if stored incorrectly — split and add each
        String(r.shipment_id).split(",").map((s) => s.trim()).filter(Boolean).forEach((id) => {
          shipmentMap.get(sid)!.add(id);
        });
      }

      // Source 3: wa_event_documents.sh_id (OCR extraction fallback)
      const [shRows] = await pool.execute<mysql.RowDataPacket[]>(
        `SELECT e.client_id, d.sh_id
         FROM wa_event_documents d
         JOIN wa_events e ON e.id = d.event_id
         WHERE e.client_id IN (${placeholders}) AND d.sh_id IS NOT NULL AND d.sh_id != ''
         GROUP BY e.client_id, d.sh_id`,
        sellerIds
      );
      for (const r of shRows) {
        const sid = Number(r.client_id);
        if (!shipmentMap.has(sid)) shipmentMap.set(sid, new Set());
        shipmentMap.get(sid)!.add(String(r.sh_id));
      }
    }

    // Step 3b: count messages per shipment ID across all relevant sellers
    // shMsgCount: shipment_id -> number of wa_events referencing it
    const shMsgCount = new Map<string, number>();
    if (sellerIds.length > 0) {
      const placeholders = sellerIds.map(() => "?").join(",");

      const [arrayCountRows] = await pool.execute<mysql.RowDataPacket[]>(
        `SELECT jt.sh_id, COUNT(DISTINCT w.id) AS cnt
         FROM wa_events w,
         JSON_TABLE(
           JSON_EXTRACT(w.metadata, '$.shipment_ids'),
           '$[*]' COLUMNS (sh_id VARCHAR(30) PATH '$')
         ) jt
         WHERE w.client_id IN (${placeholders})
           AND w.event_source = 'email'
           AND jt.sh_id IS NOT NULL AND jt.sh_id != '' AND jt.sh_id != 'null'
         GROUP BY jt.sh_id`,
        sellerIds
      );
      for (const r of arrayCountRows) {
        shMsgCount.set(String(r.sh_id), (shMsgCount.get(String(r.sh_id)) ?? 0) + Number(r.cnt));
      }

      const [scalarCountRows] = await pool.execute<mysql.RowDataPacket[]>(
        `SELECT JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.shipment_id')) AS sh_id, COUNT(DISTINCT id) AS cnt
         FROM wa_events
         WHERE client_id IN (${placeholders})
           AND event_source = 'email'
           AND JSON_EXTRACT(metadata, '$.shipment_id') IS NOT NULL
           AND JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.shipment_id')) NOT IN ('null', '')
           AND (JSON_EXTRACT(metadata, '$.shipment_ids') IS NULL OR JSON_EXTRACT(metadata, '$.shipment_ids') = 'null' OR JSON_EXTRACT(metadata, '$.shipment_ids') = '[]')
         GROUP BY sh_id`,
        sellerIds
      );
      for (const r of scalarCountRows) {
        const ids = String(r.sh_id).split(",").map((s) => s.trim()).filter(Boolean);
        for (const id of ids) {
          shMsgCount.set(id, (shMsgCount.get(id) ?? 0) + Number(r.cnt));
        }
      }
    }

    // Step 4: invert the map — shipment_id -> Set of seller_ids
    const shToSellers = new Map<string, Set<number>>();
    const sellersWithNoShipment = new Set<number>();

    for (const sellerId of sellerIds) {
      const shIds = shipmentMap.get(sellerId);
      if (!shIds || shIds.size === 0) {
        sellersWithNoShipment.add(sellerId);
        continue;
      }
      for (const sh of shIds) {
        if (!shToSellers.has(sh)) shToSellers.set(sh, new Set());
        shToSellers.get(sh)!.add(sellerId);
      }
    }

    // Step 5: build one ShipmentGroup per shipment ID
    function deriveStatus(jobStatus: string, messageCount: number): string {
      if (jobStatus === "running") return "running";
      if (jobStatus === "completed") return "done";
      if (jobStatus === "error") return "error";
      return messageCount > 0 ? "done" : "idle";
    }

    const groups: ShipmentGroup[] = [];

    for (const [sh_id, sids] of shToSellers) {
      const sidArr = Array.from(sids);
      let total_messages = 0;
      let last_at: string | null = null;
      let anyLive = false;
      let anyRecent = false;
      let anyRunning = false;
      let allDone = true;
      let anyError = false;
      let total_classified = 0;

      for (const sid of sidArr) {
        const s = sellerStats.get(sid);
        if (!s) continue;
        total_messages += s.message_count;
        total_classified += s.classified_messages;
        if (s.last_message_at && (!last_at || s.last_message_at > last_at)) {
          last_at = s.last_message_at;
        }
        if (s.source === "live") anyLive = true;
        if (s.source === "recent") anyRecent = true;
        const st = deriveStatus(s.job_status, s.message_count);
        if (st === "running") anyRunning = true;
        if (st === "error") anyError = true;
        if (st !== "done") allDone = false;
      }

      let seller_status: string;
      if (anyRunning) seller_status = "running";
      else if (anyError) seller_status = "error";
      else if (allDone && sidArr.length > 0) seller_status = "done";
      else seller_status = "idle";

      const groupSource: "live" | "recent" | "dump" = anyLive ? "live" : anyRecent ? "recent" : "dump";

      groups.push({
        shipment_id: sh_id,
        seller_ids: sidArr,
        thread_count: sidArr.length,
        message_count: total_messages,
        shipment_message_count: shMsgCount.get(sh_id) ?? 0,
        last_message_at: last_at,
        source: groupSource,
        seller_status,
        last_classified_count: total_classified,
        new_messages: Math.max(0, total_messages - total_classified),
        chat_id: null,
      });
    }

    // Step 6: append unassigned threads as individual entries with shipment_id: null
    for (const sid of sellersWithNoShipment) {
      const s = sellerStats.get(sid);
      if (!s) continue;
      groups.push({
        shipment_id: null,
        seller_ids: [sid],
        thread_count: 1,
        message_count: s.message_count,
        shipment_message_count: s.message_count,
        last_message_at: s.last_message_at,
        source: s.source,
        seller_status: deriveStatus(s.job_status, s.message_count),
        last_classified_count: s.classified_messages,
        new_messages: Math.max(0, s.message_count - s.classified_messages),
        chat_id: s.chat_id,
      });
    }

    // Sort: live first, then recent, then dump; within each bucket newest activity first
    function sourceRank(src: string) { return src === "live" ? 0 : src === "recent" ? 1 : 2; }
    function byActivity(a: ShipmentGroup, b: ShipmentGroup) {
      const sr = sourceRank(a.source) - sourceRank(b.source);
      if (sr !== 0) return sr;
      if (a.last_message_at && b.last_message_at) return b.last_message_at.localeCompare(a.last_message_at);
      if (a.last_message_at) return -1;
      if (b.last_message_at) return 1;
      return 0;
    }
    const assigned = groups.filter((g) => g.shipment_id !== null).sort(byActivity);
    const unassigned = groups.filter((g) => g.shipment_id === null).sort(byActivity);

    return NextResponse.json([...assigned, ...unassigned]);
  } catch (e) {
    console.error("cache-groups error:", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
