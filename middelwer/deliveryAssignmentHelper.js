const { conn, mySqlQury } = require("./db");
const access = require("./access");
const {
  ensureDeliveryMenSchema,
  getAvailabilityMeta,
  formatSqlDateIso,
} = require("./deliveryMenHelper");
const { ensureDeliveryRequestsSchema } = require("./deliveryRequestHelper");

let deliveryAssignmentSchemaVerified = false;

/**
 * Cached idempotent runtime guard ensuring delivery assignment columns & indexes exist
 * on `tbl_order` and `tbl_delivery_requests`.
 */
async function ensureDeliveryAssignmentSchema() {
  if (deliveryAssignmentSchemaVerified) return;
  try {
    await ensureDeliveryMenSchema();
    await ensureDeliveryRequestsSchema();
    const promiseConn = conn.promise();

    const [orderCols] = await promiseConn.query("SHOW COLUMNS FROM tbl_order");
    const orderColSet = new Set((orderCols || []).map((c) => c.Field));
    if (!orderColSet.has("delivery_man_id")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN delivery_man_id INT NULL DEFAULT NULL");
    }
    if (!orderColSet.has("delivery_assigned_at")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN delivery_assigned_at DATETIME NULL DEFAULT NULL");
    }
    if (!orderColSet.has("delivery_assigned_by")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN delivery_assigned_by INT NULL DEFAULT NULL");
    }
    if (!orderColSet.has("delivery_assignment_mode")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN delivery_assignment_mode VARCHAR(20) NULL DEFAULT NULL");
    }
    if (!orderColSet.has("pickup_man_id")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN pickup_man_id INT NULL DEFAULT NULL");
    }
    if (!orderColSet.has("pickup_assigned_at")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN pickup_assigned_at DATETIME NULL DEFAULT NULL");
    }
    if (!orderColSet.has("pickup_assigned_by")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN pickup_assigned_by INT NULL DEFAULT NULL");
    }
    if (!orderColSet.has("pickup_assignment_mode")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN pickup_assignment_mode VARCHAR(20) NULL DEFAULT NULL");
    }
    if (!orderColSet.has("pickup_task_status")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN pickup_task_status VARCHAR(30) NULL DEFAULT NULL");
    }
    if (!orderColSet.has("pickup_accepted_at")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN pickup_accepted_at DATETIME NULL DEFAULT NULL");
    }
    if (!orderColSet.has("pickup_arrived_at")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN pickup_arrived_at DATETIME NULL DEFAULT NULL");
    }
    if (!orderColSet.has("pickup_bag_count")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN pickup_bag_count INT NULL DEFAULT NULL");
    }
    if (!orderColSet.has("pickup_issue_reason")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN pickup_issue_reason VARCHAR(60) NULL DEFAULT NULL");
    }
    if (!orderColSet.has("pickup_issue_note")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN pickup_issue_note VARCHAR(500) NULL DEFAULT NULL");
    }
    if (!orderColSet.has("pickup_issue_reported_at")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN pickup_issue_reported_at DATETIME NULL DEFAULT NULL");
    }
    if (!orderColSet.has("dispatcher_direction")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN dispatcher_direction VARCHAR(500) NULL DEFAULT NULL");
    }
    if (!orderColSet.has("dispatcher_direction_action")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN dispatcher_direction_action VARCHAR(40) NULL DEFAULT NULL");
    }
    if (!orderColSet.has("dispatcher_direction_by")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN dispatcher_direction_by INT NULL DEFAULT NULL");
    }
    if (!orderColSet.has("dispatcher_direction_at")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN dispatcher_direction_at DATETIME NULL DEFAULT NULL");
    }

    const [orderIdx] = await promiseConn.query(
      "SHOW INDEX FROM tbl_order WHERE Key_name = 'idx_order_delivery_man'"
    );
    if (!orderIdx || orderIdx.length === 0) {
      await promiseConn.query(
        "ALTER TABLE tbl_order ADD INDEX idx_order_delivery_man (store_id, delivery_man_id, is_delivered, delivery_date)"
      );
    }

    const [pickupIdx] = await promiseConn.query(
      "SHOW INDEX FROM tbl_order WHERE Key_name = 'idx_order_pickup_man'"
    );
    if (!pickupIdx || pickupIdx.length === 0) {
      await promiseConn.query(
        "ALTER TABLE tbl_order ADD INDEX idx_order_pickup_man (store_id, pickup_man_id, is_picked_up, pickup_date)"
      );
    }

    const [pickupTaskIdx] = await promiseConn.query(
      "SHOW INDEX FROM tbl_order WHERE Key_name = 'idx_order_pickup_task_status'"
    );
    if (!pickupTaskIdx || pickupTaskIdx.length === 0) {
      await promiseConn.query(
        "ALTER TABLE tbl_order ADD INDEX idx_order_pickup_task_status (store_id, pickup_task_status, pickup_man_id)"
      );
    }

    await promiseConn.query(`
      CREATE TABLE IF NOT EXISTS tbl_pickup_dispatch_comms (
        id INT AUTO_INCREMENT PRIMARY KEY,
        order_id INT NOT NULL,
        store_id INT NOT NULL DEFAULT 0,
        driver_id INT NULL DEFAULT NULL,
        sender_role VARCHAR(20) NOT NULL,
        sender_admin_id INT NULL DEFAULT NULL,
        sender_name VARCHAR(120) NULL DEFAULT NULL,
        event_type VARCHAR(40) NOT NULL,
        reason_code VARCHAR(60) NULL DEFAULT NULL,
        action_code VARCHAR(40) NULL DEFAULT NULL,
        message VARCHAR(500) NULL DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_pdc_order (order_id, id),
        INDEX idx_pdc_store_event (store_id, event_type, created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    const [reqCols] = await promiseConn.query("SHOW COLUMNS FROM tbl_delivery_requests");
    const reqColSet = new Set((reqCols || []).map((c) => c.Field));
    if (!reqColSet.has("assigned_delivery_man_id")) {
      await promiseConn.query(
        "ALTER TABLE tbl_delivery_requests ADD COLUMN assigned_delivery_man_id INT NULL DEFAULT NULL"
      );
    }
    if (!reqColSet.has("assignment_mode")) {
      await promiseConn.query(
        "ALTER TABLE tbl_delivery_requests ADD COLUMN assignment_mode VARCHAR(20) NULL DEFAULT NULL"
      );
    }
    if (!reqColSet.has("matched_zipcode")) {
      await promiseConn.query(
        "ALTER TABLE tbl_delivery_requests ADD COLUMN matched_zipcode VARCHAR(20) NULL DEFAULT NULL"
      );
    }

    const [reqIdx] = await promiseConn.query(
      "SHOW INDEX FROM tbl_delivery_requests WHERE Key_name = 'idx_deliv_req_driver'"
    );
    if (!reqIdx || reqIdx.length === 0) {
      await promiseConn.query(
        "ALTER TABLE tbl_delivery_requests ADD INDEX idx_deliv_req_driver (assigned_delivery_man_id, status)"
      );
    }

    deliveryAssignmentSchemaVerified = true;
  } catch (err) {
    console.error("Warning: ensureDeliveryAssignmentSchema failed:", err.message);
  }
}

/**
 * Normalizes a postal/zip code for comparison:
 * trims, uppercases, strips whitespace and hyphens.
 */
function normalizeZipCode(raw) {
  if (raw === undefined || raw === null) return "";
  return String(raw)
    .trim()
    .toUpperCase()
    .replace(/[\s\-]+/g, "");
}

/**
 * Checks whether two raw or normalized zip codes match.
 * Handles exact match + US ZIP+4 (10301-1234 matches 10301).
 */
function zipCodesMatch(zipA, zipB) {
  const a = normalizeZipCode(zipA);
  const b = normalizeZipCode(zipB);
  if (!a || !b) return false;
  if (a === b) return true;
  if (/^\d{9}$/.test(a) && /^\d{5}$/.test(b)) return a.slice(0, 5) === b;
  if (/^\d{5}$/.test(a) && /^\d{9}$/.test(b)) return a === b.slice(0, 5);
  return false;
}

/**
 * Extracts a postal/zip code from a formatted delivery address string, falling back
 * to the customer's stored `zipcode` column when not present at the end of the address.
 * Avoids grabbing leading street house numbers.
 */
function extractZipCodeFromAddress(addressText, fallbackCustomerZip = "") {
  const cleanAddr = String(addressText || "").trim();
  const cleanFallback = String(fallbackCustomerZip || "").trim();

  if (cleanAddr) {
    // 1. US ZIP or ZIP+4 near end (optionally followed by USA / United States)
    const usMatch = cleanAddr.match(
      /(?:[,\s]+[A-Z]{2}[,\s]+|[,\s]+)(\d{5}(?:-\d{4})?)\s*(?:,\s*(?:USA?|United\s+States))?\.?$/i
    );
    if (usMatch && usMatch[1]) {
      return usMatch[1].trim();
    }

    // 2. Canadian postal code (e.g., M5H 1J8 or M5H1J8) near end
    const caMatch = cleanAddr.match(
      /(?:[,\s]+)([A-Z]\d[A-Z][\s-]?\d[A-Z]\d)\s*(?:,\s*Canada)?\.?$/i
    );
    if (caMatch && caMatch[1]) {
      return caMatch[1].trim().toUpperCase();
    }

    // 3. UK postcode near end
    const ukMatch = cleanAddr.match(
      /(?:[,\s]+)([A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2})\s*(?:,\s*(?:UK|United\s+Kingdom))?\.?$/i
    );
    if (ukMatch && ukMatch[1]) {
      return ukMatch[1].trim().toUpperCase();
    }

    // 4. Generic 5-6 digit postal code explicitly after a comma at the end
    const commaZip = cleanAddr.match(/,\s*(\d{5,6})\s*$/);
    if (commaZip && commaZip[1]) {
      return commaZip[1].trim();
    }
  }

  return cleanFallback;
}

/**
 * Parses a driver's service_zipcodes CSV string into an array of raw zip tokens.
 */
function parseDriverServiceZipcodes(raw) {
  return String(raw || "")
    .split(/[\s,;]+/)
    .map((z) => z.trim())
    .filter(Boolean);
}

/**
 * Evaluates whether a customer's ZIP code is covered by a store's `zipcode` or `service_zipcodes`.
 */
function evaluateStoreServiceZip(storeObj, customerZip) {
  const cleanCustZip = String(customerZip || "").trim();
  const storeZip = storeObj && storeObj.zipcode ? String(storeObj.zipcode).trim() : "";
  const serviceZips = parseDriverServiceZipcodes(storeObj ? storeObj.service_zipcodes : "");
  const allStoreZips = Array.from(new Set([storeZip, ...serviceZips].filter(Boolean)));
  const configured = serviceZips.length > 0 || Boolean(storeZip);

  if (!cleanCustZip) {
    return {
      configured,
      covered: false,
      matchedVia: null,
      storeZip,
      serviceZips: allStoreZips,
      message: "Customer address has no ZIP code on file.",
    };
  }
  if (!configured) {
    return {
      configured: false,
      covered: true,
      matchedVia: "unrestricted",
      storeZip: "",
      serviceZips: [],
      message: "Store service ZIP codes are not restricted.",
    };
  }
  if (storeZip && zipCodesMatch(storeZip, cleanCustZip)) {
    return {
      configured: true,
      covered: true,
      matchedVia: "store_primary",
      storeZip,
      serviceZips: allStoreZips,
      message: `ZIP ${cleanCustZip} is verified in store's primary service area.`,
    };
  }
  for (const sz of serviceZips) {
    if (zipCodesMatch(sz, cleanCustZip)) {
      return {
        configured: true,
        covered: true,
        matchedVia: "store_service_area",
        storeZip,
        serviceZips: allStoreZips,
        message: `ZIP ${cleanCustZip} is verified in store's service coverage area.`,
      };
    }
  }
  return {
    configured: true,
    covered: false,
    matchedVia: null,
    storeZip,
    serviceZips: allStoreZips,
    message: `ZIP ${cleanCustZip} is outside this store's configured service ZIP codes (${allStoreZips.slice(0, 6).join(", ")}${allStoreZips.length > 6 ? "…" : ""}).`,
  };
}

const PICKUP_ISSUE_REASONS = {
  customer_not_home: "Customer Not Available / Not Home",
  no_bag_found: "No Laundry Bag Found",
  access_issue: "Gate / Building Access Denied",
  wrong_address: "Wrong or Incomplete Address",
  other: "Other On-Site Issue",
};

const DISPATCHER_DIRECTION_ACTIONS = {
  wait: "Wait at Location",
  call_customer: "Contacting Customer — Stand By",
  reschedule: "Reschedule Pick-up",
  reassign: "Reassign to Another Driver",
  leave_notice_skip: "Leave Notice & Skip Stop",
  custom: "Follow Dispatcher Instruction",
};

function getPickupIssueReasonLabel(code) {
  const k = String(code || "").trim().toLowerCase();
  return PICKUP_ISSUE_REASONS[k] || (code ? String(code) : "On-Site Issue");
}

function getDispatcherActionLabel(code) {
  const k = String(code || "").trim().toLowerCase();
  return DISPATCHER_DIRECTION_ACTIONS[k] || (code ? String(code) : "Dispatcher Direction");
}

function normalizePickupTaskStatus(rawStatus, { hasDriver = false, isPickedUp = false } = {}) {
  if (isPickedUp) return "completed";
  const clean = String(rawStatus || "").trim().toLowerCase();
  if (["assigned", "accepted", "arrived", "completed", "issue_reported", "skipped"].includes(clean)) {
    return clean;
  }
  return hasDriver ? "assigned" : null;
}

function getPickupTaskStatusMeta(rawStatus, { hasDriver = false, isPickedUp = false } = {}) {
  const status = normalizePickupTaskStatus(rawStatus, { hasDriver, isPickedUp });
  switch (status) {
    case "assigned":
      return { status, label: "Awaiting Driver Acceptance", shortLabel: "Awaiting Accept", badgeClass: "bg-warning-subtle text-warning border border-warning-subtle", icon: "fa-hourglass-half" };
    case "accepted":
      return { status, label: "Task Accepted by Driver", shortLabel: "Task Accepted", badgeClass: "bg-info-subtle text-info border border-info-subtle", icon: "fa-thumbs-up" };
    case "arrived":
      return { status, label: "Driver Arrived at Location", shortLabel: "Arrived", badgeClass: "bg-primary-subtle text-primary border border-primary-subtle", icon: "fa-map-marker-alt" };
    case "issue_reported":
      return { status, label: "Action Needed — Driver Request", shortLabel: "Action Needed", badgeClass: "bg-danger-subtle text-danger border border-danger-subtle", icon: "fa-exclamation-triangle" };
    case "skipped":
      return { status, label: "Attempt Skipped / Notice Left", shortLabel: "Skipped", badgeClass: "bg-secondary-subtle text-secondary border border-secondary-subtle", icon: "fa-forward" };
    case "completed":
      return { status, label: "Job Completed (Bag Collected)", shortLabel: "Completed", badgeClass: "bg-success-subtle text-success border border-success-subtle", icon: "fa-check-double" };
    default:
      return { status: null, label: "Unassigned", shortLabel: "Unassigned", badgeClass: "bg-secondary-subtle text-secondary border", icon: "fa-user-clock" };
  }
}

async function recordPickupDispatchComm({
  orderId,
  storeId = 0,
  driverId = null,
  senderRole = "driver",
  senderAdminId = null,
  senderName = "",
  eventType = "comm_request",
  reasonCode = null,
  actionCode = null,
  message = "",
  txConn = null,
}) {
  await ensureDeliveryAssignmentSchema();
  const cleanOrderId = parseInt(orderId, 10) || 0;
  if (cleanOrderId <= 0) return null;
  const cleanMsg = String(message || "").trim().slice(0, 500) || null;
  const res = await queryRunner(
    txConn,
    `INSERT INTO tbl_pickup_dispatch_comms
       (order_id, store_id, driver_id, sender_role, sender_admin_id, sender_name, event_type, reason_code, action_code, message)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      cleanOrderId,
      parseInt(storeId, 10) || 0,
      driverId ? parseInt(driverId, 10) || null : null,
      String(senderRole || "driver").slice(0, 20),
      senderAdminId ? parseInt(senderAdminId, 10) || null : null,
      String(senderName || "").trim().slice(0, 120) || null,
      String(eventType || "comm_request").slice(0, 40),
      reasonCode ? String(reasonCode).trim().slice(0, 60) : null,
      actionCode ? String(actionCode).trim().slice(0, 40) : null,
      cleanMsg,
    ]
  );
  return res && res.insertId ? Number(res.insertId) : null;
}

async function getOrderPickupDispatchComms(orderId, limit = 50) {
  await ensureDeliveryAssignmentSchema();
  const cleanOrderId = parseInt(orderId, 10) || 0;
  if (cleanOrderId <= 0) return [];
  const rows = await mySqlQury(
    `SELECT id, order_id, store_id, driver_id, sender_role, sender_admin_id, sender_name,
            event_type, reason_code, action_code, message, created_at
     FROM tbl_pickup_dispatch_comms
     WHERE order_id = ?
     ORDER BY id ASC
     LIMIT ?`,
    [cleanOrderId, Math.max(1, Math.min(100, parseInt(limit, 10) || 50))]
  );
  return (rows || []).map((r) => ({
    ...r,
    reason_label: r.reason_code ? getPickupIssueReasonLabel(r.reason_code) : null,
    action_label: r.action_code ? getDispatcherActionLabel(r.action_code) : null,
  }));
}

/**
 * Evaluates whether a delivery man matches a given customer zip code.
 * Checks both primary `zipcode` ('primary') and `service_zipcodes` ('service_area').
 */
function evaluateDriverZipMatch(driver, customerZip) {
  const cleanCustomerZip = String(customerZip || "").trim();
  if (!driver || !cleanCustomerZip) {
    return { matched: false, matchType: null };
  }
  if (zipCodesMatch(driver.zipcode, cleanCustomerZip)) {
    return { matched: true, matchType: "primary" };
  }
  const serviceZips = parseDriverServiceZipcodes(driver.service_zipcodes);
  for (const sz of serviceZips) {
    if (zipCodesMatch(sz, cleanCustomerZip)) {
      return { matched: true, matchType: "service_area" };
    }
  }
  return { matched: false, matchType: null };
}

function getAvailabilityPriority(availVal) {
  const v = String(availVal || "available").trim().toLowerCase();
  if (v === "available") return 0;
  if (v === "on_route") return 1;
  if (v === "off_duty") return 2;
  if (v === "on_leave") return 3;
  return 4;
}

function isAutoAssignableAvailability(availVal) {
  const v = String(availVal || "available").trim().toLowerCase();
  return v === "available" || v === "on_route";
}

async function queryRunner(txConn, sql, params = []) {
  if (txConn && typeof txConn.query === "function") {
    const [rows] = await txConn.query(sql, params);
    return rows;
  }
  return mySqlQury(sql, params);
}

/**
 * Loads active drivers for a store along with their pending pickup & delivery counts
 * (both for the specific targetDateIso/deliveryDateIso if provided, and total open route tasks).
 */
async function loadActiveStoreDriversWithLoad({ storeId, deliveryDateIso = "", targetDateIso = "", txConn = null }) {
  const cleanStoreId = parseInt(storeId, 10) || 0;
  if (cleanStoreId <= 0) return [];

  const drivers = await queryRunner(
    txConn,
    `SELECT id, store_id, admin_id, full_name, mobile_number, whatsapp_number, email,
            zipcode, service_zipcodes, username, vehicle_type, vehicle_number, vehicle_model,
            availability_status, profile_photo, status
     FROM tbl_delivery_men
     WHERE store_id = ? AND delet_flage = 0 AND status = 1
     ORDER BY id ASC`,
    [cleanStoreId]
  );

  if (!drivers || drivers.length === 0) return [];

  const driverIds = drivers.map((d) => Number(d.id));
  const placeholders = driverIds.map(() => "?").join(",");

  const cleanDateIso = formatSqlDateIso(targetDateIso || deliveryDateIso);
  const [delivLoadRows, pickupLoadRows] = await Promise.all([
    queryRunner(
      txConn,
      `SELECT delivery_man_id AS drv_id,
              COUNT(*) AS open_total,
              SUM(CASE WHEN ? != '' AND DATE(delivery_date) = ? THEN 1 ELSE 0 END) AS open_on_date
       FROM tbl_order
       WHERE store_id = ?
         AND delivery_man_id IN (${placeholders})
         AND COALESCE(is_delivered, '0') != '1'
         AND COALESCE(order_status, 1) NOT IN (4, 5, 6, 8, 9)
       GROUP BY delivery_man_id`,
      [cleanDateIso || "", cleanDateIso || "", cleanStoreId, ...driverIds]
    ),
    queryRunner(
      txConn,
      `SELECT pickup_man_id AS drv_id,
              COUNT(*) AS open_total,
              SUM(CASE WHEN ? != '' AND DATE(pickup_date) = ? THEN 1 ELSE 0 END) AS open_on_date
       FROM tbl_order
       WHERE store_id = ?
         AND pickup_man_id IN (${placeholders})
         AND COALESCE(is_picked_up, '0') != '1'
         AND COALESCE(order_status, 1) NOT IN (4, 5, 6, 8, 9)
       GROUP BY pickup_man_id`,
      [cleanDateIso || "", cleanDateIso || "", cleanStoreId, ...driverIds]
    ),
  ]);

  const delivMap = new Map();
  (delivLoadRows || []).forEach((r) => {
    delivMap.set(Number(r.drv_id), {
      openTotal: Number(r.open_total || 0),
      openOnDate: Number(r.open_on_date || 0),
    });
  });

  const pickupMap = new Map();
  (pickupLoadRows || []).forEach((r) => {
    pickupMap.set(Number(r.drv_id), {
      openTotal: Number(r.open_total || 0),
      openOnDate: Number(r.open_on_date || 0),
    });
  });

  return drivers.map((d) => {
    const dl = delivMap.get(Number(d.id)) || { openTotal: 0, openOnDate: 0 };
    const pl = pickupMap.get(Number(d.id)) || { openTotal: 0, openOnDate: 0 };
    return {
      ...d,
      id: Number(d.id),
      store_id: Number(d.store_id),
      admin_id: d.admin_id ? Number(d.admin_id) : null,
      openDeliveryCount: dl.openTotal,
      dateDeliveryCount: dl.openOnDate,
      openPickupCount: pl.openTotal,
      datePickupCount: pl.openOnDate,
      openTotalCount: dl.openTotal + pl.openTotal,
      dateTotalCount: dl.openOnDate + pl.openOnDate,
      availabilityMeta: getAvailabilityMeta(d.availability_status),
      serviceZipList: parseDriverServiceZipcodes(d.service_zipcodes),
      profilePhotoUrl: d.profile_photo ? `/uploads/${d.profile_photo}` : "",
    };
  });
}

/**
 * Finds the best active driver for a store matching the customer's zip code (for either 'pickup' or 'delivery').
 * Ranking:
 *   1. Availability: 'available' before 'on_route' (skips 'off_duty' & 'on_leave')
 *   2. Match tier: primary `zipcode` match before `service_zipcodes` match
 *   3. Fewest combined open route stops on the target date (fallback: fewest open stops overall)
 *   4. Lowest driver ID (deterministic)
 */
async function findBestDeliveryManByZip({ storeId, zipcode, deliveryDateIso = "", targetDateIso = "", leg = "delivery", txConn = null }) {
  const cleanZip = String(zipcode || "").trim();
  const cleanStoreId = parseInt(storeId, 10) || 0;
  const effectiveDateIso = targetDateIso || deliveryDateIso || "";
  const legLabel = leg === "pickup" ? "pick-up" : "delivery";

  if (cleanStoreId <= 0) {
    return {
      matched: false,
      driver: null,
      matchType: null,
      matchedZipcode: cleanZip || null,
      candidates: [],
      reason: "Invalid store ID.",
    };
  }
  if (!cleanZip) {
    return {
      matched: false,
      driver: null,
      matchType: null,
      matchedZipcode: null,
      candidates: [],
      reason: `Customer ${legLabel} address has no zip code on file.`,
    };
  }

  const allActive = await loadActiveStoreDriversWithLoad({
    storeId: cleanStoreId,
    targetDateIso: effectiveDateIso,
    txConn,
  });

  if (allActive.length === 0) {
    return {
      matched: false,
      driver: null,
      matchType: null,
      matchedZipcode: cleanZip,
      candidates: [],
      reason: "No active drivers are registered for this store.",
    };
  }

  const matchedAnyAvailability = [];
  const eligibleCandidates = [];

  for (const drv of allActive) {
    const evalRes = evaluateDriverZipMatch(drv, cleanZip);
    if (!evalRes.matched) continue;

    const enriched = {
      ...drv,
      isZipMatch: true,
      matchType: evalRes.matchType,
      matchRank: evalRes.matchType === "primary" ? 0 : 1,
      availRank: getAvailabilityPriority(drv.availability_status),
    };
    matchedAnyAvailability.push(enriched);

    if (isAutoAssignableAvailability(drv.availability_status)) {
      eligibleCandidates.push(enriched);
    }
  }

  if (eligibleCandidates.length === 0) {
    const reason =
      matchedAnyAvailability.length > 0
        ? `Found ${matchedAnyAvailability.length} driver(s) covering ZIP ${cleanZip}, but none are currently Available or On Route.`
        : `No active driver matches ZIP code ${cleanZip}.`;
    return {
      matched: false,
      driver: null,
      matchType: null,
      matchedZipcode: cleanZip,
      candidates: [],
      reason,
    };
  }

  eligibleCandidates.sort((a, b) => {
    if (a.availRank !== b.availRank) return a.availRank - b.availRank;
    if (a.matchRank !== b.matchRank) return a.matchRank - b.matchRank;
    const loadA = effectiveDateIso ? a.dateTotalCount : a.openTotalCount;
    const loadB = effectiveDateIso ? b.dateTotalCount : b.openTotalCount;
    if (loadA !== loadB) return loadA - loadB;
    if (a.openTotalCount !== b.openTotalCount) return a.openTotalCount - b.openTotalCount;
    return a.id - b.id;
  });

  const best = eligibleCandidates[0];
  return {
    matched: true,
    driver: best,
    matchType: best.matchType,
    matchedZipcode: cleanZip,
    candidates: eligibleCandidates,
    reason: null,
  };
}

/**
 * Returns all active drivers for a store annotated with zip-code match metadata,
 * separated into `zipMatches` (recommended) and `otherDrivers`.
 */
async function getStoreDriversWithMatchMeta({ storeId, customerZip = "", deliveryDateIso = "", targetDateIso = "", txConn = null }) {
  const effectiveDateIso = targetDateIso || deliveryDateIso || "";
  const allActive = await loadActiveStoreDriversWithLoad({ storeId, targetDateIso: effectiveDateIso, txConn });
  const zipMatches = [];
  const otherDrivers = [];

  for (const drv of allActive) {
    const evalRes = evaluateDriverZipMatch(drv, customerZip);
    const enriched = {
      id: drv.id,
      store_id: drv.store_id,
      admin_id: drv.admin_id,
      full_name: drv.full_name,
      mobile_number: drv.mobile_number,
      whatsapp_number: drv.whatsapp_number,
      email: drv.email,
      zipcode: drv.zipcode,
      service_zipcodes: drv.service_zipcodes,
      serviceZipList: drv.serviceZipList,
      username: drv.username,
      vehicle_type: drv.vehicle_type,
      vehicle_number: drv.vehicle_number,
      vehicle_model: drv.vehicle_model,
      availability_status: drv.availability_status,
      availabilityMeta: drv.availabilityMeta,
      profilePhotoUrl: drv.profilePhotoUrl,
      openDeliveryCount: drv.openDeliveryCount,
      dateDeliveryCount: drv.dateDeliveryCount,
      openPickupCount: drv.openPickupCount,
      datePickupCount: drv.datePickupCount,
      openTotalCount: drv.openTotalCount,
      dateTotalCount: drv.dateTotalCount,
      isZipMatch: evalRes.matched,
      matchType: evalRes.matchType,
      isAutoEligible: evalRes.matched && isAutoAssignableAvailability(drv.availability_status),
    };
    if (evalRes.matched) {
      zipMatches.push(enriched);
    } else {
      otherDrivers.push(enriched);
    }
  }

  zipMatches.sort((a, b) => {
    const avDiff = getAvailabilityPriority(a.availability_status) - getAvailabilityPriority(b.availability_status);
    if (avDiff !== 0) return avDiff;
    const mDiff = (a.matchType === "primary" ? 0 : 1) - (b.matchType === "primary" ? 0 : 1);
    if (mDiff !== 0) return mDiff;
    const loadDiff = (effectiveDateIso ? a.dateTotalCount : a.openTotalCount) - (effectiveDateIso ? b.dateTotalCount : b.openTotalCount);
    if (loadDiff !== 0) return loadDiff;
    return a.id - b.id;
  });

  otherDrivers.sort((a, b) => {
    const avDiff = getAvailabilityPriority(a.availability_status) - getAvailabilityPriority(b.availability_status);
    if (avDiff !== 0) return avDiff;
    return String(a.full_name || "").localeCompare(String(b.full_name || ""));
  });

  return {
    zipMatches,
    otherDrivers,
    allDrivers: [...zipMatches, ...otherDrivers],
  };
}

/**
 * Loads all active drivers from OTHER stores (for Master Admin cross-store assignment),
 * annotated with store name, open route task counts, and zip-code match metadata.
 */
async function loadActiveOtherStoreDriversWithLoad({
  excludeStoreId = 0,
  customerZip = "",
  targetDateIso = "",
  txConn = null,
} = {}) {
  const cleanExcludeId = parseInt(excludeStoreId, 10) || 0;
  const drivers = await queryRunner(
    txConn,
    `SELECT d.id, d.store_id, d.admin_id, d.full_name, d.mobile_number, d.whatsapp_number, d.email,
            d.zipcode, d.service_zipcodes, d.username, d.vehicle_type, d.vehicle_number, d.vehicle_model,
            d.availability_status, d.profile_photo, d.status,
            COALESCE(s.name, '') AS store_name
     FROM tbl_delivery_men d
     LEFT JOIN tbl_store s ON d.store_id = s.id
     WHERE d.store_id != ? AND d.delet_flage = 0 AND d.status = 1
     ORDER BY s.name ASC, d.full_name ASC`,
    [cleanExcludeId]
  );

  if (!drivers || drivers.length === 0) return [];

  const driverIds = drivers.map((d) => Number(d.id));
  const placeholders = driverIds.map(() => "?").join(",");
  const cleanDateIso = formatSqlDateIso(targetDateIso);

  const [delivLoadRows, pickupLoadRows] = await Promise.all([
    queryRunner(
      txConn,
      `SELECT delivery_man_id AS drv_id,
              COUNT(*) AS open_total,
              SUM(CASE WHEN ? != '' AND DATE(delivery_date) = ? THEN 1 ELSE 0 END) AS open_on_date
       FROM tbl_order
       WHERE delivery_man_id IN (${placeholders})
         AND COALESCE(is_delivered, '0') != '1'
         AND COALESCE(order_status, 1) NOT IN (4, 5, 6, 8, 9)
       GROUP BY delivery_man_id`,
      [cleanDateIso || "", cleanDateIso || "", ...driverIds]
    ),
    queryRunner(
      txConn,
      `SELECT pickup_man_id AS drv_id,
              COUNT(*) AS open_total,
              SUM(CASE WHEN ? != '' AND DATE(pickup_date) = ? THEN 1 ELSE 0 END) AS open_on_date
       FROM tbl_order
       WHERE pickup_man_id IN (${placeholders})
         AND COALESCE(is_picked_up, '0') != '1'
         AND COALESCE(order_status, 1) NOT IN (4, 5, 6, 8, 9)
       GROUP BY pickup_man_id`,
      [cleanDateIso || "", cleanDateIso || "", ...driverIds]
    ),
  ]);

  const delivMap = new Map();
  (delivLoadRows || []).forEach((r) => {
    delivMap.set(Number(r.drv_id), {
      openTotal: Number(r.open_total || 0),
      openOnDate: Number(r.open_on_date || 0),
    });
  });

  const pickupMap = new Map();
  (pickupLoadRows || []).forEach((r) => {
    pickupMap.set(Number(r.drv_id), {
      openTotal: Number(r.open_total || 0),
      openOnDate: Number(r.open_on_date || 0),
    });
  });

  const list = drivers.map((d) => {
    const dl = delivMap.get(Number(d.id)) || { openTotal: 0, openOnDate: 0 };
    const pl = pickupMap.get(Number(d.id)) || { openTotal: 0, openOnDate: 0 };
    const evalRes = evaluateDriverZipMatch(d, customerZip);
    return {
      id: Number(d.id),
      store_id: Number(d.store_id),
      store_name: d.store_name || `Store #${d.store_id}`,
      admin_id: d.admin_id ? Number(d.admin_id) : null,
      full_name: d.full_name,
      mobile_number: d.mobile_number,
      whatsapp_number: d.whatsapp_number,
      email: d.email,
      zipcode: d.zipcode,
      service_zipcodes: d.service_zipcodes,
      serviceZipList: parseDriverServiceZipcodes(d.service_zipcodes),
      username: d.username,
      vehicle_type: d.vehicle_type,
      vehicle_number: d.vehicle_number,
      vehicle_model: d.vehicle_model,
      availability_status: d.availability_status,
      availabilityMeta: getAvailabilityMeta(d.availability_status),
      profilePhotoUrl: d.profile_photo ? `/uploads/${d.profile_photo}` : "",
      openDeliveryCount: dl.openTotal,
      dateDeliveryCount: dl.openOnDate,
      openPickupCount: pl.openTotal,
      datePickupCount: pl.openOnDate,
      openTotalCount: dl.openTotal + pl.openTotal,
      dateTotalCount: dl.openOnDate + pl.openOnDate,
      isZipMatch: evalRes.matched,
      matchType: evalRes.matchType,
      isOtherStore: true,
    };
  });

  list.sort((a, b) => {
    if (a.isZipMatch !== b.isZipMatch) return a.isZipMatch ? -1 : 1;
    const avDiff = getAvailabilityPriority(a.availability_status) - getAvailabilityPriority(b.availability_status);
    if (avDiff !== 0) return avDiff;
    const stDiff = String(a.store_name || "").localeCompare(String(b.store_name || ""));
    if (stDiff !== 0) return stDiff;
    return String(a.full_name || "").localeCompare(String(b.full_name || ""));
  });

  return list;
}

/**
 * Atomically updates `tbl_order` pick-up driver assignment columns (independent of delivery_man_id).
 * Passing `driverId = null` unassigns the pick-up driver.
 */
async function assignPickupDriverToOrder({
  orderId,
  driverId = null,
  mode = "manual",
  assignedById = null,
  txConn = null,
}) {
  const cleanOrderId = parseInt(orderId, 10) || 0;
  if (cleanOrderId <= 0) throw new Error("Invalid orderId for pick-up assignment.");

  const cleanDriverId = driverId ? parseInt(driverId, 10) || null : null;
  const cleanMode = cleanDriverId ? (mode === "auto_zip" ? "auto_zip" : "manual") : null;
  const cleanAssignedBy = assignedById ? parseInt(assignedById, 10) || null : null;

  await queryRunner(
    txConn,
    `UPDATE tbl_order
     SET pickup_man_id = ?,
         pickup_assigned_at = ${cleanDriverId ? "CURRENT_TIMESTAMP" : "NULL"},
         pickup_assigned_by = ?,
         pickup_assignment_mode = ?,
         pickup_task_status = CASE
           WHEN COALESCE(is_picked_up, '0') = '1' THEN 'completed'
           WHEN ? IS NOT NULL THEN 'assigned'
           ELSE NULL
         END,
         pickup_accepted_at = CASE WHEN COALESCE(is_picked_up, '0') = '1' THEN pickup_accepted_at ELSE NULL END,
         pickup_arrived_at = CASE WHEN COALESCE(is_picked_up, '0') = '1' THEN pickup_arrived_at ELSE NULL END,
         pickup_issue_reason = CASE WHEN COALESCE(is_picked_up, '0') = '1' THEN pickup_issue_reason ELSE NULL END,
         pickup_issue_note = CASE WHEN COALESCE(is_picked_up, '0') = '1' THEN pickup_issue_note ELSE NULL END,
         pickup_issue_reported_at = CASE WHEN COALESCE(is_picked_up, '0') = '1' THEN pickup_issue_reported_at ELSE NULL END
     WHERE id = ?`,
    [cleanDriverId, cleanDriverId ? cleanAssignedBy : null, cleanMode, cleanDriverId, cleanOrderId]
  );

  return {
    orderId: cleanOrderId,
    pickupManId: cleanDriverId,
    mode: cleanDriverId ? cleanMode : "unassigned",
    pickupTaskStatus: cleanDriverId ? "assigned" : null,
  };
}

/**
 * Atomically updates `tbl_order` assignment columns and synchronizes the matching
 * accepted `tbl_delivery_requests` record (if any).
 * Passing `deliveryManId = null` unassigns the order.
 */
async function assignDeliveryManToOrder({
  orderId,
  deliveryManId = null,
  mode = "manual",
  assignedById = null,
  matchedZipcode = null,
  deliveryRequestId = null,
  txConn = null,
}) {
  const cleanOrderId = parseInt(orderId, 10) || 0;
  if (cleanOrderId <= 0) throw new Error("Invalid orderId for delivery assignment.");

  const cleanDriverId = deliveryManId ? parseInt(deliveryManId, 10) || null : null;
  const cleanMode = cleanDriverId ? (mode === "auto_zip" ? "auto_zip" : "manual") : null;
  const reqMode = cleanDriverId ? cleanMode : "unassigned";
  const cleanAssignedBy = assignedById ? parseInt(assignedById, 10) || null : null;
  const cleanZip = matchedZipcode ? String(matchedZipcode).trim().slice(0, 20) : null;

  await queryRunner(
    txConn,
    `UPDATE tbl_order
     SET delivery_man_id = ?,
         delivery_assigned_at = ${cleanDriverId ? "CURRENT_TIMESTAMP" : "NULL"},
         delivery_assigned_by = ?,
         delivery_assignment_mode = ?
     WHERE id = ?`,
    [cleanDriverId, cleanDriverId ? cleanAssignedBy : null, cleanMode, cleanOrderId]
  );

  if (deliveryRequestId && Number(deliveryRequestId) > 0) {
    await queryRunner(
      txConn,
      `UPDATE tbl_delivery_requests
       SET assigned_delivery_man_id = ?,
           assignment_mode = ?,
           matched_zipcode = COALESCE(?, matched_zipcode)
       WHERE id = ?`,
      [cleanDriverId, reqMode, cleanZip, Number(deliveryRequestId)]
    );
  } else {
    // Sync latest accepted delivery request for this order if one exists
    const latestReqRows = await queryRunner(
      txConn,
      `SELECT id FROM tbl_delivery_requests
       WHERE order_id = ? AND status = 'accepted'
       ORDER BY id DESC LIMIT 1`,
      [cleanOrderId]
    );
    if (latestReqRows && latestReqRows[0] && latestReqRows[0].id) {
      await queryRunner(
        txConn,
        `UPDATE tbl_delivery_requests
         SET assigned_delivery_man_id = ?,
             assignment_mode = ?,
             matched_zipcode = COALESCE(?, matched_zipcode)
         WHERE id = ?`,
        [cleanDriverId, reqMode, cleanZip, Number(latestReqRows[0].id)]
      );
    }
  }

  return {
    orderId: cleanOrderId,
    deliveryManId: cleanDriverId,
    mode: reqMode,
    matchedZipcode: cleanZip,
  };
}

/**
 * Resolves RBAC & store scoping for the Order Delivery Assignment / Dispatch page.
 * Option A policy:
 *  - Master: full read & assign across stores (or single store if single-branch).
 *  - Store owner or staff with `delivery_requests` OR `delivery_men` permissions: store-scoped read/assign.
 *  - Logged-in linked Delivery Man (`tbl_delivery_men.admin_id = current user` without `delivery_men` write/edit):
 *    read-only "My Assigned Deliveries" self-view scoped strictly to their own assigned deliveries.
 */
async function resolveDeliveryAssignmentScope(req, action = "read", { lightweight = false } = {}) {
  await ensureDeliveryAssignmentSchema();
  const accessdata = await access(req.user, { lightweight });

  if (!accessdata || !accessdata.topbardata) {
    return { authorized: false, status: 401, message: "Authentication required." };
  }
  if (accessdata.logas === "custmor") {
    return {
      authorized: false,
      status: 403,
      message: "Customers are not authorized to access Delivery Dispatch.",
    };
  }

  const isMaster = accessdata.logas === "master";
  const isMultiBranch = Boolean(isMaster && accessdata.mutibranch);
  const topbar = accessdata.topbardata;
  const userId = Number(topbar.id || req.user?.id || 0);
  const roll = accessdata.roll || {};

  let scopedStoreId = null;
  if (!isMaster) {
    scopedStoreId = parseInt(topbar.store_ID, 10) || null;
  } else if (!isMultiBranch) {
    scopedStoreId = parseInt(accessdata.masterstore?.fromStore || topbar.store_ID, 10) || 1;
  }

  if (isMaster) {
    return {
      authorized: true,
      status: 200,
      accessdata,
      userId,
      isMaster: true,
      isMultiBranch,
      scopedStoreId,
      isDriverSelfView: false,
      driverRecord: null,
      canRead: true,
      canAssign: true,
    };
  }

  // Check if current staff user is a linked Driver
  const dmPerm = String(roll.delivery_men || "");
  const drPerm = String(roll.delivery_requests || "");
  const prPerm = String(roll.pickup_requests || "");
  const isStoreOwner = Boolean(accessdata.isstore === true || String(topbar.is_staff) === "0");

  let linkedDriver = null;
  if (!isStoreOwner && userId > 0) {
    const drvRows = await mySqlQury(
      `SELECT id, store_id, full_name, username, mobile_number, vehicle_type, vehicle_number
       FROM tbl_delivery_men
       WHERE admin_id = ? AND delet_flage = 0 AND status = 1
       LIMIT 1`,
      [userId]
    );
    if (drvRows && drvRows[0]) {
      linkedDriver = drvRows[0];
    }
  }

  const hasManagerDispatchPerm =
    isStoreOwner || dmPerm.includes("edit") || dmPerm.includes("write");

  // Linked Driver without manager permissions -> read-only My Assigned Pick-ups & Deliveries view
  if (linkedDriver && !hasManagerDispatchPerm) {
    if (action === "assign") {
      return {
        authorized: false,
        status: 403,
        accessdata,
        message: "Drivers have read-only access to their assigned pick-ups and deliveries.",
      };
    }
    return {
      authorized: true,
      status: 200,
      accessdata,
      userId,
      isMaster: false,
      isMultiBranch: false,
      scopedStoreId: Number(linkedDriver.store_id) || scopedStoreId,
      isDriverSelfView: true,
      driverRecord: linkedDriver,
      canRead: true,
      canAssign: false,
    };
  }

  const canRead = Boolean(isStoreOwner || prPerm.includes("read") || drPerm.includes("read") || dmPerm.includes("read"));
  const canAssign = Boolean(
    isStoreOwner || prPerm.includes("edit") || drPerm.includes("edit") || dmPerm.includes("edit") || dmPerm.includes("write")
  );

  if (action === "assign" && !canAssign) {
    return {
      authorized: false,
      status: 403,
      accessdata,
      message: "You do not have permission to assign pick-ups or deliveries.",
    };
  }
  if (!canRead) {
    return {
      authorized: false,
      status: 403,
      accessdata,
      message: "You are not authorized to view Route Assignments.",
    };
  }

  return {
    authorized: true,
    status: 200,
    accessdata,
    userId,
    isMaster: false,
    isMultiBranch: false,
    scopedStoreId,
    isDriverSelfView: false,
    driverRecord: null,
    canRead,
    canAssign,
  };
}

module.exports = {
  ensureDeliveryAssignmentSchema,
  normalizeZipCode,
  zipCodesMatch,
  extractZipCodeFromAddress,
  parseDriverServiceZipcodes,
  evaluateDriverZipMatch,
  evaluateStoreServiceZip,
  PICKUP_ISSUE_REASONS,
  DISPATCHER_DIRECTION_ACTIONS,
  getPickupIssueReasonLabel,
  getDispatcherActionLabel,
  normalizePickupTaskStatus,
  getPickupTaskStatusMeta,
  recordPickupDispatchComm,
  getOrderPickupDispatchComms,
  isAutoAssignableAvailability,
  loadActiveStoreDriversWithLoad,
  loadActiveOtherStoreDriversWithLoad,
  findBestDeliveryManByZip,
  findBestDriverByZip: findBestDeliveryManByZip,
  getStoreDriversWithMatchMeta,
  assignDeliveryManToOrder,
  assignPickupDriverToOrder,
  resolveDeliveryAssignmentScope,
};
