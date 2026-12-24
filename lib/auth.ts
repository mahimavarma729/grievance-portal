// Server-side session & role helpers.
// Uses signed JWTs stored in an httpOnly cookie via the `jose` library.
// IMPORTANT: Never import this file from a Client Component ("use client").

import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";

if (typeof window !== "undefined") {
  throw new Error("lib/auth.ts is server-only and must not run in the browser.");
}

export type UserRole =
  | "citizen"
  | "department_staff"
  | "officer"
  | "supervisor";

const VALID_ROLES: ReadonlySet<string> = new Set<UserRole>([
  "citizen",
  "department_staff",
  "officer",
  "supervisor",
]);

export interface SessionUser {
  id: string;
  name: string;
  role: UserRole;
  email: string | null;
  mobile: string | null;
  department_id: string | null;
}

export const SESSION_COOKIE_NAME = "grievance_session";
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24; // 24 hours

// Read SESSION_SECRET lazily at request time so `next build` doesn't need it.
function getSessionSecretKey(): Uint8Array {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.trim().length === 0) {
    throw new Error("Missing SESSION_SECRET in environment.");
  }
  return new TextEncoder().encode(secret);
}

// Convert a role to its default portal URL.
export function getHomePathForRole(role: UserRole): string {
  switch (role) {
    case "citizen":
      return "/citizen";
    case "department_staff":
      return "/department";
    case "officer":
    case "supervisor":
      return "/officer";
  }
}

// Create a signed JWT string for the given user.
export async function createSessionToken(user: SessionUser): Promise<string> {
  const key = getSessionSecretKey();

  return new SignJWT({
    name: user.name,
    role: user.role,
    email: user.email,
    mobile: user.mobile,
    department_id: user.department_id,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_MAX_AGE_SECONDS}s`)
    .sign(key);
}

// Verify a JWT string and return the session user, or null if invalid/expired.
export async function verifySessionToken(
  token: string | undefined | null
): Promise<SessionUser | null> {
  if (!token) {
    return null;
  }

  try {
    const key = getSessionSecretKey();
    const { payload } = await jwtVerify(token, key, {
      algorithms: ["HS256"],
    });

    const id = typeof payload.sub === "string" ? payload.sub : null;
    const name = typeof payload.name === "string" ? payload.name : null;
    const role = typeof payload.role === "string" ? payload.role : null;

    if (!id || !name || !role || !VALID_ROLES.has(role)) {
      return null;
    }

    return {
      id,
      name,
      role: role as UserRole,
      email: typeof payload.email === "string" ? payload.email : null,
      mobile: typeof payload.mobile === "string" ? payload.mobile : null,
      department_id:
        typeof payload.department_id === "string"
          ? payload.department_id
          : null,
    };
  } catch {
    return null;
  }
}

// Use Secure cookies on HTTPS, while keeping http://localhost working for `next start` + curl tests.
function shouldUseSecureCookie(request?: Request | NextRequest): boolean {
  if (request) {
    const forwardedProto = request.headers.get("x-forwarded-proto");
    if (forwardedProto) {
      return forwardedProto.split(",")[0].trim() === "https";
    }
    try {
      return new URL(request.url).protocol === "https:";
    } catch {
      return process.env.NODE_ENV === "production";
    }
  }
  return process.env.NODE_ENV === "production";
}

// Attach the signed session token as an httpOnly cookie on a response.
export function setSessionCookie(
  response: NextResponse,
  token: string,
  request?: Request | NextRequest
): void {
  response.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: shouldUseSecureCookie(request),
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}

// Clear the session cookie (used on logout or invalid session).
export function clearSessionCookie(
  response: NextResponse,
  request?: Request | NextRequest
): void {
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: shouldUseSecureCookie(request),
    path: "/",
    maxAge: 0,
  });
}

// Extract a cookie value from a standard Request or NextRequest.
function readCookieFromRequest(
  request: Request | NextRequest,
  name: string
): string | undefined {
  if ("cookies" in request && typeof request.cookies?.get === "function") {
    return request.cookies.get(name)?.value;
  }

  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) {
    return undefined;
  }

  for (const part of cookieHeader.split(";")) {
    const [rawKey, ...rest] = part.trim().split("=");
    if (rawKey === name) {
      return decodeURIComponent(rest.join("="));
    }
  }

  return undefined;
}

// Read and verify the current session from an incoming API or proxy request.
export async function getSessionFromRequest(
  request: Request | NextRequest
): Promise<SessionUser | null> {
  const token = readCookieFromRequest(request, SESSION_COOKIE_NAME);
  return verifySessionToken(token);
}

// Read and verify the current session inside a Server Component.
export async function getSessionFromCookies(): Promise<SessionUser | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE_NAME)?.value;
  return verifySessionToken(token);
}

export type RoleCheckResult =
  | { ok: true; user: SessionUser }
  | { ok: false; response: NextResponse };

/**
 * Enforces authentication and role-based access in API routes.
 *
 * Usage:
 *   const auth = await requireRole(request, ["officer", "supervisor"]);
 *   if (!auth.ok) return auth.response;
 *   // auth.user is now verified and typed.
 */
export async function requireRole(
  request: Request | NextRequest,
  allowedRoles: readonly UserRole[]
): Promise<RoleCheckResult> {
  const user = await getSessionFromRequest(request);

  if (!user) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Authentication required." },
        { status: 401 }
      ),
    };
  }

  if (!allowedRoles.includes(user.role)) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Forbidden: you do not have permission for this action." },
        { status: 403 }
      ),
    };
  }

  return { ok: true, user };
}
