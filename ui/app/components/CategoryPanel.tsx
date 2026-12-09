"use client";
import { useState } from "react";
import { CategoryStat } from "@/lib/stats";
import { CATEGORY_COLORS, CATEGORY_BAR_COLORS, Category } from "@/lib/types";

interface Props {
  stats: CategoryStat[];
}

export default function CategoryPanel({ stats }: Props) {
  const [selected, setSelected] = useState<string | null>(null);
  const total = stats.reduce((s, c) => s + c.count, 0);
  const active = selected ? stats.find((c) => c.category === selected) : null;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
      {/* Left: Category list */}
      <div className="bg-white rounded-xl shadow p-5">
        <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-widest mb-4">
          Categories <span className="text-gray-300 ml-1">— click to drill down</span>
        </h3>
        <div className="space-y-3">
          {stats.map((cat) => (
            <div
              key={cat.category}
              onClick={() => setSelected(selected === cat.category ? null : cat.category)}
              className={`rounded-lg p-3 cursor-pointer border transition-all ${
                selected === cat.category
                  ? "border-indigo-300 bg-indigo-50"
                  : "border-transparent hover:border-gray-200 hover:bg-gray-50"
              }`}
            >
              <div className="flex items-center justify-between mb-1.5">
                <div className="flex items-center gap-2">
                  <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${CATEGORY_COLORS[cat.category as Category] ?? "bg-gray-100 text-gray-600"}`}>
                    {cat.category.replace(/_/g, " ")}
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-xs text-gray-400">{cat.pct}%</span>
                  <span className="text-sm font-bold text-gray-700 w-10 text-right">{cat.count.toLocaleString()}</span>
                </div>
              </div>
              <div className="w-full bg-gray-100 rounded-full h-2 overflow-hidden">
                <div
                  className={`h-2 rounded-full ${CATEGORY_BAR_COLORS[cat.category as Category] ?? "bg-gray-400"}`}
                  style={{ width: `${cat.pct}%` }}
                />
              </div>
            </div>
          ))}
        </div>

        {/* Totals */}
        <div className="mt-4 pt-4 border-t flex justify-between text-xs text-gray-400">
          <span>Total messages</span>
          <span className="font-bold text-gray-600">{total.toLocaleString()}</span>
        </div>
      </div>

      {/* Right: Sub-category drill-down */}
      <div className="bg-white rounded-xl shadow p-5">
        {active ? (
          <>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-widest">
                Sub-categories
              </h3>
              <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${CATEGORY_COLORS[active.category as Category] ?? "bg-gray-100 text-gray-600"}`}>
                {active.category.replace(/_/g, " ")}
              </span>
            </div>
            <div className="space-y-2">
              {active.sub_categories.map((sub) => (
                <div key={sub.sub_category} className="flex items-center gap-3">
                  <div className="w-48 text-xs text-gray-600 truncate shrink-0">
                    {sub.sub_category.replace(/_/g, " ")}
                  </div>
                  <div className="flex-1 bg-gray-100 rounded-full h-3 overflow-hidden">
                    <div
                      className={`h-3 rounded-full opacity-75 ${CATEGORY_BAR_COLORS[active.category as Category] ?? "bg-gray-400"}`}
                      style={{ width: `${sub.pct}%` }}
                    />
                  </div>
                  <div className="flex gap-2 shrink-0 text-right">
                    <span className="text-xs text-gray-400 w-8">{sub.pct}%</span>
                    <span className="text-xs font-bold text-gray-700 w-8">{sub.count}</span>
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-4 pt-4 border-t flex justify-between text-xs text-gray-400">
              <span>Total in category</span>
              <span className="font-bold text-gray-600">{active.count.toLocaleString()}</span>
            </div>
          </>
        ) : (
          <div className="h-full flex items-center justify-center text-gray-300 text-sm">
            <div className="text-center">
              <div className="text-4xl mb-3">👈</div>
              <p>Select a category to see sub-categories</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
