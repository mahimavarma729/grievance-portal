// Tests for Task 4A: policyGate rules and update_status AI refusal guard.
// Run: node --env-file=.env.local scripts/test-gate.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import ts from "typescript";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");

// Resolve `@/...` aliases and transpile local TypeScript modules on the fly
// so this script tests the exact `lib/policyGate.ts`, `lib/audit.ts`, and `lib/tools.ts` code.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const basePath = path.join(projectRoot, specifier.slice(2));
      for (const candidate of [
        `${basePath}.ts`,
        path.join(basePath, "index.ts"),
        basePath,
      ]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return {
            url: pathToFileURL(candidate).href,
            shortCircuit: true,
          };
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith(".ts") && url.startsWith("file:")) {
      const filePath = fileURLToPath(url);
      if (filePath.startsWith(projectRoot)) {
        const source = fs.readFileSync(filePath, "utf8");
        const { outputText } = ts.transpileModule(source, {
          compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2022,
            esModuleInterop: true,
          },
          fileName: filePath,
        });
        return {
          format: "module",
          source: outputText,
          shortCircuit: true,
        };
      }
    }
    return nextLoad(url, context);
  },
});

const { evaluatePolicyGate, getGateConfidenceThreshold } = await import(
  "@/lib/policyGate"
);
const { update_status } = await import("@/lib/tools");

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseSecretKey = process.env.SUPABASE_SECRET_KEY;

if (!supabaseUrl || !supabaseSecretKey) {
  console.error(
    "Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY. Run with: node --env-file=.env.local scripts/test-gate.mjs"
  );
  process.exit(1);
}

const supabase = createClient(supabaseUrl, supabaseSecretKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

let passed = 0;
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log(`PASS: ${name}`);
    });
}

const createdGrievanceIds = [];

try {
  // Load real category rows from Supabase (never hard-coded category IDs).
  const { data: categories, error: catError } = await supabase
    .from("categories")
    .select(
      "category_id, category, subcategory, sensitive, identity_hiding, auto_resolution_allowed"
    )
    .order("category_id", { ascending: true });

  if (catError || !categories || categories.length === 0) {
    throw new Error(
      `Failed to load categories from Supabase: ${catError?.message ?? "empty table"}`
    );
  }

  const sensitiveCategories = categories.filter((c) => c.sensitive === true);
  const autoResDisallowedCategories = categories.filter(
    (c) => c.auto_resolution_allowed === false
  );
  const normalCategories = categories.filter(
    (c) =>
      c.sensitive === false &&
      c.identity_hiding === false &&
      c.auto_resolution_allowed === true
  );

  assert.ok(
    sensitiveCategories.length > 0,
    "Expected at least one sensitive category in the categories table."
  );
  assert.ok(
    autoResDisallowedCategories.length > 0,
    "Expected at least one auto_resolution_allowed=false category in the categories table."
  );
  assert.ok(
    normalCategories.length > 0,
    "Expected at least one normal auto-allowed category in the categories table."
  );

  // 1. Sensitive categories (real DB rows) are never AUTO_ALLOWED.
  await test(
    `All ${sensitiveCategories.length} sensitive categories in DB return HUMAN_REVIEW at confidence 0.99`,
    () => {
      for (const cat of sensitiveCategories) {
        const res = evaluatePolicyGate(cat, 0.99);
        assert.equal(
          res.decision,
          "HUMAN_REVIEW",
          `${cat.category_id} must never be AUTO_ALLOWED`
        );
        assert.match(res.reason, /sensitive=true/);
        assert.match(res.reason, /-> human review/);
      }
    }
  );

  // 2. Identity-hiding-only case is never AUTO_ALLOWED.
  await test("Identity-hiding category returns HUMAN_REVIEW even if sensitive=false and confidence=0.99", () => {
    const res = evaluatePolicyGate(
      {
        category_id: "SYNTHETIC_ID_HIDE",
        sensitive: false,
        identity_hiding: true,
        auto_resolution_allowed: true,
      },
      0.99
    );
    assert.equal(res.decision, "HUMAN_REVIEW");
    assert.equal(res.reason, "Rule: identity_hiding=true -> human review");
  });

  // 3. auto_resolution_allowed=false-only case is never AUTO_ALLOWED.
  await test("auto_resolution_allowed=false category returns HUMAN_REVIEW even if sensitive=false and confidence=0.99", () => {
    const res = evaluatePolicyGate(
      {
        category_id: "SYNTHETIC_NO_AUTO",
        sensitive: false,
        identity_hiding: false,
        auto_resolution_allowed: false,
      },
      0.99
    );
    assert.equal(res.decision, "HUMAN_REVIEW");
    assert.equal(
      res.reason,
      "Rule: auto_resolution_allowed=false -> human review"
    );
  });

  // 4. Low-confidence cases on a normal DB category are never AUTO_ALLOWED.
  await test("Low-confidence cases on a normal DB category return HUMAN_REVIEW", () => {
    const normal = normalCategories[0];
    for (const conf of [0.0, 0.5, 0.79, 0.799]) {
      const res = evaluatePolicyGate(normal, conf, {
        confidenceThreshold: 0.8,
      });
      assert.equal(
        res.decision,
        "HUMAN_REVIEW",
        `confidence=${conf} must return HUMAN_REVIEW`
      );
      assert.match(res.reason, /confidence=/);
      assert.match(res.reason, /< 0\.80/);
      assert.match(res.reason, /-> human review/);
    }

    const nanRes = evaluatePolicyGate(normal, Number.NaN, {
      confidenceThreshold: 0.8,
    });
    assert.equal(nanRes.decision, "HUMAN_REVIEW");
    assert.match(nanRes.reason, /confidence=invalid/);
  });

  // 5. GATE_CONFIDENCE_THRESHOLD env var is respected.
  await test("GATE_CONFIDENCE_THRESHOLD env var overrides default 0.80 threshold", () => {
    const prev = process.env.GATE_CONFIDENCE_THRESHOLD;
    const normal = normalCategories[0];
    try {
      delete process.env.GATE_CONFIDENCE_THRESHOLD;
      assert.equal(getGateConfidenceThreshold(), 0.8);

      process.env.GATE_CONFIDENCE_THRESHOLD = "0.90";
      assert.equal(getGateConfidenceThreshold(), 0.9);
      const res = evaluatePolicyGate(normal, 0.85);
      assert.equal(res.decision, "HUMAN_REVIEW");
      assert.match(res.reason, /confidence=0\.85 < 0\.90/);
    } finally {
      if (prev === undefined) {
        delete process.env.GATE_CONFIDENCE_THRESHOLD;
      } else {
        process.env.GATE_CONFIDENCE_THRESHOLD = prev;
      }
    }
  });

  // 6. Normal DB category at/above threshold is AUTO_ALLOWED.
  await test("Normal DB category with confidence >= threshold returns AUTO_ALLOWED", () => {
    const normal = normalCategories[0];
    const atThreshold = evaluatePolicyGate(normal, 0.8, {
      confidenceThreshold: 0.8,
    });
    assert.equal(atThreshold.decision, "AUTO_ALLOWED");
    assert.match(atThreshold.reason, /-> auto allowed/);

    const above = evaluatePolicyGate(normal, 0.95, {
      confidenceThreshold: 0.8,
    });
    assert.equal(above.decision, "AUTO_ALLOWED");
  });

  // 7. update_status REFUSES AI_SYSTEM close/resolve of a sensitive grievance.
  await test("update_status refuses AI_SYSTEM CLOSED and RESOLVED_PENDING_CONFIRMATION on a sensitive case and writes audit logs", async () => {
    const sensitiveCat = sensitiveCategories[0];

    const { data: grv, error: insertError } = await supabase
      .from("grievances")
      .insert({
        complaint_text:
          "[TEST-4A] Synthetic sensitive grievance for gate refusal check.",
        original_language: "en",
        category_id: sensitiveCat.category_id,
        sensitive: true,
        identity_hiding: sensitiveCat.identity_hiding,
        ai_confidence: 0.99,
        gate_decision: "HUMAN_REVIEW",
        gate_reason: "Rule: sensitive=true -> human review",
        status: "HUMAN_REVIEW",
        priority: "CRITICAL",
      })
      .select("id, status")
      .single();

    if (insertError || !grv) {
      throw new Error(
        `Failed to create temporary sensitive grievance: ${insertError?.message}`
      );
    }
    createdGrievanceIds.push(grv.id);

    const closeAttempt = await update_status({
      grievance_id: grv.id,
      status: "CLOSED",
      actor: "AI_SYSTEM",
      actor_type: "AI",
      model: "test-model",
      confidence: 0.99,
    });
    assert.equal(closeAttempt.ok, false);
    assert.equal(closeAttempt.refused, true);
    assert.match(closeAttempt.policy_rule, /sensitive=true/);
    assert.match(closeAttempt.reason, /REFUSED/i);

    const resolveAttempt = await update_status({
      grievance_id: grv.id,
      status: "RESOLVED_PENDING_CONFIRMATION",
      actor: "AI_SYSTEM",
      actor_type: "AI",
      model: "test-model",
      confidence: 0.99,
    });
    assert.equal(resolveAttempt.ok, false);
    assert.equal(resolveAttempt.refused, true);
    assert.match(resolveAttempt.policy_rule, /sensitive=true/);

    // Verify DB row status stayed HUMAN_REVIEW.
    const { data: after, error: readError } = await supabase
      .from("grievances")
      .select("status")
      .eq("id", grv.id)
      .single();

    if (readError || !after) {
      throw new Error(`Failed to re-read grievance: ${readError?.message}`);
    }
    assert.equal(after.status, "HUMAN_REVIEW");

    // Verify refusal audit logs were written.
    const { data: audits, error: auditError } = await supabase
      .from("audit_logs")
      .select("id, actor, actor_type, action, tool, policy_rule")
      .eq("grievance_id", grv.id);

    if (auditError || !audits) {
      throw new Error(`Failed to read audit_logs: ${auditError?.message}`);
    }
    assert.equal(audits.length, 2);
    for (const row of audits) {
      assert.equal(row.actor, "AI_SYSTEM");
      assert.equal(row.actor_type, "AI");
      assert.equal(row.action, "STATUS_CHANGE_REFUSED");
      assert.equal(row.tool, "update_status");
    }
  });

  // 8. update_status also refuses AI_SYSTEM close when grievance.sensitive=false
  //    but its category row has auto_resolution_allowed=false.
  await test("update_status refuses AI_SYSTEM close when category.auto_resolution_allowed=false even if grievance.sensitive=false", async () => {
    const noAutoCat = autoResDisallowedCategories[0];

    const { data: grv, error: insertError } = await supabase
      .from("grievances")
      .insert({
        complaint_text:
          "[TEST-4A] Synthetic non-auto-res grievance for gate refusal check.",
        original_language: "en",
        category_id: noAutoCat.category_id,
        sensitive: false,
        identity_hiding: false,
        ai_confidence: 0.99,
        gate_decision: "HUMAN_REVIEW",
        gate_reason: "Rule: auto_resolution_allowed=false -> human review",
        status: "HUMAN_REVIEW",
        priority: "HIGH",
      })
      .select("id")
      .single();

    if (insertError || !grv) {
      throw new Error(
        `Failed to create temporary no-auto-res grievance: ${insertError?.message}`
      );
    }
    createdGrievanceIds.push(grv.id);

    const attempt = await update_status({
      grievance_id: grv.id,
      status: "CLOSED",
      actor: "AI_SYSTEM",
      actor_type: "AI",
    });

    assert.equal(attempt.ok, false);
    assert.equal(attempt.refused, true);
    assert.match(attempt.policy_rule, /auto_resolution_allowed=false/);
  });

  console.log(`\nALL ${passed} TESTS PASSED.`);
} finally {
  // Always clean up temporary test rows so the database stays clean.
  if (createdGrievanceIds.length > 0) {
    await supabase
      .from("audit_logs")
      .delete()
      .in("grievance_id", createdGrievanceIds);
    await supabase.from("grievances").delete().in("id", createdGrievanceIds);
  }
}
