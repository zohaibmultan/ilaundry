/**
 * Non-destructive, idempotent migration:
 * Adds optional `pickup_setting_id` and `pickup_time_window` columns to `tbl_order`
 * so accepted pick-up requests persist the chosen store schedule and human-readable window
 * (e.g. "8:00 AM – 6:00 PM") alongside `pickup_date`.
 */
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../../config.env") });
const { conn } = require("../../middelwer/db");

async function migrate() {
  const promiseConn = conn.promise();
  try {
    const [cols] = await promiseConn.query("SHOW COLUMNS FROM tbl_order");
    const colNames = new Set((cols || []).map((c) => c.Field));

    if (!colNames.has("pickup_setting_id")) {
      const afterClause = colNames.has("pickup_address") ? " AFTER pickup_address" : " AFTER pickup_date";
      await promiseConn.query(
        `ALTER TABLE tbl_order ADD COLUMN pickup_setting_id INT NULL DEFAULT NULL${afterClause}`
      );
      colNames.add("pickup_setting_id");
      console.log("✅ Added column `tbl_order.pickup_setting_id`.");
    } else {
      console.log("ℹ️  Column `tbl_order.pickup_setting_id` already exists.");
    }

    if (!colNames.has("pickup_time_window")) {
      await promiseConn.query(
        "ALTER TABLE tbl_order ADD COLUMN pickup_time_window VARCHAR(50) NULL DEFAULT NULL AFTER pickup_setting_id"
      );
      console.log("✅ Added column `tbl_order.pickup_time_window`.");
    } else {
      console.log("ℹ️  Column `tbl_order.pickup_time_window` already exists.");
    }
  } finally {
    conn.end();
  }
}

migrate().catch((err) => {
  console.error("❌ Migration failed:", err);
  process.exit(1);
});
