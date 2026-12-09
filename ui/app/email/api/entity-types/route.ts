import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/db";
import { getSessionUser } from "@/lib/session";
import type mysql from "mysql2/promise";

export async function GET(req: NextRequest) {
  const pool = await getPool();
  const user = await getSessionUser(req);
  // Non-admins only see entity types THEY created; admins see everything.
  const isRestricted = !!user && !user.isAdmin;
  const entityWhere = isRestricted ? "WHERE et.owner_user_id = ?" : "";
  const sellerOwnerJoin = isRestricted ? " AND s.owner_user_id = ?" : "";
  const params: string[] = [];
  if (isRestricted) params.push(user!.id);      // for entity WHERE
  if (isRestricted) params.push(user!.id);      // for seller JOIN filter

  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    `SELECT et.id, et.slug, et.label, et.entity_type,
            COUNT(DISTINCT s.id) AS seller_count
     FROM entity_types et
     LEFT JOIN channels s ON s.entity_type_id = et.id${sellerOwnerJoin}
     ${entityWhere}
     GROUP BY et.id
     ORDER BY et.id ASC`,
    params
  );

  // For marketplace-shipment, count distinct SH IDs across all messages
  // instead of seller rows (each thread = one seller, but shipments are what matters).
  const shipmentEntityIds = rows
    .filter((r) => String(r.slug).includes("shipment"))
    .map((r) => Number(r.id));

  let shipmentCounts: Record<number, number> = {};
  if (shipmentEntityIds.length > 0) {
    const placeholders = shipmentEntityIds.map(() => "?").join(",");
    const shipmentOwnerClause = user && !user.isAdmin ? " AND s.owner_user_id = ?" : "";
    const shipmentParams: (number | string)[] = [...shipmentEntityIds];
    if (user && !user.isAdmin) shipmentParams.push(user.id);
    const [shRows] = await pool.execute<mysql.RowDataPacket[]>(
      `SELECT s.entity_type_id,
              COUNT(DISTINCT jt.sh_id) AS shipment_count
       FROM wa_events w
       JOIN channels s ON w.client_id = s.id,
       JSON_TABLE(
         JSON_EXTRACT(w.metadata, '$.shipment_ids'),
         '$[*]' COLUMNS (sh_id VARCHAR(30) PATH '$')
       ) jt
       WHERE s.entity_type_id IN (${placeholders})${shipmentOwnerClause}
         AND jt.sh_id IS NOT NULL AND jt.sh_id != '' AND jt.sh_id != 'null'
       GROUP BY s.entity_type_id`,
      shipmentParams
    );
    for (const r of shRows) {
      shipmentCounts[Number(r.entity_type_id)] = Number(r.shipment_count);
    }
  }

  return NextResponse.json(rows.map((r) => {
    const id = Number(r.id);
    const isShipment = String(r.slug).includes("shipment");
    return {
      id,
      slug: String(r.slug),
      label: String(r.label),
      entity_type: String(r.entity_type ?? ""),
      seller_count: Number(r.seller_count),
      shipment_count: isShipment ? (shipmentCounts[id] ?? 0) : null,
    };
  }));
}

export async function POST(req: NextRequest) {
  // Any logged-in user can create their own entity types. Uniqueness is per-owner
  // (two users can both have a slug "customer-emails" that stays private to each).
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "not authenticated" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const slug = (body.slug ?? "").trim();
  if (!slug) return NextResponse.json({ error: "slug required" }, { status: 400 });

  const label = (body.label ?? slug).trim() || slug;
  const entity_type = (body.entity_type ?? "EMAIL").trim();
  const pool = await getPool();

  const [existing] = await pool.execute<mysql.RowDataPacket[]>(
    "SELECT id FROM entity_types WHERE slug = ? AND owner_user_id = ? LIMIT 1",
    [slug, user.id]
  );
  if ((existing as mysql.RowDataPacket[]).length > 0) {
    return NextResponse.json({ error: "Entity with this slug already exists" }, { status: 409 });
  }

  const [result] = await pool.execute<mysql.ResultSetHeader>(
    "INSERT INTO entity_types (slug, label, created_at, entity_type, owner_user_id) VALUES (?, ?, CURDATE(), ?, ?)",
    [slug, label, entity_type, user.id]
  );
  return NextResponse.json({ id: result.insertId, slug, label, entity_type, seller_count: 0 }, { status: 201 });
}
