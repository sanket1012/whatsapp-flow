"use client";
import React, { useState } from "react";
import { MaterialStat } from "@/lib/stats";

interface Props {
  materials: MaterialStat[];
}

export default function MaterialRatePanel({ materials }: Props) {
  const [selected, setSelected] = useState<string | null>(null);
  const activeMat = selected ? materials.find((m) => m.material === selected) : null;

  return (
    <div className="space-y-5">
      {/* Materials table */}
      <div className="bg-white rounded-xl shadow overflow-hidden">
        <div className="px-5 py-4 border-b flex items-center justify-between">
          <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-widest">
            Materials &amp; Rates
          </h3>
          <span className="text-xs text-gray-400">{materials.length} materials tracked</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-gray-50 text-xs text-gray-400 uppercase tracking-wide">
                <th className="px-4 py-2.5 text-left">Material</th>
                <th className="px-4 py-2.5 text-right">Mentions</th>
                <th className="px-4 py-2.5 text-right">Min Rate</th>
                <th className="px-4 py-2.5 text-right">Max Rate</th>
                <th className="px-4 py-2.5 text-right">Avg Rate</th>
                <th className="px-4 py-2.5 text-right">Last Rate</th>
                <th className="px-4 py-2.5 text-right">Total Qty</th>
                <th className="px-4 py-2.5 text-right">Last Date</th>
                <th className="px-4 py-2.5 text-center w-10"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {materials.map((mat) => {
                const range = mat.max_rate - mat.min_rate;
                const isSelected = selected === mat.material;
                return (
                  <React.Fragment key={mat.material}>
                    <tr
                      className={`cursor-pointer transition-colors ${isSelected ? "bg-indigo-50" : "hover:bg-gray-50"}`}
                      onClick={() => setSelected(isSelected ? null : mat.material)}
                    >
                      <td className="px-4 py-3 font-semibold text-gray-800">{mat.material}</td>
                      <td className="px-4 py-3 text-right text-gray-600">{mat.deal_count}</td>
                      <td className="px-4 py-3 text-right text-red-500 font-medium">
                        {mat.min_rate ? `₹${mat.min_rate.toLocaleString()}` : "—"}
                      </td>
                      <td className="px-4 py-3 text-right text-green-600 font-medium">
                        {mat.max_rate ? `₹${mat.max_rate.toLocaleString()}` : "—"}
                      </td>
                      <td className="px-4 py-3 text-right text-indigo-600 font-bold">
                        {mat.avg_rate ? `₹${mat.avg_rate.toLocaleString()}` : "—"}
                      </td>
                      <td className="px-4 py-3 text-right text-gray-700">
                        {mat.last_rate ? `₹${mat.last_rate.toLocaleString()}` : "—"}
                      </td>
                      <td className="px-4 py-3 text-right text-gray-500">
                        {mat.total_qty_mt != null ? `${mat.total_qty_mt.toFixed(1)} MT` : "—"}
                      </td>
                      <td className="px-4 py-3 text-right text-gray-400 text-xs">
                        {mat.last_date ? mat.last_date.slice(0, 10) : "—"}
                      </td>
                      <td className="px-4 py-3 text-center text-gray-300 text-xs">
                        {range > 0 && (
                          <div className="w-16 bg-gray-100 rounded-full h-2 overflow-hidden inline-block">
                            <div className="h-2 bg-indigo-400 rounded-full" style={{ width: "100%" }} />
                          </div>
                        )}
                      </td>
                    </tr>
                    {/* Rate range bar row */}
                    {isSelected && activeMat && (
                      <tr className="bg-indigo-50 border-b border-indigo-100">
                        <td colSpan={9} className="px-5 py-4">
                          <p className="text-xs font-semibold text-gray-500 mb-3">Rate history samples</p>
                          <div className="flex flex-wrap gap-2">
                            {activeMat.sample_messages.map((s, idx) => (
                              <div key={idx} className="bg-white rounded-lg border border-indigo-100 px-3 py-2 text-xs">
                                <span className="text-gray-400">{s.date}</span>
                                <span className="mx-2 font-bold text-indigo-700">₹{s.rate.toLocaleString()}</span>
                                {s.qty && <span className="text-gray-500">{s.qty}</span>}
                                <span className="ml-2 text-gray-400 truncate max-w-32 inline-block">{s.sender}</span>
                              </div>
                            ))}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

    </div>
  );
}
