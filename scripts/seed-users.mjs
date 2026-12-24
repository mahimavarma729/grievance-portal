// Inserts demo users into app_users with bcrypt-hashed passwords.
// Run:     node --env-file=.env.local scripts/seed-users.mjs
// Dry run: node scripts/seed-users.mjs --dry
//
// Reads department names from the departments table (no hard-coded dept names).
// Safe to re-run: existing rows with matching email/mobile are skipped (never overwritten).

import bcrypt from "bcryptjs";
import { createClient } from "@supabase/supabase-js";

const DRY = process.argv.includes("--dry");
const DEMO_PASSWORD = "Demo@123";
const BCRYPT_ROUNDS = 10;
const STAFF_DEPARTMENT_IDS = ["D001", "D002", "D003"];

async function main() {
  // Hash the demo password once per user (each hash gets its own random salt).
  const hashPassword = () => bcrypt.hash(DEMO_PASSWORD, BCRYPT_ROUNDS);

  if (DRY) {
    console.log("Dry run: validating demo user definitions (no DB writes).");
    const previewUsers = [
      { name: "Demo Citizen", role: "citizen", mobile: "9999900001" },
      ...STAFF_DEPARTMENT_IDS.map((deptId) => ({
        name: `${deptId} Staff (Demo)`,
        role: "department_staff",
        email: `${deptId.toLowerCase()}@demo.gov`,
        department_id: deptId,
      })),
      { name: "Demo Officer", role: "officer", email: "officer@demo.gov" },
      {
        name: "Demo Supervisor",
        role: "supervisor",
        email: "supervisor@demo.gov",
      },
    ];
    for (const u of previewUsers) {
      console.log("  -", JSON.stringify(u));
    }
    const sampleHash = await hashPassword();
    console.log(
      `bcrypt check ok (hash length=${sampleHash.length}, startsWith=${sampleHash.slice(0, 4)}).`
    );
    return;
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseSecretKey = process.env.SUPABASE_SECRET_KEY;

  if (!supabaseUrl || !supabaseSecretKey) {
    console.error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY. Run with: node --env-file=.env.local scripts/seed-users.mjs"
    );
    process.exit(1);
  }

  const supabase = createClient(supabaseUrl, supabaseSecretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Look up department names from the database so this script stays data-driven.
  const { data: departments, error: deptError } = await supabase
    .from("departments")
    .select("department_id, department_name")
    .in("department_id", STAFF_DEPARTMENT_IDS);

  if (deptError) {
    console.error("Failed to read departments:", deptError.message);
    process.exit(1);
  }

  const deptMap = new Map(
    (departments ?? []).map((d) => [d.department_id, d.department_name])
  );

  for (const deptId of STAFF_DEPARTMENT_IDS) {
    if (!deptMap.has(deptId)) {
      console.error(
        `Department ${deptId} not found in departments table. Run scripts/seed.mjs first.`
      );
      process.exit(1);
    }
  }

  // 1. Seed the demo citizen (unique key: mobile).
  const citizenRow = {
    name: "Demo Citizen",
    role: "citizen",
    email: null,
    mobile: "9999900001",
    password_hash: await hashPassword(),
    department_id: null,
  };

  const { error: citizenError } = await supabase
    .from("app_users")
    .upsert(citizenRow, { onConflict: "mobile", ignoreDuplicates: true });

  if (citizenError) {
    console.error("Failed to seed citizen:", citizenError.message);
    process.exit(1);
  }
  console.log("Seeded citizen: 9999900001 (role: citizen)");

  // 2. Seed staff, officer, and supervisor (unique key: email).
  const staffAndAdminRows = await Promise.all([
    ...STAFF_DEPARTMENT_IDS.map(async (deptId) => ({
      name: `${deptMap.get(deptId)} Staff`,
      role: "department_staff",
      email: `${deptId.toLowerCase()}@demo.gov`,
      mobile: null,
      password_hash: await hashPassword(),
      department_id: deptId,
    })),
    {
      name: "Demo Grievance Officer",
      role: "officer",
      email: "officer@demo.gov",
      mobile: null,
      password_hash: await hashPassword(),
      department_id: null,
    },
    {
      name: "Demo Supervisor",
      role: "supervisor",
      email: "supervisor@demo.gov",
      mobile: null,
      password_hash: await hashPassword(),
      department_id: null,
    },
  ]);

  const { error: emailUsersError } = await supabase
    .from("app_users")
    .upsert(staffAndAdminRows, { onConflict: "email", ignoreDuplicates: true });

  if (emailUsersError) {
    console.error(
      "Failed to seed department/officer/supervisor users:",
      emailUsersError.message
    );
    process.exit(1);
  }

  for (const row of staffAndAdminRows) {
    console.log(
      `Seeded ${row.email} (role: ${row.role}${
        row.department_id ? `, dept: ${row.department_id}` : ""
      })`
    );
  }

  console.log("Done. All demo users are ready (demo password is set).");
}

main().catch((err) => {
  console.error("Unexpected error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
