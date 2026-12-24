// POST /api/auth/citizen-login
// Demo citizen login using mobile number + demo OTP (123456).
// Creates a new citizen row in app_users if the mobile number is not yet registered.

import { NextResponse, type NextRequest } from "next/server";
import {
  createSessionToken,
  getHomePathForRole,
  setSessionCookie,
  type SessionUser,
} from "@/lib/auth";
import { getSupabaseServer } from "@/lib/supabaseServer";

const DEMO_OTP = "123456";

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

    const rawMobile =
      typeof (body as { mobile?: unknown })?.mobile === "string"
        ? (body as { mobile: string }).mobile
        : "";
    const otp =
      typeof (body as { otp?: unknown })?.otp === "string"
        ? (body as { otp: string }).otp.trim()
        : "";
    const rawName =
      typeof (body as { name?: unknown })?.name === "string"
        ? (body as { name: string }).name.trim()
        : "";

    // Keep digits only so spaces or hyphens in user input don't fail validation.
    const mobile = rawMobile.replaceAll(/\D/g, "");

    if (!/^\d{10}$/.test(mobile)) {
      return NextResponse.json(
        { error: "Please enter a valid 10-digit mobile number." },
        { status: 400 }
      );
    }

    if (otp !== DEMO_OTP) {
      return NextResponse.json(
        { error: "Invalid demo OTP. Use 123456 for this demo." },
        { status: 401 }
      );
    }

    const supabase = getSupabaseServer();

    const { data: existing, error: lookupError } = await supabase
      .from("app_users")
      .select("id, name, role, email, mobile, department_id")
      .eq("mobile", mobile)
      .maybeSingle();

    if (lookupError) {
      return NextResponse.json(
        { error: "Login failed due to a server error." },
        { status: 500 }
      );
    }

    let userRecord = existing;
    let isNewUser = false;

    if (userRecord && userRecord.role !== "citizen") {
      return NextResponse.json(
        {
          error:
            "This mobile number belongs to a staff account. Use email login instead.",
        },
        { status: 403 }
      );
    }

    if (!userRecord) {
      const displayName =
        rawName.length > 0 ? rawName.slice(0, 80) : `Citizen ${mobile.slice(-4)}`;

      const { data: created, error: insertError } = await supabase
        .from("app_users")
        .insert({
          name: displayName,
          role: "citizen",
          email: null,
          mobile,
          password_hash: null,
          department_id: null,
        })
        .select("id, name, role, email, mobile, department_id")
        .single();

      if (insertError) {
        // Handle a rare concurrent first-time login for the same mobile.
        if (insertError.code === "23505") {
          const { data: retryUser, error: retryError } = await supabase
            .from("app_users")
            .select("id, name, role, email, mobile, department_id")
            .eq("mobile", mobile)
            .single();

          if (retryError || !retryUser || retryUser.role !== "citizen") {
            return NextResponse.json(
              { error: "Could not complete citizen login." },
              { status: 500 }
            );
          }
          userRecord = retryUser;
        } else {
          return NextResponse.json(
            { error: "Could not create citizen account." },
            { status: 500 }
          );
        }
      } else {
        userRecord = created;
        isNewUser = true;
      }
    }

    const sessionUser: SessionUser = {
      id: userRecord.id,
      name: userRecord.name,
      role: "citizen",
      email: userRecord.email,
      mobile: userRecord.mobile,
      department_id: userRecord.department_id,
    };

    const token = await createSessionToken(sessionUser);
    const redirectTo = getHomePathForRole("citizen");

    const response = NextResponse.json({
      user: sessionUser,
      isNewUser,
      redirectTo,
    });
    setSessionCookie(response, token, request);

    return response;
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Unexpected server error.";
    return NextResponse.json(
      { error: "Citizen login failed.", details: message },
      { status: 500 }
    );
  }
}
