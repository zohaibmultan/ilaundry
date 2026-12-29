/**
 * Idempotent Non-Destructive Migration:
 * Creates tbl_default_services (Super Admin master default service items without job mapping/pricing)
 * and performs a one-time deduplicated seed from existing tbl_services rows when empty.
 */
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../../config.env") });

const {
  ensureDefaultServicesTable,
  seedDefaultServicesFromExistingIfEmpty,
} = require("../../middelwer/defaultServicesHelper");
const { mySqlQury } = require("../../middelwer/db");

async function run() {
  console.log("🚀 Running migration: add_default_services_table...");
  await ensureDefaultServicesTable();
  console.log("  ✔ Verified tbl_default_services table exists.");

  const seedResult = await seedDefaultServicesFromExistingIfEmpty();
  if (seedResult.seeded) {
    console.log(`  ✔ Seeded ${seedResult.inserted} unique default service item(s) from tbl_services (no job mapping / no pricing).`);
  } else {
    console.log(`  ✔ tbl_default_services already populated (${seedResult.existingCount} rows) — skipped seed.`);
  }

  const [summary] = await mySqlQury(
    "SELECT COUNT(*) AS total, SUM(CASE WHEN status = '0' THEN 1 ELSE 0 END) AS active_cnt FROM tbl_default_services"
  );
  console.log(`✅ Migration complete. Total: ${summary.total}, Active: ${summary.active_cnt || 0}.`);
  process.exit(0);
}

run().catch((err) => {
  console.error("❌ Migration failed:", err);
  process.exit(1);
});
