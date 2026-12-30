const express = require("express");
const router = express.Router();
const auth = require("../middelwer/auth");
const access = require("../middelwer/access");
const { mySqlQury } = require("../middelwer/db");
const { paginateDataTable } = require("../middelwer/dataTableHelper");
const { isSuperAdminAccess } = require("../middelwer/defaultServicesHelper");
const { ensureDefaultAddonsTable } = require("../middelwer/defaultAddonsHelper");

async function requireSuperAdmin(req, res, isJson = false) {
  const accessdata = await access(req.user, { lightweight: isJson });
  if (!req.user || req.user.loginas == 0 || !isSuperAdminAccess(accessdata)) {
    if (isJson) {
      res.status(403).json({
        success: false,
        message: "Forbidden: Super Admin access required.",
        draw: parseInt(req.query.draw, 10) || 1,
        recordsTotal: 0,
        recordsFiltered: 0,
        data: [],
      });
    } else {
      req.flash("error", "You are not authorized to access Default Add-ons.");
      res.redirect("/index");
    }
    return null;
  }
  return accessdata;
}

// =====================================================================
// GET /tool/default-addons — Super Admin Default Add-ons List
// =====================================================================
router.get("/", auth, async (req, res) => {
  try {
    const accessdata = await requireSuperAdmin(req, res, false);
    if (!accessdata) return;

    await ensureDefaultAddonsTable();
    const [stats] = await mySqlQury(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = '0' THEN 1 ELSE 0 END) AS active_count,
        SUM(CASE WHEN status = '1' THEN 1 ELSE 0 END) AS inactive_count,
        COALESCE(MAX(sequence_no), 0) AS max_seq
      FROM tbl_default_addons
    `);

    const nextSeq = (stats && Number(stats.max_seq) > 0 ? Number(stats.max_seq) : 0) + 1;

    return res.render("default_addons", {
      stats: {
        total: Number(stats?.total || 0),
        active: Number(stats?.active_count || 0),
        inactive: Number(stats?.inactive_count || 0),
      },
      nextSeq,
      accessdata,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("Error in GET /tool/default-addons:", error);
    req.flash("error", "Failed to load Default Add-ons.");
    return res.redirect("/index");
  }
});

// =====================================================================
// GET /tool/default-addons/data — Server-Side DataTables JSON
// =====================================================================
router.get("/data", auth, async (req, res) => {
  try {
    const accessdata = await requireSuperAdmin(req, res, true);
    if (!accessdata) return;

    await ensureDefaultAddonsTable();

    const filterConditions = [];
    const statusFilter = String(req.query.status_filter || "all").trim();
    if (statusFilter === "0" || statusFilter === "1") {
      filterConditions.push(`status = '${statusFilter}'`);
    }

    const result = await paginateDataTable(req, {
      select: "id, addon, sequence_no, status",
      from: "tbl_default_addons",
      searchColumns: ["addon"],
      filterWhere: filterConditions,
      defaultOrder: "sequence_no ASC, id ASC",
      columnMap: {
        0: "id",
        1: "sequence_no",
        2: "addon",
        3: "status",
      },
      postProcess: async (rows) => {
        return (rows || []).map((r) => ({
          ...r,
          status: String(r.status) === "1" ? "1" : "0",
          sequence_no: parseInt(r.sequence_no, 10) || 0,
        }));
      },
    });

    return res.status(200).json(result);
  } catch (error) {
    console.error("Error in GET /tool/default-addons/data:", error);
    return res.status(500).json({
      draw: parseInt(req.query.draw, 10) || 1,
      recordsTotal: 0,
      recordsFiltered: 0,
      data: [],
      error: "Failed to load Default Add-ons.",
    });
  }
});

// =====================================================================
// POST /tool/default-addons/add — Create Default Add-on (Unpriced)
// =====================================================================
router.post("/add", auth, async (req, res) => {
  try {
    const accessdata = await requireSuperAdmin(req, res, false);
    if (!accessdata) return;

    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "Demo mode: write operations are disabled.");
      return res.redirect("/tool/default-addons");
    }

    await ensureDefaultAddonsTable();

    const cleanName = String(req.body.addon_name || "").trim().slice(0, 45);
    if (!cleanName) {
      req.flash("error", "Add-on name is required.");
      return res.redirect("/tool/default-addons");
    }

    const dupRows = await mySqlQury(
      "SELECT id FROM tbl_default_addons WHERE LOWER(TRIM(addon)) = LOWER(?) LIMIT 1",
      [cleanName]
    );
    if (dupRows && dupRows.length > 0) {
      req.flash("error", `A default add-on named "${cleanName}" already exists.`);
      return res.redirect("/tool/default-addons");
    }

    let cleanSeq = parseInt(req.body.sequence_no, 10);
    if (!Number.isFinite(cleanSeq) || cleanSeq <= 0) {
      const [maxRow] = await mySqlQury(
        "SELECT COALESCE(MAX(sequence_no), 0) AS max_seq FROM tbl_default_addons"
      );
      cleanSeq = (maxRow ? Number(maxRow.max_seq) : 0) + 1;
    }

    const rawActive = req.body.active;
    const cleanStatus =
      rawActive === "0" || rawActive === 0 || rawActive === "on" || rawActive === true || rawActive === "true"
        ? "0"
        : "1";

    await mySqlQury(
      `INSERT INTO tbl_default_addons (addon, price, sequence_no, status) VALUES (?, 0, ?, ?)`,
      [cleanName, cleanSeq, cleanStatus]
    );

    req.flash("success", `Default add-on "${cleanName}" added successfully!`);
    return res.redirect("/tool/default-addons");
  } catch (error) {
    console.error("Error in POST /tool/default-addons/add:", error);
    req.flash("error", "Failed to create default add-on.");
    return res.redirect("/tool/default-addons");
  }
});

// =====================================================================
// POST /tool/default-addons/edit/:id — Update Default Add-on
// =====================================================================
router.post("/edit/:id", auth, async (req, res) => {
  try {
    const accessdata = await requireSuperAdmin(req, res, false);
    if (!accessdata) return;

    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "Demo mode: write operations are disabled.");
      return res.redirect("/tool/default-addons");
    }

    await ensureDefaultAddonsTable();
    const itemId = parseInt(req.params.id, 10) || 0;
    if (itemId <= 0) {
      req.flash("error", "Invalid default add-on ID.");
      return res.redirect("/tool/default-addons");
    }

    const existingRows = await mySqlQury(
      "SELECT id, addon, sequence_no, status FROM tbl_default_addons WHERE id = ? LIMIT 1",
      [itemId]
    );
    if (!existingRows || existingRows.length === 0) {
      req.flash("error", "Default add-on not found.");
      return res.redirect("/tool/default-addons");
    }

    const cleanName = String(req.body.addon_name_update || "").trim().slice(0, 45);
    if (!cleanName) {
      req.flash("error", "Add-on name is required.");
      return res.redirect("/tool/default-addons");
    }

    const dupRows = await mySqlQury(
      "SELECT id FROM tbl_default_addons WHERE LOWER(TRIM(addon)) = LOWER(?) AND id != ? LIMIT 1",
      [cleanName, itemId]
    );
    if (dupRows && dupRows.length > 0) {
      req.flash("error", `Another default add-on named "${cleanName}" already exists.`);
      return res.redirect("/tool/default-addons");
    }

    const parsedSeq = parseInt(req.body.sequence_no_update, 10);
    const cleanSeq =
      Number.isFinite(parsedSeq) && parsedSeq >= 0
        ? parsedSeq
        : Number(existingRows[0].sequence_no || 0);

    const rawActive = req.body.active_update;
    const cleanStatus =
      rawActive === "0" || rawActive === 0 || rawActive === "on" || rawActive === true || rawActive === "true"
        ? "0"
        : "1";

    await mySqlQury(
      `UPDATE tbl_default_addons SET addon = ?, price = 0, sequence_no = ?, status = ? WHERE id = ?`,
      [cleanName, cleanSeq, cleanStatus, itemId]
    );

    req.flash("success", `Default add-on "${cleanName}" updated successfully!`);
    return res.redirect("/tool/default-addons");
  } catch (error) {
    console.error("Error in POST /tool/default-addons/edit/:id:", error);
    req.flash("error", "Failed to update default add-on.");
    return res.redirect("/tool/default-addons");
  }
});

// =====================================================================
// POST /tool/default-addons/toggle-status/:id — Quick AJAX Toggle
// =====================================================================
router.post("/toggle-status/:id", auth, async (req, res) => {
  try {
    const accessdata = await requireSuperAdmin(req, res, true);
    if (!accessdata) return;

    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Demo mode: write operations are disabled." });
    }

    await ensureDefaultAddonsTable();
    const itemId = parseInt(req.params.id, 10) || 0;
    if (itemId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid add-on ID." });
    }

    const raw = req.body.status;
    const nextStatus =
      raw === "0" || raw === 0 || raw === true || raw === "true" || raw === "active" ? "0" : "1";

    const result = await mySqlQury("UPDATE tbl_default_addons SET status = ? WHERE id = ?", [
      nextStatus,
      itemId,
    ]);
    if (!result || result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: "Default add-on not found." });
    }

    return res.status(200).json({ success: true, status: nextStatus });
  } catch (error) {
    console.error("Error in POST /tool/default-addons/toggle-status/:id:", error);
    return res.status(500).json({ success: false, message: "Failed to update status." });
  }
});

// =====================================================================
// POST /tool/default-addons/delete/:id — Delete Default Add-on
// =====================================================================
router.post("/delete/:id", auth, async (req, res) => {
  try {
    const accessdata = await requireSuperAdmin(req, res, false);
    if (!accessdata) return;

    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "Demo mode: write operations are disabled.");
      return res.redirect("/tool/default-addons");
    }

    await ensureDefaultAddonsTable();
    const itemId = parseInt(req.params.id, 10) || 0;
    if (itemId <= 0) {
      req.flash("error", "Invalid default add-on ID.");
      return res.redirect("/tool/default-addons");
    }

    const existing = await mySqlQury("SELECT id, addon FROM tbl_default_addons WHERE id = ? LIMIT 1", [
      itemId,
    ]);
    if (!existing || existing.length === 0) {
      req.flash("error", "Default add-on not found.");
      return res.redirect("/tool/default-addons");
    }

    await mySqlQury("DELETE FROM tbl_default_addons WHERE id = ?", [itemId]);
    req.flash("success", `Default add-on "${existing[0].addon}" deleted.`);
    return res.redirect("/tool/default-addons");
  } catch (error) {
    console.error("Error in POST /tool/default-addons/delete/:id:", error);
    req.flash("error", "Failed to delete default add-on.");
    return res.redirect("/tool/default-addons");
  }
});

module.exports = router;
