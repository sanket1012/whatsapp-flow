import { NextRequest, NextResponse } from "next/server";
import { writeFile, mkdir } from "fs/promises";
import path from "path";
import { getPool } from "@/lib/db";
import type mysql from "mysql2/promise";

const AGENT_DIR = path.resolve(process.cwd(), "..");

async function sellerDir(req: NextRequest): Promise<string> {
  const seller = req.nextUrl.searchParams.get("seller");
  if (!seller) return AGENT_DIR;
  const pool = await getPool();
  const [rows] = await pool.execute<mysql.RowDataPacket[]>("SELECT name FROM channels WHERE id = ?", [parseInt(seller, 10)]);
  const name = rows[0]?.name;
  return path.join(AGENT_DIR, "sellers", name ?? seller);
}

export async function POST(req: NextRequest) {
  try {
    const formData = await req.formData();
    const file = formData.get("file") as File | null;
    if (!file) return NextResponse.json({ error: "No file provided" }, { status: 400 });
    if (!file.name.endsWith(".txt")) {
      return NextResponse.json({ error: "Only .txt files are supported" }, { status: 400 });
    }

    const dir = await sellerDir(req);
    await mkdir(dir, { recursive: true });
    const dest = path.join(dir, "_chat.txt");
    await writeFile(dest, Buffer.from(await file.arrayBuffer()));
    return NextResponse.json({ ok: true, path: dest, size: (await file.arrayBuffer()).byteLength });
  } catch (e: unknown) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
