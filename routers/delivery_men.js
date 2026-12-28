const express = require("express");
const fs = require("fs");
const path = require("path");
const bcrypt = require("bcrypt");
const router = express.Router();

const auth = require("../middelwer/auth");
const { upload } = require("../middelwer/multer");
const { conn, mySqlQury } = require("../middelwer/db");
const { paginateDataTable } = require("../middelwer/dataTableHelper");
const OrderTypes = require("../public/js/shared/orderTypes");
const {
  formatCustomerName,
  formatCustomerProfileAddress,
  extractLocalDateIso,
  formatPickupDateWithWindow,
  formatHumanDateTime,
} = require("../middelwer/customerPortalHelper");
const {
  formatDeliveryDateWithWindow,
  toLocalIsoDate,
} = require("../middelwer/deliveryRequestHelper");
const { broadcastCalendarChange } = require("../middelwer/calendarBroadcaster");
const {
  VEHICLE_TYPES,
  AVAILABILITY_STATUSES,
  ensureDeliveryMenSchema,
  formatSqlDateIso,
  formatHumanDate,
  getLicenseExpiryMeta,
  getAvailabilityMeta,
  formatDriverAddress,
  validateDeliveryManPayload,
  checkDeliveryManConflicts,
  createLinkedDriverAdminAccount,
  resolveDeliveryMenScope,
} = require("../middelwer/deliveryMenHelper");
const {
  ensureDeliveryAssignmentSchema,
  extractZipCodeFromAddress,
  evaluateDriverZipMatch,
  isAutoAssignableAvailability,
  findBestDeliveryManByZip,
  findBestDriverByZip,
  getStoreDriversWithMatchMeta,
  assignDeliveryManToOrder,
  assignPickupDriverToOrder,
  resolveDeliveryAssignmentScope,
  DISPATCHER_DIRECTION_ACTIONS,
  getPickupIssueReasonLabel,
  getDispatcherActionLabel,
  normalizePickupTaskStatus,
  getPickupTaskStatusMeta,
  recordPickupDispatchComm,
  getOrderPickupDispatchComms,
} = require("../middelwer/deliveryAssignmentHelper");
const {
  buildGoogleMapsDirectionsUrl,
  formatWhatsAppNumber,
  buildWhatsAppSendUrl,
  notifyAssignedDeliveryMan,
  notifyAssignedPickupDriver,
  notifyDriverDispatcherDirection,
} = require("../services/notificationService");

const PICKUP_ORDER_TYPES_SQL_LIST = [
  "Route • Route",
  "Route • Counter",
  "R • R",
  "R • C",
  "Route & Route",
  "Route & Counter",
  "Pick-up • Delivery",
  "Pick-up • Counter",
  "Pick-up • Store",
  "Pick-up & Delivery",
  "Pick-up & Counter",
  "Pick-up & Store",
  "Pickup • Delivery",
  "Pickup • Counter",
  "Pickup • Store",
  "Pickup & Delivery",
  "Pickup & Counter",
  "Pickup & Store",
  "Store collection • Store delivery",
  "Store collection • Customer pick-up",
  "Store collection & Store delivery",
  "Store collection & Store pickup",
  "R & R",
  "R & C",
]
  .map((t) => `'${t.replace(/'/g, "\\'")}'`)
  .join(", ");

const DELIVERY_ORDER_TYPES_SQL_LIST = [
  "Route • Route",
  "Counter • Route",
  "R • R",
  "C • R",
  "Route & Route",
  "Counter & Route",
  "Counter • Delivery",
  "Counter & Delivery",
  "Store • Delivery",
  "Store & Delivery",
  "Pick-up • Delivery",
  "Pick-up & Delivery",
  "Pickup • Delivery",
  "Pickup & Delivery",
  "Customer drop-off • Store delivery",
  "Customer drop-off & Store delivery",
  "Store collection • Store delivery",
  "Store collection & Store delivery",
  "R & R",
  "C & R",
]
  .map((t) => `'${t.replace(/'/g, "\\'")}'`)
  .join(", ");

function normalizeDispatchLeg(rawVal) {
  return String(rawVal || "").trim().toLowerCase() === "pickup" ? "pickup" : "delivery";
}

async function computeDispatchKpis(scope, optionalStoreId = 0) {
  const storeCondParts = [];
  const baseParams = [];
  if (!scope.isMultiBranch && scope.scopedStoreId) {
    storeCondParts.push("AND o.store_id = ?");
    baseParams.push(Number(scope.scopedStoreId));
  } else if (scope.isMultiBranch && optionalStoreId > 0) {
    storeCondParts.push("AND o.store_id = ?");
    baseParams.push(Number(optionalStoreId));
  }
  const storeCondSql = storeCondParts.join(" ");

  const pickupSelfSql = scope.isDriverSelfView && scope.driverRecord ? "AND o.pickup_man_id = ?" : "";
  const deliverySelfSql = scope.isDriverSelfView && scope.driverRecord ? "AND o.delivery_man_id = ?" : "";
  const pickupParams = [...baseParams];
  const deliveryParams = [...baseParams];
  if (scope.isDriverSelfView && scope.driverRecord) {
    pickupParams.push(Number(scope.driverRecord.id));
    deliveryParams.push(Number(scope.driverRecord.id));
  }

  const [pickupRows, deliveryRows] = await Promise.all([
    mySqlQury(
      `SELECT
         SUM(CASE WHEN COALESCE(o.is_picked_up, '0') != '1' AND COALESCE(o.order_status, 1) NOT IN (4, 5, 6, 8, 9) THEN 1 ELSE 0 END) AS pending_count,
         SUM(CASE WHEN COALESCE(o.is_picked_up, '0') != '1' AND COALESCE(o.order_status, 1) NOT IN (4, 5, 6, 8, 9) AND (o.pickup_man_id IS NULL OR o.pickup_man_id = 0) THEN 1 ELSE 0 END) AS unassigned_count,
         SUM(CASE WHEN COALESCE(o.is_picked_up, '0') != '1' AND COALESCE(o.order_status, 1) NOT IN (4, 5, 6, 8, 9) AND o.pickup_man_id IS NOT NULL AND o.pickup_man_id > 0 THEN 1 ELSE 0 END) AS assigned_count
       FROM tbl_order o
       WHERE o.order_type IN (${PICKUP_ORDER_TYPES_SQL_LIST})
         AND COALESCE(o.order_status, 1) NOT IN (5, 6, 8, 9)
         ${storeCondSql}
         ${pickupSelfSql}`,
      pickupParams
    ),
    mySqlQury(
      `SELECT
         SUM(CASE WHEN COALESCE(o.is_delivered, '0') != '1' AND COALESCE(o.order_status, 1) NOT IN (4, 5, 6, 8, 9) THEN 1 ELSE 0 END) AS pending_count,
         SUM(CASE WHEN COALESCE(o.is_delivered, '0') != '1' AND COALESCE(o.order_status, 1) NOT IN (4, 5, 6, 8, 9) AND (o.delivery_man_id IS NULL OR o.delivery_man_id = 0) THEN 1 ELSE 0 END) AS unassigned_count,
         SUM(CASE WHEN COALESCE(o.is_delivered, '0') != '1' AND COALESCE(o.order_status, 1) NOT IN (4, 5, 6, 8, 9) AND o.delivery_man_id IS NOT NULL AND o.delivery_man_id > 0 THEN 1 ELSE 0 END) AS assigned_count
       FROM tbl_order o
       WHERE o.order_type IN (${DELIVERY_ORDER_TYPES_SQL_LIST})
         AND COALESCE(o.order_status, 1) NOT IN (5, 6, 8, 9)
         ${storeCondSql}
         ${deliverySelfSql}`,
      deliveryParams
    ),
  ]);

  const pk = (pickupRows && pickupRows[0]) || {};
  const dk = (deliveryRows && deliveryRows[0]) || {};
  return {
    pickup: {
      pending: Number(pk.pending_count || 0),
      unassigned: Number(pk.unassigned_count || 0),
      assigned: Number(pk.assigned_count || 0),
    },
    delivery: {
      pending: Number(dk.pending_count || 0),
      unassigned: Number(dk.unassigned_count || 0),
      assigned: Number(dk.assigned_count || 0),
    },
  };
}

async function recordDispatchNotification(invoice, senderId, receiverId, text) {
  try {
    if (!receiverId || String(receiverId) === "0") return;
    const todayStr = extractLocalDateIso(new Date());
    await mySqlQury(
      `INSERT INTO tbl_notification (invoice, date, sender, received, notification) VALUES (?, ?, ?, ?, ?)`,
      [String(invoice || ""), todayStr, String(senderId || ""), String(receiverId), String(text || "").slice(0, 255)]
    );
  } catch (err) {
    console.warn("Dispatch portal notification skipped:", err.message);
  }
}

const driverPhotoFields = upload.fields([
  { name: "profile_photo", maxCount: 1 },
  { name: "id_card_image", maxCount: 1 },
  { name: "driving_license_image", maxCount: 1 },
]);

function handleDriverUpload(req, res, next) {
  driverPhotoFields(req, res, (err) => {
    if (!err) return next();
    const msg =
      err.code === "LIMIT_FILE_SIZE"
        ? "Uploaded image is too large (maximum 2 MB per file)."
        : err.message || "Invalid image upload. Only PNG, JPG, and JPEG images are allowed.";
    const wantsJson = Boolean(req.xhr || String(req.headers.accept || "").includes("application/json"));
    if (wantsJson) {
      return res.status(400).json({ success: false, message: msg });
    }
    req.flash("error", msg);
    return res.redirect("back");
  });
}

function cleanupUploadedFiles(files) {
  if (!files || typeof files !== "object") return;
  Object.values(files).forEach((arr) => {
    (arr || []).forEach((f) => {
      if (f && f.path) {
        fs.unlink(f.path, () => {});
      }
    });
  });
}

function getUploadedFilename(files, fieldName) {
  if (!files || !files[fieldName] || !files[fieldName][0]) return null;
  return files[fieldName][0].filename || null;
}

function wantsJsonResponse(req) {
  return Boolean(
    req.xhr ||
      String(req.headers["content-type"] || "").includes("application/json") ||
      String(req.headers.accept || "").includes("application/json")
  );
}

async function loadActiveStores() {
  const rows = await mySqlQury(
    "SELECT id, name, city FROM tbl_store WHERE status = 1 AND delete_flage = 0 ORDER BY name ASC"
  );
  return rows || [];
}

async function loadScopedDriver(driverId, scope) {
  const cleanId = parseInt(driverId, 10) || 0;
  if (cleanId <= 0) return { error: 400, message: "Invalid delivery man ID." };

  const rows = await mySqlQury(
    `SELECT dm.*, COALESCE(st.name, '') AS store_name, COALESCE(st.city, '') AS store_city
     FROM tbl_delivery_men dm
     LEFT JOIN tbl_store st ON dm.store_id = st.id
     WHERE dm.id = ? AND dm.delet_flage = 0
     LIMIT 1`,
    [cleanId]
  );
  if (!rows || rows.length === 0) {
    return { error: 404, message: "Delivery man record not found." };
  }
  const driver = rows[0];
  if (!scope.isMultiBranch && scope.scopedStoreId && Number(driver.store_id) !== Number(scope.scopedStoreId)) {
    return { error: 403, message: "You are not authorized to access a delivery man from another store." };
  }
  return { driver };
}

// ==========================================
// 1. LIST PAGE (GET /delivery-men)
// ==========================================
router.get("/", auth, async (req, res) => {
  try {
    const scope = await resolveDeliveryMenScope(req, "read");
    if (!scope.authorized) {
      req.flash("error", scope.message || "You Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/index");
    }

    const storeCond = !scope.isMultiBranch && scope.scopedStoreId ? " AND store_id = ?" : "";
    const kpiParams = !scope.isMultiBranch && scope.scopedStoreId ? [scope.scopedStoreId] : [];

    const [kpiRows, stores] = await Promise.all([
      mySqlQury(
        `SELECT
           COUNT(*) AS total_count,
           SUM(CASE WHEN status = 1 THEN 1 ELSE 0 END) AS active_count,
           SUM(CASE WHEN status = 1 AND availability_status = 'available' THEN 1 ELSE 0 END) AS available_count,
           SUM(CASE WHEN driving_license_expiry IS NOT NULL AND driving_license_expiry <= DATE_ADD(CURDATE(), INTERVAL 30 DAY) THEN 1 ELSE 0 END) AS license_alert_count
         FROM tbl_delivery_men
         WHERE delet_flage = 0${storeCond}`,
        kpiParams
      ),
      loadActiveStores(),
    ]);

    const kpi = (kpiRows && kpiRows[0]) || {};

    return res.render("delivery_men", {
      accessdata: scope.accessdata,
      isMaster: scope.isMaster,
      isMultiBranch: scope.isMultiBranch,
      scopedStoreId: scope.scopedStoreId,
      canWrite: scope.canWrite,
      canEdit: scope.canEdit,
      canDelete: scope.canDelete,
      stores,
      availabilityStatuses: AVAILABILITY_STATUSES,
      stats: {
        total: Number(kpi.total_count || 0),
        active: Number(kpi.active_count || 0),
        available: Number(kpi.available_count || 0),
        licenseAlerts: Number(kpi.license_alert_count || 0),
      },
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("GET /delivery-men error:", error);
    req.flash("error", "Error loading Delivery Men list.");
    return res.redirect(req.get("Referrer") || "/index");
  }
});

// ==========================================
// 2. SERVER-SIDE DATATABLE (GET /delivery-men/data)
// ==========================================
router.get("/data", auth, async (req, res) => {
  try {
    const scope = await resolveDeliveryMenScope(req, "read");
    if (!scope.authorized) {
      return res.status(403).json({
        draw: parseInt(req.query.draw, 10) || 1,
        recordsTotal: 0,
        recordsFiltered: 0,
        data: [],
        error: scope.message,
      });
    }

    const baseWhere = ["dm.delet_flage = 0"];
    if (!scope.isMultiBranch && scope.scopedStoreId) {
      baseWhere.push(`dm.store_id = ${Number(scope.scopedStoreId)}`);
    }

    const filterWhere = [];
    const statusParam = String(req.query.status_filter || "all").trim().toLowerCase();
    if (statusParam === "1" || statusParam === "0") {
      filterWhere.push(`dm.status = ${Number(statusParam)}`);
    }

    const availParam = String(req.query.availability_filter || "all").trim().toLowerCase();
    if (["available", "on_route", "off_duty", "on_leave"].includes(availParam)) {
      filterWhere.push(`dm.availability_status = '${availParam}'`);
    }

    const storeParam = String(req.query.store_filter || req.query.store_id || "").trim();
    if (scope.isMultiBranch && storeParam && !["all", "0"].includes(storeParam.toLowerCase())) {
      const cleanStore = parseInt(storeParam, 10);
      if (!isNaN(cleanStore) && cleanStore > 0) {
        filterWhere.push(`dm.store_id = ${cleanStore}`);
      }
    }

    const result = await paginateDataTable(req, {
      select: `
        dm.id,
        dm.store_id,
        dm.admin_id,
        dm.full_name,
        dm.id_card_number,
        dm.driving_license_number,
        dm.driving_license_expiry,
        dm.mobile_number,
        dm.whatsapp_number,
        dm.email,
        dm.address,
        dm.city,
        dm.state,
        dm.zipcode,
        dm.service_zipcodes,
        dm.username,
        dm.vehicle_type,
        dm.vehicle_number,
        dm.vehicle_model,
        dm.joining_date,
        dm.availability_status,
        dm.profile_photo,
        dm.status,
        dm.created_at,
        COALESCE(st.name, '') AS store_name
      `,
      from: `
        tbl_delivery_men dm
        LEFT JOIN tbl_store st ON dm.store_id = st.id
      `,
      searchColumns: [
        "dm.full_name",
        "dm.username",
        "dm.id_card_number",
        "dm.driving_license_number",
        "dm.mobile_number",
        "dm.whatsapp_number",
        "dm.email",
        "dm.zipcode",
        "dm.service_zipcodes",
        "dm.vehicle_number",
        "dm.vehicle_model",
        "st.name",
      ],
      baseWhere,
      filterWhere,
      defaultOrder: "dm.id DESC",
      columnMap: {
        0: "dm.full_name",
        1: "dm.mobile_number",
        2: "dm.driving_license_expiry",
        3: "dm.zipcode",
        4: "dm.status",
      },
      postProcess: async (rows) => {
        return (rows || []).map((r) => {
          const licenseMeta = getLicenseExpiryMeta(r.driving_license_expiry);
          const availabilityMeta = getAvailabilityMeta(r.availability_status);
          const serviceZipList = String(r.service_zipcodes || "")
            .split(",")
            .map((z) => z.trim())
            .filter(Boolean);
          return {
            ...r,
            licenseMeta,
            availabilityMeta,
            serviceZipList,
            profilePhotoUrl: r.profile_photo ? `/uploads/${r.profile_photo}` : "",
            canEdit: scope.canEdit,
            canDelete: scope.canDelete,
            isMultiBranch: scope.isMultiBranch,
          };
        });
      },
    });

    return res.status(200).json(result);
  } catch (error) {
    console.error("GET /delivery-men/data error:", error);
    return res.status(500).json({ error: error.message, data: [] });
  }
});

// ==========================================
// 3. REMOTE UNIQUENESS CHECK (GET /delivery-men/check-unique)
// ==========================================
router.get("/check-unique", auth, async (req, res) => {
  try {
    const scope = await resolveDeliveryMenScope(req, "read");
    if (!scope.authorized) {
      return res.status(403).json({ success: false, available: false, message: scope.message });
    }

    const field = String(req.query.field || "").trim();
    const value = String(req.query.value || "").trim();
    const excludeId = parseInt(req.query.exclude_id, 10) || 0;

    if (!["username", "mobile_number", "id_card_number", "driving_license_number"].includes(field)) {
      return res.status(400).json({ success: false, available: false, message: "Invalid field parameter." });
    }
    if (!value) {
      return res.status(200).json({ success: true, available: true, message: "" });
    }

    let excludeAdminId = 0;
    if (excludeId > 0) {
      const existing = await mySqlQury(
        "SELECT admin_id FROM tbl_delivery_men WHERE id = ? LIMIT 1",
        [excludeId]
      );
      if (existing && existing[0] && existing[0].admin_id) {
        excludeAdminId = Number(existing[0].admin_id) || 0;
      }
    }

    const conflictCheck = await checkDeliveryManConflicts({
      [field]: value,
      excludeId,
      excludeAdminId,
    });

    return res.status(200).json({
      success: true,
      available: !conflictCheck.conflict,
      field,
      message: conflictCheck.conflict ? conflictCheck.message : "",
    });
  } catch (error) {
    console.error("GET /delivery-men/check-unique error:", error);
    return res.status(500).json({ success: false, available: false, message: "Validation check failed." });
  }
});

// ==========================================
// 3b. UNIFIED PICK-UP & DELIVERY DISPATCH CONSOLE (GET /delivery-men/assign)
// ==========================================
router.get("/assign", auth, async (req, res) => {
  try {
    const scope = await resolveDeliveryAssignmentScope(req, "read");
    if (!scope.authorized) {
      req.flash("error", scope.message || "You are not authorized to access Driver Dispatch Assignments.");
      return res.redirect(req.get("Referrer") || "/index");
    }

    if (scope.isDriverSelfView) {
      const targetTab = req.query.tab ? `?tab=${encodeURIComponent(String(req.query.tab))}` : "";
      return res.redirect(`/driver/orders${targetTab}`);
    }

    const driverStoreCond = !scope.isMultiBranch && scope.scopedStoreId ? " AND dm.store_id = ?" : "";
    const driverParams = !scope.isMultiBranch && scope.scopedStoreId ? [scope.scopedStoreId] : [];

    const [kpis, activeDrivers, stores] = await Promise.all([
      computeDispatchKpis(scope),
      mySqlQury(
        `SELECT dm.id, dm.store_id, dm.full_name, dm.mobile_number, dm.zipcode, dm.service_zipcodes,
                dm.vehicle_type, dm.vehicle_number, dm.availability_status, COALESCE(st.name, '') AS store_name
         FROM tbl_delivery_men dm
         LEFT JOIN tbl_store st ON dm.store_id = st.id
         WHERE dm.delet_flage = 0 AND dm.status = 1${driverStoreCond}
         ORDER BY dm.full_name ASC`,
        driverParams
      ),
      loadActiveStores(),
    ]);

    const initialTab = normalizeDispatchLeg(req.query.tab || req.query.leg);
    const preselectOrderId = parseInt(req.query.order_id, 10) || 0;

    return res.render("delivery_assignments", {
      accessdata: scope.accessdata,
      isMaster: scope.isMaster,
      isMultiBranch: scope.isMultiBranch,
      scopedStoreId: scope.scopedStoreId,
      isDriverSelfView: scope.isDriverSelfView,
      driverRecord: scope.driverRecord,
      canAssign: scope.canAssign,
      stores,
      activeDrivers: activeDrivers || [],
      initialTab,
      preselectOrderId,
      stats: {
        pendingDeliveries: kpis.delivery.pending,
        unassignedCount: kpis.delivery.unassigned,
        assignedCount: kpis.delivery.assigned,
        activeDrivers: (activeDrivers || []).length,
        pickup: kpis.pickup,
        delivery: kpis.delivery,
      },
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("GET /delivery-men/assign error:", error);
    req.flash("error", "Error loading Assign Pickups & Deliveries page.");
    return res.redirect(req.get("Referrer") || "/index");
  }
});

// ==========================================
// 3c. UNIFIED DISPATCH SERVER-SIDE DATATABLE (GET /delivery-men/assign/data)
// ==========================================
router.get("/assign/data", auth, async (req, res) => {
  try {
    const scope = await resolveDeliveryAssignmentScope(req, "read", { lightweight: true });
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({
        draw: parseInt(req.query.draw, 10) || 1,
        recordsTotal: 0,
        recordsFiltered: 0,
        data: [],
        error: scope.message,
      });
    }

    const leg = normalizeDispatchLeg(req.query.leg || req.query.tab);
    const isPickup = leg === "pickup";
    const driverIdCol = isPickup ? "o.pickup_man_id" : "o.delivery_man_id";
    const doneFlagCol = isPickup ? "o.is_picked_up" : "o.is_delivered";
    const dateExpr = isPickup
      ? "COALESCE(o.pickup_date, o.order_date)"
      : "COALESCE(o.delivery_date, o.ready_date, o.order_date)";

    const baseWhere = [
      `o.order_type IN (${isPickup ? PICKUP_ORDER_TYPES_SQL_LIST : DELIVERY_ORDER_TYPES_SQL_LIST})`,
      "COALESCE(o.order_status, 1) NOT IN (5, 6, 8, 9)",
    ];
    if (!scope.isMultiBranch && scope.scopedStoreId) {
      baseWhere.push(`o.store_id = ${Number(scope.scopedStoreId)}`);
    }
    if (scope.isDriverSelfView && scope.driverRecord) {
      baseWhere.push(`${driverIdCol} = ${Number(scope.driverRecord.id)}`);
    }

    const filterWhere = [];
    const legState = String(req.query.leg_state || req.query.delivery_state || "pending").trim().toLowerCase();
    if (legState === "pending") {
      filterWhere.push(`COALESCE(${doneFlagCol}, '0') != '1' AND COALESCE(o.order_status, 1) != 4`);
    } else if (legState === "delivered" || legState === "picked_up" || legState === "completed") {
      filterWhere.push(`(COALESCE(${doneFlagCol}, '0') = '1' OR COALESCE(o.order_status, 1) = 4)`);
    }

    const assignFilter = String(req.query.assignment_filter || "all").trim().toLowerCase();
    if (assignFilter === "unassigned") {
      filterWhere.push(`(${driverIdCol} IS NULL OR ${driverIdCol} = 0)`);
    } else if (assignFilter === "assigned") {
      filterWhere.push(`(${driverIdCol} IS NOT NULL AND ${driverIdCol} > 0)`);
    }

    const statusFilter = String(req.query.order_status_filter || "all").trim();
    if (/^\d+$/.test(statusFilter) && Number(statusFilter) > 0) {
      filterWhere.push(`o.order_status = ${Number(statusFilter)}`);
    }

    const driverFilter = String(req.query.driver_filter || "all").trim();
    if (!scope.isDriverSelfView && /^\d+$/.test(driverFilter) && Number(driverFilter) > 0) {
      filterWhere.push(`${driverIdCol} = ${Number(driverFilter)}`);
    }

    const storeParam = String(req.query.store_filter || "").trim();
    let parsedStoreFilter = 0;
    if (scope.isMultiBranch && /^\d+$/.test(storeParam) && Number(storeParam) > 0) {
      parsedStoreFilter = Number(storeParam);
      filterWhere.push(`o.store_id = ${parsedStoreFilter}`);
    }

    const startDate = String(req.query.start_date || "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
      filterWhere.push(`DATE(${dateExpr}) >= '${startDate}'`);
    }
    const endDate = String(req.query.end_date || "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      filterWhere.push(`DATE(${dateExpr}) <= '${endDate}'`);
    }

    const sym = (scope.accessdata && scope.accessdata.symbol) || "$";

    const [result, kpiSummary] = await Promise.all([
      paginateDataTable(req, {
        select: `
          o.id,
          o.order_id,
          o.order_type,
          o.order_date,
          o.pickup_date,
          o.pickup_time_window,
          o.pickup_address,
          o.is_picked_up,
          o.picked_up_at,
          o.pickup_man_id,
          o.pickup_assigned_at,
          o.pickup_assignment_mode,
          o.pickup_task_status,
          o.pickup_accepted_at,
          o.pickup_arrived_at,
          o.pickup_bag_count,
          o.pickup_issue_reason,
          o.pickup_issue_note,
          o.pickup_issue_reported_at,
          o.dispatcher_direction,
          o.dispatcher_direction_action,
          o.dispatcher_direction_by,
          o.dispatcher_direction_at,
          o.ready_date,
          o.delivery_date,
          o.delivery_time_window,
          o.delivery_address,
          o.order_status,
          o.is_delivered,
          o.delivered_at,
          o.gross_total,
          o.paid_amount,
          o.balance_amount,
          o.store_id,
          o.customer_id,
          o.delivery_man_id,
          o.delivery_assigned_at,
          o.delivery_assignment_mode,
          o.note,
          COALESCE(os.status, 'Pending') AS order_status_name,
          COALESCE(st.name, '') AS store_name,
          COALESCE(c.name, '') AS customer_name,
          COALESCE(c.first_name, '') AS first_name,
          COALESCE(c.last_name, '') AS last_name,
          COALESCE(c.number, '') AS customer_phone,
          COALESCE(c.address, '') AS customer_address,
          COALESCE(c.city, '') AS customer_city,
          COALESCE(c.state, '') AS customer_state,
          COALESCE(c.zipcode, '') AS customer_zipcode,
          COALESCE(dm.full_name, '') AS driver_name,
          COALESCE(dm.mobile_number, '') AS driver_phone,
          COALESCE(dm.vehicle_type, '') AS driver_vehicle_type,
          COALESCE(dm.vehicle_number, '') AS driver_vehicle_number,
          COALESCE(dm.availability_status, '') AS driver_availability_status
        `,
        from: `
          tbl_order o
          LEFT JOIN tbl_orderstatus os ON o.order_status = os.id
          LEFT JOIN tbl_store st ON o.store_id = st.id
          LEFT JOIN tbl_customer c ON o.customer_id = c.id
          LEFT JOIN tbl_delivery_men dm ON ${driverIdCol} = dm.id AND dm.delet_flage = 0
        `,
        searchColumns: [
          "o.order_id",
          "c.name",
          "c.first_name",
          "c.last_name",
          "c.number",
          "c.zipcode",
          isPickup ? "o.pickup_address" : "o.delivery_address",
          "c.address",
          "dm.full_name",
          "st.name",
        ],
        baseWhere,
        filterWhere,
        defaultOrder: isPickup
          ? `CASE WHEN o.pickup_task_status = 'issue_reported' THEN 0 WHEN ${driverIdCol} IS NULL OR ${driverIdCol} = 0 THEN 1 ELSE 2 END ASC, ${dateExpr} ASC, o.id DESC`
          : `CASE WHEN ${driverIdCol} IS NULL OR ${driverIdCol} = 0 THEN 0 ELSE 1 END ASC, ${dateExpr} ASC, o.id DESC`,
        columnMap: {
          1: "o.order_id",
          2: "c.last_name",
          3: "c.zipcode",
          4: isPickup ? "o.pickup_date" : "o.delivery_date",
          5: "dm.full_name",
        },
        postProcess: async (rows) => {
          const storeIdsNeedingSuggestions = Array.from(
            new Set(
              (rows || [])
                .filter((r) => {
                  const drvId = isPickup ? r.pickup_man_id : r.delivery_man_id;
                  return !drvId || Number(drvId) === 0;
                })
                .map((r) => Number(r.store_id))
                .filter((sid) => sid > 0)
            )
          );
          const driversByStore = new Map();
          await Promise.all(
            storeIdsNeedingSuggestions.map(async (sid) => {
              const drvList = await mySqlQury(
                `SELECT id, full_name, zipcode, service_zipcodes, availability_status
                 FROM tbl_delivery_men
                 WHERE store_id = ? AND delet_flage = 0 AND status = 1`,
                [sid]
              );
              driversByStore.set(sid, drvList || []);
            })
          );

          return (rows || []).map((r) => {
            const customerDisplayName = formatCustomerName({
              first_name: r.first_name,
              last_name: r.last_name,
              name: r.customer_name,
            });
            const profileAddr = formatCustomerProfileAddress({
              address: r.customer_address,
              city: r.customer_city,
              state: r.customer_state,
              zipcode: r.customer_zipcode,
            });
            const legRawAddr = isPickup ? r.pickup_address : r.delivery_address;
            const effectiveAddress =
              (legRawAddr && String(legRawAddr).trim()) || profileAddr || "";
            const resolvedZip = extractZipCodeFromAddress(effectiveAddress, r.customer_zipcode || "");
            const isPickedUp = String(r.is_picked_up || "0") === "1" || Number(r.order_status) === 4;
            const isDelivered = String(r.is_delivered || "0") === "1" || Number(r.order_status) === 4;
            const isCompleted = isPickup ? isPickedUp : isDelivered;
            const assignedDriverId = isPickup
              ? (r.pickup_man_id ? Number(r.pickup_man_id) : null)
              : (r.delivery_man_id ? Number(r.delivery_man_id) : null);
            const assignmentMode = isPickup
              ? (r.pickup_assignment_mode || "")
              : (r.delivery_assignment_mode || "");
            const formattedScheduleWindow = isPickup
              ? (r.pickup_date ? formatPickupDateWithWindow(r.pickup_date, r.pickup_time_window) : "Not Scheduled")
              : (r.delivery_date ? formatDeliveryDateWithWindow(r.delivery_date, r.delivery_time_window) : "Not Scheduled");
            const scheduleDateIso = isPickup
              ? extractLocalDateIso(r.pickup_date)
              : toLocalIsoDate(r.delivery_date);
            const googleMapsUrl = effectiveAddress ? buildGoogleMapsDirectionsUrl(effectiveAddress) : "";
            const balNum = Number(parseFloat(r.balance_amount || 0).toFixed(2));

            let suggestedDriver = null;
            if (!assignedDriverId && resolvedZip) {
              const candidates = (driversByStore.get(Number(r.store_id)) || []).filter((d) => {
                if (!isAutoAssignableAvailability(d.availability_status)) return false;
                return evaluateDriverZipMatch(d, resolvedZip).matched;
              });
              if (candidates.length > 0) {
                suggestedDriver = { id: Number(candidates[0].id), full_name: candidates[0].full_name };
              }
            }

            const pickupTaskStatus = isPickup
              ? normalizePickupTaskStatus(r.pickup_task_status, { hasDriver: Boolean(assignedDriverId), isPickedUp })
              : null;
            const pickupTaskMeta = isPickup
              ? getPickupTaskStatusMeta(r.pickup_task_status, { hasDriver: Boolean(assignedDriverId), isPickedUp })
              : null;

            return {
              ...r,
              id: Number(r.id),
              leg,
              store_id: Number(r.store_id),
              pickup_man_id: r.pickup_man_id ? Number(r.pickup_man_id) : null,
              delivery_man_id: r.delivery_man_id ? Number(r.delivery_man_id) : null,
              assigned_driver_id: assignedDriverId,
              assignment_mode: assignmentMode,
              pickupTaskStatus,
              pickupTaskMeta,
              pickupAcceptedAtFormatted: r.pickup_accepted_at ? formatHumanDateTime(r.pickup_accepted_at) : "",
              pickupArrivedAtFormatted: r.pickup_arrived_at ? formatHumanDateTime(r.pickup_arrived_at) : "",
              pickupBagCount: r.pickup_bag_count !== null && r.pickup_bag_count !== undefined ? Number(r.pickup_bag_count) : null,
              pickupIssueReason: r.pickup_issue_reason || "",
              pickupIssueReasonLabel: r.pickup_issue_reason ? getPickupIssueReasonLabel(r.pickup_issue_reason) : "",
              pickupIssueNote: r.pickup_issue_note || "",
              pickupIssueReportedAtFormatted: r.pickup_issue_reported_at ? formatHumanDateTime(r.pickup_issue_reported_at) : "",
              dispatcherDirection: r.dispatcher_direction || "",
              dispatcherDirectionAction: r.dispatcher_direction_action || "",
              dispatcherDirectionActionLabel: r.dispatcher_direction_action ? getDispatcherActionLabel(r.dispatcher_direction_action) : "",
              dispatcherDirectionAtFormatted: r.dispatcher_direction_at ? formatHumanDateTime(r.dispatcher_direction_at) : "",
              customerDisplayName,
              effectiveAddress: effectiveAddress || "No address provided",
              resolvedZip,
              googleMapsUrl,
              isPickedUp,
              isDelivered,
              isCompleted,
              orderTypeDisplay: OrderTypes.formatDisplay(r.order_type || "Route • Route"),
              formattedScheduleWindow,
              formattedDeliveryWindow: formattedScheduleWindow,
              scheduleDateIso,
              deliveryDateIso: toLocalIsoDate(r.delivery_date),
              balanceNum: balNum,
              balanceFormatted: `${sym}${balNum.toFixed(2)}`,
              grossFormatted: `${sym}${parseFloat(r.gross_total || 0).toFixed(2)}`,
              driverVehicle: [r.driver_vehicle_type, r.driver_vehicle_number].filter(Boolean).join(" • "),
              suggestedDriver,
              canAssign: scope.canAssign && !isCompleted,
              isMultiBranch: scope.isMultiBranch,
            };
          });
        },
      }),
      computeDispatchKpis(scope, parsedStoreFilter),
    ]);

    result.leg = leg;
    result.kpiSummary = kpiSummary;
    return res.status(200).json(result);
  } catch (error) {
    console.error("GET /delivery-men/assign/data error:", error);
    return res.status(500).json({ error: error.message, data: [] });
  }
});

// ==========================================
// 3d. DRIVER CANDIDATES FOR AN ORDER (GET /delivery-men/assign/order/:orderId/drivers)
// ==========================================
router.get("/assign/order/:orderId/drivers", auth, async (req, res) => {
  try {
    const scope = await resolveDeliveryAssignmentScope(req, "read", { lightweight: true });
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }

    const orderId = parseInt(req.params.orderId, 10) || 0;
    if (orderId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid order ID." });
    }

    const leg = normalizeDispatchLeg(req.query.leg || req.query.tab);
    const isPickup = leg === "pickup";

    const rows = await mySqlQury(
      `SELECT o.id, o.order_id, o.order_type, o.order_status, o.store_id,
              o.is_picked_up, o.pickup_date, o.pickup_time_window, o.pickup_address,
              o.pickup_man_id, o.pickup_assignment_mode,
              o.is_delivered, o.delivery_date, o.delivery_time_window, o.delivery_address,
              o.delivery_man_id, o.delivery_assignment_mode,
              o.balance_amount, o.gross_total,
              COALESCE(os.status, 'Pending') AS order_status_name,
              COALESCE(st.name, '') AS store_name,
              COALESCE(c.name, '') AS customer_name,
              COALESCE(c.first_name, '') AS first_name,
              COALESCE(c.last_name, '') AS last_name,
              COALESCE(c.number, '') AS customer_phone,
              COALESCE(c.address, '') AS customer_address,
              COALESCE(c.city, '') AS customer_city,
              COALESCE(c.state, '') AS customer_state,
              COALESCE(c.zipcode, '') AS customer_zipcode
       FROM tbl_order o
       LEFT JOIN tbl_orderstatus os ON o.order_status = os.id
       LEFT JOIN tbl_store st ON o.store_id = st.id
       LEFT JOIN tbl_customer c ON o.customer_id = c.id
       WHERE o.id = ?
       LIMIT 1`,
      [orderId]
    );
    if (!rows || rows.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found." });
    }
    const o = rows[0];

    if (!scope.isMultiBranch && scope.scopedStoreId && Number(o.store_id) !== Number(scope.scopedStoreId)) {
      return res.status(403).json({ success: false, message: "Not authorized to access orders from another store." });
    }
    const currentLegDriverId = isPickup ? o.pickup_man_id : o.delivery_man_id;
    if (scope.isDriverSelfView && scope.driverRecord && Number(currentLegDriverId) !== Number(scope.driverRecord.id)) {
      return res.status(403).json({ success: false, message: "Not authorized to view another driver's order." });
    }
    if (isPickup && !OrderTypes.hasPickup(o.order_type)) {
      return res.status(400).json({ success: false, message: "This order is not a pick-up order type." });
    }
    if (!isPickup && !OrderTypes.hasDelivery(o.order_type)) {
      return res.status(400).json({ success: false, message: "This order is not a delivery order type." });
    }

    const profileAddr = formatCustomerProfileAddress({
      address: o.customer_address,
      city: o.customer_city,
      state: o.customer_state,
      zipcode: o.customer_zipcode,
    });
    const legRawAddr = isPickup ? o.pickup_address : o.delivery_address;
    const effectiveAddress = (legRawAddr && String(legRawAddr).trim()) || profileAddr || "";
    const resolvedZip = extractZipCodeFromAddress(effectiveAddress, o.customer_zipcode || "");
    const targetDateIso = isPickup ? extractLocalDateIso(o.pickup_date) : toLocalIsoDate(o.delivery_date);

    const driverGroups = await getStoreDriversWithMatchMeta({
      storeId: Number(o.store_id),
      customerZip: resolvedZip,
      targetDateIso,
    });

    const sym = (scope.accessdata && scope.accessdata.symbol) || "$";
    const balNum = Number(parseFloat(o.balance_amount || 0).toFixed(2));
    const isCompleted = isPickup
      ? (String(o.is_picked_up || "0") === "1" || Number(o.order_status) === 4)
      : (String(o.is_delivered || "0") === "1" || Number(o.order_status) === 4);
    const formattedScheduleWindow = isPickup
      ? (o.pickup_date ? formatPickupDateWithWindow(o.pickup_date, o.pickup_time_window) : "Not Scheduled")
      : (o.delivery_date ? formatDeliveryDateWithWindow(o.delivery_date, o.delivery_time_window) : "Not Scheduled");

    return res.status(200).json({
      success: true,
      leg,
      order: {
        id: Number(o.id),
        leg,
        orderCode: o.order_id,
        storeId: Number(o.store_id),
        storeName: o.store_name,
        orderTypeDisplay: OrderTypes.formatDisplay(o.order_type),
        orderStatusName: o.order_status_name,
        isCompleted,
        isDelivered: String(o.is_delivered || "0") === "1" || Number(o.order_status) === 4,
        isPickedUp: String(o.is_picked_up || "0") === "1" || Number(o.order_status) === 4,
        customerName: formatCustomerName({ first_name: o.first_name, last_name: o.last_name, name: o.customer_name }),
        customerPhone: o.customer_phone,
        effectiveAddress: effectiveAddress || "No address provided",
        resolvedZip,
        formattedScheduleWindow,
        formattedDeliveryWindow: formattedScheduleWindow,
        balanceNum: balNum,
        balanceFormatted: `${sym}${balNum.toFixed(2)}`,
        currentDriverId: currentLegDriverId ? Number(currentLegDriverId) : null,
        assignmentMode: isPickup ? (o.pickup_assignment_mode || "") : (o.delivery_assignment_mode || ""),
      },
      zipMatches: driverGroups.zipMatches,
      otherDrivers: driverGroups.otherDrivers,
    });
  } catch (error) {
    console.error("GET /delivery-men/assign/order/:orderId/drivers error:", error);
    return res.status(500).json({ success: false, message: "Failed to load driver options." });
  }
});

// ==========================================
// 3e. ASSIGN / REASSIGN / UNASSIGN SINGLE ORDER (POST /delivery-men/assign/order/:orderId)
// ==========================================
router.post("/assign/order/:orderId", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
    }
    const scope = await resolveDeliveryAssignmentScope(req, "assign", { lightweight: true });
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }

    const orderId = parseInt(req.params.orderId, 10) || 0;
    if (orderId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid order ID." });
    }

    const leg = normalizeDispatchLeg(req.body.leg);
    const isPickup = leg === "pickup";

    const orderRows = await mySqlQury("SELECT * FROM tbl_order WHERE id = ? LIMIT 1", [orderId]);
    if (!orderRows || orderRows.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found." });
    }
    const order = orderRows[0];

    if (!scope.isMultiBranch && scope.scopedStoreId && Number(order.store_id) !== Number(scope.scopedStoreId)) {
      return res.status(403).json({ success: false, message: `Not authorized to assign ${isPickup ? "pick-ups" : "deliveries"} for another store.` });
    }
    if (isPickup && !OrderTypes.hasPickup(order.order_type)) {
      return res.status(400).json({ success: false, message: "Only pick-up order types can be assigned to a pick-up driver." });
    }
    if (!isPickup && !OrderTypes.hasDelivery(order.order_type)) {
      return res.status(400).json({ success: false, message: "Only delivery-type orders can be assigned to a delivery driver." });
    }
    if (isPickup && (String(order.is_picked_up || "0") === "1" || [4, 5, 6, 8, 9].includes(Number(order.order_status)))) {
      return res.status(400).json({ success: false, message: "Cannot assign a pick-up driver to an already picked-up, unconfirmed, returned, or cancelled order." });
    }
    if (!isPickup && (String(order.is_delivered || "0") === "1" || [4, 5, 6, 8, 9].includes(Number(order.order_status)))) {
      return res.status(400).json({ success: false, message: "Cannot assign a driver to an already delivered, returned, or cancelled order." });
    }

    const rawDriver = req.body.driver_id !== undefined ? req.body.driver_id : req.body.delivery_man_id;
    const isUnassign =
      rawDriver === null ||
      rawDriver === undefined ||
      String(rawDriver).trim() === "" ||
      String(rawDriver).trim() === "0";
    const notifyDriver =
      req.body.notify_driver === undefined
        ? true
        : req.body.notify_driver === true || req.body.notify_driver === "1" || req.body.notify_driver === 1 || req.body.notify_driver === "true";

    let targetDriver = null;
    if (!isUnassign) {
      const driverId = parseInt(rawDriver, 10) || 0;
      if (driverId <= 0) {
        return res.status(400).json({ success: false, message: "Please select a valid driver." });
      }
      const drvRows = await mySqlQury(
        `SELECT * FROM tbl_delivery_men
         WHERE id = ? AND store_id = ? AND delet_flage = 0 AND status = 1
         LIMIT 1`,
        [driverId, Number(order.store_id)]
      );
      if (!drvRows || drvRows.length === 0) {
        return res.status(400).json({
          success: false,
          message: "Selected driver is inactive or does not belong to this order's store.",
        });
      }
      targetDriver = drvRows[0];
    }

    const custRows =
      order.customer_id && Number(order.customer_id) > 0
        ? await mySqlQury("SELECT * FROM tbl_customer WHERE id = ? LIMIT 1", [order.customer_id])
        : [];
    const customer = (custRows && custRows[0]) || null;
    const legRawAddr = isPickup ? order.pickup_address : order.delivery_address;
    const effectiveAddress =
      (legRawAddr && String(legRawAddr).trim()) ||
      formatCustomerProfileAddress(customer) ||
      "";
    const resolvedZip = extractZipCodeFromAddress(effectiveAddress, customer?.zipcode || "");

    const txConn = await conn.promise().getConnection();
    try {
      await txConn.beginTransaction();
      if (isPickup) {
        await assignPickupDriverToOrder({
          orderId: order.id,
          driverId: targetDriver ? targetDriver.id : null,
          mode: "manual",
          assignedById: scope.userId,
          txConn,
        });
      } else {
        await assignDeliveryManToOrder({
          orderId: order.id,
          deliveryManId: targetDriver ? targetDriver.id : null,
          mode: "manual",
          assignedById: scope.userId,
          matchedZipcode: resolvedZip || null,
          txConn,
        });
      }
      await txConn.commit();
    } catch (txErr) {
      await txConn.rollback().catch(() => {});
      throw txErr;
    } finally {
      txConn.release();
    }

    let driverNotif = null;
    const staffName = scope.accessdata?.topbardata?.name || "Staff";
    const scheduleDisplay = isPickup
      ? (order.pickup_date ? formatPickupDateWithWindow(order.pickup_date, order.pickup_time_window) : "Scheduled Pick-up")
      : (order.delivery_date ? formatDeliveryDateWithWindow(order.delivery_date, order.delivery_time_window) : "Scheduled Delivery");

    const assignNotifText = targetDriver
      ? `${isPickup ? "Pick-up" : "Delivery"} Assigned: Order #${order.order_id} (${scheduleDisplay}) — ${effectiveAddress || "See order details"}.`
      : "";

    broadcastCalendarChange({
      action: "order_updated",
      order_id: order.id,
      order_code: order.order_id,
      store_id: order.store_id,
      ...(isPickup
        ? { pickup_man_id: targetDriver ? Number(targetDriver.id) : null }
        : { delivery_man_id: targetDriver ? Number(targetDriver.id) : null }),
      ...(targetDriver && targetDriver.admin_id
        ? {
            is_driver_assignment_alert: true,
            driver_admin_id: Number(targetDriver.admin_id),
            driver_id: Number(targetDriver.id),
            assignment_leg: leg,
            notification_text: assignNotifText,
            target_url: `/order/view/${order.id}`,
            date: extractLocalDateIso(new Date()),
          }
        : {}),
    });

    if (targetDriver) {
      if (targetDriver.admin_id) {
        await recordDispatchNotification(
          order.order_id,
          scope.userId,
          targetDriver.admin_id,
          assignNotifText
        );
      }
      if (notifyDriver) {
        if (isPickup) {
          driverNotif = await notifyAssignedPickupDriver({
            storeId: order.store_id,
            order,
            driver: targetDriver,
            customer,
            pickupAddress: effectiveAddress,
            pickupDateDisplay: scheduleDisplay,
            mode: "manual",
            matchedZipcode: resolvedZip,
            triggeredBy: staffName,
            sourcePage: "pickup_assignments",
          }).catch((e) => ({ whatsappSent: false, emailSent: false, whatsappError: e.message }));
        } else {
          driverNotif = await notifyAssignedDeliveryMan({
            storeId: order.store_id,
            order,
            driver: targetDriver,
            customer,
            deliveryAddress: effectiveAddress,
            deliveryDateDisplay: scheduleDisplay,
            mode: "manual",
            matchedZipcode: resolvedZip,
            triggeredBy: staffName,
            sourcePage: "delivery_assignments",
          }).catch((e) => ({ whatsappSent: false, emailSent: false, whatsappError: e.message }));
        }
      }
    }

    return res.status(200).json({
      success: true,
      leg,
      orderId: Number(order.id),
      orderCode: order.order_id,
      assigned: Boolean(targetDriver),
      driver: targetDriver
        ? {
            id: Number(targetDriver.id),
            full_name: targetDriver.full_name,
            mobile_number: targetDriver.mobile_number,
            vehicle_type: targetDriver.vehicle_type,
            vehicle_number: targetDriver.vehicle_number,
          }
        : null,
      notifications: driverNotif,
      message: targetDriver
        ? `Order #${order.order_id} ${isPickup ? "pick-up" : "delivery"} assigned to ${targetDriver.full_name}.`
        : `Order #${order.order_id} ${isPickup ? "pick-up" : "delivery"} has been unassigned.`,
    });
  } catch (error) {
    console.error("POST /delivery-men/assign/order/:orderId error:", error);
    return res.status(500).json({ success: false, message: "Failed to save driver assignment." });
  }
});

// ==========================================
// 3e-2. PICK-UP DISPATCH COMMUNICATION LOG & NEXT ACTION DIRECTION (STEP 5)
// ==========================================
router.get("/assign/order/:orderId/comms", auth, async (req, res) => {
  try {
    const scope = await resolveDeliveryAssignmentScope(req, "read", { lightweight: true });
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }
    const orderId = parseInt(req.params.orderId, 10) || 0;
    if (orderId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid order ID." });
    }
    const ordRows = await mySqlQury(
      `SELECT o.id, o.order_id, o.store_id, o.pickup_man_id, o.pickup_date, o.pickup_time_window,
              o.pickup_address, o.is_picked_up, o.pickup_task_status, o.pickup_accepted_at, o.pickup_arrived_at,
              o.pickup_bag_count, o.pickup_issue_reason, o.pickup_issue_note, o.pickup_issue_reported_at,
              o.dispatcher_direction, o.dispatcher_direction_action, o.dispatcher_direction_at,
              COALESCE(c.name, '') AS customer_name, COALESCE(c.first_name, '') AS first_name,
              COALESCE(c.last_name, '') AS last_name, COALESCE(c.number, '') AS customer_phone,
              COALESCE(c.address, '') AS customer_address, COALESCE(c.city, '') AS customer_city,
              COALESCE(c.state, '') AS customer_state, COALESCE(c.zipcode, '') AS customer_zipcode,
              COALESCE(dm.full_name, '') AS driver_name, COALESCE(dm.mobile_number, '') AS driver_phone
       FROM tbl_order o
       LEFT JOIN tbl_customer c ON o.customer_id = c.id
       LEFT JOIN tbl_delivery_men dm ON o.pickup_man_id = dm.id AND dm.delet_flage = 0
       WHERE o.id = ?
       LIMIT 1`,
      [orderId]
    );
    if (!ordRows || ordRows.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found." });
    }
    const o = ordRows[0];
    if (!scope.isMaster && scope.scopedStoreId && Number(o.store_id) !== scope.scopedStoreId) {
      return res.status(403).json({ success: false, message: "Access denied for another store's order." });
    }

    const [comms, storeDrivers] = await Promise.all([
      getOrderPickupDispatchComms(orderId, 50),
      mySqlQury(
        `SELECT id, full_name, mobile_number, zipcode, availability_status
         FROM tbl_delivery_men
         WHERE store_id = ? AND delet_flage = 0 AND status = 1
         ORDER BY full_name ASC`,
        [Number(o.store_id)]
      ),
    ]);

    const isPickedUp = String(o.is_picked_up || "0") === "1";
    const pickupTaskMeta = getPickupTaskStatusMeta(o.pickup_task_status, {
      hasDriver: Boolean(o.pickup_man_id),
      isPickedUp,
    });
    const effectiveAddress =
      (o.pickup_address && String(o.pickup_address).trim()) ||
      formatCustomerProfileAddress({
        address: o.customer_address,
        city: o.customer_city,
        state: o.customer_state,
        zipcode: o.customer_zipcode,
      }) ||
      "";

    return res.status(200).json({
      success: true,
      order: {
        id: Number(o.id),
        orderCode: o.order_id,
        storeId: Number(o.store_id),
        pickupManId: o.pickup_man_id ? Number(o.pickup_man_id) : null,
        driverName: o.driver_name || "",
        driverPhone: o.driver_phone || "",
        customerName: formatCustomerName({ first_name: o.first_name, last_name: o.last_name, name: o.customer_name }),
        customerPhone: o.customer_phone || "",
        pickupAddress: effectiveAddress,
        pickupDateIso: extractLocalDateIso(o.pickup_date),
        pickupWindowDisplay: o.pickup_date ? formatPickupDateWithWindow(o.pickup_date, o.pickup_time_window) : "Not Scheduled",
        pickupTaskStatus: pickupTaskMeta.status,
        pickupTaskMeta,
        pickupIssueReason: o.pickup_issue_reason || "",
        pickupIssueReasonLabel: o.pickup_issue_reason ? getPickupIssueReasonLabel(o.pickup_issue_reason) : "",
        pickupIssueNote: o.pickup_issue_note || "",
        pickupIssueReportedAt: o.pickup_issue_reported_at ? formatHumanDateTime(o.pickup_issue_reported_at) : "",
        dispatcherDirection: o.dispatcher_direction || "",
        dispatcherDirectionAction: o.dispatcher_direction_action || "",
        dispatcherDirectionActionLabel: o.dispatcher_direction_action ? getDispatcherActionLabel(o.dispatcher_direction_action) : "",
        dispatcherDirectionAt: o.dispatcher_direction_at ? formatHumanDateTime(o.dispatcher_direction_at) : "",
      },
      comms: (comms || []).map((cm) => ({
        ...cm,
        created_at_formatted: cm.created_at ? formatHumanDateTime(cm.created_at) : "",
      })),
      drivers: storeDrivers || [],
    });
  } catch (error) {
    console.error("GET /delivery-men/assign/order/:orderId/comms error:", error);
    return res.status(500).json({ success: false, message: "Failed to load dispatch communications." });
  }
});

router.post("/assign/order/:orderId/direction", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
    }
    const scope = await resolveDeliveryAssignmentScope(req, "assign", { lightweight: true });
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }
    const orderId = parseInt(req.params.orderId, 10) || 0;
    if (orderId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid order ID." });
    }

    const ordRows = await mySqlQury("SELECT * FROM tbl_order WHERE id = ? LIMIT 1", [orderId]);
    if (!ordRows || ordRows.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found." });
    }
    const order = ordRows[0];
    if (!scope.isMaster && scope.scopedStoreId && Number(order.store_id) !== scope.scopedStoreId) {
      return res.status(403).json({ success: false, message: "Access denied for another store's order." });
    }

    const rawAction = String(req.body.action_code || "custom").trim().toLowerCase();
    const actionCode = Object.prototype.hasOwnProperty.call(DISPATCHER_DIRECTION_ACTIONS, rawAction)
      ? rawAction
      : "custom";
    const actionLabel = getDispatcherActionLabel(actionCode);
    const directionText = String(req.body.direction_text || req.body.message || "").trim().slice(0, 480);
    if (!directionText && actionCode === "custom") {
      return res.status(400).json({ success: false, message: "Please enter a direction message for the driver." });
    }

    const dispatcherName = scope.accessdata?.topbardata?.name || "Dispatcher";
    const dispatcherId = Number(scope.userId || scope.accessdata?.topbardata?.id || 0) || null;
    const todayDateStr = extractLocalDateIso(new Date());

    let nextTaskStatus = "arrived";
    let rescheduledDisplay = "";
    let newPickupDateSql = null;
    let reassignedDriver = null;

    if (actionCode === "leave_notice_skip") {
      nextTaskStatus = "skipped";
    } else if (actionCode === "reschedule") {
      const newDate = String(req.body.new_pickup_date || "").trim();
      const newTime = String(req.body.new_pickup_time || "10:00").trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(newDate)) {
        return res.status(400).json({ success: false, message: "Please choose a valid reschedule pick-up date." });
      }
      const safeTime = /^\d{2}:\d{2}$/.test(newTime) ? `${newTime}:00` : "10:00:00";
      newPickupDateSql = `${newDate} ${safeTime}`;
      rescheduledDisplay = formatPickupDateWithWindow(newPickupDateSql, "");
      nextTaskStatus = order.pickup_man_id ? "assigned" : null;
    } else if (actionCode === "reassign") {
      const newDriverId = parseInt(req.body.new_driver_id, 10) || 0;
      if (newDriverId <= 0) {
        return res.status(400).json({ success: false, message: "Please select a replacement driver to reassign." });
      }
      const drvRows = await mySqlQury(
        scope.isMaster
          ? "SELECT * FROM tbl_delivery_men WHERE id = ? AND delet_flage = 0 AND status = 1 LIMIT 1"
          : "SELECT * FROM tbl_delivery_men WHERE id = ? AND store_id = ? AND delet_flage = 0 AND status = 1 LIMIT 1",
        scope.isMaster ? [newDriverId] : [newDriverId, Number(order.store_id)]
      );
      if (!drvRows || drvRows.length === 0) {
        return res.status(400).json({ success: false, message: "Selected replacement driver is inactive or unavailable." });
      }
      reassignedDriver = drvRows[0];
      nextTaskStatus = "assigned";
    }

    const effectiveDirectionMsg = directionText || actionLabel;

    // Fetch current driver & customer before mutating
    const [curDrvRows, custRows] = await Promise.all([
      order.pickup_man_id
        ? mySqlQury("SELECT * FROM tbl_delivery_men WHERE id = ? AND delet_flage = 0 LIMIT 1", [Number(order.pickup_man_id)])
        : Promise.resolve([]),
      order.customer_id
        ? mySqlQury("SELECT * FROM tbl_customer WHERE id = ? LIMIT 1", [Number(order.customer_id)])
        : Promise.resolve([]),
    ]);
    const currentDriver = (curDrvRows && curDrvRows[0]) || null;
    const customer = (custRows && custRows[0]) || null;

    if (reassignedDriver) {
      await assignPickupDriverToOrder({
        orderId,
        driverId: reassignedDriver.id,
        mode: "manual",
        assignedById: dispatcherId,
      });
    }

    await mySqlQury(
      `UPDATE tbl_order
       SET pickup_task_status = ?,
           ${newPickupDateSql ? "pickup_date = ?, pickup_time_window = NULL," : ""}
           dispatcher_direction = ?,
           dispatcher_direction_action = ?,
           dispatcher_direction_by = ?,
           dispatcher_direction_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      newPickupDateSql
        ? [nextTaskStatus, newPickupDateSql, effectiveDirectionMsg, actionCode, dispatcherId, orderId]
        : [nextTaskStatus, effectiveDirectionMsg, actionCode, dispatcherId, orderId]
    );

    await recordPickupDispatchComm({
      orderId,
      storeId: order.store_id,
      driverId: reassignedDriver ? reassignedDriver.id : (order.pickup_man_id || null),
      senderRole: "dispatcher",
      senderAdminId: dispatcherId,
      senderName: dispatcherName,
      eventType: "direction",
      actionCode,
      message: `${effectiveDirectionMsg}${rescheduledDisplay ? ` (Rescheduled: ${rescheduledDisplay})` : ""}${reassignedDriver ? ` (Reassigned to ${reassignedDriver.full_name})` : ""}`,
    });

    const targetDriverToNotify = reassignedDriver || currentDriver;
    const driverNotifText = `Dispatcher Direction (#${order.order_id}): [${actionLabel}] ${effectiveDirectionMsg}${rescheduledDisplay ? ` — New time: ${rescheduledDisplay}` : ""}`;

    // Notify original driver (and replacement driver if reassigned)
    if (currentDriver && currentDriver.admin_id) {
      const origMsg = reassignedDriver && Number(reassignedDriver.id) !== Number(currentDriver.id)
        ? `Pick-up #${order.order_id} has been reassigned to ${reassignedDriver.full_name}. Direction: ${effectiveDirectionMsg}`
        : driverNotifText;
      await mySqlQury(
        "INSERT INTO tbl_notification (invoice, date, sender, received, notification) VALUES (?, ?, ?, ?, ?)",
        [String(order.order_id), todayDateStr, String(dispatcherId || ""), String(currentDriver.admin_id), origMsg.slice(0, 255)]
      ).catch(() => {});

      broadcastCalendarChange({
        action: "order_updated",
        order_id: order.id,
        order_code: order.order_id,
        store_id: order.store_id,
        pickup_task_status: nextTaskStatus,
        is_dispatcher_direction_alert: true,
        driver_admin_id: Number(currentDriver.admin_id),
        driver_id: Number(currentDriver.id),
        direction_action: actionCode,
        direction_action_label: actionLabel,
        notification_text: origMsg,
        target_url: "/driver/orders?tab=pickup",
        date: todayDateStr,
      });
    }

    if (reassignedDriver && reassignedDriver.admin_id && (!currentDriver || Number(reassignedDriver.id) !== Number(currentDriver.id))) {
      const newDrvMsg = `Pick-up Reassigned to You: Order #${order.order_id}. Direction: ${effectiveDirectionMsg}`;
      await mySqlQury(
        "INSERT INTO tbl_notification (invoice, date, sender, received, notification) VALUES (?, ?, ?, ?, ?)",
        [String(order.order_id), todayDateStr, String(dispatcherId || ""), String(reassignedDriver.admin_id), newDrvMsg.slice(0, 255)]
      ).catch(() => {});

      broadcastCalendarChange({
        action: "order_updated",
        order_id: order.id,
        order_code: order.order_id,
        store_id: order.store_id,
        pickup_man_id: reassignedDriver.id,
        pickup_task_status: "assigned",
        is_driver_assignment_alert: true,
        driver_admin_id: Number(reassignedDriver.admin_id),
        driver_id: Number(reassignedDriver.id),
        assignment_leg: "pickup",
        notification_text: newDrvMsg,
        target_url: "/driver/orders?tab=pickup",
        date: todayDateStr,
      });
    }

    if (targetDriverToNotify) {
      notifyDriverDispatcherDirection({
        storeId: order.store_id,
        order,
        driver: targetDriverToNotify,
        customer,
        actionLabel,
        directionText: effectiveDirectionMsg,
        dispatcherName,
        rescheduledDisplay,
        triggeredBy: dispatcherName,
        sourcePage: "delivery_assignments",
      }).catch((err) => console.warn("notifyDriverDispatcherDirection error:", err.message));
    }

    return res.status(200).json({
      success: true,
      orderId: Number(order.id),
      orderCode: order.order_id,
      actionCode,
      actionLabel,
      directionText: effectiveDirectionMsg,
      pickupTaskStatus: nextTaskStatus,
      pickupTaskMeta: getPickupTaskStatusMeta(nextTaskStatus, {
        hasDriver: Boolean(reassignedDriver || order.pickup_man_id),
        isPickedUp: false,
      }),
      message: `Direction "${actionLabel}" sent to ${targetDriverToNotify ? targetDriverToNotify.full_name : "driver"} for Order #${order.order_id}.`,
    });
  } catch (error) {
    console.error("POST /delivery-men/assign/order/:orderId/direction error:", error);
    return res.status(500).json({ success: false, message: "Failed to send dispatcher direction." });
  }
});

// ==========================================
// 3f. BULK ASSIGN SELECTED ORDERS (POST /delivery-men/assign/bulk)
// ==========================================
router.post("/assign/bulk", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
    }
    const scope = await resolveDeliveryAssignmentScope(req, "assign", { lightweight: true });
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }

    const leg = normalizeDispatchLeg(req.body.leg);
    const isPickup = leg === "pickup";

    const rawIds = Array.isArray(req.body.order_ids) ? req.body.order_ids : [];
    const orderIds = Array.from(new Set(rawIds.map((x) => parseInt(x, 10)).filter((n) => !isNaN(n) && n > 0)));
    const rawDriverId = req.body.driver_id !== undefined ? req.body.driver_id : req.body.delivery_man_id;
    const driverId = parseInt(rawDriverId, 10) || 0;
    const notifyDriver =
      req.body.notify_driver === undefined
        ? true
        : req.body.notify_driver === true || req.body.notify_driver === "1" || req.body.notify_driver === "true";

    if (orderIds.length === 0) {
      return res.status(400).json({ success: false, message: "Please select at least one order to assign." });
    }
    if (driverId <= 0) {
      return res.status(400).json({ success: false, message: "Please choose a driver for bulk assignment." });
    }

    const drvRows = await mySqlQury(
      "SELECT * FROM tbl_delivery_men WHERE id = ? AND delet_flage = 0 AND status = 1 LIMIT 1",
      [driverId]
    );
    if (!drvRows || drvRows.length === 0) {
      return res.status(400).json({ success: false, message: "Selected driver was not found or is inactive." });
    }
    const driver = drvRows[0];

    if (!scope.isMultiBranch && scope.scopedStoreId && Number(driver.store_id) !== Number(scope.scopedStoreId)) {
      return res.status(403).json({ success: false, message: "Not authorized to assign a driver from another store." });
    }

    const placeholders = orderIds.map(() => "?").join(",");
    const orders = await mySqlQury(
      `SELECT o.*, c.name AS c_name, c.first_name, c.last_name, c.number AS c_number,
              c.address AS c_address, c.city AS c_city, c.state AS c_state, c.zipcode AS c_zipcode
       FROM tbl_order o
       LEFT JOIN tbl_customer c ON o.customer_id = c.id
       WHERE o.id IN (${placeholders})`,
      orderIds
    );

    const eligible = [];
    const skipped = [];
    for (const o of orders || []) {
      if (Number(o.store_id) !== Number(driver.store_id)) {
        skipped.push({ orderCode: o.order_id, reason: "Order belongs to a different store than the selected driver." });
        continue;
      }
      if (isPickup) {
        if (!OrderTypes.hasPickup(o.order_type)) {
          skipped.push({ orderCode: o.order_id, reason: "Not a pick-up order type." });
          continue;
        }
        if (String(o.is_picked_up || "0") === "1" || [4, 5, 6, 8, 9].includes(Number(o.order_status))) {
          skipped.push({ orderCode: o.order_id, reason: "Already picked up, unconfirmed, returned, or cancelled." });
          continue;
        }
      } else {
        if (!OrderTypes.hasDelivery(o.order_type)) {
          skipped.push({ orderCode: o.order_id, reason: "Not a delivery order type." });
          continue;
        }
        if (String(o.is_delivered || "0") === "1" || [4, 5, 6, 8, 9].includes(Number(o.order_status))) {
          skipped.push({ orderCode: o.order_id, reason: "Already delivered, returned, or cancelled." });
          continue;
        }
      }
      eligible.push(o);
    }

    if (eligible.length === 0) {
      return res.status(400).json({
        success: false,
        message: skipped[0]?.reason || "No eligible orders could be assigned to the selected driver.",
        skipped,
      });
    }

    const txConn = await conn.promise().getConnection();
    try {
      await txConn.beginTransaction();
      for (const o of eligible) {
        const legRawAddr = isPickup ? o.pickup_address : o.delivery_address;
        const effAddr =
          (legRawAddr && String(legRawAddr).trim()) ||
          formatCustomerProfileAddress({
            address: o.c_address,
            city: o.c_city,
            state: o.c_state,
            zipcode: o.c_zipcode,
          });
        const resolvedZip = extractZipCodeFromAddress(effAddr, o.c_zipcode || "");
        if (isPickup) {
          await assignPickupDriverToOrder({
            orderId: o.id,
            driverId: driver.id,
            mode: "manual",
            assignedById: scope.userId,
            txConn,
          });
        } else {
          await assignDeliveryManToOrder({
            orderId: o.id,
            deliveryManId: driver.id,
            mode: "manual",
            assignedById: scope.userId,
            matchedZipcode: resolvedZip || null,
            txConn,
          });
        }
      }
      await txConn.commit();
    } catch (txErr) {
      await txConn.rollback().catch(() => {});
      throw txErr;
    } finally {
      txConn.release();
    }

    const staffName = scope.accessdata?.topbardata?.name || "Staff";
    for (const o of eligible) {
      const bulkNotifText = `${isPickup ? "Pick-up" : "Delivery"} Assigned: Order #${o.order_id} assigned to your route by ${staffName}.`;
      broadcastCalendarChange({
        action: "order_updated",
        order_id: o.id,
        order_code: o.order_id,
        store_id: o.store_id,
        ...(isPickup ? { pickup_man_id: Number(driver.id) } : { delivery_man_id: Number(driver.id) }),
        ...(driver.admin_id
          ? {
              is_driver_assignment_alert: true,
              driver_admin_id: Number(driver.admin_id),
              driver_id: Number(driver.id),
              assignment_leg: leg,
              notification_text: bulkNotifText,
              target_url: `/order/view/${o.id}`,
              date: extractLocalDateIso(new Date()),
            }
          : {}),
      });
      if (driver.admin_id) {
        await recordDispatchNotification(
          o.order_id,
          scope.userId,
          driver.admin_id,
          bulkNotifText
        );
      }
      if (notifyDriver) {
        const customer = {
          id: o.customer_id,
          name: o.c_name,
          first_name: o.first_name,
          last_name: o.last_name,
          number: o.c_number,
          address: o.c_address,
          city: o.c_city,
          state: o.c_state,
          zipcode: o.c_zipcode,
        };
        const legRawAddr = isPickup ? o.pickup_address : o.delivery_address;
        const effAddr = (legRawAddr && String(legRawAddr).trim()) || formatCustomerProfileAddress(customer);
        if (isPickup) {
          const pickupDateDisplay = o.pickup_date
            ? formatPickupDateWithWindow(o.pickup_date, o.pickup_time_window)
            : "Scheduled Pick-up";
          notifyAssignedPickupDriver({
            storeId: o.store_id,
            order: o,
            driver,
            customer,
            pickupAddress: effAddr,
            pickupDateDisplay,
            mode: "manual",
            triggeredBy: staffName,
            sourcePage: "pickup_assignments_bulk",
          }).catch(() => {});
        } else {
          const deliveryDateDisplay = o.delivery_date
            ? formatDeliveryDateWithWindow(o.delivery_date, o.delivery_time_window)
            : "Scheduled Delivery";
          notifyAssignedDeliveryMan({
            storeId: o.store_id,
            order: o,
            driver,
            customer,
            deliveryAddress: effAddr,
            deliveryDateDisplay,
            mode: "manual",
            triggeredBy: staffName,
            sourcePage: "delivery_assignments_bulk",
          }).catch(() => {});
        }
      }
    }

    return res.status(200).json({
      success: true,
      leg,
      assignedCount: eligible.length,
      skippedCount: skipped.length,
      skipped,
      driver: { id: Number(driver.id), full_name: driver.full_name },
      message: `Assigned ${eligible.length} ${isPickup ? "pick-up" : "delivery"} order${eligible.length === 1 ? "" : "s"} to ${driver.full_name}${skipped.length ? ` (${skipped.length} skipped)` : ""}.`,
    });
  } catch (error) {
    console.error("POST /delivery-men/assign/bulk error:", error);
    return res.status(500).json({ success: false, message: "Bulk assignment failed." });
  }
});

// ==========================================
// 3g. BATCH AUTO-MATCH UNASSIGNED PICK-UPS OR DELIVERIES BY ZIP (POST /delivery-men/assign/auto-match)
// ==========================================
router.post("/assign/auto-match", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
    }
    const scope = await resolveDeliveryAssignmentScope(req, "assign", { lightweight: true });
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }

    const leg = normalizeDispatchLeg(req.body.leg);
    const isPickup = leg === "pickup";
    const legLabel = isPickup ? "pick-up" : "delivery";

    const storeFilterParam = parseInt(req.body.store_id, 10) || 0;
    let targetStoreCond = "";
    const queryParams = [];
    if (!scope.isMultiBranch && scope.scopedStoreId) {
      targetStoreCond = " AND o.store_id = ?";
      queryParams.push(Number(scope.scopedStoreId));
    } else if (scope.isMultiBranch && storeFilterParam > 0) {
      targetStoreCond = " AND o.store_id = ?";
      queryParams.push(storeFilterParam);
    }

    const unassignedOrders = await mySqlQury(
      isPickup
        ? `SELECT o.*, c.name AS c_name, c.first_name, c.last_name, c.number AS c_number,
                  c.address AS c_address, c.city AS c_city, c.state AS c_state, c.zipcode AS c_zipcode
           FROM tbl_order o
           LEFT JOIN tbl_customer c ON o.customer_id = c.id
           WHERE o.order_type IN (${PICKUP_ORDER_TYPES_SQL_LIST})
             AND COALESCE(o.is_picked_up, '0') != '1'
             AND COALESCE(o.order_status, 1) NOT IN (4, 5, 6, 8, 9)
             AND (o.pickup_man_id IS NULL OR o.pickup_man_id = 0)
             ${targetStoreCond}
           ORDER BY COALESCE(o.pickup_date, o.order_date) ASC, o.id ASC
           LIMIT 250`
        : `SELECT o.*, c.name AS c_name, c.first_name, c.last_name, c.number AS c_number,
                  c.address AS c_address, c.city AS c_city, c.state AS c_state, c.zipcode AS c_zipcode
           FROM tbl_order o
           LEFT JOIN tbl_customer c ON o.customer_id = c.id
           WHERE o.order_type IN (${DELIVERY_ORDER_TYPES_SQL_LIST})
             AND COALESCE(o.is_delivered, '0') != '1'
             AND COALESCE(o.order_status, 1) NOT IN (4, 5, 6, 8, 9)
             AND (o.delivery_man_id IS NULL OR o.delivery_man_id = 0)
             ${targetStoreCond}
           ORDER BY COALESCE(o.delivery_date, o.ready_date, o.order_date) ASC, o.id ASC
           LIMIT 250`,
      queryParams
    );

    if (!unassignedOrders || unassignedOrders.length === 0) {
      return res.status(200).json({
        success: true,
        leg,
        assignedCount: 0,
        unmatchedCount: 0,
        assigned: [],
        unmatched: [],
        message: `All pending ${legLabel} orders are already assigned.`,
      });
    }

    const assigned = [];
    const unmatched = [];
    const staffName = scope.accessdata?.topbardata?.name || "Staff";
    const notifyDrivers =
      req.body.notify_drivers === undefined
        ? true
        : req.body.notify_drivers === true || req.body.notify_drivers === "1" || req.body.notify_drivers === "true";

    const txConn = await conn.promise().getConnection();
    try {
      await txConn.beginTransaction();
      for (const o of unassignedOrders) {
        const legRawAddr = isPickup ? o.pickup_address : o.delivery_address;
        const effAddr =
          (legRawAddr && String(legRawAddr).trim()) ||
          formatCustomerProfileAddress({
            address: o.c_address,
            city: o.c_city,
            state: o.c_state,
            zipcode: o.c_zipcode,
          });
        const resolvedZip = extractZipCodeFromAddress(effAddr, o.c_zipcode || "");
        const targetDateIso = isPickup ? extractLocalDateIso(o.pickup_date) : toLocalIsoDate(o.delivery_date);
        const match = await findBestDriverByZip({
          storeId: Number(o.store_id),
          zipcode: resolvedZip,
          targetDateIso,
          leg,
          txConn,
        });
        if (match.matched && match.driver) {
          if (isPickup) {
            await assignPickupDriverToOrder({
              orderId: o.id,
              driverId: match.driver.id,
              mode: "auto_zip",
              assignedById: scope.userId,
              txConn,
            });
          } else {
            await assignDeliveryManToOrder({
              orderId: o.id,
              deliveryManId: match.driver.id,
              mode: "auto_zip",
              assignedById: scope.userId,
              matchedZipcode: match.matchedZipcode || resolvedZip || null,
              txConn,
            });
          }
          assigned.push({
            orderId: Number(o.id),
            orderCode: o.order_id,
            zipcode: resolvedZip,
            driverId: Number(match.driver.id),
            driverName: match.driver.full_name,
            driver: match.driver,
            order: o,
            effAddr,
          });
        } else {
          unmatched.push({
            orderId: Number(o.id),
            orderCode: o.order_id,
            zipcode: resolvedZip || "",
            reason: match.reason || "No matching driver found.",
          });
        }
      }
      await txConn.commit();
    } catch (txErr) {
      await txConn.rollback().catch(() => {});
      throw txErr;
    } finally {
      txConn.release();
    }

    for (const item of assigned) {
      const autoNotifText = `${isPickup ? "Pick-up" : "Delivery"} Auto-Assigned (ZIP ${item.zipcode}): Order #${item.orderCode} added to your route.`;
      broadcastCalendarChange({
        action: "order_updated",
        order_id: item.orderId,
        order_code: item.orderCode,
        store_id: item.order.store_id,
        ...(isPickup ? { pickup_man_id: item.driverId } : { delivery_man_id: item.driverId }),
        ...(item.driver.admin_id
          ? {
              is_driver_assignment_alert: true,
              driver_admin_id: Number(item.driver.admin_id),
              driver_id: Number(item.driverId),
              assignment_leg: leg,
              notification_text: autoNotifText,
              target_url: `/order/view/${item.orderId}`,
              date: extractLocalDateIso(new Date()),
            }
          : {}),
      });
      if (item.driver.admin_id) {
        await recordDispatchNotification(
          item.orderCode,
          scope.userId,
          item.driver.admin_id,
          autoNotifText
        );
      }
      if (notifyDrivers) {
        const o = item.order;
        const customer = {
          id: o.customer_id,
          name: o.c_name,
          first_name: o.first_name,
          last_name: o.last_name,
          number: o.c_number,
          address: o.c_address,
          city: o.c_city,
          state: o.c_state,
          zipcode: o.c_zipcode,
        };
        if (isPickup) {
          const pickupDateDisplay = o.pickup_date
            ? formatPickupDateWithWindow(o.pickup_date, o.pickup_time_window)
            : "Scheduled Pick-up";
          notifyAssignedPickupDriver({
            storeId: o.store_id,
            order: o,
            driver: item.driver,
            customer,
            pickupAddress: item.effAddr,
            pickupDateDisplay,
            mode: "auto_zip",
            matchedZipcode: item.zipcode,
            triggeredBy: staffName,
            sourcePage: "pickup_assignments_auto_match",
          }).catch(() => {});
        } else {
          const deliveryDateDisplay = o.delivery_date
            ? formatDeliveryDateWithWindow(o.delivery_date, o.delivery_time_window)
            : "Scheduled Delivery";
          notifyAssignedDeliveryMan({
            storeId: o.store_id,
            order: o,
            driver: item.driver,
            customer,
            deliveryAddress: item.effAddr,
            deliveryDateDisplay,
            mode: "auto_zip",
            matchedZipcode: item.zipcode,
            triggeredBy: staffName,
            sourcePage: "delivery_assignments_auto_match",
          }).catch(() => {});
        }
      }
    }

    return res.status(200).json({
      success: true,
      leg,
      assignedCount: assigned.length,
      unmatchedCount: unmatched.length,
      assigned: assigned.map((a) => ({
        orderId: a.orderId,
        orderCode: a.orderCode,
        zipcode: a.zipcode,
        driverId: a.driverId,
        driverName: a.driverName,
      })),
      unmatched,
      message:
        assigned.length > 0
          ? `Auto-assigned ${assigned.length} ${legLabel} order${assigned.length === 1 ? "" : "s"} by zip code${unmatched.length ? ` (${unmatched.length} unmatched)` : ""}.`
          : `No unassigned ${legLabel} orders matched an active available driver (${unmatched.length} unmatched).`,
    });
  } catch (error) {
    console.error("POST /delivery-men/assign/auto-match error:", error);
    return res.status(500).json({ success: false, message: "Batch auto-assignment failed." });
  }
});

// ==========================================
// 4. CREATE PAGE (GET /delivery-men/create)
// ==========================================
router.get("/create", auth, async (req, res) => {
  try {
    const scope = await resolveDeliveryMenScope(req, "write");
    if (!scope.authorized) {
      req.flash("error", scope.message || "You do not have permission to add delivery men.");
      return res.redirect("/delivery-men");
    }

    const stores = await loadActiveStores();
    const defaultStoreId = scope.scopedStoreId || (stores[0] ? Number(stores[0].id) : 0);

    return res.render("delivery_man_form", {
      mode: "create",
      driver: {
        store_id: defaultStoreId,
        vehicle_type: "Van",
        availability_status: "available",
        status: 1,
        joining_date_iso: formatSqlDateIso(new Date()),
        driving_license_expiry_iso: "",
      },
      accessdata: scope.accessdata,
      isMaster: scope.isMaster,
      isMultiBranch: scope.isMultiBranch,
      scopedStoreId: scope.scopedStoreId,
      stores,
      vehicleTypes: VEHICLE_TYPES,
      availabilityStatuses: AVAILABILITY_STATUSES,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("GET /delivery-men/create error:", error);
    req.flash("error", "Error loading Add Delivery Man page.");
    return res.redirect("/delivery-men");
  }
});

// ==========================================
// 5. CREATE SUBMIT (POST /delivery-men/create)
// ==========================================
router.post("/create", auth, handleDriverUpload, async (req, res) => {
  const isJson = wantsJsonResponse(req);
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      cleanupUploadedFiles(req.files);
      if (isJson) return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
      req.flash("error", "Database writes are disabled in demo mode.");
      return res.redirect("/delivery-men");
    }

    const scope = await resolveDeliveryMenScope(req, "write");
    if (!scope.authorized) {
      cleanupUploadedFiles(req.files);
      if (isJson) return res.status(403).json({ success: false, message: scope.message });
      req.flash("error", scope.message);
      return res.redirect("/delivery-men");
    }

    const validation = validateDeliveryManPayload(req.body, { isCreate: true });
    if (!validation.valid) {
      cleanupUploadedFiles(req.files);
      if (isJson) return res.status(400).json({ success: false, message: validation.message });
      req.flash("error", validation.message);
      return res.redirect("/delivery-men/create");
    }
    const data = validation.data;

    // Resolve store_id strictly within scope
    let targetStoreId = scope.scopedStoreId || 0;
    if (scope.isMultiBranch) {
      targetStoreId = parseInt(req.body.store_id, 10) || 0;
      if (targetStoreId <= 0) {
        cleanupUploadedFiles(req.files);
        const msg = "Please select an assigned store for this delivery man.";
        if (isJson) return res.status(400).json({ success: false, message: msg });
        req.flash("error", msg);
        return res.redirect("/delivery-men/create");
      }
      const stRows = await mySqlQury("SELECT id FROM tbl_store WHERE id = ? AND delete_flage = 0 LIMIT 1", [targetStoreId]);
      if (!stRows || stRows.length === 0) {
        cleanupUploadedFiles(req.files);
        const msg = "Selected store was not found.";
        if (isJson) return res.status(400).json({ success: false, message: msg });
        req.flash("error", msg);
        return res.redirect("/delivery-men/create");
      }
    }

    const conflict = await checkDeliveryManConflicts({
      username: data.username,
      mobile_number: data.mobile_number,
      id_card_number: data.id_card_number,
      driving_license_number: data.driving_license_number,
    });
    if (conflict.conflict) {
      cleanupUploadedFiles(req.files);
      if (isJson) return res.status(409).json({ success: false, field: conflict.field, message: conflict.message });
      req.flash("error", conflict.message);
      return res.redirect("/delivery-men/create");
    }

    const profile_photo = getUploadedFilename(req.files, "profile_photo");
    const id_card_image = getUploadedFilename(req.files, "id_card_image");
    const driving_license_image = getUploadedFilename(req.files, "driving_license_image");
    const hashedPassword = bcrypt.hashSync(data.password, 10);

    const txConn = await conn.promise().getConnection();
    let insertedId = 0;
    let linkedAdminId = null;
    try {
      await txConn.beginTransaction();

      // Option A: Create synchronized tbl_admin + tbl_staff_roll (Route Driver / Dispatcher role)
      const linked = await createLinkedDriverAdminAccount(
        txConn,
        { ...data, store_id: targetStoreId, profile_photo },
        hashedPassword
      );
      linkedAdminId = linked.adminId;

      const [insRes] = await txConn.query(
        `INSERT INTO tbl_delivery_men
          (store_id, admin_id, full_name, id_card_number, driving_license_number, driving_license_expiry,
           mobile_number, whatsapp_number, email, address, city, state, zipcode, service_zipcodes,
           username, password, vehicle_type, vehicle_number, vehicle_model, joining_date,
           availability_status, emergency_contact_name, emergency_contact_phone, notes,
           profile_photo, id_card_image, driving_license_image, status, delet_flage, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [
          targetStoreId,
          linkedAdminId,
          data.full_name,
          data.id_card_number,
          data.driving_license_number,
          data.driving_license_expiry,
          data.mobile_number,
          data.whatsapp_number,
          data.email,
          data.address,
          data.city,
          data.state,
          data.zipcode,
          data.service_zipcodes,
          data.username,
          hashedPassword,
          data.vehicle_type,
          data.vehicle_number,
          data.vehicle_model,
          data.joining_date,
          data.availability_status,
          data.emergency_contact_name,
          data.emergency_contact_phone,
          data.notes,
          profile_photo,
          id_card_image,
          driving_license_image,
          data.status,
          scope.userId || null,
        ]
      );
      insertedId = insRes.insertId;
      await txConn.commit();
    } catch (txErr) {
      await txConn.rollback().catch(() => {});
      cleanupUploadedFiles(req.files);
      throw txErr;
    } finally {
      txConn.release();
    }

    if (isJson) {
      return res.status(200).json({
        success: true,
        id: insertedId,
        adminId: linkedAdminId,
        message: `Delivery man '${data.full_name}' added successfully.`,
      });
    }
    req.flash("success", `Delivery man '${data.full_name}' added successfully!`);
    return res.redirect("/delivery-men");
  } catch (error) {
    console.error("POST /delivery-men/create error:", error);
    cleanupUploadedFiles(req.files);
    if (isJson) {
      return res.status(500).json({ success: false, message: "Server error saving delivery man." });
    }
    req.flash("error", "Server error saving delivery man.");
    return res.redirect("/delivery-men/create");
  }
});

// ==========================================
// 6. EDIT PAGE (GET /delivery-men/:id/edit)
// ==========================================
router.get("/:id/edit", auth, async (req, res) => {
  try {
    const scope = await resolveDeliveryMenScope(req, "edit");
    if (!scope.authorized) {
      req.flash("error", scope.message || "You do not have permission to edit delivery men.");
      return res.redirect("/delivery-men");
    }

    const loaded = await loadScopedDriver(req.params.id, scope);
    if (loaded.error) {
      req.flash("error", loaded.message);
      return res.redirect("/delivery-men");
    }

    const stores = await loadActiveStores();
    const driver = {
      ...loaded.driver,
      password: "",
      joining_date_iso: formatSqlDateIso(loaded.driver.joining_date),
      driving_license_expiry_iso: formatSqlDateIso(loaded.driver.driving_license_expiry),
    };

    return res.render("delivery_man_form", {
      mode: "edit",
      driver,
      accessdata: scope.accessdata,
      isMaster: scope.isMaster,
      isMultiBranch: scope.isMultiBranch,
      scopedStoreId: scope.scopedStoreId,
      stores,
      vehicleTypes: VEHICLE_TYPES,
      availabilityStatuses: AVAILABILITY_STATUSES,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("GET /delivery-men/:id/edit error:", error);
    req.flash("error", "Error loading Edit Delivery Man page.");
    return res.redirect("/delivery-men");
  }
});

// ==========================================
// 7. EDIT SUBMIT (POST /delivery-men/:id/edit)
// ==========================================
router.post("/:id/edit", auth, handleDriverUpload, async (req, res) => {
  const isJson = wantsJsonResponse(req);
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      cleanupUploadedFiles(req.files);
      if (isJson) return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
      req.flash("error", "Database writes are disabled in demo mode.");
      return res.redirect("/delivery-men");
    }

    const scope = await resolveDeliveryMenScope(req, "edit");
    if (!scope.authorized) {
      cleanupUploadedFiles(req.files);
      if (isJson) return res.status(403).json({ success: false, message: scope.message });
      req.flash("error", scope.message);
      return res.redirect("/delivery-men");
    }

    const loaded = await loadScopedDriver(req.params.id, scope);
    if (loaded.error) {
      cleanupUploadedFiles(req.files);
      if (isJson) return res.status(loaded.error).json({ success: false, message: loaded.message });
      req.flash("error", loaded.message);
      return res.redirect("/delivery-men");
    }
    const existing = loaded.driver;

    const validation = validateDeliveryManPayload(req.body, { isCreate: false });
    if (!validation.valid) {
      cleanupUploadedFiles(req.files);
      if (isJson) return res.status(400).json({ success: false, message: validation.message });
      req.flash("error", validation.message);
      return res.redirect(`/delivery-men/${existing.id}/edit`);
    }
    const data = validation.data;

    let targetStoreId = Number(existing.store_id) || 0;
    if (scope.isMultiBranch && req.body.store_id) {
      const parsedStore = parseInt(req.body.store_id, 10) || 0;
      if (parsedStore > 0) {
        const stRows = await mySqlQury("SELECT id FROM tbl_store WHERE id = ? AND delete_flage = 0 LIMIT 1", [parsedStore]);
        if (!stRows || stRows.length === 0) {
          cleanupUploadedFiles(req.files);
          const msg = "Selected store was not found.";
          if (isJson) return res.status(400).json({ success: false, message: msg });
          req.flash("error", msg);
          return res.redirect(`/delivery-men/${existing.id}/edit`);
        }
        targetStoreId = parsedStore;
      }
    }

    const conflict = await checkDeliveryManConflicts({
      mobile_number: data.mobile_number,
      id_card_number: data.id_card_number,
      driving_license_number: data.driving_license_number,
      excludeId: existing.id,
      excludeAdminId: existing.admin_id,
    });
    if (conflict.conflict) {
      cleanupUploadedFiles(req.files);
      if (isJson) return res.status(409).json({ success: false, field: conflict.field, message: conflict.message });
      req.flash("error", conflict.message);
      return res.redirect(`/delivery-men/${existing.id}/edit`);
    }

    const newProfilePhoto = getUploadedFilename(req.files, "profile_photo");
    const newIdCardImage = getUploadedFilename(req.files, "id_card_image");
    const newLicenseImage = getUploadedFilename(req.files, "driving_license_image");

    const finalProfilePhoto =
      newProfilePhoto || (String(req.body.remove_profile_photo || "") === "1" ? null : existing.profile_photo);
    const finalIdCardImage =
      newIdCardImage || (String(req.body.remove_id_card_image || "") === "1" ? null : existing.id_card_image);
    const finalLicenseImage =
      newLicenseImage || (String(req.body.remove_driving_license_image || "") === "1" ? null : existing.driving_license_image);

    const newHashedPassword = data.password ? bcrypt.hashSync(data.password, 10) : null;

    const txConn = await conn.promise().getConnection();
    try {
      await txConn.beginTransaction();

      const updateFields = [
        "store_id = ?",
        "full_name = ?",
        "id_card_number = ?",
        "driving_license_number = ?",
        "driving_license_expiry = ?",
        "mobile_number = ?",
        "whatsapp_number = ?",
        "email = ?",
        "address = ?",
        "city = ?",
        "state = ?",
        "zipcode = ?",
        "service_zipcodes = ?",
        "vehicle_type = ?",
        "vehicle_number = ?",
        "vehicle_model = ?",
        "joining_date = ?",
        "availability_status = ?",
        "emergency_contact_name = ?",
        "emergency_contact_phone = ?",
        "notes = ?",
        "profile_photo = ?",
        "id_card_image = ?",
        "driving_license_image = ?",
        "status = ?",
      ];
      const updateParams = [
        targetStoreId,
        data.full_name,
        data.id_card_number,
        data.driving_license_number,
        data.driving_license_expiry,
        data.mobile_number,
        data.whatsapp_number,
        data.email,
        data.address,
        data.city,
        data.state,
        data.zipcode,
        data.service_zipcodes,
        data.vehicle_type,
        data.vehicle_number,
        data.vehicle_model,
        data.joining_date,
        data.availability_status,
        data.emergency_contact_name,
        data.emergency_contact_phone,
        data.notes,
        finalProfilePhoto,
        finalIdCardImage,
        finalLicenseImage,
        data.status,
      ];

      if (newHashedPassword) {
        updateFields.push("password = ?");
        updateParams.push(newHashedPassword);
      }
      updateParams.push(existing.id);

      await txConn.query(
        `UPDATE tbl_delivery_men SET ${updateFields.join(", ")} WHERE id = ? AND delet_flage = 0`,
        updateParams
      );

      // Synchronize linked tbl_admin login account (username stays immutable)
      if (existing.admin_id && Number(existing.admin_id) > 0) {
        const adminSets = ["name = ?", "number = ?", "email = ?", "store_ID = ?", "approved = ?", "img = ?"];
        const adminParams = [
          data.full_name,
          data.mobile_number,
          data.email || "",
          String(targetStoreId),
          Number(data.status) === 1 ? 1 : 0,
          finalProfilePhoto || "",
        ];
        if (newHashedPassword) {
          adminSets.push("password = ?");
          adminParams.push(newHashedPassword);
        }
        adminParams.push(Number(existing.admin_id));
        await txConn.query(
          `UPDATE tbl_admin SET ${adminSets.join(", ")} WHERE id = ? AND delet_flage = 0`,
          adminParams
        );
      }

      await txConn.commit();
    } catch (txErr) {
      await txConn.rollback().catch(() => {});
      cleanupUploadedFiles(req.files);
      throw txErr;
    } finally {
      txConn.release();
    }

    if (isJson) {
      return res.status(200).json({
        success: true,
        id: existing.id,
        message: `Delivery man '${data.full_name}' updated successfully.`,
      });
    }
    req.flash("success", `Delivery man '${data.full_name}' updated successfully!`);
    return res.redirect("/delivery-men");
  } catch (error) {
    console.error("POST /delivery-men/:id/edit error:", error);
    cleanupUploadedFiles(req.files);
    if (isJson) {
      return res.status(500).json({ success: false, message: "Server error updating delivery man." });
    }
    req.flash("error", "Server error updating delivery man.");
    return res.redirect("/delivery-men");
  }
});

// ==========================================
// 8. COMPLETE DETAILS JSON (GET /delivery-men/:id/detail)
// ==========================================
router.get("/:id/detail", auth, async (req, res) => {
  try {
    const scope = await resolveDeliveryMenScope(req, "read");
    if (!scope.authorized) {
      return res.status(403).json({ success: false, message: scope.message });
    }

    const loaded = await loadScopedDriver(req.params.id, scope);
    if (loaded.error) {
      return res.status(loaded.error).json({ success: false, message: loaded.message });
    }

    const d = loaded.driver;
    const { password, ...safeDriver } = d;
    const fullAddress = formatDriverAddress(d);
    const mapsUrl = buildGoogleMapsDirectionsUrl(fullAddress);
    const waSourcePhone = d.whatsapp_number || d.mobile_number || "";
    const waDigits = formatWhatsAppNumber(waSourcePhone, "1");
    const waUrl = waDigits ? buildWhatsAppSendUrl(waDigits, `Hello ${d.full_name},`) : "";

    return res.status(200).json({
      success: true,
      driver: {
        ...safeDriver,
        fullAddress,
        googleMapsUrl: mapsUrl,
        whatsappUrl: waUrl,
        joiningDateFormatted: formatHumanDate(d.joining_date),
        createdAtFormatted: formatHumanDate(d.created_at),
        licenseMeta: getLicenseExpiryMeta(d.driving_license_expiry),
        availabilityMeta: getAvailabilityMeta(d.availability_status),
        serviceZipList: String(d.service_zipcodes || "")
          .split(",")
          .map((z) => z.trim())
          .filter(Boolean),
        profilePhotoUrl: d.profile_photo ? `/uploads/${d.profile_photo}` : "",
        idCardImageUrl: d.id_card_image ? `/uploads/${d.id_card_image}` : "",
        drivingLicenseImageUrl: d.driving_license_image ? `/uploads/${d.driving_license_image}` : "",
        canEdit: scope.canEdit,
      },
    });
  } catch (error) {
    console.error("GET /delivery-men/:id/detail error:", error);
    return res.status(500).json({ success: false, message: "Failed to load delivery man details." });
  }
});

// ==========================================
// 9. RESET PASSWORD (POST /delivery-men/:id/reset-password)
// ==========================================
router.post("/:id/reset-password", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
    }
    const scope = await resolveDeliveryMenScope(req, "edit");
    if (!scope.authorized) {
      return res.status(403).json({ success: false, message: scope.message });
    }

    const loaded = await loadScopedDriver(req.params.id, scope);
    if (loaded.error) {
      return res.status(loaded.error).json({ success: false, message: loaded.message });
    }
    const existing = loaded.driver;

    const newPass = req.body.password !== undefined && req.body.password !== null ? String(req.body.password) : "";
    const confirmPass =
      req.body.confirm_password !== undefined && req.body.confirm_password !== null
        ? String(req.body.confirm_password)
        : "";

    if (!newPass || newPass.length < 6) {
      return res.status(400).json({ success: false, message: "New password must be at least 6 characters." });
    }
    if (confirmPass && newPass !== confirmPass) {
      return res.status(400).json({ success: false, message: "New password and confirmation do not match." });
    }

    const hashedPassword = bcrypt.hashSync(newPass, 10);
    const txConn = await conn.promise().getConnection();
    try {
      await txConn.beginTransaction();
      await txConn.query("UPDATE tbl_delivery_men SET password = ? WHERE id = ? AND delet_flage = 0", [
        hashedPassword,
        existing.id,
      ]);
      if (existing.admin_id && Number(existing.admin_id) > 0) {
        await txConn.query("UPDATE tbl_admin SET password = ? WHERE id = ? AND delet_flage = 0", [
          hashedPassword,
          Number(existing.admin_id),
        ]);
      }
      await txConn.commit();
    } catch (txErr) {
      await txConn.rollback().catch(() => {});
      throw txErr;
    } finally {
      txConn.release();
    }

    return res.status(200).json({
      success: true,
      message: `Password updated for '${existing.full_name}' (username '@${existing.username}' unchanged).`,
    });
  } catch (error) {
    console.error("POST /delivery-men/:id/reset-password error:", error);
    return res.status(500).json({ success: false, message: "Failed to reset delivery man password." });
  }
});

// ==========================================
// 10. INLINE STATUS TOGGLE (POST /delivery-men/:id/toggle-status)
// ==========================================
router.post("/:id/toggle-status", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
    }
    const scope = await resolveDeliveryMenScope(req, "edit");
    if (!scope.authorized) {
      return res.status(403).json({ success: false, message: scope.message });
    }

    const loaded = await loadScopedDriver(req.params.id, scope);
    if (loaded.error) {
      return res.status(loaded.error).json({ success: false, message: loaded.message });
    }
    const existing = loaded.driver;

    const raw = req.body.status;
    const nextStatus = raw === "active" || raw === "1" || raw === 1 || raw === true ? 1 : 0;

    const txConn = await conn.promise().getConnection();
    try {
      await txConn.beginTransaction();
      await txConn.query("UPDATE tbl_delivery_men SET status = ? WHERE id = ? AND delet_flage = 0", [
        nextStatus,
        existing.id,
      ]);
      if (existing.admin_id && Number(existing.admin_id) > 0) {
        await txConn.query("UPDATE tbl_admin SET approved = ? WHERE id = ? AND delet_flage = 0", [
          nextStatus,
          Number(existing.admin_id),
        ]);
      }
      await txConn.commit();
    } catch (txErr) {
      await txConn.rollback().catch(() => {});
      throw txErr;
    } finally {
      txConn.release();
    }

    return res.status(200).json({
      success: true,
      status: nextStatus,
      message: `Delivery man '${existing.full_name}' marked as ${nextStatus === 1 ? "Active" : "Inactive"}.`,
    });
  } catch (error) {
    console.error("POST /delivery-men/:id/toggle-status error:", error);
    return res.status(500).json({ success: false, message: "Failed to update status." });
  }
});

// ==========================================
// 11. SOFT DELETE (POST /delivery-men/:id/delete)
// ==========================================
router.post("/:id/delete", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
    }
    const scope = await resolveDeliveryMenScope(req, "delete");
    if (!scope.authorized) {
      return res.status(403).json({ success: false, message: scope.message });
    }

    const loaded = await loadScopedDriver(req.params.id, scope);
    if (loaded.error) {
      return res.status(loaded.error).json({ success: false, message: loaded.message });
    }
    const existing = loaded.driver;

    const txConn = await conn.promise().getConnection();
    try {
      await txConn.beginTransaction();
      await txConn.query("UPDATE tbl_delivery_men SET delet_flage = 1, status = 0 WHERE id = ?", [existing.id]);
      if (existing.admin_id && Number(existing.admin_id) > 0) {
        await txConn.query("UPDATE tbl_admin SET delet_flage = 1, approved = 0 WHERE id = ? AND id != 1", [
          Number(existing.admin_id),
        ]);
      }
      await txConn.commit();
    } catch (txErr) {
      await txConn.rollback().catch(() => {});
      throw txErr;
    } finally {
      txConn.release();
    }

    return res.status(200).json({
      success: true,
      message: `Delivery man '${existing.full_name}' has been removed.`,
    });
  } catch (error) {
    console.error("POST /delivery-men/:id/delete error:", error);
    return res.status(500).json({ success: false, message: "Failed to delete delivery man." });
  }
});

module.exports = router;
