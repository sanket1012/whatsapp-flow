"use client";
import { useState } from "react";
import { CATEGORY_BAR_COLORS, Category } from "@/lib/types";

interface Props {
  counts: Record<string, number>;
  subCounts?: Record<string, number>;
}

export default function CategoryChart({ counts, subCounts }: Props) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  const max = entries[0]?.[1] ?? 1;

  // Group sub-categories by parent category
  const subByCategory: Record<string, Array<[string, number]>> = {};
  if (subCounts) {
    for (const [key, count] of Object.entries(subCounts)) {
      const [cat, sub] = key.split(" / ");
      if (!subByCategory[cat]) subByCategory[cat] = [];
      subByCategory[cat].push([sub, count]);
    }
    // Sort sub-categories by count desc
    for (const cat in subByCategory) {
      subByCategory[cat].sort((a, b) => b[1] - a[1]);
    }
  }

  return (
    <div className="bg-white rounded-xl shadow p-5 mb-6">
      <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-4">
        Category Breakdown
      </h2>
      <div className="space-y-2">
        {entries.map(([cat, count]) => {
          const isOpen = expanded === cat;
          const subs = subByCategory[cat] ?? [];
          const subMax = subs[0]?.[1] ?? 1;

          return (
            <div key={cat}>
              {/* Main category row */}
              <div
                className={`flex items-center gap-3 cursor-pointer group py-1 rounded px-1 hover:bg-gray-50 ${isOpen ? "bg-gray-50" : ""}`}
                onClick={() => setExpanded(isOpen ? null : cat)}
              >
                <div className="w-36 text-xs text-gray-700 font-semibold truncate shrink-0 flex items-center gap-1">
                  {subs.length > 0 && (
                    <span className="text-gray-400 text-xs">{isOpen ? "▾" : "▸"}</span>
                  )}
                  {cat.replace(/_/g, " ")}
                </div>
                <div className="flex-1 bg-gray-100 rounded-full h-4 overflow-hidden">
                  <div
                    className={`h-4 rounded-full ${CATEGORY_BAR_COLORS[cat as Category] ?? "bg-gray-400"}`}
                    style={{ width: `${(count / max) * 100}%` }}
                  />
                </div>
                <div className="w-12 text-right text-xs font-bold text-gray-700 shrink-0">{count}</div>
              </div>

              {/* Sub-category rows */}
              {isOpen && subs.length > 0 && (
                <div className="ml-6 mt-1 mb-2 space-y-1 border-l-2 border-gray-100 pl-3">
                  {subs.map(([sub, subCount]) => (
                    <div key={sub} className="flex items-center gap-3">
                      <div className="w-44 text-xs text-gray-500 truncate shrink-0">
                        {sub.replace(/_/g, " ")}
                      </div>
                      <div className="flex-1 bg-gray-100 rounded-full h-2.5 overflow-hidden">
                        <div
                          className={`h-2.5 rounded-full opacity-70 ${CATEGORY_BAR_COLORS[cat as Category] ?? "bg-gray-400"}`}
                          style={{ width: `${(subCount / subMax) * 100}%` }}
                        />
                      </div>
                      <div className="w-12 text-right text-xs text-gray-500 shrink-0">{subCount}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
