"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

type LoginTab = "citizen" | "department" | "officer";

const TABS: { id: LoginTab; label: string; subtitle: string }[] = [
  {
    id: "citizen",
    label: "Citizen",
    subtitle: "Mobile number + demo OTP",
  },
  {
    id: "department",
    label: "Department",
    subtitle: "Department staff email + password",
  },
  {
    id: "officer",
    label: "Officer",
    subtitle: "Grievance officer or supervisor login",
  },
];

const DEMO_ACCOUNTS = [
  {
    role: "Citizen",
    tab: "citizen" as LoginTab,
    identifier: "9999900001",
    secret: "OTP: 123456",
    note: "New numbers are auto-created",
  },
  {
    role: "Dept Staff (D001)",
    tab: "department" as LoginTab,
    identifier: "d001@demo.gov",
    secret: "Demo@123",
    note: "Public Works Department",
  },
  {
    role: "Dept Staff (D002)",
    tab: "department" as LoginTab,
    identifier: "d002@demo.gov",
    secret: "Demo@123",
    note: "Water Supply Department",
  },
  {
    role: "Dept Staff (D003)",
    tab: "department" as LoginTab,
    identifier: "d003@demo.gov",
    secret: "Demo@123",
    note: "Sanitation Department",
  },
  {
    role: "Officer",
    tab: "officer" as LoginTab,
    identifier: "officer@demo.gov",
    secret: "Demo@123",
    note: "Human-review queue",
  },
  {
    role: "Supervisor",
    tab: "officer" as LoginTab,
    identifier: "supervisor@demo.gov",
    secret: "Demo@123",
    note: "Full SLA & audit access",
  },
];

export default function LoginForm() {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<LoginTab>("citizen");

  // Citizen fields
  const [mobile, setMobile] = useState("9999900001");
  const [otp, setOtp] = useState("123456");
  const [citizenName, setCitizenName] = useState("");

  // Email + password fields (shared by Department and Officer tabs)
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const currentTabMeta = TABS.find((t) => t.id === activeTab) ?? TABS[0];

  function handleTabChange(nextTab: LoginTab) {
    setActiveTab(nextTab);
    setError(null);
  }

  function fillDemoAccount(account: (typeof DEMO_ACCOUNTS)[number]) {
    setActiveTab(account.tab);
    setError(null);
    if (account.tab === "citizen") {
      setMobile(account.identifier);
      setOtp("123456");
    } else {
      setEmail(account.identifier);
      setPassword("Demo@123");
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const endpoint =
        activeTab === "citizen" ? "/api/auth/citizen-login" : "/api/auth/login";

      const payload =
        activeTab === "citizen"
          ? { mobile, otp, name: citizenName }
          : { email, password };

      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = (await response.json()) as {
        error?: string;
        redirectTo?: string;
      };

      if (!response.ok) {
        setError(data.error ?? "Login failed. Please check your details.");
        return;
      }

      const destination = data.redirectTo ?? "/citizen";
      router.replace(destination);
      router.refresh();
    } catch {
      setError("Network error while signing in. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-10 md:flex-row md:items-start">
      {/* Main login card */}
      <section className="w-full flex-1 rounded-lg border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 bg-blue-900 px-6 py-4 text-white rounded-t-lg">
          <p className="text-xs font-medium uppercase tracking-wider text-blue-100">
            HackFusion 4.0 Prototype
          </p>
          <h1 className="mt-1 text-xl font-semibold">
            Grievance Redressal Portal — Sign In
          </h1>
        </div>

        {/* Role tabs */}
        <div
          role="tablist"
          aria-label="Login role"
          className="grid grid-cols-3 border-b border-slate-200 bg-slate-50"
        >
          {TABS.map((tab) => {
            const isActive = tab.id === activeTab;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => handleTabChange(tab.id)}
                className={`px-3 py-3 text-sm font-semibold transition-colors border-b-2 cursor-pointer ${
                  isActive
                    ? "border-blue-800 bg-white text-blue-900"
                    : "border-transparent text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-6">
          <p className="text-sm text-slate-600">{currentTabMeta.subtitle}</p>

          {activeTab === "citizen" ? (
            <>
              <div>
                <label
                  htmlFor="citizen-mobile"
                  className="block text-sm font-medium text-slate-700"
                >
                  Mobile Number (10 digits)
                </label>
                <input
                  id="citizen-mobile"
                  type="tel"
                  inputMode="numeric"
                  autoComplete="tel"
                  required
                  value={mobile}
                  onChange={(e) => setMobile(e.target.value)}
                  placeholder="9999900001"
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-200"
                />
              </div>

              <div>
                <label
                  htmlFor="citizen-otp"
                  className="block text-sm font-medium text-slate-700"
                >
                  Demo OTP
                </label>
                <input
                  id="citizen-otp"
                  type="text"
                  inputMode="numeric"
                  required
                  value={otp}
                  onChange={(e) => setOtp(e.target.value)}
                  placeholder="123456"
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-200"
                />
                <p className="mt-1 text-xs text-slate-500">
                  Demo OTP is always <span className="font-mono font-semibold">123456</span>. No real SMS is sent.
                </p>
              </div>

              <div>
                <label
                  htmlFor="citizen-name"
                  className="block text-sm font-medium text-slate-700"
                >
                  Name (optional, for new mobile numbers)
                </label>
                <input
                  id="citizen-name"
                  type="text"
                  value={citizenName}
                  onChange={(e) => setCitizenName(e.target.value)}
                  placeholder="e.g. Demo Citizen"
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-200"
                />
              </div>
            </>
          ) : (
            <>
              <div>
                <label
                  htmlFor="staff-email"
                  className="block text-sm font-medium text-slate-700"
                >
                  Email Address
                </label>
                <input
                  id="staff-email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={
                    activeTab === "department"
                      ? "d001@demo.gov"
                      : "officer@demo.gov"
                  }
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-200"
                />
              </div>

              <div>
                <label
                  htmlFor="staff-password"
                  className="block text-sm font-medium text-slate-700"
                >
                  Password
                </label>
                <input
                  id="staff-password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Demo@123"
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-200"
                />
              </div>
            </>
          )}

          {error ? (
            <div
              role="alert"
              className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
            >
              {error}
            </div>
          ) : null}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-md bg-blue-900 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
          >
            {submitting ? "Signing in..." : `Sign in as ${currentTabMeta.label}`}
          </button>
        </form>
      </section>

      {/* Demo credentials helper box */}
      <aside className="w-full rounded-lg border border-blue-200 bg-blue-50/60 p-5 md:w-80">
        <h2 className="text-sm font-semibold text-blue-950">
          Demo Credentials (Synthetic)
        </h2>
        <p className="mt-1 text-xs text-slate-600">
          Click <span className="font-semibold">Fill</span> on any account below
          to populate the login form.
        </p>

        <ul className="mt-4 space-y-2.5">
          {DEMO_ACCOUNTS.map((account) => (
            <li
              key={account.identifier}
              className="flex items-start justify-between gap-2 rounded-md border border-blue-100 bg-white p-2.5 text-xs"
            >
              <div className="min-w-0">
                <p className="font-semibold text-slate-900">{account.role}</p>
                <p className="truncate font-mono text-slate-700">
                  {account.identifier}
                </p>
                <p className="font-mono text-slate-500">{account.secret}</p>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  {account.note}
                </p>
              </div>
              <button
                type="button"
                onClick={() => fillDemoAccount(account)}
                className="shrink-0 rounded border border-blue-300 bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-900 hover:bg-blue-100 cursor-pointer"
              >
                Fill
              </button>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}
