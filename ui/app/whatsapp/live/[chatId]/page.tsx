"use client";
import { useState, useEffect, useRef, useCallback } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import SummaryPanel from "../../components/SummaryPanel";

interface LiveMessage {
  id: string;
  timestamp: string | null;
  sender: string;
  text: string;
  attachments: string[];
  is_deleted: boolean;
}

type Tab = "messages" | "summary";

export default function LiveGroupPage() {
  const params = useParams<{ chatId: string }>();
  const chatId = decodeURIComponent(params.chatId);

  const [tab, setTab]           = useState<Tab>("messages");
  const [messages, setMessages] = useState<LiveMessage[]>([]);
  const [total, setTotal]       = useState(0);
  const [loading, setLoading]   = useState(true);
  const [search, setSearch]     = useState("");
  const bottomRef               = useRef<HTMLDivElement>(null);

  const loadMessages = useCallback(async () => {
    try {
      const d = await fetch(`/whatsapp/api/live-messages?chat_id=${encodeURIComponent(chatId)}&limit=500`).then((r) => r.json());
      setMessages(d.messages ?? []);
      setTotal(d.total ?? 0);
    } catch { /* ignore */ }
    finally { setLoading(false); }
  }, [chatId]);

  useEffect(() => {
    loadMessages();
    const t = setInterval(loadMessages, 10_000);
    return () => clearInterval(t);
  }, [loadMessages]);

  useEffect(() => {
    if (tab === "messages") bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, tab]);

  const filtered = search
    ? messages.filter((m) => m.text.toLowerCase().includes(search.toLowerCase()) || m.sender.toLowerCase().includes(search.toLowerCase()))
    : messages;

  return (
    <div className="min-h-screen bg-gray-50">
      <header className="bg-white border-b shadow-sm">
        <div className="max-w-5xl mx-auto px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Link href="/" className="text-gray-400 hover:text-gray-600 text-sm transition-colors">← Home</Link>
            <span className="text-gray-200">/</span>
            <div className="flex items-center gap-2">
              <span className="inline-block w-2 h-2 rounded-full bg-green-500 animate-pulse" />
              <h1 className="text-base font-bold text-gray-900">Live Group</h1>
              <span className="text-xs text-gray-400 font-mono hidden sm:block">{chatId}</span>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs text-gray-400">{total.toLocaleString()} messages</span>
            <button onClick={loadMessages} className="text-xs text-indigo-600 hover:text-indigo-800 border border-indigo-200 px-3 py-1.5 rounded-lg transition-colors">
              ↻ Refresh
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-5xl mx-auto px-4 py-6">

        {/* Tabs */}
        <div className="flex gap-1 bg-white rounded-xl shadow-sm border border-gray-100 p-1 mb-5 w-fit">
          {(["messages", "summary"] as Tab[]).map((t) => (
            <button key={t} onClick={() => setTab(t)}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                tab === t ? "bg-indigo-600 text-white shadow" : "text-gray-500 hover:bg-gray-50"
              }`}>
              {t === "messages" ? `Messages (${total.toLocaleString()})` : "✦ AI Summary"}
            </button>
          ))}
        </div>

        {loading && (
          <div className="flex items-center justify-center py-20 text-gray-400">
            <div className="text-center">
              <div className="text-4xl mb-3 animate-pulse">💬</div>
              <p>Loading messages…</p>
            </div>
          </div>
        )}

        {/* Messages tab */}
        {!loading && tab === "messages" && (
          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
            <div className="px-4 py-3 border-b border-gray-100">
              <input type="text" placeholder="Search messages…" value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-300"
              />
            </div>
            {filtered.length === 0 ? (
              <div className="py-16 text-center text-gray-400 text-sm">No messages found</div>
            ) : (
              <div className="divide-y divide-gray-50 max-h-[70vh] overflow-y-auto">
                {filtered.map((m) => (
                  <div key={m.id} className={`px-4 py-3 hover:bg-gray-50 ${m.is_deleted ? "opacity-40" : ""}`}>
                    <div className="flex items-baseline gap-2 mb-0.5">
                      <span className="text-xs font-semibold text-indigo-700">{m.sender}</span>
                      {m.timestamp && (
                        <span className="text-xs text-gray-400">
                          {new Date(m.timestamp).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" })}
                        </span>
                      )}
                      {m.is_deleted && <span className="text-xs text-red-400">deleted</span>}
                    </div>
                    <p className="text-sm text-gray-700 whitespace-pre-wrap break-words">{m.text || "—"}</p>
                    {m.attachments.length > 0 && (
                      <div className="mt-1 flex gap-1 flex-wrap">
                        {m.attachments.map((a, i) => (
                          <span key={i} className="text-xs bg-gray-100 text-gray-500 px-2 py-0.5 rounded">📎 {a}</span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
                <div ref={bottomRef} />
              </div>
            )}
          </div>
        )}

        {/* Summary tab */}
        {!loading && tab === "summary" && (
          <SummaryPanel chatId={chatId} />
        )}
      </div>
    </div>
  );
}
