const express = require("express");
const router = express.Router();
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const auth = require("../middelwer/auth");
const access = require("../middelwer/access");
const { conn, mySqlQury } = require("../middelwer/db");
const { compareJobTypesBySequence } = require("../middelwer/jobTypeOrderHelper");
const { isSuperAdminAccess } = require("../middelwer/defaultServicesHelper");
const { ensureDefaultJobTypesTable } = require("../middelwer/defaultJobTypesHelper");

// Share public/uploads/job-types with store Job Maps so copied image references resolve directly
const UPLOAD_SUBDIR = path.join(__dirname, "../public/uploads/job-types");
if (!fs.existsSync(UPLOAD_SUBDIR)) {
  fs.mkdirSync(UPLOAD_SUBDIR, { recursive: true });
}

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    if (!fs.existsSync(UPLOAD_SUBDIR)) {
      fs.mkdirSync(UPLOAD_SUBDIR, { recursive: true });
    }
    cb(null, UPLOAD_SUBDIR);
  },
  filename: function (req, file, cb) {
    const ext = path.extname(file.originalname || "").toLowerCase();
    const base = path
      .basename(file.originalname || "default_job_map", ext)
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .slice(0, 60);
    cb(null, `${Date.now()}-${base}${ext}`);
  },
});

const uploadDefaultJtImage = multer({
  storage,
  limits: { fileSize: 2 * 1024 * 1024 }, // 2MB
  fileFilter: (req, file, cb) => {
    const allowedMimes = ["image/png", "image/jpg", "image/jpeg", "image/webp"];
    if (allowedMimes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      const err = new Error("Only .png, .jpg, .jpeg and .webp image formats are allowed!");
      err.name = "ExtensionError";
      cb(err, false);
    }
  },
});

function handleImageUpload(req, res, next) {
  uploadDefaultJtImage.single("image")(req, res, (err) => {
    if (err) {
      req.flash("error", err.message || "Invalid image upload.");
      return res.redirect(req.get("Referrer") || "/tool/default-job-maps");
    }
    return next();
  });
}

async function safeUnlinkUnreferencedImage(filename) {
  if (!filename || typeof filename !== "string") return;
  const safeName = path.basename(filename.trim());
  if (!safeName) return;
  try {
    const [defRef] = await mySqlQury(
      "SELECT COUNT(*) AS cnt FROM tbl_default_job_types WHERE image = ?",
      [safeName]
    );
    const [storeRef] = await mySqlQury(
      "SELECT COUNT(*) AS cnt FROM tbl_job_types WHERE image = ?",
      [safeName]
    );
    if (Number(defRef?.cnt || 0) > 0 || Number(storeRef?.cnt || 0) > 0) {
      return; // Still referenced by another default or store job map
    }
    const fullPath = path.join(UPLOAD_SUBDIR, safeName);
    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      fs.unlinkSync(fullPath);
    }
  } catch (err) {
    console.warn(`[DefaultJobMaps] Could not delete image ${safeName}:`, err.message);
  }
}

function normalizeStatus(raw) {
  if (raw === undefined || raw === null) return "active";
  const str = String(raw).trim().toLowerCase();
  if (str === "inactive" || str === "0" || str === "false" || str === "deactive" || str === "disabled") {
    return "inactive";
  }
  return "active";
}

async function requireSuperAdmin(req, res, isJson = false) {
  const accessdata = await access(req.user, { lightweight: isJson });
  if (!req.user || req.user.loginas == 0 || !isSuperAdminAccess(accessdata)) {
    if (isJson) {
      res.status(403).json({
        success: false,
        message: "Forbidden: Super Admin access required.",
      });
    } else {
      req.flash("error", "You are not authorized to access Default Job Maps.");
      res.redirect("/index");
    }
    return null;
  }
  return accessdata;
}

function collectDescendantIds(rows, rootId) {
  const targetId = Number(rootId);
  const childrenByParent = new Map();
  for (const r of rows) {
    const pid = r.parent_id !== null && r.parent_id !== undefined ? Number(r.parent_id) : null;
    if (pid !== null) {
      if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
      childrenByParent.get(pid).push(Number(r.id));
    }
  }
  const descendants = new Set();
  const stack = [...(childrenByParent.get(targetId) || [])];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!descendants.has(cur)) {
      descendants.add(cur);
      const kids = childrenByParent.get(cur) || [];
      for (const k of kids) stack.push(k);
    }
  }
  return descendants;
}

function buildDefaultJobTypeTree(rows) {
  const byId = new Map();
  const roots = [];

  for (const r of rows) {
    byId.set(Number(r.id), {
      id: Number(r.id),
      parent_id: r.parent_id !== null && r.parent_id !== undefined ? Number(r.parent_id) : null,
      name: r.name || "",
      description: r.description || "",
      image: r.image || "",
      image_url: r.image ? `/uploads/job-types/${encodeURIComponent(path.basename(r.image))}` : "",
      status: normalizeStatus(r.status),
      sequence_no: Number(r.sequence_no) || 0,
      children: [],
      depth: 0,
      childCount: 0,
      totalDescendantCount: 0,
    });
  }

  for (const node of byId.values()) {
    const parentNode = node.parent_id !== null ? byId.get(node.parent_id) : null;
    if (parentNode && parentNode.id !== node.id) {
      parentNode.children.push(node);
    } else {
      roots.push(node);
    }
  }

  function sortAndCompute(nodes, depth) {
    nodes.sort(compareJobTypesBySequence);
    let total = 0;
    for (let idx = 0; idx < nodes.length; idx++) {
      const node = nodes[idx];
      node.depth = depth;
      if (!node.sequence_no || node.sequence_no <= 0) {
        node.sequence_no = idx + 1;
      }
      const desc = sortAndCompute(node.children, depth + 1);
      node.childCount = node.children.length;
      node.totalDescendantCount = desc;
      total += 1 + desc;
    }
    return total;
  }

  sortAndCompute(roots, 0);
  return roots;
}

function flattenTreeOptions(nodes, excludeIds = new Set(), prefix = "") {
  const options = [];
  for (const node of nodes) {
    if (excludeIds.has(node.id)) continue;
    const label = prefix ? `${prefix} › ${node.name}` : node.name;
    options.push({
      id: node.id,
      label,
      name: node.name,
      depth: node.depth,
      status: node.status,
    });
    if (node.children && node.children.length > 0) {
      options.push(...flattenTreeOptions(node.children, excludeIds, label));
    }
  }
  return options;
}

async function getNextSiblingSequence(parentId, queryFn = mySqlQury) {
  const pid = parentId !== null && parentId !== undefined && Number(parentId) > 0 ? Number(parentId) : null;
  const rows = pid === null
    ? await queryFn(
        "SELECT COALESCE(MAX(sequence_no), 0) AS max_seq FROM tbl_default_job_types WHERE parent_id IS NULL"
      )
    : await queryFn(
        "SELECT COALESCE(MAX(sequence_no), 0) AS max_seq FROM tbl_default_job_types WHERE parent_id = ?",
        [pid]
      );
  return (rows && rows[0] ? Number(rows[0].max_seq || 0) : 0) + 1;
}

async function compactSiblingSequences(parentId, dbConn = null) {
  const pid = parentId !== null && parentId !== undefined && Number(parentId) > 0 ? Number(parentId) : null;
  const exec = dbConn
    ? async (sql, params) => {
        const [rows] = await dbConn.query(sql, params);
        return rows;
      }
    : mySqlQury;

  const siblings = pid === null
    ? await exec(
        "SELECT id, name, sequence_no FROM tbl_default_job_types WHERE parent_id IS NULL ORDER BY sequence_no ASC, name ASC, id ASC"
      )
    : await exec(
        "SELECT id, name, sequence_no FROM tbl_default_job_types WHERE parent_id = ? ORDER BY sequence_no ASC, name ASC, id ASC",
        [pid]
      );

  const sorted = [...(siblings || [])].sort(compareJobTypesBySequence);
  for (let i = 0; i < sorted.length; i++) {
    const seq = i + 1;
    if (Number(sorted[i].sequence_no) !== seq) {
      await exec("UPDATE tbl_default_job_types SET sequence_no = ? WHERE id = ?", [seq, sorted[i].id]);
    }
  }
}

// =====================================================================
// GET /tool/default-job-maps — Hierarchical Tree View (Super Admin Only)
// =====================================================================
router.get("/", auth, async (req, res) => {
  try {
    const accessdata = await requireSuperAdmin(req, res, false);
    if (!accessdata) return;

    await ensureDefaultJobTypesTable();
    const rows = await mySqlQury(
      `SELECT id, parent_id, name, description, image, status, sequence_no
       FROM tbl_default_job_types
       ORDER BY sequence_no ASC, name ASC, id ASC`
    );

    const jobTypeTree = buildDefaultJobTypeTree(rows || []);
    let total = 0;
    let roots = 0;
    let subtypes = 0;
    let active = 0;
    let inactive = 0;

    for (const r of rows || []) {
      total++;
      if (r.parent_id === null || r.parent_id === undefined) roots++;
      else subtypes++;
      if (normalizeStatus(r.status) === "active") active++;
      else inactive++;
    }

    return res.render("default_job_maps", {
      jobTypeTree,
      stats: { total, roots, subtypes, active, inactive },
      accessdata,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("Error in GET /tool/default-job-maps:", error);
    req.flash("error", "Failed to load Default Job Maps.");
    return res.redirect("/index");
  }
});

// =====================================================================
// GET /tool/default-job-maps/create — Add Default Job Map Form
// =====================================================================
router.get("/create", auth, async (req, res) => {
  try {
    const accessdata = await requireSuperAdmin(req, res, false);
    if (!accessdata) return;

    await ensureDefaultJobTypesTable();
    const rows = await mySqlQury(
      `SELECT id, parent_id, name, description, image, status, sequence_no
       FROM tbl_default_job_types
       ORDER BY sequence_no ASC, name ASC, id ASC`
    );

    let preselectedParent = null;
    if (req.query.parent_id) {
      const parsed = Number(req.query.parent_id);
      if (Number.isInteger(parsed) && rows.some((r) => Number(r.id) === parsed)) {
        preselectedParent = parsed;
      }
    }

    const tree = buildDefaultJobTypeTree(rows || []);
    const parentOptions = flattenTreeOptions(tree);

    return res.render("default_job_map_form", {
      mode: "create",
      jobType: {
        id: null,
        parent_id: preselectedParent,
        name: "",
        description: "",
        image: "",
        image_url: "",
        status: "active",
      },
      parentOptions,
      accessdata,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("Error in GET /tool/default-job-maps/create:", error);
    req.flash("error", "Failed to open Add Default Job Map form.");
    return res.redirect("/tool/default-job-maps");
  }
});

// =====================================================================
// POST /tool/default-job-maps/create — Persist New Default Job Map
// =====================================================================
router.post("/create", auth, handleImageUpload, async (req, res) => {
  try {
    const accessdata = await requireSuperAdmin(req, res, false);
    if (!accessdata) {
      if (req.file) await safeUnlinkUnreferencedImage(req.file.filename);
      return;
    }

    if (process.env.DISABLE_DB_WRITE === "true") {
      if (req.file) await safeUnlinkUnreferencedImage(req.file.filename);
      req.flash("error", "Demo mode: write operations are disabled.");
      return res.redirect("/tool/default-job-maps");
    }

    await ensureDefaultJobTypesTable();

    const name = String(req.body.name || "").trim();
    if (!name) {
      if (req.file) await safeUnlinkUnreferencedImage(req.file.filename);
      req.flash("error", "Job Map name is required.");
      return res.redirect(req.get("Referrer") || "/tool/default-job-maps/create");
    }

    let parentId = null;
    if (req.body.parent_id !== undefined && String(req.body.parent_id).trim() !== "") {
      const parsedParent = Number(req.body.parent_id);
      if (!Number.isInteger(parsedParent) || parsedParent <= 0) {
        if (req.file) await safeUnlinkUnreferencedImage(req.file.filename);
        req.flash("error", "Invalid parent Job Map selected.");
        return res.redirect(req.get("Referrer") || "/tool/default-job-maps/create");
      }
      const parentCheck = await mySqlQury(
        "SELECT id FROM tbl_default_job_types WHERE id = ? LIMIT 1",
        [parsedParent]
      );
      if (!parentCheck || parentCheck.length === 0) {
        if (req.file) await safeUnlinkUnreferencedImage(req.file.filename);
        req.flash("error", "Selected parent Job Map was not found.");
        return res.redirect(req.get("Referrer") || "/tool/default-job-maps/create");
      }
      parentId = parsedParent;
    }

    const dupRows = parentId === null
      ? await mySqlQury(
          "SELECT id FROM tbl_default_job_types WHERE parent_id IS NULL AND LOWER(TRIM(name)) = LOWER(?) LIMIT 1",
          [name]
        )
      : await mySqlQury(
          "SELECT id FROM tbl_default_job_types WHERE parent_id = ? AND LOWER(TRIM(name)) = LOWER(?) LIMIT 1",
          [parentId, name]
        );

    if (dupRows && dupRows.length > 0) {
      if (req.file) await safeUnlinkUnreferencedImage(req.file.filename);
      req.flash("error", `A default job map named "${name}" already exists at this level.`);
      return res.redirect(req.get("Referrer") || "/tool/default-job-maps/create");
    }

    const description = req.body.description !== undefined ? String(req.body.description).trim() || null : null;
    const status = normalizeStatus(req.body.status);
    const imageFilename = req.file && req.file.filename ? req.file.filename : null;
    const nextSeq = await getNextSiblingSequence(parentId);

    await mySqlQury(
      `INSERT INTO tbl_default_job_types (parent_id, name, description, image, status, sequence_no)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [parentId, name, description, imageFilename, status, nextSeq]
    );

    req.flash("success", `Default Job Map "${name}" created successfully!`);
    return res.redirect("/tool/default-job-maps");
  } catch (error) {
    if (req.file) await safeUnlinkUnreferencedImage(req.file.filename);
    console.error("Error in POST /tool/default-job-maps/create:", error);
    req.flash("error", "Failed to create Default Job Map.");
    return res.redirect("/tool/default-job-maps/create");
  }
});

// =====================================================================
// GET /tool/default-job-maps/edit/:id — Edit Default Job Map Form
// =====================================================================
router.get("/edit/:id", auth, async (req, res) => {
  try {
    const accessdata = await requireSuperAdmin(req, res, false);
    if (!accessdata) return;

    await ensureDefaultJobTypesTable();
    const id = parseInt(req.params.id, 10) || 0;
    if (id <= 0) {
      req.flash("error", "Invalid Default Job Map ID.");
      return res.redirect("/tool/default-job-maps");
    }

    const rows = await mySqlQury(
      `SELECT id, parent_id, name, description, image, status, sequence_no
       FROM tbl_default_job_types
       ORDER BY sequence_no ASC, name ASC, id ASC`
    );

    const existing = (rows || []).find((r) => Number(r.id) === id);
    if (!existing) {
      req.flash("error", "Default Job Map not found.");
      return res.redirect("/tool/default-job-maps");
    }

    const excludeIds = collectDescendantIds(rows || [], id);
    excludeIds.add(id);

    const tree = buildDefaultJobTypeTree(rows || []);
    const parentOptions = flattenTreeOptions(tree, excludeIds);

    return res.render("default_job_map_form", {
      mode: "edit",
      jobType: {
        id: Number(existing.id),
        parent_id: existing.parent_id !== null && existing.parent_id !== undefined ? Number(existing.parent_id) : null,
        name: existing.name || "",
        description: existing.description || "",
        image: existing.image || "",
        image_url: existing.image ? `/uploads/job-types/${encodeURIComponent(path.basename(existing.image))}` : "",
        status: normalizeStatus(existing.status),
      },
      parentOptions,
      accessdata,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("Error in GET /tool/default-job-maps/edit/:id:", error);
    req.flash("error", "Failed to load Default Job Map.");
    return res.redirect("/tool/default-job-maps");
  }
});

// =====================================================================
// POST /tool/default-job-maps/edit/:id — Update Default Job Map
// =====================================================================
router.post("/edit/:id", auth, handleImageUpload, async (req, res) => {
  try {
    const accessdata = await requireSuperAdmin(req, res, false);
    if (!accessdata) {
      if (req.file) await safeUnlinkUnreferencedImage(req.file.filename);
      return;
    }

    if (process.env.DISABLE_DB_WRITE === "true") {
      if (req.file) await safeUnlinkUnreferencedImage(req.file.filename);
      req.flash("error", "Demo mode: write operations are disabled.");
      return res.redirect("/tool/default-job-maps");
    }

    await ensureDefaultJobTypesTable();
    const id = parseInt(req.params.id, 10) || 0;
    if (id <= 0) {
      if (req.file) await safeUnlinkUnreferencedImage(req.file.filename);
      req.flash("error", "Invalid Default Job Map ID.");
      return res.redirect("/tool/default-job-maps");
    }

    const allRows = await mySqlQury(
      "SELECT id, parent_id, name, description, image, status, sequence_no FROM tbl_default_job_types"
    );
    const existing = (allRows || []).find((r) => Number(r.id) === id);
    if (!existing) {
      if (req.file) await safeUnlinkUnreferencedImage(req.file.filename);
      req.flash("error", "Default Job Map not found.");
      return res.redirect("/tool/default-job-maps");
    }

    const name = String(req.body.name || "").trim();
    if (!name) {
      if (req.file) await safeUnlinkUnreferencedImage(req.file.filename);
      req.flash("error", "Job Map name is required.");
      return res.redirect(`/tool/default-job-maps/edit/${id}`);
    }

    let newParentId = null;
    if (req.body.parent_id !== undefined && String(req.body.parent_id).trim() !== "") {
      const parsedParent = Number(req.body.parent_id);
      if (!Number.isInteger(parsedParent) || parsedParent <= 0) {
        if (req.file) await safeUnlinkUnreferencedImage(req.file.filename);
        req.flash("error", "Invalid parent Job Map selected.");
        return res.redirect(`/tool/default-job-maps/edit/${id}`);
      }
      const forbidden = collectDescendantIds(allRows || [], id);
      forbidden.add(id);
      if (forbidden.has(parsedParent)) {
        if (req.file) await safeUnlinkUnreferencedImage(req.file.filename);
        req.flash("error", "A Job Map cannot be moved under itself or one of its own sub-types.");
        return res.redirect(`/tool/default-job-maps/edit/${id}`);
      }
      const parentRow = (allRows || []).find((r) => Number(r.id) === parsedParent);
      if (!parentRow) {
        if (req.file) await safeUnlinkUnreferencedImage(req.file.filename);
        req.flash("error", "Selected parent Job Map was not found.");
        return res.redirect(`/tool/default-job-maps/edit/${id}`);
      }
      newParentId = parsedParent;
    }

    const dupRows = newParentId === null
      ? await mySqlQury(
          "SELECT id FROM tbl_default_job_types WHERE parent_id IS NULL AND LOWER(TRIM(name)) = LOWER(?) AND id != ? LIMIT 1",
          [name, id]
        )
      : await mySqlQury(
          "SELECT id FROM tbl_default_job_types WHERE parent_id = ? AND LOWER(TRIM(name)) = LOWER(?) AND id != ? LIMIT 1",
          [newParentId, name, id]
        );
    if (dupRows && dupRows.length > 0) {
      if (req.file) await safeUnlinkUnreferencedImage(req.file.filename);
      req.flash("error", `Another default job map named "${name}" already exists at this level.`);
      return res.redirect(`/tool/default-job-maps/edit/${id}`);
    }

    const oldParentId = existing.parent_id !== null && existing.parent_id !== undefined ? Number(existing.parent_id) : null;
    const parentChanged = oldParentId !== newParentId;
    const nextSeq = parentChanged ? await getNextSiblingSequence(newParentId) : Number(existing.sequence_no || 1);

    const description = req.body.description !== undefined ? String(req.body.description).trim() || null : null;
    const status = normalizeStatus(req.body.status);
    const removeImg = String(req.body.remove_image || "0") === "1";

    let finalImage = existing.image || null;
    let oldImageToCleanup = null;
    if (req.file && req.file.filename) {
      oldImageToCleanup = existing.image || null;
      finalImage = req.file.filename;
    } else if (removeImg) {
      oldImageToCleanup = existing.image || null;
      finalImage = null;
    }

    await mySqlQury(
      `UPDATE tbl_default_job_types
       SET parent_id = ?, name = ?, description = ?, image = ?, status = ?, sequence_no = ?
       WHERE id = ?`,
      [newParentId, name, description, finalImage, status, nextSeq, id]
    );

    if (parentChanged) {
      await compactSiblingSequences(oldParentId);
    }
    if (oldImageToCleanup && oldImageToCleanup !== finalImage) {
      await safeUnlinkUnreferencedImage(oldImageToCleanup);
    }

    req.flash("success", `Default Job Map "${name}" updated successfully!`);
    return res.redirect("/tool/default-job-maps");
  } catch (error) {
    if (req.file) await safeUnlinkUnreferencedImage(req.file.filename);
    console.error("Error in POST /tool/default-job-maps/edit/:id:", error);
    req.flash("error", "Failed to update Default Job Map.");
    return res.redirect(`/tool/default-job-maps/edit/${req.params.id}`);
  }
});

// =====================================================================
// POST /tool/default-job-maps/status/:id — AJAX Active / Inactive Switch
// =====================================================================
router.post("/status/:id", auth, async (req, res) => {
  try {
    const accessdata = await requireSuperAdmin(req, res, true);
    if (!accessdata) return;

    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Demo mode: write operations are disabled." });
    }

    await ensureDefaultJobTypesTable();
    const id = parseInt(req.params.id, 10) || 0;
    if (id <= 0) {
      return res.status(400).json({ success: false, message: "Invalid Default Job Map ID." });
    }

    const nextStatus = normalizeStatus(req.body.status);
    const result = await mySqlQury(
      "UPDATE tbl_default_job_types SET status = ? WHERE id = ?",
      [nextStatus, id]
    );
    if (!result || result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: "Default Job Map not found." });
    }

    return res.status(200).json({ success: true, id, status: nextStatus });
  } catch (error) {
    console.error("Error in POST /tool/default-job-maps/status/:id:", error);
    return res.status(500).json({ success: false, message: "Failed to update status." });
  }
});

// =====================================================================
// POST /tool/default-job-maps/reorder — Sibling Drag & Move Position
// =====================================================================
router.post("/reorder", auth, async (req, res) => {
  let dbConn = null;
  try {
    const accessdata = await requireSuperAdmin(req, res, true);
    if (!accessdata) return;

    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Demo mode: write operations are disabled." });
    }

    await ensureDefaultJobTypesTable();
    const action = String(req.body.action || "").trim();

    dbConn = await conn.promise().getConnection();
    await dbConn.beginTransaction();

    if (action === "drag_reorder") {
      const parentIdRaw = req.body.parent_id;
      const parentId =
        parentIdRaw === null || parentIdRaw === undefined || String(parentIdRaw).trim() === ""
          ? null
          : Number(parentIdRaw);
      const orderedIds = Array.isArray(req.body.ordered_ids)
        ? req.body.ordered_ids.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0)
        : [];

      if (orderedIds.length === 0) {
        await dbConn.rollback();
        return res.status(400).json({ success: false, message: "Invalid reorder list." });
      }

      const [siblings] = parentId === null
        ? await dbConn.query(
            "SELECT id, name, sequence_no FROM tbl_default_job_types WHERE parent_id IS NULL ORDER BY sequence_no ASC, name ASC, id ASC"
          )
        : await dbConn.query(
            "SELECT id, name, sequence_no FROM tbl_default_job_types WHERE parent_id = ? ORDER BY sequence_no ASC, name ASC, id ASC",
            [parentId]
          );

      const siblingIdSet = new Set((siblings || []).map((s) => Number(s.id)));
      const finalOrder = [];
      const seen = new Set();

      for (const id of orderedIds) {
        if (siblingIdSet.has(id) && !seen.has(id)) {
          seen.add(id);
          finalOrder.push(id);
        }
      }
      for (const s of [...(siblings || [])].sort(compareJobTypesBySequence)) {
        const sid = Number(s.id);
        if (!seen.has(sid)) {
          seen.add(sid);
          finalOrder.push(sid);
        }
      }

      const updates = [];
      for (let i = 0; i < finalOrder.length; i++) {
        const seq = i + 1;
        await dbConn.query("UPDATE tbl_default_job_types SET sequence_no = ? WHERE id = ?", [
          seq,
          finalOrder[i],
        ]);
        updates.push({ id: finalOrder[i], sequence_no: seq });
      }

      await dbConn.commit();
      return res.status(200).json({
        success: true,
        message: "Default Job Map sequence updated.",
        updates,
      });
    }

    if (action === "move_to_position") {
      const targetId = Number(req.body.id);
      if (!Number.isInteger(targetId) || targetId <= 0) {
        await dbConn.rollback();
        return res.status(400).json({ success: false, message: "Invalid item ID." });
      }

      const [itemRows] = await dbConn.query(
        "SELECT id, parent_id FROM tbl_default_job_types WHERE id = ? LIMIT 1",
        [targetId]
      );
      if (!itemRows || itemRows.length === 0) {
        await dbConn.rollback();
        return res.status(404).json({ success: false, message: "Default Job Map not found." });
      }

      const parentId =
        itemRows[0].parent_id !== null && itemRows[0].parent_id !== undefined
          ? Number(itemRows[0].parent_id)
          : null;

      const [siblings] = parentId === null
        ? await dbConn.query(
            "SELECT id, name, sequence_no FROM tbl_default_job_types WHERE parent_id IS NULL ORDER BY sequence_no ASC, name ASC, id ASC"
          )
        : await dbConn.query(
            "SELECT id, name, sequence_no FROM tbl_default_job_types WHERE parent_id = ? ORDER BY sequence_no ASC, name ASC, id ASC",
            [parentId]
          );

      const ordered = [...(siblings || [])].sort(compareJobTypesBySequence).map((s) => Number(s.id));
      const curIdx = ordered.indexOf(targetId);
      if (curIdx === -1) {
        await dbConn.rollback();
        return res.status(404).json({ success: false, message: "Sibling item not found." });
      }

      const rawPos = req.body.target_position;
      let destIdx = curIdx;
      if (rawPos === "top") {
        destIdx = 0;
      } else if (rawPos === "bottom") {
        destIdx = ordered.length - 1;
      } else {
        const parsed = parseInt(rawPos, 10);
        if (!Number.isInteger(parsed) || parsed < 1) {
          await dbConn.rollback();
          return res.status(400).json({ success: false, message: "Invalid target position." });
        }
        destIdx = Math.min(Math.max(parsed - 1, 0), ordered.length - 1);
      }

      ordered.splice(curIdx, 1);
      ordered.splice(destIdx, 0, targetId);

      const updates = [];
      for (let i = 0; i < ordered.length; i++) {
        const seq = i + 1;
        await dbConn.query("UPDATE tbl_default_job_types SET sequence_no = ? WHERE id = ?", [
          seq,
          ordered[i],
        ]);
        updates.push({ id: ordered[i], sequence_no: seq });
      }

      await dbConn.commit();
      return res.status(200).json({
        success: true,
        message: `Moved to position #${destIdx + 1}.`,
        updates,
      });
    }

    await dbConn.rollback();
    return res.status(400).json({ success: false, message: "Unsupported reorder action." });
  } catch (error) {
    if (dbConn) {
      try {
        await dbConn.rollback();
      } catch (_) {}
    }
    console.error("Error in POST /tool/default-job-maps/reorder:", error);
    return res.status(500).json({ success: false, message: "Failed to reorder Default Job Maps." });
  } finally {
    if (dbConn) dbConn.release();
  }
});

// =====================================================================
// POST /tool/default-job-maps/delete/:id — Delete + Cascade Children
// =====================================================================
router.post("/delete/:id", auth, async (req, res) => {
  try {
    const accessdata = await requireSuperAdmin(req, res, false);
    if (!accessdata) return;

    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "Demo mode: write operations are disabled.");
      return res.redirect("/tool/default-job-maps");
    }

    await ensureDefaultJobTypesTable();
    const id = parseInt(req.params.id, 10) || 0;
    if (id <= 0) {
      req.flash("error", "Invalid Default Job Map ID.");
      return res.redirect("/tool/default-job-maps");
    }

    const allRows = await mySqlQury("SELECT id, parent_id, name, image FROM tbl_default_job_types");
    const target = (allRows || []).find((r) => Number(r.id) === id);
    if (!target) {
      req.flash("error", "Default Job Map not found.");
      return res.redirect("/tool/default-job-maps");
    }

    const descIds = collectDescendantIds(allRows || [], id);
    descIds.add(id);
    const imagesToCleanup = (allRows || [])
      .filter((r) => descIds.has(Number(r.id)) && r.image)
      .map((r) => r.image);

    const parentId = target.parent_id !== null && target.parent_id !== undefined ? Number(target.parent_id) : null;

    await mySqlQury("DELETE FROM tbl_default_job_types WHERE id = ?", [id]);
    await compactSiblingSequences(parentId);

    for (const img of imagesToCleanup) {
      await safeUnlinkUnreferencedImage(img);
    }

    const removedSubCount = Math.max(0, descIds.size - 1);
    const subMsg = removedSubCount > 0 ? ` (and ${removedSubCount} nested sub-type${removedSubCount === 1 ? "" : "s"})` : "";
    req.flash("success", `Default Job Map "${target.name}"${subMsg} deleted.`);
    return res.redirect("/tool/default-job-maps");
  } catch (error) {
    console.error("Error in POST /tool/default-job-maps/delete/:id:", error);
    req.flash("error", "Failed to delete Default Job Map.");
    return res.redirect("/tool/default-job-maps");
  }
});

module.exports = router;
