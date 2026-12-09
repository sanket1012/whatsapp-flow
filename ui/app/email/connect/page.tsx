"use client";
import { useState, useEffect, useRef, useCallback } from "react";
import { useRouter, useSearchParams } from "next/navigation";

type ConnectionStatus = "disconnected" | "qr" | "connected";

interface GroupSelection {
  id: string;
  subject: string;
  selected: boolean;
  participantCount: number;
}

// ── Step 1: Scan QR ──────────────────────────────────────────────────────────
function Step1QR({ onConnected }: { onConnected: () => void }) {
  const [status, setStatus] = useState<ConnectionStatus>("disconnected");
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [started, setStarted] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Start bot on mount (skips if already running)
  useEffect(() => {
    let cancelled = false;
    setStarting(true);
    fetch("/email/api/bot/start", { method: "POST" })
      .then((r) => { if (r.ok && !cancelled) setStarted(true); })
      .catch(() => {})
      .finally(() => { if (!cancelled) setStarting(false); });
    return () => { cancelled = true; };
  }, []);

  const poll = useCallback(async () => {
    try {
      const res = await fetch("/email/api/bot/status");
      const data: { status: ConnectionStatus; qr: string | null } = await res.json();
      setStatus(data.status);

      if (data.qr) {
        const QRCode = (await import("qrcode")).default;
        const url = await QRCode.toDataURL(data.qr, { margin: 2, width: 256 });
        setQrDataUrl(url);
      }

      if (data.status === "connected") {
        clearInterval(pollRef.current!);
        pollRef.current = null;
        onConnected();
      }
    } catch { /* ignore */ }
  }, [onConnected]);

  useEffect(() => {
    if (!started) return;
    poll();
    pollRef.current = setInterval(poll, 2000);
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, [poll, started]);

  return (
    <div className="max-w-md mx-auto">
      <div className="bg-white rounded-xl border border-[#EAECF0] shadow-[0px_1px_2px_0px_rgba(16,24,40,0.05)] p-8 space-y-6 text-center">
        <div>
          <h2 className="text-lg font-bold text-[#101828]">Scan QR Code</h2>
          <p className="text-sm text-[#667085] mt-1">
            Open WhatsApp → Linked Devices → Link a Device → scan the code below.
          </p>
        </div>

        {(starting || (started && !qrDataUrl && status !== "connected")) && (
          <div className="py-10 space-y-3">
            <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-[#F2F4F7]">
              <span className="animate-spin text-2xl">⏳</span>
            </div>
            <p className="text-sm text-[#667085]">Starting bot…</p>
          </div>
        )}

        {qrDataUrl && status !== "connected" && (
          <div className="flex flex-col items-center gap-4">
            <img src={qrDataUrl} alt="WhatsApp QR Code" className="rounded-xl border border-[#EAECF0]" />
            <p className="text-xs text-[#667085]">QR code refreshes automatically</p>
          </div>
        )}

        {status === "connected" && (
          <div className="py-10 space-y-3">
            <div className="text-4xl">✅</div>
            <p className="text-sm font-semibold text-[#059669]">Connected! Loading groups…</p>
          </div>
        )}
      </div>
    </div>
  );
}

interface SellerOption { id: number; seller_name: string; seller_id?: string; name: string; }

// ── Step 2: Select Group + Link Seller ───────────────────────────────────────
function Step2Groups({ onDone, entitySlug }: { onDone: () => void; entitySlug: string }) {
  const [groups,          setGroups]          = useState<GroupSelection[]>([]);
  const [sellers,         setSellers]         = useState<SellerOption[]>([]);
  const [connectedChatIds, setConnectedChatIds] = useState<Set<string>>(new Set());
  const [loadingGroups,   setLoadingGroups]   = useState(true);
  const [loadingSellers,  setLoadingSellers]  = useState(true);
  const [filter,          setFilter]          = useState("");
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [selectedSellerId, setSelectedSellerId] = useState<number | "other" | null>(null);
  const [otherName,       setOtherName]       = useState("");
  const [saving,          setSaving]          = useState(false);
  const [error,           setError]           = useState<string | null>(null);

  async function fetchGroups() {
    setLoadingGroups(true);
    setError(null);
    try {
      const r = await fetch("/email/api/bot/groups");
      if (!r.ok) throw new Error("Bot not reachable");
      const data: Array<{ id: string; subject: string; participants: Array<{ id: string }> }> = await r.json();
      if (!Array.isArray(data)) throw new Error("Bot not reachable");
      setGroups(data.map((g) => ({
        id: g.id, subject: g.subject, selected: false,
        participantCount: (g.participants ?? []).length,
      })));
    } catch {
      setError("Bot not reachable — make sure WhatsApp is connected");
    } finally {
      setLoadingGroups(false);
    }
  }

  useEffect(() => {
    fetchGroups();

    fetch("/email/api/sellers")
      .then((r) => r.json())
      .then((data: Array<{ id: number; seller_name?: string; seller_id?: string; name: string; source?: string; chat_id?: string }>) => {
        setConnectedChatIds(new Set(data.filter((s) => s.source === "live" && s.chat_id).map((s) => s.chat_id!)));
        setSellers(
          data
            .filter((s) => s.source !== "live" && s.seller_name)
            .map((s) => ({ id: s.id, seller_name: s.seller_name!, seller_id: s.seller_id, name: s.name }))
            .sort((a, b) => a.seller_name.localeCompare(b.seller_name))
        );
        setLoadingSellers(false);
      })
      .catch(() => setLoadingSellers(false));
  }, []);

  async function handleFinish() {
    if (!selectedGroupId) { setError("Select a group"); return; }
    if (!selectedSellerId) { setError("Select a seller to link"); return; }
    if (selectedSellerId === "other" && !otherName.trim()) { setError("Enter a company name"); return; }

    setSaving(true); setError(null);

    const group = groups.find((g) => g.id === selectedGroupId)!;

    // If "Other" — create a new seller row with just the name (seller_id stays null)
    let sellerId: number;
    if (selectedSellerId === "other") {
      const createRes = await fetch("/email/api/sellers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: otherName.trim(), source: "live", chat_id: group.id, entity_slug: entitySlug }),
      });
      if (!createRes.ok) {
        const d = await createRes.json().catch(() => ({}));
        setError(d.error ?? "Failed to create seller");
        setSaving(false);
        return;
      }
      const created = await createRes.json();
      sellerId = created.id;
    } else {
      sellerId = selectedSellerId;
    }

    // 1. Write bot config so Baileys monitors this group
    const configRes = await fetch("/email/api/bot/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sellerId,
        sellerName: group.subject,
        groups: [{ id: group.id, alias: String(sellerId), subject: group.subject }],
        members: [],
      }),
    });
    if (!configRes.ok) {
      const d = await configRes.json().catch(() => ({}));
      setError(d.error ?? "Failed to save bot config");
      setSaving(false);
      return;
    }

    // 2. Link the group's chat_id + source to the seller row (skip if "other" — already set on create)
    if (selectedSellerId !== "other") {
      const patchRes = await fetch(`/email/api/sellers?id=${sellerId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: group.id, source: "live" }),
      });
      if (!patchRes.ok) {
        setError("Failed to link group to seller");
        setSaving(false);
        return;
      }
    }

    onDone();
  }

  const filtered = groups.filter((g) =>
    !connectedChatIds.has(g.id) &&
    g.subject.toLowerCase().includes(filter.toLowerCase())
  );
  const loading = loadingGroups || loadingSellers;

  return (
    <div className="max-w-2xl mx-auto space-y-4">
      <div className="bg-white rounded-xl border border-[#EAECF0] shadow-[0px_1px_2px_0px_rgba(16,24,40,0.05)] p-6 space-y-5">
        <div>
          <h2 className="text-lg font-bold text-[#101828]">Select Group & Link Seller</h2>
          <p className="text-sm text-[#667085] mt-0.5">
            Pick one group to monitor and link it to an existing seller.
          </p>
        </div>

        {/* Group picker */}
        <div className="space-y-2">
          <label className="text-xs font-semibold text-[#344054] uppercase tracking-wide">WhatsApp Group</label>
          <input
            type="text"
            placeholder="Filter groups…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            className="w-full border border-[#D0D5DD] rounded-lg px-4 py-2 text-sm text-[#101828] placeholder:text-[#98A2B3] focus:outline-none focus:ring-2 focus:ring-[#004EEB]/30"
          />
          {loading && <p className="text-sm text-[#667085] py-4 text-center">Loading…</p>}
          {!loading && filtered.length === 0 && (
            <p className="text-sm text-[#667085] py-4 text-center">No groups found</p>
          )}
          <div className="space-y-2 max-h-[280px] overflow-y-auto pr-1">
            {filtered.map((g) => {
              const isSelected = selectedGroupId === g.id;
              return (
                <button
                  key={g.id}
                  onClick={() => setSelectedGroupId(g.id)}
                  className={`w-full flex items-center gap-3 px-4 py-3 text-left border rounded-xl transition-colors ${
                    isSelected ? "border-[#B2DDFF] bg-[#EFF8FF]" : "border-[#EAECF0] bg-[#F9FAFB] hover:border-[#D0D5DD]"
                  }`}
                >
                  {/* Radio dot */}
                  <div className={`w-4 h-4 rounded-full border-2 flex-shrink-0 flex items-center justify-center transition-colors ${
                    isSelected ? "border-[#004EEB]" : "border-[#D0D5DD]"
                  }`}>
                    {isSelected && <div className="w-2 h-2 rounded-full bg-[#004EEB]" />}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-[#101828] truncate">{g.subject}</p>
                    <p className="text-xs text-[#667085] font-mono truncate">{g.id}</p>
                  </div>
                  <span className="text-xs text-[#667085] shrink-0">{g.participantCount} members</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Seller dropdown */}
        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-[#344054] uppercase tracking-wide">Link to Seller</label>
          <select
            value={selectedSellerId ?? ""}
            onChange={(e) => {
              const v = e.target.value;
              setSelectedSellerId(v === "other" ? "other" : v ? Number(v) : null);
              if (v !== "other") setOtherName("");
            }}
            className="w-full border border-[#D0D5DD] rounded-lg px-4 py-2 text-sm text-[#101828] focus:outline-none focus:ring-2 focus:ring-[#004EEB]/30 bg-white"
          >
            <option value="">— Select a seller —</option>
            {sellers.map((s) => (
              <option key={s.id} value={s.id}>{s.seller_name}{s.seller_id ? ` (${s.seller_id})` : ""}</option>
            ))}
            <option value="other">Other (enter manually)</option>
          </select>
          {selectedSellerId === "other" && (
            <input
              autoFocus
              type="text"
              placeholder="Company name"
              value={otherName}
              onChange={(e) => setOtherName(e.target.value)}
              className="w-full border border-[#D0D5DD] rounded-lg px-4 py-2 text-sm text-[#101828] placeholder:text-[#98A2B3] focus:outline-none focus:ring-2 focus:ring-[#004EEB]/30"
            />
          )}
        </div>
      </div>

      {error && (
        <div className="flex items-center justify-center gap-3">
          <p className="text-sm text-[#DC2626]">{error}</p>
          {groups.length === 0 && (
            <button onClick={fetchGroups} className="text-sm text-[#004EEB] hover:underline font-medium">
              Retry
            </button>
          )}
        </div>
      )}

      <button
        onClick={handleFinish}
        disabled={saving || !selectedGroupId || !selectedSellerId || (selectedSellerId === "other" && !otherName.trim())}
        className="w-full bg-[#004EEB] hover:bg-[#155EEF] disabled:opacity-50 text-white font-semibold px-5 py-3 rounded-xl text-sm transition-colors"
      >
        {saving ? "Saving…" : "Finish Setup"}
      </button>
    </div>
  );
}

// ── Main Wizard ──────────────────────────────────────────────────────────────
export default function ConnectPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const entitySlug = searchParams.get("entity") ?? "marketplace-seller";
  const [step, setStep] = useState<1 | 2 | null>(null); // null = checking
  const [freshBot, setFreshBot] = useState(false); // true if WE started the bot this session
  const completedRef = useRef(false);

  // Check if bot is already connected — skip QR if so
  useEffect(() => {
    fetch("/email/api/bot/status")
      .then((r) => r.json())
      .then((data: { status: string }) => {
        if (data.status === "connected") {
          setStep(2); // already connected, go straight to group selection
        } else {
          setFreshBot(true); // we'll start the bot, so we own it
          setStep(1);
        }
      })
      .catch(() => {
        setFreshBot(true);
        setStep(1);
      });
  }, []);

  // Track step in a ref so the unmount cleanup always sees the latest value
  const stepRef = useRef(step);
  stepRef.current = step;
  const freshBotRef = useRef(freshBot);
  freshBotRef.current = freshBot;

  // Only stop bot on actual page unmount (not on step transitions)
  useEffect(() => {
    return () => {
      if (!completedRef.current && freshBotRef.current && stepRef.current === 1) {
        navigator.sendBeacon("/email/api/bot/stop");
      }
    };
  }, []); // empty deps — runs only on unmount

  async function handleBack() {
    if (!completedRef.current && freshBot && step === 1) {
      await fetch("/email/api/bot/stop", { method: "POST" });
    }
    router.push("/email");
  }

  function handleDone() {
    completedRef.current = true;
    router.push("/email");
  }

  const [restarting, setRestarting] = useState(false);
  async function handleRestart() {
    setRestarting(true);
    await fetch("/email/api/bot/stop", { method: "POST" });
    await new Promise((r) => setTimeout(r, 1500));
    await fetch("/email/api/bot/start", { method: "POST" });
    setFreshBot(true);
    setStep(1);
    setRestarting(false);
  }

  const steps = [
    { n: 1, label: "Scan QR" },
    { n: 2, label: "Select Groups" },
  ];

  return (
    <div className="min-h-screen bg-[#F6F6F6]">
      <header className="bg-white border-b border-[#EAECF0]">
        <div className="max-w-6xl mx-auto px-5 h-[66px] flex items-center justify-between">
          <div>
            <h1 className="text-base font-semibold text-[#101828]">Connect Channel</h1>
            <p className="text-xs text-[#667085] mt-0.5">Connect a channel to start monitoring conversations</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handleRestart}
              disabled={restarting}
              className="text-sm text-[#DC2626] hover:text-[#B91C1C] border border-[#FECACA] px-3 py-2 rounded-lg transition-colors disabled:opacity-50"
            >
              {restarting ? "Restarting…" : "Restart Bot"}
            </button>
            <button onClick={handleBack} className="text-sm text-[#667085] hover:text-[#344054] border border-[#D0D5DD] px-3 py-2 rounded-lg transition-colors">
              ← Back
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-6xl mx-auto px-5 py-8 space-y-8">
        {step === null && (
          <div className="text-center py-10 text-sm text-[#667085]">Checking bot status…</div>
        )}

        {step !== null && (
          <>
            {/* Step indicator */}
            <div className="flex items-center justify-center gap-0">
              {steps.map((s, i) => (
                <div key={s.n} className="flex items-center">
                  <div className={`flex items-center gap-2 px-4 py-2 rounded-full text-sm font-medium transition-colors ${
                    step === s.n ? "bg-[#004EEB] text-white" :
                    step > s.n  ? "bg-[#ECFDF3] text-[#067647]" :
                                  "bg-[#F2F4F7] text-[#475467]"
                  }`}>
                    <span>{step > s.n ? "✓" : s.n}</span>
                    <span>{s.label}</span>
                  </div>
                  {i < steps.length - 1 && (
                    <div className={`w-8 h-0.5 ${step > s.n ? "bg-[#ABEFC6]" : "bg-[#EAECF0]"}`} />
                  )}
                </div>
              ))}
            </div>

            {step === 1 && <Step1QR onConnected={() => setStep(2)} />}
            {step === 2 && <Step2Groups onDone={handleDone} entitySlug={entitySlug} />}
          </>
        )}
      </div>
    </div>
  );
}
