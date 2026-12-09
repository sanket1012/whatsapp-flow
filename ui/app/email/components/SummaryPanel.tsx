"use client";
import { useState, useEffect, useCallback } from "react";

interface SummaryBullet { text: string; type: string; }
interface PendingAction {
  id: string;
  type: string;
  description: string;
  material?: string;
  reference?: string;
  status?: string;
  since?: string;
  resolved_at?: string | null;
  resolved_reason?: string | null;
  resolved_by?: string | null;
}
interface Stats {
  messages_today: number;
  listings_created_today: number;
  deals_finalized_today: number;
  documents_received_today: number;
  payment_claims_today: number;
}
interface Summary {
  generated_at?: string;
  summary_bullets: SummaryBullet[];
  pending_actions: PendingAction[];
  stats: Stats | null;
  running: boolean;
}

const BULLET_STYLE: Record<string, string> = {
  document_received: "border-l-blue-500 bg-blue-50 text-blue-900",
  listing_created:   "border-l-green-500 bg-green-50 text-green-900",
  deal_finalized:    "border-l-emerald-500 bg-emerald-50 text-emerald-900",
  payment_claim:     "border-l-purple-500 bg-purple-50 text-purple-900",
  logistics_update:  "border-l-cyan-500 bg-cyan-50 text-cyan-900",
  margin_discussion: "border-l-yellow-500 bg-yellow-50 text-yellow-900",
  pending_action:    "border-l-orange-500 bg-orange-50 text-orange-900",
  other:             "border-l-gray-400 bg-gray-50 text-gray-700",
};

const BULLET_ICON: Record<string, string> = {
  document_received: "📄",
  listing_created:   "📋",
  deal_finalized:    "🤝",
  payment_claim:     "💰",
  logistics_update:  "🚛",
  margin_discussion: "📊",
  pending_action:    "⚠️",
  other:             "💬",
};

const ACTION_STYLE: Record<string, string> = {
  CREATE_LISTING:          "bg-green-100 text-green-800 border-green-200",
  PROCESS_PAYMENT:         "bg-purple-100 text-purple-800 border-purple-200",
  FOLLOW_UP:               "bg-yellow-100 text-yellow-800 border-yellow-200",
  RESOLVE_DISPUTE:         "bg-red-100 text-red-800 border-red-200",
  REQUEST_DOCUMENT:        "bg-blue-100 text-blue-800 border-blue-200",
  RESUBMIT_DOCUMENT:       "bg-orange-100 text-orange-800 border-orange-200",
  RESOLVE_DOCUMENT_ISSUE:  "bg-rose-100 text-rose-800 border-rose-200",
  VEHICLE_DISPATCH:        "bg-cyan-100 text-cyan-800 border-cyan-200",
  PARTIAL_DISPATCH_PENDING:"bg-amber-100 text-amber-800 border-amber-200",
};

interface Props { sellerId?: string; chatId?: string; }

export default function SummaryPanel({ sellerId, chatId }: Props) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [resolveReason, setResolveReason] = useState("");

  const apiParam = sellerId
    ? `seller=${sellerId}`
    : `chat_id=${encodeURIComponent(chatId ?? "")}`;

  const load = useCallback(async () => {
    try {
      const d = await fetch(`/email/api/live-summary?${apiParam}`).then((r) => r.json());
      setSummary(d);
    } catch { /* ignore */ }
  }, [apiParam]);

  useEffect(() => {
    load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [load]);

  // Poll faster while generating
  useEffect(() => {
    if (!summary?.running) return;
    const t = setInterval(load, 8000);
    return () => clearInterval(t);
  }, [summary?.running, load]);

  async function handleGenerate() {
    await fetch(`/email/api/live-summary?${apiParam}`, { method: "POST" });
    setSummary((s) => s ? { ...s, running: true } : { running: true, summary_bullets: [], pending_actions: [], stats: null });
  }

  async function handleResolve(actionId: string) {
    if (!resolveReason.trim()) return;
    const param = sellerId
      ? `seller=${encodeURIComponent(sellerId)}`
      : `chat_id=${encodeURIComponent(chatId ?? "")}`;
    const res = await fetch(`/email/api/actions/${encodeURIComponent(actionId)}/resolve?${param}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resolved_reason: resolveReason.trim() }),
    });
    if (res.ok) {
      setResolvingId(null);
      setResolveReason("");
      load();
    }
  }

  const stats = summary?.stats;

  return (
    <div className="space-y-5">

      {/* Generate button */}
      <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-4 flex items-center justify-between gap-4">
        <div>
          <p className="text-sm font-semibold text-gray-800">AI Business Summary</p>
          {summary?.generated_at && (
            <p className="text-xs text-gray-400 mt-0.5">
              Last generated: {new Date(summary.generated_at).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" })}
            </p>
          )}
        </div>
        <button
          onClick={handleGenerate}
          disabled={summary?.running}
          className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors shrink-0 ${
            summary?.running
              ? "bg-gray-100 text-gray-400 cursor-not-allowed"
              : "bg-indigo-600 hover:bg-indigo-700 text-white"
          }`}
        >
          {summary?.running ? "⏳ Generating…" : "✦ Generate"}
        </button>
      </div>

      {/* Stats */}
      {stats && (
        <div className="grid grid-cols-5 gap-3">
          {[
            { label: "Emails Today",     value: stats.messages_today,            color: "bg-slate-700" },
            { label: "Listings",         value: stats.listings_created_today,    color: "bg-green-600" },
            { label: "Deals",            value: stats.deals_finalized_today,     color: "bg-emerald-600" },
            { label: "Documents",        value: stats.documents_received_today,  color: "bg-blue-600" },
            { label: "Payment Claims",   value: stats.payment_claims_today,      color: "bg-purple-600" },
          ].map((s) => (
            <div key={s.label} className={`${s.color} text-white rounded-xl p-3 text-center shadow-sm`}>
              <div className="text-xl font-bold">{s.value}</div>
              <div className="text-xs opacity-75 mt-0.5">{s.label}</div>
            </div>
          ))}
        </div>
      )}

      {/* Bullets */}
      {summary && summary.summary_bullets.length > 0 && (
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden">
          <div className="px-5 py-3 border-b border-gray-100">
            <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-widest">Summary</h3>
          </div>
          <div className="p-4 space-y-2">
            {summary.summary_bullets.map((b, i) => (
              <div key={i} className={`border-l-4 rounded-r-lg px-4 py-3 text-sm leading-relaxed ${BULLET_STYLE[b.type] ?? BULLET_STYLE.other}`}>
                <span className="mr-2">{BULLET_ICON[b.type] ?? "💬"}</span>
                {b.text}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Pending actions */}
      {summary && summary.pending_actions.length > 0 && (
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden">
          <div className="px-5 py-3 border-b border-gray-100">
            <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-widest">Action Items</h3>
          </div>
          <div className="p-4 space-y-2">
            {summary.pending_actions.map((a, i) => {
              const isResolved = a.status === "resolved";
              const isExpanded = resolvingId === a.id;
              return (
                <div key={i} className={`rounded-lg border ${isResolved ? "border-emerald-100 bg-emerald-50 opacity-75" : "border-gray-100 bg-gray-50"}`}>
                  <div className="flex items-start gap-3 p-3">
                    <div className="flex flex-col items-start gap-1 shrink-0">
                      {isResolved && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 font-semibold">✓ RESOLVED</span>
                      )}
                      <span className={`text-xs font-semibold px-2 py-1 rounded border ${isResolved ? "line-through opacity-60 " + (ACTION_STYLE[a.type] ?? "bg-gray-100 text-gray-500 border-gray-200") : ACTION_STYLE[a.type] ?? "bg-gray-100 text-gray-700 border-gray-200"}`}>
                        {a.type.replace(/_/g, " ")}
                      </span>
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className={`text-sm ${isResolved ? "text-gray-400 line-through" : "text-gray-700"}`}>{a.description}</p>
                      {(a.material || a.reference) && (
                        <p className={`text-xs mt-0.5 ${isResolved ? "text-gray-300 line-through" : "text-gray-400"}`}>
                          {a.material && <span>{a.material}</span>}
                          {a.reference && <span className="ml-1">({a.reference})</span>}
                        </p>
                      )}
                      {a.since && (
                        <p className="text-[10px] text-gray-400 mt-1">Since {a.since}</p>
                      )}
                      {isResolved && a.resolved_reason && (
                        <p className="text-emerald-600 text-xs mt-1">↳ {a.resolved_reason}</p>
                      )}
                      {isResolved && a.resolved_at && (
                        <p className="text-[10px] text-emerald-500 mt-0.5">Resolved {a.resolved_at.slice(0, 10)} by {a.resolved_by ?? "llm"}</p>
                      )}
                    </div>
                    {!isResolved && (
                      <button
                        onClick={() => { setResolvingId(isExpanded ? null : a.id); setResolveReason(""); }}
                        className="shrink-0 text-[11px] px-2 py-1 rounded border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 font-semibold"
                      >
                        {isExpanded ? "Cancel" : "Resolve"}
                      </button>
                    )}
                  </div>
                  {isExpanded && (
                    <div className="px-3 pb-3 flex gap-2">
                      <input
                        autoFocus
                        value={resolveReason}
                        onChange={(e) => setResolveReason(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") handleResolve(a.id); if (e.key === "Escape") { setResolvingId(null); setResolveReason(""); } }}
                        placeholder="Why is this resolved?"
                        className="flex-1 text-xs px-2 py-1.5 rounded border border-gray-200 focus:outline-none focus:border-emerald-400"
                      />
                      <button
                        onClick={() => handleResolve(a.id)}
                        disabled={!resolveReason.trim()}
                        className="text-xs px-3 py-1.5 rounded bg-emerald-600 text-white font-semibold disabled:opacity-40 hover:bg-emerald-700"
                      >
                        Confirm
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Empty state */}
      {!summary?.running && (!summary || (summary.summary_bullets.length === 0 && summary.pending_actions.length === 0)) && (
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-16 text-center">
          <div className="text-4xl mb-3">📝</div>
          <h3 className="text-base font-semibold text-gray-700 mb-2">No summary yet</h3>
          <p className="text-sm text-gray-400">Click "✦ Generate" above to create an AI summary of recent activity.</p>
        </div>
      )}
    </div>
  );
}
