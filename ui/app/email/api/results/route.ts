import { NextRequest, NextResponse } from "next/server";
import { getSellerById, buildResultsForSeller } from "@/lib/db-utils";

export async function GET(req: NextRequest) {
  const seller = req.nextUrl.searchParams.get("seller");
  if (!seller) return NextResponse.json({ error: "seller required" }, { status: 400 });

  const sellerRow = await getSellerById(seller);
  if (!sellerRow) return NextResponse.json({ error: "seller not found" }, { status: 404 });

  const results = await buildResultsForSeller(seller);
  return NextResponse.json(results);
}
