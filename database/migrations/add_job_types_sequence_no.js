/**
 * Idempotent Migration: Add `sequence_no` ordering column and composite index
 * to `tbl_job_types`, then backfill contiguous 1..N sequences per (store_id, parent_id)
 * ordered by current `name ASC, id ASC` so existing visual ordering is preserved.
 *
 * Run: node database/migrations/add_job_types_sequence_no.js
 */
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../../config.env") });
const mysql = require("mysql2/promise");

async function run() {
  const conn = await mysql.createConnection({
    host: (process.env.DB_HOST || "127.0.0.1").replace(/['"]/g, "").trim(),
    port: Number(String(process.env.DB_PORT || "3306").replace(/['"]/g, "").trim()) || 3306,
    user: (process.env.DB_USER || "root").replace(/['"]/g, "").trim(),
    password:
      process.env.DB_PASSWORD !== undefined
        ? String(process.env.DB_PASSWORD).replace(/^["']|["']$/g, "")
        : "",
    database: (process.env.DB_NAME || "iclezgkg_icleaners").replace(/['"]/g, "").trim(),
    connectTimeout: 8000,
  });

  try {
    const [cols] = await conn.query("SHOW COLUMNS FROM `tbl_job_types` LIKE 'sequence_no'");
    if (!cols || cols.length === 0) {
      await conn.query(
        "ALTER TABLE `tbl_job_types` ADD COLUMN `sequence_no` INT NOT NULL DEFAULT 0 AFTER `status`"
      );
      console.log("  [ADDED] tbl_job_types.sequence_no");
    } else {
      console.log("  [SKIP] tbl_job_types.sequence_no already exists");
    }

    const [idxs] = await conn.query(
      "SHOW INDEX FROM `tbl_job_types` WHERE Key_name = 'idx_job_types_store_parent_seq'"
    );
    if (!idxs || idxs.length === 0) {
      await conn.query(
        "ALTER TABLE `tbl_job_types` ADD INDEX `idx_job_types_store_parent_seq` (`store_id`, `parent_id`, `sequence_no`)"
      );
      console.log("  [ADDED] index idx_job_types_store_parent_seq");
    } else {
      console.log("  [SKIP] index idx_job_types_store_parent_seq already exists");
    }

    // Backfill any sibling group that still has rows with sequence_no <= 0
    const [unseeded] = await conn.query(
      `SELECT DISTINCT store_id, COALESCE(parent_id, 0) AS parent_key
       FROM tbl_job_types
       WHERE sequence_no IS NULL OR sequence_no <= 0`
    );

    if (unseeded && unseeded.length > 0) {
      await conn.beginTransaction();
      let updatedCount = 0;

      for (const grp of unseeded) {
        const storeId = Number(grp.store_id) || 0;
        const parentKey = Number(grp.parent_key) || 0;
        const isRoot = parentKey === 0;

        const [siblings] = await conn.query(
          isRoot
            ? `SELECT id, sequence_no
               FROM tbl_job_types
               WHERE store_id = ? AND (parent_id IS NULL OR parent_id = 0)
               ORDER BY CASE WHEN sequence_no > 0 THEN 0 ELSE 1 END,
                        sequence_no ASC, name ASC, id ASC`
            : `SELECT id, sequence_no
               FROM tbl_job_types
               WHERE store_id = ? AND parent_id = ?
               ORDER BY CASE WHEN sequence_no > 0 THEN 0 ELSE 1 END,
                        sequence_no ASC, name ASC, id ASC`,
          isRoot ? [storeId] : [storeId, parentKey]
        );

        for (let i = 0; i < siblings.length; i++) {
          const targetSeq = i + 1;
          if (Number(siblings[i].sequence_no) !== targetSeq) {
            await conn.query(
              "UPDATE tbl_job_types SET sequence_no = ? WHERE id = ?",
              [targetSeq, Number(siblings[i].id)]
            );
            updatedCount++;
          }
        }
      }

      await conn.commit();
      console.log(
        `  [BACKFILLED] ${updatedCount} row(s) across ${unseeded.length} sibling group(s)`
      );
    } else {
      console.log("  [SKIP] All tbl_job_types rows already have valid sequence_no > 0");
    }

    const [summary] = await conn.query(
      `SELECT store_id, COALESCE(parent_id, 0) AS parent_key, COUNT(*) AS cnt,
              MIN(sequence_no) AS min_seq, MAX(sequence_no) AS max_seq
       FROM tbl_job_types
       GROUP BY store_id, COALESCE(parent_id, 0)
       ORDER BY store_id ASC, parent_key ASC
       LIMIT 15`
    );
    console.log("Sample sibling group sequences:", summary);
  } catch (err) {
    try {
      await conn.rollback();
    } catch (_) {}
    throw err;
  } finally {
    await conn.end();
  }
}

run().catch((err) => {
  console.error("Migration failed:", err.message);
  process.exit(1);
});
