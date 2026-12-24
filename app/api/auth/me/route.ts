// GET /api/auth/me
// Returns the currently logged-in user (never returns password_hash).

import { NextResponse, type NextRequest } from "next/server";
import { clearSessionCookie, requireRole, type UserRole } from "@/lib/auth";
import { getSupabaseServer } from "@/lib/supabaseServer";

const ALL_ROLES: readonly UserRole[] = [
  "citizen",
  "department_staff",
  "officer",
  "supervisor",
];

export async function GET(request: NextRequest) {
  const auth = await requireRole(request, ALL_ROLES);
  if (!auth.ok) {
    return auth.response;
  }

  try {
    const supabase = getSupabaseServer();

    // Re-check app_users so removed accounts cannot keep using an old cookie.
    const { data: user, error } = await supabase
      .from("app_users")
      .select("id, name, role, email, mobile, department_id")
      .eq("id", auth.user.id)
      .maybeSingle();

    if (error) {
      return NextResponse.json(
        { error: "Failed to load current user." },
        { status: 500 }
      );
    }

    if (!user) {
      const response = NextResponse.json(
        { error: "Authentication required." },
        { status: 401 }
      );
      clearSessionCookie(response, request);
      return response;
    }

    return NextResponse.json({ user });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Unexpected server error.";
    return NextResponse.json(
      { error: "Failed to load current user.", details: message },
      { status: 500 }
    );
  }
}
