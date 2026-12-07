/**
 * Idempotent, non-destructive migration: Add tbl_store.service_zipcodes
 * - Adds TEXT NULL DEFAULT NULL column `service_zipcodes` after `zipcode` on `tbl_store` if not present.
 * - Backfills `service_zipcodes` with `TRIM(zipcode)` for existing stores where `service_zipcodes` is NULL or blank.
 */
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../../config.env") });
const mysql = require("mysql2/promise");

async function run() {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "icleaners",
  });

  try {
    const [cols] = await conn.query("SHOW COLUMNS FROM tbl_store LIKE 'service_zipcodes'");
    let columnAdded = false;
    if (cols.length === 0) {
      await conn.query("ALTER TABLE tbl_store ADD COLUMN service_zipcodes TEXT NULL DEFAULT NULL AFTER zipcode");
      columnAdded = true;
    }

    const [resBackfill] = await conn.query(
      `UPDATE tbl_store
       SET service_zipcodes = TRIM(zipcode)
       WHERE (service_zipcodes IS NULL OR TRIM(service_zipcodes) = '')
         AND zipcode IS NOT NULL
         AND TRIM(zipcode) != ''`
    );

    const [stores] = await conn.query("SELECT id, name, zipcode, service_zipcodes FROM tbl_store");
    console.log("Migration add_store_service_zipcodes complete:", {
      columnAdded,
      rowsBackfilled: resBackfill.affectedRows || 0,
      stores,
    });
  } finally {
    await conn.end();
  }
}

run().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
