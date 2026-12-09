"use client";
import React, { useState, useMemo } from "react";
import { Message, Category, CATEGORY_COLORS } from "@/lib/types";

interface Props {
  messages: Message[];
  senderRoles?: Record<string, string>;
}

const PAGE_SIZE = 50;

const ALL_CATEGORIES: Category[] = [
  "PRICE_NEGOTIATION", "DEAL_FINALIZATION", "LISTING_CREATION",
  "DOCUMENT_SHARING", "LOGISTICS_UPDATE", "PAYMENT_CLAIMS", "APP_ISSUES",
  "SHIPMENT_LOADED", "DOCUMENT_SUBMISSION", "DOCUMENT_REVIEW",
  "DOCUMENT_ISSUE", "DOCUMENT_REJECTION", "DOCUMENT_RESUBMISSION", "DOCUMENT_APPROVAL",
  "PORTAL_UPLOAD", "STATUS_UPDATE", "ESCALATION", "ACTION_REQUEST", "ACKNOWLEDGEMENT",
  "OTHER",
];

const ROLE_ROW_COLORS: Record<string, string> = {
  seller: "bg-emerald-50",
  executive: "bg-indigo-50",
};

const ROLE_SENDER_COLORS: Record<string, string> = {
  seller: "text-emerald-700 font-semibold",
  executive: "text-indigo-700 font-semibold",
};

export default function MessagesTable({ messages, senderRoles = {} }: Props) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<Category | "ALL">("ALL");
  const [subCategory, setSubCategory] = useState("ALL");
  const [sender, setSender] = useState("ALL");
const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<number | null>(null);

  const senders = useMemo(() => {
    return Array.from(new Set(messages.filter(m => !m.is_system).map(m => m.sender))).sort();
  }, [messages]);

  // Sub-categories available for selected category
  const subCategories = useMemo(() => {
    const src = category === "ALL" ? messages : messages.filter(m => m.category === category);
    return Array.from(new Set(src.map(m => m.sub_category).filter(Boolean))).sort() as string[];
  }, [messages, category]);

  const filtered = useMemo(() => {
    return messages.filter((m) => {
      if (category !== "ALL" && m.category !== category) return false;
      if (subCategory !== "ALL" && m.sub_category !== subCategory) return false;
      if (sender !== "ALL" && m.sender !== sender) return false;
      if (search && !m.text?.toLowerCase().includes(search.toLowerCase()) &&
          !m.sender?.toLowerCase().includes(search.toLowerCase())) return false;
return true;
    });
  }, [messages, category, subCategory, sender, search]);

  const totalPages = Math.ceil(filtered.length / PAGE_SIZE);
  const pageData = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const resetPage = () => setPage(1);

  return (
    <div className="bg-white rounded-xl shadow">
      {/* Filters */}
      <div className="p-4 border-b flex flex-wrap gap-3 items-end">
        <div className="flex-1 min-w-48">
          <label className="text-xs text-gray-500 font-medium block mb-1">Search</label>
          <input
            type="text"
            placeholder="Search text or sender…"
            value={search}
            onChange={(e) => { setSearch(e.target.value); resetPage(); }}
            className="w-full border rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-300"
          />
        </div>

        <div>
          <label className="text-xs text-gray-500 font-medium block mb-1">Category</label>
          <select
            value={category}
            onChange={(e) => { setCategory(e.target.value as Category | "ALL"); setSubCategory("ALL"); resetPage(); }}
            className="border rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-300"
          >
            <option value="ALL">All Categories</option>
            {ALL_CATEGORIES.map((c) => <option key={c} value={c}>{c.replace(/_/g, " ")}</option>)}
          </select>
        </div>

        <div>
          <label className="text-xs text-gray-500 font-medium block mb-1">Sub-category</label>
          <select
            value={subCategory}
            onChange={(e) => { setSubCategory(e.target.value); resetPage(); }}
            className="border rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-300 max-w-52"
          >
            <option value="ALL">All Sub-categories</option>
            {subCategories.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}
          </select>
        </div>

        <div>
          <label className="text-xs text-gray-500 font-medium block mb-1">Sender</label>
          <select
            value={sender}
            onChange={(e) => { setSender(e.target.value); resetPage(); }}
            className="border rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-300 max-w-44"
          >
            <option value="ALL">All Senders</option>
            {senders.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>

<div className="text-xs text-gray-500 self-end pb-2">
          {filtered.length.toLocaleString()} messages
        </div>
      </div>

      {/* Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-gray-50 text-xs text-gray-500 uppercase tracking-wide">
              <th className="px-4 py-2 text-left w-8">#</th>
              <th className="px-4 py-2 text-left w-36">Time</th>
              <th className="px-4 py-2 text-left w-40">Sender</th>
              <th className="px-4 py-2 text-left w-40">Category</th>
              <th className="px-4 py-2 text-left w-44">Sub-category</th>
              <th className="px-4 py-2 text-left">Message</th>
              <th className="px-4 py-2 text-left w-16">Conf.</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {pageData.map((msg) => (
              <React.Fragment key={msg.id}>
                <tr
                  className={`hover:bg-gray-100 cursor-pointer ${ROLE_ROW_COLORS[senderRoles[msg.sender]] ?? ""}`}
                  onClick={() => setExpanded(expanded === msg.id ? null : msg.id)}
                >
                  <td className="px-4 py-2 text-gray-400 text-xs">{msg.id}</td>
                  <td className="px-4 py-2 text-gray-500 text-xs whitespace-nowrap">
                    {msg.timestamp ? new Date(msg.timestamp).toLocaleString("en-IN", {
                      day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit",
                    }) : "—"}
                  </td>
                  <td className={`px-4 py-2 text-xs max-w-40 truncate ${ROLE_SENDER_COLORS[senderRoles[msg.sender]] ?? "text-gray-700"}`}>{msg.sender}</td>
                  <td className="px-4 py-2">
                    <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${CATEGORY_COLORS[msg.category] ?? "bg-gray-100 text-gray-600"}`}>
                      {msg.category.replace(/_/g, " ")}
                    </span>
                  </td>
                  <td className="px-4 py-2">
                    {msg.sub_category ? (
                      msg.sub_category === "multiple_documents" && Array.isArray(msg.extracted_data?.document_types) && msg.extracted_data.document_types.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {(msg.extracted_data.document_types as string[]).map((dt: string) => (
                            <span key={dt} className="text-xs text-gray-500 bg-gray-100 px-2 py-0.5 rounded font-mono">
                              {dt.replace(/_/g, " ")}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="text-xs text-gray-500 bg-gray-100 px-2 py-0.5 rounded font-mono">
                          {msg.sub_category.replace(/_/g, " ")}
                        </span>
                      )
                    ) : (
                      <span className="text-gray-300 text-xs">—</span>
                    )}
                  </td>
                  <td className="px-4 py-2 text-gray-700 max-w-xs">
                    <span className="line-clamp-2">{msg.text || <em className="text-gray-400">(attachment only)</em>}</span>
                    {msg.attachments.length > 0 && (
                      <span className="text-xs text-indigo-500 ml-1">📎 {msg.attachments.length}</span>
                    )}
                  </td>
                  <td className="px-4 py-2">
                    <span className={`text-xs font-medium ${
                      msg.confidence === "high" ? "text-green-600" :
                      msg.confidence === "medium" ? "text-yellow-600" : "text-gray-400"
                    }`}>
                      {msg.confidence}
                    </span>
                  </td>
                </tr>
                {expanded === msg.id && (
                  <tr key={`${msg.id}-detail`} className="bg-indigo-50">
                    <td colSpan={6} className="px-6 py-3 text-xs text-gray-700">
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <p className="font-semibold mb-1 text-gray-500">Full Message</p>
                          <p className="whitespace-pre-wrap">{msg.text || "(no text)"}</p>
                          {msg.attachments.length > 0 && (
                            <p className="mt-1 text-indigo-600">Attachments: {msg.attachments.join(", ")}</p>
                          )}
                        </div>
                        <div>
                          <p className="font-semibold mb-1 text-gray-500">Extracted Data</p>
                          <dl className="space-y-0.5">
                            {Object.entries(msg.extracted_data ?? {}).filter(([, v]) => v != null).map(([k, v]) => (
                              <div key={k} className="flex gap-2">
                                <dt className="text-gray-400 capitalize">{k.replace(/_/g, " ")}:</dt>
                                <dd className="font-medium">{String(v)}</dd>
                              </div>
                            ))}
                          </dl>
                        </div>
                      </div>
                    </td>
                  </tr>
                )}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between px-4 py-3 border-t text-sm">
          <span className="text-gray-500 text-xs">
            Page {page} of {totalPages}
          </span>
          <div className="flex gap-2">
            <button onClick={() => setPage(1)} disabled={page === 1}
              className="px-2 py-1 rounded border text-xs disabled:opacity-40 hover:bg-gray-50">«</button>
            <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page === 1}
              className="px-2 py-1 rounded border text-xs disabled:opacity-40 hover:bg-gray-50">‹</button>
            <button onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={page === totalPages}
              className="px-2 py-1 rounded border text-xs disabled:opacity-40 hover:bg-gray-50">›</button>
            <button onClick={() => setPage(totalPages)} disabled={page === totalPages}
              className="px-2 py-1 rounded border text-xs disabled:opacity-40 hover:bg-gray-50">»</button>
          </div>
        </div>
      )}
    </div>
  );
}
