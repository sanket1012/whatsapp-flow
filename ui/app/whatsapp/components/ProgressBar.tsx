"use client";
import { Progress } from "@/lib/types";

interface Props {
  progress: Progress;
  onStop?: () => void;
  onResume?: () => void;
}

export default function ProgressBar({ progress, onStop, onResume }: Props) {
  const { status, phase, total_batches, completed_batches, total_messages, classified_messages, ocr_total, ocr_done, current_batch_preview } = progress;
  const isRunning = status === "running";
  const isOcr = phase === "ocr" && ocr_total > 0;
  const pct = isOcr
    ? Math.round((ocr_done / ocr_total) * 100)
    : total_batches > 0 ? Math.round((completed_batches / total_batches) * 100) : 0;
  const displayPct = status === "completed" ? 100 : pct;

  return (
    <div className="bg-white rounded-xl shadow p-5 mb-6">
      {/* Header */}
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide">Agent Progress</h2>
        <span className={`text-xs font-bold px-2 py-1 rounded-full ${
          status === "completed" ? "bg-green-100 text-green-700" :
          status === "error"     ? "bg-red-100 text-red-700" :
          status === "running"   ? "bg-blue-100 text-blue-700" :
                                   "bg-gray-100 text-gray-500"
        }`}>
          {status.toUpperCase()}
        </span>
      </div>

      {/* Progress bar */}
      <div className="w-full bg-gray-100 rounded-full h-4 overflow-hidden mb-2">
        <div
          className={`h-4 rounded-full transition-all duration-500 ${
            status === "completed" ? "bg-green-500" :
            status === "error"     ? "bg-red-500" : "bg-blue-500"
          } ${isRunning ? "animate-pulse" : ""}`}
          style={{ width: `${displayPct}%` }}
        />
      </div>

      {/* Stats row */}
      <div className="flex justify-between text-xs text-gray-500 mb-4">
        {isOcr ? (
          <>
            <span>OCR: {ocr_done.toLocaleString()} / {ocr_total.toLocaleString()} attachments</span>
            <span className="font-semibold text-gray-700">{displayPct}%</span>
            <span>{total_messages.toLocaleString()} messages queued</span>
          </>
        ) : phase === "parsing" ? (
          <>
            <span>Parsing chat file...</span>
            <span className="font-semibold text-gray-700">—</span>
            <span></span>
          </>
        ) : (
          <>
            <span>{completed_batches} / {total_batches} batches</span>
            <span className="font-semibold text-gray-700">{displayPct}%</span>
            <span>{classified_messages.toLocaleString()} / {total_messages.toLocaleString()} messages</span>
          </>
        )}
      </div>

      {/* Current batch preview */}
      {isRunning && current_batch_preview && current_batch_preview.length > 0 && (
        <div>
          <div className="flex items-center gap-2 mb-2">
            <span className="text-xs font-semibold text-gray-400 uppercase tracking-wide">
              Processing batch {completed_batches + 1}
            </span>
            <span className="flex gap-0.5">
              <span className="w-1.5 h-1.5 rounded-full bg-blue-400 animate-bounce" style={{ animationDelay: "0ms" }} />
              <span className="w-1.5 h-1.5 rounded-full bg-blue-400 animate-bounce" style={{ animationDelay: "150ms" }} />
              <span className="w-1.5 h-1.5 rounded-full bg-blue-400 animate-bounce" style={{ animationDelay: "300ms" }} />
            </span>
          </div>
          <div className="rounded-lg border border-gray-100 bg-gray-50 divide-y divide-gray-100 overflow-hidden">
            {current_batch_preview.map((msg) => (
              <div key={msg.id} className="flex items-start gap-3 px-3 py-2">
                <span className="text-gray-300 text-xs w-8 shrink-0 pt-0.5">#{msg.id}</span>
                <span className="text-xs font-medium text-indigo-700 w-36 shrink-0 truncate">{msg.sender}</span>
                <span className="text-xs text-gray-600 flex-1 truncate">
                  {msg.text || <em className="text-gray-400">attachment only</em>}
                  {msg.attachments > 0 && (
                    <span className="ml-1 text-indigo-400">📎{msg.attachments}</span>
                  )}
                </span>
              </div>
            ))}
            {total_batches > 0 && (
              <div className="px-3 py-1.5 text-xs text-gray-400 bg-white">
                +{Math.max(0, (completed_batches < total_batches ? Math.round(total_messages / Math.max(total_batches, 1)) : 0) - current_batch_preview.length)} more messages in this batch
              </div>
            )}
          </div>
        </div>
      )}

      {progress.error && (
        <p className="mt-3 text-xs text-red-600 bg-red-50 rounded p-2">{progress.error}</p>
      )}

      {/* Stop / Resume controls */}
      {(onStop || onResume) && (
        <div className="mt-4 flex gap-2">
          {isRunning && onStop && (
            <button
              onClick={onStop}
              className="flex-1 border border-red-200 text-red-500 hover:bg-red-50 font-medium px-4 py-2 rounded-lg text-xs transition-colors"
            >
              ■ Stop
            </button>
          )}
          {!isRunning && onResume && (
            <button
              onClick={onResume}
              className="flex-1 border border-indigo-200 text-indigo-600 hover:bg-indigo-50 font-medium px-4 py-2 rounded-lg text-xs transition-colors"
            >
              ↺ Resume from Checkpoint
            </button>
          )}
        </div>
      )}
    </div>
  );
}
