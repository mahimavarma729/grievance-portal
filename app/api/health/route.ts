// GET /api/health
// Checks that the server can reach the Supabase Postgres database.

import { NextResponse } from "next/server";
import { getSupabaseServer } from "@/lib/supabaseServer";

export async function GET() {
  try {
    const supabase = getSupabaseServer();

    // Lightweight check: ask Postgres for the row count of departments
    // without downloading the rows themselves.
    const { count, error } = await supabase
      .from("departments")
      .select("department_id", { count: "exact", head: true });

    if (error) {
      return NextResponse.json(
        {
          ok: false,
          database: "disconnected",
          error: error.message,
          timestamp: new Date().toISOString(),
        },
        { status: 500 }
      );
    }

    return NextResponse.json({
      ok: true,
      database: "connected",
      departments_count: count ?? 0,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Unexpected server error.";

    return NextResponse.json(
      {
        ok: false,
        database: "error",
        error: message,
        timestamp: new Date().toISOString(),
      },
      { status: 500 }
    );
  }
}
