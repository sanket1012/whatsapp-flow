"use client";
import { useEffect, useState } from "react";

export interface Party {
  id: number;
  source: string;
  party_type: "seller" | "buyer";
  party_id: number;
  business_name: string;
  business_vertical: string;
  status: string;
}

const VERTICALS = ["Open Marketplace", "Marketplace"];
export type PartyEnv = "prod" | "stage";

export function envOf(source: string | undefined): PartyEnv {
  return source === "stakeholders_stage" ? "stage" : "prod";
}

export function StageBadge({ source }: { source?: string }) {
  if (envOf(source) !== "stage") return null;
  return (
    <span className="text-[11px] font-medium px-1.5 py-0.5 rounded border bg-[#F4F3FF] text-[#5925DC] border-[#D9D6FE]">
      Stage
    </span>
  );
}

const STATUS_BADGE: Record<string, string> = {
  COMPLETED: "bg-[#ECFDF3] text-[#067647] border-[#ABEFC6]",
  DRAFT:     "bg-[#F2F4F7] text-[#344054] border-[#EAECF0]",
  IN_REVIEW: "bg-[#FFFAEB] text-[#B54708] border-[#FEDF89]",
};

export function StatusBadge({ status }: { status: string }) {
  const label = status === "IN_REVIEW" ? "In review" : status.charAt(0) + status.slice(1).toLowerCase();
  return (
    <span className={`text-[11px] font-medium px-1.5 py-0.5 rounded border ${STATUS_BADGE[status] ?? STATUS_BADGE.DRAFT}`}>
      {label}
    </span>
  );
}

/** Vertical + seller/buyer filter and a name search over this environment's parties. */
export function PartyPicker({
  defaultType,
  selected,
  onSelect,
}: {
  defaultType: "seller" | "buyer";
  selected: Party | null;
  onSelect: (p: Party | null) => void;
}) {
  const [vertical, setVertical] = useState(VERTICALS[0]);
  const [type, setType] = useState<"seller" | "buyer">(defaultType);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Party[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => setType(defaultType), [defaultType]);

  useEffect(() => {
    const t = setTimeout(() => {
      setLoading(true);
      const params = new URLSearchParams({ vertical, type, q });
      fetch(`/whatsapp/api/parties?${params}`)
        .then((r) => (r.ok ? r.json() : []))
        .then((rows: Party[]) => setResults(Array.isArray(rows) ? rows : []))
        .catch(() => setResults([]))
        .finally(() => setLoading(false));
    }, 250);
    return () => clearTimeout(t);
  }, [vertical, type, q]);

  const input = "border border-[#D0D5DD] rounded-lg px-3 py-2 text-sm text-[#101828] bg-white focus:outline-none focus:ring-2 focus:ring-[#004EEB]/30";

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <select value={vertical} onChange={(e) => setVertical(e.target.value)} className={input}>
          {VERTICALS.map((v) => <option key={v} value={v}>{v}</option>)}
        </select>
        <div className="inline-flex rounded-lg border border-[#D0D5DD] overflow-hidden">
          {(["seller", "buyer"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setType(t)}
              className={`px-3 py-2 text-sm capitalize ${type === t ? "bg-[#004EEB] text-white" : "bg-white text-[#344054] hover:bg-[#F9FAFB]"}`}
            >
              {t}
            </button>
          ))}
        </div>
        <input
          type="text"
          placeholder="Search business name, ID or mobile…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className={`${input} flex-1 min-w-[180px] placeholder:text-[#98A2B3]`}
        />
      </div>

      <div className="max-h-[220px] overflow-y-auto border border-[#EAECF0] rounded-lg divide-y divide-[#EAECF0]">
        {loading && results.length === 0 && <p className="text-sm text-[#667085] px-3 py-3">Searching…</p>}
        {!loading && results.length === 0 && <p className="text-sm text-[#667085] px-3 py-3">No businesses found</p>}
        {results.map((p) => {
          const isSel = selected?.id === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => onSelect(isSel ? null : p)}
              className={`w-full flex items-center gap-3 px-3 py-2 text-left ${isSel ? "bg-[#EFF8FF]" : "hover:bg-[#F9FAFB]"}`}
            >
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-[#101828] truncate">{p.business_name}</p>
                <p className="text-xs text-[#667085]">{p.party_type} · {p.party_id}</p>
              </div>
              <StageBadge source={p.source} />
              <StatusBadge status={p.status} />
            </button>
          );
        })}
      </div>
    </div>
  );
}
