// GET /api/grievances/history?q=text
// Simple case-insensitive text search on grievance_history.complaint_text.
// Always capped at 20 rows and excludes the large embedding vector column.

import { NextRequest, NextResponse } from "next/server";
import { getSupabaseServer } from "@/lib/supabaseServer";

const RESULT_LIMIT = 20;

// Escape characters that have special meaning inside SQL LIKE/ILIKE patterns.
function escapeLikePattern(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

export async function GET(request: NextRequest) {
  try {
    const rawQuery = request.nextUrl.searchParams.get("q") ?? "";
    const query = rawQuery.trim();

    const supabase = getSupabaseServer();

    // Select all readable columns except the 768-number embedding vector.
    let dbQuery = supabase
      .from("grievance_history")
      .select(
        "grievance_id, complaint_text, category_id, category, subcategory, department_id, broad_location_taluka, broad_location_locality, submission_date, resolution_date, status, resolution_text, citizen_feedback, priority, sla_days, sensitive, identity_hiding, resolution_actor, ai_auto_closed, data_origin"
      )
      .order("submission_date", { ascending: false, nullsFirst: false })
      .order("grievance_id", { ascending: true })
      .limit(RESULT_LIMIT);

    // If ?q=text was provided, filter complaint_text with a case-insensitive match.
    if (query.length > 0) {
      dbQuery = dbQuery.ilike("complaint_text", `%${escapeLikePattern(query)}%`);
    }

    const { data, error } = await dbQuery;

    if (error) {
      return NextResponse.json(
        { error: "Failed to search grievance history.", details: error.message },
        { status: 500 }
      );
    }

    return NextResponse.json({
      query,
      limit: RESULT_LIMIT,
      count: data?.length ?? 0,
      results: data ?? [],
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Unexpected server error.";

    return NextResponse.json(
      { error: "Failed to search grievance history.", details: message },
      { status: 500 }
    );
  }
}
