// Pure Policy Gate logic.
// Evaluates whether a grievance may proceed automatically (AUTO_ALLOWED)
// or must go to human review (HUMAN_REVIEW).
//
// IMPORTANT:
// - NEVER hard-code a list of sensitive categories. Always pass the row read
//   from the `categories` table.
// - No database calls, no network calls, no side effects.

export type PolicyGateDecision = "AUTO_ALLOWED" | "HUMAN_REVIEW";

/**
 * Subset of columns from the `categories` table needed by the policy gate.
 */
export interface PolicyCategoryRow {
  category_id?: string | null;
  sensitive: boolean;
  identity_hiding: boolean;
  auto_resolution_allowed: boolean;
}

export interface PolicyGateResult {
  decision: PolicyGateDecision;
  reason: string;
}

export interface PolicyGateOptions {
  /** Override threshold for testing; defaults to GATE_CONFIDENCE_THRESHOLD or 0.80. */
  confidenceThreshold?: number;
}

export const DEFAULT_GATE_CONFIDENCE_THRESHOLD = 0.8;

/**
 * Reads the confidence threshold from GATE_CONFIDENCE_THRESHOLD (default 0.80).
 * Falls back safely to 0.80 if unset, non-numeric, or outside [0, 1].
 */
export function getGateConfidenceThreshold(rawValue?: string): number {
  const raw =
    rawValue ??
    (typeof process !== "undefined"
      ? process.env?.GATE_CONFIDENCE_THRESHOLD
      : undefined);

  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_GATE_CONFIDENCE_THRESHOLD;
  }

  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    return DEFAULT_GATE_CONFIDENCE_THRESHOLD;
  }

  return parsed;
}

function formatThreshold(value: number): string {
  return value.toFixed(2);
}

// Avoid rounding a value like 0.799 up to "0.80" when comparing against 0.80.
function formatConfidenceForComparison(
  confidence: number,
  threshold: number
): string {
  const fixed2 = confidence.toFixed(2);
  if (Number(fixed2) === threshold && confidence !== threshold) {
    return String(confidence);
  }
  return fixed2;
}

/**
 * Pure policy gate check.
 *
 * Returns HUMAN_REVIEW if ANY of the following hold:
 *   - category.sensitive is true
 *   - category.identity_hiding is true
 *   - category.auto_resolution_allowed is false (or not strictly true)
 *   - confidence is invalid or < threshold (GATE_CONFIDENCE_THRESHOLD, default 0.80)
 *
 * Otherwise returns AUTO_ALLOWED.
 * The returned `reason` always names the exact rule(s) that applied.
 */
export function evaluatePolicyGate(
  category: PolicyCategoryRow,
  confidence: number,
  options: PolicyGateOptions = {}
): PolicyGateResult {
  const threshold =
    options.confidenceThreshold !== undefined &&
    Number.isFinite(options.confidenceThreshold) &&
    options.confidenceThreshold >= 0 &&
    options.confidenceThreshold <= 1
      ? options.confidenceThreshold
      : getGateConfidenceThreshold();

  const triggeredRules: string[] = [];

  if (category.sensitive === true) {
    triggeredRules.push("sensitive=true");
  }

  if (category.identity_hiding === true) {
    triggeredRules.push("identity_hiding=true");
  }

  if (category.auto_resolution_allowed !== true) {
    triggeredRules.push("auto_resolution_allowed=false");
  }

  const thresholdText = formatThreshold(threshold);

  if (
    typeof confidence !== "number" ||
    !Number.isFinite(confidence) ||
    confidence < 0 ||
    confidence > 1
  ) {
    triggeredRules.push("confidence=invalid");
  } else if (confidence < threshold) {
    const confidenceText = formatConfidenceForComparison(confidence, threshold);
    triggeredRules.push(`confidence=${confidenceText} < ${thresholdText}`);
  }

  if (triggeredRules.length > 0) {
    return {
      decision: "HUMAN_REVIEW",
      reason: `Rule: ${triggeredRules.join(", ")} -> human review`,
    };
  }

  const confidenceText = formatConfidenceForComparison(confidence, threshold);
  return {
    decision: "AUTO_ALLOWED",
    reason: `Rule: sensitive=false, identity_hiding=false, auto_resolution_allowed=true, confidence=${confidenceText} >= ${thresholdText} -> auto allowed`,
  };
}
