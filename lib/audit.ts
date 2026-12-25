// Server-only audit log helper.
// Every AI action and tool call writes an immutable row to `audit_logs`.
//
// PRIVACY RULE:
// Never put personal data (citizen names, phone numbers, emails, or precise
// home addresses) inside `reasoning`.

import { getSupabaseServer } from "@/lib/supabaseServer";

if (typeof window !== "undefined") {
  throw new Error("lib/audit.ts is server-only and must not run in the browser.");
}

export type AuditActorType = "AI" | "HUMAN" | "CITIZEN" | "SYSTEM";

export interface AuditLogInput {
  grievance_id?: string | null;
  /** Defaults to 'AI_SYSTEM'. */
  actor?: string;
  /** Defaults to 'AI'. */
  actor_type?: AuditActorType;
  model?: string | null;
  confidence?: number | null;
  action: string;
  tool?: string | null;
  policy_rule?: string | null;
  /** Short decision summary. MUST NOT contain personal data. */
  reasoning?: string | null;
  details?: Record<string, unknown> | null;
}

export interface AuditLogRecord {
  id: string;
  grievance_id: string | null;
  actor: string;
  actor_type: AuditActorType;
  action: string;
  tool: string | null;
  policy_rule: string | null;
  created_at: string;
}

const MAX_REASONING_LENGTH = 500;

// Best-effort redaction as defence-in-depth (callers must still avoid passing PII).
function sanitizeReasoning(reasoning: string | null | undefined): string | null {
  if (reasoning === null || reasoning === undefined) {
    return null;
  }

  const redacted = reasoning
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
    .replace(/(?:\+?91[\s-]?)?[6-9]\d{9}\b/g, "[redacted-phone]");

  if (!redacted) {
    return null;
  }

  if (redacted.length <= MAX_REASONING_LENGTH) {
    return redacted;
  }

  return `${redacted.slice(0, MAX_REASONING_LENGTH - 3).trimEnd()}...`;
}

// `audit_logs.confidence` is numeric(4,3) in Postgres (range 0.000..9.999; we use 0..1).
function normalizeConfidence(value: number | null | undefined): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  const clamped = Math.max(0, Math.min(1, value));
  return Number(clamped.toFixed(3));
}

/**
 * Inserts one row into `audit_logs`.
 * Defaults to actor='AI_SYSTEM' and actor_type='AI'.
 */
export async function writeAudit(input: AuditLogInput): Promise<AuditLogRecord> {
  const action = input.action?.trim();
  if (!action) {
    throw new Error("writeAudit requires a non-empty action.");
  }

  const actor = input.actor?.trim() || "AI_SYSTEM";
  const actor_type: AuditActorType = input.actor_type ?? "AI";

  const supabase = getSupabaseServer();
  const { data, error } = await supabase
    .from("audit_logs")
    .insert({
      grievance_id: input.grievance_id ?? null,
      actor,
      actor_type,
      model: input.model ?? null,
      confidence: normalizeConfidence(input.confidence),
      action,
      tool: input.tool ?? null,
      policy_rule: input.policy_rule ?? null,
      reasoning: sanitizeReasoning(input.reasoning),
      details: input.details ?? null,
    })
    .select(
      "id, grievance_id, actor, actor_type, action, tool, policy_rule, created_at"
    )
    .single();

  if (error || !data) {
    throw new Error(
      `Failed to write audit log (${action}): ${error?.message ?? "no row returned"}`
    );
  }

  return data as AuditLogRecord;
}
