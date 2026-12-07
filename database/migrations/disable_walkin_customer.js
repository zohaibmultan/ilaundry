/**
 * Non-destructive migration: Disable Walk-in Customer feature
 * - Sets tbl_store.default_customer_enabled = 0 for all stores (if column exists)
 * - Soft-deletes Walk-in Customer stub rows in tbl_customer (delet_flage = '1')
 * - Clears any active tbl_cart.customer_id pointing to soft-deleted/walk-in customers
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
    await conn.beginTransaction();

    // 1. Disable tbl_store.default_customer_enabled if column exists
    const [storeCols] = await conn.query("SHOW COLUMNS FROM tbl_store LIKE 'default_customer_enabled'");
    let storesUpdated = 0;
    if (storeCols.length > 0) {
      const [resStore] = await conn.query("UPDATE tbl_store SET default_customer_enabled = 0 WHERE default_customer_enabled != 0 OR default_customer_enabled IS NULL");
      storesUpdated = resStore.affectedRows || 0;
    }

    // 2. Soft-delete Walk-in customer stub rows in tbl_customer
    const [walkinRows] = await conn.query(
      "SELECT id, name, store_ID FROM tbl_customer WHERE delet_flage != '1' AND (LOWER(TRIM(COALESCE(name, ''))) LIKE '%walk%in%' OR LOWER(TRIM(COALESCE(name, ''))) LIKE '%walkin%')"
    );
    const walkinIds = walkinRows.map((r) => Number(r.id)).filter((n) => n > 0);

    let walkinsSoftDeleted = 0;
    if (walkinIds.length > 0) {
      const [resCust] = await conn.query(
        `UPDATE tbl_customer SET delet_flage = '1' WHERE id IN (${walkinIds.join(",")})`
      );
      walkinsSoftDeleted = resCust.affectedRows || 0;
    }

    // 3. Clear any active tbl_cart pointing to soft-deleted/walk-in customers
    const [resCart] = await conn.query(
      `UPDATE tbl_cart c
       LEFT JOIN tbl_customer cu ON c.customer_id = cu.id
       SET c.customer_id = '0'
       WHERE c.customer_id IS NOT NULL
         AND c.customer_id != ''
         AND c.customer_id != '0'
         AND (cu.id IS NULL OR cu.delet_flage = '1' OR LOWER(TRIM(COALESCE(cu.name, ''))) LIKE '%walk%in%' OR LOWER(TRIM(COALESCE(cu.name, ''))) LIKE '%walkin%')`
    );

    await conn.commit();
    console.log("Migration complete:", {
      storesUpdated,
      walkinsSoftDeleted,
      walkinIds,
      cartsCleared: resCart.affectedRows || 0,
    });
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    await conn.end();
  }
}

run().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
