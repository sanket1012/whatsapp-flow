"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

interface Seller { id: number; name: string; status: string; source?: string; }

export default function SimulateIndex() {
  const router = useRouter();
  const [sellers, setSellers] = useState<Seller[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/email/api/sellers?entity=marketplace-shipment")
      .then((r) => r.json())
      .then((data: Seller[]) => {
        setSellers(data);
        setLoading(false);
        const ready = data.find((s) => s.status === "done");
        if (ready) router.replace(`/email/simulate/${ready.id}`);
      })
      .catch(() => setLoading(false));
  }, [router]);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F6F6F6] flex items-center justify-center text-[#667085] text-sm">
        Loading…
      </div>
    );
  }

  const doneSellers  = sellers.filter((s) => s.status === "done");
  const otherSellers = sellers.filter((s) => s.status !== "done");

  return (
    <div className="min-h-screen bg-[#F6F6F6] flex flex-col items-center justify-center gap-6 p-8">
      <div className="text-center">
        <h1 className="text-2xl font-bold text-[#101828] mb-1">Simulation</h1>
        <p className="text-[#667085] text-sm">Pick a contact to simulate day-by-day</p>
      </div>

      {doneSellers.length > 0 ? (
        <div className="flex flex-col gap-2 w-full max-w-sm">
          {doneSellers.map((s) => (
            <Link key={s.id} href={`/email/simulate/${s.id}`}
              className="flex items-center gap-2 bg-[#004EEB] hover:bg-[#155EEF] text-white font-semibold px-6 py-3 rounded-xl text-center transition-colors">
              <span className="flex-1">{s.name}</span>
              {s.source === "live" && <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/20">LIVE</span>}
            </Link>
          ))}
        </div>
      ) : (
        <div className="text-center text-[#667085] text-sm max-w-sm">
          <p className="mb-4">No contacts have been processed yet.</p>
          {otherSellers.length > 0 ? (
            <div className="flex flex-col gap-2">
              {otherSellers.map((s) => (
                <Link key={s.id} href={`/email/seller/${s.id}`}
                  className="border border-[#D0D5DD] text-[#344054] hover:bg-white px-6 py-2 rounded-xl text-center transition-colors">
                  Run agent for {s.name} →
                </Link>
              ))}
            </div>
          ) : (
            <Link href="/" className="text-[#004EEB] hover:text-[#155EEF] underline">
              Go to dashboard to add a seller
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
