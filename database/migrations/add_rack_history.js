/**
 * Non-destructive migration: Add tbl_rack_history for Reverse Rack History Search
 * - Creates tbl_rack_history if it does not exist
 * - Backfills currently active racked orders (order_status NOT IN (4, 5, 6))
 *   as open occupancy rows (released_at IS NULL) without duplicating existing rows.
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
    await conn.query(`
      CREATE TABLE IF NOT EXISTS tbl_rack_history (
        id INT AUTO_INCREMENT PRIMARY KEY,
        store_id INT NOT NULL DEFAULT 0,
        rack_id INT NOT NULL,
        rack_name VARCHAR(150) NOT NULL,
        order_primary_id INT NOT NULL,
        order_code VARCHAR(100) NOT NULL,
        customer_id INT NULL DEFAULT NULL,
        assigned_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        released_at TIMESTAMP NULL DEFAULT NULL,
        release_reason VARCHAR(100) NULL DEFAULT NULL,
        assigned_by VARCHAR(100) NULL DEFAULT NULL,
        released_by VARCHAR(100) NULL DEFAULT NULL,
        INDEX idx_rack_hist_store_rack (store_id, rack_id, assigned_at),
        INDEX idx_rack_hist_rack_name (store_id, rack_name),
        INDEX idx_rack_hist_order (order_primary_id),
        INDEX idx_rack_hist_dates (assigned_at, released_at),
        INDEX idx_rack_hist_active (order_primary_id, rack_id, released_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    const [racks] = await conn.query("SELECT id, rack_name FROM tbl_racks");
    const rackNameMap = {};
    for (const r of racks) {
      rackNameMap[String(r.id)] = r.rack_name;
    }

    const [activeOrders] = await conn.query(`
      SELECT id, order_id, store_id, customer_id, rack_ids, stutus_change_date, order_date
      FROM tbl_order
      WHERE rack_ids IS NOT NULL
        AND TRIM(rack_ids) != ''
        AND order_status NOT IN (4, 5, 6)
    `);

    let backfilled = 0;
    for (const ord of activeOrders) {
      const ids = Array.from(
        new Set(
          String(ord.rack_ids)
            .split(",")
            .map((s) => parseInt(s.trim(), 10))
            .filter((n) => !isNaN(n) && n > 0)
        )
      );
      for (const rId of ids) {
        const [existing] = await conn.query(
          "SELECT id FROM tbl_rack_history WHERE order_primary_id = ? AND rack_id = ? AND released_at IS NULL LIMIT 1",
          [ord.id, rId]
        );
        if (existing.length > 0) continue;

        const rName = rackNameMap[String(rId)] || `Rack #${rId}`;
        const assignedTs = ord.stutus_change_date || ord.order_date || new Date();
        await conn.query(
          `INSERT INTO tbl_rack_history
            (store_id, rack_id, rack_name, order_primary_id, order_code, customer_id, assigned_at, released_at, release_reason, assigned_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'migration_backfill')`,
          [
            parseInt(ord.store_id, 10) || 0,
            rId,
            rName,
            ord.id,
            String(ord.order_id || ord.id),
            parseInt(ord.customer_id, 10) || null,
            assignedTs,
          ]
        );
        backfilled++;
      }
    }

    const [countRows] = await conn.query("SELECT COUNT(*) AS total FROM tbl_rack_history");
    console.log("tbl_rack_history migration complete:", {
      activeOrdersScanned: activeOrders.length,
      backfilled,
      totalHistoryRows: countRows[0].total,
    });
  } finally {
    await conn.end();
  }
}

run().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
