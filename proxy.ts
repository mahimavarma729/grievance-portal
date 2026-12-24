// Next.js 16 Proxy (replaces deprecated middleware.ts).
// Redirects page requests based on the signed session cookie and user role.
// NOTE: API routes do NOT rely on proxy.ts alone — every protected API route
// must call requireRole(request, [...]) from lib/auth.ts.

import { NextResponse, type NextRequest } from "next/server";
import {
  getHomePathForRole,
  getSessionFromRequest,
  type UserRole,
} from "@/lib/auth";

const PROTECTED_PREFIXES: { prefix: string; roles: readonly UserRole[] }[] = [
  { prefix: "/citizen", roles: ["citizen"] },
  { prefix: "/department", roles: ["department_staff"] },
  { prefix: "/officer", roles: ["officer", "supervisor"] },
];

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const session = await getSessionFromRequest(request);

  // If an already signed-in user visits /login, send them to their portal.
  if (pathname === "/login" || pathname.startsWith("/login/")) {
    if (session) {
      return NextResponse.redirect(
        new URL(getHomePathForRole(session.role), request.url)
      );
    }
    return NextResponse.next();
  }

  // Check protected portal prefixes.
  const matched = PROTECTED_PREFIXES.find(
    (entry) =>
      pathname === entry.prefix || pathname.startsWith(`${entry.prefix}/`)
  );

  if (!matched) {
    return NextResponse.next();
  }

  if (!session) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", pathname);
    return NextResponse.redirect(loginUrl);
  }

  if (!matched.roles.includes(session.role)) {
    return NextResponse.redirect(
      new URL(getHomePathForRole(session.role), request.url)
    );
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/login",
    "/citizen/:path*",
    "/department/:path*",
    "/officer/:path*",
  ],
};
