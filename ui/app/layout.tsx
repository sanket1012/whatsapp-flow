import type { Metadata } from "next";
import { Suspense } from "react";
import "./globals.css";
import { FetchEmailsProvider } from "@/lib/FetchEmailsContext";

export const metadata: Metadata = {
  title: "ReFlow",
  description: "Turn conversations into action · Powered by Acme Corp",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-gray-50 min-h-screen">
        {/* Pages read useSearchParams(); the production build requires a Suspense boundary above them. */}
        <FetchEmailsProvider><Suspense>{children}</Suspense></FetchEmailsProvider>
      </body>
    </html>
  );
}
