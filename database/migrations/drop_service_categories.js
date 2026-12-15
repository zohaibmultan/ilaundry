/**
 * Migration (User-Approved Option B): Remove legacy Service Categories & Service Sub-Categories.
 * Idempotently drops:
 *  - Any foreign keys referencing tbl_service_category / tbl_service_subcategory
 *  - tbl_services.subcategory_id and tbl_services.category_id columns
 *  - tbl_service_subcategory and tbl_service_category tables
 *
 * Run: node database/migrations/drop_service_categories.js
 */
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../../config.env") });
const mysql = require("mysql2/promise");

async function run() {
  const dbName = (process.env.DB_NAME || "iclezgkg_icleaners").replace(/['"]/g, "").trim();
  const conn = await mysql.createConnection({
    host: (process.env.DB_HOST || "127.0.0.1").replace(/['"]/g, "").trim(),
    port: Number(String(process.env.DB_PORT || "3306").replace(/['"]/g, "").trim()) || 3306,
    user: (process.env.DB_USER || "root").replace(/['"]/g, "").trim(),
    password: process.env.DB_PASSWORD !== undefined ? String(process.env.DB_PASSWORD).replace(/^["']|["']$/g, "") : "",
    database: dbName,
    connectTimeout: 8000,
  });

  console.log("=== Dropping Legacy Service Categories & Sub-Categories ===");

  // 1. Drop any foreign keys pointing to tbl_service_category / tbl_service_subcategory
  const [fks] = await conn.query(
    `SELECT TABLE_NAME, CONSTRAINT_NAME
     FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE
     WHERE TABLE_SCHEMA = ?
       AND REFERENCED_TABLE_NAME IN ('tbl_service_category', 'tbl_service_subcategory')`,
    [dbName]
  );
  for (const fk of fks || []) {
    await conn.query(`ALTER TABLE \`${fk.TABLE_NAME}\` DROP FOREIGN KEY \`${fk.CONSTRAINT_NAME}\``);
    console.log(`  [DROPPED FK] ${fk.TABLE_NAME}.${fk.CONSTRAINT_NAME}`);
  }

  // 2. Drop category_id & subcategory_id from tbl_services if present
  const [svcCols] = await conn.query("SHOW COLUMNS FROM `tbl_services`");
  const colNames = new Set(svcCols.map((c) => c.Field));
  for (const col of ["subcategory_id", "category_id"]) {
    if (colNames.has(col)) {
      await conn.query(`ALTER TABLE \`tbl_services\` DROP COLUMN \`${col}\``);
      console.log(`  [DROPPED COLUMN] tbl_services.${col}`);
    } else {
      console.log(`  [SKIP] tbl_services.${col} already absent`);
    }
  }

  // 3. Drop legacy tables (child first, then parent)
  for (const tbl of ["tbl_service_subcategory", "tbl_service_category"]) {
    const [exists] = await conn.query("SHOW TABLES LIKE ?", [tbl]);
    if (exists && exists.length > 0) {
      await conn.query(`DROP TABLE IF EXISTS \`${tbl}\``);
      console.log(`  [DROPPED TABLE] ${tbl}`);
    } else {
      console.log(`  [SKIP] ${tbl} already absent`);
    }
  }

  // Verify final state
  const [afterCols] = await conn.query("SHOW COLUMNS FROM `tbl_services`");
  const [afterCat] = await conn.query("SHOW TABLES LIKE 'tbl_service_category'");
  const [afterSub] = await conn.query("SHOW TABLES LIKE 'tbl_service_subcategory'");
  console.log("Verified tbl_services columns:", afterCols.map((c) => c.Field).join(", "));
  console.log("tbl_service_category exists:", afterCat.length > 0, "| tbl_service_subcategory exists:", afterSub.length > 0);
  await conn.end();
}

run().catch((err) => {
  console.error("Migration failed:", err.message);
  process.exit(1);
});
