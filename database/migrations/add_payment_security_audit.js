const path = require("path");
const mysql = require(path.resolve(__dirname, "../../node_modules/mysql2/promise"));
require(path.resolve(__dirname, "../../node_modules/dotenv")).config({
  path: path.resolve(__dirname, "../../config.env"),
});

async function migrate() {
  console.log("--- Starting Migration: add_payment_security_audit ---");

  const dbHost = (process.env.DB_HOST || "127.0.0.1").replace(/['"]/g, "").trim();
  const dbPort = Number(String(process.env.DB_PORT || "3306").replace(/['"]/g, "").trim()) || 3306;
  const dbUser = (process.env.DB_USER || "root").replace(/['"]/g, "").trim();
  const dbPassword =
    process.env.DB_PASSWORD !== undefined
      ? String(process.env.DB_PASSWORD).replace(/^["']|["']$/g, "")
      : "";
  const dbName = (process.env.DB_NAME || "icleaners").replace(/['"]/g, "").trim();

  const connection = await mysql.createConnection({
    host: dbHost,
    port: dbPort,
    user: dbUser,
    password: dbPassword,
    database: dbName,
  });

  try {
    console.log(`Connected to MySQL: ${dbHost}:${dbPort}/${dbName}`);

    // 1. Create immutable financial & anti-theft audit log table
    await connection.query(`
      CREATE TABLE IF NOT EXISTS tbl_order_audit_log (
        id INT AUTO_INCREMENT PRIMARY KEY,
        store_id INT NOT NULL DEFAULT 0,
        order_id INT NULL DEFAULT NULL,
        order_code VARCHAR(64) NULL DEFAULT NULL,
        event_type VARCHAR(50) NOT NULL,
        severity ENUM('info', 'warning', 'high') NOT NULL DEFAULT 'info',
        actor_id INT NOT NULL DEFAULT 0,
        actor_name VARCHAR(150) NOT NULL DEFAULT '',
        actor_role VARCHAR(40) NOT NULL DEFAULT '',
        amount_before DECIMAL(12,2) NULL DEFAULT NULL,
        amount_after DECIMAL(12,2) NULL DEFAULT NULL,
        amount_delta DECIMAL(12,2) NULL DEFAULT NULL,
        reason VARCHAR(255) NULL DEFAULT NULL,
        metadata_json TEXT NULL,
        ip_address VARCHAR(64) NULL DEFAULT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_audit_store_date (store_id, created_at),
        INDEX idx_audit_order (order_id),
        INDEX idx_audit_event (event_type),
        INDEX idx_audit_severity (severity)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log("Ensured table: tbl_order_audit_log");

    // 2. Add print tracking columns to tbl_order (to surface Print & Void / reprint patterns)
    const [orderCols] = await connection.query("SHOW COLUMNS FROM tbl_order");
    const orderColNames = new Set(orderCols.map((c) => c.Field));

    if (!orderColNames.has("print_count")) {
      await connection.query(
        "ALTER TABLE tbl_order ADD COLUMN print_count INT NOT NULL DEFAULT 0"
      );
      console.log("Added column: tbl_order.print_count");
    }

    if (!orderColNames.has("last_printed_at")) {
      await connection.query(
        "ALTER TABLE tbl_order ADD COLUMN last_printed_at DATETIME NULL DEFAULT NULL"
      );
      console.log("Added column: tbl_order.last_printed_at");
    }

    const [auditCols] = await connection.query("SHOW COLUMNS FROM tbl_order_audit_log");
    console.log(`tbl_order_audit_log columns (${auditCols.length}):`, auditCols.map((c) => c.Field).join(", "));
    console.log("Migration add_payment_security_audit completed successfully.");
  } catch (err) {
    console.error("Migration error:", err);
    process.exit(1);
  } finally {
    await connection.end();
  }
}

migrate();
