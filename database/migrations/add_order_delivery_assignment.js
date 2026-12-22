/**
 * Non-destructive, idempotent migration:
 * 1. Adds nullable delivery-man assignment columns and composite index to `tbl_order`:
 *    - delivery_man_id, delivery_assigned_at, delivery_assigned_by, delivery_assignment_mode
 *    - idx_order_delivery_man (store_id, delivery_man_id, is_delivered, delivery_date)
 * 2. Adds nullable assignment audit columns and index to `tbl_delivery_requests`:
 *    - assigned_delivery_man_id, assignment_mode, matched_zipcode
 *    - idx_deliv_req_driver (assigned_delivery_man_id, status)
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
    // 1. tbl_order assignment columns & index
    await ensureColumn(promiseConn, "tbl_order", "delivery_man_id", "INT NULL DEFAULT NULL");
    await ensureColumn(promiseConn, "tbl_order", "delivery_assigned_at", "DATETIME NULL DEFAULT NULL");
    await ensureColumn(promiseConn, "tbl_order", "delivery_assigned_by", "INT NULL DEFAULT NULL");
    await ensureColumn(promiseConn, "tbl_order", "delivery_assignment_mode", "VARCHAR(20) NULL DEFAULT NULL");
    await ensureIndex(
      promiseConn,
      "tbl_order",
      "idx_order_delivery_man",
      "store_id, delivery_man_id, is_delivered, delivery_date"
    );

    // 2. tbl_delivery_requests assignment columns & index
    const [reqTbl] = await promiseConn.query("SHOW TABLES LIKE 'tbl_delivery_requests'");
    if (reqTbl && reqTbl.length > 0) {
      await ensureColumn(promiseConn, "tbl_delivery_requests", "assigned_delivery_man_id", "INT NULL DEFAULT NULL");
      await ensureColumn(promiseConn, "tbl_delivery_requests", "assignment_mode", "VARCHAR(20) NULL DEFAULT NULL");
      await ensureColumn(promiseConn, "tbl_delivery_requests", "matched_zipcode", "VARCHAR(20) NULL DEFAULT NULL");
      await ensureIndex(
        promiseConn,
        "tbl_delivery_requests",
        "idx_deliv_req_driver",
        "assigned_delivery_man_id, status"
      );
    } else {
      console.log("ℹ️  Table `tbl_delivery_requests` does not exist yet (will be created on first access).");
    }

    console.log("✅ Order delivery assignment migration completed successfully.");
  } finally {
    conn.end();
  }
}

migrate().catch((err) => {
  console.error("❌ Migration failed:", err);
  process.exit(1);
});
