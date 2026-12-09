"use client";
import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

interface SellerCard {
  id: number;
  name: string;
  created_at: string;
  source?: "dump" | "live";
  status: "idle" | "running" | "done";
  total_messages: number | null;
  date_range: { from: string; to: string } | null;
}

interface LiveGroup {
  chat_id: string;
  name: string;
  message_count: number;
  last_message_at: string | null;
  seller_id: number | null;
  seller_status: string | null;
  last_classified_count: number;
  new_messages: number;
}

// Latest message time for sorting (newest first); channels without messages sort last.
function lastMessageAt(row: { type: "live"; data: LiveGroup } | { type: "dump"; data: SellerCard }): number {
  const ts = row.type === "live" ? row.data.last_message_at : row.data.date_range?.to;
  return ts ? new Date(ts).getTime() : 0;
}

export default function Home() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const slugFromUrl = searchParams.get("entity");
  const [entitySlug, setEntitySlug] = useState<string>(
    slugFromUrl ?? (typeof window !== "undefined" ? localStorage.getItem("whatsapp_entity") : null) ?? "marketplace-whatsapp"
  );

  // On mount: sync localStorage and URL
  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get("entity");
    const stored = localStorage.getItem("whatsapp_entity");
    const resolved = fromUrl ?? stored ?? "marketplace-whatsapp";
    setEntitySlug(resolved);
    localStorage.setItem("whatsapp_entity", resolved);
    if (!fromUrl) {
      router.replace(`/whatsapp?entity=${resolved}`);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [entityLabel, setEntityLabel] = useState<string>("");
  const [entityId, setEntityId] = useState<number | null>(null);
  const [dumpSellers, setDumpSellers] = useState<SellerCard[]>([]);
  const [liveGroups, setLiveGroups] = useState<LiveGroup[]>([]);
  const [sellersLoading, setSellersLoading] = useState(true);
  const [liveLoading, setLiveLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [newName, setNewName] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [createdSellerId, setCreatedSellerId] = useState<number | null>(null);
  const [savingPath, setSavingPath] = useState(false);
  const [previewMembers, setPreviewMembers] = useState<{ name: string; phone?: string; role: "seller" | "executive" | "other" }[] | null>(null);
  const [suggestedNames, setSuggestedNames] = useState<string[]>([]);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [savingMembers, setSavingMembers] = useState(false);
  const [starting, setStarting] = useState<string | null>(null); // chat_id being started
  const [search, setSearch] = useState("");
  const [sourceFilter, setSourceFilter] = useState<"all" | "live" | "import">("all");
  const [page, setPage] = useState(0);
  const PAGE_SIZE = 25;

  // Fetch entity label + id on mount / slug change
  useEffect(() => {
    fetch("/whatsapp/api/entity-types")
      .then((r) => r.json())
      .then((data: Array<{ id: number; slug: string; label: string }>) => {
        const et = data.find((e) => e.slug === entitySlug);
        setEntityLabel(et?.label ?? entitySlug);
        setEntityId(et?.id ?? null);
      })
      .catch(() => {});
  }, [entitySlug]);

  const loadAll = useCallback(async () => {
    // Sellers (chat dumps only) — filtered by entity slug
    fetch(`/whatsapp/api/sellers?entity=${entitySlug}`).then((r) => r.json()).then((data) => {
      const dumps = (Array.isArray(data) ? data : []).filter((s: SellerCard) => s.source !== "live");
      setDumpSellers(dumps);
      setSellersLoading(false);
    }).catch(() => setSellersLoading(false));

    // Live groups — filtered by entity
    fetch(`/whatsapp/api/cache-groups?entity=${entitySlug}`).then((r) => r.json()).then((data) => {
      setLiveGroups(Array.isArray(data) ? data : []);
      setLiveLoading(false);
    }).catch(() => setLiveLoading(false));
  }, [entitySlug]);

  useEffect(() => {
    loadAll();
    // Re-scan message_cache every 30s so new messages are reflected automatically
    const t = setInterval(() => {
      fetch(`/whatsapp/api/cache-groups?entity=${entitySlug}`).then((r) => r.json()).then((data) => {
        setLiveGroups(Array.isArray(data) ? data : []);
      }).catch(() => {});
    }, 30_000);
    return () => clearInterval(t);
  }, [loadAll, entitySlug]);

  // Poll while any live group is running
  useEffect(() => {
    const anyRunning = liveGroups.some((g) => g.seller_status === "running");
    if (!anyRunning) return;
    const t = setInterval(() => {
      fetch(`/whatsapp/api/cache-groups?entity=${entitySlug}`).then((r) => r.json()).then((data) => {
        setLiveGroups(Array.isArray(data) ? data : []);
      }).catch(() => {});
    }, 8000);
    return () => clearInterval(t);
  }, [liveGroups, entitySlug]);

  async function handleAddDump() {
    if (!newName.trim()) return;
    setAdding(true); setAddError(null);
    const res = await fetch("/whatsapp/api/sellers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: newName.trim(), entity_slug: entitySlug }),
    });
    if (res.ok) {
      const d = await res.json();
      setCreatedSellerId(d.id);
      await loadAll();
    } else {
      const d = await res.json();
      setAddError(d.error ?? "Failed to add seller");
    }
    setAdding(false);
  }

  async function handleUploadChat(file: File) {
    if (!createdSellerId) return;
    const lower = file.name.toLowerCase();
    if (!lower.endsWith(".txt") && !lower.endsWith(".zip")) {
      setAddError("Only .txt or .zip files are supported");
      return;
    }
    setSavingPath(true); setAddError(null);
    const form = new FormData(); form.append("file", file);
    const res = await fetch(`/whatsapp/api/upload?seller=${createdSellerId}`, { method: "POST", body: form });
    if (!res.ok) {
      const d = await res.json();
      setAddError(d.error ?? "Failed to upload chat");
      setSavingPath(false);
      return;
    }
    setSavingPath(false);
    // Fetch member names from the uploaded chat.txt for labeling
    setLoadingMembers(true);
    try {
      const mRes = await fetch(`/whatsapp/api/preview-members?seller=${createdSellerId}`);
      const d = await mRes.json();
      if (mRes.ok && Array.isArray(d.members) && d.members.length > 0) {
        setPreviewMembers(d.members);
        setSuggestedNames(Array.isArray(d.suggested_names) ? d.suggested_names : []);
      } else {
        setAddError(d.error ?? "No participants found in uploaded chat.txt");
        setPreviewMembers([]);
      }
    } catch {
      setAddError("Could not fetch members from agent");
      setPreviewMembers([]);
    }
    setLoadingMembers(false);
  }

  async function handleSaveMembers() {
    if (!createdSellerId || !previewMembers) return;
    setSavingMembers(true); setAddError(null);
    const res = await fetch(`/whatsapp/api/members?seller=${createdSellerId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ members: previewMembers }),
    });
    if (!res.ok) {
      const d = await res.json();
      setAddError(d.error ?? "Failed to save labels");
      setSavingMembers(false);
      return;
    }
    // Kick off the parser + classifier + OCR pipeline now that members are labelled
    const sellerId = createdSellerId;
    try {
      await fetch(`/whatsapp/api/run?seller=${sellerId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resume: false }),
      });
    } catch { /* ignore – user can re-run from the seller page */ }
    setSavingMembers(false);
    handleCancelAdd();
    await loadAll();
    router.push(`/whatsapp/seller/${sellerId}`);
  }

  function setPreviewMemberRole(idx: number, role: "seller" | "executive" | "other") {
    setPreviewMembers((prev) => prev ? prev.map((m, i) => i === idx ? { ...m, role } : m) : prev);
  }

  function setPreviewMemberName(idx: number, name: string) {
    setPreviewMembers((prev) => prev ? prev.map((m, i) => i === idx ? { ...m, name } : m) : prev);
  }

  function handleCancelAdd() {
    setShowAdd(false);
    setNewName("");
    setCreatedSellerId(null);
    setPreviewMembers(null);
    setSuggestedNames([]);
    setAddError(null);
  }

  async function handleDeleteDump(id: number, name: string) {
    if (!confirm(`Delete "${name}"? This will permanently remove all data including messages, summaries, and the database.`)) return;
    await fetch(`/whatsapp/api/sellers?id=${id}`, { method: "DELETE" });
    await loadAll();
  }

  async function handleDeleteLive(group: LiveGroup) {
    if (!confirm(`Delete "${group.name}"? This will permanently remove all data including the message cache and analysis database.`)) return;
    if (group.seller_id) {
      // sellers DELETE also clears message_cache for live sellers
      await fetch(`/whatsapp/api/sellers?id=${group.seller_id}`, { method: "DELETE" });
    } else {
      // No seller record yet — just clear the message cache directory
      await fetch(`/whatsapp/api/cache-groups?chat_id=${encodeURIComponent(group.chat_id)}`, { method: "DELETE" });
    }
    await loadAll();
  }

  async function handleStartLive(group: LiveGroup, resume = false) {
    setStarting(group.chat_id);

    // 1. Create seller workspace if not yet exists
    let sellerId = group.seller_id;
    if (!sellerId) {
      const res = await fetch("/whatsapp/api/sellers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: group.name, source: "live", chat_id: group.chat_id }),
      });
      if (!res.ok) { setStarting(null); return; }
      const seller = await res.json();
      sellerId = seller.id;
    }

    // 2. Start the classification agent (resume=true skips already-classified messages)
    await fetch(`/whatsapp/api/run?seller=${sellerId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resume }),
    });

    await loadAll();
    setStarting(null);
  }

  async function handleRunTransactions(sellerId: number) {
    await fetch(`/whatsapp/api/transactions?seller=${sellerId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force: false }),
    });
    await loadAll();
  }

  function fmtDate(iso: string | null): string {
    if (!iso) return "—";
    return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  }

  function timeAgo(iso: string | null): string {
    if (!iso) return "—";
    const diff = (Date.now() - new Date(iso).getTime()) / 1000;
    if (diff < 60) return "just now";
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
  }

  const dumpStatusColor = (s: SellerCard["status"]) =>
    s === "done" ? "bg-emerald-100 text-emerald-700" :
    s === "running" ? "bg-amber-100 text-amber-700" :
    "bg-gray-100 text-gray-500";

  const dumpStatusLabel = (s: SellerCard["status"]) =>
    s === "done" ? "Analysed" : s === "running" ? "Running…" : "No data";

  // ── Derived analytics ────────────────────────────────────────────────
  const totalLive = liveGroups.length;
  const totalAnalysed =
    liveGroups.filter((g) => g.seller_status === "done").length +
    dumpSellers.filter((s) => s.status === "done").length;
  const totalRunning =
    liveGroups.filter((g) => g.seller_status === "running").length +
    dumpSellers.filter((s) => s.status === "running").length;
  const totalMessages =
    liveGroups.reduce((a, g) => a + g.message_count, 0) +
    dumpSellers.reduce((a, s) => a + (s.total_messages ?? 0), 0);


  

  const stats = [
    { label: "Live Channels",   value: totalLive,                      accent: "bg-emerald-500", dot: true },
    { label: "Analysed",        value: totalAnalysed,                  accent: "bg-indigo-500",  dot: false },
    { label: "Running",         value: totalRunning,                   accent: "bg-amber-400",   dot: false },
    { label: "Total Messages",  value: totalMessages.toLocaleString(), accent: "bg-gray-400",    dot: false },
  ];

  useEffect(() => { setPage(0); }, [search, sourceFilter]);

  const isLoading = sellersLoading || liveLoading;
  const hasAny = liveGroups.length > 0 || dumpSellers.length > 0;

  const filteredLive = liveGroups.filter((g) =>
    (sourceFilter === "all" || sourceFilter === "live") &&
    g.name.toLowerCase().includes(search.toLowerCase())
  );
  // Uploaded channels with no messages are hidden; connected groups always show.
  const filteredDumps = dumpSellers.filter((s) =>
    (sourceFilter === "all" || sourceFilter === "import") &&
    (s.total_messages ?? 0) > 0 &&
    s.name.toLowerCase().includes(search.toLowerCase())
  );

  
  // Live groups first, then uploads; each sorted by latest message, newest first.
  const allFiltered = [
    ...filteredLive.map((g) => ({ type: "live" as const, key: g.chat_id, data: g }))
      .sort((a, b) => lastMessageAt(b) - lastMessageAt(a)),
    ...filteredDumps.map((s) => ({ type: "dump" as const, key: s.id, data: s }))
      .sort((a, b) => lastMessageAt(b) - lastMessageAt(a)),
  ];





  const totalPages = Math.ceil(allFiltered.length / PAGE_SIZE);
  const pagedRows = allFiltered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const filteredAny = allFiltered.length > 0;

  return (
    <div className="min-h-screen bg-[#F6F6F6]">

      {/* ── Header ─────────────────────────────────────────────────────── */}
      <header className="bg-white border-b border-[#EAECF0]">
        <div className="max-w-6xl mx-auto px-5 h-[66px] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Link href="/whatsapp/entities" className="text-[#667085] hover:text-[#344054] text-xs transition">← Entities</Link>
            <span className="text-[#EAECF0]">/</span>
            <div>
              <h1 className="text-base font-semibold text-[#101828] leading-tight">{entityLabel || "Dashboard"}</h1>
              <p className="text-xs text-[#667085] mt-0.5">ReFlow · Powered by Acme Corp</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Link
              href={entityId
                ? `/settings/prompts?scope=entity&resource_id=${entityId}&template=classifier`
                : "/settings/prompts"}
              className="text-sm text-[#667085] hover:text-[#004EEB] hover:border-[#B2DDFF] px-3 py-2 rounded-lg border border-[#EAECF0] transition-colors"
              title="Set the DEFAULT prompt for all groups under this entity">
              ⚙ Entity prompts
            </Link>
            <Link href={`/whatsapp/connect?entity=${entitySlug}`}
              className="text-sm font-semibold px-4 py-2 rounded-lg border border-[#D0D5DD] text-[#344054] hover:bg-gray-50 transition-colors">
              + Connect Channel
            </Link>
            <button onClick={() => { setShowAdd(true); setAddError(null); }}
              className="text-sm font-semibold px-4 py-2 rounded-lg bg-[#004EEB] hover:bg-[#155EEF] text-white transition-colors">
              + Upload Chat
            </button>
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

        {/* ── Analytics strip ────────────────────────────────────────── */}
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

        {/* ── Import form (inline panel) ──────────────────────────────── */}
        {showAdd && (
          <div className="bg-white border border-[#B2DDFF] rounded-xl p-5 shadow-[0px_1px_2px_0px_rgba(16,24,40,0.05)]">
            <p className="text-sm font-semibold text-[#101828] mb-3">
              {previewMembers !== null
                ? "Step 3: Assign role labels"
                : createdSellerId
                  ? "Step 2: Set dump folder path"
                  : "Step 1: Upload New Chat"}
            </p>
            {previewMembers !== null ? (
              <div>
                {loadingMembers ? (
                  <p className="text-xs text-[#667085]">Loading members from chat.txt…</p>
                ) : previewMembers.length === 0 ? (
                  <div>
                    {addError && <p className="text-xs text-red-600 mb-2">{addError}</p>}
                    <button onClick={handleCancelAdd}
                      className="text-[#667085] hover:text-[#344054] px-3 py-2 text-sm border border-[#D0D5DD] rounded-lg">Close</button>
                  </div>
                ) : (
                  <>
                    <p className="text-xs text-[#667085] mb-2">Assign a role to each participant detected in <code className="bg-[#F2F4F7] px-1 rounded">_chat.txt</code>.</p>
                    {suggestedNames.length > 0 && (
                      <p className="text-[11px] text-[#475467] mb-3">
                        <span className="font-semibold">Detected names in chat:</span>{" "}
                        {suggestedNames.slice(0, 12).map((n) => (
                          <span key={n} className="inline-block bg-[#EEF4FF] text-[#004EEB] px-1.5 py-0.5 rounded mr-1 mb-1">{n}</span>
                        ))}
                        {suggestedNames.length > 12 && <span className="text-[#667085]">+{suggestedNames.length - 12} more</span>}
                      </p>
                    )}
                    <datalist id="member-name-suggestions">
                      {suggestedNames.map((n) => <option key={n} value={n} />)}
                    </datalist>
                    <div className="max-h-72 overflow-y-auto border border-[#EAECF0] rounded-lg mb-3">
                      <div className="grid grid-cols-[1fr_auto_auto] gap-3 px-3 py-2 bg-[#F9FAFB] border-b border-[#EAECF0] text-[10px] font-semibold uppercase tracking-wide text-[#667085]">
                        <span>Name</span>
                        <span>Phone</span>
                        <span>Role</span>
                      </div>
                      <div className="divide-y divide-[#EAECF0]">
                        {previewMembers.map((m, idx) => (
                          <div key={idx} className="grid grid-cols-[1fr_auto_auto] gap-3 px-3 py-2 items-center">
                            <input type="text"
                              placeholder="Enter contact name"
                              value={m.name}
                              list="member-name-suggestions"
                              onChange={(e) => setPreviewMemberName(idx, e.target.value)}
                              className="text-sm text-[#101828] border border-[#D0D5DD] rounded-md px-2 py-1 focus:outline-none focus:ring-2 focus:ring-[#004EEB]/30 w-full"
                            />
                            <span className="text-xs text-[#475467] font-mono whitespace-nowrap">{m.phone || <span className="text-[#98A2B3]">—</span>}</span>
                            <div className="flex items-center gap-1 bg-[#F2F4F7] rounded-lg p-0.5">
                              {(["seller", "executive", "other"] as const).map((role) => (
                                <button key={role} onClick={() => setPreviewMemberRole(idx, role)}
                                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors capitalize ${
                                    m.role === role ? "bg-white text-[#101828] shadow-sm" : "text-[#475467] hover:text-[#101828]"
                                  }`}>
                                  {role}
                                </button>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                    {addError && <p className="text-xs text-red-600 mb-2">{addError}</p>}
                    <div className="flex gap-2 justify-end">
                      <button onClick={handleCancelAdd}
                        className="text-[#667085] hover:text-[#344054] px-3 py-2 text-sm">Skip</button>
                      <button onClick={handleSaveMembers} disabled={savingMembers}
                        className="bg-[#004EEB] hover:bg-[#155EEF] disabled:opacity-50 text-white font-semibold px-5 py-2 rounded-lg text-sm transition-colors">
                        {savingMembers ? "Saving…" : "Save Labels & Finish"}
                      </button>
                    </div>
                  </>
                )}
              </div>
            ) : !createdSellerId ? (
              <div className="flex gap-3 items-start">
                <div className="flex-1">
                  <input autoFocus type="text"
                    placeholder="Contact name"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleAddDump()}
                    className="w-full border border-[#D0D5DD] rounded-lg px-3.5 py-2.5 text-sm text-[#101828] placeholder:text-[#98A2B3] focus:outline-none focus:ring-2 focus:ring-[#004EEB]/30 shadow-[0px_1px_2px_0px_rgba(16,24,40,0.05)]"
                  />
                  {addError && <p className="text-xs text-red-600 mt-1">{addError}</p>}
                </div>
                <button onClick={handleAddDump} disabled={adding || !newName.trim()}
                  className="bg-[#004EEB] hover:bg-[#155EEF] disabled:opacity-50 text-white font-semibold px-5 py-2.5 rounded-lg text-sm transition-colors whitespace-nowrap">
                  {adding ? "Adding…" : "Add"}
                </button>
                <button onClick={handleCancelAdd}
                  className="text-[#667085] hover:text-[#344054] px-3 py-2.5 text-sm">Cancel</button>
              </div>
            ) : (
              <div>
                <p className="text-xs text-[#667085] mb-2">
                  Added <span className="font-semibold text-[#101828]">{newName}</span>. Upload <code className="bg-[#F2F4F7] px-1 rounded">_chat.txt</code> alone, or a <code className="bg-[#F2F4F7] px-1 rounded">.zip</code> containing the chat file and its attachments.
                </p>
                <div className="flex gap-3 items-start">
                  <label className="flex-1 cursor-pointer">
                    <div className="border-2 border-dashed border-[#D0D5DD] hover:border-[#004EEB] rounded-lg px-4 py-6 text-center transition-colors bg-[#F9FAFB] hover:bg-[#F0F7FF]">
                      <p className="text-sm font-medium text-[#101828]">
                        {savingPath ? "Uploading…" : "Click to choose .txt or .zip"}
                      </p>
                      <p className="text-xs text-[#667085] mt-1">_chat.txt or WhatsApp export zip</p>
                    </div>
                    <input type="file" accept=".txt,text/plain,.zip,application/zip" className="hidden"
                      disabled={savingPath}
                      onChange={(e) => { const f = e.target.files?.[0]; if (f) handleUploadChat(f); }}
                    />
                  </label>
                  <button onClick={handleCancelAdd}
                    className="text-[#667085] hover:text-[#344054] px-3 py-2.5 text-sm whitespace-nowrap self-start">Skip</button>
                </div>
                {addError && <p className="text-xs text-red-600 mt-2">{addError}</p>}
              </div>
            )}
          </div>
        )}

        {/* ── Conversations table ─────────────────────────────────────── */}
        <div className="bg-white rounded-xl border border-[#EAECF0] shadow-[0px_1px_2px_0px_rgba(16,24,40,0.05)] overflow-hidden">

          {/* Table header bar */}
          <div className="px-5 py-3.5 border-b border-[#EAECF0] flex flex-wrap items-center gap-3">
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold text-[#101828]">Conversations</p>
              <p className="text-xs text-[#667085] mt-0.5">All live channels and uploaded chats</p>
            </div>
            {/* Search */}
            <input
              type="text"
              placeholder="Search…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="border border-[#D0D5DD] rounded-lg px-3 py-1.5 text-sm text-[#101828] placeholder:text-[#98A2B3] focus:outline-none focus:ring-2 focus:ring-[#004EEB]/30 w-44"
            />
            {/* Source filter */}
            <div className="flex items-center gap-1 bg-[#F2F4F7] rounded-lg p-0.5">
              {(["all", "live", "import"] as const).map((f) => (
                <button
                  key={f}
                  onClick={() => setSourceFilter(f)}
                  className={`px-3 py-1 rounded-md text-xs font-medium transition-colors capitalize ${
                    sourceFilter === f ? "bg-white text-[#101828] shadow-sm" : "text-[#475467] hover:text-[#101828]"
                  }`}
                >
                  {f === "all" ? "All" : f === "live" ? "Live" : "Uploaded"}
                </button>
              ))}
            </div>
          </div>

          {isLoading && (
            <div className="px-5 py-10 text-sm text-[#667085] text-center">Loading…</div>
          )}

          {!isLoading && !hasAny && !showAdd && (
            <div className="px-5 py-14 text-center">
              <div className="text-3xl mb-3">💬</div>
              <p className="text-sm font-semibold text-[#101828] mb-1">No conversations yet</p>
              <p className="text-xs text-[#667085] mb-5">Connect a live channel or upload a chat to get started.</p>
              <div className="flex justify-center gap-2">
                <Link href={`/whatsapp/connect?entity=${entitySlug}`}
                  className="text-sm font-semibold px-4 py-2 rounded-lg border border-[#D0D5DD] text-[#344054] hover:bg-gray-50 transition-colors">
                  + Connect Channel
                </Link>
                <button onClick={() => setShowAdd(true)}
                  className="text-sm font-semibold px-4 py-2 rounded-lg bg-[#004EEB] hover:bg-[#155EEF] text-white transition-colors">
                  + Upload Chat
                </button>
              </div>
            </div>
          )}

          {!isLoading && hasAny && (
            <>
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-[#F2F4F7] border-b border-[#EAECF0]">
                    <th className="text-left px-5 py-3 text-xs font-medium text-[#475467] uppercase tracking-wide">Name</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-[#475467] uppercase tracking-wide">Source</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-[#475467] uppercase tracking-wide">Messages</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-[#475467] uppercase tracking-wide">Last Conversation</th>
                    <th className="text-right px-5 py-3 text-xs font-medium text-[#475467] uppercase tracking-wide">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAECF0]">
                  {pagedRows.map((row) => {
                    if (row.type === "live") {
                      const g = row.data;
                      const isRunning  = g.seller_status === "running";
                      const isDone     = g.seller_status === "done";
                      const isNew      = !g.seller_id;
                      const isStarting = starting === g.chat_id;
                      return (
                        <tr key={row.key} className="hover:bg-[#F9FAFB] transition-colors">
                          <td className="px-5 py-3.5">
                            <div className="flex items-center gap-2">
                              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                              <div>
                                <p className="font-medium text-[#101828]">{g.name}</p>
                                <p className="text-xs text-[#98A2B3] font-mono truncate max-w-[200px]">{g.chat_id}</p>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3.5">
                            <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-[#ECFDF3] text-[#067647] border border-[#ABEFC6]">Live</span>
                          </td>
                          <td className="px-4 py-3.5 text-[#344054] font-medium tabular-nums">{g.message_count.toLocaleString()}</td>
                          <td className="px-4 py-3.5 text-[#667085]">{fmtDate(g.last_message_at)}</td>
                          <td className="px-5 py-3.5">
                            <div className="flex items-center justify-end gap-1.5">
                              {g.seller_id && (
                                <Link href={`/whatsapp/seller/${g.seller_id}`}
                                  className="px-2.5 py-1.5 text-xs font-medium text-[#344054] border border-[#D0D5DD] rounded-lg hover:bg-gray-50 transition-colors whitespace-nowrap">
                                  Label
                                </Link>
                              )}
                              {g.seller_id && (
                                <Link href={`/whatsapp/simulate/${g.seller_id}`}
                                  className="px-2.5 py-1.5 text-xs font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 rounded-lg transition-colors whitespace-nowrap">
                                  Simulate
                                </Link>
                              )}
                              {g.seller_id && (
                                <Link href={`/settings/prompts?scope=group&resource_id=${g.seller_id}&template=classifier`}
                                  className="px-2.5 py-1.5 text-xs font-medium text-[#004EEB] border border-[#B2DDFF] bg-[#EFF4FF] hover:bg-[#DBEAFE] rounded-lg transition-colors whitespace-nowrap"
                                  title="Configure classifier / summarizer / extractor prompts for this group">
                                  ⚙ Prompts
                                </Link>
                              )}
                              {g.seller_id && (
                                <Link href={`/whatsapp/seller/${g.seller_id}/graph2`}
                                  className="px-2.5 py-1.5 text-xs font-medium text-[#5B21B6] border border-[#DDD6FE] bg-[#F5F3FF] hover:bg-[#EDE9FE] rounded-lg transition-colors whitespace-nowrap"
                                  title="Entity/relationship knowledge graph">
                                  ▨ Graph
                                </Link>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    }

                    const seller = row.data;
                    return (
                      <tr key={row.key} className="hover:bg-[#F9FAFB] transition-colors">
                        <td className="px-5 py-3.5">
                          <div>
                            <p className="font-medium text-[#101828]">{seller.name}</p>
                            <p className="text-xs text-[#98A2B3]">Uploaded {seller.created_at}</p>
                          </div>
                        </td>
                        <td className="px-4 py-3.5">
                          <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-[#EFF8FF] text-[#004EEB] border border-[#B2DDFF]">Upload</span>
                        </td>
                        <td className="px-4 py-3.5 text-[#344054] font-medium tabular-nums">
                          {seller.total_messages ? seller.total_messages.toLocaleString() : "—"}
                        </td>
                        <td className="px-4 py-3.5 text-[#667085]">
                          {seller.date_range ? fmtDate(seller.date_range.to) : "—"}
                        </td>
                        <td className="px-5 py-3.5">
                          <div className="flex items-center justify-end gap-1.5">
                            <Link href={`/settings/prompts?scope=group&resource_id=${seller.id}&template=classifier`}
                              className="px-2.5 py-1.5 text-xs font-medium text-[#004EEB] border border-[#B2DDFF] bg-[#EFF4FF] hover:bg-[#DBEAFE] rounded-lg transition-colors whitespace-nowrap"
                              title="Configure classifier / summarizer / extractor prompts for this group">
                              ⚙ Prompts
                            </Link>
                            <Link href={`/whatsapp/seller/${seller.id}/graph2`}
                              className="px-2.5 py-1.5 text-xs font-medium text-[#5B21B6] border border-[#DDD6FE] bg-[#F5F3FF] hover:bg-[#EDE9FE] rounded-lg transition-colors whitespace-nowrap"
                              title="Entity/relationship knowledge graph">
                              ▨ Graph
                            </Link>
                            <Link href={`/whatsapp/simulate/${seller.id}`}
                              className="px-2.5 py-1.5 text-xs font-medium text-[#344054] border border-[#D0D5DD] rounded-lg hover:bg-gray-50 transition-colors whitespace-nowrap">
                              ▷ Simulate
                            </Link>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              {/* No results */}
              {!filteredAny && (
                <div className="px-5 py-10 text-center text-sm text-[#667085]">
                  No conversations match your search.
                </div>
              )}

              {/* Pagination footer */}
              {filteredAny && totalPages > 1 && (
                <div className="px-5 py-3 border-t border-[#EAECF0] flex items-center justify-between">
                  <p className="text-xs text-[#667085]">
                    {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, allFiltered.length)} of {allFiltered.length}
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
