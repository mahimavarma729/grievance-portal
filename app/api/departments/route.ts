// GET /api/departments
// Returns all departments from the database (never hard-coded).

import { NextResponse } from "next/server";
import { getSupabaseServer } from "@/lib/supabaseServer";

export async function GET() {
  try {
    const supabase = getSupabaseServer();

    const { data, error } = await supabase
      .from("departments")
      .select(
        "department_id, department_name, service_scope, jurisdiction_type, jurisdiction_mapping, contact_email_demo, contact_channel, mock_webhook_id, is_real_contact, notes"
      )
      .order("department_id", { ascending: true });

    if (error) {
      return NextResponse.json(
        { error: "Failed to load departments.", details: error.message },
        { status: 500 }
      );
    }

    return NextResponse.json({
      count: data?.length ?? 0,
      departments: data ?? [],
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Unexpected server error.";

    return NextResponse.json(
      { error: "Failed to load departments.", details: message },
      { status: 500 }
    );
  }
}
