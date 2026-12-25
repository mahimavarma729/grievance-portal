// POST /api/mock-webhook
// Simulated department webhook receiver.
// Stores the incoming payload in the `work_orders` table and returns HTTP 200.
// Nothing is sent to any real external system.

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getSupabaseServer } from "@/lib/supabaseServer";

const MockWebhookSchema = z
  .object({
    grievance_id: z.string().uuid().nullable().optional(),
    department_id: z.string().min(1).nullable().optional(),
    type: z.enum(["ASSIGNMENT", "ESCALATION"]).optional().default("ASSIGNMENT"),
    webhook_id: z.string().min(1).nullable().optional(),
    payload: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

export async function POST(request: NextRequest) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload." },
      { status: 400 }
    );
  }

  const parsed = MockWebhookSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid webhook payload.",
        details: parsed.error.issues[0]?.message ?? "Validation failed.",
      },
      { status: 400 }
    );
  }

  const { grievance_id, department_id, type, webhook_id, payload } = parsed.data;
  const storedPayload = payload ?? (rawBody as Record<string, unknown>);

  try {
    const supabase = getSupabaseServer();
    const { data, error } = await supabase
      .from("work_orders")
      .insert({
        grievance_id: grievance_id ?? null,
        department_id: department_id ?? null,
        type,
        status: "SENT",
        webhook_id: webhook_id ?? null,
        payload: storedPayload,
      })
      .select("id, grievance_id, department_id, type, status, webhook_id, created_at")
      .single();

    if (error) {
      // Postgres foreign key violation (unknown grievance_id or department_id).
      if (error.code === "23503") {
        return NextResponse.json(
          { error: "Referenced grievance_id or department_id not found.", details: error.message },
          { status: 400 }
        );
      }

      return NextResponse.json(
        { error: "Failed to store mock webhook payload.", details: error.message },
        { status: 500 }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        id: data.id,
        work_order: data,
      },
      { status: 200 }
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Unexpected server error.";
    return NextResponse.json(
      { error: "Failed to store mock webhook payload.", details: message },
      { status: 500 }
    );
  }
}
