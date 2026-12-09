"use client";
import { useState, useEffect, useCallback } from "react";
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";

interface EmailMessage {
  id: string | number;
  timestamp: string | null;
  sender: string;
  text: string;
  attachments: string[];
  category: string;
  sub_category: string | null;
  is_deleted: boolean;
}

const CATEGORY_COLOR: Record<string, string> = {
  SHIPMENT_LOADED:       "bg-emerald-100 text-emerald-700",
  DOCUMENT_SUBMISSION:   "bg-blue-100 text-blue-700",
  DOCUMENT_REVIEW:       "bg-indigo-100 text-indigo-700",
  DOCUMENT_ISSUE:        "bg-red-100 text-red-700",
  DOCUMENT_REJECTION:    "bg-red-200 text-red-800",
  DOCUMENT_RESUBMISSION: "bg-amber-100 text-amber-700",
  DOCUMENT_APPROVAL:     "bg-green-100 text-green-700",
  PORTAL_UPLOAD:         "bg-teal-100 text-teal-700",
  STATUS_UPDATE:         "bg-sky-100 text-sky-700",
  ESCALATION:            "bg-orange-100 text-orange-800",
  ACTION_REQUEST:        "bg-purple-100 text-purple-700",
  ACKNOWLEDGEMENT:       "bg-gray-100 text-gray-500",
  OTHER:                 "bg-gray-100 text-gray-400",
};

/** Strip Subject: prefix and quoted reply chains from stored message text */
function parseEmailText(raw: string): { subject: string; body: string } {
  const lines = raw.split("\n");
  let subject = "";
  let bodyStart = 0;

  // First line may be "Subject: ..."
  if (lines[0]?.startsWith("Subject:")) {
    subject = lines[0].replace(/^Subject:\s*/, "").trim();
    bodyStart = 1;
    if (lines[1]?.trim() === "") bodyStart = 2;
  }

  // Pre-join to handle multi-line "On ... wrote:" that wraps across lines
  const joined = lines.slice(bodyStart).join("\n");
  // Cut at multi-line Gmail quote header (On ... wrote: may span a line break)
  const quoteHeaderMatch = joined.search(/\nOn .{5,200}\n?wrote:/s);
  const cutAt = quoteHeaderMatch !== -1 ? quoteHeaderMatch : joined.length;
  const trimmedBlock = joined.slice(0, cutAt);

  const bodyLines: string[] = [];
  for (const line of trimmedBlock.split("\n")) {
    if (line.trim().startsWith(">")) break;
    const low = line.trim().toLowerCase().replace(/\*/g, "");
    // Stop at any signature-like line
    if (low === "--") break;
    if (/^(thanks|regards|best regards|warm regards|sincerely|cheers|yours truly|thankyou|thank you)(,|$)/.test(low)) break;
    bodyLines.push(line);
  }

  while (bodyLines.length && !bodyLines[bodyLines.length - 1].trim()) bodyLines.pop();

  return { subject, body: bodyLines.join("\n").trim() };
}

function fmtSender(raw: string): { name: string; email: string } {
  const m = raw.match(/^(.+?)\s*<([^>]+)>/);
  if (m) return { name: m[1].trim(), email: m[2].trim() };
  return { name: raw, email: "" };
}

function fmtTime(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export default function LiveGroupPage() {
  const params = useParams<{ chatId: string }>();
  const searchParams = useSearchParams();
  const chatId = decodeURIComponent(params.chatId);
  const entitySlug = searchParams.get("entity") ?? "marketplace-seller";

  const [messages, setMessages] = useState<EmailMessage[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<Set<string | number>>(new Set());

  const loadMessages = useCallback(async () => {
    try {
      const d = await fetch(`/email/api/live-messages?chat_id=${encodeURIComponent(chatId)}&limit=500`).then((r) => r.json());
      setMessages(d.messages ?? []);
      setTotal(d.total ?? 0);
    } catch { /* ignore */ }
    finally { setLoading(false); }
  }, [chatId]);

  useEffect(() => { loadMessages(); }, [loadMessages]);

  const filtered = search
    ? messages.filter((m) => {
        const { body } = parseEmailText(m.text);
        return body.toLowerCase().includes(search.toLowerCase()) || m.sender.toLowerCase().includes(search.toLowerCase());
      })
    : messages;

  function toggleExpand(id: string | number) {
    setExpanded((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  return (
    <div className="min-h-screen bg-[#F6F6F6]">
      <header className="bg-white border-b border-[#EAECF0]">
        <div className="max-w-4xl mx-auto px-5 h-[66px] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Link href={`/?entity=${entitySlug}`} className="text-[#667085] hover:text-[#344054] text-xs transition">← Conversations</Link>
            <span className="text-[#EAECF0]">/</span>
            <h1 className="text-sm font-semibold text-[#101828] truncate max-w-[300px]">{chatId}</h1>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs text-[#667085]">{total} emails</span>
            <button onClick={loadMessages} className="text-xs text-[#004EEB] border border-[#B2DDFF] px-3 py-1.5 rounded-lg hover:bg-[#EFF8FF] transition-colors">
              ↻ Refresh
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-4xl mx-auto px-5 py-6">
        {/* Search */}
        <div className="mb-4">
          <input
            type="text"
            placeholder="Search emails…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full border border-[#D0D5DD] rounded-lg px-4 py-2.5 text-sm text-[#101828] placeholder:text-[#98A2B3] focus:outline-none focus:ring-2 focus:ring-[#004EEB]/30 bg-white"
          />
        </div>

        {loading && (
          <div className="flex items-center justify-center py-20 text-[#667085]">
            <div className="text-center">
              <div className="text-4xl mb-3 animate-pulse">✉️</div>
              <p className="text-sm">Loading emails…</p>
            </div>
          </div>
        )}

        {!loading && filtered.length === 0 && (
          <div className="py-16 text-center text-[#667085] text-sm">No emails found</div>
        )}

        {!loading && filtered.length > 0 && (
          <div className="space-y-3">
            {filtered.map((m) => {
              const { subject, body } = parseEmailText(m.text);
              const { name: senderName, email: senderEmail } = fmtSender(m.sender);
              const isExpanded = expanded.has(m.id);
              const catColor = CATEGORY_COLOR[m.category] ?? CATEGORY_COLOR.OTHER;

              return (
                <div
                  key={m.id}
                  className="bg-white rounded-xl border border-[#EAECF0] shadow-[0px_1px_2px_0px_rgba(16,24,40,0.05)] overflow-hidden"
                >
                  {/* Email header row */}
                  <div
                    className="px-5 py-3.5 cursor-pointer hover:bg-[#F9FAFB] transition-colors"
                    onClick={() => toggleExpand(m.id)}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-3 flex-1 min-w-0">
                        {/* Avatar */}
                        <div className="w-8 h-8 rounded-full bg-[#EFF8FF] border border-[#B2DDFF] flex items-center justify-center shrink-0 mt-0.5">
                          <span className="text-xs font-semibold text-[#004EEB]">
                            {senderName.charAt(0).toUpperCase()}
                          </span>
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-semibold text-[#101828]">{senderName}</span>
                            {senderEmail && (
                              <span className="text-xs text-[#98A2B3]">&lt;{senderEmail}&gt;</span>
                            )}
                          </div>
                          {subject && (
                            <p className="text-xs text-[#667085] mt-0.5 truncate">{subject}</p>
                          )}
                          {!isExpanded && body && (
                            <p className="text-xs text-[#98A2B3] mt-0.5 truncate">{body}</p>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${catColor}`}>
                          {m.category.replace(/_/g, " ")}
                        </span>
                        {m.sub_category && (
                          <span className="text-xs text-[#98A2B3]">· {m.sub_category.replace(/_/g, " ")}</span>
                        )}
                        <span className="text-xs text-[#98A2B3] whitespace-nowrap hidden sm:block">
                          {fmtTime(m.timestamp)}
                        </span>
                        <span className="text-[#D0D5DD] text-xs">{isExpanded ? "▲" : "▼"}</span>
                      </div>
                    </div>
                  </div>

                  {/* Expanded body */}
                  {isExpanded && (
                    <div className="px-5 pb-4 border-t border-[#F2F4F7]">
                      <p className="text-xs text-[#98A2B3] mt-3 mb-2">{fmtTime(m.timestamp)}</p>
                      {body ? (
                        <p className="text-sm text-[#344054] whitespace-pre-wrap leading-relaxed">{body}</p>
                      ) : (
                        <p className="text-sm text-[#98A2B3] italic">No message body</p>
                      )}
                      {m.attachments.length > 0 && (
                        <div className="mt-3 flex gap-2 flex-wrap">
                          {m.attachments.map((a, i) => (
                            <span key={i} className="text-xs bg-[#F2F4F7] text-[#475467] px-2.5 py-1 rounded-lg border border-[#EAECF0]">
                              📎 {a}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
