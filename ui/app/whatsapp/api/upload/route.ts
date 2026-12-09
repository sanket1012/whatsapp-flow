import { NextRequest, NextResponse } from "next/server";
import { writeFile, mkdir } from "fs/promises";
import path from "path";
import AdmZip from "adm-zip";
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

    const lowerName = file.name.toLowerCase();
    const isTxt = lowerName.endsWith(".txt");
    const isZip = lowerName.endsWith(".zip");
    if (!isTxt && !isZip) {
      return NextResponse.json({ error: "Only .txt or .zip files are supported" }, { status: 400 });
    }

    const dir = await sellerDir(req);
    await mkdir(dir, { recursive: true });
    const buf = Buffer.from(await file.arrayBuffer());

    if (isTxt) {
      const dest = path.join(dir, "_chat.txt");
      await writeFile(dest, buf);
      return NextResponse.json({ ok: true, path: dest, size: buf.byteLength });
    }

    // .zip — extract _chat.txt + attachments into the seller dir
    const zip = new AdmZip(buf);
    const entries = zip.getEntries();
    let chatFound = false;
    let attachmentCount = 0;
    for (const entry of entries) {
      if (entry.isDirectory) continue;
      const base = path.basename(entry.entryName);
      if (!base || base.startsWith(".") || base === "Thumbs.db") continue;
      const data = entry.getData();
      // Normalize chat file name to _chat.txt
      if (/^(_chat\.txt|WhatsApp Chat with .*\.txt|chat\.txt)$/i.test(base)) {
        await writeFile(path.join(dir, "_chat.txt"), data);
        chatFound = true;
      } else {
        await writeFile(path.join(dir, base), data);
        attachmentCount += 1;
      }
    }
    if (!chatFound) {
      return NextResponse.json({ error: "No _chat.txt found inside the zip" }, { status: 400 });
    }
    return NextResponse.json({ ok: true, path: path.join(dir, "_chat.txt"), attachments: attachmentCount });
  } catch (e: unknown) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
