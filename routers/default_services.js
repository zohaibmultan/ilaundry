const express = require("express");
const router = express.Router();
const auth = require("../middelwer/auth");
const access = require("../middelwer/access");
const { upload } = require("../middelwer/multer");
const { mySqlQury } = require("../middelwer/db");
const { paginateDataTable } = require("../middelwer/dataTableHelper");
const { resolvePosServiceImageUrl } = require("../middelwer/posImageHelper");
const {
  isSuperAdminAccess,
  ensureDefaultServicesTable,
  ensureUploadVariants,
  copyLibraryImageToUploads,
} = require("../middelwer/defaultServicesHelper");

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
      req.flash("error", "You are not authorized to access Default Service Items.");
      res.redirect("/index");
    }
    return null;
  }
  return accessdata;
}

// GET /tool/default-services — Super Admin Default Service Items list
router.get("/", auth, async (req, res) => {
  try {
    const accessdata = await requireSuperAdmin(req, res, false);
    if (!accessdata) return;

    await ensureDefaultServicesTable();
    const [stats] = await mySqlQury(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN status = '0' THEN 1 ELSE 0 END) AS active_count,
        SUM(CASE WHEN status = '1' THEN 1 ELSE 0 END) AS inactive_count
      FROM tbl_default_services
    `);

    return res.render("default_services", {
      stats: {
        total: Number(stats?.total || 0),
        active: Number(stats?.active_count || 0),
        inactive: Number(stats?.inactive_count || 0),
      },
      accessdata,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("Error in GET /tool/default-services:", error);
    req.flash("error", "Failed to load Default Service Items.");
    return res.redirect("/index");
  }
});

// GET /tool/default-services/data — Server-side DataTables JSON
router.get("/data", auth, async (req, res) => {
  try {
    const accessdata = await requireSuperAdmin(req, res, true);
    if (!accessdata) return;

    await ensureDefaultServicesTable();

    const filterConditions = [];
    const statusFilter = String(req.query.status_filter || "all").trim();
    if (statusFilter === "0" || statusFilter === "1") {
      filterConditions.push(`status = '${statusFilter}'`);
    }

    const unitFilter = String(req.query.unit_filter || "all").trim().toLowerCase();
    if (unitFilter === "single") {
      filterConditions.push("COALESCE(no_of_items, 1) <= 1");
    } else if (unitFilter === "multi") {
      filterConditions.push("COALESCE(no_of_items, 1) > 1");
    }

    const result = await paginateDataTable(req, {
      select: "id, name, image, no_of_items, sequence_no, status",
      from: "tbl_default_services",
      searchColumns: ["name"],
      filterWhere: filterConditions,
      defaultOrder: "sequence_no ASC, id ASC",
      columnMap: {
        0: "id",
        1: "sequence_no",
        2: "name",
        3: "no_of_items",
        4: "status",
      },
      postProcess: async (rows) => {
        return (rows || []).map((r) => ({
          ...r,
          status: String(r.status) === "1" ? "1" : "0",
          no_of_items: parseInt(r.no_of_items, 10) > 0 ? parseInt(r.no_of_items, 10) : 1,
          sequence_no: parseInt(r.sequence_no, 10) || 0,
          image_url: resolvePosServiceImageUrl(r.image, "small"),
        }));
      },
    });

    return res.status(200).json(result);
  } catch (error) {
    console.error("Error in GET /tool/default-services/data:", error);
    return res.status(500).json({
      draw: parseInt(req.query.draw, 10) || 1,
      recordsTotal: 0,
      recordsFiltered: 0,
      data: [],
      error: "Failed to load Default Service Items.",
    });
  }
});

// GET /tool/default-services/add — Render Add Default Service Item form
router.get("/add", auth, async (req, res) => {
  try {
    const accessdata = await requireSuperAdmin(req, res, false);
    if (!accessdata) return;

    await ensureDefaultServicesTable();
    const [maxRow] = await mySqlQury(
      "SELECT COALESCE(MAX(sequence_no), 0) AS max_seq FROM tbl_default_services"
    );
    const nextSeq = (maxRow && Number(maxRow.max_seq) > 0 ? Number(maxRow.max_seq) : 0) + 1;

    return res.render("default_service_form", {
      mode: "add",
      item: { sequence_no: nextSeq, no_of_items: 1, status: "0" },
      itemImageUrl: "/images/one.png",
      accessdata,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("Error in GET /tool/default-services/add:", error);
    req.flash("error", "Failed to open Add Default Service Item form.");
    return res.redirect("/tool/default-services");
  }
});

// POST /tool/default-services/add — Create Default Service Item
router.post("/add", auth, upload.single("image"), async (req, res) => {
  try {
    const accessdata = await requireSuperAdmin(req, res, false);
    if (!accessdata) return;

    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "Demo mode: write operations are disabled.");
      return res.redirect("/tool/default-services");
    }

    await ensureDefaultServicesTable();

    const cleanName = String(req.body.name || "").trim();
    if (!cleanName) {
      req.flash("error", "Service item name is required.");
      return res.redirect("/tool/default-services/add");
    }

    const dupRows = await mySqlQury(
      "SELECT id FROM tbl_default_services WHERE LOWER(TRIM(name)) = LOWER(?) LIMIT 1",
      [cleanName]
    );
    if (dupRows && dupRows.length > 0) {
      req.flash("error", `A default service item named "${cleanName}" already exists.`);
      return res.redirect("/tool/default-services/add");
    }

    let img = "";
    if (req.file && req.file.filename) {
      img = req.file.filename;
      ensureUploadVariants(img);
    } else if (req.body.library_image && String(req.body.library_image).trim() !== "") {
      img = copyLibraryImageToUploads(req.body.library_image);
    }

    const cleanPieces = parseInt(req.body.no_of_items, 10) > 0 ? parseInt(req.body.no_of_items, 10) : 1;
    const rawStatus = String(req.body.status !== undefined ? req.body.status : "0").trim();
    const cleanStatus = rawStatus === "1" || rawStatus.toLowerCase() === "inactive" ? "1" : "0";

    let cleanSeq = parseInt(req.body.sequence_no, 10);
    if (!Number.isFinite(cleanSeq) || cleanSeq <= 0) {
      const [maxRow] = await mySqlQury(
        "SELECT COALESCE(MAX(sequence_no), 0) AS max_seq FROM tbl_default_services"
      );
      cleanSeq = (maxRow ? Number(maxRow.max_seq) : 0) + 1;
    }

    await mySqlQury(
      `INSERT INTO tbl_default_services (name, image, no_of_items, sequence_no, status)
       VALUES (?, ?, ?, ?, ?)`,
      [cleanName, img, cleanPieces, cleanSeq, cleanStatus]
    );

    req.flash("success", `Default service item "${cleanName}" added successfully!`);
    return res.redirect("/tool/default-services");
  } catch (error) {
    console.error("Error in POST /tool/default-services/add:", error);
    req.flash("error", "Failed to create default service item.");
    return res.redirect("/tool/default-services/add");
  }
});

// GET /tool/default-services/edit/:id — Render Edit Default Service Item form
router.get("/edit/:id", auth, async (req, res) => {
  try {
    const accessdata = await requireSuperAdmin(req, res, false);
    if (!accessdata) return;

    await ensureDefaultServicesTable();
    const itemId = parseInt(req.params.id, 10) || 0;
    if (itemId <= 0) {
      req.flash("error", "Invalid default service item ID.");
      return res.redirect("/tool/default-services");
    }

    const rows = await mySqlQury(
      "SELECT id, name, image, no_of_items, sequence_no, status FROM tbl_default_services WHERE id = ? LIMIT 1",
      [itemId]
    );
    if (!rows || rows.length === 0) {
      req.flash("error", "Default service item not found.");
      return res.redirect("/tool/default-services");
    }

    const item = rows[0];
    return res.render("default_service_form", {
      mode: "edit",
      item,
      itemImageUrl: item.image ? resolvePosServiceImageUrl(item.image, "medium") : "/images/one.png",
      accessdata,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("Error in GET /tool/default-services/edit/:id:", error);
    req.flash("error", "Failed to load Default Service Item.");
    return res.redirect("/tool/default-services");
  }
});

// POST /tool/default-services/edit/:id — Update Default Service Item
router.post("/edit/:id", auth, upload.single("image"), async (req, res) => {
  try {
    const accessdata = await requireSuperAdmin(req, res, false);
    if (!accessdata) return;

    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "Demo mode: write operations are disabled.");
      return res.redirect("/tool/default-services");
    }

    await ensureDefaultServicesTable();
    const itemId = parseInt(req.params.id, 10) || 0;
    if (itemId <= 0) {
      req.flash("error", "Invalid default service item ID.");
      return res.redirect("/tool/default-services");
    }

    const existingRows = await mySqlQury(
      "SELECT id, name, image, no_of_items, sequence_no, status FROM tbl_default_services WHERE id = ? LIMIT 1",
      [itemId]
    );
    if (!existingRows || existingRows.length === 0) {
      req.flash("error", "Default service item not found.");
      return res.redirect("/tool/default-services");
    }

    const cleanName = String(req.body.name || "").trim();
    if (!cleanName) {
      req.flash("error", "Service item name is required.");
      return res.redirect(`/tool/default-services/edit/${itemId}`);
    }

    const dupRows = await mySqlQury(
      "SELECT id FROM tbl_default_services WHERE LOWER(TRIM(name)) = LOWER(?) AND id != ? LIMIT 1",
      [cleanName, itemId]
    );
    if (dupRows && dupRows.length > 0) {
      req.flash("error", `Another default service item named "${cleanName}" already exists.`);
      return res.redirect(`/tool/default-services/edit/${itemId}`);
    }

    let img = existingRows[0].image || "";
    if (req.file && req.file.filename) {
      img = req.file.filename;
      ensureUploadVariants(img);
    } else if (req.body.library_image && String(req.body.library_image).trim() !== "") {
      const copied = copyLibraryImageToUploads(req.body.library_image);
      if (copied) img = copied;
    }

    const cleanPieces = parseInt(req.body.no_of_items, 10) > 0 ? parseInt(req.body.no_of_items, 10) : 1;
    const rawStatus = String(req.body.status !== undefined ? req.body.status : "0").trim();
    const cleanStatus = rawStatus === "1" || rawStatus.toLowerCase() === "inactive" ? "1" : "0";
    const parsedSeq = parseInt(req.body.sequence_no, 10);
    const cleanSeq = Number.isFinite(parsedSeq) && parsedSeq >= 0 ? parsedSeq : Number(existingRows[0].sequence_no || 0);

    await mySqlQury(
      `UPDATE tbl_default_services
       SET name = ?, image = ?, no_of_items = ?, sequence_no = ?, status = ?
       WHERE id = ?`,
      [cleanName, img, cleanPieces, cleanSeq, cleanStatus, itemId]
    );

    req.flash("success", `Default service item "${cleanName}" updated successfully!`);
    return res.redirect("/tool/default-services");
  } catch (error) {
    console.error("Error in POST /tool/default-services/edit/:id:", error);
    req.flash("error", "Failed to update default service item.");
    return res.redirect("/tool/default-services");
  }
});

// POST /tool/default-services/delete/:id — Delete Default Service Item
router.post("/delete/:id", auth, async (req, res) => {
  try {
    const accessdata = await requireSuperAdmin(req, res, false);
    if (!accessdata) return;

    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "Demo mode: write operations are disabled.");
      return res.redirect("/tool/default-services");
    }

    await ensureDefaultServicesTable();
    const itemId = parseInt(req.params.id, 10) || 0;
    if (itemId <= 0) {
      req.flash("error", "Invalid default service item ID.");
      return res.redirect("/tool/default-services");
    }

    const existing = await mySqlQury("SELECT id, name FROM tbl_default_services WHERE id = ? LIMIT 1", [itemId]);
    if (!existing || existing.length === 0) {
      req.flash("error", "Default service item not found.");
      return res.redirect("/tool/default-services");
    }

    await mySqlQury("DELETE FROM tbl_default_services WHERE id = ?", [itemId]);
    req.flash("success", `Default service item "${existing[0].name}" deleted.`);
    return res.redirect("/tool/default-services");
  } catch (error) {
    console.error("Error in POST /tool/default-services/delete/:id:", error);
    req.flash("error", "Failed to delete default service item.");
    return res.redirect("/tool/default-services");
  }
});

// POST /tool/default-services/toggle-status/:id — Quick Active/Inactive toggle
router.post("/toggle-status/:id", auth, async (req, res) => {
  try {
    const accessdata = await requireSuperAdmin(req, res, true);
    if (!accessdata) return;

    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Demo mode: write operations are disabled." });
    }

    await ensureDefaultServicesTable();
    const itemId = parseInt(req.params.id, 10) || 0;
    if (itemId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid item ID." });
    }

    const raw = req.body.status;
    const nextStatus =
      raw === "0" || raw === 0 || raw === true || raw === "true" || raw === "active" ? "0" : "1";

    const result = await mySqlQury("UPDATE tbl_default_services SET status = ? WHERE id = ?", [nextStatus, itemId]);
    if (!result || result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: "Default service item not found." });
    }

    return res.status(200).json({ success: true, status: nextStatus });
  } catch (error) {
    console.error("Error in POST /tool/default-services/toggle-status/:id:", error);
    return res.status(500).json({ success: false, message: "Failed to update status." });
  }
});

// POST /tool/default-services/reorder — Drag-and-drop sequence reorder
router.post("/reorder", auth, async (req, res) => {
  try {
    const accessdata = await requireSuperAdmin(req, res, true);
    if (!accessdata) return;

    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Demo mode: write operations are disabled." });
    }

    await ensureDefaultServicesTable();
    const items = Array.isArray(req.body.reorderList) ? req.body.reorderList : [];
    for (const item of items) {
      const itemId = parseInt(item.id, 10) || 0;
      const newSeq = parseInt(item.sequence_no, 10);
      if (itemId > 0 && Number.isFinite(newSeq) && newSeq >= 0) {
        await mySqlQury("UPDATE tbl_default_services SET sequence_no = ? WHERE id = ?", [newSeq, itemId]);
      }
    }

    return res.status(200).json({ success: true, message: "Order updated." });
  } catch (error) {
    console.error("Error in POST /tool/default-services/reorder:", error);
    return res.status(500).json({ success: false, message: "Failed to reorder items." });
  }
});

module.exports = router;
