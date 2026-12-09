"use client";
import { useState, useEffect } from "react";
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import CategoryPanel from "../../../components/CategoryPanel";
import MaterialRatePanel from "../../../components/MaterialRatePanel";
import DealsPanel from "../../../components/DealsPanel";
import MessagesTable from "../../../components/MessagesTable";
import TransactionsPanel from "../../../../components/TransactionsPanel";
import DocumentsPanel from "../../../components/DocumentsPanel";
import SummaryPanel from "../../../components/SummaryPanel";
import { Results, Message } from "@/lib/types";
import { buildCategoryStats, buildMaterialStats, buildDeals } from "@/lib/stats";

// ── Adapter: new FastAPI message shape → old Message type ────────────────────

function adaptMessage(apiMsg: Record<string, unknown>, index: number): Message {
  const ed = (apiMsg.extracted_data as Record<string, unknown>) || {};
  const rawAtts = Array.isArray(apiMsg.attachments) ? apiMsg.attachments : [];
  const atts = rawAtts.map((a: unknown) =>
    typeof a === "string" ? a : (a as Record<string, unknown>).filename as string || ""
  );

  let quantity: string | null = null;
  if (ed.quantity_kg != null) {
    const kg = parseFloat(String(ed.quantity_kg));
    quantity = kg >= 1000 ? `${(kg / 1000).toFixed(2)} MT` : `${kg} kg`;
  }

  return {
    id: index,
    timestamp: (apiMsg.timestamp as string) || null,
    sender: (apiMsg.sender as string) || "",
    text: (apiMsg.text as string) || "",
    attachments: atts,
    is_system: false,
    is_deleted: false,
    category: (apiMsg.category as Message["category"]) || "OTHER",
    sub_category: (apiMsg.sub_category as string) || null,
    confidence: "medium",
    extracted_data: {
      price_per_unit: (ed.rate_per_kg as number) ?? null,
      quantity,
      material: (ed.material as string) ?? null,
      shipment_id: (ed.sh_id as string) ?? null,
      vehicle_number: (ed.vehicle_number as string) ?? null,
      weight_kg: (ed.quantity_kg as number) ?? null,
      document_types: Array.isArray(ed.document_types) ? ed.document_types : undefined,
    },
  };
}

function buildResultsFromMessages(apiMessages: Record<string, unknown>[], sellerId: string): Results {
  const messages = apiMessages.map(adaptMessage);
  const category_counts: Record<string, number> = {};
  const sub_category_counts: Record<string, number> = {};
  for (const m of messages) {
    category_counts[m.category] = (category_counts[m.category] ?? 0) + 1;
    if (m.sub_category) {
      sub_category_counts[m.sub_category] = (sub_category_counts[m.sub_category] ?? 0) + 1;
    }
  }
  const timestamps = messages.map((m) => m.timestamp).filter(Boolean).sort() as string[];
  return {
    metadata: {
      source_file: "WhatsApp Chat",
      group_name: sellerId,
      total_messages: messages.length,
      date_range: {
        from: timestamps[0]?.slice(0, 10) ?? null,
        to: timestamps[timestamps.length - 1]?.slice(0, 10) ?? null,
      },
      category_counts,
      sub_category_counts,
      generated_at: new Date().toISOString(),
    },
    messages,
  };
}

type Tab = "overview" | "materials" | "deals" | "documents" | "transactions" | "messages" | "simulate" | "summary" | "export";

/** Returns sorted unique YYYY-MM-DD dates from a message list. */
function getUniqueDates(messages: { timestamp?: string | null }[]): string[] {
  const set = new Set<string>();
  for (const m of messages) {
    if (m.timestamp) set.add(m.timestamp.slice(0, 10));
  }
  return Array.from(set).sort();
}

const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: "overview",      label: "Categories",       icon: "🗂️" },
  { id: "materials",     label: "Materials & Rates", icon: "⚖️" },
  { id: "deals",         label: "Confirmed Deals",   icon: "🤝" },
  { id: "documents",     label: "Documents",         icon: "📄" },
  { id: "transactions",  label: "Transactions",      icon: "🔄" },
  { id: "messages",      label: "Messages",          icon: "💬" },
  { id: "summary",       label: "AI Summary",        icon: "✦" },
  { id: "export",        label: "Export CSV",        icon: "📥" },
];

export default function SellerDashboard() {
  const { id } = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const entitySlug = searchParams.get("entity") ?? "marketplace-seller";
  const [sellerName, setSellerName] = useState<string>(id);
  const [tab, setTab] = useState<Tab>("overview");
  const [results, setResults] = useState<Results | null>(null);
  const [loading, setLoading] = useState(true);
  const [exportStatus, setExportStatus] = useState<Record<string, "idle" | "saving" | "saved">>({});
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [senderRoles, setSenderRoles] = useState<Record<string, string>>({});
  const [subjectFilter, setSubjectFilter] = useState("");

  useEffect(() => {
    fetch("/email/api/sellers").then((r) => r.json()).then((sellers) => {
      const s = sellers.find((x: { id: number; name: string }) => String(x.id) === id);
      if (s) setSellerName(s.name);
    }).catch(() => {});

    fetch(`/email/api/messages?seller=${id}&limit=100000`)
      .then((r) => r.ok ? r.json() : null)
      .then((d) => { if (d?.messages) setResults(buildResultsFromMessages(d.messages, id)); })
      .catch(() => {})
      .finally(() => setLoading(false));

    fetch(`/email/api/members?seller=${id}`)
      .then((r) => r.ok ? r.json() : null)
      .then((d) => {
        if (d?.members) {
          const map: Record<string, string> = {};
          for (const m of d.members) map[m.name] = m.role;
          setSenderRoles(map);
        }
      })
      .catch(() => {});
  }, [id]);


  async function handleExport(type: string) {
    setExportStatus((s) => ({ ...s, [type]: "saving" }));
    try {
      const res = await fetch(`/email/api/export?seller=${id}&type=${type}`);
      if (!res.ok) { alert("Export failed"); return; }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a"); a.href = url;
      a.download = `${id}_${type}.csv`; a.click();
      URL.revokeObjectURL(url);
      setExportStatus((s) => ({ ...s, [type]: "saved" }));
      setTimeout(() => setExportStatus((s) => ({ ...s, [type]: "idle" })), 3000);
    } catch { setExportStatus((s) => ({ ...s, [type]: "idle" })); }
  }

  async function handleExportAll() {
    for (const type of ["categories", "materials", "deals", "documents", "transactions", "messages"]) {
      await handleExport(type);
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  const categoryStats = results ? buildCategoryStats(results) : [];
  const materialStats = results ? buildMaterialStats(results) : [];
  const deals = results ? buildDeals(results) : [];

  return (
    <div className="min-h-screen bg-[#F6F6F6]">
      {/* Header */}
      <header className="bg-white border-b border-[#EAECF0]">
        <div className="max-w-6xl mx-auto px-5 h-[66px] flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Link href={`/email?entity=${entitySlug}`} className="text-[#667085] hover:text-[#344054] text-sm transition-colors">← Dashboard</Link>
            <span className="text-[#EAECF0]">/</span>
            <Link href={`/email/seller/${id}`} className="text-[#667085] hover:text-[#344054] text-sm transition-colors">
              {sellerName}
            </Link>
            <span className="text-[#EAECF0]">/</span>
            <h1 className="text-base font-semibold text-[#101828]">Dashboard</h1>
          </div>
          <div className="flex items-center gap-3">
            {results && (
              <span className="text-xs text-[#667085] hidden sm:block">
                {results.metadata.total_messages.toLocaleString()} emails ·{" "}
                {results.metadata.date_range.from} → {results.metadata.date_range.to}
              </span>
            )}
            <Link href={`/email/simulate/${id}`}
              className="text-sm text-[#344054] font-medium border border-[#D0D5DD] hover:border-[#ABEFC6] hover:text-[#067647] px-3 py-1.5 rounded-lg transition-colors">
              ▶ Simulate
            </Link>
            <Link href={`/email/seller/${id}`}
              className="text-sm font-medium border border-[#D0D5DD] text-[#344054] hover:bg-gray-50 px-3 py-1.5 rounded-lg transition-colors">
              ▶ Re-run Agent
            </Link>
          </div>
        </div>
      </header>

      <div className="max-w-6xl mx-auto px-5 py-6">

        {loading && (
          <div className="flex items-center justify-center py-20 text-[#667085]">
            <div className="text-center">
              <div className="text-4xl mb-3 animate-pulse">⏳</div>
              <p>Loading results…</p>
            </div>
          </div>
        )}

        {!loading && !results && (
          <div className="flex items-center justify-center py-20">
            <div className="text-center max-w-sm">
              <div className="text-5xl mb-4">📭</div>
              <h2 className="text-lg font-semibold text-[#344054] mb-2">No results yet</h2>
              <p className="text-sm text-[#667085] mb-6">
                Upload a chat file and run the agent to generate categorized results for {sellerName}.
              </p>
              <Link href={`/email/seller/${id}`}
                className="bg-[#004EEB] hover:bg-[#155EEF] text-white font-semibold px-6 py-3 rounded-xl text-sm transition-colors">
                Go to Processing →
              </Link>
            </div>
          </div>
        )}

        {results && (
          <>
            {/* Summary cards */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
              {[
                { label: "Total Emails", value: results.metadata.total_messages.toLocaleString(), accent: "bg-gray-400" },
                { label: "Categories",     value: Object.keys(results.metadata.category_counts).length, accent: "bg-[#004EEB]" },
                { label: "Materials",      value: materialStats.length, accent: "bg-[#059669]" },
                { label: "Confirmed Deals", value: deals.length, accent: "bg-amber-400" },
              ].map((c) => (
                <div key={c.label} className="bg-white rounded-xl border border-[#EAECF0] shadow-[0px_1px_2px_0px_rgba(16,24,40,0.05)] px-5 py-4 flex items-center gap-4">
                  <div className={`w-9 h-9 rounded-lg ${c.accent} bg-opacity-10 flex items-center justify-center shrink-0`}>
                    <span className={`w-2.5 h-2.5 rounded-full ${c.accent}`} />
                  </div>
                  <div>
                    <div className="text-[11px] font-medium uppercase tracking-wide text-[#475467]">{c.label}</div>
                    <div className="text-2xl font-bold text-[#101828] leading-tight">{c.value}</div>
                  </div>
                </div>
              ))}
            </div>

            {/* Tabs */}
            <div className="flex gap-1 bg-white rounded-xl border border-[#EAECF0] shadow-[0px_1px_2px_0px_rgba(16,24,40,0.05)] p-1 mb-5 overflow-x-auto">
              {TABS.map((t) => (
                <button key={t.id} onClick={() => setTab(t.id)}
                  className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                    tab === t.id ? "bg-[#004EEB] text-white" : "text-[#475467] hover:bg-[#F9FAFB]"
                  }`}>
                  <span>{t.icon}</span> {t.label}
                </button>
              ))}
            </div>

            {tab === "overview"   && <CategoryPanel stats={categoryStats} />}
            {tab === "materials"  && <MaterialRatePanel materials={materialStats} />}
            {tab === "deals"      && <DealsPanel deals={deals} />}
            {tab === "documents"  && <DocumentsPanel sellerId={id} />}
            {tab === "transactions" && <TransactionsPanel sellerId={id} />}
            {tab === "messages" && (() => {
              const allDates = getUniqueDates(results.messages);
              const dateIdx = selectedDate ? allDates.indexOf(selectedDate) : -1;
              const dateFiltered = selectedDate
                ? results.messages.filter((m) => m.timestamp?.startsWith(selectedDate))
                : results.messages;
              const visibleMessages = subjectFilter.trim()
                ? dateFiltered.filter((m) => {
                    const lines = (m.text ?? "").split("\n");
                    const subject = lines[0]?.startsWith("Subject:") ? lines[0].replace(/^Subject:\s*/, "").trim() : "";
                    return subject.toLowerCase().includes(subjectFilter.trim().toLowerCase());
                  })
                : dateFiltered;
              const dayCount = selectedDate ? dateFiltered.length : null;
              return (
                <>
                  {/* Day navigator */}
                  {allDates.length > 0 && (
                    <div className="bg-white rounded-xl border border-[#EAECF0] shadow-[0px_1px_2px_0px_rgba(16,24,40,0.05)] px-4 py-3 mb-4 flex items-center gap-3">
                      <span className="text-xs text-[#475467] font-medium uppercase tracking-wide shrink-0">Day</span>
                      <button
                        onClick={() => setSelectedDate(null)}
                        className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors shrink-0 ${
                          !selectedDate ? "bg-[#004EEB] text-white" : "bg-[#F2F4F7] text-[#344054] hover:bg-[#EAECF0]"
                        }`}
                      >All ({results.messages.length})</button>
                      <button
                        onClick={() => setSelectedDate(allDates[Math.max(0, dateIdx <= 0 ? 0 : dateIdx - 1)])}
                        disabled={!selectedDate || dateIdx <= 0}
                        className="px-2 py-1 rounded border border-[#D0D5DD] text-xs text-[#344054] hover:bg-[#F9FAFB] disabled:opacity-30"
                      >‹ Prev</button>
                      <span className="text-sm font-medium text-[#344054] min-w-[120px] text-center">
                        {selectedDate
                          ? new Date(selectedDate).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric" })
                          : "All dates"}
                        {dayCount !== null && <span className="ml-1 text-xs text-[#667085]">· {dayCount} msgs</span>}
                      </span>
                      <button
                        onClick={() => setSelectedDate(allDates[Math.min(allDates.length - 1, !selectedDate ? 0 : dateIdx + 1)])}
                        disabled={selectedDate !== null && dateIdx >= allDates.length - 1}
                        className="px-2 py-1 rounded border border-[#D0D5DD] text-xs text-[#344054] hover:bg-[#F9FAFB] disabled:opacity-30"
                      >Next ›</button>
                    </div>
                  )}

                  <div className="mb-3">
                    <input
                      type="text"
                      placeholder="Filter by subject…"
                      value={subjectFilter}
                      onChange={(e) => setSubjectFilter(e.target.value)}
                      className="w-full sm:w-72 px-3 py-2 text-sm border border-[#D0D5DD] rounded-lg bg-white text-[#101828] placeholder-[#98A2B3] focus:outline-none focus:border-[#004EEB]"
                    />
                  </div>
                  <MessagesTable messages={visibleMessages} senderRoles={senderRoles} />
                </>
              );
            })()}
            {tab === "summary"     && <SummaryPanel sellerId={id} />}

            {tab === "export" && (
              <div className="bg-white rounded-xl border border-[#EAECF0] shadow-[0px_1px_2px_0px_rgba(16,24,40,0.05)] p-6">
                <h3 className="text-xs font-semibold text-[#475467] uppercase tracking-widest mb-6">Export to CSV</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-6">
                  {[
                    { type: "categories", label: "Categories & Sub-categories", desc: "Category, sub-category, counts and percentages", icon: "🗂️" },
                    { type: "materials",  label: "Materials & Rates",            desc: "Per-material min/max/avg rates and total quantities", icon: "⚖️" },
                    { type: "deals",      label: "Confirmed Deals",              desc: "All deal finalization messages with price and qty", icon: "🤝" },
                    { type: "documents",     label: "Extracted Documents",  desc: "All Gemini-extracted document fields (invoice, e-way bill, weighment slip, etc.)", icon: "📄" },
                    { type: "transactions", label: "Transactions",         desc: "All transactions with lifecycle stage, total value, shipment IDs and claims", icon: "🔄" },
                    { type: "messages",     label: "All Messages",         desc: "Full message list with category, sub-category, extracted data", icon: "💬" },
                  ].map(({ type, label, desc, icon }) => {
                    const status = exportStatus[type] ?? "idle";
                    return (
                      <div key={type} className="border border-[#EAECF0] rounded-xl p-4 flex items-start justify-between gap-4">
                        <div>
                          <div className="flex items-center gap-2 mb-1">
                            <span>{icon}</span>
                            <span className="font-semibold text-[#101828] text-sm">{label}</span>
                          </div>
                          <p className="text-xs text-[#667085]">{desc}</p>
                          <p className="text-xs text-[#98A2B3] mt-1">→ {id}_{type}.csv</p>
                        </div>
                        <button onClick={() => handleExport(type)} disabled={status === "saving"}
                          className={`shrink-0 px-4 py-2 rounded-lg text-xs font-semibold transition-colors ${
                            status === "saved"  ? "bg-[#ECFDF3] text-[#067647]" :
                            status === "saving" ? "bg-[#F2F4F7] text-[#667085]" :
                            "bg-[#004EEB] text-white hover:bg-[#155EEF]"
                          }`}>
                          {status === "saved" ? "✓ Saved" : status === "saving" ? "…" : "Download"}
                        </button>
                      </div>
                    );
                  })}
                </div>
                <button onClick={handleExportAll}
                  className="w-full bg-slate-700 hover:bg-slate-800 text-white font-semibold py-3 rounded-xl text-sm transition-colors">
                  ⬇ Download All 6 CSV Files
                </button>
                <p className="text-xs text-[#667085] text-center mt-3">
                  Files also saved to <code className="bg-[#F2F4F7] px-1 rounded">sellers/{id}/</code> folder
                </p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
