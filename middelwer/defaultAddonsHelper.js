const { conn, mySqlQury } = require("./db");

let tableReadyPromise = null;

/**
 * Canonical Default Add-ons seed extracted from 'Demo Cleaners' (store_ID = '24')
 * in dump-iclezgkg_icleaners-202612291235.sql — intentionally unpriced (price = 0)
 * so each newly created store configures its own job-map pricing independently.
 */
const DEMO_CLEANERS_DEFAULT_ADDONS = [
  { addon: "WHITE", price: 0, sequence_no: 1, status: "0" },
  { addon: "EXTRA STAIN", price: 0, sequence_no: 2, status: "0" },
  { addon: "LINED", price: 0, sequence_no: 3, status: "0" },
];

/**
 * Ensures tbl_default_addons exists (idempotent, non-destructive).
 */
async function ensureDefaultAddonsTable() {
  if (!tableReadyPromise) {
    tableReadyPromise = mySqlQury(`
      CREATE TABLE IF NOT EXISTS tbl_default_addons (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        addon VARCHAR(100) NOT NULL,
        price FLOAT NOT NULL DEFAULT 0,
        sequence_no INT NOT NULL DEFAULT 0,
        status VARCHAR(45) NOT NULL DEFAULT '0' COMMENT '0 = Active, 1 = Inactive (matches tbl_addons)',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uq_default_addons_name (addon)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `).catch((err) => {
      tableReadyPromise = null;
      throw err;
    });
  }
  return tableReadyPromise;
}

/**
 * One-time idempotent seed of tbl_default_addons from Demo Cleaners add-ons (unpriced).
 * Only runs when tbl_default_addons currently has 0 rows.
 */
async function seedDefaultAddonsFromDemoCleanersIfEmpty() {
  await ensureDefaultAddonsTable();

  const countRows = await mySqlQury("SELECT COUNT(*) AS cnt FROM tbl_default_addons");
  const existingCount = countRows && countRows[0] ? Number(countRows[0].cnt || 0) : 0;
  if (existingCount > 0) {
    return { seeded: false, inserted: 0, existingCount };
  }

  if (DEMO_CLEANERS_DEFAULT_ADDONS.length === 0) {
    return { seeded: true, inserted: 0, existingCount: 0 };
  }

  const values = DEMO_CLEANERS_DEFAULT_ADDONS.map((item) => [
    item.addon,
    0,
    Number(item.sequence_no) || 0,
    item.status === "1" ? "1" : "0",
  ]);

  const result = await mySqlQury(
    `INSERT IGNORE INTO tbl_default_addons (addon, price, sequence_no, status) VALUES ?`,
    [values]
  );

  return {
    seeded: true,
    inserted: Number(result && result.affectedRows ? result.affectedRows : 0),
    existingCount: 0,
  };
}

/**
 * Copies all active default add-ons from tbl_default_addons into tbl_addons
 * for the given newly created store, without any job-map pricing (price = 0).
 * Idempotent: skips any addon name (case-insensitive) that already exists for targetStoreId.
 */
async function copyDefaultAddonsToStore(targetStoreId, options = {}) {
  const dstId = parseInt(targetStoreId, 10) || 0;
  if (dstId <= 0) {
    return { success: false, copiedCount: 0, skippedCount: 0, message: "Invalid target store ID." };
  }

  await ensureDefaultAddonsTable();

  const includeInactive = Boolean(options.includeInactive);
  const externalConn = options.externalConn || null;

  const manageTx = !externalConn;
  const dbConn = externalConn || (await conn.promise().getConnection());

  try {
    if (manageTx) await dbConn.beginTransaction();

    const whereStatus = includeInactive ? "" : "WHERE status = '0'";
    const [defaultItems] = await dbConn.query(
      `SELECT id, addon, sequence_no, status
       FROM tbl_default_addons
       ${whereStatus}
       ORDER BY sequence_no ASC, id ASC`
    );

    if (!defaultItems || defaultItems.length === 0) {
      if (manageTx) await dbConn.commit();
      return { success: true, copiedCount: 0, skippedCount: 0 };
    }

    const [existingRows] = await dbConn.query(
      `SELECT addon FROM tbl_addons WHERE store_ID = ?`,
      [String(dstId)]
    );
    const existingNames = new Set(
      (existingRows || [])
        .map((r) => String(r.addon || "").trim().toLowerCase())
        .filter(Boolean)
    );

    const batchValues = [];
    let skippedCount = 0;

    for (const item of defaultItems) {
      const cleanName = String(item.addon || "").trim().slice(0, 45);
      if (!cleanName) continue;
      if (existingNames.has(cleanName.toLowerCase())) {
        skippedCount++;
        continue;
      }
      existingNames.add(cleanName.toLowerCase());

      const cleanStatus = String(item.status) === "1" ? "1" : "0";
      batchValues.push([cleanName, 0, cleanStatus, String(dstId)]);
    }

    if (batchValues.length === 0) {
      if (manageTx) await dbConn.commit();
      return { success: true, copiedCount: 0, skippedCount };
    }

    for (let i = 0; i < batchValues.length; i += 100) {
      const chunk = batchValues.slice(i, i + 100);
      await dbConn.query(
        `INSERT INTO tbl_addons (addon, price, status, store_ID) VALUES ?`,
        [chunk]
      );
    }

    if (manageTx) await dbConn.commit();
    return { success: true, copiedCount: batchValues.length, skippedCount };
  } catch (err) {
    if (manageTx) {
      try {
        await dbConn.rollback();
      } catch (rbErr) {
        console.error("[copyDefaultAddonsToStore] rollback error:", rbErr.message);
      }
    }
    console.error("[copyDefaultAddonsToStore] Error:", err);
    return { success: false, copiedCount: 0, skippedCount: 0, message: err.message };
  } finally {
    if (manageTx && dbConn) dbConn.release();
  }
}

module.exports = {
  DEMO_CLEANERS_DEFAULT_ADDONS,
  ensureDefaultAddonsTable,
  seedDefaultAddonsFromDemoCleanersIfEmpty,
  copyDefaultAddonsToStore,
};
