/**
 * Non-destructive, idempotent migration:
 * 1. Creates `tbl_delivery_men` for store-scoped route delivery drivers (profile, ID/license,
 *    contact, coverage zip codes, vehicle details, login credentials, and document scans).
 * 2. Adds `delivery_men` VARCHAR(100) NOT NULL DEFAULT '' permission column to `tbl_roll` and `tbl_staff_roll`.
 * 3. Seeds full CRUD ('read,write,edit,delete') for Master, Store, Store Supervisor roles and store owners.
 */
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../../config.env") });
const { conn } = require("../../middelwer/db");

async function ensureRoleColumn(promiseConn, tableName) {
  const [cols] = await promiseConn.query(`SHOW COLUMNS FROM \`${tableName}\` LIKE 'delivery_men'`);
  if (cols && cols.length > 0) {
    console.log(`ℹ️  Column \`${tableName}.delivery_men\` already exists.`);
    return false;
  }
  await promiseConn.query(
    `ALTER TABLE \`${tableName}\` ADD COLUMN \`delivery_men\` VARCHAR(100) NOT NULL DEFAULT ''`
  );
  console.log(`✅ Added column \`${tableName}.delivery_men\`.`);
  return true;
}

async function migrate() {
  const promiseConn = conn.promise();
  try {
    // 1. Create tbl_delivery_men
    await promiseConn.query(`
      CREATE TABLE IF NOT EXISTS tbl_delivery_men (
        id INT AUTO_INCREMENT PRIMARY KEY,
        store_id INT NOT NULL DEFAULT 0,
        admin_id INT NULL DEFAULT NULL,
        full_name VARCHAR(150) NOT NULL,
        id_card_number VARCHAR(60) NOT NULL,
        driving_license_number VARCHAR(60) NOT NULL,
        driving_license_expiry DATE NULL DEFAULT NULL,
        mobile_number VARCHAR(30) NOT NULL,
        whatsapp_number VARCHAR(30) NULL DEFAULT NULL,
        email VARCHAR(150) NULL DEFAULT NULL,
        address VARCHAR(255) NULL DEFAULT NULL,
        city VARCHAR(100) NULL DEFAULT NULL,
        state VARCHAR(100) NULL DEFAULT NULL,
        zipcode VARCHAR(20) NULL DEFAULT NULL,
        service_zipcodes TEXT NULL,
        username VARCHAR(80) NOT NULL,
        password VARCHAR(255) NOT NULL,
        vehicle_type VARCHAR(40) NOT NULL DEFAULT 'Van',
        vehicle_number VARCHAR(40) NULL DEFAULT NULL,
        vehicle_model VARCHAR(80) NULL DEFAULT NULL,
        joining_date DATE NULL DEFAULT NULL,
        availability_status VARCHAR(20) NOT NULL DEFAULT 'available',
        emergency_contact_name VARCHAR(120) NULL DEFAULT NULL,
        emergency_contact_phone VARCHAR(30) NULL DEFAULT NULL,
        notes VARCHAR(500) NULL DEFAULT NULL,
        profile_photo VARCHAR(255) NULL DEFAULT NULL,
        id_card_image VARCHAR(255) NULL DEFAULT NULL,
        driving_license_image VARCHAR(255) NULL DEFAULT NULL,
        status TINYINT(1) NOT NULL DEFAULT 1 COMMENT '1=Active, 0=Inactive',
        delet_flage TINYINT(1) NOT NULL DEFAULT 0 COMMENT '0=Active, 1=Soft-deleted',
        created_by INT NULL DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_delivery_men_store_active (store_id, delet_flage, status),
        INDEX idx_delivery_men_username (username, delet_flage),
        INDEX idx_delivery_men_mobile (mobile_number, delet_flage),
        INDEX idx_delivery_men_admin (admin_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);
    console.log("✅ Verified table `tbl_delivery_men`.");

    // 2. Add delivery_men permission column to tbl_roll and tbl_staff_roll
    const addedToRoll = await ensureRoleColumn(promiseConn, "tbl_roll");
    const addedToStaffRoll = await ensureRoleColumn(promiseConn, "tbl_staff_roll");

    if (addedToRoll) {
      await promiseConn.query(
        `UPDATE tbl_roll
         SET delivery_men = 'read,write,edit,delete'
         WHERE id IN (1, 2)
            OR LOWER(COALESCE(rollType, '')) = 'master'
            OR LOWER(TRIM(COALESCE(roll, ''))) IN ('master', 'store', 'store supervisor / assistant manager')`
      );
      console.log("✅ Seeded `delivery_men` permissions in `tbl_roll`.");
    }

    if (addedToStaffRoll) {
      await promiseConn.query(
        `UPDATE tbl_staff_roll sr
         JOIN tbl_roll r ON r.id = sr.main_roll_id
         SET sr.delivery_men = COALESCE(r.delivery_men, '')
         WHERE COALESCE(TRIM(sr.delivery_men), '') = ''`
      );
      await promiseConn.query(
        `UPDATE tbl_staff_roll
         SET delivery_men = 'read,write,edit,delete'
         WHERE (is_staff = 0 OR is_staff = '0' OR is_staff IS NULL)
           AND COALESCE(TRIM(delivery_men), '') = ''`
      );
      console.log("✅ Synced `delivery_men` permissions in `tbl_staff_roll`.");
    }
  } finally {
    conn.end();
  }
}

migrate().catch((err) => {
  console.error("❌ Migration failed:", err);
  process.exit(1);
});
