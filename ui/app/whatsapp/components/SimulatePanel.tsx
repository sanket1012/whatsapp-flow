"use client";
import { useState, useEffect, useRef, useMemo } from "react";
import { Message, CATEGORY_COLORS } from "@/lib/types";

interface Props {
  messages: Message[];
}

const CATEGORY_SHORT: Record<string, string> = {
  PRICE_NEGOTIATION: "Price",
  DEAL_FINALIZATION: "Deal",
  LISTING_CREATION: "Listing",
  DOCUMENT_SHARING: "Doc",
  LOGISTICS_UPDATE: "Logistics",
  PAYMENT_CLAIMS: "Payment",
  APP_ISSUES: "App",
  OTHER: "",
};

// Deterministic hue from sender name so each person gets a consistent colour
function senderColor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) & 0xffff;
  return `hsl(${h % 360},55%,38%)`;
}

export default function SimulatePanel({ messages }: Props) {
  // Build sorted unique date list
  const allDates = useMemo(() => {
    const s = new Set<string>();
    for (const m of messages) {
      if (m.timestamp) s.add(m.timestamp.slice(0, 10));
    }
    return Array.from(s).sort();
  }, [messages]);

  const [dayIdx, setDayIdx] = useState(0);
  const [showCategory, setShowCategory] = useState(true);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [dayIdx]);

  if (allDates.length === 0) {
    return (
      <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-16 text-center">
        <div className="text-4xl mb-3">📭</div>
        <p className="text-gray-500 text-sm">No messages with timestamps found.</p>
      </div>
    );
  }

  const selectedDate = allDates[dayIdx];
  const dayMessages = messages.filter((m) => m.timestamp?.startsWith(selectedDate));

  // Group consecutive messages by same sender into "bubbles"
  type BubbleGroup = { sender: string; msgs: Message[] };
  const groups: BubbleGroup[] = [];
  for (const m of dayMessages) {
    const last = groups[groups.length - 1];
    if (last && last.sender === m.sender) {
      last.msgs.push(m);
    } else {
      groups.push({ sender: m.sender, msgs: [m] });
    }
  }

  const dateLabel = new Date(selectedDate).toLocaleDateString("en-IN", {
    weekday: "long", day: "numeric", month: "long", year: "numeric",
  });

  return (
    <div className="flex flex-col h-[80vh]">
      {/* Day navigator bar */}
      <div className="bg-white rounded-xl border border-gray-100 shadow-sm px-4 py-3 mb-3 flex items-center gap-3 flex-wrap">
        <button
          onClick={() => setDayIdx((i) => Math.max(0, i - 1))}
          disabled={dayIdx === 0}
          className="px-3 py-1.5 rounded-lg border text-sm hover:bg-gray-50 disabled:opacity-30 transition-colors"
        >← Prev day</button>

        <div className="flex-1 flex items-center justify-center gap-1 flex-wrap min-w-0">
          {allDates.map((d, i) => {
            const count = messages.filter((m) => m.timestamp?.startsWith(d)).length;
            const isSelected = i === dayIdx;
            return (
              <button
                key={d}
                onClick={() => setDayIdx(i)}
                title={`${new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })} — ${count} messages`}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                  isSelected
                    ? "bg-indigo-600 text-white shadow"
                    : "bg-gray-100 text-gray-600 hover:bg-indigo-100 hover:text-indigo-700"
                }`}
              >
                {new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}
                <span className={`ml-1 ${isSelected ? "opacity-80" : "opacity-50"}`}>({count})</span>
              </button>
            );
          })}
        </div>

        <button
          onClick={() => setDayIdx((i) => Math.min(allDates.length - 1, i + 1))}
          disabled={dayIdx === allDates.length - 1}
          className="px-3 py-1.5 rounded-lg border text-sm hover:bg-gray-50 disabled:opacity-30 transition-colors"
        >Next day →</button>

        <button
          onClick={() => setShowCategory((v) => !v)}
          className={`px-2.5 py-1.5 rounded-lg text-xs border transition-colors ${
            showCategory ? "bg-indigo-50 border-indigo-200 text-indigo-700" : "border-gray-200 text-gray-400"
          }`}
          title="Toggle category badges"
        >🏷️</button>
      </div>

      {/* Chat area */}
      <div className="flex-1 overflow-y-auto bg-[#e5ddd5] rounded-xl p-4 space-y-1">

        {/* Date header */}
        <div className="flex justify-center mb-4">
          <span className="bg-white/80 text-gray-500 text-xs px-3 py-1 rounded-full shadow-sm">
            {dateLabel} · {dayMessages.length} messages
          </span>
        </div>

        {dayMessages.length === 0 && (
          <div className="text-center text-gray-400 text-sm py-10">No messages this day.</div>
        )}

        {groups.map((group, gi) => (
          <div key={gi} className="space-y-0.5">
            {group.msgs.map((msg, mi) => {
              const isFirst = mi === 0;
              const time = msg.timestamp
                ? new Date(msg.timestamp).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })
                : "";
              const cat = msg.category;
              const catLabel = CATEGORY_SHORT[cat] || "";
              const catColor = CATEGORY_COLORS[cat] ?? "bg-gray-100 text-gray-600";

              return (
                <div key={msg.id} className="flex items-end gap-1">
                  {/* Spacer for right-side alignment (all messages same side since we don't know "us") */}
                  <div className="max-w-[75%] min-w-0">
                    <div className="bg-white rounded-xl rounded-tl-none px-3 py-2 shadow-sm relative">
                      {/* Sender name on first bubble in group */}
                      {isFirst && (
                        <p className="text-xs font-semibold mb-0.5" style={{ color: senderColor(group.sender) }}>
                          {group.sender}
                        </p>
                      )}

                      {/* Message text */}
                      {msg.text && msg.text !== "[media/attachment]" ? (
                        <p className="text-sm text-gray-800 whitespace-pre-wrap break-words leading-relaxed">
                          {msg.text}
                        </p>
                      ) : msg.attachments.length > 0 ? (
                        <p className="text-sm text-gray-400 italic">
                          📎 {msg.attachments.join(", ")}
                        </p>
                      ) : (
                        <p className="text-sm text-gray-300 italic">(no text)</p>
                      )}

                      {/* Attachments (if text also present) */}
                      {msg.text && msg.text !== "[media/attachment]" && msg.attachments.length > 0 && (
                        <p className="text-xs text-gray-400 mt-0.5">📎 {msg.attachments.join(", ")}</p>
                      )}

                      {/* Footer: time + category badge */}
                      <div className="flex items-center justify-end gap-1.5 mt-1">
                        {showCategory && catLabel && (
                          <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${catColor}`}>
                            {catLabel}
                          </span>
                        )}
                        <span className="text-[10px] text-gray-400">{time}</span>
                        {msg.is_deleted && (
                          <span className="text-[10px] text-red-400">deleted</span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ))}

        <div ref={bottomRef} />
      </div>

      {/* Footer summary for the day */}
      <div className="bg-white rounded-xl border border-gray-100 shadow-sm px-4 py-2 mt-3 flex gap-4 flex-wrap text-xs text-gray-500">
        {(["DEAL_FINALIZATION", "DOCUMENT_SHARING", "PAYMENT_CLAIMS", "PRICE_NEGOTIATION", "LOGISTICS_UPDATE"] as const).map((cat) => {
          const n = dayMessages.filter((m) => m.category === cat).length;
          if (!n) return null;
          return (
            <span key={cat}>
              <span className={`inline-block w-2 h-2 rounded-full mr-1 ${CATEGORY_COLORS[cat]?.split(" ")[0] ?? "bg-gray-300"}`} />
              {CATEGORY_SHORT[cat]}: <strong>{n}</strong>
            </span>
          );
        })}
      </div>
    </div>
  );
}
