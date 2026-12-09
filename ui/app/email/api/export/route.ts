import { NextRequest, NextResponse } from "next/server";
import {
  buildCategoryStats,
  buildMaterialStats,
  buildDeals,
  exportCategoriesCSV,
  exportMaterialsCSV,
  exportDealsCSV,
  exportMessagesCSV,
  exportDocumentsCSV,
  exportTransactionsCSV,
} from "@/lib/stats";
import { buildResultsForSeller, getSellerById } from "@/lib/db-utils";

const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:8000";

const TYPES: Record<string, { filename: string; generate: (r: any) => string }> = {
  categories: { filename: "stats_categories.csv", generate: (r) => exportCategoriesCSV(buildCategoryStats(r)) },
  materials: { filename: "stats_materials.csv", generate: (r) => exportMaterialsCSV(buildMaterialStats(r)) },
  deals: { filename: "stats_deals.csv", generate: (r) => exportDealsCSV(buildDeals(r)) },
  messages: { filename: "stats_messages.csv", generate: (r) => exportMessagesCSV(r.messages) },
  documents: { filename: "stats_documents.csv", generate: (r) => exportDocumentsCSV(r.messages) },
};

export async function GET(req: NextRequest) {
  const type = req.nextUrl.searchParams.get("type") ?? "categories";
  const seller = req.nextUrl.searchParams.get("seller");
  if (!seller) return NextResponse.json({ error: "seller required" }, { status: 400 });

  const sellerRow = await getSellerById(seller);
  if (!sellerRow) return NextResponse.json({ error: "seller not found" }, { status: 404 });

  if (type === "transactions") {
    const res = await fetch(`${AGENT_URL}/api/transactions?seller=${encodeURIComponent(seller)}`);
    if (!res.ok) return NextResponse.json({ error: `agent returned ${res.status}` }, { status: 502 });
    // Agent returns oldest first; the CSV has always been newest first.
    const transactions = ((await res.json()).transactions?.transactions ?? []).reverse();
    if (!transactions.length) {
      return NextResponse.json({ error: "no transactions found" }, { status: 404 });
    }
    const csv = exportTransactionsCSV(transactions);
    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="stats_transactions.csv"`,
      },
    });
  }

  const handler = TYPES[type];
  if (!handler) {
    return NextResponse.json({ error: `Unknown type: ${type}. Use: ${Object.keys(TYPES).join(", ")}, transactions` }, { status: 400 });
  }

  const results = await buildResultsForSeller(seller);
  const csv = handler.generate(results);
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${handler.filename}"`,
    },
  });
}
