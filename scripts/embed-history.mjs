// Embeds every row in grievance_history where embedding is null (768 dimensions).
// Resumable: re-running skips rows that already have an embedding.
//
// Run:     node --env-file=.env.local scripts/embed-history.mjs
// Dry run: node --env-file=.env.local scripts/embed-history.mjs --dry
// Option:  --batch-size=20   (default 20, max 100)

import { GoogleGenAI } from "@google/genai";
import { createClient } from "@supabase/supabase-js";

const OUTPUT_DIMENSIONS = 768;
const DEFAULT_BATCH_SIZE = 20;
const INTER_BATCH_DELAY_MS = 1000;
const MAX_RETRIES = 6;
const BASE_RETRY_DELAY_MS = 3000;
const MAX_RETRY_DELAY_MS = 60_000;

const DRY = process.argv.includes("--dry");

function parseBatchSize() {
  const arg = process.argv.find((a) => a.startsWith("--batch-size="));
  if (!arg) return DEFAULT_BATCH_SIZE;

  const value = parseInt(arg.split("=")[1], 10);
  if (!Number.isFinite(value) || value < 1 || value > 100) {
    console.error("Invalid --batch-size value. Use a number between 1 and 100.");
    process.exit(1);
  }
  return value;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRateLimitError(err) {
  const status = Number(err?.status ?? err?.code);
  if (status === 429 || status === 503) {
    return true;
  }
  const message = typeof err?.message === "string" ? err.message : String(err);
  return /429|resource_exhausted|rate[\s_-]?limit|quota|too many requests|unavailable|overloaded/i.test(
    message
  );
}

function extractRetryDelayMs(err) {
  const message = typeof err?.message === "string" ? err.message : String(err);
  const jsonMatch = message.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (jsonMatch) {
    return Math.ceil(parseFloat(jsonMatch[1]) * 1000);
  }
  const textMatch = message.match(/retry(?:\s+in|\s+after)?\s+(\d+(?:\.\d+)?)\s*s/i);
  if (textMatch) {
    return Math.ceil(parseFloat(textMatch[1]) * 1000);
  }
  return null;
}

async function withRateLimitRetry(fn, label) {
  let lastError;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (!isRateLimitError(err) || attempt === MAX_RETRIES) {
        throw err;
      }
      const hintedMs = extractRetryDelayMs(err);
      const exponentialMs = BASE_RETRY_DELAY_MS * Math.pow(2, attempt);
      const jitterMs = Math.floor(Math.random() * 500);
      const waitMs = Math.min(MAX_RETRY_DELAY_MS, (hintedMs ?? exponentialMs) + jitterMs);

      console.warn(
        `  [rate-limit] ${label} (attempt ${attempt + 1}/${MAX_RETRIES}). Waiting ${Math.round(
          waitMs / 1000
        )}s...`
      );
      await sleep(waitMs);
    }
  }
  throw lastError;
}

function formatPgVector(values) {
  return `[${values.join(",")}]`;
}

async function main() {
  const batchSize = parseBatchSize();
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseSecretKey = process.env.SUPABASE_SECRET_KEY;
  const geminiApiKey = process.env.GEMINI_API_KEY;
  const embeddingModel = process.env.GEMINI_EMBEDDING_MODEL?.trim();

  if (DRY) {
    console.log(
      `Dry run: batchSize=${batchSize}, outputDimensionality=${OUTPUT_DIMENSIONS}.`
    );
    if (!supabaseUrl || !supabaseSecretKey) {
      console.log(
        "Supabase env vars not loaded. Run with --env-file=.env.local to inspect pending row count."
      );
      return;
    }
    const supabase = createClient(supabaseUrl, supabaseSecretKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { count: total, error: totalErr } = await supabase
      .from("grievance_history")
      .select("grievance_id", { count: "exact", head: true });
    if (totalErr) {
      console.error("Failed to count rows:", totalErr.message);
      process.exit(1);
    }
    const { count: pending, error: pendingErr } = await supabase
      .from("grievance_history")
      .select("grievance_id", { count: "exact", head: true })
      .is("embedding", null);
    if (pendingErr) {
      console.error("Failed to count pending rows:", pendingErr.message);
      process.exit(1);
    }
    console.log(
      `grievance_history: total=${total ?? 0}, already embedded=${(total ?? 0) - (pending ?? 0)}, pending=${pending ?? 0}.`
    );
    return;
  }

  // Validate required env vars without ever printing their values.
  const missing = [];
  if (!supabaseUrl) missing.push("NEXT_PUBLIC_SUPABASE_URL");
  if (!supabaseSecretKey) missing.push("SUPABASE_SECRET_KEY");
  if (!geminiApiKey) missing.push("GEMINI_API_KEY");
  if (!embeddingModel) missing.push("GEMINI_EMBEDDING_MODEL");

  if (missing.length > 0) {
    console.error(
      `Missing environment variable(s): ${missing.join(", ")}. Run with: node --env-file=.env.local scripts/embed-history.mjs`
    );
    process.exit(1);
  }

  const supabase = createClient(supabaseUrl, supabaseSecretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const ai = new GoogleGenAI({ apiKey: geminiApiKey });

  const { count: totalCount, error: totalErr } = await supabase
    .from("grievance_history")
    .select("grievance_id", { count: "exact", head: true });

  if (totalErr) {
    console.error("Failed to count grievance_history:", totalErr.message);
    process.exit(1);
  }

  const { count: pendingCount, error: pendingErr } = await supabase
    .from("grievance_history")
    .select("grievance_id", { count: "exact", head: true })
    .is("embedding", null);

  if (pendingErr) {
    console.error("Failed to count pending embeddings:", pendingErr.message);
    process.exit(1);
  }

  const total = totalCount ?? 0;
  const pending = pendingCount ?? 0;
  const alreadyDone = total - pending;

  console.log(
    `grievance_history: total=${total}, already embedded=${alreadyDone}, remaining=${pending}.`
  );

  if (pending === 0) {
    console.log("Nothing to embed. All rows already have embeddings.");
    return;
  }

  console.log(
    `Starting embedding (batchSize=${batchSize}, dims=${OUTPUT_DIMENSIONS}). Safe to stop and re-run anytime.`
  );

  let embeddedCount = 0;
  let skippedCount = 0;
  let lastId = null;

  while (true) {
    let query = supabase
      .from("grievance_history")
      .select("grievance_id, complaint_text")
      .is("embedding", null)
      .order("grievance_id", { ascending: true })
      .limit(batchSize);

    if (lastId !== null) {
      query = query.gt("grievance_id", lastId);
    }

    const { data: rows, error: fetchErr } = await query;

    if (fetchErr) {
      console.error("Failed to fetch batch:", fetchErr.message);
      process.exit(1);
    }

    if (!rows || rows.length === 0) {
      break;
    }

    lastId = rows[rows.length - 1].grievance_id;

    // Skip rows with empty complaint_text instead of looping forever.
    const validRows = rows.filter(
      (r) => typeof r.complaint_text === "string" && r.complaint_text.trim().length > 0
    );
    const batchSkipped = rows.length - validRows.length;
    skippedCount += batchSkipped;

    if (validRows.length === 0) {
      console.log(`Skipped ${batchSkipped} empty-text row(s) up to ${lastId}.`);
      continue;
    }

    const texts = validRows.map((r) => r.complaint_text.trim());
    const firstId = validRows[0].grievance_id;
    const endId = validRows[validRows.length - 1].grievance_id;

    const response = await withRateLimitRetry(
      () =>
        ai.models.embedContent({
          model: embeddingModel,
          contents: texts,
          config: { outputDimensionality: OUTPUT_DIMENSIONS },
        }),
      `embed batch ${firstId}..${endId}`
    );

    const embeddings = response.embeddings ?? [];
    if (embeddings.length !== validRows.length) {
      console.error(
        `Unexpected embedding count for batch ${firstId}..${endId}: expected ${validRows.length}, got ${embeddings.length}.`
      );
      process.exit(1);
    }

    // Update each row in Supabase so partial progress is saved immediately.
    for (let i = 0; i < validRows.length; i++) {
      const row = validRows[i];
      const values = embeddings[i]?.values;

      if (!Array.isArray(values) || values.length !== OUTPUT_DIMENSIONS) {
        console.error(
          `Invalid embedding length for ${row.grievance_id}: expected ${OUTPUT_DIMENSIONS}, got ${
            values?.length ?? 0
          }.`
        );
        process.exit(1);
      }

      const { error: updateErr } = await supabase
        .from("grievance_history")
        .update({ embedding: formatPgVector(values) })
        .eq("grievance_id", row.grievance_id);

      if (updateErr) {
        console.error(
          `Failed to update embedding for ${row.grievance_id}:`,
          updateErr.message
        );
        process.exit(1);
      }
    }

    embeddedCount += validRows.length;
    const pct = ((embeddedCount / pending) * 100).toFixed(1);
    console.log(
      `[${embeddedCount}/${pending}] Embedded ${firstId}..${endId} (${pct}%)${
        batchSkipped > 0 ? `, skipped ${batchSkipped} empty` : ""
      }`
    );

    // Gentle pause between batches to stay friendly with free-tier rate limits.
    if (rows.length === batchSize) {
      await sleep(INTER_BATCH_DELAY_MS);
    }
  }

  console.log(
    `Done. Embedded=${embeddedCount}, skippedEmpty=${skippedCount}, alreadyDoneBeforeRun=${alreadyDone}.`
  );
}

main().catch((err) => {
  console.error(
    "Embedding script failed:",
    err instanceof Error ? err.message : String(err)
  );
  process.exit(1);
});
