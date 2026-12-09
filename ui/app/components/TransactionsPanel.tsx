"use client";
import { useState, useEffect, useRef, useCallback } from "react";
import {
  Transaction, TransactionStatus, LifecycleStage,
  TransactionsResult, TransactionProgress, Message,
  TransactionDocument,
  CATEGORY_COLORS,
} from "@/lib/types";

interface Props {
  sellerId: string;
}

// ─── Inline icon set (Lucide-style stroke SVGs) ────────────────────────────
type IconName =
  | "truck" | "check" | "check-circle" | "x" | "x-circle" | "alert"
  | "package" | "file" | "paperclip" | "image" | "route" | "clipboard"
  | "message" | "rupee" | "card" | "handshake" | "chevron-down" | "chevron-up"
  | "swap" | "search" | "play" | "square" | "refresh" | "rotate" | "hash";

function Icon({ name, className = "w-3.5 h-3.5" }: { name: IconName; className?: string }) {
  const P = { fill: "none", stroke: "currentColor", strokeWidth: 1.75, strokeLinecap: "round", strokeLinejoin: "round" } as const;
  const svgProps = { viewBox: "0 0 24 24", className, xmlns: "http://www.w3.org/2000/svg" };
  switch (name) {
    case "truck":        return <svg {...svgProps}><path d="M14 18V6H1v12h1M14 18h6l3-4v-4h-9M8 18h6M5 22a2 2 0 100-4 2 2 0 000 4zM19 22a2 2 0 100-4 2 2 0 000 4z" {...P}/></svg>;
    case "check":        return <svg {...svgProps}><path d="M20 6L9 17l-5-5" {...P}/></svg>;
    case "check-circle": return <svg {...svgProps}><circle cx="12" cy="12" r="10" {...P}/><path d="M9 12l2 2 4-4" {...P}/></svg>;
    case "x":            return <svg {...svgProps}><path d="M18 6L6 18M6 6l12 12" {...P}/></svg>;
    case "x-circle":     return <svg {...svgProps}><circle cx="12" cy="12" r="10" {...P}/><path d="M15 9l-6 6M9 9l6 6" {...P}/></svg>;
    case "alert":        return <svg {...svgProps}><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0zM12 9v4M12 17h.01" {...P}/></svg>;
    case "package":      return <svg {...svgProps}><path d="M16.5 9.4l-9-5.19M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16zM3.27 6.96L12 12.01l8.73-5.05M12 22.08V12" {...P}/></svg>;
    case "file":         return <svg {...svgProps}><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8zM14 2v6h6M16 13H8M16 17H8M10 9H8" {...P}/></svg>;
    case "paperclip":    return <svg {...svgProps}><path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48" {...P}/></svg>;
    case "image":        return <svg {...svgProps}><rect x="3" y="3" width="18" height="18" rx="2" {...P}/><circle cx="8.5" cy="8.5" r="1.5" {...P}/><path d="M21 15l-5-5L5 21" {...P}/></svg>;
    case "route":        return <svg {...svgProps}><circle cx="6" cy="19" r="3" {...P}/><path d="M9 19h8.5a3.5 3.5 0 000-7h-11a3.5 3.5 0 010-7H15" {...P}/><circle cx="18" cy="5" r="3" {...P}/></svg>;
    case "clipboard":    return <svg {...svgProps}><path d="M16 4h2a2 2 0 012 2v14a2 2 0 01-2 2H6a2 2 0 01-2-2V6a2 2 0 012-2h2" {...P}/><rect x="8" y="2" width="8" height="4" rx="1" {...P}/><path d="M9 14l2 2 4-4" {...P}/></svg>;
    case "message":      return <svg {...svgProps}><path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z" {...P}/></svg>;
    case "rupee":        return <svg {...svgProps}><path d="M6 3h12M6 8h12M6 13l9 8M6 13a5 5 0 005-5" {...P}/></svg>;
    case "card":         return <svg {...svgProps}><rect x="1" y="4" width="22" height="16" rx="2" {...P}/><path d="M1 10h22" {...P}/></svg>;
    case "handshake":    return <svg {...svgProps}><path d="M11 17l2 2 4-4M12 5v0a5 5 0 015 5v1M7 11V10a5 5 0 015-5M3 12l6-6M21 12l-6-6" {...P}/></svg>;
    case "chevron-down": return <svg {...svgProps}><path d="M6 9l6 6 6-6" {...P}/></svg>;
    case "chevron-up":   return <svg {...svgProps}><path d="M18 15l-6-6-6 6" {...P}/></svg>;
    case "swap":         return <svg {...svgProps}><path d="M7 16H3l4-4M17 8h4l-4 4M3 12h14M21 12H7" {...P}/></svg>;
    case "search":       return <svg {...svgProps}><circle cx="11" cy="11" r="8" {...P}/><path d="M21 21l-4.35-4.35" {...P}/></svg>;
    case "play":         return <svg {...svgProps}><path d="M5 3l14 9-14 9V3z" {...P}/></svg>;
    case "square":       return <svg {...svgProps}><rect x="6" y="6" width="12" height="12" rx="1" {...P}/></svg>;
    case "refresh":      return <svg {...svgProps}><path d="M23 4v6h-6M1 20v-6h6M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15" {...P}/></svg>;
    case "rotate":       return <svg {...svgProps}><path d="M3 12a9 9 0 019-9 9.75 9.75 0 016.74 2.74L21 8M21 3v5h-5M21 12a9 9 0 01-9 9 9.75 9.75 0 01-6.74-2.74L3 16M3 21v-5h5" {...P}/></svg>;
    case "hash":         return <svg {...svgProps}><path d="M4 9h16M4 15h16M10 3L8 21M16 3l-2 18" {...P}/></svg>;
  }
}

// ─── Constants ─────────────────────────────────────────────────────────────

const STATUS_PILL: Record<TransactionStatus, string> = {
  active:    "bg-slate-100 text-slate-700 border-slate-200",
  completed: "bg-slate-900 text-white border-slate-900",
  disputed:  "bg-white text-slate-900 border-slate-900",
  cancelled: "bg-white text-slate-400 border-slate-200",
};

const LIFECYCLE_STAGES: LifecycleStage[] = [
  "negotiating", "deal_confirmed", "listing_created",
  "in_transit", "delivered", "documents_received", "payment_released",
];

const STAGE_LABELS: Record<LifecycleStage, string> = {
  negotiating:        "Negotiating",
  deal_confirmed:     "Confirmed",
  listing_created:    "Listed",
  in_transit:         "In Transit",
  delivered:          "Delivered",
  documents_received: "Docs In",
  payment_released:   "Paid",
};

const EVENT_ICON: Record<string, IconName> = {
  price_negotiation: "message",
  deal_confirmed:    "handshake",
  listing_created:   "clipboard",
  listing_approved:  "check-circle",
  dispatched:        "truck",
  in_transit:        "route",
  delivered:         "package",
  document_received: "file",
  payment_requested: "card",
  payment_released:  "rupee",
  claim_raised:      "alert",
  claim_settled:     "check",
};

function fmt(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n >= 10000000) return `₹${(n / 10000000).toFixed(2)} Cr`;
  if (n >= 100000) return `₹${(n / 100000).toFixed(1)} L`;
  return `₹${n.toLocaleString("en-IN")}`;
}

// ─── Lifecycle stepper ─────────────────────────────────────────────────────
function LifecycleStepper({ stage }: { stage: LifecycleStage }) {
  const current = LIFECYCLE_STAGES.indexOf(stage);
  return (
    <div className="flex items-center gap-0.5">
      {LIFECYCLE_STAGES.map((s, i) => {
        const done = i <= current;
        const isCurrent = i === current;
        return (
          <div key={s} className="flex items-center gap-0.5" title={STAGE_LABELS[s]}>
            <div className={`rounded-full transition-all ${
              isCurrent ? "w-2 h-2 bg-slate-900 ring-2 ring-slate-200" :
              done ? "w-1.5 h-1.5 bg-slate-700" : "w-1.5 h-1.5 bg-slate-200"
            }`} />
            {i < LIFECYCLE_STAGES.length - 1 && (
              <div className={`w-3 h-px ${i < current ? "bg-slate-400" : "bg-slate-200"}`} />
            )}
          </div>
        );
      })}
      <span className="ml-2 text-xs text-slate-500">{STAGE_LABELS[stage]}</span>
    </div>
  );
}

type CardTab = "overview" | "messages";

// ─── Document modal ────────────────────────────────────────────────────────
function DocumentFieldsModal({ doc, allTransactions, currentTxnId, sellerId, onClose, onReassigned }: {
  doc: TransactionDocument;
  allTransactions: Transaction[];
  currentTxnId: string;
  sellerId: string;
  onClose: () => void;
  onReassigned: () => void;
}) {
  const [reassigning, setReassigning] = useState(false);
  const [targetTxnId, setTargetTxnId] = useState("");
  const [saving, setSaving] = useState(false);
  const [searchTxn, setSearchTxn] = useState("");

  const fields = (doc.document_extraction as any)?.fields ?? {};
  const summary = (doc.document_extraction as any)?.summary;
  const fieldEntries = Object.entries(fields).filter(([, v]) => v != null && v !== "");

  const otherTransactions = allTransactions.filter(t => t.transaction_id !== currentTxnId);
  const filteredTxns = otherTransactions.filter(t =>
    !searchTxn ||
    t.transaction_id.toLowerCase().includes(searchTxn.toLowerCase()) ||
    (t.invoice_number ?? "").toLowerCase().includes(searchTxn.toLowerCase()) ||
    (t.material ?? "").toLowerCase().includes(searchTxn.toLowerCase()) ||
    (t.vehicle_number ?? "").toLowerCase().includes(searchTxn.toLowerCase())
  );

  async function doReassign() {
    if (!targetTxnId) return;
    setSaving(true);
    await fetch(`/whatsapp/api/transactions?seller=${sellerId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ from_txn_id: currentTxnId, to_txn_id: targetTxnId, doc_id: doc.id }),
    });
    setSaving(false);
    onReassigned();
    onClose();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" onClick={onClose}>
      <div className="bg-white rounded-lg border border-slate-200 shadow-xl max-w-lg w-full max-h-[85vh] overflow-y-auto"
        onClick={e => e.stopPropagation()}>
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="font-medium text-slate-900 text-sm">{doc.document_type || "Document"}</div>
            <div className="text-xs text-slate-500 mt-0.5 truncate">{doc.filename}</div>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-700 shrink-0" aria-label="Close">
            <Icon name="x" className="w-4 h-4" />
          </button>
        </div>

        {summary && (
          <div className="px-5 pt-4">
            <p className="text-xs text-slate-600 bg-slate-50 rounded-md border border-slate-200 px-3 py-2">
              {summary}
            </p>
          </div>
        )}

        {fieldEntries.length > 0 && (
          <div className="px-5 pt-4">
            <p className="text-xs font-medium text-slate-500 uppercase tracking-wide mb-2">Extracted Fields</p>
            <div className="rounded-md border border-slate-200 overflow-hidden">
              <table className="w-full text-xs">
                <tbody>
                  {fieldEntries.map(([k, v], idx) => (
                    <tr key={k} className={idx % 2 === 0 ? "bg-white" : "bg-slate-50"}>
                      <td className="px-3 py-1.5 text-slate-500 w-2/5 align-top">
                        {k.replace(/_/g, " ")}
                      </td>
                      <td className="px-3 py-1.5 text-slate-900 font-mono break-all">
                        {String(v)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div className="px-5 py-4">
          {!reassigning ? (
            <button onClick={() => setReassigning(true)}
              className="w-full border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium py-2 rounded-md transition-colors flex items-center justify-center gap-1.5">
              <Icon name="swap" className="w-3.5 h-3.5" />
              Reassign to another transaction
            </button>
          ) : (
            <div className="space-y-2">
              <p className="text-xs font-medium text-slate-700">Select target transaction:</p>
              <div className="relative">
                <Icon name="search" className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input value={searchTxn} onChange={e => setSearchTxn(e.target.value)}
                  placeholder="Search by ID, invoice, material, vehicle…"
                  className="w-full border border-slate-300 rounded-md pl-8 pr-3 py-1.5 text-xs focus:outline-none focus:border-slate-500" />
              </div>
              <div className="max-h-40 overflow-y-auto border border-slate-200 rounded-md">
                {filteredTxns.slice(0, 20).map(t => (
                  <button key={t.transaction_id}
                    onClick={() => setTargetTxnId(t.transaction_id)}
                    className={`w-full text-left px-3 py-2 text-xs border-b border-slate-100 last:border-0 transition-colors ${
                      targetTxnId === t.transaction_id
                        ? "bg-slate-900 text-white"
                        : "text-slate-700 hover:bg-slate-50"
                    }`}>
                    <span className={`font-mono mr-2 ${targetTxnId === t.transaction_id ? "text-slate-300" : "text-slate-400"}`}>
                      {t.transaction_id}
                    </span>
                    {t.material ?? "—"}
                    {t.invoice_number && <span className={`ml-2 ${targetTxnId === t.transaction_id ? "text-slate-300" : "text-slate-400"}`}>#{t.invoice_number}</span>}
                    {t.vehicle_number && (
                      <span className={`ml-2 inline-flex items-center gap-1 ${targetTxnId === t.transaction_id ? "text-slate-300" : "text-slate-400"}`}>
                        <Icon name="truck" className="w-3 h-3" />
                        {t.vehicle_number}
                      </span>
                    )}
                  </button>
                ))}
                {filteredTxns.length === 0 && (
                  <p className="text-xs text-slate-400 text-center py-3">No transactions found</p>
                )}
              </div>
              <div className="flex gap-2">
                <button onClick={() => { setReassigning(false); setTargetTxnId(""); }}
                  className="flex-1 border border-slate-300 text-slate-600 text-xs py-2 rounded-md hover:bg-slate-50 transition-colors">
                  Cancel
                </button>
                <button onClick={doReassign} disabled={!targetTxnId || saving}
                  className="flex-1 bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-white text-xs font-medium py-2 rounded-md transition-colors">
                  {saving ? "Moving…" : "Move Document"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Transaction card ──────────────────────────────────────────────────────
function TransactionCard({ txn, isExpanded, onToggle, messagesById, allTransactions, sellerId, onReassigned }: {
  txn: Transaction;
  isExpanded: boolean;
  onToggle: () => void;
  messagesById: Record<number, Message>;
  allTransactions: Transaction[];
  sellerId: string;
  onReassigned: () => void;
}) {
  const [cardTab, setCardTab] = useState<CardTab>("overview");
  const [viewingDoc, setViewingDoc] = useState<TransactionDocument | null>(null);
  const totalFmt = fmt(txn.total_value_inr);
  const rateFmt = txn.agreed_rate_inr ? `₹${txn.agreed_rate_inr}/MT` : "—";

  const txnMessages = txn.message_ids
    .map(id => messagesById[id])
    .filter(Boolean)
    .sort((a, b) => (a.timestamp ?? "").localeCompare(b.timestamp ?? ""));

  return (
    <div className="border border-slate-200 rounded-lg overflow-hidden bg-white">
      {/* Header row */}
      <div className="px-5 py-3.5 cursor-pointer hover:bg-slate-50 transition-colors" onClick={onToggle}>
        <div className="flex items-start justify-between gap-3">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap mb-1.5">
              <span className="text-xs font-mono text-slate-400">{txn.transaction_id}</span>
              <span className={`text-[10px] uppercase tracking-wide font-medium px-2 py-0.5 rounded border ${STATUS_PILL[txn.status]}`}>
                {txn.status}
              </span>
              <LifecycleStepper stage={txn.lifecycle_stage} />
            </div>
            <div className="flex items-center gap-3 flex-wrap">
              <span className="font-medium text-slate-900 text-sm">{txn.material ?? "—"}</span>
              {txn.quantity_mt && <span className="text-xs text-slate-500">{txn.quantity_mt} MT</span>}
              <span className="text-xs text-slate-500">{rateFmt}</span>
              {(txn.net_payable_inr || txn.total_value_inr) && (
                <span className="text-xs font-semibold text-slate-900">
                  {fmt(txn.net_payable_inr ?? txn.total_value_inr)}
                </span>
              )}
            </div>
            <div className="flex items-center gap-3 flex-wrap mt-1.5 text-xs">
              {txn.invoice_number && (
                <span className="inline-flex items-center gap-1 text-slate-500">
                  <Icon name="hash" className="w-3 h-3" />
                  {txn.invoice_number}
                </span>
              )}
              {txn.invoice_date && <span className="text-slate-400">{txn.invoice_date}</span>}
              {txn.sh_ids.slice(0, 2).map(s => (
                <span key={s} className="bg-slate-100 text-slate-700 border border-slate-200 px-1.5 py-0.5 rounded font-mono text-[10px]">
                  {s}
                </span>
              ))}
              {(txn.vehicle_number ? [txn.vehicle_number] : txn.vehicle_numbers).slice(0, 1).map(v => (
                <span key={v} className="inline-flex items-center gap-1 text-slate-500">
                  <Icon name="truck" className="w-3 h-3" />
                  {v}
                </span>
              ))}
              <span className="text-slate-400">{txn.message_ids.length} messages</span>
            </div>
          </div>
          <div className="text-slate-400 shrink-0">
            <Icon name={isExpanded ? "chevron-up" : "chevron-down"} className="w-4 h-4" />
          </div>
        </div>
      </div>

      {/* Expanded body */}
      {isExpanded && (
        <div className="border-t border-slate-200">
          {txn.llm_summary && (
            <div className="px-5 pt-4">
              <p className="text-xs text-slate-700 bg-slate-50 rounded-md border border-slate-200 px-3 py-2">
                {txn.llm_summary}
              </p>
            </div>
          )}

          {/* Sub-tabs */}
          <div className="flex gap-1 px-5 pt-3 border-b border-slate-200">
            {(["overview", "messages"] as CardTab[]).map(t => (
              <button key={t} onClick={() => setCardTab(t)}
                className={`px-3 py-2 text-xs font-medium transition-colors border-b-2 -mb-px ${
                  cardTab === t
                    ? "border-slate-900 text-slate-900"
                    : "border-transparent text-slate-500 hover:text-slate-700"
                }`}>
                {t === "overview" ? "Overview" : `Messages (${txnMessages.length})`}
              </button>
            ))}
          </div>

          {/* Overview */}
          {cardTab === "overview" && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-5 px-5 py-4 bg-slate-50">
              {/* Timeline */}
              <div>
                <p className="text-xs font-medium text-slate-500 uppercase tracking-wide mb-3">Timeline</p>
                <div className="space-y-2.5 relative">
                  <div className="absolute left-[7px] top-0 bottom-0 w-px bg-slate-200" />
                  {txn.timeline.slice(0, 12).map((event, idx) => (
                    <div key={idx} className="flex items-start gap-2.5 relative">
                      <div className="w-4 h-4 flex items-center justify-center bg-white rounded-full border border-slate-300 text-slate-500 z-10 shrink-0 mt-0.5">
                        <Icon name={EVENT_ICON[event.event_type] ?? "message"} className="w-2.5 h-2.5" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-[10px] text-slate-400">{(event.timestamp ?? "").slice(0, 10)}</div>
                        <div className="text-xs text-slate-700 line-clamp-2">{event.description || event.event_type}</div>
                      </div>
                    </div>
                  ))}
                  {txn.timeline.length === 0 && (
                    <p className="text-xs text-slate-400">No timeline events</p>
                  )}
                  {txn.timeline.length > 12 && (
                    <div className="text-xs text-slate-400 pl-6">+{txn.timeline.length - 12} more events</div>
                  )}
                </div>
              </div>

              {/* Documents */}
              <div>
                <p className="text-xs font-medium text-slate-500 uppercase tracking-wide mb-3">
                  Documents ({txn.documents.length})
                </p>
                {txn.documents.length === 0
                  ? <p className="text-xs text-slate-400">No extracted documents</p>
                  : (
                    <div className="space-y-2">
                      {txn.documents.slice(0, 8).map((doc, idx) => (
                        <button key={idx}
                          onClick={() => setViewingDoc(doc)}
                          className="w-full text-left bg-white rounded-md border border-slate-200 px-3 py-2 hover:border-slate-400 transition-colors">
                          <div className="flex items-center gap-2">
                            <Icon name="file" className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="text-xs font-medium text-slate-900 truncate">
                              {doc.document_type || "—"}
                            </span>
                            {doc.shipment_id && (
                              <span className="text-[10px] font-mono text-slate-500 bg-slate-100 border border-slate-200 px-1.5 py-0.5 rounded shrink-0">
                                {doc.shipment_id}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate mt-1 pl-5">{doc.filename}</div>
                          {(doc.document_extraction as any)?.summary && (
                            <div className="text-[11px] text-slate-600 mt-1 pl-5 line-clamp-2">
                              {(doc.document_extraction as any).summary}
                            </div>
                          )}
                        </button>
                      ))}
                      {txn.documents.length > 8 && (
                        <p className="text-xs text-slate-400">+{txn.documents.length - 8} more</p>
                      )}
                    </div>
                  )}
              </div>

              {/* Claims */}
              <div>
                <p className="text-xs font-medium text-slate-500 uppercase tracking-wide mb-3">
                  Claims ({txn.claims.length})
                </p>
                {txn.claims.length === 0
                  ? <p className="text-xs text-slate-400">No claims</p>
                  : (
                    <div className="space-y-2">
                      {txn.claims.map((claim, idx) => (
                        <div key={idx} className="bg-white rounded-md border border-slate-200 px-3 py-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium text-slate-900">
                              {claim.claim_type?.replace(/_/g, " ")}
                            </span>
                            <span className={`text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded border font-medium ${
                              claim.status === "settled" ? "bg-slate-900 text-white border-slate-900" :
                              claim.status === "disputed" ? "bg-white text-slate-900 border-slate-900" :
                              "bg-slate-100 text-slate-700 border-slate-200"
                            }`}>{claim.status}</span>
                          </div>
                          {claim.amount_inr && (
                            <div className="text-xs font-semibold text-slate-900 mt-0.5">
                              {fmt(claim.amount_inr)}
                            </div>
                          )}
                          <div className="text-xs text-slate-500 mt-0.5 line-clamp-2">{claim.description}</div>
                        </div>
                      ))}
                    </div>
                  )}
              </div>
            </div>
          )}

          {/* Messages tab */}
          {cardTab === "messages" && (
            <div className="px-5 py-4 bg-slate-50 max-h-[520px] overflow-y-auto">
              {txnMessages.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-6">
                  Messages not loaded yet.
                </p>
              ) : (
                <div className="space-y-2">
                  {txnMessages.map(msg => {
                    const catColor = CATEGORY_COLORS[msg.category] ?? "bg-slate-100 text-slate-700";
                    const hasAttachments = msg.attachments?.length > 0;
                    return (
                      <div key={msg.id} className="bg-white rounded-md border border-slate-200 px-3.5 py-2.5">
                        <div className="flex items-center justify-between gap-2 mb-1 flex-wrap">
                          <span className="text-xs font-medium text-slate-900 truncate max-w-[200px]">
                            {msg.sender}
                          </span>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className={`text-[10px] uppercase tracking-wide font-medium px-1.5 py-0.5 rounded ${catColor}`}>
                              {msg.sub_category
                                ? msg.sub_category.replace(/_/g, " ")
                                : msg.category.replace(/_/g, " ")}
                            </span>
                            <span className="text-xs text-slate-400">
                              {(msg.timestamp ?? "").slice(0, 16).replace("T", " ")}
                            </span>
                          </div>
                        </div>

                        {msg.text && !msg.is_deleted && (
                          <p className="text-xs text-slate-700 whitespace-pre-wrap leading-relaxed">
                            {msg.text}
                          </p>
                        )}
                        {msg.is_deleted && (
                          <p className="text-xs text-slate-400 italic inline-flex items-center gap-1">
                            <Icon name="x-circle" className="w-3 h-3" />
                            Message deleted
                          </p>
                        )}

                        {hasAttachments && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {msg.attachments.map((fn, i) => {
                              const ext = fn.split(".").pop()?.toLowerCase() ?? "";
                              const iconName: IconName =
                                ["jpg","jpeg","png","webp"].includes(ext) ? "image" :
                                ext === "pdf" ? "file" : "paperclip";
                              const docExt = (msg as any).document_extraction;
                              return (
                                <span key={i} className="flex items-center gap-1.5 text-xs bg-slate-50 border border-slate-200 rounded px-2 py-1">
                                  <Icon name={iconName} className="w-3 h-3 text-slate-500" />
                                  <span className="text-slate-600 truncate max-w-[180px]">{fn}</span>
                                  {docExt && (
                                    <span className="text-slate-900 font-medium ml-1">
                                      {docExt.document_type}
                                    </span>
                                  )}
                                </span>
                              );
                            })}
                          </div>
                        )}

                        {msg.extracted_data && !Array.isArray(msg.extracted_data) && Object.values(msg.extracted_data).some(Boolean) && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {msg.extracted_data.price_per_unit != null && (
                              <span className="text-[10px] bg-slate-100 text-slate-700 border border-slate-200 px-2 py-0.5 rounded">
                                ₹{msg.extracted_data.price_per_unit}/MT
                              </span>
                            )}
                            {msg.extracted_data.quantity && (
                              <span className="text-[10px] bg-slate-100 text-slate-700 border border-slate-200 px-2 py-0.5 rounded">
                                {msg.extracted_data.quantity}
                              </span>
                            )}
                            {msg.extracted_data.material && (
                              <span className="text-[10px] bg-slate-100 text-slate-700 border border-slate-200 px-2 py-0.5 rounded">
                                {msg.extracted_data.material}
                              </span>
                            )}
                            {msg.extracted_data.shipment_id && (
                              <span className="text-[10px] font-mono bg-slate-100 text-slate-700 border border-slate-200 px-2 py-0.5 rounded">
                                {msg.extracted_data.shipment_id}
                              </span>
                            )}
                            {msg.extracted_data.vehicle_number && (
                              <span className="text-[10px] inline-flex items-center gap-1 bg-slate-100 text-slate-700 border border-slate-200 px-2 py-0.5 rounded">
                                <Icon name="truck" className="w-3 h-3" />
                                {msg.extracted_data.vehicle_number}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {viewingDoc && (
        <DocumentFieldsModal
          doc={viewingDoc}
          allTransactions={allTransactions}
          currentTxnId={txn.transaction_id}
          sellerId={sellerId}
          onClose={() => setViewingDoc(null)}
          onReassigned={onReassigned}
        />
      )}
    </div>
  );
}

// ─── Main panel ────────────────────────────────────────────────────────────
type CategoryTab = "scrap" | "bags" | "back_purchase" | "undefined";

export default function TransactionsPanel({ sellerId }: Props) {
  const [txnResult, setTxnResult] = useState<TransactionsResult | null>(null);
  const [messagesById, setMessagesById] = useState<Record<number, Message>>({});
  const [progress, setProgress] = useState<TransactionProgress | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [categoryTab, setCategoryTab] = useState<CategoryTab>("scrap");
  const [statusFilter, setStatusFilter] = useState<TransactionStatus | "all">("all");
  const [materialFilter, setMaterialFilter] = useState("all");
  const [search, setSearch] = useState("");
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
  }, []);

  const fetchMessages = useCallback(async () => {
    try {
      const d = await fetch(`/whatsapp/api/messages?seller=${sellerId}&limit=10000`).then(r => r.ok ? r.json() : null);
      if (d?.messages) {
        const byId: Record<number, Message> = {};
        (d.messages as Record<string, unknown>[]).forEach((m, idx) => {
          byId[idx] = {
            id: idx,
            timestamp: m.timestamp as string,
            sender: m.sender as string,
            text: m.text as string,
            attachments: [],
            is_system: false,
            is_deleted: false,
            category: (m.category as Message["category"]) ?? "OTHER",
            sub_category: (m.sub_category as string) ?? null,
            confidence: "medium",
            extracted_data: {},
          };
        });
        setMessagesById(byId);
      }
    } catch { /* ignore */ }
  }, [sellerId]);

  const fetchAll = useCallback(async () => {
    try {
      const data = await fetch(`/whatsapp/api/transactions?seller=${sellerId}`).then(r => r.json());
      const { transactions, ...prog } = data;
      setProgress(prog);
      if (transactions) setTxnResult(transactions);
      if (prog.running) {
        if (!pollRef.current) pollRef.current = setInterval(fetchAll, 2500);
      } else {
        stopPolling();
      }
    } catch { /* ignore */ }
  }, [sellerId, stopPolling]);

  useEffect(() => {
    fetchAll();
    fetchMessages();
    return stopPolling;
  }, [fetchAll, fetchMessages, stopPolling]);

  async function handleBuild(force = false) {
    await fetch(`/whatsapp/api/transactions?seller=${sellerId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force }),
    });
    stopPolling();
    fetchAll();
    pollRef.current = setInterval(fetchAll, 2500);
  }

  async function handleStop() {
    await fetch(`/whatsapp/api/transactions?seller=${sellerId}`, { method: "DELETE" });
    stopPolling();
    fetchAll();
  }

  const isRunning = progress?.running ?? false;
  const pct = progress && progress.total > 0 ? Math.round((progress.processed / progress.total) * 100) : 0;
  const transactions = txnResult?.transactions ?? [];

  const categoryTransactions = transactions.filter(t =>
    (t.transaction_category ?? "scrap") === categoryTab
  );

  const materials = Array.from(new Set(
    categoryTransactions.map(t => t.material).filter(Boolean)
  )).sort() as string[];

  const filtered = categoryTransactions.filter(t => {
    if (statusFilter !== "all" && t.status !== statusFilter) return false;
    if (materialFilter !== "all" && t.material !== materialFilter) return false;
    if (search) {
      const q = search.toLowerCase();
      return (
        (t.material ?? "").toLowerCase().includes(q) ||
        t.transaction_id.toLowerCase().includes(q) ||
        t.sh_ids.some(s => s.toLowerCase().includes(q)) ||
        (t.invoice_number ?? "").toLowerCase().includes(q) ||
        (t.vehicle_number ?? "").toLowerCase().includes(q) ||
        t.vehicle_numbers.some(v => v.toLowerCase().includes(q)) ||
        (t.llm_summary ?? "").toLowerCase().includes(q)
      );
    }
    return true;
  });

  const meta = txnResult?.metadata;
  const totalValue = meta?.total_value_inr;
  const completedCount = meta?.by_status?.completed ?? 0;
  const disputedCount = meta?.by_status?.disputed ?? 0;
  const activeCount = meta?.by_status?.active ?? 0;

  return (
    <div className="space-y-4">
      {/* Build control */}
      <div className="bg-white rounded-lg border border-slate-200 p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h3 className="text-sm font-medium text-slate-900">Transaction Builder</h3>
            <p className="text-xs text-slate-500 mt-1 max-w-2xl">
              Groups messages into complete business transactions using rule-based matching + LLM enrichment.
              Covers negotiation → deal → listing → logistics → documents → payment.
            </p>
            {meta && (
              <p className="text-xs text-slate-400 mt-1.5">
                Last built {meta.generated_at.slice(0, 16).replace("T", " ")}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {!isRunning ? (
              <>
                <button onClick={() => handleBuild(false)}
                  className="bg-slate-900 hover:bg-slate-800 text-white font-medium px-4 py-2 rounded-md text-xs transition-colors inline-flex items-center gap-1.5">
                  <Icon name={(txnResult?.transactions?.length ?? 0) > 0 ? "refresh" : "play"} className="w-3.5 h-3.5" />
                  {(txnResult?.transactions?.length ?? 0) > 0 ? "Rebuild" : "Build Transactions"}
                </button>
                {(txnResult?.transactions?.length ?? 0) > 0 && (
                  <button onClick={() => handleBuild(true)}
                    className="border border-slate-300 text-slate-700 hover:bg-slate-50 font-medium px-3 py-2 rounded-md text-xs transition-colors">
                    Force Rebuild
                  </button>
                )}
              </>
            ) : (
              <button onClick={handleStop}
                className="border border-slate-300 text-slate-700 hover:bg-slate-50 font-medium px-4 py-2 rounded-md text-xs transition-colors inline-flex items-center gap-1.5">
                <Icon name="square" className="w-3.5 h-3.5" />
                Stop
              </button>
            )}
          </div>
        </div>

        {progress && (isRunning || progress.status === "completed") && (
          <div className="mt-4">
            <div className="flex justify-between text-xs text-slate-500 mb-1.5">
              <span>{isRunning ? `Building… ${progress.current || ""}` : "Completed"}</span>
              <span>{progress.processed}/{progress.total} · {progress.errors} errors</span>
            </div>
            <div className="w-full bg-slate-100 rounded-full h-1">
              <div className={`h-1 rounded-full transition-all ${isRunning ? "bg-slate-900" : "bg-slate-700"}`}
                style={{ width: `${pct}%` }} />
            </div>
          </div>
        )}
      </div>

      {/* Summary cards — restrained neutral palette */}
      {meta && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { label: "Total Transactions", value: meta.total_transactions },
            { label: "Total Value",        value: fmt(totalValue) },
            { label: "Completed",          value: completedCount },
            { label: "Active / Disputed",  value: `${activeCount} / ${disputedCount}` },
          ].map(c => (
            <div key={c.label} className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-[10px] uppercase tracking-wide text-slate-500 font-medium">{c.label}</div>
              <div className="text-xl font-semibold text-slate-900 mt-1.5">{c.value}</div>
            </div>
          ))}
        </div>
      )}

      {/* Category tab switcher */}
      {transactions.length > 0 && (() => {
        const scrapCount = transactions.filter(t => (t.transaction_category ?? "scrap") === "scrap").length;
        const bagsCount = transactions.filter(t => t.transaction_category === "bags").length;
        const bpCount = transactions.filter(t => t.transaction_category === "back_purchase").length;
        const undefCount = transactions.filter(t => t.transaction_category === "undefined").length;
        return (
          <div className="flex gap-0 border-b border-slate-200">
            {(([
              ["scrap",         `Scrap (${scrapCount})`],
              ["back_purchase", `Back Purchase (${bpCount})`],
              ["bags",          `Bags (${bagsCount})`],
              ["undefined",     `Unclassified (${undefCount})`],
            ]) as [CategoryTab, string][]).map(([tab, label]) => (
              <button key={tab} onClick={() => { setCategoryTab(tab); setMaterialFilter("all"); setSearch(""); }}
                className={`px-4 py-2 text-sm font-medium transition-colors border-b-2 -mb-px ${
                  categoryTab === tab
                    ? "border-slate-900 text-slate-900"
                    : "border-transparent text-slate-500 hover:text-slate-700"
                }`}>
                {label}
              </button>
            ))}
          </div>
        );
      })()}

      {/* Per-category stats row */}
      {transactions.length > 0 && (() => {
        const catTotal = categoryTransactions.reduce((s, t) => s + (t.net_payable_inr ?? t.total_value_inr ?? 0), 0);
        const catCount = categoryTransactions.length;
        const catCompleted = categoryTransactions.filter(t => t.status === "completed").length;
        const catDisputed = categoryTransactions.filter(t => t.status === "disputed").length;
        return catCount > 0 ? (
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-500 px-1">
            <span><span className="font-medium text-slate-900">{catCount}</span> transactions</span>
            {catTotal > 0 && <span>Total <span className="font-medium text-slate-900">{fmt(catTotal)}</span></span>}
            {catCompleted > 0 && <span>Completed <span className="font-medium text-slate-900">{catCompleted}</span></span>}
            {catDisputed > 0 && <span>Disputed <span className="font-medium text-slate-900">{catDisputed}</span></span>}
          </div>
        ) : null;
      })()}

      {/* Filter bar */}
      {transactions.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-40">
            <Icon name="search" className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input value={search} onChange={e => setSearch(e.target.value)}
              placeholder="Search material, shipment ID, summary…"
              className="w-full border border-slate-300 rounded-md pl-8 pr-3 py-1.5 text-xs focus:outline-none focus:border-slate-500" />
          </div>
          <select value={statusFilter} onChange={e => setStatusFilter(e.target.value as TransactionStatus | "all")}
            className="border border-slate-300 rounded-md px-3 py-1.5 text-xs focus:outline-none focus:border-slate-500">
            <option value="all">All statuses</option>
            <option value="active">Active</option>
            <option value="completed">Completed</option>
            <option value="disputed">Disputed</option>
            <option value="cancelled">Cancelled</option>
          </select>
          <select value={materialFilter} onChange={e => setMaterialFilter(e.target.value)}
            className="border border-slate-300 rounded-md px-3 py-1.5 text-xs focus:outline-none focus:border-slate-500">
            <option value="all">All materials</option>
            {materials.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
          <span className="text-xs text-slate-400">{filtered.length} results</span>
        </div>
      )}

      {/* Transaction cards */}
      {filtered.length > 0 && (
        <div className="space-y-2">
          {filtered.map(txn => (
            <TransactionCard
              key={txn.transaction_id}
              txn={txn}
              isExpanded={expandedId === txn.transaction_id}
              onToggle={() => setExpandedId(expandedId === txn.transaction_id ? null : txn.transaction_id)}
              messagesById={messagesById}
              allTransactions={transactions}
              sellerId={sellerId}
              onReassigned={fetchAll}
            />
          ))}
        </div>
      )}

      {!isRunning && transactions.length === 0 && (
        <div className="bg-white rounded-lg border border-slate-200 p-12 text-center text-slate-500">
          <Icon name="rotate" className="w-8 h-8 mx-auto mb-3 text-slate-300" />
          <p className="text-sm">No transactions built yet. Click Build Transactions to start.</p>
        </div>
      )}

      {!isRunning && transactions.length > 0 && filtered.length === 0 && (
        <div className="bg-white rounded-lg border border-slate-200 p-8 text-center text-slate-500">
          <p className="text-sm">No transactions match the current filters.</p>
        </div>
      )}
    </div>
  );
}
