// GET /api/categories
// Returns all grievance categories from the database (never hard-coded).

import { NextResponse } from "next/server";
import { getSupabaseServer } from "@/lib/supabaseServer";

export async function GET() {
  try {
    const supabase = getSupabaseServer();

    const { data, error } = await supabase
      .from("categories")
      .select(
        "category_id, category, subcategory, responsible_department_id, responsible_department, default_assignee, sla_days, sensitive, identity_hiding, default_priority, auto_resolution_allowed, policy_note"
      )
      .order("category_id", { ascending: true });

    if (error) {
      return NextResponse.json(
        { error: "Failed to load categories.", details: error.message },
        { status: 500 }
      );
    }

    return NextResponse.json({
      count: data?.length ?? 0,
      categories: data ?? [],
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Unexpected server error.";

    return NextResponse.json(
      { error: "Failed to load categories.", details: message },
      { status: 500 }
    );
  }
}
