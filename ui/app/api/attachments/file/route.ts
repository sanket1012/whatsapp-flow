import { NextRequest, NextResponse } from "next/server";

const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:8000";

export async function GET(req: NextRequest) {
  const seller   = req.nextUrl.searchParams.get("seller");
  const filename = req.nextUrl.searchParams.get("filename");
  if (!seller || !filename) return NextResponse.json({ error: "seller and filename required" }, { status: 400 });
  try {
    const res = await fetch(`${AGENT_URL}/api/attachments/file?seller=${encodeURIComponent(seller)}&filename=${encodeURIComponent(filename)}`);
    if (!res.ok) return NextResponse.json({ error: "File not found" }, { status: res.status });
    const contentType = res.headers.get("content-type") ?? "application/octet-stream";
    const buffer = await res.arrayBuffer();
    return new NextResponse(buffer, { headers: { "Content-Type": contentType, "Cache-Control": "private, max-age=3600" } });
  } catch (e) {
    return NextResponse.json({ error: `Agent unreachable: ${e}` }, { status: 502 });
  }
}
