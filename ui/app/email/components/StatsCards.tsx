"use client";
import { ResultsMetadata } from "@/lib/types";

interface Props {
  metadata: ResultsMetadata;
}

export default function StatsCards({ metadata }: Props) {
  const total = metadata.total_messages;
  const cats = metadata.category_counts;
  const subCounts = metadata.sub_category_counts ?? {};

  // Top 3 categories
  const topCats = Object.entries(cats)
    .filter(([c]) => c !== "OTHER")
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);

  // Top 4 sub-categories (excluding OTHER)
  const topSubs = Object.entries(subCounts)
    .filter(([k]) => !k.startsWith("OTHER"))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4);

  return (
    <div className="space-y-3 mb-6">
      {/* Row 1: top-level stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
        <div className="bg-slate-700 rounded-lg p-4 text-white shadow col-span-1">
          <div className="text-xs font-medium opacity-75 uppercase tracking-wide">Total</div>
          <div className="text-2xl font-bold mt-1">{total.toLocaleString()}</div>
        </div>
        <div className="bg-indigo-600 rounded-lg p-4 text-white shadow">
          <div className="text-xs font-medium opacity-75 uppercase tracking-wide">From</div>
          <div className="text-sm font-bold mt-1">{metadata.date_range.from ?? "—"}</div>
        </div>
        <div className="bg-indigo-600 rounded-lg p-4 text-white shadow">
          <div className="text-xs font-medium opacity-75 uppercase tracking-wide">To</div>
          <div className="text-sm font-bold mt-1">{metadata.date_range.to ?? "—"}</div>
        </div>
        {topCats.map(([cat, count]) => (
          <div key={cat} className="bg-emerald-600 rounded-lg p-4 text-white shadow">
            <div className="text-xs font-medium opacity-75 uppercase tracking-wide truncate">
              {cat.replace(/_/g, " ")}
            </div>
            <div className="text-xl font-bold mt-1">
              {count}
              <span className="text-xs font-normal ml-1 opacity-75">
                ({Math.round((count / total) * 100)}%)
              </span>
            </div>
          </div>
        ))}
      </div>

      {/* Row 2: top sub-categories */}
      {topSubs.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {topSubs.map(([label, count]) => {
            const [cat, sub] = label.split(" / ");
            return (
              <div key={label} className="bg-white rounded-lg p-4 shadow border border-gray-100">
                <div className="text-xs text-gray-400 uppercase tracking-wide truncate">{cat.replace(/_/g, " ")}</div>
                <div className="text-sm font-semibold text-gray-700 mt-0.5 truncate">{sub.replace(/_/g, " ")}</div>
                <div className="text-xl font-bold text-gray-900 mt-1">{count}</div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
