"use client";
import { useState, useEffect, useRef, useCallback } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import ProgressBar from "../../components/ProgressBar";
import LinkedBusiness from "../../components/LinkedBusiness";
import { Progress } from "@/lib/types";

type AppState = "idle" | "uploading" | "running" | "done" | "error";
type MemberRole = "seller" | "executive" | "other";
interface Member { name: string; role: MemberRole; }

export default function SellerProcess() {
  const { id } = useParams<{ id: string }>();
  const [sellerName, setSellerName] = useState<string>(id);
  const [appState, setAppState] = useState<AppState>("idle");
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [hasResults, setHasResults] = useState(false);
  const [checking, setChecking] = useState(true); // true while fetching initial status
  const [inputDir, setInputDir] = useState<string>("");
  const [savedInputDir, setSavedInputDir] = useState<string>("");
  const [savingDir, setSavingDir] = useState(false);
  const [isLive, setIsLive] = useState(false);
  const [members, setMembers] = useState<Member[]>([]);
  const [membersLoaded, setMembersLoaded] = useState(false);
  const [savingMembers, setSavingMembers] = useState(false);
  const [membersSaved, setMembersSaved] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const startPolling = useCallback(() => {
    if (pollRef.current) return;
    pollRef.current = setInterval(async () => {
      try {
        const p: Progress = await fetch(`/whatsapp/api/run?seller=${id}`).then((r) => r.json());
        setProgress(p);
        if (p.status === "completed") {
          setHasResults(true);
          // Keep polling until transaction builder also finishes
          if ((p as Record<string,unknown>).txn_status === "completed" || (p as Record<string,unknown>).txn_status === undefined) {
            clearInterval(pollRef.current!); pollRef.current = null;
            setAppState("done");
          } else {
            setAppState("done"); // classification done, txn still running — show transitional UI
          }
        } else if (p.status === "error") {
          clearInterval(pollRef.current!); pollRef.current = null;
          setError(p.error ?? "Agent failed"); setAppState("error");
        }
      } catch { /* ignore */ }
    }, 2000);
  }, [id]);

  // Load seller name, input_dir, and sync status on every mount
  useEffect(() => {
    fetch("/whatsapp/api/sellers").then((r) => r.json()).then((sellers) => {
      const s = sellers.find((x: { id: number; name: string; input_dir?: string; source?: string }) => String(x.id) === id);
      if (s) {
        setSellerName(s.name);
        if (s.source === "live") setIsLive(true);
        if (s.input_dir) { setInputDir(s.input_dir); setSavedInputDir(s.input_dir); }
      }
    }).catch(() => {});

    fetch(`/whatsapp/api/results?seller=${id}`).then((r) => r.ok ? r.json() : null)
      .then((d) => { if (d?.metadata) setHasResults(true); }).catch(() => {});

    fetchMembers();

    fetch(`/whatsapp/api/run?seller=${id}`).then((r) => r.json())
      .then((p: Progress) => {
        setProgress(p);
        if (p.status === "running") {
          setAppState("running"); startPolling();
        } else if (p.status === "completed") {
          setHasResults(true); setAppState("done");
          if ((p as Record<string,unknown>).txn_status === "running") startPolling();
        } else if (p.status === "error") {
          setError(p.error ?? "Agent failed"); setAppState("error");
        }
      })
      .catch(() => {})
      .finally(() => setChecking(false));

    // Cleanup interval on unmount
    return () => { if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; } };
  }, [id, startPolling]);

  const fetchMembers = useCallback(async () => {
    try {
      const res = await fetch(`/whatsapp/api/members?seller=${id}`);
      if (res.ok) {
        const d = await res.json();
        setMembers(d.members ?? []);
        setMembersLoaded(true);
      }
    } catch { /* ignore */ }
  }, [id]);

  async function handleUpload(file: File) {
    setUploadedFile(file); setAppState("uploading"); setError(null);
    const form = new FormData(); form.append("file", file);
    const res = await fetch(`/whatsapp/api/upload?seller=${id}`, { method: "POST", body: form });
    if (!res.ok) { setError((await res.json()).error ?? "Upload failed"); setAppState("error"); }
    else { setAppState("idle"); await fetchMembers(); }
  }

  async function handleRun(resume = false) {
    setError(null);
    const res = await fetch(`/whatsapp/api/run?seller=${id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resume }),
    });
    if (!res.ok) { setError((await res.json()).error ?? "Failed to start"); setAppState("error"); return; }
    setAppState("running");
    setProgress({ status: "running", phase: "parsing", total_messages: 0, total_batches: 0,
                  completed_batches: 0, classified_messages: 0, ocr_total: 0, ocr_done: 0,
                  error: null, current_batch_preview: [] });
    startPolling();
  }

  async function handleStop() {
    await fetch(`/whatsapp/api/run?seller=${id}`, { method: "DELETE" });
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
    setAppState("idle");
  }

  async function handleSaveInputDir() {
    setSavingDir(true);
    try {
      await fetch(`/whatsapp/api/sellers?id=${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input_dir: inputDir.trim() }),
      });
      setSavedInputDir(inputDir.trim());
      await fetchMembers();
    } finally { setSavingDir(false); }
  }

  async function handleSaveMembers() {
    setSavingMembers(true);
    try {
      await fetch(`/whatsapp/api/members?seller=${id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ members }),
      });
      setMembersSaved(true);
    } finally { setSavingMembers(false); }
  }

  function setMemberRole(name: string, role: MemberRole) {
    setMembers((prev) => prev.map((m) => m.name === name ? { ...m, role } : m));
    setMembersSaved(false);
  }

  const isRunning = appState === "running";
  const isDone = appState === "done";
  const isChecking = checking && appState === "idle";

  // Live seller: show only member labelling + link to dashboard
  if (isLive) {
    return (
      <div className="min-h-screen bg-[#F6F6F6]">
        <header className="bg-white border-b border-[#EAECF0]">
          <div className="max-w-6xl mx-auto px-5 h-[66px] flex items-center justify-between">
            <div className="flex items-center gap-3">
              <Link href="/" className="text-[#667085] hover:text-[#344054] text-sm transition-colors">← Dashboard</Link>
              <span className="text-[#EAECF0]">/</span>
              <div>
                <h1 className="text-base font-semibold text-[#101828] leading-tight">{sellerName}</h1>
                <p className="text-xs text-[#667085]">Member Roles</p>
              </div>
            </div>
            <Link href={`/whatsapp/seller/${id}/dashboard`}
              className="flex items-center gap-2 bg-[#004EEB] hover:bg-[#155EEF] text-white text-sm font-semibold px-4 py-2 rounded-lg transition-colors">
              Dashboard →
            </Link>
          </div>
        </header>
        <div className="max-w-6xl mx-auto px-5 py-8">
          <LinkedBusiness channelId={id} defaultType="seller" />
          <div className="bg-white rounded-xl shadow-[0px_1px_2px_0px_rgba(16,24,40,0.05)] border border-[#EAECF0] p-8">
            <h2 className="text-sm font-semibold text-[#475467] uppercase tracking-widest mb-6">Label Chat Members</h2>
            <p className="text-xs text-[#667085] mb-5">
              Assign roles so the AI can classify messages accurately. Names are read from messages received so far.
            </p>
            {!membersLoaded && (
              <p className="text-sm text-[#667085]">Loading members…</p>
            )}
            {membersLoaded && members.length === 0 && (
              <div className="bg-[#F9FAFB] rounded-xl border border-dashed border-[#EAECF0] p-6 text-center text-[#667085] text-sm">
                Could not load members. Make sure the agent is running and connected.
              </div>
            )}
            {membersLoaded && members.length > 0 && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-4">
                  {members.map((m) => (
                    <div key={m.name} className="flex items-center gap-2 bg-[#F9FAFB] rounded-lg px-3 py-2">
                      <span className="text-sm text-[#344054] font-medium flex-1 truncate" title={m.name}>{m.name}</span>
                      <div className="flex gap-1 shrink-0">
                        {(["seller", "executive", "other"] as MemberRole[]).map((role) => (
                          <button
                            key={role}
                            onClick={() => setMemberRole(m.name, role)}
                            className={`text-[10px] px-2 py-1 rounded font-semibold transition-colors border ${
                              m.role === role
                                ? role === "seller"    ? "bg-emerald-600 text-white border-emerald-600"
                                : role === "executive" ? "bg-[#004EEB] text-white border-[#004EEB]"
                                                      : "bg-gray-500 text-white border-gray-500"
                                : "bg-white text-[#98A2B3] border-[#D0D5DD] hover:border-[#667085]"
                            }`}
                          >
                            {role === "seller" ? "Seller" : role === "executive" ? "Acme Corp" : "Other"}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="flex items-center gap-3">
                  <button
                    onClick={handleSaveMembers}
                    disabled={savingMembers}
                    className="bg-[#004EEB] hover:bg-[#155EEF] disabled:opacity-50 text-white font-semibold px-4 py-2 rounded-lg text-xs transition-colors"
                  >
                    {savingMembers ? "Saving…" : "Save Labels"}
                  </button>
                  {membersSaved && <span className="text-xs text-emerald-600">✓ Saved</span>}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F6F6F6]">
      {/* Header */}
      <header className="bg-white border-b border-[#EAECF0]">
        <div className="max-w-6xl mx-auto px-5 h-[66px] flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Link href="/" className="text-[#667085] hover:text-[#344054] text-sm transition-colors">← Dashboard</Link>
            <span className="text-[#EAECF0]">/</span>
            <div>
              <h1 className="text-base font-semibold text-[#101828] leading-tight">{sellerName}</h1>
              <p className="text-xs text-[#667085]">Processing</p>
            </div>
          </div>
          <Link href={`/whatsapp/seller/${id}/dashboard`}
            className="flex items-center gap-2 bg-[#004EEB] hover:bg-[#155EEF] text-white text-sm font-semibold px-4 py-2 rounded-lg transition-colors">
            Dashboard →
          </Link>
        </div>
      </header>

      <div className="max-w-6xl mx-auto px-5 py-8">

        {/* Completion banner */}
        {isDone && (() => {
          const txnStatus = (progress as unknown as Record<string,string>)?.txn_status;
          const txnBuilding = txnStatus === "running";
          const txnDone = txnStatus === "completed" || !txnStatus;
          return txnBuilding ? (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-5 mb-6 flex items-center gap-4">
              <span className="text-2xl animate-pulse">⚙️</span>
              <div>
                <p className="text-amber-800 font-semibold">Building transactions…</p>
                <p className="text-amber-600 text-sm mt-0.5">Classification done. Transaction builder is grouping messages into deals.</p>
              </div>
            </div>
          ) : (
            <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-5 mb-6 flex items-center justify-between">
              <div>
                <p className="text-emerald-800 font-semibold">{txnDone ? "Transactions built!" : "Categorization complete!"}</p>
                <p className="text-emerald-600 text-sm mt-0.5">Open the dashboard to explore results and transactions.</p>
              </div>
              <Link href={`/whatsapp/seller/${id}/dashboard`}
                className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold px-5 py-2.5 rounded-lg text-sm transition-colors whitespace-nowrap">
                View Dashboard →
              </Link>
            </div>
          );
        })()}

        {/* Main card */}
        <div className="bg-white rounded-xl shadow-[0px_1px_2px_0px_rgba(16,24,40,0.05)] border border-[#EAECF0] p-8">
          <h2 className="text-sm font-semibold text-[#475467] uppercase tracking-widest mb-8">
            Agent Setup &amp; Processing
          </h2>

          <div className="space-y-6">

            {/* Step 1: Chat Input */}
            <div className="border border-[#EAECF0] rounded-xl p-5">
              <p className="text-xs font-bold text-[#475467] uppercase tracking-widest mb-4">
                Step 1 · Chat Input
                {(savedInputDir || uploadedFile) && <span className="ml-2 text-emerald-500">✓</span>}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                {/* Option A */}
                <div>
                  <p className="text-xs font-medium text-[#475467] mb-1">Option A — Exported folder (with attachments)</p>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={inputDir}
                      onChange={(e) => setInputDir(e.target.value)}
                      placeholder="/path/to/WhatsApp Export folder"
                      className="flex-1 border border-[#D0D5DD] rounded-lg px-3 py-2 text-sm text-[#101828] placeholder:text-[#98A2B3] focus:outline-none focus:ring-2 focus:ring-[#004EEB]/30 font-mono"
                    />
                    <button
                      onClick={handleSaveInputDir}
                      disabled={savingDir || inputDir.trim() === savedInputDir}
                      className="shrink-0 px-3 py-2 rounded-lg text-xs font-semibold bg-[#004EEB] text-white hover:bg-[#155EEF] disabled:opacity-40 transition-colors"
                    >
                      {savingDir ? "…" : savedInputDir && inputDir.trim() === savedInputDir ? "✓ Saved" : "Save"}
                    </button>
                  </div>
                  {savedInputDir && (
                    <p className="text-xs text-emerald-600 mt-1">✓ Using folder: <span className="font-mono">{savedInputDir}</span></p>
                  )}
                  <p className="text-xs text-[#667085] mt-1">
                    Folder must contain <code className="bg-gray-100 px-1 rounded">_chat.txt</code> + attachments.
                  </p>
                </div>
                {/* Option B */}
                <div>
                  <p className="text-xs font-medium text-[#475467] mb-1">Option B — Upload <code className="bg-gray-100 px-0.5 rounded">_chat.txt</code> only</p>
                  <div
                    className="border-2 border-dashed border-[#EAECF0] rounded-xl p-5 text-center hover:border-[#B2DDFF] cursor-pointer transition-colors"
                    onClick={() => document.getElementById("file-input")?.click()}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) handleUpload(f); }}
                  >
                    <input id="file-input" type="file" accept=".txt" className="hidden"
                      onChange={(e) => { const f = e.target.files?.[0]; if (f) handleUpload(f); }} />
                    <div className="text-2xl mb-1">💬</div>
                    {uploadedFile
                      ? <p className="text-xs text-emerald-600 font-semibold">✓ {uploadedFile.name}</p>
                      : <p className="text-xs text-[#667085]">Drop or click to upload</p>}
                  </div>
                </div>
              </div>
            </div>

            {/* Step 2: Label Members — unlocks after Step 1 */}
            {(savedInputDir || uploadedFile) && membersLoaded && members.length > 0 && (
              <div className="border border-[#EAECF0] rounded-xl p-5">
                <p className="text-xs font-bold text-[#475467] uppercase tracking-widest mb-4">
                  Step 2 · Label Chat Members
                  {membersSaved && <span className="ml-2 text-emerald-500">✓</span>}
                </p>
                <p className="text-xs text-[#667085] mb-3">
                  Tell the AI who each person is so it can classify messages and build transactions more accurately.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-4">
                  {members.map((m) => (
                    <div key={m.name} className="flex items-center gap-2 bg-[#F9FAFB] rounded-lg px-3 py-2">
                      <span className="text-sm text-[#344054] font-medium flex-1 truncate" title={m.name}>{m.name}</span>
                      <div className="flex gap-1 shrink-0">
                        {(["seller", "executive", "other"] as MemberRole[]).map((role) => (
                          <button
                            key={role}
                            onClick={() => setMemberRole(m.name, role)}
                            className={`text-[10px] px-2 py-1 rounded font-semibold transition-colors border ${
                              m.role === role
                                ? role === "seller"    ? "bg-emerald-600 text-white border-emerald-600"
                                : role === "executive" ? "bg-[#004EEB] text-white border-[#004EEB]"
                                                      : "bg-gray-500 text-white border-gray-500"
                                : "bg-white text-[#98A2B3] border-[#D0D5DD] hover:border-[#667085]"
                            }`}
                          >
                            {role === "seller" ? "Seller" : role === "executive" ? "Acme Corp" : "Other"}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="flex items-center gap-3">
                  <button
                    onClick={handleSaveMembers}
                    disabled={savingMembers}
                    className="bg-[#004EEB] hover:bg-[#155EEF] disabled:opacity-50 text-white font-semibold px-4 py-2 rounded-lg text-xs transition-colors"
                  >
                    {savingMembers ? "Saving…" : "Save Labels"}
                  </button>
                  {membersSaved && <span className="text-xs text-emerald-600">✓ Saved — agent will use these roles</span>}
                </div>
              </div>
            )}

            {/* Step 3: Proceed — unlocks after Step 2 */}
            {membersSaved && (
              <div className="border border-[#EAECF0] rounded-xl p-5">
                <p className="text-xs font-bold text-[#475467] uppercase tracking-widest mb-4">
                  Step 3 · How do you want to proceed?
                </p>
                {isChecking ? (
                  <div className="h-16 flex items-center justify-center text-[#667085] text-sm">Checking agent status…</div>
                ) : !isRunning ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="border border-[#EAECF0] rounded-xl p-4">
                      <p className="text-xs font-semibold text-[#344054] mb-1">Run Full Categorization</p>
                      <p className="text-xs text-[#667085] mb-3">Classify all messages at once, then view in dashboard.</p>
                      <button onClick={() => handleRun(false)} disabled={appState === "uploading"}
                        className="bg-[#004EEB] hover:bg-[#155EEF] disabled:opacity-50 text-white font-semibold px-4 py-2.5 rounded-lg text-xs transition-colors w-full">
                        ▶ Run Full Categorization
                      </button>
                      <button onClick={() => handleRun(true)} disabled={appState === "uploading"}
                        className="mt-2 border border-[#B2DDFF] text-[#004EEB] hover:bg-[#EFF8FF] disabled:opacity-50 font-medium px-4 py-2 rounded-lg text-xs transition-colors w-full">
                        ↺ Resume from Checkpoint
                      </button>
                    </div>
                    <div className="border border-[#EAECF0] rounded-xl p-4">
                      <p className="text-xs font-semibold text-[#344054] mb-1">Simulate Day by Day</p>
                      <p className="text-xs text-[#667085] mb-3">Step through each day, review messages, and build transactions incrementally.</p>
                      <Link href={`/whatsapp/simulate/${id}`}
                        className="block text-center bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-4 py-2.5 rounded-lg text-xs transition-colors w-full">
                        ▶ Start Simulation →
                      </Link>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="bg-[#EFF8FF] rounded-xl px-4 py-3 text-sm text-[#004EEB] font-medium">Agent is running…</div>
                    <button onClick={handleStop}
                      className="border border-red-200 text-red-500 hover:bg-red-50 font-medium px-6 py-2.5 rounded-xl text-sm w-full transition-colors">
                      ■ Stop Agent
                    </button>
                  </div>
                )}
                {error && <p className="mt-3 text-xs text-red-600 bg-red-50 border border-red-100 rounded-lg p-3">{error}</p>}
              </div>
            )}

          </div>{/* end space-y-6 */}
        </div>

        {/* Progress bar */}
        {(isRunning || (progress && appState !== "idle")) && progress && (
          <div className="mt-6">
            <ProgressBar
              progress={progress}
              onStop={isRunning ? handleStop : undefined}
              onResume={!isRunning && progress.status !== "completed" ? () => handleRun(true) : undefined}
            />
          </div>
        )}
      </div>
    </div>
  );
}
