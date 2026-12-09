"use client";
import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useFetchEmails } from "@/lib/FetchEmailsContext";

interface SellerCard {
  id: number;
  name: string;
  created_at: string;
  source?: "dump" | "live" | "recent";
  status: "idle" | "running" | "done";
  total_messages: number | null;
  date_range: { from: string; to: string } | null;
}

interface ShipmentGroup {
  shipment_id: string | null;
  seller_ids: number[];
  thread_count: number;
  message_count: number;
  shipment_message_count: number;
  last_message_at: string | null;
  source: "live" | "recent" | "dump";
  seller_status: string | null;
  last_classified_count: number;
  new_messages: number;
  chat_id: string | null;
}

export default function Home() {
  const router = useRouter();
  const [entitySlug, setEntitySlug] = useState<string>("marketplace-email");

  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get("entity");
    const stored = localStorage.getItem("email_entity");
    const resolved = fromUrl ?? stored ?? "marketplace-email";
    setEntitySlug(resolved);
    setEntityReady(true);
    localStorage.setItem("email_entity", resolved);
    if (!fromUrl) {
      router.replace(`/email?entity=${resolved}`);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  const [entityReady, setEntityReady] = useState(false);
  const [entityLabel, setEntityLabel] = useState<string>("");
  const [entityId, setEntityId] = useState<number | null>(null);
  const [shipmentGroups, setShipmentGroups] = useState<ShipmentGroup[]>([]);
  const [liveLoading, setLiveLoading] = useState(true);
  const { running: fetchingEmails, progress: fetchProgress, status: fetchStatus, detail: fetchDetail, startFetch, dismiss: dismissFetch } = useFetchEmails();
  const [search, setSearch] = useState("");
  const [sourceFilter, setSourceFilter] = useState<"all" | "live" | "recent" | "import">("all");
  const [page, setPage] = useState(0);
  const PAGE_SIZE = 25;
  useEffect(() => {
    fetch("/email/api/entity-types")
      .then(async (r) => r.ok ? r.json() : [])
      .then((data: Array<{ id: number; slug: string; label: string }>) => {
        if (!Array.isArray(data)) return;
        const et = data.find((e) => e.slug === entitySlug);
        setEntityLabel(et?.label ?? entitySlug);
        setEntityId(et?.id ?? null);
      })
      .catch(() => { setEntityLabel(entitySlug); });
  }, [entitySlug]);

  const [groupsError, setGroupsError] = useState<string | null>(null);
  const loadGroups = useCallback(async () => {
    try {
      const res = await fetch(`/email/api/cache-groups?entity=${entitySlug}`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      const data = await res.json();
      setShipmentGroups(Array.isArray(data) ? data : []);
      setGroupsError(null);
    } catch (e) {
      setGroupsError(e instanceof Error ? e.message : String(e));
    } finally {
      setLiveLoading(false);
    }
  }, [entitySlug]);

  useEffect(() => {
    if (!entityReady) return;
    setLiveLoading(true);
    loadGroups();
    const t = setInterval(loadGroups, 30_000);
    return () => clearInterval(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entityReady, loadGroups]);

  // Poll faster while any group is running
  useEffect(() => {
    const anyRunning = shipmentGroups.some((g) => g.seller_status === "running");
    if (!anyRunning) return;
    const t = setInterval(loadGroups, 8000);
    return () => clearInterval(t);
  }, [shipmentGroups, loadGroups]);

  // SSE: reload groups whenever agent stores a new email or source changes
  // Debounced — batch rapid email_stored events into a single reload every 2s
  useEffect(() => {
    if (!entityReady) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleReload = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { loadGroups(); }, 2000);
    };
    const es = new EventSource("/email/api/email-events");
    es.onmessage = (e) => {
      try {
        const event = JSON.parse(e.data);
        if (event.type === "email_stored" || event.type === "source_changed") {
          scheduleReload();
        }
      } catch { /* ignore malformed */ }
    };
    return () => { es.close(); if (timer) clearTimeout(timer); };
  }, [entityReady, loadGroups]);

  // Source-sync: every 5 minutes, ask agent to flip dump→live for sellers with recent emails
  useEffect(() => {
    if (!entityReady) return;
    const run = () => fetch("/email/api/source-sync", { method: "POST" }).catch(() => {});
    const t = setInterval(run, 300_000);
    return () => clearInterval(t);
  }, [entityReady]);

  function fmtDate(iso: string | null): string {
    if (!iso) return "—";
    return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  }

  // ── Stats ─────────────────────────────────────────────────────────────
  const assignedGroups = shipmentGroups.filter((g) => g.shipment_id !== null);
  const totalShipments  = assignedGroups.length;
  const totalLive       = assignedGroups.filter((g) => g.source === "live").length;
  const totalWithEmails = assignedGroups.filter((g) => (g.shipment_message_count ?? 0) > 0).length;
  // Sum shipment-scoped message counts to avoid double-counting sellers that span multiple SH IDs
  const totalMessages   = assignedGroups.reduce((a, g) => a + (g.shipment_message_count ?? g.message_count), 0)
                        + shipmentGroups.filter((g) => g.shipment_id === null).reduce((a, g) => a + g.message_count, 0);

  const stats = [
    { label: "Shipments",    value: totalShipments,                  accent: "bg-emerald-500", dot: true },
    { label: "With Emails",  value: totalWithEmails,                 accent: "bg-indigo-500",  dot: false },
    { label: "Live",         value: totalLive,                       accent: "bg-amber-400",   dot: totalLive > 0 },
    { label: "Total Emails", value: totalMessages.toLocaleString(),  accent: "bg-gray-400",    dot: false },
  ];

  useEffect(() => { setPage(0); }, [search, sourceFilter]);

  // ── Filtering ─────────────────────────────────────────────────────────
  const filtered = shipmentGroups.filter((g) => {
    if (sourceFilter === "live" && g.source !== "live") return false;
    if (sourceFilter === "recent" && g.source !== "recent") return false;
    if (sourceFilter === "import" && g.source !== "dump") return false;
    const term = search.toLowerCase();
    if (term) {
      const shMatch = g.shipment_id?.toLowerCase().includes(term) ?? false;
      if (!shMatch) return false;
    }
    return true;
  });

  const totalPages = Math.ceil(filtered.length / PAGE_SIZE);
  const pagedRows = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  return (
    <div className="min-h-screen bg-[#F6F6F6]">

      {/* ── Header ─────────────────────────────────────────────────────── */}
      <header className="bg-white border-b border-[#EAECF0]">
        <div className="max-w-6xl mx-auto px-5 h-[66px] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Link href="/email/entities" className="text-[#667085] hover:text-[#344054] text-xs transition">← Entities</Link>
            <span className="text-[#EAECF0]">/</span>
            <div>
              <h1 className="text-base font-semibold text-[#101828] leading-tight">{entityLabel || "Dashboard"}</h1>
              <p className="text-xs text-[#667085] mt-0.5">ReFlow · Powered by Acme Corp</p>
            </div>
          </div>
          <div className="flex items-center gap-2" suppressHydrationWarning>
            <Link
              href={entityId
                ? `/settings/prompts?scope=entity&resource_id=${entityId}&template=classifier`
                : "/settings/prompts"}
              className="text-sm text-[#667085] hover:text-[#004EEB] hover:border-[#B2DDFF] px-3 py-2 rounded-lg border border-[#EAECF0] transition-colors"
              title="Set the DEFAULT prompt for all threads under this entity">
              ⚙ Entity prompts
            </Link>
            <button
              onClick={async () => { await fetch("/api/auth", { method: "DELETE" }); router.push("/login"); }}
              className="text-sm text-[#667085] hover:text-[#344054] border border-[#EAECF0] hover:border-[#D0D5DD] px-3 py-2 rounded-lg transition-colors"
            >
              Sign out
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-6xl mx-auto px-5 py-6 space-y-5">

        {/* ── Analytics strip ─────────────────────────────────────────── */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {stats.map((s) => (
            <div key={s.label}
              className="bg-white rounded-xl border border-[#EAECF0] shadow-[0px_1px_2px_0px_rgba(16,24,40,0.05)] px-5 py-4 flex items-center gap-4">
              <div className={`w-9 h-9 rounded-lg ${s.accent} bg-opacity-10 flex items-center justify-center shrink-0`}>
                <span className={`w-2.5 h-2.5 rounded-full ${s.accent} ${s.dot ? "animate-pulse" : ""}`} />
              </div>
              <div>
                <p className="text-[11px] font-500 uppercase tracking-wide text-[#475467]">{s.label}</p>
                <p className="text-2xl font-bold text-[#101828] leading-tight">{s.value}</p>
              </div>
            </div>
          ))}
        </div>

        {/* ── Fetch Emails pipeline card ───────────────────────────────── */}
        {(fetchingEmails || fetchStatus || fetchDetail) && (() => {
          const phase = fetchDetail?.phase ?? "idle";
          const isDone = !fetchingEmails;
          const isError = !fetchingEmails && fetchStatus && !fetchStatus.startsWith("Done");

          const steps: Array<{
            key: string;
            label: string;
            detail: React.ReactNode;
            state: "done" | "active" | "pending";
          }> = [
            {
              key: "fetch",
              label: "Download from Gmail",
              detail: fetchDetail
                ? phase === "collecting"
                  ? `Collecting threads… (${fetchDetail.fetched.toLocaleString()} found so far)`
                  : fetchDetail.total > 0
                  ? `${fetchDetail.fetched.toLocaleString()} / ${fetchDetail.total.toLocaleString()} threads`
                  : phase === "fetching" ? "Contacting Gmail…" : `${fetchDetail.total.toLocaleString()} threads`
                : "Waiting…",
              state: (phase === "fetching" || phase === "collecting") ? "active" : phase === "idle" ? "pending" : "done",
            },
            {
              key: "process",
              label: "OCR · Classify · Store",
              detail: fetchDetail
                ? phase === "processing"
                  ? `${fetchDetail.processed.toLocaleString()} / ${fetchDetail.total.toLocaleString()} threads · ${fetchDetail.emailsStored.toLocaleString()} stored`
                  : phase === "done" || isDone
                  ? `${fetchDetail.processed.toLocaleString()} threads · ${fetchDetail.emailsStored.toLocaleString()} emails saved`
                  : "Pending download"
                : "Pending download",
              state: isDone && !isError ? "done" : phase === "processing" ? "active" : "pending",
            },
          ];

          const dotColor = (s: "done" | "active" | "pending") =>
            s === "done" ? "bg-emerald-500" : s === "active" ? "bg-[#004EEB] animate-pulse" : "bg-[#D0D5DD]";
          const labelColor = (s: "done" | "active" | "pending") =>
            s === "done" ? "text-emerald-700" : s === "active" ? "text-[#101828]" : "text-[#98A2B3]";
          const detailColor = (s: "done" | "active" | "pending") =>
            s === "done" ? "text-emerald-600" : s === "active" ? "text-[#475467]" : "text-[#C0C8D4]";

          return (
            <div className={`bg-white rounded-xl shadow-[0px_1px_2px_0px_rgba(16,24,40,0.05)] overflow-hidden border ${
              isError ? "border-red-200" : isDone ? "border-emerald-200" : "border-[#B2DDFF]"
            }`}>
              {/* Accent bar */}
              <div className={`h-1 w-full ${isError ? "bg-red-400" : isDone ? "bg-emerald-400" : "bg-[#004EEB]"} ${fetchingEmails ? "animate-pulse" : ""}`}
                style={{ width: `${fetchProgress}%`, transition: "width 0.6s ease" }} />

              <div className="px-5 py-4">
                {/* Title row */}
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    {fetchingEmails && <span className="w-2 h-2 rounded-full bg-[#004EEB] animate-pulse shrink-0" />}
                    {isDone && !isError && <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />}
                    {isError && <span className="w-2 h-2 rounded-full bg-red-500 shrink-0" />}
                    <p className="text-sm font-semibold text-[#101828]">
                      {isError ? "Fetch failed" : isDone ? "Fetch complete" : "Fetching emails…"}
                    </p>
                  </div>
                  <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${
                    isError ? "bg-red-50 text-red-600" : isDone ? "bg-emerald-50 text-emerald-700" : "bg-blue-50 text-blue-700"
                  }`}>
                    {fetchProgress}%
                  </span>
                </div>

                {/* Pipeline steps */}
                <div className="flex items-start gap-0 mb-3">
                  {steps.map((step, idx) => (
                    <div key={step.key} className="flex items-start gap-0 flex-1 min-w-0">
                      <div className="flex flex-col items-start flex-1 min-w-0">
                        <div className="flex items-center gap-2 mb-1">
                          <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${dotColor(step.state)}`} />
                          <span className={`text-xs font-semibold ${labelColor(step.state)}`}>{step.label}</span>
                          {step.state === "done" && <span className="text-emerald-500 text-xs">✓</span>}
                        </div>
                        <p className={`text-xs pl-4.5 leading-snug ${detailColor(step.state)}`} style={{ paddingLeft: "18px" }}>
                          {step.detail}
                        </p>
                      </div>
                      {idx < steps.length - 1 && (
                        <div className="flex items-center pt-0.5 px-3 shrink-0">
                          <span className="text-[#D0D5DD] text-sm font-light">→</span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {/* Error / done message */}
                {isError && fetchStatus && (
                  <p className="text-xs text-red-600 bg-red-50 rounded-lg px-3 py-2 mt-1">{fetchStatus}</p>
                )}
                {isDone && !isError && fetchStatus && (
                  <p className="text-xs text-[#667085] mt-1">{fetchStatus}</p>
                )}

                {isDone && (
                  <button onClick={dismissFetch} className="text-xs text-[#98A2B3] hover:text-[#344054] mt-2 block transition-colors">
                    Dismiss
                  </button>
                )}
              </div>
            </div>
          );
        })()}



        {/* ── Shipments table ──────────────────────────────────────────── */}
        <div className="bg-white rounded-xl border border-[#EAECF0] shadow-[0px_1px_2px_0px_rgba(16,24,40,0.05)] overflow-hidden">

          {/* Table header bar */}
          <div className="px-5 py-3.5 border-b border-[#EAECF0] flex flex-wrap items-center gap-3">
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold text-[#101828]">Shipments</p>
              <p className="text-xs text-[#667085] mt-0.5">Email threads grouped by shipment ID</p>
            </div>
            <input
              type="text"
              placeholder="Search shipment ID…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="border border-[#D0D5DD] rounded-lg px-3 py-1.5 text-sm text-[#101828] placeholder:text-[#98A2B3] focus:outline-none focus:ring-2 focus:ring-[#004EEB]/30 w-52"
            />
            <div className="flex items-center gap-1 bg-[#F2F4F7] rounded-lg p-0.5">
              {(["all", "live", "recent", "import"] as const).map((f) => (
                <button
                  key={f}
                  onClick={() => setSourceFilter(f)}
                  className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                    sourceFilter === f ? "bg-white text-[#101828] shadow-sm" : "text-[#475467] hover:text-[#101828]"
                  }`}
                >
                  {f === "all" ? "All" : f === "live" ? "Live" : f === "recent" ? "Recent" : "Dump"}
                </button>
              ))}
            </div>
          </div>

          {liveLoading && (
            <div className="px-5 py-10 text-sm text-[#667085] text-center">Loading…</div>
          )}

          {!liveLoading && groupsError && (
            <div className="px-5 py-6 text-center">
              <p className="text-sm font-semibold text-red-700 mb-1">Could not load shipments</p>
              <p className="text-xs text-red-600 font-mono mb-3">{groupsError}</p>
              <button onClick={loadGroups} className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white transition-colors">Retry</button>
            </div>
          )}

          {!liveLoading && !groupsError && shipmentGroups.length === 0 && (
            <div className="px-5 py-14 text-center">
              <div className="text-3xl mb-3">📦</div>
              <p className="text-sm font-semibold text-[#101828] mb-1">No shipments yet</p>
              <p className="text-xs text-[#667085]">Emails are fetched automatically via Gmail.</p>
            </div>
          )}

          {!liveLoading && !groupsError && shipmentGroups.length > 0 && (
            <>
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-[#F2F4F7] border-b border-[#EAECF0]">
                    <th className="text-left px-5 py-3 text-xs font-medium text-[#475467] uppercase tracking-wide">Shipment ID</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-[#475467] uppercase tracking-wide">Source</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-[#475467] uppercase tracking-wide">Threads</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-[#475467] uppercase tracking-wide">Emails</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-[#475467] uppercase tracking-wide">Last Activity</th>
                    <th className="text-right px-5 py-3 text-xs font-medium text-[#475467] uppercase tracking-wide">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAECF0]">
                  {pagedRows.map((g, i) => {
                    const isLive = g.source === "live";
                    const isRecent = g.source === "recent";
                    const isUnassigned = g.shipment_id === null;

                    return (
                      <tr key={g.shipment_id ?? `unassigned-${i}`} className="hover:bg-[#F9FAFB] transition-colors">
                        {/* Shipment ID */}
                        <td className="px-5 py-3.5">
                          <div className="flex items-center gap-2">
                            {isLive
                              ? <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                              : isRecent
                              ? <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
                              : <span className="w-2 h-2 rounded-full bg-gray-400 shrink-0" />
                            }
                            {isUnassigned ? (
                              g.chat_id ? (
                                <Link
                                  href={`/email/simulate/${g.seller_ids[0]}?entity=${entitySlug}`}
                                  className="text-xs font-mono text-[#004EEB] hover:underline break-all"
                                  title={`Thread: ${g.chat_id}`}
                                >
                                  {g.chat_id}
                                </Link>
                              ) : (
                                <span className="text-xs text-[#98A2B3] italic">Unassigned</span>
                              )
                            ) : (
                              <span className="font-mono font-semibold text-[#101828]">{g.shipment_id}</span>
                            )}
                          </div>
                        </td>

                        {/* Source badge */}
                        <td className="px-4 py-3.5">
                          {isLive
                            ? <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-[#ECFDF3] text-[#067647] border border-[#ABEFC6]">Live</span>
                            : isRecent
                            ? <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">Recent</span>
                            : <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-gray-100 text-gray-500 border border-gray-200">Dump</span>
                          }
                        </td>

                        {/* Thread count */}
                        <td className="px-4 py-3.5 text-[#344054] tabular-nums">{g.thread_count}</td>

                        {/* Email count — only emails tagged to this shipment ID */}
                        <td className="px-4 py-3.5 text-[#344054] font-medium tabular-nums">{(g.shipment_message_count ?? g.message_count).toLocaleString()}</td>

                        {/* Last activity */}
                        <td className="px-4 py-3.5 text-[#667085]">{fmtDate(g.last_message_at)}</td>

                        {/* Actions */}
                        <td className="px-5 py-3.5">
                          <div className="flex items-center justify-end gap-1.5">
                            {/* Prompt config — group-scope for individual thread, entity-scope for shipment groups */}
                            <Link
                              href={isUnassigned && g.seller_ids[0]
                                ? `/settings/prompts?scope=group&resource_id=${g.seller_ids[0]}&template=classifier`
                                : `/settings/prompts?scope=group&resource_id=${g.seller_ids[0]}&template=classifier`}
                              className="px-2.5 py-1.5 text-xs font-medium text-[#004EEB] border border-[#B2DDFF] bg-[#EFF4FF] hover:bg-[#DBEAFE] rounded-lg transition-colors whitespace-nowrap"
                              title="Configure classifier / summarizer / extractor for this thread"
                            >
                              ⚙ Prompts
                            </Link>
                            {g.seller_ids[0] && (
                              <Link
                                href={`/whatsapp/seller/${g.seller_ids[0]}/graph2`}
                                className="px-2.5 py-1.5 text-xs font-medium text-[#5B21B6] border border-[#DDD6FE] bg-[#F5F3FF] hover:bg-[#EDE9FE] rounded-lg transition-colors whitespace-nowrap"
                                title="Entity/relationship knowledge graph">
                                ▨ Graph
                              </Link>
                            )}
                            <Link
                              href={
                                !isUnassigned
                                  ? `/email/simulate/shipment/${encodeURIComponent(g.shipment_id!)}?entity=${entitySlug}`
                                  : `/email/simulate/${g.seller_ids[0]}?entity=${entitySlug}`
                              }
                              className="px-2.5 py-1.5 text-xs font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 rounded-lg transition-colors whitespace-nowrap"
                            >
                              ▶ Simulate
                            </Link>

                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              {filtered.length === 0 && (
                <div className="px-5 py-10 text-center text-sm text-[#667085]">
                  No shipments match your search.
                </div>
              )}

              {filtered.length > PAGE_SIZE && (
                <div className="px-5 py-3 border-t border-[#EAECF0] flex items-center justify-between">
                  <p className="text-xs text-[#667085]">
                    {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, filtered.length)} of {filtered.length}
                  </p>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => setPage((p) => p - 1)}
                      disabled={page === 0}
                      className="px-3 py-1.5 text-xs font-medium text-[#344054] border border-[#D0D5DD] rounded-lg hover:bg-[#F9FAFB] disabled:opacity-40 transition-colors"
                    >
                      ‹ Prev
                    </button>
                    {Array.from({ length: totalPages }, (_, i) => (
                      <button
                        key={i}
                        onClick={() => setPage(i)}
                        className={`w-7 h-7 text-xs font-medium rounded-lg transition-colors ${
                          i === page ? "bg-[#004EEB] text-white" : "text-[#475467] hover:bg-[#F2F4F7]"
                        }`}
                      >
                        {i + 1}
                      </button>
                    ))}
                    <button
                      onClick={() => setPage((p) => p + 1)}
                      disabled={page >= totalPages - 1}
                      className="px-3 py-1.5 text-xs font-medium text-[#344054] border border-[#D0D5DD] rounded-lg hover:bg-[#F9FAFB] disabled:opacity-40 transition-colors"
                    >
                      Next ›
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

      </div>
    </div>
  );
}
