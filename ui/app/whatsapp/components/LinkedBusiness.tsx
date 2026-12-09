"use client";
import { useCallback, useEffect, useState } from "react";
import { PartyPicker, StageBadge, StatusBadge, type Party } from "./PartyPicker";

interface Link {
  party_ref: number;
  role: string;
  match_method: string | null;
  linked_by: string | null;
  linked_at: string;
  source: string;
  party_type: "seller" | "buyer";
  party_id: number;
  business_name: string;
  business_vertical: string;
  status: string;
}

/** Shows the stakeholders businesses linked to a channel, with change / unlink / add. */
export default function LinkedBusiness({ channelId, defaultType }: { channelId: string; defaultType: "seller" | "buyer" }) {
  const [links, setLinks] = useState<Link[] | null>(null);
  const [mode, setMode] = useState<"view" | "change" | "add">("view");
  const [picked, setPicked] = useState<Party | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch(`/whatsapp/api/channels/${channelId}/parties`)
      .then((r) => (r.ok ? r.json() : []))
      .then((rows: Link[]) => setLinks(Array.isArray(rows) ? rows : []))
      .catch(() => setLinks([]));
  }, [channelId]);

  useEffect(load, [load]);

  async function save() {
    if (!picked) return;
    setSaving(true); setError(null);
    const r = await fetch(`/whatsapp/api/channels/${channelId}/parties`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ party_ref: picked.id, replace: mode === "change" }),
    });
    setSaving(false);
    if (!r.ok) { setError("Failed to save link"); return; }
    setLinks(await r.json());
    setMode("view"); setPicked(null);
  }

  async function unlink(partyRef: number) {
    const r = await fetch(`/whatsapp/api/channels/${channelId}/parties?party_ref=${partyRef}`, { method: "DELETE" });
    if (r.ok) setLinks(await r.json());
  }

  const btn = "text-xs font-semibold px-3 py-1.5 rounded-lg border transition-colors";

  return (
    <div className="bg-white rounded-xl shadow-[0px_1px_2px_0px_rgba(16,24,40,0.05)] border border-[#EAECF0] p-6 mb-6">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-sm font-semibold text-[#475467] uppercase tracking-widest">Linked Business</h2>
        {mode === "view" && links && (
          <div className="flex gap-2">
            {links.length > 0 && (
              <button onClick={() => setMode("change")} className={`${btn} border-[#D0D5DD] text-[#344054] hover:bg-[#F9FAFB]`}>Change</button>
            )}
            <button onClick={() => setMode("add")} className={`${btn} border-[#D0D5DD] text-[#344054] hover:bg-[#F9FAFB]`}>
              {links.length > 0 ? "Add another" : "Link business"}
            </button>
          </div>
        )}
      </div>

      {links === null && <p className="text-sm text-[#667085]">Loading…</p>}
      {links && links.length === 0 && mode === "view" && (
        <p className="text-sm text-[#667085]">Not linked to any business yet.</p>
      )}
      {links && mode === "view" && links.map((l) => (
        <div key={l.party_ref} className="flex items-center gap-3 py-2 border-t border-[#EAECF0] first:border-t-0">
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-[#101828] truncate">{l.business_name}</p>
            <p className="text-xs text-[#667085]">
              {l.party_type} · {l.party_id} · {l.business_vertical}
              {l.match_method ? ` · linked via ${l.match_method}` : ""}
            </p>
          </div>
          <StageBadge source={l.source} />
          <StatusBadge status={l.status} />
          <button onClick={() => unlink(l.party_ref)} className={`${btn} border-[#FECACA] text-[#DC2626] hover:bg-[#FEF3F2]`}>Unlink</button>
        </div>
      ))}

      {mode !== "view" && (
        <div className="space-y-3">
          <PartyPicker
            defaultType={links?.[0]?.party_type ?? defaultType}
            selected={picked}
            onSelect={setPicked}
          />
          {error && <p className="text-sm text-[#DC2626]">{error}</p>}
          <div className="flex gap-2">
            <button onClick={save} disabled={!picked || saving}
              className={`${btn} bg-[#004EEB] border-[#004EEB] text-white hover:bg-[#155EEF] disabled:opacity-50`}>
              {saving ? "Saving…" : mode === "change" ? "Replace link" : "Link"}
            </button>
            <button onClick={() => { setMode("view"); setPicked(null); setError(null); }}
              className={`${btn} border-[#D0D5DD] text-[#344054] hover:bg-[#F9FAFB]`}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}
