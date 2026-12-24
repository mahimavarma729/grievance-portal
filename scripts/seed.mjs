// Loads the 3 CSV files into Supabase.
// Run: node --env-file=.env.local scripts/seed.mjs
// Dry run: node scripts/seed.mjs --dry

import fs from "node:fs";
import Papa from "papaparse";
import { createClient } from "@supabase/supabase-js";

const DRY = process.argv.includes("--dry");

const TABLES = [
  {
    table: "departments",
    file: "data/department_directory.csv",
    bools: ["is_real_contact"],
    ints: [],
    key: "department_id",
  },
  {
    table: "categories",
    file: "data/grievance_category_master.csv",
    bools: ["sensitive", "identity_hiding", "auto_resolution_allowed"],
    ints: ["sla_days"],
    key: "category_id",
  },
  {
    table: "grievance_history",
    file: "data/mock_grievance_history.csv",
    bools: ["sensitive", "identity_hiding", "ai_auto_closed"],
    ints: ["sla_days"],
    dates: ["submission_date", "resolution_date"],
    key: "grievance_id",
  },
];

function readCsv(path) {
  const text = fs.readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  const { data, errors } = Papa.parse(text, {
    header: true,
    skipEmptyLines: true,
  });

  if (errors.length) {
    console.warn("CSV warnings in", path, errors.slice(0, 3));
  }

  return data;
}

// Convert DD-MM-YYYY or DD/MM/YYYY into YYYY-MM-DD.
function normalizeDate(value) {
  const val = String(value).trim();

  const match = val.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);

  if (match) {
    const [, day, month, year] = match;
    return `${year}-${month}-${day}`;
  }

  // Already in YYYY-MM-DD format.
  if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
    return val;
  }

  throw new Error(`Unsupported date format: ${val}`);
}

function clean(row, bools, ints, dates = []) {
  const out = {};

  for (const [k, v] of Object.entries(row)) {
    const val = typeof v === "string" ? v.trim() : v;

    if (val === "" || val === undefined) {
      out[k] = null;
    } else if (bools.includes(k)) {
      out[k] = String(val).toLowerCase() === "true";
    } else if (ints.includes(k)) {
      out[k] = parseInt(val, 10);
    } else if (dates.includes(k)) {
      out[k] = normalizeDate(val);
    } else {
      out[k] = val;
    }
  }

  return out;
}

const supabase = DRY
  ? null
  : createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SECRET_KEY,
    );

for (const t of TABLES) {
  if (!fs.existsSync(t.file)) {
    console.error(`Missing file: ${t.file}`);
    process.exit(1);
  }

  const rows = readCsv(t.file).map((r) =>
    clean(r, t.bools, t.ints, t.dates || []),
  );

  const ids = new Set(rows.map((r) => r[t.key]));

  if (ids.size !== rows.length) {
    console.error(`Duplicate IDs in ${t.file}`);
    process.exit(1);
  }

  console.log(
    `${t.table}: ${rows.length} rows read. Example:`,
    JSON.stringify(rows[0]).slice(0, 160),
  );

  if (DRY) continue;

  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await supabase
      .from(t.table)
      .upsert(rows.slice(i, i + 200), { onConflict: t.key });

    if (error) {
      console.error(`Insert failed for ${t.table}:`, error.message);
      process.exit(1);
    }
  }

  console.log(`  -> ${t.table} loaded.`);
}

console.log(DRY ? "Dry run finished: files look fine." : "All data loaded.");
