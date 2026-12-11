const path = require("path");
const mysql = require(path.resolve(__dirname, "../../node_modules/mysql2/promise"));
require(path.resolve(__dirname, "../../node_modules/dotenv")).config({
  path: path.resolve(__dirname, "../../config.env"),
});

async function migrate() {
  console.log("--- Starting Migration: add_partial_payment_history ---");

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

    const [existingCols] = await connection.query("SHOW COLUMNS FROM tbl_order_payment");
    const colNames = new Set(existingCols.map((c) => c.Field));

    const columnsToAdd = [
      { name: "payment_method", def: "VARCHAR(100) NULL DEFAULT NULL AFTER payment_account" },
      { name: "balance_before", def: "DECIMAL(12,2) NULL DEFAULT NULL AFTER payment_amount" },
      { name: "balance_after", def: "DECIMAL(12,2) NULL DEFAULT NULL AFTER balance_before" },
      { name: "note", def: "VARCHAR(255) NULL DEFAULT NULL AFTER reference_number" },
      { name: "received_by", def: "VARCHAR(100) NULL DEFAULT NULL AFTER note" },
      { name: "received_by_name", def: "VARCHAR(150) NULL DEFAULT NULL AFTER received_by" },
      { name: "source", def: "VARCHAR(40) NULL DEFAULT 'pos' AFTER received_by_name" },
      { name: "is_voided", def: "TINYINT(1) NOT NULL DEFAULT 0 AFTER source" },
      { name: "voided_at", def: "DATETIME NULL DEFAULT NULL AFTER is_voided" },
      { name: "voided_by", def: "VARCHAR(100) NULL DEFAULT NULL AFTER voided_at" },
      { name: "void_reason", def: "VARCHAR(255) NULL DEFAULT NULL AFTER voided_by" },
    ];

    for (const col of columnsToAdd) {
      if (!colNames.has(col.name)) {
        await connection.query(`ALTER TABLE tbl_order_payment ADD COLUMN ${col.name} ${col.def}`);
        console.log(`Added column: tbl_order_payment.${col.name}`);
      }
    }

    // Ensure idx_order_payment_order_id index exists
    const [indexes] = await connection.query("SHOW INDEX FROM tbl_order_payment");
    const idxNames = new Set(indexes.map((i) => i.Key_name));
    if (!idxNames.has("idx_order_payment_order_id")) {
      await connection.query("ALTER TABLE tbl_order_payment ADD INDEX idx_order_payment_order_id (order_id)");
      console.log("Added index: idx_order_payment_order_id");
    }

    // Backfill payment_method for any existing positive rows where missing
    await connection.query(`
      UPDATE tbl_order_payment p
      LEFT JOIN tbl_account a ON CAST(a.id AS CHAR) = TRIM(COALESCE(p.payment_account, ''))
      SET p.payment_method = COALESCE(
        NULLIF(TRIM(a.ac_name), ''),
        NULLIF(TRIM(p.payment_account), ''),
        'Payment'
      )
      WHERE (p.payment_method IS NULL OR TRIM(p.payment_method) = '')
        AND p.payment_amount > 0
    `);

    const [finalCols] = await connection.query("SHOW COLUMNS FROM tbl_order_payment");
    console.log(`Columns (${finalCols.length}):`, finalCols.map((c) => c.Field).join(", "));
    console.log("Migration add_partial_payment_history completed successfully.");
  } catch (err) {
    console.error("Migration error:", err);
    process.exit(1);
  } finally {
    await connection.end();
  }
}

migrate();
