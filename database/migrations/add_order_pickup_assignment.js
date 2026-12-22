/**
 * Non-destructive, idempotent migration:
 * Adds nullable pick-up driver assignment columns and composite index to `tbl_order`
 * (kept independent of `delivery_man_id` so Pick-up Driver and Delivery Driver can differ):
 *  - pickup_man_id, pickup_assigned_at, pickup_assigned_by, pickup_assignment_mode
 *  - idx_order_pickup_man (store_id, pickup_man_id, is_picked_up, pickup_date)
 */
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../../config.env") });
const { conn } = require("../../middelwer/db");

async function ensureColumn(promiseConn, tableName, colName, colDef) {
  const [cols] = await promiseConn.query(`SHOW COLUMNS FROM \`${tableName}\` LIKE ?`, [colName]);
  if (cols && cols.length > 0) {
    console.log(`ℹ️  Column \`${tableName}.${colName}\` already exists.`);
    return false;
  }
  await promiseConn.query(`ALTER TABLE \`${tableName}\` ADD COLUMN \`${colName}\` ${colDef}`);
  console.log(`✅ Added column \`${tableName}.${colName}\`.`);
  return true;
}

async function ensureIndex(promiseConn, tableName, indexName, indexColsSql) {
  const [rows] = await promiseConn.query(`SHOW INDEX FROM \`${tableName}\` WHERE Key_name = ?`, [indexName]);
  if (rows && rows.length > 0) {
    console.log(`ℹ️  Index \`${tableName}.${indexName}\` already exists.`);
    return false;
  }
  await promiseConn.query(`ALTER TABLE \`${tableName}\` ADD INDEX \`${indexName}\` (${indexColsSql})`);
  console.log(`✅ Added index \`${tableName}.${indexName}\`.`);
  return true;
}

async function migrate() {
  const promiseConn = conn.promise();
  try {
    await ensureColumn(promiseConn, "tbl_order", "pickup_man_id", "INT NULL DEFAULT NULL");
    await ensureColumn(promiseConn, "tbl_order", "pickup_assigned_at", "DATETIME NULL DEFAULT NULL");
    await ensureColumn(promiseConn, "tbl_order", "pickup_assigned_by", "INT NULL DEFAULT NULL");
    await ensureColumn(promiseConn, "tbl_order", "pickup_assignment_mode", "VARCHAR(20) NULL DEFAULT NULL");
    await ensureIndex(
      promiseConn,
      "tbl_order",
      "idx_order_pickup_man",
      "store_id, pickup_man_id, is_picked_up, pickup_date"
    );

    console.log("✅ Order pick-up driver assignment migration completed successfully.");
  } finally {
    conn.end();
  }
}

migrate().catch((err) => {
  console.error("❌ Migration failed:", err);
  process.exit(1);
});
