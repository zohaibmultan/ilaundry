/**
 * Non-destructive, idempotent migration:
 * 1. Creates `tbl_delivery_requests` to track customer delivery requests linked to existing orders.
 * 2. Adds nullable `delivery_address`, `delivery_setting_id`, and `delivery_time_window` columns to `tbl_order`.
 * 3. Adds `delivery_requests` VARCHAR(100) NOT NULL DEFAULT '' column to `tbl_roll` and `tbl_staff_roll`
 *    and seeds 'read,edit' for base Master/Store roles and existing store owners.
 */
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../../config.env") });
const { conn } = require("../../middelwer/db");

async function ensureOrderColumn(promiseConn, colName, colDef) {
  const [cols] = await promiseConn.query(`SHOW COLUMNS FROM tbl_order LIKE ?`, [colName]);
  if (cols && cols.length > 0) {
    console.log(`ℹ️  Column \`tbl_order.${colName}\` already exists.`);
    return false;
  }
  await promiseConn.query(`ALTER TABLE tbl_order ADD COLUMN \`${colName}\` ${colDef}`);
  console.log(`✅ Added column \`tbl_order.${colName}\`.`);
  return true;
}

async function ensureRoleColumn(promiseConn, tableName) {
  const [cols] = await promiseConn.query(`SHOW COLUMNS FROM \`${tableName}\` LIKE 'delivery_requests'`);
  if (cols && cols.length > 0) {
    console.log(`ℹ️  Column \`${tableName}.delivery_requests\` already exists.`);
    return false;
  }
  await promiseConn.query(
    `ALTER TABLE \`${tableName}\` ADD COLUMN \`delivery_requests\` VARCHAR(100) NOT NULL DEFAULT ''`
  );
  console.log(`✅ Added column \`${tableName}.delivery_requests\`.`);
  return true;
}

async function migrate() {
  const promiseConn = conn.promise();
  try {
    // 1. Create tbl_delivery_requests
    await promiseConn.query(`
      CREATE TABLE IF NOT EXISTS tbl_delivery_requests (
        id INT AUTO_INCREMENT PRIMARY KEY,
        order_id INT NOT NULL,
        order_code VARCHAR(50) NOT NULL DEFAULT '',
        store_id INT NOT NULL DEFAULT 0,
        customer_id INT NOT NULL DEFAULT 0,
        delivery_setting_id INT NULL DEFAULT NULL,
        requested_date DATE NOT NULL,
        requested_start_time VARCHAR(10) NOT NULL DEFAULT '09:00',
        requested_end_time VARCHAR(10) NULL DEFAULT NULL,
        requested_time_window VARCHAR(50) NULL DEFAULT NULL,
        confirmed_delivery_setting_id INT NULL DEFAULT NULL,
        confirmed_date DATETIME NULL DEFAULT NULL,
        confirmed_time_window VARCHAR(50) NULL DEFAULT NULL,
        delivery_address VARCHAR(255) NULL DEFAULT NULL,
        customer_note VARCHAR(255) NULL DEFAULT NULL,
        admin_note VARCHAR(255) NULL DEFAULT NULL,
        decline_reason VARCHAR(255) NULL DEFAULT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'submitted',
        decided_by INT NULL DEFAULT NULL,
        decided_by_name VARCHAR(100) NULL DEFAULT NULL,
        decided_at DATETIME NULL DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_deliv_req_store_status (store_id, status, created_at),
        INDEX idx_deliv_req_order_status (order_id, status),
        INDEX idx_deliv_req_customer_status (customer_id, status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);
    console.log("✅ Verified table `tbl_delivery_requests`.");

    // 2. Add nullable delivery schedule columns to tbl_order
    await ensureOrderColumn(promiseConn, "delivery_address", "VARCHAR(255) NULL DEFAULT NULL");
    await ensureOrderColumn(promiseConn, "delivery_setting_id", "INT NULL DEFAULT NULL");
    await ensureOrderColumn(promiseConn, "delivery_time_window", "VARCHAR(50) NULL DEFAULT NULL");

    // 3. Add delivery_requests permission column to tbl_roll and tbl_staff_roll
    const addedToRoll = await ensureRoleColumn(promiseConn, "tbl_roll");
    const addedToStaffRoll = await ensureRoleColumn(promiseConn, "tbl_staff_roll");

    if (addedToRoll) {
      await promiseConn.query(
        `UPDATE tbl_roll
         SET delivery_requests = COALESCE(NULLIF(TRIM(pickup_requests), ''), 'read,edit')
         WHERE id IN (1, 2)
            OR LOWER(COALESCE(rollType, '')) = 'master'
            OR LOWER(TRIM(COALESCE(roll, ''))) IN ('master', 'store', 'store supervisor / assistant manager')`
      );
      // Also mirror any custom role that already has pickup_requests enabled
      await promiseConn.query(
        `UPDATE tbl_roll
         SET delivery_requests = pickup_requests
         WHERE COALESCE(TRIM(delivery_requests), '') = ''
           AND COALESCE(TRIM(pickup_requests), '') != ''`
      );
      console.log("✅ Seeded `delivery_requests` permissions in `tbl_roll`.");
    }

    if (addedToStaffRoll) {
      await promiseConn.query(
        `UPDATE tbl_staff_roll sr
         JOIN tbl_roll r ON r.id = sr.main_roll_id
         SET sr.delivery_requests = COALESCE(r.delivery_requests, '')
         WHERE COALESCE(TRIM(sr.delivery_requests), '') = ''`
      );
      await promiseConn.query(
        `UPDATE tbl_staff_roll
         SET delivery_requests = 'read,edit'
         WHERE (is_staff = 0 OR is_staff = '0' OR is_staff IS NULL)
           AND COALESCE(TRIM(delivery_requests), '') = ''`
      );
      console.log("✅ Synced `delivery_requests` permissions in `tbl_staff_roll`.");
    }
  } finally {
    conn.end();
  }
}

migrate().catch((err) => {
  console.error("❌ Migration failed:", err);
  process.exit(1);
});
