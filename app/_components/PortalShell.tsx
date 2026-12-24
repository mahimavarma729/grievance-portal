// Shared placeholder layout for role-protected portal pages.
// Reads the session cookie inside a <Suspense> boundary (required when
// Next.js cacheComponents is enabled).

import { Suspense } from "react";
import { redirect } from "next/navigation";
import {
  getHomePathForRole,
  getSessionFromCookies,
  type UserRole,
} from "@/lib/auth";
import LogoutButton from "./LogoutButton";

interface PortalShellProps {
  title: string;
  description: string;
  allowedRoles: readonly UserRole[];
}

async function PortalContent({
  title,
  description,
  allowedRoles,
}: PortalShellProps) {
  const user = await getSessionFromCookies();

  // Defense in depth alongside proxy.ts.
  if (!user) {
    redirect("/login");
  }
  if (!allowedRoles.includes(user.role)) {
    redirect(getHomePathForRole(user.role));
  }

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-10">
      <div className="rounded-lg border border-slate-200 bg-white shadow-sm">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 bg-blue-900 px-6 py-4 text-white rounded-t-lg">
          <div>
            <p className="text-xs uppercase tracking-wider text-blue-100">
              Placeholder Portal (Task 2)
            </p>
            <h1 className="mt-0.5 text-xl font-semibold">{title}</h1>
          </div>
          <LogoutButton />
        </header>

        <div className="space-y-4 p-6">
          <p className="text-sm text-slate-600">{description}</p>

          <div className="rounded-md border border-slate-200 bg-slate-50 p-4 text-sm">
            <h2 className="font-semibold text-slate-900">Signed-in session</h2>
            <dl className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div>
                <dt className="text-xs font-medium uppercase text-slate-500">
                  Name
                </dt>
                <dd className="text-slate-900">{user.name}</dd>
              </div>
              <div>
                <dt className="text-xs font-medium uppercase text-slate-500">
                  Role
                </dt>
                <dd className="font-mono text-slate-900">{user.role}</dd>
              </div>
              {user.email ? (
                <div>
                  <dt className="text-xs font-medium uppercase text-slate-500">
                    Email
                  </dt>
                  <dd className="font-mono text-slate-900">{user.email}</dd>
                </div>
              ) : null}
              {user.mobile ? (
                <div>
                  <dt className="text-xs font-medium uppercase text-slate-500">
                    Mobile
                  </dt>
                  <dd className="font-mono text-slate-900">{user.mobile}</dd>
                </div>
              ) : null}
              {user.department_id ? (
                <div>
                  <dt className="text-xs font-medium uppercase text-slate-500">
                    Department ID
                  </dt>
                  <dd className="font-mono text-slate-900">
                    {user.department_id}
                  </dd>
                </div>
              ) : null}
            </dl>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function PortalShell(props: PortalShellProps) {
  return (
    <main className="flex-1 bg-slate-50">
      <Suspense
        fallback={
          <div className="mx-auto w-full max-w-4xl px-4 py-10 text-sm text-slate-500">
            Loading portal session...
          </div>
        }
      >
        <PortalContent {...props} />
      </Suspense>
    </main>
  );
}
