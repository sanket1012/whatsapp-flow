"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";

type Kind = "person" | "org" | "concept" | "place" | "product" | "event" | "other";
type Node = { id: string; label: string; kind: Kind; description?: string };
type Edge = { from: string; to: string; label?: string };
type Graph = { nodes: Node[]; edges: Edge[]; meta?: Record<string, unknown> };

const KIND_COLOR: Record<Kind, string> = {
  person: "#3b82f6", org: "#22c55e", concept: "#a855f7",
  place: "#f97316", product: "#ec4899", event: "#ef4444", other: "#6b7280",
};
const KIND_ORDER: Kind[] = ["person", "org", "concept", "place", "product", "event", "other"];

type P = { x: number; y: number; vx: number; vy: number };

export default function Graph2Page() {
  const params = useParams<{ id: string }>();
  const sellerId = params.id;

  const [status, setStatus] = useState("loading");
  const [graph, setGraph] = useState<Graph | null>(null);
  const [sellerName, setSellerName] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [hiddenKinds, setHiddenKinds] = useState<Set<Kind>>(new Set());

  const load = async () => {
    const r = await fetch(`/api/graph2?seller=${sellerId}`);
    const j = await r.json();
    if (!r.ok) { setErr(j.error || "failed"); return; }
    setSellerName(j.seller?.name || "");
    setStatus(j.status); setErr(j.error);
    if (j.graph) setGraph(j.graph);
  };
  useEffect(() => { load(); }, [sellerId]);
  useEffect(() => {
    if (status !== "generating") return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [status]);
  const rebuild = async () => {
    setStatus("generating"); setErr(null);
    await fetch(`/api/graph2?seller=${sellerId}`, { method: "POST" });
    load();
  };
  const toggleKind = (k: Kind) =>
    setHiddenKinds((h) => { const n = new Set(h); n.has(k) ? n.delete(k) : n.add(k); return n; });

  return (
    <div className="h-screen flex flex-col bg-[#F6F6F6] overflow-hidden">
      <header className="bg-white border-b border-[#EAECF0]">
        <div className="px-5 h-[66px] flex items-center justify-between">
          <div className="flex items-center gap-3 min-w-0">
            <Link href="/whatsapp" className="text-[#667085] hover:text-[#344054] text-sm transition-colors">← Dashboard</Link>
            <span className="text-[#EAECF0]">/</span>
            <Link href={`/whatsapp/seller/${sellerId}`} className="text-[#667085] hover:text-[#344054] text-sm transition-colors truncate max-w-[240px]">
              {sellerName || `seller ${sellerId}`}
            </Link>
            <span className="text-[#EAECF0]">/</span>
            <h1 className="text-base font-semibold text-[#101828]">Graph</h1>
          </div>
          <div className="flex items-center gap-3">
            {graph && (
              <span className="text-xs text-[#667085] hidden sm:block">
                {graph.nodes.length} nodes · {graph.edges.length} edges
              </span>
            )}
            <button onClick={rebuild} disabled={status === "generating"}
              className="text-sm font-medium border border-[#D0D5DD] text-[#344054] hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed px-3 py-1.5 rounded-lg transition-colors">
              {status === "generating" ? "Building…" : "↻ Rebuild"}
            </button>
          </div>
        </div>
      </header>

      <div style={{ flex: 1, position: "relative", minHeight: 0 }}>
        {/* Floating filter chips over the canvas */}
        {graph && (
          <div className="absolute top-3 left-3 z-10 flex gap-1.5 flex-wrap items-center bg-white/85 backdrop-blur-sm border border-[#EAECF0] rounded-lg px-2 py-1.5 shadow-sm">
            {KIND_ORDER.map((k) => {
              const active = !hiddenKinds.has(k);
              return (
                <button
                  key={k}
                  onClick={() => toggleKind(k)}
                  title={active ? `Hide ${k}` : `Show ${k}`}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium border transition-colors cursor-pointer select-none ${
                    active
                      ? "bg-white border-[#D0D5DD] text-[#344054] hover:bg-[#F9FAFB] hover:border-[#98A2B3]"
                      : "bg-[#F2F4F7] border-[#EAECF0] text-[#98A2B3] hover:bg-[#EAECF0] line-through"
                  }`}
                >
                  <span className="w-2 h-2 rounded-full" style={{ background: active ? KIND_COLOR[k] : "#D0D5DD" }} />
                  {k}
                </button>
              );
            })}
          </div>
        )}
        {err && <div style={{ position: "absolute", top: 12, left: 12, color: "#dc2626", fontSize: 13, background: "#fff", padding: "6px 10px", borderRadius: 6, border: "1px solid #fecaca" }}>{err}</div>}
        {status === "empty" && !graph && (
          <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "#6b7280" }}>
            No graph yet. Click <b style={{ margin: "0 4px" }}>Rebuild</b> to extract entities from messages.
          </div>
        )}
        {status === "generating" && !graph && (
          <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "#6b7280", fontSize: 13 }}>
            Extracting entities with Gemini…
          </div>
        )}
        {graph && <GraphCanvas nodes={graph.nodes} edges={graph.edges} hiddenKinds={hiddenKinds} />}
      </div>
    </div>
  );
}

function GraphCanvas({ nodes, edges, hiddenKinds }:
  { nodes: Node[]; edges: Edge[]; hiddenKinds: Set<Kind> }) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const posRef = useRef<Map<string, P>>(new Map());
  const viewRef = useRef({ panX: 0, panY: 0, zoom: 1, w: 0, h: 0 });
  const draggingNodeRef = useRef<string | null>(null);
  const panningRef = useRef<{ sx: number; sy: number; px: number; py: number } | null>(null);
  const hoverRef = useRef<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [, setForce] = useState(0);

  const visibleIds = useMemo(
    () => new Set(nodes.filter((n) => !hiddenKinds.has(n.kind)).map((n) => n.id)),
    [nodes, hiddenKinds]
  );
  const neighbors = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const e of edges) {
      if (!m.has(e.from)) m.set(e.from, new Set());
      if (!m.has(e.to)) m.set(e.to, new Set());
      m.get(e.from)!.add(e.to); m.get(e.to)!.add(e.from);
    }
    return m;
  }, [edges]);
  const nodesById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  // ── Init positions once per node set (fit into current canvas size) ────
  useEffect(() => {
    const wrap = wrapRef.current; if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    viewRef.current.w = rect.width;
    viewRef.current.h = rect.height;
    const cx = rect.width / 2, cy = rect.height / 2;
    const R = Math.min(cx, cy) * 0.6;
    const pos = new Map<string, P>();
    nodes.forEach((n, i) => {
      const a = (i / (nodes.length || 1)) * Math.PI * 2;
      pos.set(n.id, {
        x: cx + Math.cos(a) * R * (0.5 + 0.5 * Math.random()),
        y: cy + Math.sin(a) * R * (0.5 + 0.5 * Math.random()),
        vx: 0, vy: 0,
      });
    });
    posRef.current = pos;
  }, [nodes]);

  // ── Physics ────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!nodes.length) return;
    let raf = 0, running = true;
    const REP = 5000, SPRING_K = 0.018, SPRING_LEN = 160, DAMP = 0.86, CENTER_K = 0.004;
    const step = () => {
      if (!running) return;
      const pos = posRef.current;
      const cx = viewRef.current.w / 2, cy = viewRef.current.h / 2;
      const forces = new Map<string, [number, number]>();
      for (const n of nodes) forces.set(n.id, [0, 0]);
      for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
        const a = pos.get(nodes[i].id), b = pos.get(nodes[j].id); if (!a || !b) continue;
        let dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy; if (d2 < 1) d2 = 1;
        const d = Math.sqrt(d2), f = REP / d2;
        const fx = (dx / d) * f, fy = (dy / d) * f;
        forces.get(nodes[i].id)![0] += fx; forces.get(nodes[i].id)![1] += fy;
        forces.get(nodes[j].id)![0] -= fx; forces.get(nodes[j].id)![1] -= fy;
      }
      for (const e of edges) {
        const a = pos.get(e.from), b = pos.get(e.to); if (!a || !b) continue;
        const dx = b.x - a.x, dy = b.y - a.y, d = Math.sqrt(dx * dx + dy * dy) || 1;
        const f = SPRING_K * (d - SPRING_LEN);
        const fx = (dx / d) * f, fy = (dy / d) * f;
        forces.get(e.from)![0] += fx; forces.get(e.from)![1] += fy;
        forces.get(e.to)![0] -= fx; forces.get(e.to)![1] -= fy;
      }
      for (const n of nodes) {
        const p = pos.get(n.id)!, f = forces.get(n.id)!;
        f[0] += (cx - p.x) * CENTER_K; f[1] += (cy - p.y) * CENTER_K;
        if (draggingNodeRef.current === n.id) continue;
        p.vx = (p.vx + f[0]) * DAMP; p.vy = (p.vy + f[1]) * DAMP;
        p.x += p.vx; p.y += p.vy;
      }
      draw();
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => { running = false; cancelAnimationFrame(raf); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes, edges, visibleIds, selected]);

  // ── Resize canvas to container ─────────────────────────────────────────
  useEffect(() => {
    const wrap = wrapRef.current, canvas = canvasRef.current; if (!wrap || !canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const resize = () => {
      const rect = wrap.getBoundingClientRect();
      viewRef.current.w = rect.width;
      viewRef.current.h = rect.height;
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
      canvas.style.width = rect.width + "px";
      canvas.style.height = rect.height + "px";
      const ctx = canvas.getContext("2d");
      if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Draw ───────────────────────────────────────────────────────────────
  const draw = useCallback(() => {
    const canvas = canvasRef.current; if (!canvas) return;
    const ctx = canvas.getContext("2d"); if (!ctx) return;
    const { w, h, panX, panY, zoom } = viewRef.current;
    ctx.save();
    ctx.clearRect(0, 0, w, h);

    // subtle grid
    ctx.fillStyle = "#f9fafb"; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = "#eef2f7"; ctx.lineWidth = 1;
    const gridStep = 40 * zoom;
    const ox = ((panX % gridStep) + gridStep) % gridStep;
    const oy = ((panY % gridStep) + gridStep) % gridStep;
    ctx.beginPath();
    for (let x = ox; x < w; x += gridStep) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
    for (let y = oy; y < h; y += gridStep) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
    ctx.stroke();

    ctx.translate(panX, panY);
    ctx.scale(zoom, zoom);

    const pos = posRef.current;
    const sel = selected;
    const hov = hoverRef.current;
    const selNeighbors = sel ? neighbors.get(sel) : null;

    // edges
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      if (!visibleIds.has(e.from) || !visibleIds.has(e.to)) continue;
      const a = pos.get(e.from), b = pos.get(e.to); if (!a || !b) continue;
      const hi = sel && (sel === e.from || sel === e.to);
      const dim = sel && !hi;
      ctx.strokeStyle = hi ? "#111827" : "#cbd5e1";
      ctx.globalAlpha = dim ? 0.15 : (hi ? 1 : 0.55);
      ctx.lineWidth = (hi ? 1.6 : 1) / zoom;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      if (hi && e.label) {
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        ctx.globalAlpha = 1;
        ctx.font = `${11 / zoom}px system-ui`;
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        const tw = ctx.measureText(e.label).width;
        ctx.fillStyle = "#fff";
        ctx.fillRect(mx - tw / 2 - 3 / zoom, my - 7 / zoom, tw + 6 / zoom, 14 / zoom);
        ctx.fillStyle = "#111827";
        ctx.fillText(e.label, mx, my);
      }
    }
    ctx.globalAlpha = 1;

    // nodes
    for (const n of nodes) {
      if (!visibleIds.has(n.id)) continue;
      const p = pos.get(n.id); if (!p) continue;
      const isSel = sel === n.id;
      const isHov = hov === n.id;
      const dim = sel && !isSel && !(selNeighbors?.has(n.id));
      const r = (8 + Math.min(12, (neighbors.get(n.id)?.size ?? 0))) / zoom * zoom;
      ctx.globalAlpha = dim ? 0.25 : 1;
      ctx.fillStyle = KIND_COLOR[n.kind] || "#6b7280";
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = isSel ? "#111827" : "#ffffff";
      ctx.lineWidth = (isSel ? 3 : isHov ? 2.5 : 1.8) / zoom;
      ctx.stroke();

      // labels — only draw when zoomed in enough OR selected/hovered
      if (zoom > 0.65 || isSel || isHov) {
        ctx.font = `${(isSel || isHov ? 12 : 11) / zoom}px system-ui`;
        ctx.textAlign = "center"; ctx.textBaseline = "top";
        const label = n.label.length > 30 ? n.label.slice(0, 28) + "…" : n.label;
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = "rgba(255,255,255,0.85)";
        ctx.fillRect(p.x - tw / 2 - 3 / zoom, p.y + r + 2 / zoom, tw + 6 / zoom, 14 / zoom);
        ctx.fillStyle = "#111827";
        ctx.fillText(label, p.x, p.y + r + 3 / zoom);
      }
    }
    ctx.globalAlpha = 1;
    ctx.restore();
  }, [nodes, edges, visibleIds, neighbors, selected]);

  useEffect(() => { draw(); }, [draw]);

  // ── Coord helpers ──────────────────────────────────────────────────────
  const toWorld = (clientX: number, clientY: number) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = clientX - rect.left, sy = clientY - rect.top;
    const { panX, panY, zoom } = viewRef.current;
    return { x: (sx - panX) / zoom, y: (sy - panY) / zoom, sx, sy };
  };
  const hitNode = (x: number, y: number) => {
    // check in reverse so top-drawn wins
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      if (!visibleIds.has(n.id)) continue;
      const p = posRef.current.get(n.id); if (!p) continue;
      const r = 8 + Math.min(12, (neighbors.get(n.id)?.size ?? 0));
      const dx = x - p.x, dy = y - p.y;
      if (dx * dx + dy * dy <= r * r) return n.id;
    }
    return null;
  };

  // ── Mouse handlers ─────────────────────────────────────────────────────
  const onWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const rect = canvasRef.current!.getBoundingClientRect();
    const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
    let dx = e.deltaX, dy = e.deltaY;
    if (e.deltaMode === 1) { dx *= 16; dy *= 16; }
    else if (e.deltaMode === 2) { dx *= 100; dy *= 100; }
    const v = viewRef.current;

    // Pinch-zoom (trackpad) fires wheel + ctrlKey=true. Cmd/Ctrl+wheel also
    // means "zoom" by convention. Everything else = pan.
    if (e.ctrlKey || e.metaKey) {
      let factor = Math.exp(-dy * 0.01);
      factor = Math.max(0.7, Math.min(1.42, factor));
      const newZoom = Math.max(0.2, Math.min(4, v.zoom * factor));
      if (newZoom === v.zoom) return;
      v.panX = sx - (sx - v.panX) * (newZoom / v.zoom);
      v.panY = sy - (sy - v.panY) * (newZoom / v.zoom);
      v.zoom = newZoom;
    } else {
      // Two-finger trackpad scroll → pan. Shift+wheel on a mouse also pans.
      v.panX -= (e.shiftKey && !dx ? dy : dx);
      v.panY -= (e.shiftKey && !dx ? 0 : dy);
    }
    draw();
  };
  const onMouseDown = (e: React.MouseEvent) => {
    const { x, y, sx, sy } = toWorld(e.clientX, e.clientY);
    const hit = hitNode(x, y);
    if (hit) {
      draggingNodeRef.current = hit;
      const move = (ev: MouseEvent) => {
        const { x: nx, y: ny } = toWorld(ev.clientX, ev.clientY);
        const p = posRef.current.get(hit); if (p) { p.x = nx; p.y = ny; p.vx = 0; p.vy = 0; }
      };
      const up = () => {
        draggingNodeRef.current = null;
        window.removeEventListener("mousemove", move);
        window.removeEventListener("mouseup", up);
      };
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", up);
    } else {
      panningRef.current = { sx, sy, px: viewRef.current.panX, py: viewRef.current.panY };
      const move = (ev: MouseEvent) => {
        const rect = canvasRef.current!.getBoundingClientRect();
        const nsx = ev.clientX - rect.left, nsy = ev.clientY - rect.top;
        viewRef.current.panX = panningRef.current!.px + (nsx - panningRef.current!.sx);
        viewRef.current.panY = panningRef.current!.py + (nsy - panningRef.current!.sy);
        draw();
      };
      const up = () => {
        panningRef.current = null;
        window.removeEventListener("mousemove", move);
        window.removeEventListener("mouseup", up);
        setForce((t) => t + 1);
      };
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", up);
    }
  };
  const onMouseMove = (e: React.MouseEvent) => {
    const { x, y } = toWorld(e.clientX, e.clientY);
    const hit = hitNode(x, y);
    if (hit !== hoverRef.current) {
      hoverRef.current = hit;
      const canvas = canvasRef.current;
      if (canvas) canvas.style.cursor = hit ? "grab" : (panningRef.current ? "grabbing" : "grab");
    }
  };
  const onClick = (e: React.MouseEvent) => {
    const { x, y } = toWorld(e.clientX, e.clientY);
    const hit = hitNode(x, y);
    setSelected((cur) => (hit ? (cur === hit ? null : hit) : null));
  };
  const reset = () => {
    const v = viewRef.current;
    v.panX = 0; v.panY = 0; v.zoom = 1;
    draw();
    setForce((t) => t + 1);
  };
  const zoomBy = (f: number) => {
    const v = viewRef.current;
    const cx = v.w / 2, cy = v.h / 2;
    const newZoom = Math.max(0.2, Math.min(4, v.zoom * f));
    v.panX = cx - (cx - v.panX) * (newZoom / v.zoom);
    v.panY = cy - (cy - v.panY) * (newZoom / v.zoom);
    v.zoom = newZoom;
    draw();
    setForce((t) => t + 1);
  };

  return (
    <div style={{ position: "absolute", inset: 0, background: "#fff", overflow: "hidden" }}>
      <div ref={wrapRef} style={{ width: "100%", height: "100%", position: "relative" }}>
        <canvas
          ref={canvasRef}
          onWheel={onWheel}
          onMouseDown={onMouseDown}
          onMouseMove={onMouseMove}
          onClick={onClick}
          style={{ display: "block", cursor: "grab" }}
        />

        {/* Floating overlay controls */}
        <div style={{
          position: "absolute", top: 12, right: 12, display: "flex", flexDirection: "column",
          gap: 4, background: "#fff", border: "1px solid #e5e7eb", borderRadius: 8,
          padding: 4, boxShadow: "0 1px 2px rgba(0,0,0,0.06)",
        }}>
          <button title="Zoom in" style={iconBtn} onClick={() => zoomBy(1.25)}>+</button>
          <button title="Zoom out" style={iconBtn} onClick={() => zoomBy(1 / 1.25)}>−</button>
          <button title="Reset view" style={{ ...iconBtn, fontSize: 12 }} onClick={reset}>⟳</button>
        </div>
        <div style={{
          position: "absolute", left: 12, bottom: 12, fontSize: 11, color: "#6b7280",
          background: "rgba(255,255,255,0.85)", padding: "4px 8px", borderRadius: 6,
        }}>
          two-finger scroll to pan · pinch (or ⌘/Ctrl-scroll) to zoom · drag a node to move it
        </div>

        {/* Selection info card */}
        {selected && (() => {
          const n = nodesById.get(selected); if (!n) return null;
          const linked = edges.filter((e) => e.from === selected || e.to === selected);
          return (
            <div style={{
              position: "absolute", top: 60, left: 12, width: 320,
              background: "#fff", border: "1px solid #e5e7eb", borderRadius: 10,
              boxShadow: "0 6px 20px rgba(0,0,0,0.08)", padding: 14, fontSize: 13,
              maxHeight: "60vh", overflow: "auto",
            }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ width: 12, height: 12, borderRadius: "50%", background: KIND_COLOR[n.kind] }} />
                <b style={{ fontSize: 15, color: "#111827" }}>{n.label}</b>
                <span style={{ marginLeft: "auto", fontSize: 10, color: "#6b7280",
                               background: "#f3f4f6", padding: "2px 6px", borderRadius: 999 }}>{n.kind}</span>
              </div>
              {n.description && (
                <div style={{ marginTop: 8, color: "#374151", lineHeight: 1.4, fontSize: 12 }}>
                  {n.description}
                </div>
              )}
              <div style={{ marginTop: 12, fontWeight: 600, fontSize: 11, color: "#6b7280", textTransform: "uppercase", letterSpacing: 0.4 }}>
                Relationships ({linked.length})
              </div>
              <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 4 }}>
                {linked.map((e, i) => {
                  const otherId = e.from === selected ? e.to : e.from;
                  const other = nodesById.get(otherId);
                  const dir = e.from === selected ? "→" : "←";
                  return (
                    <button key={i}
                      onClick={() => other && setSelected(other.id)}
                      style={{
                        textAlign: "left", padding: "6px 8px", background: "#f9fafb",
                        border: "1px solid #f3f4f6", borderRadius: 6, cursor: "pointer",
                        fontSize: 12, color: "#111827",
                      }}>
                      <span style={{ color: "#6b7280" }}>{dir} {e.label || "linked"}</span>{" "}
                      <b>{other?.label || otherId}</b>
                    </button>
                  );
                })}
              </div>
              <button onClick={() => setSelected(null)}
                      style={{ ...ghostBtn, marginTop: 12, fontSize: 12, padding: "5px 10px" }}>
                Close
              </button>
            </div>
          );
        })()}
      </div>
    </div>
  );
}

const ghostBtn: React.CSSProperties = {
  background: "#fff", color: "#374151", border: "1px solid #e5e7eb",
  padding: "6px 12px", borderRadius: 8, cursor: "pointer", fontSize: 13,
};
const iconBtn: React.CSSProperties = {
  background: "#fff", color: "#374151", border: "none",
  width: 28, height: 28, borderRadius: 6, cursor: "pointer", fontSize: 16,
  display: "flex", alignItems: "center", justifyContent: "center",
};
