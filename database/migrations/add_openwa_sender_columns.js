/**
 * Non-destructive, idempotent migration:
 * Adds `openwa_sender_phone` and `openwa_sender_name` columns to `tbl_master_shop` and `tbl_store`
 * so Master Admin and individual Stores can link and track their own outgoing WhatsApp sender number
 * via Open-WA QR session pairing.
 */
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../../config.env") });
const { conn } = require("../../middelwer/db");

const COLUMNS_TO_ENSURE = [
  {
    name: "openwa_sender_phone",
    definition: "VARCHAR(30) NULL DEFAULT NULL",
  },
  {
    name: "openwa_sender_name",
    definition: "VARCHAR(120) NULL DEFAULT NULL",
  },
];

async function ensureColumnsOnTable(promiseConn, tableName) {
  for (const col of COLUMNS_TO_ENSURE) {
    const [existing] = await promiseConn.query(
      `SHOW COLUMNS FROM \`${tableName}\` LIKE ?`,
      [col.name]
    );
    if (existing && existing.length > 0) {
      console.log(`ℹ️  Column \`${tableName}.${col.name}\` already exists.`);
    } else {
      await promiseConn.query(
        `ALTER TABLE \`${tableName}\` ADD COLUMN \`${col.name}\` ${col.definition}`
      );
      console.log(`✅ Added column \`${tableName}.${col.name}\`.`);
    }
  }
}

async function migrate() {
  const promiseConn = conn.promise();
  try {
    await ensureColumnsOnTable(promiseConn, "tbl_master_shop");
    await ensureColumnsOnTable(promiseConn, "tbl_store");
    console.log("✅ Open-WA sender columns migration complete.");
  } catch (err) {
    console.error("❌ Migration failed:", err);
    process.exitCode = 1;
  } finally {
    conn.end();
  }
}

migrate();
