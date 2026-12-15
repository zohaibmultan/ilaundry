/**
 * Idempotent Migration: Standardize tbl_services ordering on `sequence_no`
 * and remove the duplicate legacy misspelled `sequance_no` column.
 *
 * Run: node database/migrations/drop_duplicate_sequance_no.js
 */
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../../config.env") });
const mysql = require("mysql2/promise");

async function run() {
  const conn = await mysql.createConnection({
    host: (process.env.DB_HOST || "127.0.0.1").replace(/['"]/g, "").trim(),
    port: Number(String(process.env.DB_PORT || "3306").replace(/['"]/g, "").trim()) || 3306,
    user: (process.env.DB_USER || "root").replace(/['"]/g, "").trim(),
    password: process.env.DB_PASSWORD !== undefined ? String(process.env.DB_PASSWORD).replace(/^["']|["']$/g, "") : "",
    database: (process.env.DB_NAME || "iclezgkg_icleaners").replace(/['"]/g, "").trim(),
    connectTimeout: 8000,
  });

  const [cols] = await conn.query("SHOW COLUMNS FROM `tbl_services`");
  const colNames = new Set(cols.map((c) => c.Field));

  if (colNames.has("sequance_no")) {
    if (!colNames.has("sequence_no")) {
      await conn.query("ALTER TABLE `tbl_services` ADD COLUMN `sequence_no` INT NOT NULL DEFAULT 0");
      console.log("  [ADDED] tbl_services.sequence_no");
    }
    const [backfill] = await conn.query(
      "UPDATE `tbl_services` SET `sequence_no` = `sequance_no` WHERE (`sequence_no` IS NULL OR `sequence_no` = 0) AND `sequance_no` > 0"
    );
    console.log("  [BACKFILLED] rows:", backfill.affectedRows);

    await conn.query("ALTER TABLE `tbl_services` DROP COLUMN `sequance_no`");
    console.log("  [DROPPED] tbl_services.sequance_no");
  } else {
    console.log("  [SKIP] tbl_services.sequance_no already absent");
  }

  const [afterCols] = await conn.query("SHOW COLUMNS FROM `tbl_services`");
  console.log("Verified tbl_services columns:", afterCols.map((c) => c.Field).join(", "));
  await conn.end();
}

run().catch((err) => {
  console.error("Migration failed:", err.message);
  process.exit(1);
});
