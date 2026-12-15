const { conn, mySqlQury } = require("./db");

let _schemaReady = false;
let _schemaPromise = null;

/**
 * Self-healing one-time schema guard for `tbl_job_types.sequence_no`.
 * Ensures production deployments never throw `Unknown column 'sequence_no'`
 * even if code is pulled before manually running the migration script.
 */
async function ensureJobTypesSequenceSchema() {
  if (_schemaReady) return true;
  if (_schemaPromise) return _schemaPromise;

  _schemaPromise = (async () => {
    try {
      const cols = await mySqlQury("SHOW COLUMNS FROM `tbl_job_types` LIKE 'sequence_no'");
      if (!cols || cols.length === 0) {
        try {
          await mySqlQury(
            "ALTER TABLE `tbl_job_types` ADD COLUMN `sequence_no` INT NOT NULL DEFAULT 0 AFTER `status`"
          );
          console.log("✅ [JobTypes] Auto-added tbl_job_types.sequence_no");
        } catch (alterErr) {
          if (alterErr.code !== "ER_DUP_FIELDNAME") throw alterErr;
        }
      }

      const idxs = await mySqlQury(
        "SHOW INDEX FROM `tbl_job_types` WHERE Key_name = 'idx_job_types_store_parent_seq'"
      );
      if (!idxs || idxs.length === 0) {
        try {
          await mySqlQury(
            "ALTER TABLE `tbl_job_types` ADD INDEX `idx_job_types_store_parent_seq` (`store_id`, `parent_id`, `sequence_no`)"
          );
        } catch (idxErr) {
          if (idxErr.code !== "ER_DUP_KEYNAME") {
            console.warn("⚠️ [JobTypes] Non-fatal index warning:", idxErr.message);
          }
        }
      }

      // Backfill any sibling group containing rows with sequence_no <= 0
      const unseeded = await mySqlQury(
        `SELECT DISTINCT store_id, COALESCE(parent_id, 0) AS parent_key
         FROM tbl_job_types
         WHERE sequence_no IS NULL OR sequence_no <= 0`
      );

      if (unseeded && unseeded.length > 0) {
        const poolConn = await conn.promise().getConnection();
        try {
          await poolConn.beginTransaction();
          for (const grp of unseeded) {
            const storeId = Number(grp.store_id) || 0;
            const parentKey = Number(grp.parent_key) || 0;
            const isRoot = parentKey === 0;

            const [siblings] = await poolConn.query(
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
                await poolConn.query(
                  "UPDATE tbl_job_types SET sequence_no = ? WHERE id = ?",
                  [targetSeq, Number(siblings[i].id)]
                );
              }
            }
          }
          await poolConn.commit();
        } catch (txErr) {
          await poolConn.rollback();
          throw txErr;
        } finally {
          poolConn.release();
        }
      }

      _schemaReady = true;
      return true;
    } catch (err) {
      _schemaPromise = null;
      throw err;
    }
  })();

  return _schemaPromise;
}

/**
 * Standard comparator for Job Type siblings:
 * positive `sequence_no ASC`, then `name ASC`, then `id ASC`.
 */
function compareJobTypesBySequence(a, b) {
  const rawA = Number(a && a.sequence_no);
  const rawB = Number(b && b.sequence_no);
  const seqA = Number.isFinite(rawA) && rawA > 0 ? rawA : Number.MAX_SAFE_INTEGER;
  const seqB = Number.isFinite(rawB) && rawB > 0 ? rawB : Number.MAX_SAFE_INTEGER;
  if (seqA !== seqB) return seqA - seqB;

  const nameA = String((a && (a.name || a.parentName)) || "");
  const nameB = String((b && (b.name || b.parentName)) || "");
  const nameCmp = nameA.localeCompare(nameB);
  if (nameCmp !== 0) return nameCmp;

  return (Number(a && (a.id || a.parentId)) || 0) - (Number(b && (b.id || b.parentId)) || 0);
}

/**
 * Compute next sequential `sequence_no` for a new or reparented Job Type
 * within its exact (store_id, parent_id) sibling group.
 */
async function getNextJobTypeSequence(storeId, parentId) {
  const safeStoreId = Number(storeId) || 0;
  const safeParentId =
    parentId !== null && parentId !== undefined && Number(parentId) > 0
      ? Number(parentId)
      : null;

  const rows = await mySqlQury(
    safeParentId === null
      ? `SELECT COALESCE(MAX(sequence_no), 0) AS max_seq
         FROM tbl_job_types
         WHERE store_id = ? AND (parent_id IS NULL OR parent_id = 0)`
      : `SELECT COALESCE(MAX(sequence_no), 0) AS max_seq
         FROM tbl_job_types
         WHERE store_id = ? AND parent_id = ?`,
    safeParentId === null ? [safeStoreId] : [safeStoreId, safeParentId]
  );

  return (Number(rows && rows[0] ? rows[0].max_seq : 0) || 0) + 1;
}

module.exports = {
  ensureJobTypesSequenceSchema,
  compareJobTypesBySequence,
  getNextJobTypeSequence,
};
