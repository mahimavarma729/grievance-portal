// POST /api/auth/login
// Authenticates department_staff, officer, or supervisor using email + password.

import bcrypt from "bcryptjs";
import { NextResponse, type NextRequest } from "next/server";
import {
  createSessionToken,
  getHomePathForRole,
  setSessionCookie,
  type SessionUser,
  type UserRole,
} from "@/lib/auth";
import { getSupabaseServer } from "@/lib/supabaseServer";

export async function POST(request: NextRequest) {
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 }
      );
    }

    const email =
      typeof (body as { email?: unknown })?.email === "string"
        ? (body as { email: string }).email.trim().toLowerCase()
        : "";
    const password =
      typeof (body as { password?: unknown })?.password === "string"
        ? (body as { password: string }).password
        : "";

    if (!email || !password) {
      return NextResponse.json(
        { error: "Email and password are required." },
        { status: 400 }
      );
    }

    const supabase = getSupabaseServer();

    const { data: user, error } = await supabase
      .from("app_users")
      .select("id, name, role, email, mobile, password_hash, department_id")
      .eq("email", email)
      .maybeSingle();

    if (error) {
      return NextResponse.json(
        { error: "Login failed due to a server error." },
        { status: 500 }
      );
    }

    // Citizens log in via /api/auth/citizen-login (mobile + demo OTP).
    if (!user || !user.password_hash || user.role === "citizen") {
      return NextResponse.json(
        { error: "Invalid email or password." },
        { status: 401 }
      );
    }

    const passwordMatches = await bcrypt.compare(password, user.password_hash);
    if (!passwordMatches) {
      return NextResponse.json(
        { error: "Invalid email or password." },
        { status: 401 }
      );
    }

    const sessionUser: SessionUser = {
      id: user.id,
      name: user.name,
      role: user.role as UserRole,
      email: user.email,
      mobile: user.mobile,
      department_id: user.department_id,
    };

    const token = await createSessionToken(sessionUser);
    const redirectTo = getHomePathForRole(sessionUser.role);

    const response = NextResponse.json({
      user: sessionUser,
      redirectTo,
    });
    setSessionCookie(response, token, request);

    return response;
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Unexpected server error.";
    return NextResponse.json(
      { error: "Login failed.", details: message },
      { status: 500 }
    );
  }
}
