/**
 * Non-destructive, idempotent migration:
 * 1. Creates `tbl_pickup_settings` for store-scoped pick-up days & time windows.
 * 2. Adds `pickup_settings` VARCHAR(100) NOT NULL DEFAULT '' column to `tbl_roll` and `tbl_staff_roll`.
 * 3. Seeds full CRUD ('read,write,edit,delete') for base Master/Store roles and existing store-owner staff_roll records.
 */
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../../config.env") });
const { conn } = require("../../middelwer/db");

async function ensureRoleColumn(promiseConn, tableName) {
  const [cols] = await promiseConn.query(`SHOW COLUMNS FROM \`${tableName}\` LIKE 'pickup_settings'`);
  if (cols && cols.length > 0) {
    console.log(`ℹ️  Column \`${tableName}.pickup_settings\` already exists.`);
    return false;
  }
  await promiseConn.query(
    `ALTER TABLE \`${tableName}\` ADD COLUMN \`pickup_settings\` VARCHAR(100) NOT NULL DEFAULT ''`
  );
  console.log(`✅ Added column \`${tableName}.pickup_settings\`.`);
  return true;
}

async function migrate() {
  const promiseConn = conn.promise();
  try {
    // 1. Create tbl_pickup_settings
    await promiseConn.query(`
      CREATE TABLE IF NOT EXISTS tbl_pickup_settings (
        id INT AUTO_INCREMENT PRIMARY KEY,
        store_id INT NOT NULL DEFAULT 0,
        day_of_week TINYINT NOT NULL COMMENT '0=Sunday, 1=Monday, ..., 6=Saturday',
        day_name VARCHAR(20) NOT NULL,
        start_time VARCHAR(10) NOT NULL COMMENT '24h HH:MM e.g. 08:00',
        end_time VARCHAR(10) NOT NULL COMMENT '24h HH:MM e.g. 18:00',
        status TINYINT(1) NOT NULL DEFAULT 1 COMMENT '1=Active, 0=Inactive',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_pickup_settings_store_day (store_id, day_of_week, start_time)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);
    console.log("✅ Verified table `tbl_pickup_settings`.");

    // 2. Add pickup_settings permission column to tbl_roll and tbl_staff_roll
    const addedToRoll = await ensureRoleColumn(promiseConn, "tbl_roll");
    const addedToStaffRoll = await ensureRoleColumn(promiseConn, "tbl_staff_roll");

    // 3. Seed permissions on newly added columns
    if (addedToRoll) {
      await promiseConn.query(
        `UPDATE tbl_roll
         SET pickup_settings = 'read,write,edit,delete'
         WHERE id IN (1, 2) OR LOWER(COALESCE(rollType, '')) = 'master'`
      );
      // Also grant full access to Store base role or Store Supervisor preset if present
      await promiseConn.query(
        `UPDATE tbl_roll
         SET pickup_settings = 'read,write,edit,delete'
         WHERE LOWER(TRIM(COALESCE(roll, ''))) IN ('master', 'store', 'store supervisor / assistant manager')`
      );
      console.log("✅ Seeded `pickup_settings` permissions in `tbl_roll`.");
    }

    if (addedToStaffRoll) {
      // Sync from linked tbl_roll first
      await promiseConn.query(
        `UPDATE tbl_staff_roll sr
         JOIN tbl_roll r ON r.id = sr.main_roll_id
         SET sr.pickup_settings = COALESCE(r.pickup_settings, '')
         WHERE COALESCE(sr.pickup_settings, '') = ''`
      );
      // Ensure non-staff Master and Store Owner accounts receive full CRUD
      await promiseConn.query(
        `UPDATE tbl_staff_roll
         SET pickup_settings = 'read,write,edit,delete'
         WHERE (is_staff = 0 OR is_staff = '0' OR is_staff IS NULL)`
      );
      console.log("✅ Synced `pickup_settings` permissions in `tbl_staff_roll`.");
    }
  } finally {
    conn.end();
  }
}

migrate().catch((err) => {
  console.error("❌ Migration failed:", err);
  process.exit(1);
});
