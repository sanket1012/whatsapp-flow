import { NextRequest, NextResponse } from "next/server";
import { getSellerByChatId, getLiveMessagesForSeller } from "@/lib/db-utils";

export async function GET(req: NextRequest) {
  const chatId = req.nextUrl.searchParams.get("chat_id");
  if (!chatId) return NextResponse.json({ error: "chat_id required" }, { status: 400 });

  const limit = parseInt(req.nextUrl.searchParams.get("limit") ?? "200", 10);
  const seller = await getSellerByChatId(chatId);
  if (!seller) return NextResponse.json({ error: "seller not found" }, { status: 404 });

  const messages = await getLiveMessagesForSeller(seller.id, limit);
  return NextResponse.json({ messages, total: messages.length, summary: null });
}
