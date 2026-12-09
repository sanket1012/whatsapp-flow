"use client";
import { useState } from "react";
import { Deal } from "@/lib/stats";

interface Props {
  deals: Deal[];
}

export default function DealsPanel({ deals }: Props) {
  const [search, setSearch] = useState("");
  const [materialFilter, setMaterialFilter] = useState("all");

  const materials = Array.from(new Set(deals.map((d) => d.material).filter(Boolean))) as string[];

  const filtered = deals.filter((d) => {
    const matchesMaterial = materialFilter === "all" || d.material === materialFilter;
    const q = search.toLowerCase();
    const matchesSearch = !q || d.text.toLowerCase().includes(q) ||
      (d.material ?? "").toLowerCase().includes(q) ||
      (d.notes ?? "").toLowerCase().includes(q);
    return matchesMaterial && matchesSearch;
  });

  // Summary stats
  const totalValue = deals.reduce((s, d) => s + (d.rate ?? 0), 0);
  const avgRate = deals.length > 0 ? Math.round(totalValue / deals.filter((d) => d.rate).length) : 0;
  const materialCounts = deals.reduce((acc, d) => {
    if (d.material) acc[d.material] = (acc[d.material] ?? 0) + 1;
    return acc;
  }, {} as Record<string, number>);
  const topMaterial = Object.entries(materialCounts).sort((a, b) => b[1] - a[1])[0];

  return (
    <div className="space-y-5">
      {/* Summary strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { label: "Total Deals", value: deals.length, sub: "confirmed transactions" },
          { label: "Materials", value: materials.length, sub: "distinct materials" },
          { label: "Avg Rate", value: avgRate ? `₹${avgRate.toLocaleString()}` : "—", sub: "across all deals" },
          { label: "Top Material", value: topMaterial?.[0] ?? "—", sub: topMaterial ? `${topMaterial[1]} deals` : "" },
        ].map((c) => (
          <div key={c.label} className="bg-white rounded-xl border border-gray-100 shadow-sm p-4">
            <div className="text-xs text-gray-400 uppercase tracking-wide">{c.label}</div>
            <div className="text-lg font-bold text-gray-800 mt-1 truncate">{c.value}</div>
            <div className="text-xs text-gray-400 mt-0.5">{c.sub}</div>
          </div>
        ))}
      </div>

      {/* Filters */}
      <div className="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b flex flex-wrap items-center gap-3">
          <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-widest flex-1">
            Confirmed Deals
          </h3>
          <input
            type="text"
            placeholder="Search…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="border border-gray-200 rounded-lg px-3 py-1.5 text-xs w-40 focus:outline-none focus:ring-2 focus:ring-indigo-200"
          />
          <select
            value={materialFilter}
            onChange={(e) => setMaterialFilter(e.target.value)}
            className="border border-gray-200 rounded-lg px-3 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-200"
          >
            <option value="all">All materials</option>
            {materials.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
          <span className="text-xs text-gray-400">{filtered.length} of {deals.length}</span>
        </div>

        <div className="overflow-x-auto">
          {filtered.length === 0 ? (
            <div className="py-12 text-center text-gray-400 text-sm">No deals match your filters.</div>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-gray-50 text-xs text-gray-400 uppercase tracking-wide">
                  <th className="px-4 py-2.5 text-left">Date</th>
                  <th className="px-4 py-2.5 text-left">Sender</th>
                  <th className="px-4 py-2.5 text-left">Material</th>
                  <th className="px-4 py-2.5 text-right">Qty</th>
                  <th className="px-4 py-2.5 text-right">Rate</th>
                  <th className="px-4 py-2.5 text-left">Notes</th>
                  <th className="px-4 py-2.5 text-left w-64">Message</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {filtered.map((deal) => (
                  <tr key={deal.id} className="hover:bg-gray-50">
                    <td className="px-4 py-3 text-gray-400 text-xs whitespace-nowrap">{deal.date ?? "—"}</td>
                    <td className="px-4 py-3 text-xs text-gray-500 max-w-[120px] truncate">{deal.sender}</td>
                    <td className="px-4 py-3 font-semibold text-gray-800">
                      {deal.material
                        ? <span className="bg-indigo-50 text-indigo-700 px-2 py-0.5 rounded-full text-xs">{deal.material}</span>
                        : <span className="text-gray-400">—</span>}
                    </td>
                    <td className="px-4 py-3 text-right text-gray-600 text-xs">{deal.quantity ?? "—"}</td>
                    <td className="px-4 py-3 text-right font-bold text-emerald-700 whitespace-nowrap">
                      {deal.rate ? `₹${deal.rate.toLocaleString()}` : "—"}
                    </td>
                    <td className="px-4 py-3 text-xs text-gray-500 max-w-[160px] truncate">{deal.notes ?? "—"}</td>
                    <td className="px-4 py-3 text-xs text-gray-500 max-w-[256px] truncate" title={deal.text}>{deal.text}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
