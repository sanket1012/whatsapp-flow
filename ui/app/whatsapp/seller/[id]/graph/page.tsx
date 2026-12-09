"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";

// ── Types (match endpoint output) ─────────────────────────────────────────────
interface Bullet {
  id: string;
  kind: "summary";
  label: string;          // bullet type slug
  description: string;
  date: string;
  reference?: string | null;
  has_open_action: boolean;
}
interface Column { date: string; bullets: Bullet[] }
interface ActionNode {
  id: string;
  kind: "action";
  action_type: string;
  description: string;
  status: "open" | "resolved";
  reference?: string | null;
  material?: string | null;
  since: string | null;
  resolved_at: string | null;
  resolved_reason: string | null;
}
interface Edge {
  from: string;         // bullet id
  to: string;           // action id
  kind: "raises" | "resolves";
  reason?: string;
}
interface OpenActionInfo {
  action_id: string;
  type: string;
  description: string;
  reference: string | null;
  since: string | null;
}
interface Graph {
  columns: Column[];
  actions: ActionNode[];
  edges: Edge[];
  open_actions_by_bullet: Record<string, OpenActionInfo[]>;
}
interface GraphResponse {
  seller: { id: number; name: string };
  status: "empty" | "generating" | "ready" | "error";
  generated_at: string | null;
  graph: Graph | null;
  error: string | null;
}

// ── Palette ──────────────────────────────────────────────────────────────────
const TYPE_COLOR: Record<string, string> = {
  document_received:    "#38BDF8",
  document_requested:   "#FBBF24",
  listing_created:      "#22D3EE",
  listing_approved:     "#34D399",
  deal_finalized:       "#0EA5E9",
  margin_discussion:    "#EAB308",
  payment_claim:        "#C084FC",
  logistics_update:     "#FB923C",
  pending_action:       "#F87171",
  internal_task:        "#A78BFA",
  internal_coordination:"#A78BFA",
  auction_identified:   "#84CC16",
  auction_inspected:    "#84CC16",
  auction_participated: "#84CC16",
  deal_update:          "#0EA5E9",
  buyer_visit:          "#F472B6",
  buyer_onboarding:     "#F472B6",
  business_development: "#F472B6",
  other:                "#94A3B8",
};
const typeColor = (t: string) => TYPE_COLOR[t] ?? "#94A3B8";

// ── Layout ───────────────────────────────────────────────────────────────────

/**
 * Deterministic grid layout — no physics.
 * Every date is a fixed x-column. Bullets on that date are placed top→bottom in
 * the SAME ORDER they were emitted in the summary (so users can visually read
 * "the first bullet came before the next one on this day").
 * Action stars sit to the right of their raising bullet, offset so multiple
 * actions raised by the same bullet don't overlap.
 */
function buildLayout(
  bullets: Bullet[],
  actions: ActionNode[],
  edges: Edge[],
  columns: Column[],
  width: number,
) {
  const positions = new Map<string, { x: number; y: number }>();

  const TOP        = 60;
  const BULLET_DY  = 80;   // roomy vertical spacing so action-star grids never touch
  const COL_MARGIN = 60;
  const dateCount  = columns.length;
  const usable     = Math.max(width - 2 * COL_MARGIN, 100);

  const dateX = (i: number) =>
    COL_MARGIN + (dateCount <= 1 ? usable / 2 : (i * usable) / (dateCount - 1));

  const bulletOrder = new Map<string, { colIndex: number; row: number }>();

  columns.forEach((col, ci) => {
    const cx = dateX(ci);
    col.bullets.forEach((b, ri) => {
      const y = TOP + ri * BULLET_DY;
      positions.set(b.id, { x: cx, y });
      bulletOrder.set(b.id, { colIndex: ci, row: ri });
    });
  });

  // Which actions each bullet raises — needed to lay out stars beside it
  const raisedBy = new Map<string, string[]>();
  for (const e of edges) {
    if (e.kind !== "raises") continue;
    (raisedBy.get(e.from) ?? raisedBy.set(e.from, []).get(e.from)!).push(e.to);
  }

  // Lay action stars out to the right of the bullet, using the wide space
  // between date columns so the graph doesn't feel crowded near the bullet.
  //
  // Available horizontal space between two columns is ~COL_GAP (usable/dateCount).
  // Stars fill that lane in rows of up to COLS_PER_ROW, spaced generously.
  const COL_GAP = dateCount > 1 ? (dateX(1) - dateX(0)) : 130;
  const STAR_DX = Math.max(22, Math.min(34, (COL_GAP - 40) / 4));
  const STAR_DY = 22;
  const COLS_PER_ROW = 5;
  for (const [bulletId, actionIds] of raisedBy) {
    const p = positions.get(bulletId);
    if (!p) continue;
    const n = actionIds.length;
    if (n === 1) {
      positions.set(actionIds[0], { x: p.x + 24, y: p.y });
      continue;
    }
    const cols = Math.min(n, COLS_PER_ROW);
    const rows = Math.ceil(n / cols);
    actionIds.forEach((aid, i) => {
      const c = i % cols;
      const r = Math.floor(i / cols);
      const yOffset = (r - (rows - 1) / 2) * STAR_DY;
      positions.set(aid, {
        x: p.x + 26 + c * STAR_DX,
        y: p.y + yOffset,
      });
    });
  }

  // Any action that has no known raising bullet (rare): fall back to its
  // resolving bullet, else drop it in the far right so it doesn't overlap.
  for (const a of actions) {
    if (positions.has(a.id)) continue;
    const resolveEdge = edges.find((e) => e.to === a.id && e.kind === "resolves");
    if (resolveEdge) {
      const p = positions.get(resolveEdge.from);
      if (p) { positions.set(a.id, { x: p.x + 28, y: p.y + 8 }); continue; }
    }
    positions.set(a.id, { x: width - 30, y: TOP });
  }

  const canvasHeight = TOP + Math.max(...columns.map((c) => c.bullets.length), 1) * BULLET_DY + 60;
  return { positions, canvasHeight, bulletOrder };
}

// ── Page ─────────────────────────────────────────────────────────────────────
export default function SellerGraphPage() {
  const { id: sellerId } = useParams<{ id: string }>();
  const [resp, setResp] = useState<GraphResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selected, setSelected] = useState<Bullet | null>(null);
  const [selectedAction, setSelectedAction] = useState<ActionNode | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<Edge | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/graph?seller=${sellerId}`);
      const j: GraphResponse = await r.json();
      if (!r.ok) throw new Error((j as unknown as { error?: string }).error ?? `HTTP ${r.status}`);
      setResp(j);
      setErrorMsg(null);
    } catch (e) { setErrorMsg(String(e)); }
  }, [sellerId]);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!resp || resp.status !== "generating") {
      if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
      return;
    }
    if (pollRef.current) return;
    pollRef.current = setInterval(load, 3000);
    return () => { if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; } };
  }, [resp, load]);

  const rebuild = async () => {
    setResp((r) => r ? { ...r, status: "generating" } : r);
    await fetch(`/api/graph?seller=${sellerId}`, { method: "POST" });
    setTimeout(load, 800);
  };

  const graph = resp?.graph ?? null;

  // Flatten bullets from columns and build date index (for chronological x-hint)
  const { bullets, actions, edges, dateIndex, dateList } = useMemo(() => {
    if (!graph) return {
      bullets: [] as Bullet[], actions: [] as ActionNode[], edges: [] as Edge[],
      dateIndex: new Map<string, number>(), dateList: [] as string[],
    };
    const bs: Bullet[] = [];
    for (const c of graph.columns) for (const b of c.bullets) bs.push(b);
    const dates = graph.columns.map((c) => c.date);
    const idx = new Map<string, number>();
    dates.forEach((d, i) => idx.set(d, i));
    return {
      bullets: bs,
      actions: graph.actions ?? [],
      edges: graph.edges ?? [],
      dateIndex: idx, dateList: dates,
    };
  }, [graph]);

  // Canvas dimensions — width scales with number of dates, height with the
  // busiest day so bullets fit vertically without overlap.
  const W = Math.max(1400, dateList.length * 180);
  const layout = useMemo(() => {
    if (!graph) return { positions: new Map<string, { x: number; y: number }>(), canvasHeight: 780, bulletOrder: new Map() };
    return buildLayout(bullets, actions, edges, graph.columns, W);
  }, [bullets, actions, edges, graph, W]);
  const positions = layout.positions;
  const H = Math.max(780, layout.canvasHeight);

  // Node size — bigger for bullets with open actions so they draw the eye
  const nodeSize = (b: Bullet) => b.has_open_action ? 10 : 8;

  // Highlight: whatever's connected to the selected bullet OR action.
  const highlight = useMemo(() => {
    const nodeSet = new Set<string>();
    const edgeSet = new Set<string>();
    if (!graph || (!selected && !selectedAction)) return { nodes: nodeSet, edges: edgeSet };
    const target = selected?.id ?? selectedAction?.id ?? null;
    if (!target) return { nodes: nodeSet, edges: edgeSet };
    nodeSet.add(target);
    graph.edges.forEach((e, i) => {
      if (e.from === target || e.to === target) {
        edgeSet.add(`${e.from}→${e.to}:${i}`);
        nodeSet.add(e.from); nodeSet.add(e.to);
      }
    });
    return { nodes: nodeSet, edges: edgeSet };
  }, [selected, selectedAction, graph]);

  return (
    <div className="h-screen flex flex-col bg-[#0B1220] text-slate-200 overflow-hidden">
      <header className="border-b border-slate-800 px-5 h-[60px] flex items-center gap-3 flex-shrink-0 bg-[#0F172A]">
        <Link href="/whatsapp" className="text-slate-400 hover:text-slate-200 text-xs">← Dashboard</Link>
        <span className="text-slate-600">/</span>
        <span className="font-semibold text-sm text-slate-100 truncate max-w-[380px]">{resp?.seller?.name ?? "…"}</span>
        <span className="text-[10px] text-slate-400 px-2 py-0.5 rounded bg-slate-800">Summary graph</span>
        {resp?.generated_at && <span className="text-[10px] text-slate-500">last built: {resp.generated_at.slice(0, 16)}</span>}

        <div className="ml-auto flex items-center gap-3 text-xs text-slate-400">
          {graph && (
            <span>
              {dateList.length} days · {bullets.length} summaries · {actions.length} actions
              {" · "}{edges.filter((e) => e.kind === "resolves").length} resolves ·{" "}
              {actions.filter((a) => a.status === "open").length} open
            </span>
          )}
          <button onClick={rebuild}
            disabled={resp?.status === "generating"}
            className="px-2.5 py-1 rounded border border-slate-700 hover:border-cyan-400 hover:text-cyan-300 text-[11px] disabled:opacity-40">
            {resp?.status === "generating" ? "generating…" : "↻ Rebuild"}
          </button>
          <Link href={`/whatsapp/simulate/${sellerId}`}
            className="px-2.5 py-1 rounded border border-slate-700 text-[11px] hover:border-cyan-400 hover:text-cyan-300">
            ▷ Simulate
          </Link>
        </div>
      </header>

      <div className="flex-1 flex overflow-hidden">
        {/* Canvas — scrolls both directions when SVG grows beyond viewport */}
        <div className="flex-1 overflow-auto p-4 relative">
          {errorMsg && <p className="text-red-400 text-sm font-mono">{errorMsg}</p>}

          {resp?.status === "empty" && (
            <div className="h-full flex flex-col items-center justify-center">
              <p className="text-sm text-slate-300 mb-3">No graph built yet.</p>
              <button onClick={rebuild} className="px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-900 text-sm font-semibold">Build now</button>
            </div>
          )}
          {resp?.status === "generating" && (
            <div className="h-full flex flex-col items-center justify-center">
              <div className="w-8 h-8 border-2 border-cyan-400 border-t-transparent rounded-full animate-spin mb-4" />
              <p className="text-sm text-slate-300">Building…</p>
            </div>
          )}
          {resp?.status === "error" && (
            <div className="h-full flex flex-col items-center justify-center">
              <p className="text-sm text-red-300 mb-2">Failed</p>
              <p className="text-[11px] text-red-400 font-mono">{resp.error}</p>
            </div>
          )}

          {resp?.status === "ready" && graph && (
            <svg viewBox={`0 0 ${W} ${H}`}
                 width={W} height={H}
                 style={{ display: "block", minWidth: "100%", minHeight: "100%" }}
                 className="bg-[#0B1220] rounded-xl border border-slate-800">
              <defs>
                <marker id="resHead" viewBox="0 0 10 10" refX="9" refY="5"
                        markerWidth="6" markerHeight="6" orient="auto">
                  <path d="M 0 0 L 10 5 L 0 10 z" fill="#10B981" />
                </marker>
                <marker id="raiseHead" viewBox="0 0 10 10" refX="9" refY="5"
                        markerWidth="6" markerHeight="6" orient="auto">
                  <path d="M 0 0 L 10 5 L 0 10 z" fill="#F59E0B" />
                </marker>
              </defs>

              {/* Date column headers + vertical guide lines connecting each day's bullets
                  from top to bottom, so the visual reads "bullet #1 → #2 → #3 within a date". */}
              {dateList.map((d, i) => {
                const marginX = 60;
                const usable = W - 2 * marginX;
                const x = marginX + (dateList.length <= 1 ? usable / 2 : (i * usable) / (dateList.length - 1));
                const [year, mon, day] = d.split("-");
                return (
                  <g key={d}>
                    <line x1={x} y1={40} x2={x} y2={H - 20}
                          stroke="#1E293B" strokeWidth={1} strokeDasharray="2 4" opacity={0.5} />
                    <text x={x} y={16} textAnchor="middle" fontSize={10} fill="#94A3B8"
                          fontFamily="ui-monospace, monospace" fontWeight={600}>
                      {mon}-{day}
                    </text>
                    <text x={x} y={28} textAnchor="middle" fontSize={9} fill="#475569"
                          fontFamily="ui-monospace, monospace">
                      {year}
                    </text>
                  </g>
                );
              })}

              {/* Edges — bullet → action.  raises = amber, resolves = green */}
              {edges.map((e, i) => {
                const from = positions.get(e.from);
                const to   = positions.get(e.to);
                if (!from || !to) return null;
                const key = `${e.from}→${e.to}:${i}`;
                const isHi = highlight.edges.has(key)
                  || (hoveredEdge && hoveredEdge.from === e.from && hoveredEdge.to === e.to);
                const dim = (selected || selectedAction) && !isHi;
                const color = e.kind === "resolves" ? "#10B981" : "#F59E0B";
                const marker = e.kind === "resolves" ? "url(#resHead)" : "url(#raiseHead)";
                const mx = (from.x + to.x) / 2;
                const my = Math.min(from.y, to.y) - Math.min(120, Math.abs(from.x - to.x) * 0.25);
                return (
                  <path key={key}
                        d={`M ${from.x} ${from.y} Q ${mx} ${my} ${to.x} ${to.y}`}
                        fill="none" stroke={color}
                        strokeWidth={isHi ? 2.4 : 1.3}
                        opacity={dim ? 0.15 : (isHi ? 1 : 0.72)}
                        markerEnd={marker}
                        onMouseEnter={() => setHoveredEdge(e)}
                        onMouseLeave={() => setHoveredEdge(null)}
                        style={{ pointerEvents: "stroke", cursor: "pointer" }} />
                );
              })}

              {/* Bullet nodes (circles) */}
              {bullets.map((b) => {
                const p = positions.get(b.id);
                if (!p) return null;
                const c = typeColor(b.label);
                const isSel = selected?.id === b.id;
                const isDim = (selected || selectedAction) && !highlight.nodes.has(b.id);
                const r = nodeSize(b);
                const rowMeta = layout.bulletOrder.get(b.id);
                const row = rowMeta ? rowMeta.row + 1 : 1;
                return (
                  <g key={b.id}
                     onClick={() => { setSelectedAction(null); setSelected(isSel ? null : b); }}
                     style={{ cursor: "pointer", opacity: isDim ? 0.15 : 1 }}>
                    <circle cx={p.x} cy={p.y} r={r}
                            fill={c}
                            stroke={isSel ? "#F0F9FF" : "transparent"}
                            strokeWidth={isSel ? 3 : 0} />
                    {/* Order index on the left of every bullet — reads "row 1, row 2, …"
                        so users can see which summary came first on that day. */}
                    <text x={p.x - r - 6} y={p.y + 3} textAnchor="end"
                          fontSize={9} fill="#475569" fontFamily="ui-monospace, monospace">
                      #{row}
                    </text>
                    {isSel && (
                      <text x={p.x} y={p.y + r + 12} textAnchor="middle"
                            fontSize={10} fontWeight={600} fill="#E2E8F0">
                        {b.label.replace(/_/g, " ")}
                      </text>
                    )}
                    <title>{`${b.date} · #${row} · ${b.label}\n${b.description}`}</title>
                  </g>
                );
              })}

              {/* Action nodes — stars.  Amber = open, green = resolved. */}
              {actions.map((a) => {
                const p = positions.get(a.id);
                if (!p) return null;
                const isSel = selectedAction?.id === a.id;
                const isDim = (selected || selectedAction) && !highlight.nodes.has(a.id);
                const isResolved = a.status === "resolved";
                const fill = isResolved ? "#10B981" : "#F59E0B";
                const size = 7;
                // 5-point star vertices (outer/inner radii)
                const pts: string[] = [];
                for (let k = 0; k < 10; k++) {
                  const rad = k % 2 === 0 ? size : size * 0.45;
                  const ang = (Math.PI / 5) * k - Math.PI / 2;
                  pts.push(`${p.x + Math.cos(ang) * rad},${p.y + Math.sin(ang) * rad}`);
                }
                return (
                  <g key={a.id}
                     onClick={() => { setSelected(null); setSelectedAction(isSel ? null : a); }}
                     style={{ cursor: "pointer", opacity: isDim ? 0.15 : 1 }}>
                    {!isResolved && (
                      <polygon points={pts.join(" ")}
                               fill="none" stroke="#F59E0B"
                               strokeWidth={1.5} strokeDasharray="2 2" opacity={0.4}
                               transform={`scale(1.35) translate(${-p.x * 0.35 / 1.35}, ${-p.y * 0.35 / 1.35})`} />
                    )}
                    <polygon points={pts.join(" ")}
                             fill={fill}
                             stroke={isSel ? "#F0F9FF" : "#1E293B"}
                             strokeWidth={isSel ? 2.5 : 1} />
                    {isSel && (
                      <text x={p.x} y={p.y + size + 14} textAnchor="middle"
                            fontSize={10} fontWeight={600} fill="#E2E8F0">
                        {a.action_type.replace(/_/g, " ")}
                      </text>
                    )}
                    <title>{`${a.action_type}\n${a.description}`}</title>
                  </g>
                );
              })}
            </svg>
          )}
        </div>

        {/* Details panel */}
        <aside className="w-[340px] border-l border-slate-800 bg-[#0F172A] overflow-y-auto p-5 flex-shrink-0">
          {hoveredEdge ? (
            <div>
              <p className={`text-[10px] uppercase tracking-wide font-semibold ${
                hoveredEdge.kind === "resolves" ? "text-emerald-400" : "text-amber-400"
              }`}>{hoveredEdge.kind === "resolves" ? "Resolution edge" : "Raises edge"}</p>
              <p className="text-xs text-slate-300 mt-2">
                {hoveredEdge.kind === "resolves"
                  ? "A summary bullet on this date closed the linked action item."
                  : "This action item was created from the linked summary bullet."}
              </p>
              {hoveredEdge.reason && (
                <div className="mt-3">
                  <p className="text-[10px] text-slate-500 uppercase tracking-wide">Reason</p>
                  <p className="text-xs text-emerald-300 mt-1 whitespace-pre-wrap">{hoveredEdge.reason}</p>
                </div>
              )}
            </div>
          ) : selectedAction ? (
            <div>
              <p className={`text-[10px] uppercase tracking-wide font-semibold ${
                selectedAction.status === "resolved" ? "text-emerald-400" : "text-amber-400"
              }`}>
                ★ ACTION · {selectedAction.status}
              </p>
              <p className="text-sm font-semibold text-slate-100 mt-1">{selectedAction.action_type}</p>
              {selectedAction.reference && (
                <p className="text-[11px] text-slate-500 font-mono mt-0.5">{selectedAction.reference}</p>
              )}
              <div className="mt-3">
                <p className="text-[10px] text-slate-500 uppercase tracking-wide">Description</p>
                <p className="text-xs text-slate-300 mt-1 whitespace-pre-wrap">{selectedAction.description}</p>
              </div>
              {selectedAction.material && (
                <div className="mt-3">
                  <p className="text-[10px] text-slate-500 uppercase tracking-wide">Material</p>
                  <p className="text-xs text-slate-300 mt-1">{selectedAction.material}</p>
                </div>
              )}
              {selectedAction.since && (
                <div className="mt-3">
                  <p className="text-[10px] text-slate-500 uppercase tracking-wide">Raised on</p>
                  <p className="text-xs text-slate-300 mt-1">{selectedAction.since}</p>
                </div>
              )}
              {selectedAction.resolved_at && (
                <div className="mt-3 rounded-lg border border-emerald-800/50 bg-emerald-900/20 p-3">
                  <p className="text-[10px] text-emerald-400 uppercase tracking-wide font-semibold">
                    Resolved on {selectedAction.resolved_at}
                  </p>
                  {selectedAction.resolved_reason && (
                    <p className="text-xs text-emerald-200 mt-1 whitespace-pre-wrap">{selectedAction.resolved_reason}</p>
                  )}
                </div>
              )}
              {graph && (() => {
                const findBullet = (id: string): Bullet | null => {
                  for (const c of graph.columns) {
                    const f = c.bullets.find((b) => b.id === id);
                    if (f) return f;
                  }
                  return null;
                };
                const raise = graph.edges.find((e) => e.to === selectedAction.id && e.kind === "raises");
                const resolve = graph.edges.find((e) => e.to === selectedAction.id && e.kind === "resolves");
                const orig = raise ? findBullet(raise.from) : null;
                const res  = resolve ? findBullet(resolve.from) : null;
                return (
                  <div className="mt-4">
                    <p className="text-[10px] text-slate-500 uppercase tracking-wide">Lifecycle</p>
                    <ul className="mt-1.5 space-y-1">
                      {orig && (
                        <li className="text-[11px] text-slate-400">
                          <span className="text-amber-400">■</span>
                          <span className="ml-1">raised by ←</span>
                          <button className="ml-1 text-slate-200 hover:text-cyan-300 underline"
                            onClick={() => { setSelectedAction(null); setSelected(orig); }}>
                            {orig.date} — {orig.label.replace(/_/g, " ")}
                          </button>
                        </li>
                      )}
                      {res ? (
                        <li className="text-[11px] text-slate-400">
                          <span className="text-emerald-400">■</span>
                          <span className="ml-1">resolved by ←</span>
                          <button className="ml-1 text-slate-200 hover:text-cyan-300 underline"
                            onClick={() => { setSelectedAction(null); setSelected(res); }}>
                            {res.date} — {res.label.replace(/_/g, " ")}
                          </button>
                        </li>
                      ) : (
                        <li className="text-[11px] text-amber-400 italic">
                          — still open, no resolving summary yet —
                        </li>
                      )}
                    </ul>
                  </div>
                );
              })()}
              <button onClick={() => setSelectedAction(null)}
                className="mt-4 text-[11px] text-slate-500 hover:text-cyan-300">✕ Clear</button>
            </div>
          ) : !selected ? (
            <div className="text-center py-10 space-y-1.5">
              <p className="text-xs text-slate-500">Click any node to trace its lifecycle.</p>
              <p className="text-[10px] text-slate-600 mt-4">
                Each <span className="font-mono">date</span> is a vertical column.
                <br />Bullets within a column are ordered <b>top→bottom</b> — the top one was generated first that day.
              </p>
              <p className="text-[10px] text-slate-600 mt-3">
                <span className="text-cyan-400">●</span> Circle = summary bullet · <span className="font-mono">#N</span> label = its position in the day.
              </p>
              <p className="text-[10px] text-slate-600">
                <span className="text-amber-400">★</span> Amber star = open action · <span className="text-emerald-400">★</span> green star = resolved action.
              </p>
              <p className="text-[10px] text-slate-600">
                <span className="text-amber-400">→</span> Amber arrow = summary raises an action ·
                <span className="text-emerald-400"> →</span> green arrow = summary resolves it.
              </p>
              <p className="text-[10px] text-slate-600">
                Actions with only an amber arrow (no green) are still open.
              </p>
            </div>
          ) : (
            <div>
              <p className="text-[10px] uppercase tracking-wide text-slate-500 mb-1">Summary</p>
              <p className="text-sm font-semibold text-slate-100">
                <span className="inline-block w-2 h-2 rounded-full mr-2 align-middle"
                  style={{ background: typeColor(selected.label) }} />
                {selected.label.replace(/_/g, " ")}
              </p>
              <p className="text-[10px] text-slate-500 mt-1">{selected.date}</p>
              <div className="mt-3">
                <p className="text-[10px] text-slate-500 uppercase tracking-wide">Text</p>
                <p className="text-xs text-slate-300 mt-1 whitespace-pre-wrap">{selected.description}</p>
              </div>

              {graph && (() => {
                const raised = graph.edges.filter((e) => e.from === selected.id && e.kind === "raises");
                const resolved = graph.edges.filter((e) => e.from === selected.id && e.kind === "resolves");
                if (!raised.length && !resolved.length) return null;
                const actionById = new Map(graph.actions.map((a) => [a.id, a]));
                return (
                  <div className="mt-4">
                    <p className="text-[10px] text-slate-500 uppercase tracking-wide">
                      Actions ({raised.length} raised, {resolved.length} resolved by this)
                    </p>
                    <ul className="mt-1.5 space-y-1">
                      {raised.map((e, i) => {
                        const a = actionById.get(e.to);
                        return a && (
                          <li key={`r-${i}`} className="text-[11px] text-slate-400">
                            <span className="text-amber-400">★</span>
                            <span className="ml-1">raises →</span>
                            <button className="ml-1 text-slate-200 hover:text-cyan-300 underline"
                              onClick={() => { setSelected(null); setSelectedAction(a); }}>
                              {a.action_type} {a.status === "resolved" ? "✓" : "(open)"}
                            </button>
                          </li>
                        );
                      })}
                      {resolved.map((e, i) => {
                        const a = actionById.get(e.to);
                        return a && (
                          <li key={`v-${i}`} className="text-[11px] text-slate-400">
                            <span className="text-emerald-400">★</span>
                            <span className="ml-1">resolves →</span>
                            <button className="ml-1 text-slate-200 hover:text-cyan-300 underline"
                              onClick={() => { setSelected(null); setSelectedAction(a); }}>
                              {a.action_type}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })()}

              <button onClick={() => setSelected(null)}
                className="mt-4 text-[11px] text-slate-500 hover:text-cyan-300">✕ Clear</button>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
