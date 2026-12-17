/**
 * Non-destructive, idempotent migration:
 * Adds optional `whatsapp_number` VARCHAR(50) NULL column to `tbl_store`
 * for receiving Open-WA store alerts (e.g., customer pickup requests).
 */
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../../config.env") });
const { conn } = require("../../middelwer/db");

async function migrate() {
  const promiseConn = conn.promise();
  try {
    const [cols] = await promiseConn.query("SHOW COLUMNS FROM tbl_store LIKE 'whatsapp_number'");
    if (cols && cols.length > 0) {
      console.log("ℹ️  Column `tbl_store.whatsapp_number` already exists. No changes needed.");
    } else {
      await promiseConn.query(
        "ALTER TABLE tbl_store ADD COLUMN whatsapp_number VARCHAR(50) NULL DEFAULT NULL AFTER mobile_number"
      );
      console.log("✅ Added column `tbl_store.whatsapp_number` (VARCHAR(50) NULL DEFAULT NULL).");
    }
  } finally {
    conn.end();
  }
}

migrate().catch((err) => {
  console.error("❌ Migration failed:", err);
  process.exit(1);
});
