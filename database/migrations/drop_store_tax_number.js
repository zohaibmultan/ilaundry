/**
 * Idempotent migration: Drop tbl_store.store_tax_number column (per explicit user request)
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
    const [cols] = await conn.query("SHOW COLUMNS FROM tbl_store LIKE 'store_tax_number'");
    let dropped = false;
    if (cols.length > 0) {
      await conn.query("ALTER TABLE tbl_store DROP COLUMN store_tax_number");
      dropped = true;
    }
    const [afterCols] = await conn.query("SHOW COLUMNS FROM tbl_store LIKE 'store_tax_number'");
    console.log("Migration drop_store_tax_number complete:", {
      dropped,
      remainingColumnCount: afterCols.length,
    });
  } finally {
    await conn.end();
  }
}

run().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
