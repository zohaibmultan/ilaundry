/**
 * Idempotent Non-Destructive Migration:
 * Creates tbl_default_job_types (Super Admin Default Job Maps without store_id/pricing)
 * and tbl_default_addons (Super Admin Default Add-ons without store_ID/pricing),
 * and performs a one-time idempotent seed from 'Demo Cleaners' (store_id = 24)
 * when each table is empty.
 */
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../../config.env") });

const {
  ensureDefaultJobTypesTable,
  seedDefaultJobTypesFromDemoCleanersIfEmpty,
} = require("../../middelwer/defaultJobTypesHelper");
const {
  ensureDefaultAddonsTable,
  seedDefaultAddonsFromDemoCleanersIfEmpty,
} = require("../../middelwer/defaultAddonsHelper");
const { mySqlQury } = require("../../middelwer/db");

async function run() {
  console.log("🚀 Running migration: add_default_job_maps_and_addons_tables...");

  await ensureDefaultJobTypesTable();
  console.log("  ✔ Verified tbl_default_job_types table exists.");

  const jtSeed = await seedDefaultJobTypesFromDemoCleanersIfEmpty();
  if (jtSeed.seeded) {
    console.log(
      `  ✔ Seeded ${jtSeed.inserted} default job map(s) (${jtSeed.parentCount} parents + ${jtSeed.subTypeCount} sub-types) from Demo Cleaners.`
    );
  } else {
    console.log(
      `  ✔ tbl_default_job_types already populated (${jtSeed.existingCount} rows) — skipped seed.`
    );
  }

  await ensureDefaultAddonsTable();
  console.log("  ✔ Verified tbl_default_addons table exists.");

  const addonSeed = await seedDefaultAddonsFromDemoCleanersIfEmpty();
  if (addonSeed.seeded) {
    console.log(
      `  ✔ Seeded ${addonSeed.inserted} unpriced default add-on(s) from Demo Cleaners.`
    );
  } else {
    console.log(
      `  ✔ tbl_default_addons already populated (${addonSeed.existingCount} rows) — skipped seed.`
    );
  }

  const [jtSummary] = await mySqlQury(
    `SELECT
       COUNT(*) AS total,
       SUM(CASE WHEN parent_id IS NULL THEN 1 ELSE 0 END) AS roots,
       SUM(CASE WHEN parent_id IS NOT NULL THEN 1 ELSE 0 END) AS subtypes,
       SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active_cnt
     FROM tbl_default_job_types`
  );
  const [addonSummary] = await mySqlQury(
    `SELECT
       COUNT(*) AS total,
       SUM(CASE WHEN status = '0' THEN 1 ELSE 0 END) AS active_cnt
     FROM tbl_default_addons`
  );

  console.log(
    `✅ Migration complete. Default Job Maps: ${jtSummary.total} (${jtSummary.roots} parents, ${jtSummary.subtypes} sub-types, ${jtSummary.active_cnt} active). Default Add-ons: ${addonSummary.total} (${addonSummary.active_cnt} active).`
  );
  process.exit(0);
}

run().catch((err) => {
  console.error("❌ Migration failed:", err);
  process.exit(1);
});
