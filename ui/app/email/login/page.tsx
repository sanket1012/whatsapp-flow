"use client";
import { useState } from "react";

export default function LoginPage() {
  const [password, setPassword] = useState("");
  const [username, setUsername] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const res = await fetch("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    if (res.ok) {
      window.location.href="/";
    } else {
      const d = await res.json();
      setError(d.error ?? "Login failed");
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#F6F6F6] flex items-center justify-center px-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <h1 className="text-2xl font-bold text-[#101828]">ReFlow</h1>
          <p className="text-sm text-[#667085] mt-1">Turn conversations into action · Powered by Acme Corp</p>
        </div>

        <div className="bg-white rounded-xl shadow-[0px_1px_2px_0px_rgba(16,24,40,0.05)] border border-[#EAECF0] p-8">
          <h2 className="text-base font-semibold text-[#344054] mb-6">Sign in</h2>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-[#344054] mb-1.5">User Name</label>
              <input
                autoFocus
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Enter Username"
                className="w-full border border-[#D0D5DD] rounded-lg px-4 py-2.5 text-sm text-[#101828] placeholder:text-[#98A2B3] focus:outline-none focus:ring-2 focus:ring-[#004EEB]/30 shadow-[0px_1px_2px_0px_rgba(16,24,40,0.05)]"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#344054] mb-1.5">Password</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                className="w-full border border-[#D0D5DD] rounded-lg px-4 py-2.5 text-sm text-[#101828] placeholder:text-[#98A2B3] focus:outline-none focus:ring-2 focus:ring-[#004EEB]/30 shadow-[0px_1px_2px_0px_rgba(16,24,40,0.05)]"
                required
              />
              {error && <p className="text-xs text-[#DC2626] mt-2">{error}</p>}
            </div>
            <button
              type="submit"
              disabled={loading || !password || !username}
              className="w-full bg-[#004EEB] hover:bg-[#155EEF] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer text-white font-semibold py-2.5 rounded-lg text-sm transition-colors"
            >
              {loading ? "Signing in…" : "Sign in"}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
