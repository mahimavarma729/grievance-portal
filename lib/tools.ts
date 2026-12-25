// Server-only agent tools.
// Each tool performs one controlled server action and ALWAYS writes an audit_logs row.
//
// Safety rules (defence in depth):
// - `update_status` REFUSES to set RESOLVED_PENDING_CONFIRMATION or CLOSED
//   when the actor is AI_SYSTEM (or actor_type is AI) and the grievance is
//   sensitive or its category does not allow auto-resolution.
//   (Postgres also enforces this with the `no_ai_close_for_sensitive` constraint.)
// - `create_work_order` POSTs to /api/mock-webhook (no real external calls, no PII).
// - `send_notification` is SIMULATED (writes a notifications row with simulated=true).
// - Never put personal data in audit `reasoning`.

import { writeAudit, type AuditActorType } from "@/lib/audit";
import { getSupabaseServer } from "@/lib/supabaseServer";

if (typeof window !== "undefined") {
  throw new Error("lib/tools.ts is server-only and must not run in the browser.");
}

export type GrievanceStatus =
  | "SUBMITTED"
  | "HUMAN_REVIEW"
  | "ASSIGNED"
  | "IN_PROGRESS"
  | "RESOLVED_PENDING_CONFIRMATION"
  | "CLOSED"
  | "REOPENED";

export type GrievancePriority = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
export type NotificationChannel = "EMAIL" | "WHATSAPP" | "SMS" | "IN_APP";
export type WorkOrderType = "ASSIGNMENT" | "ESCALATION";

const AI_BLOCKED_CLOSE_STATUSES: ReadonlySet<GrievanceStatus> = new Set([
  "RESOLVED_PENDING_CONFIRMATION",
  "CLOSED",
]);

const PRIORITY_ORDER: readonly GrievancePriority[] = [
  "LOW",
  "MEDIUM",
  "HIGH",
  "CRITICAL",
];

export interface ToolAuditContext {
  /** Defaults to 'AI_SYSTEM'. */
  actor?: string;
  /** Defaults to 'AI'. */
  actor_type?: AuditActorType;
  model?: string | null;
  confidence?: number | null;
  policy_rule?: string | null;
  /** Optional short non-PII reasoning summary. */
  reasoning?: string | null;
}

function resolveActor(ctx: ToolAuditContext): {
  actor: string;
  actor_type: AuditActorType;
  isAi: boolean;
} {
  const actor = ctx.actor?.trim() || "AI_SYSTEM";
  const actor_type: AuditActorType = ctx.actor_type ?? "AI";
  const isAi = actor === "AI_SYSTEM" || actor_type === "AI";
  return { actor, actor_type, isAi };
}

function raisePriorityOneStep(
  current: string | null | undefined
): GrievancePriority {
  const normalized = (current ?? "").toUpperCase() as GrievancePriority;
  const idx = PRIORITY_ORDER.indexOf(normalized);
  if (idx === -1) {
    return "HIGH";
  }
  return PRIORITY_ORDER[Math.min(idx + 1, PRIORITY_ORDER.length - 1)];
}

function resolveWebhookBaseUrl(overrideBaseUrl?: string): string {
  const raw =
    overrideBaseUrl ??
    process.env.APP_BASE_URL ??
    process.env.NEXT_PUBLIC_APP_URL ??
    "http://localhost:3000";
  return raw.replace(/\/+$/, "");
}

// ============================================================================
// 1. assign_department
// ============================================================================

export interface AssignDepartmentInput extends ToolAuditContext {
  grievance_id: string;
  department_id: string;
  assigned_to?: string | null;
}

export interface AssignDepartmentResult {
  ok: true;
  grievance_id: string;
  department_id: string;
  department_name: string;
  assigned_to: string | null;
  previous_status: GrievanceStatus;
  status: GrievanceStatus;
  audit_id: string;
}

/**
 * Assigns a grievance to a department read from the `departments` table.
 * Only transitions status SUBMITTED -> ASSIGNED; preserves HUMAN_REVIEW and later states.
 */
export async function assign_department(
  input: AssignDepartmentInput
): Promise<AssignDepartmentResult> {
  const supabase = getSupabaseServer();
  const { actor, actor_type } = resolveActor(input);

  const { data: grievance, error: grvError } = await supabase
    .from("grievances")
    .select("id, category_id, department_id, status")
    .eq("id", input.grievance_id)
    .single();

  if (grvError || !grievance) {
    throw new Error(
      `assign_department: grievance not found (${grvError?.message ?? input.grievance_id}).`
    );
  }

  const { data: department, error: deptError } = await supabase
    .from("departments")
    .select("department_id, department_name")
    .eq("department_id", input.department_id)
    .single();

  if (deptError || !department) {
    throw new Error(
      `assign_department: department not found (${deptError?.message ?? input.department_id}).`
    );
  }

  const previousStatus = grievance.status as GrievanceStatus;
  const nextStatus: GrievanceStatus =
    previousStatus === "SUBMITTED" ? "ASSIGNED" : previousStatus;
  const assignedTo = input.assigned_to ?? null;

  const updateFields: Record<string, unknown> = {
    department_id: department.department_id,
    assigned_to: assignedTo,
  };
  if (nextStatus !== previousStatus) {
    updateFields.status = nextStatus;
    updateFields.last_status_actor = actor;
  }

  const { error: updateError } = await supabase
    .from("grievances")
    .update(updateFields)
    .eq("id", input.grievance_id);

  if (updateError) {
    throw new Error(`assign_department failed: ${updateError.message}`);
  }

  const audit = await writeAudit({
    grievance_id: input.grievance_id,
    actor,
    actor_type,
    model: input.model ?? null,
    confidence: input.confidence ?? null,
    action: "ASSIGN_DEPARTMENT",
    tool: "assign_department",
    policy_rule:
      input.policy_rule ??
      (nextStatus !== previousStatus
        ? "Rule: status SUBMITTED -> ASSIGNED on department routing"
        : `Rule: status preserved as ${previousStatus}`),
    reasoning:
      input.reasoning ??
      `Assigned category ${grievance.category_id ?? "unknown"} to department ${department.department_id}.`,
    details: {
      previous_department_id: grievance.department_id,
      department_id: department.department_id,
      assigned_to: assignedTo,
      previous_status: previousStatus,
      new_status: nextStatus,
    },
  });

  return {
    ok: true,
    grievance_id: input.grievance_id,
    department_id: department.department_id,
    department_name: department.department_name,
    assigned_to: assignedTo,
    previous_status: previousStatus,
    status: nextStatus,
    audit_id: audit.id,
  };
}

// ============================================================================
// 2. update_status (with strict AI close/resolve refusal guard)
// ============================================================================

export interface UpdateStatusInput extends ToolAuditContext {
  grievance_id: string;
  status: GrievanceStatus;
  resolution_note?: string | null;
}

export type UpdateStatusResult =
  | {
      ok: true;
      refused: false;
      grievance_id: string;
      previous_status: GrievanceStatus;
      status: GrievanceStatus;
      audit_id: string;
    }
  | {
      ok: false;
      refused: true;
      grievance_id: string;
      current_status: GrievanceStatus;
      attempted_status: GrievanceStatus;
      policy_rule: string;
      reason: string;
      audit_id: string;
    };

/**
 * Updates a grievance status and writes an audit log.
 * REFUSES to set RESOLVED_PENDING_CONFIRMATION or CLOSED when actor is AI_SYSTEM
 * (or actor_type is AI) on any sensitive or non-auto-resolution-allowed case.
 */
export async function update_status(
  input: UpdateStatusInput
): Promise<UpdateStatusResult> {
  const supabase = getSupabaseServer();
  const { actor, actor_type, isAi } = resolveActor(input);

  const { data: grievance, error: grvError } = await supabase
    .from("grievances")
    .select("id, category_id, sensitive, identity_hiding, status")
    .eq("id", input.grievance_id)
    .single();

  if (grvError || !grievance) {
    throw new Error(
      `update_status: grievance not found (${grvError?.message ?? input.grievance_id}).`
    );
  }

  const currentStatus = grievance.status as GrievanceStatus;

  // Check safety rules inside the tool code before touching the database row.
  if (isAi && AI_BLOCKED_CLOSE_STATUSES.has(input.status)) {
    let categorySensitive = false;
    let categoryAutoResolutionAllowed = false;
    let categoryLookupMissing = false;

    if (grievance.category_id) {
      const { data: category, error: catError } = await supabase
        .from("categories")
        .select("category_id, sensitive, auto_resolution_allowed")
        .eq("category_id", grievance.category_id)
        .maybeSingle();

      if (catError || !category) {
        categoryLookupMissing = true;
      } else {
        categorySensitive = category.sensitive === true;
        categoryAutoResolutionAllowed = category.auto_resolution_allowed === true;
      }
    }

    const refusalRules: string[] = [];

    if (grievance.sensitive === true || categorySensitive) {
      refusalRules.push("sensitive=true");
    }

    if (grievance.category_id && categoryLookupMissing) {
      refusalRules.push("category_policy_missing");
    } else if (grievance.category_id && !categoryAutoResolutionAllowed) {
      refusalRules.push("auto_resolution_allowed=false");
    }

    if (refusalRules.length > 0) {
      const policyRule = `Rule: ${refusalRules.join(", ")} -> AI_SYSTEM refused ${input.status}`;
      const reason = `REFUSED: AI_SYSTEM is not allowed to set status to ${input.status} (${refusalRules.join(", ")}). A human officer must review and handle this grievance.`;

      const audit = await writeAudit({
        grievance_id: input.grievance_id,
        actor,
        actor_type,
        model: input.model ?? null,
        confidence: input.confidence ?? null,
        action: "STATUS_CHANGE_REFUSED",
        tool: "update_status",
        policy_rule: policyRule,
        reasoning:
          input.reasoning ??
          `Blocked AI transition from ${currentStatus} to ${input.status} due to policy rules: ${refusalRules.join(", ")}.`,
        details: {
          current_status: currentStatus,
          attempted_status: input.status,
          category_id: grievance.category_id,
          grievance_sensitive: grievance.sensitive,
          category_sensitive: categorySensitive,
          auto_resolution_allowed: categoryLookupMissing
            ? null
            : categoryAutoResolutionAllowed,
          refused: true,
        },
      });

      return {
        ok: false,
        refused: true,
        grievance_id: input.grievance_id,
        current_status: currentStatus,
        attempted_status: input.status,
        policy_rule: policyRule,
        reason,
        audit_id: audit.id,
      };
    }
  }

  const updateFields: Record<string, unknown> = {
    status: input.status,
    last_status_actor: actor,
  };

  if (input.resolution_note !== undefined) {
    updateFields.resolution_note = input.resolution_note;
  }

  if (AI_BLOCKED_CLOSE_STATUSES.has(input.status)) {
    updateFields.resolved_at = new Date().toISOString();
  }

  const { error: updateError } = await supabase
    .from("grievances")
    .update(updateFields)
    .eq("id", input.grievance_id);

  if (updateError) {
    throw new Error(`update_status failed: ${updateError.message}`);
  }

  const policyRule =
    input.policy_rule ??
    (isAi
      ? `Rule: status transition ${currentStatus} -> ${input.status} allowed`
      : `Rule: human/citizen actor status transition ${currentStatus} -> ${input.status}`);

  const audit = await writeAudit({
    grievance_id: input.grievance_id,
    actor,
    actor_type,
    model: input.model ?? null,
    confidence: input.confidence ?? null,
    action: "STATUS_CHANGE",
    tool: "update_status",
    policy_rule: policyRule,
    reasoning:
      input.reasoning ??
      `Updated status from ${currentStatus} to ${input.status}.`,
    details: {
      previous_status: currentStatus,
      new_status: input.status,
      has_resolution_note: Boolean(input.resolution_note),
    },
  });

  return {
    ok: true,
    refused: false,
    grievance_id: input.grievance_id,
    previous_status: currentStatus,
    status: input.status,
    audit_id: audit.id,
  };
}

// ============================================================================
// 3. create_work_order (POSTs to /api/mock-webhook)
// ============================================================================

export interface CreateWorkOrderInput extends ToolAuditContext {
  grievance_id: string;
  department_id?: string | null;
  type?: WorkOrderType;
  /** Optional non-PII AI summary recommendation. */
  summary?: string | null;
  /** Optional base URL for the app server (defaults to APP_BASE_URL or http://localhost:3000). */
  base_url?: string;
}

export type CreateWorkOrderResult =
  | {
      ok: true;
      work_order_id: string;
      webhook_id: string | null;
      webhook_status: number;
      type: WorkOrderType;
      audit_id: string;
    }
  | {
      ok: false;
      error: string;
      webhook_status: number | null;
      type: WorkOrderType;
      audit_id: string;
    };

/**
 * Sends a mock work order webhook POST to /api/mock-webhook, which stores it
 * in `work_orders`. No personal data (names/phones/emails) is sent.
 */
export async function create_work_order(
  input: CreateWorkOrderInput
): Promise<CreateWorkOrderResult> {
  const supabase = getSupabaseServer();
  const { actor, actor_type } = resolveActor(input);
  const workOrderType: WorkOrderType = input.type ?? "ASSIGNMENT";

  const { data: grievance, error: grvError } = await supabase
    .from("grievances")
    .select(
      "id, ref_no, category_id, department_id, taluka, locality, priority, status, sensitive, identity_hiding"
    )
    .eq("id", input.grievance_id)
    .single();

  if (grvError || !grievance) {
    throw new Error(
      `create_work_order: grievance not found (${grvError?.message ?? input.grievance_id}).`
    );
  }

  const departmentId = input.department_id ?? grievance.department_id;
  if (!departmentId) {
    throw new Error(
      "create_work_order: department_id is required when grievance is not yet assigned."
    );
  }

  const { data: department, error: deptError } = await supabase
    .from("departments")
    .select("department_id, department_name, mock_webhook_id")
    .eq("department_id", departmentId)
    .single();

  if (deptError || !department) {
    throw new Error(
      `create_work_order: department not found (${deptError?.message ?? departmentId}).`
    );
  }

  const payload = {
    grievance_id: grievance.id,
    ref_no: grievance.ref_no,
    department_id: department.department_id,
    department_name: department.department_name,
    webhook_id: department.mock_webhook_id,
    type: workOrderType,
    category_id: grievance.category_id,
    taluka: grievance.taluka,
    locality: grievance.identity_hiding ? null : grievance.locality,
    priority: grievance.priority,
    status: grievance.status,
    sensitive: grievance.sensitive,
    summary: input.summary ?? null,
    created_by: actor,
    created_at: new Date().toISOString(),
  };

  const endpoint = `${resolveWebhookBaseUrl(input.base_url)}/api/mock-webhook`;

  let responseStatus: number | null = null;
  let workOrderId: string | null = null;
  let errorMessage: string | null = null;

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    responseStatus = response.status;
    const responseBody = (await response.json().catch(() => null)) as {
      id?: string;
      error?: string;
    } | null;

    if (!response.ok || !responseBody?.id) {
      errorMessage =
        responseBody?.error ??
        `Mock webhook returned HTTP ${response.status}.`;
    } else {
      workOrderId = responseBody.id;
    }
  } catch (err) {
    errorMessage =
      err instanceof Error ? err.message : "Failed to reach /api/mock-webhook.";
  }

  if (errorMessage || !workOrderId) {
    const audit = await writeAudit({
      grievance_id: input.grievance_id,
      actor,
      actor_type,
      model: input.model ?? null,
      confidence: input.confidence ?? null,
      action: "CREATE_WORK_ORDER_FAILED",
      tool: "create_work_order",
      policy_rule:
        input.policy_rule ?? "Rule: work order dispatched via mock webhook",
      reasoning:
        input.reasoning ??
        `Failed to dispatch ${workOrderType} work order to department ${department.department_id}.`,
      details: {
        department_id: department.department_id,
        webhook_id: department.mock_webhook_id,
        type: workOrderType,
        webhook_status: responseStatus,
        error: errorMessage,
      },
    });

    return {
      ok: false,
      error: errorMessage ?? "Unknown webhook error.",
      webhook_status: responseStatus,
      type: workOrderType,
      audit_id: audit.id,
    };
  }

  const audit = await writeAudit({
    grievance_id: input.grievance_id,
    actor,
    actor_type,
    model: input.model ?? null,
    confidence: input.confidence ?? null,
    action: "CREATE_WORK_ORDER",
    tool: "create_work_order",
    policy_rule:
      input.policy_rule ?? "Rule: work order dispatched via mock webhook",
    reasoning:
      input.reasoning ??
      `Created ${workOrderType} work order for department ${department.department_id} via mock webhook.`,
    details: {
      work_order_id: workOrderId,
      department_id: department.department_id,
      webhook_id: department.mock_webhook_id,
      type: workOrderType,
      webhook_status: responseStatus,
    },
  });

  return {
    ok: true,
    work_order_id: workOrderId,
    webhook_id: department.mock_webhook_id,
    webhook_status: responseStatus ?? 200,
    type: workOrderType,
    audit_id: audit.id,
  };
}

// ============================================================================
// 4. send_notification (simulated — writes DB row only, sends nothing real)
// ============================================================================

export interface SendNotificationInput extends ToolAuditContext {
  grievance_id: string;
  channel?: NotificationChannel;
  message: string;
}

export interface SendNotificationResult {
  ok: true;
  notification_id: string;
  grievance_id: string;
  channel: NotificationChannel;
  simulated: true;
  audit_id: string;
}

/**
 * Records a SIMULATED notification row in `notifications`.
 * Nothing real (no email, SMS, or WhatsApp) is ever sent.
 */
export async function send_notification(
  input: SendNotificationInput
): Promise<SendNotificationResult> {
  const supabase = getSupabaseServer();
  const { actor, actor_type } = resolveActor(input);
  const channel: NotificationChannel = input.channel ?? "IN_APP";
  const message = input.message.trim();

  if (!message) {
    throw new Error("send_notification requires a non-empty message.");
  }

  const { data: notification, error } = await supabase
    .from("notifications")
    .insert({
      grievance_id: input.grievance_id,
      channel,
      message,
      simulated: true, // Always simulated; never send real messages.
    })
    .select("id")
    .single();

  if (error || !notification) {
    throw new Error(
      `send_notification failed: ${error?.message ?? "no row returned"}`
    );
  }

  // Do not copy message content into audit `reasoning` in case it mentions user details.
  const audit = await writeAudit({
    grievance_id: input.grievance_id,
    actor,
    actor_type,
    model: input.model ?? null,
    confidence: input.confidence ?? null,
    action: "SEND_NOTIFICATION",
    tool: "send_notification",
    policy_rule:
      input.policy_rule ?? "Rule: notifications are simulated only (DB row)",
    reasoning:
      input.reasoning ??
      `Recorded simulated ${channel} notification (${notification.id}).`,
    details: {
      notification_id: notification.id,
      channel,
      simulated: true,
    },
  });

  return {
    ok: true,
    notification_id: notification.id,
    grievance_id: input.grievance_id,
    channel,
    simulated: true,
    audit_id: audit.id,
  };
}

// ============================================================================
// 5. escalate
// ============================================================================

export interface EscalateInput extends ToolAuditContext {
  grievance_id: string;
  /** Non-PII reason for escalation (e.g. "SLA risk HIGH", "repeated unresolved issue"). */
  reason: string;
  target_priority?: GrievancePriority;
  /** When true, also sends an ESCALATION work order to /api/mock-webhook. */
  send_webhook?: boolean;
  base_url?: string;
}

export interface EscalateResult {
  ok: true;
  grievance_id: string;
  previous_priority: string | null;
  priority: GrievancePriority;
  notification_id: string;
  work_order_id: string | null;
  audit_id: string;
}

/**
 * Escalates a grievance by raising its priority, setting risk_level='HIGH',
 * recording a simulated IN_APP alert notification, optionally dispatching an
 * ESCALATION mock work order, and writing an audit log.
 */
export async function escalate(input: EscalateInput): Promise<EscalateResult> {
  const supabase = getSupabaseServer();
  const { actor, actor_type } = resolveActor(input);
  const reason = input.reason.trim();

  if (!reason) {
    throw new Error("escalate requires a non-empty reason.");
  }

  const { data: grievance, error: grvError } = await supabase
    .from("grievances")
    .select("id, ref_no, department_id, priority, status")
    .eq("id", input.grievance_id)
    .single();

  if (grvError || !grievance) {
    throw new Error(
      `escalate: grievance not found (${grvError?.message ?? input.grievance_id}).`
    );
  }

  const previousPriority = grievance.priority as string | null;
  const nextPriority: GrievancePriority =
    input.target_priority ?? raisePriorityOneStep(previousPriority);

  const { error: updateError } = await supabase
    .from("grievances")
    .update({
      priority: nextPriority,
      risk_level: "HIGH",
    })
    .eq("id", input.grievance_id);

  if (updateError) {
    throw new Error(`escalate failed: ${updateError.message}`);
  }

  const { data: notification, error: notifError } = await supabase
    .from("notifications")
    .insert({
      grievance_id: input.grievance_id,
      channel: "IN_APP",
      message: `Escalation alert for ${grievance.ref_no}: priority set to ${nextPriority}. Reason: ${reason}`,
      simulated: true,
    })
    .select("id")
    .single();

  if (notifError || !notification) {
    throw new Error(
      `escalate notification failed: ${notifError?.message ?? "no row returned"}`
    );
  }

  let workOrderId: string | null = null;
  if (input.send_webhook && grievance.department_id) {
    const workOrder = await create_work_order({
      grievance_id: input.grievance_id,
      department_id: grievance.department_id,
      type: "ESCALATION",
      summary: `Escalation: priority raised to ${nextPriority}.`,
      base_url: input.base_url,
      actor,
      actor_type,
      model: input.model ?? null,
      confidence: input.confidence ?? null,
      policy_rule: input.policy_rule ?? "Rule: escalation work order dispatch",
    });

    if (workOrder.ok) {
      workOrderId = workOrder.work_order_id;
    }
  }

  const audit = await writeAudit({
    grievance_id: input.grievance_id,
    actor,
    actor_type,
    model: input.model ?? null,
    confidence: input.confidence ?? null,
    action: "ESCALATE",
    tool: "escalate",
    policy_rule:
      input.policy_rule ?? "Rule: escalate -> priority raised and supervisor alerted",
    reasoning:
      input.reasoning ??
      `Escalated grievance priority from ${previousPriority ?? "unset"} to ${nextPriority}: ${reason}`,
    details: {
      previous_priority: previousPriority,
      new_priority: nextPriority,
      risk_level: "HIGH",
      notification_id: notification.id,
      work_order_id: workOrderId,
      status_at_escalation: grievance.status,
    },
  });

  return {
    ok: true,
    grievance_id: input.grievance_id,
    previous_priority: previousPriority,
    priority: nextPriority,
    notification_id: notification.id,
    work_order_id: workOrderId,
    audit_id: audit.id,
  };
}
