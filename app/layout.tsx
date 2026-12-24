import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Grievance Redressal Portal (Demo)",
  description:
    "Synthetic demo prototype for Agentic AI Grievance Redressal (HackFusion 4.0).",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col bg-slate-50 text-slate-900">
        {/* Required synthetic data notice (no real government emblem or logos) */}
        <div
          role="banner"
          className="w-full border-b border-amber-300 bg-amber-50 px-4 py-2 text-center text-xs font-medium text-amber-950 sm:text-sm"
        >
          <span className="mr-2 inline-block rounded bg-amber-200 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-amber-950">
            Demo / synthetic data
          </span>
          Nanded district hackathon prototype — synthetic data only. Do not enter
          real personal information.
        </div>

        <div className="flex flex-1 flex-col">{children}</div>
      </body>
    </html>
  );
}
