const express = require("express");
const router = express.Router();

const auth = require("../middelwer/auth");
const access = require("../middelwer/access");
const { mySqlQury } = require("../middelwer/db");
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
  loadLatestDeliveryRequestsByOrderIds,
} = require("../middelwer/deliveryRequestHelper");
const {
  ensureDeliveryAssignmentSchema,
  extractZipCodeFromAddress,
  normalizePickupTaskStatus,
  getPickupTaskStatusMeta,
  getPickupIssueReasonLabel,
  getDispatcherActionLabel,
  recordPickupDispatchComm,
  getOrderPickupDispatchComms,
  PICKUP_ISSUE_REASONS,
} = require("../middelwer/deliveryAssignmentHelper");
const { broadcastCalendarChange } = require("../middelwer/calendarBroadcaster");
const { getAvailabilityMeta } = require("../middelwer/deliveryMenHelper");
const { getOrderPaymentHistory } = require("../middelwer/orderPaymentHelper");
const {
  buildGoogleMapsDirectionsUrl,
  notifyDispatcherPickupTaskAccepted,
  notifyDispatcherPickupCommRequest,
  notifyDispatcherPickupCompleted,
} = require("../services/notificationService");

async function recordDriverPortalNotification(invoice, dateStr, senderId, receiverId, messageText) {
  try {
    if (!receiverId) return;
    await mySqlQury(
      "INSERT INTO tbl_notification (invoice, date, sender, received, notification) VALUES (?, ?, ?, ?, ?)",
      [
        String(invoice || "").slice(0, 45),
        String(dateStr || "").slice(0, 45),
        String(senderId || "").slice(0, 45),
        String(receiverId).slice(0, 45),
        String(messageText || "").slice(0, 255),
      ]
    );
  } catch (err) {
    console.warn("Warning: recordDriverPortalNotification failed:", err.message);
  }
}

async function notifyOrderDispatcherReceivers({ order, senderAdminId, text }) {
  const todayStr = extractLocalDateIso(new Date());
  const receivers = new Set();
  if (order && order.store_id) receivers.add(String(order.store_id));
  if (order && order.pickup_assigned_by && String(order.pickup_assigned_by) !== String(senderAdminId)) {
    receivers.add(String(order.pickup_assigned_by));
  }
  await Promise.all(
    Array.from(receivers).map((recv) =>
      recordDriverPortalNotification(order.order_id, todayStr, senderAdminId, recv, text)
    )
  );
}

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

const DRIVER_SELF_AVAIL_ALLOWED = new Set(["available", "on_route", "off_duty"]);

function normalizeDriverTab(rawVal) {
  const v = String(rawVal || "").trim().toLowerCase();
  if (v === "pickup" || v === "pickups") return "pickup";
  if (v === "delivery" || v === "deliveries") return "delivery";
  if (v === "history" || v === "completed") return "history";
  return "";
}

async function resolveLoggedInDriver(req, options = {}) {
  await ensureDeliveryAssignmentSchema();
  const accessdata = await access(req.user, options);
  if (!accessdata || !accessdata.topbardata) {
    return { authorized: false, status: 401, message: "Authentication required." };
  }
  if (!accessdata.isDriver || !accessdata.driverProfile) {
    return {
      authorized: false,
      status: 403,
      message: "This page is only accessible to logged-in Route Drivers.",
      accessdata,
    };
  }
  return {
    authorized: true,
    status: 200,
    accessdata,
    driver: accessdata.driverProfile,
    driverId: Number(accessdata.driverProfile.id),
    storeId: Number(accessdata.driverProfile.store_id || accessdata.topbardata.store_ID || 0),
    adminId: Number(accessdata.topbardata.id || req.user?.id || 0),
  };
}

async function computeDriverKpis(driverId, storeId) {
  const todayIso = extractLocalDateIso(new Date());
  const rows = await mySqlQury(
    `SELECT
       SUM(CASE
             WHEN o.pickup_man_id = ?
              AND o.order_type IN (${PICKUP_ORDER_TYPES_SQL_LIST})
              AND COALESCE(o.is_picked_up, '0') != '1'
              AND COALESCE(o.order_status, 1) NOT IN (4, 5, 6, 8, 9)
             THEN 1 ELSE 0
           END) AS pending_pickups,
       SUM(CASE
             WHEN o.delivery_man_id = ?
              AND o.order_type IN (${DELIVERY_ORDER_TYPES_SQL_LIST})
              AND COALESCE(o.is_delivered, '0') != '1'
              AND COALESCE(o.order_status, 1) NOT IN (4, 5, 6, 8, 9)
             THEN 1 ELSE 0
           END) AS pending_deliveries,
       SUM(CASE
             WHEN o.pickup_man_id = ?
              AND o.order_type IN (${PICKUP_ORDER_TYPES_SQL_LIST})
              AND COALESCE(o.is_picked_up, '0') != '1'
              AND COALESCE(o.order_status, 1) NOT IN (4, 5, 6, 8, 9)
              AND DATE(COALESCE(o.pickup_date, o.order_date)) = ?
             THEN 1 ELSE 0
           END) AS today_pickups,
       SUM(CASE
             WHEN o.delivery_man_id = ?
              AND o.order_type IN (${DELIVERY_ORDER_TYPES_SQL_LIST})
              AND COALESCE(o.is_delivered, '0') != '1'
              AND COALESCE(o.order_status, 1) NOT IN (4, 5, 6, 8, 9)
              AND DATE(COALESCE(o.delivery_date, o.ready_date, o.order_date)) = ?
             THEN 1 ELSE 0
           END) AS today_deliveries,
       SUM(CASE
             WHEN (o.pickup_man_id = ? AND COALESCE(o.is_picked_up, '0') = '1')
               OR (o.delivery_man_id = ? AND (COALESCE(o.is_delivered, '0') = '1' OR COALESCE(o.order_status, 1) = 4))
             THEN 1 ELSE 0
           END) AS completed_total
     FROM tbl_order o
     WHERE COALESCE(o.order_status, 1) NOT IN (5, 6, 8, 9)
       AND (o.pickup_man_id = ? OR o.delivery_man_id = ?)`,
    [
      driverId,
      driverId,
      driverId,
      todayIso,
      driverId,
      todayIso,
      driverId,
      driverId,
      driverId,
      driverId,
    ]
  );

  const r = (rows && rows[0]) || {};
  const pendingPickups = Number(r.pending_pickups || 0);
  const pendingDeliveries = Number(r.pending_deliveries || 0);
  const todayPickups = Number(r.today_pickups || 0);
  const todayDeliveries = Number(r.today_deliveries || 0);
  const completedTotal = Number(r.completed_total || 0);

  return {
    pendingPickups,
    pendingDeliveries,
    pendingTotal: pendingPickups + pendingDeliveries,
    todayPickups,
    todayDeliveries,
    todayStops: todayPickups + todayDeliveries,
    completedTotal,
  };
}

function enrichDriverOrderRow(r, legMode, driverId, sym = "$") {
  const isPickupLeg = legMode === "pickup";
  const isHistoryMode = legMode === "history";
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

  const isAssignedPickup = Number(r.pickup_man_id || 0) === Number(driverId);
  const isAssignedDelivery = Number(r.delivery_man_id || 0) === Number(driverId);
  const isPickedUp = String(r.is_picked_up || "0") === "1";
  const isDelivered = String(r.is_delivered || "0") === "1" || Number(r.order_status) === 4;
  const isRouteRoute = OrderTypes.isRouteRoute(r.order_type || "");

  let effectiveLeg = legMode;
  if (isHistoryMode) {
    if (isAssignedDelivery && isDelivered && isAssignedPickup && isPickedUp) {
      effectiveLeg = "both";
    } else if (isAssignedDelivery && isDelivered) {
      effectiveLeg = "delivery";
    } else {
      effectiveLeg = "pickup";
    }
  }

  const usePickupAddr = effectiveLeg === "pickup";
  const rawLegAddr = usePickupAddr ? r.pickup_address : r.delivery_address;
  const fallbackOtherAddr = usePickupAddr ? r.delivery_address : r.pickup_address;
  const effectiveAddress =
    (rawLegAddr && String(rawLegAddr).trim()) ||
    (fallbackOtherAddr && String(fallbackOtherAddr).trim()) ||
    profileAddr ||
    "";
  const resolvedZip = extractZipCodeFromAddress(effectiveAddress, r.customer_zipcode || "");
  const googleMapsUrl = effectiveAddress ? buildGoogleMapsDirectionsUrl(effectiveAddress) : "";

  const balNum = Number(parseFloat(r.balance_amount || 0).toFixed(2));
  const grossNum = Number(parseFloat(r.gross_total || 0).toFixed(2));
  const paidNum = Number(parseFloat(r.paid_amount || 0).toFixed(2));

  const formattedPickupWindow = r.pickup_date
    ? formatPickupDateWithWindow(r.pickup_date, r.pickup_time_window)
    : "Not Scheduled";
  const formattedDeliveryWindow = r.delivery_date
    ? formatDeliveryDateWithWindow(r.delivery_date, r.delivery_time_window)
    : "Not Scheduled";

  const formattedScheduleWindow =
    effectiveLeg === "pickup" ? formattedPickupWindow : formattedDeliveryWindow;

  const todayIso = extractLocalDateIso(new Date());
  const scheduleIso =
    effectiveLeg === "pickup"
      ? extractLocalDateIso(r.pickup_date)
      : toLocalIsoDate(r.delivery_date);
  const isToday = Boolean(scheduleIso && scheduleIso === todayIso);

  const isTerminal = [5, 6, 8, 9].includes(Number(r.order_status || 1));
  const canMarkPickedUp = Boolean(
    isAssignedPickup && !isPickedUp && !isTerminal && Number(r.order_status) !== 4
  );

  const pickupTaskStatus = normalizePickupTaskStatus(r.pickup_task_status, {
    hasDriver: isAssignedPickup || Boolean(r.pickup_man_id),
    isPickedUp,
  });
  const pickupTaskMeta = getPickupTaskStatusMeta(r.pickup_task_status, {
    hasDriver: isAssignedPickup || Boolean(r.pickup_man_id),
    isPickedUp,
  });
  const canAcceptPickupTask = Boolean(canMarkPickedUp && pickupTaskStatus === "assigned");
  const canMarkArrived = Boolean(canMarkPickedUp && pickupTaskStatus === "accepted");
  const canCompleteOrReportOnSite = Boolean(
    canMarkPickedUp && (pickupTaskStatus === "arrived" || pickupTaskStatus === "issue_reported")
  );

  let canMarkDelivered = false;
  let deliveryBlockedReason = "";
  if (isAssignedDelivery && !isDelivered && !isTerminal) {
    if (isRouteRoute && !isPickedUp) {
      deliveryBlockedReason = "Pick-up must be completed before marking Delivered.";
    } else if (balNum > 0.009) {
      deliveryBlockedReason = `Balance due (${sym}${balNum.toFixed(2)}) must be paid before delivery completion.`;
    } else {
      canMarkDelivered = true;
    }
  }

  return {
    id: Number(r.id),
    order_id: r.order_id,
    order_type: r.order_type,
    orderTypeDisplay: OrderTypes.formatDisplay(r.order_type || "Route • Route"),
    order_status: Number(r.order_status || 1),
    order_status_name: r.order_status_name || "Pending",
    store_id: Number(r.store_id || 0),
    store_name: r.store_name || "",
    leg: effectiveLeg,
    isAssignedPickup,
    isAssignedDelivery,
    isPickedUp,
    isDelivered,
    isCompleted: isPickupLeg ? isPickedUp : isHistoryMode ? true : isDelivered,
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
    pickedUpAtFormatted: r.picked_up_at ? formatHumanDateTime(r.picked_up_at) : "",
    deliveredAtFormatted: r.delivered_at ? formatHumanDateTime(r.delivered_at) : "",
    pickupAssignedAtFormatted: r.pickup_assigned_at ? formatHumanDateTime(r.pickup_assigned_at) : "",
    deliveryAssignedAtFormatted: r.delivery_assigned_at ? formatHumanDateTime(r.delivery_assigned_at) : "",
    customerDisplayName,
    customerPhone: r.customer_phone || "",
    effectiveAddress: effectiveAddress || "No address provided",
    resolvedZip,
    googleMapsUrl,
    formattedPickupWindow,
    formattedDeliveryWindow,
    formattedScheduleWindow,
    scheduleIso,
    isToday,
    note: r.note || "",
    grossNum,
    paidNum,
    balanceNum: balNum,
    grossFormatted: `${sym}${grossNum.toFixed(2)}`,
    paidFormatted: `${sym}${paidNum.toFixed(2)}`,
    balanceFormatted: `${sym}${balNum.toFixed(2)}`,
    canMarkPickedUp,
    canAcceptPickupTask,
    canMarkArrived,
    canCompleteOrReportOnSite,
    canMarkDelivered,
    deliveryBlockedReason,
  };
}

/**
 * Loads dashboard metrics, pending pick-ups, pending deliveries, and personal notifications
 * for the Driver Dashboard (`GET /index`).
 */
async function loadDriverDashboardData(driverProfile, accessdata) {
  await ensureDeliveryAssignmentSchema();
  const driverId = Number(driverProfile.id);
  const storeId = Number(driverProfile.store_id || accessdata?.topbardata?.store_ID || 0);
  const adminId = Number(driverProfile.admin_id || accessdata?.topbardata?.id || 0);
  const sym = (accessdata && accessdata.symbol) || "$";

  const baseSelect = `
    SELECT o.id, o.order_id, o.order_type, o.order_date, o.order_status,
           o.pickup_date, o.pickup_time_window, o.pickup_address, o.is_picked_up, o.picked_up_at,
           o.pickup_man_id, o.pickup_assigned_at, o.pickup_assignment_mode,
           o.pickup_task_status, o.pickup_accepted_at, o.pickup_arrived_at, o.pickup_bag_count,
           o.pickup_issue_reason, o.pickup_issue_note, o.pickup_issue_reported_at,
           o.dispatcher_direction, o.dispatcher_direction_action, o.dispatcher_direction_by, o.dispatcher_direction_at,
           o.ready_date, o.delivery_date, o.delivery_time_window, o.delivery_address,
           o.is_delivered, o.delivered_at, o.delivery_man_id, o.delivery_assigned_at, o.delivery_assignment_mode,
           o.gross_total, o.paid_amount, o.balance_amount, o.note, o.store_id,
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
  `;

  const [kpis, pickupRows, deliveryRows, recentNotifs, storeRows] = await Promise.all([
    computeDriverKpis(driverId, storeId),
    mySqlQury(
      `${baseSelect}
       WHERE o.pickup_man_id = ?
         AND o.order_type IN (${PICKUP_ORDER_TYPES_SQL_LIST})
         AND COALESCE(o.is_picked_up, '0') != '1'
         AND COALESCE(o.order_status, 1) NOT IN (4, 5, 6, 8, 9)
       ORDER BY COALESCE(o.pickup_date, o.order_date) ASC, o.id ASC
       LIMIT 12`,
      [driverId]
    ),
    mySqlQury(
      `${baseSelect}
       WHERE o.delivery_man_id = ?
         AND o.order_type IN (${DELIVERY_ORDER_TYPES_SQL_LIST})
         AND COALESCE(o.is_delivered, '0') != '1'
         AND COALESCE(o.order_status, 1) NOT IN (4, 5, 6, 8, 9)
       ORDER BY COALESCE(o.delivery_date, o.ready_date, o.order_date) ASC, o.id ASC
       LIMIT 12`,
      [driverId]
    ),
    mySqlQury(
      `SELECT n.id, n.invoice, n.date, n.notification, o.id AS order_primary_id
       FROM tbl_notification n
       LEFT JOIN tbl_order o ON n.invoice = o.order_id
       WHERE n.received = ?
       ORDER BY n.id DESC
       LIMIT 8`,
      [String(adminId)]
    ),
    storeId > 0
      ? mySqlQury("SELECT id, name, mobile_number, city FROM tbl_store WHERE id = ? LIMIT 1", [storeId])
      : Promise.resolve([]),
  ]);

  return {
    kpis,
    assignedPickups: (pickupRows || []).map((r) => enrichDriverOrderRow(r, "pickup", driverId, sym)),
    assignedDeliveries: (deliveryRows || []).map((r) => enrichDriverOrderRow(r, "delivery", driverId, sym)),
    recentNotifications: recentNotifs || [],
    driverStore: (storeRows && storeRows[0]) || {},
    availabilityMeta: getAvailabilityMeta(driverProfile.availability_status),
  };
}

// ==========================================
// 1. MY ASSIGNED ORDERS & HISTORY PAGE (GET /driver/orders)
// ==========================================
router.get("/orders", auth, async (req, res) => {
  try {
    const scope = await resolveLoggedInDriver(req);
    if (!scope.authorized) {
      req.flash("error", scope.message || "Driver access required.");
      return res.redirect("/index");
    }

    const kpis = await computeDriverKpis(scope.driverId, scope.storeId);
    let initialTab = normalizeDriverTab(req.query.tab || req.query.leg);
    if (!initialTab) {
      initialTab = kpis.pendingPickups > 0 ? "pickup" : "delivery";
    }

    return res.render("driver_orders", {
      accessdata: scope.accessdata,
      driverProfile: scope.driver,
      availabilityMeta: getAvailabilityMeta(scope.driver.availability_status),
      kpis,
      initialTab,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("GET /driver/orders error:", error);
    req.flash("error", "Error loading your assigned orders.");
    return res.redirect("/index");
  }
});

// ==========================================
// 2. SERVER-SIDE DATATABLE FOR DRIVER ORDERS & HISTORY (GET /driver/orders/data)
// ==========================================
router.get("/orders/data", auth, async (req, res) => {
  try {
    const scope = await resolveLoggedInDriver(req, { lightweight: true });
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({
        draw: parseInt(req.query.draw, 10) || 1,
        recordsTotal: 0,
        recordsFiltered: 0,
        data: [],
        error: scope.message,
      });
    }

    const tab = normalizeDriverTab(req.query.tab || req.query.leg) || "pickup";
    const isPickup = tab === "pickup";
    const isDelivery = tab === "delivery";
    const isHistory = tab === "history";

    const driverId = scope.driverId;
    const storeId = scope.storeId;

    const baseWhere = [
      "COALESCE(o.order_status, 1) NOT IN (5, 6, 8, 9)",
    ];
    if (isPickup) {
      baseWhere.push(`o.pickup_man_id = ${driverId}`);
      baseWhere.push(`o.order_type IN (${PICKUP_ORDER_TYPES_SQL_LIST})`);
    } else if (isDelivery) {
      baseWhere.push(`o.delivery_man_id = ${driverId}`);
      baseWhere.push(`o.order_type IN (${DELIVERY_ORDER_TYPES_SQL_LIST})`);
    } else {
      baseWhere.push(
        `((o.pickup_man_id = ${driverId} AND COALESCE(o.is_picked_up, '0') = '1') OR (o.delivery_man_id = ${driverId} AND (COALESCE(o.is_delivered, '0') = '1' OR COALESCE(o.order_status, 1) = 4)))`
      );
    }

    const filterWhere = [];
    const legState = String(req.query.leg_state || "pending").trim().toLowerCase();
    if (isPickup) {
      if (legState === "pending") {
        filterWhere.push("COALESCE(o.is_picked_up, '0') != '1' AND COALESCE(o.order_status, 1) != 4");
      } else if (legState === "completed") {
        filterWhere.push("(COALESCE(o.is_picked_up, '0') = '1' OR COALESCE(o.order_status, 1) = 4)");
      }
    } else if (isDelivery) {
      if (legState === "pending") {
        filterWhere.push("COALESCE(o.is_delivered, '0') != '1' AND COALESCE(o.order_status, 1) != 4");
      } else if (legState === "completed") {
        filterWhere.push("(COALESCE(o.is_delivered, '0') = '1' OR COALESCE(o.order_status, 1) = 4)");
      }
    } else if (isHistory) {
      const histLeg = String(req.query.history_leg || "all").trim().toLowerCase();
      if (histLeg === "pickup") {
        filterWhere.push(`(o.pickup_man_id = ${driverId} AND COALESCE(o.is_picked_up, '0') = '1')`);
      } else if (histLeg === "delivery") {
        filterWhere.push(`(o.delivery_man_id = ${driverId} AND (COALESCE(o.is_delivered, '0') = '1' OR COALESCE(o.order_status, 1) = 4))`);
      }
    }

    const statusFilter = String(req.query.order_status_filter || "all").trim();
    if (/^\d+$/.test(statusFilter) && Number(statusFilter) > 0) {
      filterWhere.push(`o.order_status = ${Number(statusFilter)}`);
    }

    const dateExpr = isPickup
      ? "COALESCE(o.pickup_date, o.order_date)"
      : isDelivery
      ? "COALESCE(o.delivery_date, o.ready_date, o.order_date)"
      : "COALESCE(o.delivered_at, o.picked_up_at, o.delivery_date, o.pickup_date, o.order_date)";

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
          o.id, o.order_id, o.order_type, o.order_date, o.order_status,
          o.pickup_date, o.pickup_time_window, o.pickup_address, o.is_picked_up, o.picked_up_at,
          o.pickup_man_id, o.pickup_assigned_at, o.pickup_assignment_mode,
          o.pickup_task_status, o.pickup_accepted_at, o.pickup_arrived_at, o.pickup_bag_count,
          o.pickup_issue_reason, o.pickup_issue_note, o.pickup_issue_reported_at,
          o.dispatcher_direction, o.dispatcher_direction_action, o.dispatcher_direction_by, o.dispatcher_direction_at,
          o.ready_date, o.delivery_date, o.delivery_time_window, o.delivery_address,
          o.is_delivered, o.delivered_at, o.delivery_man_id, o.delivery_assigned_at, o.delivery_assignment_mode,
          o.gross_total, o.paid_amount, o.balance_amount, o.note, o.store_id,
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
        `,
        from: `
          tbl_order o
          LEFT JOIN tbl_orderstatus os ON o.order_status = os.id
          LEFT JOIN tbl_store st ON o.store_id = st.id
          LEFT JOIN tbl_customer c ON o.customer_id = c.id
        `,
        searchColumns: [
          "o.order_id",
          "c.name",
          "c.first_name",
          "c.last_name",
          "c.number",
          "c.zipcode",
          "o.pickup_address",
          "o.delivery_address",
          "c.address",
        ],
        baseWhere,
        filterWhere,
        defaultOrder: isHistory
          ? "COALESCE(o.delivered_at, o.picked_up_at, o.order_date) DESC, o.id DESC"
          : `${dateExpr} ASC, o.id DESC`,
        columnMap: {
          0: "o.order_id",
          1: "c.last_name",
          2: "c.zipcode",
          3: isPickup ? "o.pickup_date" : isDelivery ? "o.delivery_date" : "o.delivered_at",
          4: "o.balance_amount",
        },
        postProcess: async (rows) => {
          return (rows || []).map((r) => enrichDriverOrderRow(r, tab, driverId, sym));
        },
      }),
      computeDriverKpis(driverId, storeId),
    ]);

    result.tab = tab;
    result.kpiSummary = kpiSummary;
    return res.status(200).json(result);
  } catch (error) {
    console.error("GET /driver/orders/data error:", error);
    return res.status(500).json({ error: error.message, data: [] });
  }
});

// ==========================================
// 3. PER-ORDER LIFECYCLE HISTORY JSON (GET /driver/order/:orderId/history)
// ==========================================
router.get("/order/:orderId/history", auth, async (req, res) => {
  try {
    const scope = await resolveLoggedInDriver(req, { lightweight: true });
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }

    const orderId = parseInt(req.params.orderId, 10) || 0;
    if (orderId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid order ID." });
    }

    const rows = await mySqlQury(
      `SELECT o.*,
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
              COALESCE(pm.full_name, '') AS pickup_driver_name,
              COALESCE(dm.full_name, '') AS delivery_driver_name
       FROM tbl_order o
       LEFT JOIN tbl_orderstatus os ON o.order_status = os.id
       LEFT JOIN tbl_store st ON o.store_id = st.id
       LEFT JOIN tbl_customer c ON o.customer_id = c.id
       LEFT JOIN tbl_delivery_men pm ON o.pickup_man_id = pm.id AND pm.delet_flage = 0
       LEFT JOIN tbl_delivery_men dm ON o.delivery_man_id = dm.id AND dm.delet_flage = 0
       WHERE o.id = ?
       LIMIT 1`,
      [orderId]
    );

    if (!rows || rows.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found." });
    }
    const o = rows[0];

    if (
      Number(o.pickup_man_id || 0) !== scope.driverId &&
      Number(o.delivery_man_id || 0) !== scope.driverId
    ) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to view history for an order not assigned to you.",
      });
    }

    // Resolve actor names for picked_up_by, delivered_by, pickup_assigned_by, delivery_assigned_by
    const actorIds = Array.from(
      new Set(
        [o.picked_up_by, o.delivered_by, o.pickup_assigned_by, o.delivery_assigned_by]
          .map((x) => parseInt(x, 10))
          .filter((n) => !isNaN(n) && n > 0)
      )
    );
    const actorMap = new Map();
    if (actorIds.length > 0) {
      const ph = actorIds.map(() => "?").join(",");
      const admRows = await mySqlQury(`SELECT id, name FROM tbl_admin WHERE id IN (${ph})`, actorIds).catch(() => []);
      (admRows || []).forEach((a) => actorMap.set(Number(a.id), a.name || `User #${a.id}`));
    }

    const [delivReqMap, payments] = await Promise.all([
      loadLatestDeliveryRequestsByOrderIds([o.id]).catch(() => ({})),
      getOrderPaymentHistory(o.id, { includeVoided: false }).catch(() => []),
    ]);
    const delivReq = delivReqMap[String(o.id)] || null;
    const sym = (scope.accessdata && scope.accessdata.symbol) || "$";

    const hasPickup = OrderTypes.hasPickup(o.order_type || "");
    const hasDelivery = OrderTypes.hasDelivery(o.order_type || "");
    const timeline = [];

    timeline.push({
      step: "placed",
      icon: "fa-receipt",
      badgeClass: "bg-primary",
      title: "Order Placed",
      timestamp: o.order_date ? formatHumanDateTime(o.order_date) : "—",
      detail: `Order #${o.order_id} (${OrderTypes.formatDisplay(o.order_type || "")}) · Total ${sym}${parseFloat(o.gross_total || 0).toFixed(2)}`,
    });

    if (hasPickup) {
      if (o.pickup_man_id && o.pickup_driver_name) {
        const assignBy = actorMap.get(Number(o.pickup_assigned_by || 0));
        const modeLabel = o.pickup_assignment_mode === "auto_zip" ? "Auto-Assigned by ZIP" : "Assigned Manually";
        timeline.push({
          step: "pickup_assigned",
          icon: "fa-id-card",
          badgeClass: "bg-info",
          title: `Pick-up Driver Assigned: ${o.pickup_driver_name}`,
          timestamp: o.pickup_assigned_at ? formatHumanDateTime(o.pickup_assigned_at) : "Scheduled",
          detail: `${modeLabel}${assignBy ? ` by ${assignBy}` : ""} · Window: ${o.pickup_date ? formatPickupDateWithWindow(o.pickup_date, o.pickup_time_window) : "TBD"}`,
        });
      }

      const pickedDone = String(o.is_picked_up || "0") === "1";
      const pickedBy = actorMap.get(Number(o.picked_up_by || 0));
      timeline.push({
        step: "pickup",
        icon: pickedDone ? "fa-check-circle" : "fa-box",
        badgeClass: pickedDone ? "bg-success" : "bg-warning",
        title: pickedDone ? "Picked Up from Customer" : "Pending Route Pick-up",
        timestamp: pickedDone && o.picked_up_at
          ? formatHumanDateTime(o.picked_up_at)
          : (o.pickup_date ? `Scheduled: ${formatPickupDateWithWindow(o.pickup_date, o.pickup_time_window)}` : "Pending"),
        detail: pickedDone
          ? `Collected from customer${pickedBy ? ` by ${pickedBy}` : ""}.`
          : "Awaiting pick-up completion.",
      });
    }

    timeline.push({
      step: "processing",
      icon: "fa-tshirt",
      badgeClass: "bg-info",
      title: `Current Status: ${o.order_status_name}`,
      timestamp: o.ready_date ? `Target Ready: ${formatHumanDateTime(o.ready_date)}` : "In Store",
      detail: o.stutus_change_date
        ? `Last status update: ${formatHumanDateTime(o.stutus_change_date)}`
        : "Store cleaning & preparation",
    });

    if (hasDelivery) {
      if (delivReq) {
        timeline.push({
          step: "delivery_request",
          icon: "fa-calendar-check",
          badgeClass: delivReq.status === "accepted" ? "bg-success" : "bg-warning",
          title:
            delivReq.status === "accepted"
              ? "Delivery Schedule Confirmed"
              : delivReq.status === "submitted"
              ? "Customer Requested Delivery Slot"
              : `Delivery Request (${delivReq.status})`,
          timestamp: delivReq.decided_at
            ? formatHumanDateTime(delivReq.decided_at)
            : (delivReq.created_at ? formatHumanDateTime(delivReq.created_at) : "—"),
          detail: delivReq.formattedConfirmedWindow || delivReq.formattedRequestedWindow || "",
        });
      }

      if (o.delivery_man_id && o.delivery_driver_name) {
        const assignBy = actorMap.get(Number(o.delivery_assigned_by || 0));
        const modeLabel = o.delivery_assignment_mode === "auto_zip" ? "Auto-Assigned by ZIP" : "Assigned Manually";
        timeline.push({
          step: "delivery_assigned",
          icon: "fa-id-card",
          badgeClass: "bg-info",
          title: `Delivery Driver Assigned: ${o.delivery_driver_name}`,
          timestamp: o.delivery_assigned_at ? formatHumanDateTime(o.delivery_assigned_at) : "Scheduled",
          detail: `${modeLabel}${assignBy ? ` by ${assignBy}` : ""} · Window: ${o.delivery_date ? formatDeliveryDateWithWindow(o.delivery_date, o.delivery_time_window) : "TBD"}`,
        });
      }

      const delivDone = String(o.is_delivered || "0") === "1" || Number(o.order_status) === 4;
      const delivBy = actorMap.get(Number(o.delivered_by || 0));
      timeline.push({
        step: "delivery",
        icon: delivDone ? "fa-check-double" : "fa-truck",
        badgeClass: delivDone ? "bg-success" : "bg-primary",
        title: delivDone ? "Delivered to Customer" : "Pending Route Delivery",
        timestamp: delivDone && o.delivered_at
          ? formatHumanDateTime(o.delivered_at)
          : (o.delivery_date ? `Scheduled: ${formatDeliveryDateWithWindow(o.delivery_date, o.delivery_time_window)}` : "Pending"),
        detail: delivDone
          ? `Delivered to customer${delivBy ? ` by ${delivBy}` : ""}.`
          : "Awaiting delivery completion.",
      });
    }

    const profileAddr = formatCustomerProfileAddress({
      address: o.customer_address,
      city: o.customer_city,
      state: o.customer_state,
      zipcode: o.customer_zipcode,
    });
    const pickupAddr = (o.pickup_address && String(o.pickup_address).trim()) || profileAddr || "";
    const deliveryAddr = (o.delivery_address && String(o.delivery_address).trim()) || profileAddr || "";

    const dispatchComms = await getOrderPickupDispatchComms(orderId, 50).catch(() => []);
    (dispatchComms || []).forEach((cm) => {
      const isDir = cm.sender_role === "dispatcher";
      const evTitle =
        cm.event_type === "task_accepted"
          ? "Driver Accepted Pick-up Task"
          : cm.event_type === "arrived"
          ? "Driver Arrived at Location"
          : cm.event_type === "comm_request"
          ? `Driver Communication Request: ${cm.reason_label || "On-Site Issue"}`
          : cm.event_type === "direction"
          ? `Dispatcher Direction: ${cm.action_label || "Next Action"}`
          : cm.event_type === "completed"
          ? "Pick-up Job Completed"
          : "Dispatch Update";
      timeline.push({
        step: `comm_${cm.id}`,
        icon: isDir ? "fa-bullhorn" : cm.event_type === "comm_request" ? "fa-exclamation-triangle" : "fa-route",
        badgeClass:
          cm.event_type === "comm_request"
            ? "bg-danger"
            : isDir
            ? "bg-warning text-dark"
            : cm.event_type === "completed"
            ? "bg-success"
            : "bg-info",
        title: evTitle,
        timestamp: cm.created_at ? formatHumanDateTime(cm.created_at) : "",
        detail: `${cm.sender_name ? `${cm.sender_name}: ` : ""}${cm.message || ""}`.trim(),
      });
    });

    return res.status(200).json({
      success: true,
      order: {
        id: Number(o.id),
        orderCode: o.order_id,
        orderTypeDisplay: OrderTypes.formatDisplay(o.order_type || ""),
        statusName: o.order_status_name,
        customerName: formatCustomerName({
          first_name: o.first_name,
          last_name: o.last_name,
          name: o.customer_name,
        }),
        customerPhone: o.customer_phone || "",
        pickupAddress: pickupAddr,
        deliveryAddress: deliveryAddr,
        pickupMapsUrl: pickupAddr ? buildGoogleMapsDirectionsUrl(pickupAddr) : "",
        deliveryMapsUrl: deliveryAddr ? buildGoogleMapsDirectionsUrl(deliveryAddr) : "",
        grossFormatted: `${sym}${parseFloat(o.gross_total || 0).toFixed(2)}`,
        paidFormatted: `${sym}${parseFloat(o.paid_amount || 0).toFixed(2)}`,
        balanceNum: Number(parseFloat(o.balance_amount || 0).toFixed(2)),
        balanceFormatted: `${sym}${parseFloat(o.balance_amount || 0).toFixed(2)}`,
      },
      timeline,
      dispatchComms,
      payments: (payments || []).map((p) => ({
        date: p.payment_date_formatted || "",
        amount: `${sym}${Number(p.payment_amount || 0).toFixed(2)}`,
        method: p.payment_method || p.ac_name || "Payment",
        balanceAfter:
          p.balance_after !== null && p.balance_after !== undefined
            ? `${sym}${Number(p.balance_after).toFixed(2)}`
            : "",
      })),
    });
  } catch (error) {
    console.error("GET /driver/order/:orderId/history error:", error);
    return res.status(500).json({ success: false, message: "Failed to load order history." });
  }
});

// ==========================================
// 4. DRIVER SELF-AVAILABILITY TOGGLE (POST /driver/availability)
// ==========================================
router.post("/availability", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
    }
    const scope = await resolveLoggedInDriver(req, { lightweight: true });
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }

    const nextStatus = String(req.body.availability_status || "").trim().toLowerCase();
    if (!DRIVER_SELF_AVAIL_ALLOWED.has(nextStatus)) {
      return res.status(400).json({
        success: false,
        message: "Availability status must be Available, On Route, or Off Duty.",
      });
    }

    await mySqlQury(
      "UPDATE tbl_delivery_men SET availability_status = ? WHERE id = ? AND delet_flage = 0",
      [nextStatus, scope.driverId]
    );

    const meta = getAvailabilityMeta(nextStatus);
    return res.status(200).json({
      success: true,
      availability_status: nextStatus,
      availabilityMeta: meta,
      message: `Your status is now ${meta.label}.`,
    });
  } catch (error) {
    console.error("POST /driver/availability error:", error);
    return res.status(500).json({ success: false, message: "Failed to update availability status." });
  }
});

// ==========================================
// 5. DRIVER FIELD EXECUTION WORKFLOW (STEPS 2, 3, 4 & 5)
// ==========================================
async function loadAssignedPickupOrderForDriver(orderId, driverId) {
  await ensureDeliveryAssignmentSchema();
  const rows = await mySqlQury(
    `SELECT o.*,
            COALESCE(c.name, '') AS customer_name,
            COALESCE(c.first_name, '') AS customer_first_name,
            COALESCE(c.last_name, '') AS customer_last_name,
            COALESCE(c.number, '') AS customer_phone,
            COALESCE(c.address, '') AS customer_address,
            COALESCE(c.city, '') AS customer_city,
            COALESCE(c.state, '') AS customer_state,
            COALESCE(c.zipcode, '') AS customer_zipcode
     FROM tbl_order o
     LEFT JOIN tbl_customer c ON o.customer_id = c.id
     WHERE o.id = ?
     LIMIT 1`,
    [orderId]
  );
  if (!rows || rows.length === 0) {
    return { ok: false, status: 404, message: "Order not found." };
  }
  const order = rows[0];
  if (Number(order.pickup_man_id || 0) !== Number(driverId)) {
    return { ok: false, status: 403, message: "You are not assigned as the pick-up driver for this order." };
  }
  if ([5, 6, 8, 9].includes(Number(order.order_status || 1))) {
    return { ok: false, status: 400, message: "This pick-up order is no longer active." };
  }
  if (String(order.is_picked_up || "0") === "1") {
    return { ok: false, status: 400, message: `Order #${order.order_id} has already been marked Picked Up.` };
  }
  const customer = {
    id: order.customer_id,
    name: order.customer_name,
    first_name: order.customer_first_name,
    last_name: order.customer_last_name,
    number: order.customer_phone,
    address: order.customer_address,
    city: order.customer_city,
    state: order.customer_state,
    zipcode: order.customer_zipcode,
  };
  const pickupAddress =
    (order.pickup_address && String(order.pickup_address).trim()) ||
    formatCustomerProfileAddress(customer) ||
    "";
  return { ok: true, order, customer, pickupAddress };
}

// Step 2: Driver Accepts Pick-up Task -> Sends Confirmation Notice to Dispatcher
router.post("/orders/:id/pickup-accept", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
    }
    const scope = await resolveLoggedInDriver(req);
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }
    const orderId = parseInt(req.params.id, 10) || 0;
    if (orderId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid order ID." });
    }

    const loaded = await loadAssignedPickupOrderForDriver(orderId, scope.driverId);
    if (!loaded.ok) {
      return res.status(loaded.status).json({ success: false, message: loaded.message });
    }
    const { order, customer } = loaded;
    const driver = scope.driver;
    const driverName = driver.full_name || scope.accessdata?.topbardata?.name || "Driver";
    const pickupDateDisplay = order.pickup_date
      ? formatPickupDateWithWindow(order.pickup_date, order.pickup_time_window)
      : "Scheduled";

    await mySqlQury(
      `UPDATE tbl_order
       SET pickup_task_status = 'accepted',
           pickup_accepted_at = COALESCE(pickup_accepted_at, CURRENT_TIMESTAMP)
       WHERE id = ?`,
      [orderId]
    );

    await recordPickupDispatchComm({
      orderId,
      storeId: order.store_id,
      driverId: scope.driverId,
      senderRole: "driver",
      senderAdminId: scope.adminId,
      senderName: driverName,
      eventType: "task_accepted",
      message: `Task accepted by driver ${driverName}.`,
    });

    const notifText = `Task Accepted: Driver ${driverName} accepted Pick-up #${order.order_id} (${pickupDateDisplay}).`;
    await notifyOrderDispatcherReceivers({
      order,
      senderAdminId: scope.adminId,
      text: notifText,
    });

    broadcastCalendarChange({
      action: "order_updated",
      order_id: order.id,
      order_code: order.order_id,
      store_id: order.store_id,
      pickup_man_id: scope.driverId,
      pickup_task_status: "accepted",
      is_dispatcher_pickup_alert: true,
      driver_event: "pickup_accepted",
      driver_name: driverName,
      notification_text: notifText,
      target_url: `/delivery-men/assign?tab=pickup&order_id=${order.id}`,
      date: extractLocalDateIso(new Date()),
    });

    // Non-blocking multi-channel notice (WhatsApp + Email) to Store / Dispatcher
    notifyDispatcherPickupTaskAccepted({
      storeId: order.store_id,
      order,
      driver,
      customer,
      pickupDateDisplay,
      triggeredBy: driverName,
      sourcePage: "driver_portal",
    }).catch((err) => console.warn("notifyDispatcherPickupTaskAccepted error:", err.message));

    return res.status(200).json({
      success: true,
      pickup_task_status: "accepted",
      pickupTaskMeta: getPickupTaskStatusMeta("accepted", { hasDriver: true, isPickedUp: false }),
      message: `Pick-up #${order.order_id} accepted! Task Accepted Confirmation Notice sent to Dispatcher.`,
    });
  } catch (error) {
    console.error("POST /driver/orders/:id/pickup-accept error:", error);
    return res.status(500).json({ success: false, message: "Failed to accept pick-up task." });
  }
});

// Step 3: Driver Arrived at Customer Pick-up Location
router.post("/orders/:id/pickup-arrive", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
    }
    const scope = await resolveLoggedInDriver(req);
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }
    const orderId = parseInt(req.params.id, 10) || 0;
    if (orderId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid order ID." });
    }

    const loaded = await loadAssignedPickupOrderForDriver(orderId, scope.driverId);
    if (!loaded.ok) {
      return res.status(loaded.status).json({ success: false, message: loaded.message });
    }
    const { order } = loaded;
    const driverName = scope.driver.full_name || scope.accessdata?.topbardata?.name || "Driver";

    await mySqlQury(
      `UPDATE tbl_order
       SET pickup_task_status = 'arrived',
           pickup_accepted_at = COALESCE(pickup_accepted_at, CURRENT_TIMESTAMP),
           pickup_arrived_at = COALESCE(pickup_arrived_at, CURRENT_TIMESTAMP)
       WHERE id = ?`,
      [orderId]
    );

    await recordPickupDispatchComm({
      orderId,
      storeId: order.store_id,
      driverId: scope.driverId,
      senderRole: "driver",
      senderAdminId: scope.adminId,
      senderName: driverName,
      eventType: "arrived",
      message: `Driver ${driverName} arrived at customer location.`,
    });

    const notifText = `Driver Arrived: ${driverName} arrived at pick-up location for Order #${order.order_id}.`;
    await notifyOrderDispatcherReceivers({
      order,
      senderAdminId: scope.adminId,
      text: notifText,
    });

    broadcastCalendarChange({
      action: "order_updated",
      order_id: order.id,
      order_code: order.order_id,
      store_id: order.store_id,
      pickup_man_id: scope.driverId,
      pickup_task_status: "arrived",
      is_dispatcher_pickup_alert: true,
      driver_event: "pickup_arrived",
      driver_name: driverName,
      notification_text: notifText,
      target_url: `/delivery-men/assign?tab=pickup&order_id=${order.id}`,
      date: extractLocalDateIso(new Date()),
    });

    return res.status(200).json({
      success: true,
      pickup_task_status: "arrived",
      pickupTaskMeta: getPickupTaskStatusMeta("arrived", { hasDriver: true, isPickedUp: false }),
      message: `Marked Arrived at Location for #${order.order_id}. Confirm bag collection or send a Communication Request if customer/bag is unavailable.`,
    });
  } catch (error) {
    console.error("POST /driver/orders/:id/pickup-arrive error:", error);
    return res.status(500).json({ success: false, message: "Failed to mark arrival at location." });
  }
});

// Step 4 (Scenario A): Customer Gives Bag -> Driver Confirms Job Completed
router.post("/orders/:id/pickup-complete", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
    }
    const scope = await resolveLoggedInDriver(req);
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }
    const orderId = parseInt(req.params.id, 10) || 0;
    if (orderId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid order ID." });
    }

    const loaded = await loadAssignedPickupOrderForDriver(orderId, scope.driverId);
    if (!loaded.ok) {
      return res.status(loaded.status).json({ success: false, message: loaded.message });
    }
    const { order, customer } = loaded;
    const driver = scope.driver;
    const driverName = driver.full_name || scope.accessdata?.topbardata?.name || "Driver";

    const rawBagCount = req.body.bag_count;
    const bagCount =
      rawBagCount !== undefined && rawBagCount !== null && String(rawBagCount).trim() !== ""
        ? Math.max(1, Math.min(999, parseInt(rawBagCount, 10) || 1))
        : 1;
    const cleanNote = String(req.body.note || "").trim().slice(0, 400);

    await mySqlQury(
      `UPDATE tbl_order
       SET is_picked_up = '1',
           picked_up_at = CURRENT_TIMESTAMP,
           picked_up_by = ?,
           pickup_task_status = 'completed',
           pickup_accepted_at = COALESCE(pickup_accepted_at, CURRENT_TIMESTAMP),
           pickup_arrived_at = COALESCE(pickup_arrived_at, CURRENT_TIMESTAMP),
           pickup_bag_count = ?,
           pickup_issue_reason = NULL,
           pickup_issue_note = NULL
       WHERE id = ?`,
      [String(scope.adminId), bagCount, orderId]
    );

    await recordPickupDispatchComm({
      orderId,
      storeId: order.store_id,
      driverId: scope.driverId,
      senderRole: "driver",
      senderAdminId: scope.adminId,
      senderName: driverName,
      eventType: "completed",
      message: `Collected ${bagCount} ${bagCount === 1 ? "bag" : "bags"}.${cleanNote ? ` Note: ${cleanNote}` : ""}`,
    });

    const notifText = `Job Completed: Driver ${driverName} collected ${bagCount} ${bagCount === 1 ? "bag" : "bags"} for Pick-up #${order.order_id}.`;
    await notifyOrderDispatcherReceivers({
      order,
      senderAdminId: scope.adminId,
      text: notifText,
    });

    broadcastCalendarChange({
      action: "status_changed",
      order_id: order.id,
      order_code: order.order_id,
      store_id: order.store_id,
      field: "pickup",
      status: "1",
      is_picked_up: "1",
      pickup_task_status: "completed",
      pickup_bag_count: bagCount,
      is_dispatcher_pickup_alert: true,
      driver_event: "pickup_completed",
      driver_name: driverName,
      notification_text: notifText,
      target_url: `/order/view/${order.id}`,
      date: extractLocalDateIso(new Date()),
    });

    notifyDispatcherPickupCompleted({
      storeId: order.store_id,
      order,
      driver,
      customer,
      bagCount,
      note: cleanNote,
      triggeredBy: driverName,
      sourcePage: "driver_portal",
    }).catch((err) => console.warn("notifyDispatcherPickupCompleted error:", err.message));

    return res.status(200).json({
      success: true,
      pickup_task_status: "completed",
      is_picked_up: "1",
      bag_count: bagCount,
      message: `Order #${order.order_id} marked as Job Completed (${bagCount} ${bagCount === 1 ? "bag" : "bags"} collected).`,
    });
  } catch (error) {
    console.error("POST /driver/orders/:id/pickup-complete error:", error);
    return res.status(500).json({ success: false, message: "Failed to complete pick-up job." });
  }
});

// Step 5 (Scenario B): Customer Not There / No Bag -> Send Communication Request to Dispatcher
router.post("/orders/:id/pickup-comm-request", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
    }
    const scope = await resolveLoggedInDriver(req);
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }
    const orderId = parseInt(req.params.id, 10) || 0;
    if (orderId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid order ID." });
    }

    const loaded = await loadAssignedPickupOrderForDriver(orderId, scope.driverId);
    if (!loaded.ok) {
      return res.status(loaded.status).json({ success: false, message: loaded.message });
    }
    const { order, customer, pickupAddress } = loaded;
    const driver = scope.driver;
    const driverName = driver.full_name || scope.accessdata?.topbardata?.name || "Driver";

    const rawReason = String(req.body.reason_code || "").trim().toLowerCase();
    const reasonCode = Object.prototype.hasOwnProperty.call(PICKUP_ISSUE_REASONS, rawReason)
      ? rawReason
      : "customer_not_home";
    const reasonLabel = getPickupIssueReasonLabel(reasonCode);
    const cleanMessage = String(req.body.message || req.body.note || "").trim().slice(0, 480);

    await mySqlQury(
      `UPDATE tbl_order
       SET pickup_task_status = 'issue_reported',
           pickup_accepted_at = COALESCE(pickup_accepted_at, CURRENT_TIMESTAMP),
           pickup_arrived_at = COALESCE(pickup_arrived_at, CURRENT_TIMESTAMP),
           pickup_issue_reason = ?,
           pickup_issue_note = ?,
           pickup_issue_reported_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [reasonCode, cleanMessage || null, orderId]
    );

    await recordPickupDispatchComm({
      orderId,
      storeId: order.store_id,
      driverId: scope.driverId,
      senderRole: "driver",
      senderAdminId: scope.adminId,
      senderName: driverName,
      eventType: "comm_request",
      reasonCode,
      message: cleanMessage || reasonLabel,
    });

    const notifText = `ACTION NEEDED: Driver ${driverName} reported "${reasonLabel}" on Pick-up #${order.order_id}${cleanMessage ? ` — ${cleanMessage}` : ""}. Send next action direction.`;
    await notifyOrderDispatcherReceivers({
      order,
      senderAdminId: scope.adminId,
      text: notifText,
    });

    broadcastCalendarChange({
      action: "order_updated",
      order_id: order.id,
      order_code: order.order_id,
      store_id: order.store_id,
      pickup_man_id: scope.driverId,
      pickup_task_status: "issue_reported",
      pickup_issue_reason: reasonCode,
      pickup_issue_reason_label: reasonLabel,
      pickup_issue_note: cleanMessage,
      is_dispatcher_pickup_alert: true,
      is_urgent: true,
      driver_event: "pickup_comm_request",
      driver_name: driverName,
      notification_text: notifText,
      target_url: `/delivery-men/assign?tab=pickup&order_id=${order.id}`,
      date: extractLocalDateIso(new Date()),
    });

    notifyDispatcherPickupCommRequest({
      storeId: order.store_id,
      order,
      driver,
      customer,
      reasonLabel,
      note: cleanMessage,
      pickupAddress,
      triggeredBy: driverName,
      sourcePage: "driver_portal",
    }).catch((err) => console.warn("notifyDispatcherPickupCommRequest error:", err.message));

    return res.status(200).json({
      success: true,
      pickup_task_status: "issue_reported",
      pickupTaskMeta: getPickupTaskStatusMeta("issue_reported", { hasDriver: true, isPickedUp: false }),
      reasonCode,
      reasonLabel,
      message: `Communication Request sent to Dispatcher for #${order.order_id}. You will be alerted as soon as direction is sent.`,
    });
  } catch (error) {
    console.error("POST /driver/orders/:id/pickup-comm-request error:", error);
    return res.status(500).json({ success: false, message: "Failed to send communication request to dispatcher." });
  }
});

router.loadDriverDashboardData = loadDriverDashboardData;
router.computeDriverKpis = computeDriverKpis;
module.exports = router;
