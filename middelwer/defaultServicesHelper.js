const fs = require("fs");
const path = require("path");
const { conn, mySqlQury } = require("./db");

let tableReadyPromise = null;

/**
 * Strict Super Admin check:
 * Must be master role (rollType === 'master'), NOT a staff member, and NOT scoped to any specific store.
 */
function isSuperAdminAccess(accessdata) {
  if (!accessdata || !accessdata.topbardata) return false;
  const isMaster = accessdata.logas === "master";
  const isStaff = Number(accessdata.topbardata.is_staff || 0) !== 0;
  const rawStoreId = String(accessdata.topbardata.store_ID || "").trim();
  const hasStore = rawStoreId !== "" && rawStoreId !== "0";
  return Boolean(isMaster && !isStaff && !hasStore);
}

/**
 * Ensures tbl_default_services exists (idempotent, non-destructive).
 */
async function ensureDefaultServicesTable() {
  if (!tableReadyPromise) {
    tableReadyPromise = mySqlQury(`
      CREATE TABLE IF NOT EXISTS tbl_default_services (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        image VARCHAR(255) NOT NULL DEFAULT '',
        no_of_items INT NOT NULL DEFAULT 1,
        sequence_no INT NOT NULL DEFAULT 0,
        status VARCHAR(45) NOT NULL DEFAULT '0' COMMENT '0 = Active, 1 = Inactive (matches tbl_services)',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uq_default_services_name (name)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `).catch((err) => {
      tableReadyPromise = null;
      throw err;
    });
  }
  return tableReadyPromise;
}

/**
 * One-time idempotent seed of tbl_default_services from unique service items in tbl_services.
 * Strips all store IDs, job type mappings, and pricing.
 * Only runs when tbl_default_services currently has 0 rows.
 */
async function seedDefaultServicesFromExistingIfEmpty() {
  await ensureDefaultServicesTable();

  const countRows = await mySqlQury("SELECT COUNT(*) AS cnt FROM tbl_default_services");
  const existingCount = countRows && countRows[0] ? Number(countRows[0].cnt || 0) : 0;
  if (existingCount > 0) {
    return { seeded: false, inserted: 0, existingCount };
  }

  const serviceRows = await mySqlQury(`
    SELECT id, name, image, no_of_items, sequence_no, status
    FROM tbl_services
    WHERE TRIM(COALESCE(name, '')) != ''
    ORDER BY sequence_no ASC, id ASC
  `);

  const dedupMap = new Map(); // lowercase trimmed name -> canonical item
  for (const row of serviceRows || []) {
    const cleanName = String(row.name || "").trim();
    if (!cleanName) continue;
    const key = cleanName.toLowerCase();
    const cleanImage = String(row.image || "").trim();
    const cleanPieces = parseInt(row.no_of_items, 10) > 0 ? parseInt(row.no_of_items, 10) : 1;
    const isActive = String(row.status) === "0";
    const cleanSeq = parseInt(row.sequence_no, 10) || 0;

    if (!dedupMap.has(key)) {
      dedupMap.set(key, {
        name: cleanName,
        image: cleanImage,
        no_of_items: cleanPieces,
        sequence_no: cleanSeq,
        status: isActive ? "0" : "1",
      });
    } else {
      const existing = dedupMap.get(key);
      if (!existing.image && cleanImage) existing.image = cleanImage;
      if (existing.no_of_items <= 1 && cleanPieces > 1) existing.no_of_items = cleanPieces;
      if (existing.status !== "0" && isActive) existing.status = "0";
      if (cleanSeq > 0 && (existing.sequence_no === 0 || cleanSeq < existing.sequence_no)) {
        existing.sequence_no = cleanSeq;
      }
    }
  }

  const uniqueItems = Array.from(dedupMap.values());
  uniqueItems.sort((a, b) => {
    const seqA = a.sequence_no > 0 ? a.sequence_no : 999999;
    const seqB = b.sequence_no > 0 ? b.sequence_no : 999999;
    if (seqA !== seqB) return seqA - seqB;
    return a.name.localeCompare(b.name);
  });

  if (uniqueItems.length === 0) {
    return { seeded: true, inserted: 0, existingCount: 0 };
  }

  const values = uniqueItems.map((item, idx) => [
    item.name,
    item.image,
    item.no_of_items,
    idx + 1,
    item.status,
  ]);

  let inserted = 0;
  for (let i = 0; i < values.length; i += 100) {
    const chunk = values.slice(i, i + 100);
    const result = await mySqlQury(
      `INSERT IGNORE INTO tbl_default_services (name, image, no_of_items, sequence_no, status) VALUES ?`,
      [chunk]
    );
    inserted += Number(result && result.affectedRows ? result.affectedRows : 0);
  }

  return { seeded: true, inserted, existingCount: 0 };
}

/**
 * Ensures uploaded image exists in public/uploads/{small,medium,large} variants.
 */
function ensureUploadVariants(filename) {
  if (!filename || typeof filename !== "string") return;
  const safeFilename = path.basename(filename.trim());
  const uploadsDir = path.join(__dirname, "../public/uploads");
  const sourcePath = path.join(uploadsDir, safeFilename);
  if (!fs.existsSync(sourcePath)) return;

  ["small", "medium", "large"].forEach((size) => {
    const sizeDir = path.join(uploadsDir, size);
    if (!fs.existsSync(sizeDir)) fs.mkdirSync(sizeDir, { recursive: true });
    const targetPath = path.join(sizeDir, safeFilename);
    if (!fs.existsSync(targetPath)) {
      try {
        fs.copyFileSync(sourcePath, targetPath);
      } catch (e) {
        console.warn(`[defaultServicesHelper] Failed copying variant to ${size}:`, e.message);
      }
    }
  });
}

/**
 * Copies a garment image from public/images/service-library into public/uploads/{small,medium,large}.
 */
function copyLibraryImageToUploads(libraryFilename) {
  if (!libraryFilename || typeof libraryFilename !== "string") return "";
  const safeFilename = path.basename(libraryFilename.trim());
  const ext = path.extname(safeFilename).toLowerCase();
  if (![".png", ".jpg", ".jpeg", ".webp"].includes(ext)) return "";

  const libraryDir = path.join(__dirname, "../public/images/service-library");
  let sourcePath = path.join(libraryDir, safeFilename);
  if (!fs.existsSync(sourcePath)) {
    for (const sub of ["medium", "small", "large"]) {
      const candidate = path.join(libraryDir, sub, safeFilename);
      if (fs.existsSync(candidate)) {
        sourcePath = candidate;
        break;
      }
    }
  }
  if (!fs.existsSync(sourcePath)) return "";

  const targetFilename = `${Date.now()}-${safeFilename}`;
  const uploadsDir = path.join(__dirname, "../public/uploads");
  if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

  ["small", "medium", "large"].forEach((size) => {
    const sizeUploadsDir = path.join(uploadsDir, size);
    if (!fs.existsSync(sizeUploadsDir)) fs.mkdirSync(sizeUploadsDir, { recursive: true });
    const sizeLibPath = path.join(libraryDir, size, safeFilename);
    if (fs.existsSync(sizeLibPath)) {
      fs.copyFileSync(sizeLibPath, path.join(sizeUploadsDir, targetFilename));
    } else {
      fs.copyFileSync(sourcePath, path.join(sizeUploadsDir, targetFilename));
    }
  });

  return targetFilename;
}

/**
 * Copies all active default service items from tbl_default_services into tbl_services
 * for the given newly created store, WITHOUT any job mappings or pricing.
 * Idempotent: skips any item name (case-insensitive) that already exists for targetStoreId.
 */
async function copyDefaultServicesToStore(targetStoreId, options = {}) {
  const dstId = parseInt(targetStoreId, 10) || 0;
  if (dstId <= 0) {
    return { success: false, copiedCount: 0, skippedCount: 0, message: "Invalid target store ID." };
  }

  await ensureDefaultServicesTable();

  const includeInactive = Boolean(options.includeInactive);
  const externalConn = options.externalConn || null;
  const queryFn = externalConn
    ? async (sql, params) => {
        const [rows] = await externalConn.query(sql, params);
        return rows;
      }
    : mySqlQury;

  try {
    const whereStatus = includeInactive ? "" : "WHERE status = '0'";
    const defaultItems = await queryFn(
      `SELECT id, name, image, no_of_items, sequence_no, status
       FROM tbl_default_services
       ${whereStatus}
       ORDER BY sequence_no ASC, id ASC`
    );

    if (!defaultItems || defaultItems.length === 0) {
      return { success: true, copiedCount: 0, skippedCount: 0 };
    }

    const existingRows = await queryFn(
      `SELECT name FROM tbl_services WHERE store_ID = ?`,
      [String(dstId)]
    );
    const existingNames = new Set(
      (existingRows || []).map((r) => String(r.name || "").trim().toLowerCase()).filter(Boolean)
    );

    // Inspect tbl_services columns so inserts stay compatible across local & production DBs
    const svcCols = await queryFn("SHOW COLUMNS FROM tbl_services");
    const colSet = new Set((svcCols || []).map((c) => c.Field));

    const insertCols = [
      "store_ID",
      "services_type_id",
      "name",
      "image",
      "services_type_price",
      "status",
    ];
    if (colSet.has("sequence_no")) insertCols.push("sequence_no");
    if (colSet.has("sequance_no")) insertCols.push("sequance_no");
    if (colSet.has("no_of_items")) insertCols.push("no_of_items");
    if (colSet.has("services_type_sequence")) insertCols.push("services_type_sequence");
    if (colSet.has("services_type_items")) insertCols.push("services_type_items");
    if (colSet.has("services_type_ready_time")) insertCols.push("services_type_ready_time");

    const batchValues = [];
    let skippedCount = 0;

    for (let i = 0; i < defaultItems.length; i++) {
      const item = defaultItems[i];
      const cleanName = String(item.name || "").trim();
      if (!cleanName) continue;
      if (existingNames.has(cleanName.toLowerCase())) {
        skippedCount++;
        continue;
      }
      existingNames.add(cleanName.toLowerCase());

      const cleanSeq = parseInt(item.sequence_no, 10) > 0 ? parseInt(item.sequence_no, 10) : i + 1;
      const cleanPieces = parseInt(item.no_of_items, 10) > 0 ? parseInt(item.no_of_items, 10) : 1;
      const cleanStatus = String(item.status) === "1" ? "1" : "0";

      const rowVals = [
        String(dstId),
        "", // no job type mapping
        cleanName,
        String(item.image || ""),
        "", // no pricing
        cleanStatus,
      ];
      if (colSet.has("sequence_no")) rowVals.push(cleanSeq);
      if (colSet.has("sequance_no")) rowVals.push(cleanSeq);
      if (colSet.has("no_of_items")) rowVals.push(cleanPieces);
      if (colSet.has("services_type_sequence")) rowVals.push("");
      if (colSet.has("services_type_items")) rowVals.push("");
      if (colSet.has("services_type_ready_time")) rowVals.push("");

      batchValues.push(rowVals);
    }

    if (batchValues.length === 0) {
      return { success: true, copiedCount: 0, skippedCount };
    }

    const manageTx = !externalConn;
    const dbConn = externalConn || (await conn.promise().getConnection());
    try {
      if (manageTx) await dbConn.beginTransaction();

      for (let i = 0; i < batchValues.length; i += 100) {
        const chunk = batchValues.slice(i, i + 100);
        await dbConn.query(
          `INSERT INTO tbl_services (${insertCols.join(", ")}) VALUES ?`,
          [chunk]
        );
      }

      if (manageTx) await dbConn.commit();
      return { success: true, copiedCount: batchValues.length, skippedCount };
    } catch (txErr) {
      if (manageTx) {
        try {
          await dbConn.rollback();
        } catch (rbErr) {
          console.error("[copyDefaultServicesToStore] rollback error:", rbErr.message);
        }
      }
      throw txErr;
    } finally {
      if (manageTx && dbConn) dbConn.release();
    }
  } catch (err) {
    console.error("[copyDefaultServicesToStore] Error:", err);
    return { success: false, copiedCount: 0, skippedCount: 0, message: err.message };
  }
}

module.exports = {
  isSuperAdminAccess,
  ensureDefaultServicesTable,
  seedDefaultServicesFromExistingIfEmpty,
  copyDefaultServicesToStore,
  ensureUploadVariants,
  copyLibraryImageToUploads,
};
