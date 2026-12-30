const { conn, mySqlQury } = require("./db");
const { ensureJobTypesSequenceSchema } = require("./jobTypeOrderHelper");

let tableReadyPromise = null;

/**
 * Canonical Default Job Maps seed extracted from 'Demo Cleaners' (store_id = 24)
 * in dump-iclezgkg_icleaners-202612291235.sql (5 parent Job Types + 24 nested Sub-Types).
 */
const DEMO_CLEANERS_DEFAULT_JOB_MAPS = [
  {
    name: "Dry Clean",
    description: null,
    image: null,
    status: "active",
    sequence_no: 1,
    children: [
      { name: "Clean Press", status: "active", sequence_no: 1 },
      { name: "Press Only", status: "active", sequence_no: 2 },
      { name: "Steam Clean", status: "active", sequence_no: 3 },
    ],
  },
  {
    name: "GreenProcess",
    description: null,
    image: null,
    status: "active",
    sequence_no: 2,
    children: [
      { name: "Mail-In", status: "active", sequence_no: 1 },
      { name: "Pickup", status: "active", sequence_no: 2 },
      { name: "Store", status: "active", sequence_no: 3 },
    ],
  },
  {
    name: "Leather",
    description: null,
    image: null,
    status: "active",
    sequence_no: 3,
    children: [
      { name: "Handbag", status: "active", sequence_no: 1 },
      { name: "Leather Garment", status: "active", sequence_no: 2 },
      { name: "Shoes", status: "active", sequence_no: 3 },
      { name: "Sneaker", status: "active", sequence_no: 4 },
      { name: "Suede Garment", status: "active", sequence_no: 5 },
      { name: "Uggs", status: "active", sequence_no: 6 },
    ],
  },
  {
    name: "Tailoring",
    description: null,
    image: null,
    status: "active",
    sequence_no: 4,
    children: [
      { name: "Button", status: "active", sequence_no: 1 },
      { name: "Hem", status: "active", sequence_no: 2 },
      { name: "Hook", status: "active", sequence_no: 3 },
      { name: "Lining", status: "active", sequence_no: 4 },
      { name: "Mending", status: "active", sequence_no: 5 },
      { name: "Patch", status: "active", sequence_no: 6 },
      { name: "Sewing", status: "active", sequence_no: 7 },
      { name: "Sleeve", status: "active", sequence_no: 8 },
      { name: "Zipper", status: "active", sequence_no: 9 },
    ],
  },
  {
    name: "Wash",
    description: null,
    image: null,
    status: "active",
    sequence_no: 5,
    children: [
      { name: "Comforter", status: "active", sequence_no: 1 },
      { name: "Laundry Shirts", status: "active", sequence_no: 2 },
      { name: "Wash Fold", status: "active", sequence_no: 3 },
    ],
  },
];

/**
 * Ensures tbl_default_job_types exists (idempotent, non-destructive).
 */
async function ensureDefaultJobTypesTable() {
  if (!tableReadyPromise) {
    tableReadyPromise = mySqlQury(`
      CREATE TABLE IF NOT EXISTS tbl_default_job_types (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        parent_id INT DEFAULT NULL,
        name VARCHAR(255) NOT NULL,
        description TEXT DEFAULT NULL,
        image VARCHAR(255) DEFAULT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'active',
        sequence_no INT NOT NULL DEFAULT 0,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        KEY idx_default_jt_parent_id (parent_id),
        KEY idx_default_jt_status (status),
        KEY idx_default_jt_parent_seq (parent_id, sequence_no),
        CONSTRAINT fk_default_jt_parent FOREIGN KEY (parent_id)
          REFERENCES tbl_default_job_types (id) ON DELETE CASCADE ON UPDATE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `).catch((err) => {
      tableReadyPromise = null;
      throw err;
    });
  }
  return tableReadyPromise;
}

/**
 * One-time idempotent seed of tbl_default_job_types from Demo Cleaners hierarchy.
 * Only runs when tbl_default_job_types currently has 0 rows.
 */
async function seedDefaultJobTypesFromDemoCleanersIfEmpty() {
  await ensureDefaultJobTypesTable();

  const countRows = await mySqlQury("SELECT COUNT(*) AS cnt FROM tbl_default_job_types");
  const existingCount = countRows && countRows[0] ? Number(countRows[0].cnt || 0) : 0;
  if (existingCount > 0) {
    return { seeded: false, parentCount: 0, subTypeCount: 0, inserted: 0, existingCount };
  }

  const dbConn = await conn.promise().getConnection();
  let parentCount = 0;
  let subTypeCount = 0;

  try {
    await dbConn.beginTransaction();

    for (const parent of DEMO_CLEANERS_DEFAULT_JOB_MAPS) {
      const [parentIns] = await dbConn.query(
        `INSERT INTO tbl_default_job_types (parent_id, name, description, image, status, sequence_no)
         VALUES (NULL, ?, ?, ?, ?, ?)`,
        [
          parent.name,
          parent.description || null,
          parent.image || null,
          parent.status || "active",
          Number(parent.sequence_no) || 0,
        ]
      );
      const newParentId = Number(parentIns.insertId);
      parentCount++;

      const children = Array.isArray(parent.children) ? parent.children : [];
      for (const child of children) {
        await dbConn.query(
          `INSERT INTO tbl_default_job_types (parent_id, name, description, image, status, sequence_no)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            newParentId,
            child.name,
            child.description || null,
            child.image || null,
            child.status || "active",
            Number(child.sequence_no) || 0,
          ]
        );
        subTypeCount++;
      }
    }

    await dbConn.commit();
    return {
      seeded: true,
      parentCount,
      subTypeCount,
      inserted: parentCount + subTypeCount,
      existingCount: 0,
    };
  } catch (err) {
    try {
      await dbConn.rollback();
    } catch (rbErr) {
      console.error("[seedDefaultJobTypesFromDemoCleanersIfEmpty] rollback error:", rbErr.message);
    }
    throw err;
  } finally {
    dbConn.release();
  }
}

/**
 * Copies active Default Job Maps (hierarchical parent Job Types + nested Sub-Types,
 * preserving parent_id links and sequence_no) into tbl_job_types for targetStoreId.
 *
 * Rules:
 * - Inactive parents automatically skip their entire subtree unless includeInactive=true.
 * - Idempotent: if a store already has a job type with the same (parent_id, lowercase name),
 *   reuses that ID without creating duplicates.
 */
async function copyDefaultJobTypesToStore(targetStoreId, options = {}) {
  const dstId = parseInt(targetStoreId, 10) || 0;
  if (dstId <= 0) {
    return {
      success: false,
      parentCount: 0,
      subTypeCount: 0,
      copiedCount: 0,
      skippedCount: 0,
      message: "Invalid target store ID.",
    };
  }

  await ensureDefaultJobTypesTable();
  await ensureJobTypesSequenceSchema();

  const includeInactive = Boolean(options.includeInactive);
  const externalConn = options.externalConn || null;

  const manageTx = !externalConn;
  const dbConn = externalConn || (await conn.promise().getConnection());

  try {
    if (manageTx) await dbConn.beginTransaction();

    const [defaultRows] = await dbConn.query(
      `SELECT id, parent_id, name, description, image, status, sequence_no
       FROM tbl_default_job_types
       ORDER BY COALESCE(parent_id, 0) ASC, sequence_no ASC, id ASC`
    );

    if (!defaultRows || defaultRows.length === 0) {
      if (manageTx) await dbConn.commit();
      return {
        success: true,
        parentCount: 0,
        subTypeCount: 0,
        copiedCount: 0,
        skippedCount: 0,
      };
    }

    // Build parent -> children map to traverse cleanly top-down (skipping inactive subtrees)
    const childrenByParent = new Map();
    const byId = new Map();
    for (const r of defaultRows) {
      const node = {
        id: Number(r.id),
        parent_id: r.parent_id !== null && r.parent_id !== undefined ? Number(r.parent_id) : null,
        name: String(r.name || "").trim(),
        description: r.description !== undefined ? r.description : null,
        image: r.image !== undefined ? r.image : null,
        status: String(r.status || "active").trim().toLowerCase() === "inactive" ? "inactive" : "active",
        sequence_no: Number(r.sequence_no) || 0,
      };
      if (!node.name) continue;
      byId.set(node.id, node);
    }

    const roots = [];
    for (const node of byId.values()) {
      if (node.parent_id !== null && byId.has(node.parent_id) && node.parent_id !== node.id) {
        if (!childrenByParent.has(node.parent_id)) childrenByParent.set(node.parent_id, []);
        childrenByParent.get(node.parent_id).push(node);
      } else {
        roots.push(node);
      }
    }

    const sortNodes = (arr) =>
      arr.sort((a, b) => {
        const sa = a.sequence_no > 0 ? a.sequence_no : 999999;
        const sb = b.sequence_no > 0 ? b.sequence_no : 999999;
        if (sa !== sb) return sa - sb;
        return a.id - b.id;
      });
    sortNodes(roots);
    for (const list of childrenByParent.values()) sortNodes(list);

    // Load any existing store job types for idempotency
    const [existingRows] = await dbConn.query(
      `SELECT id, parent_id, name FROM tbl_job_types WHERE store_id = ?`,
      [dstId]
    );
    const existingKeyToId = new Map();
    for (const ex of existingRows || []) {
      const pid = ex.parent_id !== null && ex.parent_id !== undefined ? Number(ex.parent_id) : 0;
      const key = `${pid}::${String(ex.name || "").trim().toLowerCase()}`;
      existingKeyToId.set(key, Number(ex.id));
    }

    let parentCount = 0;
    let subTypeCount = 0;
    let skippedCount = 0;

    async function insertSubtree(node, targetParentId) {
      if (!includeInactive && node.status !== "active") {
        return;
      }

      const parentKey = targetParentId ? Number(targetParentId) : 0;
      const dedupKey = `${parentKey}::${node.name.toLowerCase()}`;
      let storeNodeId;

      if (existingKeyToId.has(dedupKey)) {
        storeNodeId = existingKeyToId.get(dedupKey);
        skippedCount++;
      } else {
        const [ins] = await dbConn.query(
          `INSERT INTO tbl_job_types (store_id, parent_id, name, description, image, status, sequence_no)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            dstId,
            targetParentId,
            node.name,
            node.description,
            node.image,
            node.status,
            node.sequence_no,
          ]
        );
        storeNodeId = Number(ins.insertId);
        existingKeyToId.set(dedupKey, storeNodeId);
        if (targetParentId === null) {
          parentCount++;
        } else {
          subTypeCount++;
        }
      }

      const kids = childrenByParent.get(node.id) || [];
      for (const child of kids) {
        await insertSubtree(child, storeNodeId);
      }
    }

    for (const root of roots) {
      await insertSubtree(root, null);
    }

    if (manageTx) await dbConn.commit();

    return {
      success: true,
      parentCount,
      subTypeCount,
      copiedCount: parentCount + subTypeCount,
      skippedCount,
    };
  } catch (err) {
    if (manageTx) {
      try {
        await dbConn.rollback();
      } catch (rbErr) {
        console.error("[copyDefaultJobTypesToStore] rollback error:", rbErr.message);
      }
    }
    console.error("[copyDefaultJobTypesToStore] Error:", err);
    return {
      success: false,
      parentCount: 0,
      subTypeCount: 0,
      copiedCount: 0,
      skippedCount: 0,
      message: err.message,
    };
  } finally {
    if (manageTx && dbConn) dbConn.release();
  }
}

module.exports = {
  DEMO_CLEANERS_DEFAULT_JOB_MAPS,
  ensureDefaultJobTypesTable,
  seedDefaultJobTypesFromDemoCleanersIfEmpty,
  copyDefaultJobTypesToStore,
};
