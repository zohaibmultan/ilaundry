const path = require("path");
const mysql = require(path.resolve(__dirname, "../../node_modules/mysql2/promise"));
require(path.resolve(__dirname, "../../node_modules/dotenv")).config({
  path: path.resolve(__dirname, "../../config.env"),
});

async function migrate() {
  console.log("--- Starting Migration: tbl_job_addon_prices ---");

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

    await connection.query(`
      CREATE TABLE IF NOT EXISTS tbl_job_addon_prices (
        id INT AUTO_INCREMENT PRIMARY KEY,
        store_id INT NOT NULL DEFAULT 1,
        job_type_id INT NOT NULL,
        addon_id INT NOT NULL,
        price DECIMAL(10,2) NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uq_job_addon (job_type_id, addon_id),
        KEY idx_jap_store_addon (store_id, addon_id),
        KEY idx_jap_store_job (store_id, job_type_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);
    console.log("Verified / Created table: tbl_job_addon_prices");

    const [columns] = await connection.query("SHOW COLUMNS FROM tbl_job_addon_prices");
    console.log(`Columns (${columns.length}):`, columns.map((c) => c.Field).join(", "));

    const [[countRow]] = await connection.query("SELECT COUNT(*) AS cnt FROM tbl_job_addon_prices");
    console.log(`Current row count: ${countRow.cnt}`);

    console.log("Migration add_job_addon_prices completed successfully.");
  } catch (err) {
    console.error("Migration error:", err);
    process.exit(1);
  } finally {
    await connection.end();
  }
}

migrate();
