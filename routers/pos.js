const express = require("express");
const router = express.Router();
const fs = require("fs");
const path = require("path");
const auth = require("../middelwer/auth");
const { upload } = require("../middelwer/multer");
const access = require("../middelwer/access");
const nodemailer = require("nodemailer");
let sendNotification = require("../middelwer/send");
var {
  DataDelete,
  DataUpdate,
  DataInsert,
  DataFind,
} = require("../middelwer/databaseQurey");
const { mySqlQury } = require("../middelwer/db");
const { paginateDataTable } = require("../middelwer/dataTableHelper");
const {
  getEffectiveReadySchedule,
  calculateReadyDateTime,
} = require("../middelwer/readyScheduleHelper");
const {
  attachPosImageMeta,
  getEffectivePosImageSize,
  getEffectiveShowPosAddonTotal,
} = require("../middelwer/posImageHelper");
const {
  getActiveGenders,
  resolveActiveGender,
} = require("../middelwer/genderHelper");
const {
  parseItemAddons,
  calculateItemAddonLineTotal,
  recalcCartAddonAndTotals,
  recalcOrderAddonAndTotals,
} = require("../middelwer/itemAddonsHelper");
const { resolveAddonUnitPriceForItem } = require("../middelwer/addonJobPriceHelper");
const {
  broadcastCalendarChange,
} = require("../middelwer/calendarBroadcaster");
const {
  closeOrderRackHistory,
} = require("../middelwer/rackHistoryHelper");
const {
  computeOrderPaymentStatus,
  getOrderPaymentHistory,
  recordOrderPayment,
} = require("../middelwer/orderPaymentHelper");
const {
  roundMoney,
  requireStaffOrAdmin,
  resolveUserStoreScope,
  assertOrderStoreAccess,
  canCollectOrderPayment,
  canEditOrders,
  canVoidOrders,
  checkOrderFinancialEditable,
  hasOrderEverReceivedDeposit,
  parsePositiveNumber,
  parseNonNegativeNumber,
  validateCouponForStore,
} = require("../middelwer/posSecurityHelper");
const {
  logSecurityAuditEvent,
  trackOrderInvoicePrint,
} = require("../middelwer/auditLogHelper");
const pos2Router = require("./pos2");
const {
  dispatchCustomerNotification,
  isRoutePickupOrderType,
  getOrderCommunicationLogs,
  hasOrderChannelAlreadySent,
  recordCommunicationLog,
  resolveCustomerCommunicationPreference,
} = require("../services/notificationService");
const OrderTypes = require("../public/js/shared/orderTypes");

function canOverridePosPriceDiscount(accessdata) {
  if (!accessdata || accessdata.logas === "custmor") return false;
  if (accessdata.logas === "master" || accessdata.roll?.rollType === "master") {
    return true;
  }
  return Boolean(
    accessdata.roll?.pos_price_discount_override &&
      String(accessdata.roll.pos_price_discount_override).includes("edit")
  );
}

function formatMySQLDateTime(d, fallbackTime = "16:00:00") {
  if (!d) return null;
  if (typeof d === "string") {
    let trimmed = d.trim();
    if (trimmed.includes(" ") || trimmed.includes("T")) {
      let dt = new Date(trimmed);
      if (!isNaN(dt.getTime())) {
        let Y = dt.getFullYear();
        let M = String(dt.getMonth() + 1).padStart(2, "0");
        let D = String(dt.getDate()).padStart(2, "0");
        let H = String(dt.getHours()).padStart(2, "0");
        let m = String(dt.getMinutes()).padStart(2, "0");
        let s = String(dt.getSeconds()).padStart(2, "0");
        return `${Y}-${M}-${D} ${H}:${m}:${s}`;
      }
    } else {
      let t = fallbackTime.trim();
      if (t.length === 5) t += ":00";
      return `${trimmed} ${t}`;
    }
  } else if (d instanceof Date && !isNaN(d.getTime())) {
    let Y = d.getFullYear();
    let M = String(d.getMonth() + 1).padStart(2, "0");
    let D = String(d.getDate()).padStart(2, "0");
    let H = String(d.getHours()).padStart(2, "0");
    let m = String(d.getMinutes()).padStart(2, "0");
    let s = String(d.getSeconds()).padStart(2, "0");
    return `${Y}-${M}-${D} ${H}:${m}:${s}`;
  }
  return String(d);
}

const GARMENT_COLOR_HEX_MAP = {
  black: "#000000",
  white: "#FFFFFF",
  gray: "#808080",
  charcoal: "#36454F",
  navy: "#000080",
  blue: "#2563EB",
  "light blue": "#93C5FD",
  red: "#DC2626",
  burgundy: "#800020",
  pink: "#F472B6",
  purple: "#800080",
  lavender: "#E6E6FA",
  green: "#16A34A",
  olive: "#808000",
  yellow: "#EAB308",
  orange: "#F97316",
  brown: "#8B4513",
  beige: "#F5F5DC",
  cream: "#FFFDD0",
  khaki: "#C3B091",
  "multi-color": "#EF4444",
  other: "#94A3B8",
  unknown: "#64748B"
};

function resolveColorHex(colorName) {
  if (!colorName) return null;
  const lower = String(colorName).trim().toLowerCase();
  return GARMENT_COLOR_HEX_MAP[lower] || (colorName.startsWith("#") ? colorName : null);
}

const { generateOrderId } = require("../middelwer/orderIdHelper");

async function idfororder(storeId) {
  return await generateOrderId(storeId);
}

async function getStaffScope(userId, loginas) {
  if (loginas == 0) return { isStaff: false, staffStoreId: null };
  const adminData = await DataFind(
    `SELECT store_ID, is_staff FROM tbl_admin WHERE id = ${userId}`,
  );
  const isStaff = adminData.length > 0 && adminData[0].is_staff != 0;
  const staffStoreId = isStaff ? adminData[0].store_ID : null;
  return { isStaff, staffStoreId };
}

async function validateOrderCustomer(rawCustomerId) {
  const cleanId = parseInt(rawCustomerId, 10) || 0;
  if (cleanId <= 0) return null;
  const rows = await DataFind(
    `SELECT id, name, store_ID, delet_flage FROM tbl_customer WHERE id = ? AND delet_flage != '1' LIMIT 1`,
    [cleanId],
  );
  if (!rows || rows.length === 0) return null;
  const cust = rows[0];
  const lowerName = String(cust.name || "").trim().toLowerCase();
  if (
    lowerName.includes("walk in") ||
    lowerName.includes("walk-in") ||
    lowerName.includes("walkin")
  ) {
    return null;
  }
  return cust;
}

async function getStoreScopedCustomers(storeId) {
  if (!storeId || storeId == "0" || storeId == "") return [];
  return await DataFind(`
    SELECT 
      tbl_customer.id, 
      tbl_customer.name, 
      tbl_customer.first_name, 
      tbl_customer.last_name, 
      tbl_customer.number, 
      tbl_customer.email, 
      tbl_customer.username, 
      tbl_customer.customer_type, 
      tbl_customer.address, 
      tbl_customer.city, 
      tbl_customer.state, 
      tbl_customer.zipcode, 
      tbl_customer.memo, 
      tbl_customer.taxnumber, 
      tbl_customer.communication_preference_id,
      tbl_customer.sms_opt_in,
      COALESCE(tbl_communication_preferences.code, 'not_set') AS communication_preference_code,
      COALESCE(tbl_communication_preferences.name, 'Not Set') AS communication_preference_name,
      tbl_store.name AS store_name,
      COALESCE(ord_stats.total_orders, 0) AS total_orders,
      COALESCE(ord_stats.unpaid_orders, 0) AS unpaid_orders,
      COALESCE(ord_stats.unpaid_amount, 0) AS unpaid_amount
    FROM 
      tbl_customer
    LEFT JOIN 
      tbl_store ON tbl_customer.store_ID = tbl_store.id
    LEFT JOIN
      tbl_communication_preferences ON tbl_customer.communication_preference_id = tbl_communication_preferences.id
    LEFT JOIN (
      SELECT 
        customer_id,
        COUNT(CASE WHEN COALESCE(order_status, 1) NOT IN (6, 8) THEN 1 END) AS total_orders,
        COALESCE(SUM(CASE WHEN COALESCE(order_status, 1) NOT IN (6, 8) AND balance_amount > 0 THEN 1 ELSE 0 END), 0) AS unpaid_orders,
        COALESCE(SUM(CASE WHEN COALESCE(order_status, 1) NOT IN (6, 8) AND balance_amount > 0 THEN balance_amount ELSE 0 END), 0) AS unpaid_amount
      FROM tbl_order
      GROUP BY customer_id
    ) ord_stats ON ord_stats.customer_id = tbl_customer.id
    WHERE 
      tbl_customer.approved = 1 
      AND tbl_customer.delet_flage = 0 
      AND tbl_customer.store_ID = '${storeId}'
      AND LOWER(COALESCE(tbl_customer.name, '')) NOT LIKE '%walk%in%'
      AND LOWER(COALESCE(tbl_customer.name, '')) NOT LIKE '%walkin%'
    ORDER BY tbl_customer.last_name ASC, tbl_customer.first_name ASC, tbl_customer.name ASC
  `);
}

router.get("/pos-2", auth, (req, res) => {
  return res.redirect("/pos-2");
});

// Legacy /admin/pos removed — redirect cleanly to the single POS (/pos-2)
router.get("/pos", auth, (req, res) => {
  return res.redirect("/pos-2");
});

// Calculate Ready Schedule Endpoint
router.get("/calculate_ready_schedule", auth, async (req, res) => {
  try {
    const storeId = req.query.store_id || req.user.store || 0;
    const orderDate = req.query.order_date || new Date();
    const schedule = await getEffectiveReadySchedule(storeId);
    const result = calculateReadyDateTime(orderDate, schedule);
    return res.status(200).json({
      success: true,
      schedule,
      result,
    });
  } catch (error) {
    console.error("Error calculating ready schedule:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.get("/edit/:id", auth, async (req, res) => {
  const redirectWithReason = (reason, fallback = "/order/list") => {
    req.flash("pos_edit_error", String(reason || "Unable to open order in POS."));
    const ref = req.get("Referrer");
    if (ref && !ref.includes("/admin/edit/")) {
      return res.redirect(ref);
    }
    return res.redirect(fallback);
  };

  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);

    if (!requireStaffOrAdmin(req, res, accessdata, { json: false, redirectTo: "/" })) {
      return;
    }

    const scope = await resolveUserStoreScope(req.user, accessdata);
    if (!canEditOrders(accessdata, scope)) {
      return redirectWithReason("You do not have permission (Orders: Edit) to open or edit orders in POS.");
    }

    const editOrderId = parseInt(req.params.id, 10);
    if (!Number.isInteger(editOrderId) || editOrderId <= 0) {
      return redirectWithReason("Invalid order ID.");
    }

    const order_date = await mySqlQury(
      `SELECT tbl_order.*, (select tbl_store.name from tbl_store where tbl_order.store_id = tbl_store.id) as store_name,
              (select tbl_customer.name from tbl_customer where tbl_order.customer_id = tbl_customer.id) as customer_name
       FROM tbl_order WHERE id = ?`,
      [editOrderId],
    );
    if (!order_date || order_date.length === 0) {
      return redirectWithReason("Order not found.");
    }

    if (!assertOrderStoreAccess(order_date[0], scope)) {
      return redirectWithReason(
        `You are not authorized to open Order #${order_date[0].order_id} in POS because it belongs to another store (${order_date[0].store_name || "Store #" + order_date[0].store_id}).`
      );
    }

    if (Number(order_date[0].order_status) === 6) {
      return redirectWithReason(
        `Order #${order_date[0].order_id} is Voided/Cancelled and cannot be edited in POS.`
      );
    }

    order_date[0].addon_data = order_date[0].addon_data || "";

    var cartservice = [];
    if (
      order_date[0].service_list &&
      order_date[0].service_list.trim().length > 0
    ) {
      cartservice = await DataFind(
        "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
          order_date[0].service_list +
          "')",
      );
    }

    var addonlist = await DataFind(
      `SELECT * FROM tbl_addons WHERE status = 0 AND (store_ID='${order_date[0].store_id}' OR store_id = 0 OR store_id IS NULL)`,
    );
    if (!addonlist || addonlist.length === 0) {
      addonlist = await DataFind(`SELECT * FROM tbl_addons WHERE status = 0`);
    }

    const targetStoreId = Number(order_date[0].store_id) || 0;

    // Load POS-2 Job Type Tree and Priced Services for Edit Order mode
    const { fetchStoreJobTypesTree, buildJobTypeBreadcrumb, fetchPricedServicesForJobType } = pos2Router._helpers;
    let jobTypeTree = [];
    let activeJobType = null;
    let activeJobTypeBreadcrumb = [];
    let service_list = [];

    let subTypeFilters = [];
    let hasSubTypeItems = false;

    if (targetStoreId > 0) {
      const jtData = await fetchStoreJobTypesTree(targetStoreId);
      jobTypeTree = jtData.tree || [];
      const jobTypeRows = jtData.rows || [];

      const orderJtId = Number(order_date[0].job_type_id) || 0;
      let matched = orderJtId > 0 ? jobTypeRows.find((r) => Number(r.id) === orderJtId) : null;
      if (!matched) {
        matched = jobTypeRows.find((r) => !r.parent_id) || jobTypeRows[0] || null;
      }

      if (matched) {
        const pricedResult = await fetchPricedServicesForJobType(targetStoreId, matched.id, jobTypeRows);
        service_list = (pricedResult && pricedResult.services) ? pricedResult.services : [];
        subTypeFilters = (pricedResult && pricedResult.subTypeFilters) ? pricedResult.subTypeFilters : [];
        hasSubTypeItems = Boolean(pricedResult && pricedResult.hasSubTypeItems);
        activeJobType = {
          id: Number(matched.id),
          name: matched.name,
          pricedCount: service_list.length,
          store_id: Number(matched.store_id),
        };
        activeJobTypeBreadcrumb = buildJobTypeBreadcrumb(jobTypeRows, matched.id);
      }
    }

    const readySchedule = await getEffectiveReadySchedule(targetStoreId);

    const customer_types = await DataFind(
      "SELECT * FROM tbl_customer_type WHERE status = 1 ORDER BY id ASC",
    );
    const communication_preferences = await DataFind(
      "SELECT * FROM tbl_communication_preferences WHERE status = 1 ORDER BY sort_order ASC",
    ).catch(() => []);

    let storePrinterConfig = null;
    let overrideRatePercent = 10;
    if (targetStoreId) {
      const spRows = await DataFind(
        `SELECT printing_server_url, invoice_printer_name, invoice_printer_format, tag_printer_name, tag_printer_format, silent_print_enabled, printer_auto_cut, printer_open_cash_drawer, printer_copies, override_rate_percent FROM tbl_store WHERE id = '${targetStoreId}' LIMIT 1`,
      );
      if (spRows.length > 0) {
        storePrinterConfig = spRows[0];
        if (spRows[0].override_rate_percent !== undefined && spRows[0].override_rate_percent !== null) {
          overrideRatePercent = parseFloat(spRows[0].override_rate_percent);
        }
      }
    }

    const customerList = await getStoreScopedCustomers(targetStoreId, true);
    const storeList = await DataFind(
      "SELECT id, name, override_rate_percent FROM tbl_store WHERE status=1 AND delete_flage=0",
    );

    const cart = {
      ...order_date[0],
      isEdit: true,
      balance: Number(order_date[0].balance_amount) || 0,
      addon_id: String(order_date[0].addon_data || ""),
      sub_total: Number(order_date[0].sub_total) || 0,
      addon_price: Number(order_date[0].addon_price) || 0,
      coupon_discount: Number(order_date[0].coupon_discount) || 0,
      tax_amount: Number(order_date[0].tax_amount) || 0,
      gross_total: Number(order_date[0].gross_total) || 0,
      paid_amount: Number(order_date[0].paid_amount) || 0,
      tax: order_date[0].tax || 0,
      order_item: cartservice || [],
    };

    const posImageSize = await getEffectivePosImageSize(targetStoreId);
    const showPosAddonTotal = await getEffectiveShowPosAddonTotal(targetStoreId);
    const genderList = await getActiveGenders();
    const currentOrderStatusId = Number(order_date[0].order_status) || 1;
    const depositInfo = await hasOrderEverReceivedDeposit(order_date[0]);
    const hasAnyDeposit = Boolean(depositInfo && depositInfo.hasDeposit);
    const excludedStatusIds = hasAnyDeposit ? "6, 7, 8, 9, 10" : "7, 8, 9, 10";
    const orderStatusList = await mySqlQury(
      `SELECT id, status FROM tbl_orderstatus WHERE id NOT IN (${excludedStatusIds}) OR id = ? ORDER BY id ASC`,
      [currentOrderStatusId],
    );

    res.render("pos", {
      isPos2: true,
      posBaseUrl: "/pos-2",
      hasAnyDeposit,
      jobTypeTree,
      activeJobType,
      activeJobTypeBreadcrumb,
      subTypeFilters,
      hasSubTypeItems,
      shouldOpenJobTypeModal: false,
      posImageSize,
      showPosAddonTotal,
      genderList,
      storePrinterConfig,
      overrideRatePercent,
      canOverridePriceDiscount: canOverridePosPriceDiscount(accessdata),
      login: scope.isMaster ? "master" : (scope.isStaff ? "staff" : "store"),
      storeList,
      customer_types,
      communication_preferences: communication_preferences || [],
      service_list: service_list || [],
      ismulty: false,
      customerList: customerList || [],
      addonlist: addonlist || [],
      cartservice: cartservice || [],
      cart,
      accessdata,
      readySchedule,
      isStaff: scope.isStaff || false,
      staffStoreId: scope.assignedStoreId || null,
      staffStoreName: order_date[0].store_name || "",
      showStoreSelect: false,
      assignedStoreId: targetStoreId,
      assignedStoreName: order_date[0].store_name || "Main Store",
      isMaster: scope.isMaster,
      isDefaultCustomerEnabled: false,
      language: req.language_data,
      language_name: req.language_name,
      splite_id: [],
      isEdit: true,
      order_date,
      orderStatusList: orderStatusList || [],
      paymentStatus: computeOrderPaymentStatus(cart.gross_total, cart.paid_amount, cart.balance),
    });
  } catch (error) {
    console.error("Error in /edit/:id:", error);
    return redirectWithReason(
      "Unable to open order in POS: " + (error && error.message ? error.message : "Unexpected server error")
    );
  }
});

// when store change
// service list from store id
router.get("/servicelist/:id", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const adminData = await DataFind(
      `SELECT store_ID, is_staff FROM tbl_admin WHERE id = ${id}`,
    );
    const isStaff = adminData.length > 0 && adminData[0].is_staff != 0;
    const assignedStore =
      adminData.length > 0 &&
      adminData[0].store_ID &&
      String(adminData[0].store_ID) !== "0"
        ? String(adminData[0].store_ID)
        : store
          ? String(store)
          : "";
    const rolldetail = await DataFind(`
      SELECT sr.*, r.roll_status, r.rollType 
      FROM tbl_staff_roll sr
      JOIN tbl_roll r ON sr.main_roll_id = r.id
      WHERE sr.id = ${roll}
    `);
    const isMaster =
      rolldetail &&
      rolldetail.length > 0 &&
      rolldetail[0].rollType === "master" &&
      !isStaff &&
      (!adminData[0] ||
        !adminData[0].store_ID ||
        String(adminData[0].store_ID) === "0");

    let storeid = req.params.id;
    if (!isMaster && assignedStore) {
      storeid = assignedStore;
    }
    const safeStoreId = parseInt(storeid) || 0;
    var service_list = await DataFind(
      " SELECT * FROM tbl_services WHERE status=0 AND store_ID=" +
        safeStoreId +
        " ORDER BY sequence_no ASC, id ASC",
    );
    const posImageSize = await getEffectivePosImageSize(safeStoreId);
    await attachPosImageMeta(service_list, safeStoreId, posImageSize);

    res.status(200).json({ service_list, pos_image_size: posImageSize });
  } catch (error) {
    console.log(error);
    res.status(500).json({ error: "Internal Server Error" });
  }
});

// get Addon on store change and store id in cart
router.get("/addonlist/:id", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const adminData = await DataFind(
      `SELECT store_ID, is_staff FROM tbl_admin WHERE id = ${id}`,
    );
    const isStaff = adminData.length > 0 && adminData[0].is_staff != 0;
    const assignedStore =
      adminData.length > 0 &&
      adminData[0].store_ID &&
      String(adminData[0].store_ID) !== "0"
        ? String(adminData[0].store_ID)
        : store
          ? String(store)
          : "";
    const rolldetail = await DataFind(`
      SELECT sr.*, r.roll_status, r.rollType 
      FROM tbl_staff_roll sr
      JOIN tbl_roll r ON sr.main_roll_id = r.id
      WHERE sr.id = ${roll}
    `);
    const isMaster =
      rolldetail &&
      rolldetail.length > 0 &&
      rolldetail[0].rollType === "master" &&
      !isStaff &&
      (!adminData[0] ||
        !adminData[0].store_ID ||
        String(adminData[0].store_ID) === "0");

    let storeid = req.params.id;
    if (!isMaster && assignedStore) {
      storeid = assignedStore;
    }
    const safeStoreId = parseInt(storeid) || 0;

    var addon_list = await DataFind(
      " SELECT * FROM tbl_addons WHERE status=0 AND store_ID=" +
        safeStoreId +
        "",
    );

    var tax = await DataFind(
      "SELECT tax_percent, override_rate_percent FROM tbl_store WHERE id=" + safeStoreId + "",
    );
    const taxVal = tax.length > 0 ? tax[0].tax_percent : 0;
    const overrideRatePercent =
      tax.length > 0 && tax[0].override_rate_percent !== undefined && tax[0].override_rate_percent !== null
        ? parseFloat(tax[0].override_rate_percent)
        : 10;

    await DataUpdate(
      `tbl_cart`,
      `store_id=${safeStoreId}, tax=${taxVal}, customer_id='0'`,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );

    const showPosAddonTotal = await getEffectiveShowPosAddonTotal(safeStoreId);
    res.status(200).json({ addon_list, cart: cart[0], override_rate_percent: overrideRatePercent, show_pos_addon_total: showPosAddonTotal });
  } catch (error) {
    console.log(error);
    res.status(500).json({ error: "Internal Server Error" });
  }
});

// customer list
router.get("/customerlist/:id", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const adminData = await DataFind(
      `SELECT store_ID, is_staff FROM tbl_admin WHERE id = ${id}`,
    );
    const isStaff = adminData.length > 0 && adminData[0].is_staff != 0;
    const assignedStore =
      adminData.length > 0 &&
      adminData[0].store_ID &&
      String(adminData[0].store_ID) !== "0"
        ? String(adminData[0].store_ID)
        : store
          ? String(store)
          : "";
    const rolldetail = await DataFind(`
      SELECT sr.*, r.roll_status, r.rollType 
      FROM tbl_staff_roll sr
      JOIN tbl_roll r ON sr.main_roll_id = r.id
      WHERE sr.id = ${roll}
    `);
    const isMaster =
      rolldetail &&
      rolldetail.length > 0 &&
      rolldetail[0].rollType === "master" &&
      !isStaff &&
      (!adminData[0] ||
        !adminData[0].store_ID ||
        String(adminData[0].store_ID) === "0");

    let storeid = req.params.id;
    if (!isMaster && assignedStore) {
      storeid = assignedStore;
    }
    if (!storeid || storeid === "null" || storeid === "0") {
      storeid = store;
    }
    const safeStoreId = parseInt(storeid) || 0;

    const customerList = await getStoreScopedCustomers(safeStoreId);

    // Never auto-select any default/walk-in customer; customer remains unselected (0) until chosen explicitly.
    await DataUpdate(
      `tbl_cart`,
      `customer_id='0', store_id='${safeStoreId}'`,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    res.status(200).json({
      customerList,
      defaultCustomerId: 0,
      isStaff,
      defaultCustomerEnabled: false,
    });
  } catch (error) {
    console.log(error);
    res.status(500).json({ error: "Internal Server Error" });
  }
});

// add service to cart
router.post("/addservicelist", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const serviceid = req.body.serviceid.split(",")[0];
    const rawServiceName = req.body.serviceid.split(",")[1] || "";
    const serviceimage = req.body.serviceid.split(",")[2] || "";
    let servicePieces = parseInt(req.body.serviceid.split(",")[3]);
    if (!servicePieces || isNaN(servicePieces) || servicePieces < 1) {
      const svc = await DataFind(
        `SELECT no_of_items FROM tbl_services WHERE id = ${parseInt(serviceid) || 0}`,
      );
      servicePieces =
        svc && svc.length > 0 && svc[0].no_of_items
          ? parseInt(svc[0].no_of_items)
          : 1;
    }

    const servicetypeid = req.body.servicetype.split(",")[0];
    const servicetypeprice = req.body.servicetype.split(",")[1];
    const rawServiceTypeName = req.body.servicetype.split(",")[2] || "";

    const safeServiceName = rawServiceName.replace(/'/g, "''");
    const safeServiceTypeName = rawServiceTypeName.replace(/'/g, "''");

    const servicelist = await DataInsert(
      "tbl_cart_servicelist",
      "service_id, service_type_id, service_type_price, original_rate, item_value, service_quntity, service_color, service_name, service_type_name, service_img, no_of_items, garment_pattern",
      `${serviceid}, ${servicetypeid}, ${servicetypeprice}, ${servicetypeprice}, 0, 1, '#000000', '${safeServiceName}', '${safeServiceTypeName}', '${serviceimage}', ${servicePieces}, 'Solid'`,
      req.hostname,
      req.protocol,
    );

    if (servicelist === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    // const cartupdate = await DataFind(
    //   "UPDATE tbl_cart SET service_list_id=CONCAT(service_list_id,'," +
    //     servicelist.insertId +
    //     "'),sub_total= ROUND(sub_total + " +
    //     servicetypeprice +
    //     ",2), tax_amount =ROUND((sub_total + addon_price - coupon_discount - extra_discount) * (tax/ 100),2), gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance = ROUND(gross_total - paid_amount,2)  WHERE created_by='" +
    //     loginas +
    //     "," +
    //     id +
    //     "'"
    // );

    const cartupdate = await DataUpdate(
      `tbl_cart`,
      `
    service_list_id = CONCAT(service_list_id, ',${servicelist.insertId}'),
    sub_total = ROUND(sub_total + ${servicetypeprice}, 2),
    tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * (tax / 100), 2),
    gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
    balance = ROUND(gross_total - paid_amount, 2)
  `,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cartupdate == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        cart[0].service_list_id +
        "')",
    );

    res.status(200).json({ cart: cart[0], cartservice, loginas });
  } catch (error) {
    console.log(error);
    return res.status(500).json({ error: error.message });
  }
});

// edit service to cart
router.post("/editservicelist", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (!requireStaffOrAdmin(req, res, accessdata, { json: true })) return;

    const scope = await resolveUserStoreScope(req.user, accessdata);
    if (!canEditOrders(accessdata, scope)) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to edit orders.",
      });
    }

    const orderId = parseInt(req.body.order_id, 10);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid order ID." });
    }

    const old_order_date = await mySqlQury(
      "SELECT * FROM tbl_order WHERE id = ? LIMIT 1",
      [orderId],
    );
    if (!old_order_date || old_order_date.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found." });
    }

    if (!assertOrderStoreAccess(old_order_date[0], scope)) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to modify orders from another store.",
      });
    }

    const editLock = checkOrderFinancialEditable(old_order_date[0], scope);
    if (!editLock.allowed) {
      return res.status(403).json({ success: false, message: editLock.message });
    }

    const svcParts = String(req.body.serviceid || "").split(",");
    const typeParts = String(req.body.servicetype || "").split(",");
    const serviceid = parseInt(svcParts[0], 10);
    const rawServiceName = svcParts[1] || "";
    const serviceimage = svcParts[2] || "";
    let servicePieces = parseInt(svcParts[3], 10);
    if (!Number.isInteger(serviceid) || serviceid <= 0) {
      return res.status(400).json({ success: false, message: "Invalid service item." });
    }
    if (!servicePieces || isNaN(servicePieces) || servicePieces < 1) {
      const svc = await mySqlQury(
        "SELECT no_of_items FROM tbl_services WHERE id = ? LIMIT 1",
        [serviceid],
      );
      servicePieces =
        svc && svc.length > 0 && svc[0].no_of_items
          ? parseInt(svc[0].no_of_items, 10)
          : 1;
    }

    const servicetypeid = parseInt(typeParts[0], 10);
    const servicetypeprice = parseNonNegativeNumber(typeParts[1]);
    const rawServiceTypeName = typeParts[2] || "";
    if (!Number.isInteger(servicetypeid) || servicetypeid <= 0 || servicetypeprice === null) {
      return res.status(400).json({ success: false, message: "Invalid service type or price." });
    }
    const cleanPrice = roundMoney(servicetypeprice);

    const safeServiceName = rawServiceName.replace(/'/g, "''");
    const safeServiceTypeName = rawServiceTypeName.replace(/'/g, "''");
    const safeServiceImage = serviceimage.replace(/'/g, "''");

    const servicelist = await DataInsert(
      `tbl_cart_servicelist`,
      `service_id,service_type_id,service_type_price,original_rate,item_value,service_quntity,service_color,service_name,service_type_name,service_img,no_of_items,garment_pattern`,
      `${serviceid},${servicetypeid},${cleanPrice},${cleanPrice},0,1,'#000000','${safeServiceName}','${safeServiceTypeName}','${safeServiceImage}',${servicePieces},'Solid'`,
      req.hostname,
      req.protocol,
    );

    if (servicelist == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const store_data = await mySqlQury(
      "SELECT * FROM tbl_store WHERE id = ? LIMIT 1",
      [old_order_date[0].store_id],
    );
    const shopCommission = store_data && store_data[0] ? Number(store_data[0].shop_commission) || 0 : 0;

    let currentList = (old_order_date[0].service_list || "")
      .toString()
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s && s !== "0");
    currentList.push(servicelist.insertId.toString());
    const updatedListStr = currentList.join(",");

    let updateOrder = await DataUpdate(
      `tbl_order`,
      `
    service_list = '${updatedListStr}',
    sub_total = ROUND(sub_total + ${cleanPrice}, 2),
    tax_amount = ROUND(GREATEST(0, sub_total + addon_price - coupon_discount) * (COALESCE(tax, 0) / 100), 2),
    gross_total = ROUND(GREATEST(0, sub_total + tax_amount + addon_price - coupon_discount - extra_discount), 2),
    balance_amount = ROUND(GREATEST(0, gross_total - paid_amount), 2),
    master_comission = ROUND((gross_total * ${shopCommission}) / 100, 2)
  `,
      `id='${old_order_date[0].id}'`,
      req.hostname,
      req.protocol,
    );

    if (updateOrder == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const order_date = await mySqlQury(
      "SELECT * FROM tbl_order WHERE id = ? LIMIT 1",
      [orderId],
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        order_date[0].service_list +
        "')",
    );

    res.status(200).json({ order_date: order_date[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// edit remove service to cart
router.post("/edit_removeservicelist", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (!requireStaffOrAdmin(req, res, accessdata, { json: true })) return;

    const scope = await resolveUserStoreScope(req.user, accessdata);
    if (!canEditOrders(accessdata, scope)) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to edit orders.",
      });
    }

    const serviceId = parseInt(req.body.service_id, 10);
    const orderId = parseInt(req.body.order_id, 10);
    if (!Number.isInteger(serviceId) || serviceId <= 0 || !Number.isInteger(orderId) || orderId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid order or item ID." });
    }

    const old_order_date = await mySqlQury(
      "SELECT * FROM tbl_order WHERE id = ? LIMIT 1",
      [orderId],
    );
    if (!old_order_date || old_order_date.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found." });
    }

    if (!assertOrderStoreAccess(old_order_date[0], scope)) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to modify orders from another store.",
      });
    }

    const editLock = checkOrderFinancialEditable(old_order_date[0], scope);
    if (!editLock.allowed) {
      return res.status(403).json({ success: false, message: editLock.message });
    }

    let currentList = (old_order_date[0].service_list || "")
      .toString()
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!currentList.includes(String(serviceId))) {
      return res.status(404).json({ success: false, message: "Item does not belong to this order." });
    }

    const service = await mySqlQury(
      "SELECT * FROM tbl_cart_servicelist WHERE id = ? LIMIT 1",
      [serviceId],
    );
    if (!service || service.length === 0) {
      return res.status(404).json({ success: false, message: "Order item not found." });
    }

    const store_data = await mySqlQury(
      "SELECT * FROM tbl_store WHERE id = ? LIMIT 1",
      [old_order_date[0].store_id],
    );

    const diff = roundMoney(
      parseFloat(service[0].service_type_price) *
        parseFloat(service[0].service_quntity),
    );
    const itemAddonDiff = roundMoney(service[0].addon_price || 0);
    const oldGross = roundMoney(old_order_date[0].gross_total);
    const paidAmt = roundMoney(old_order_date[0].paid_amount);

    const projectedSub = roundMoney(Math.max(0, roundMoney(old_order_date[0].sub_total) - diff));
    const projectedAddon = roundMoney(Math.max(0, roundMoney(old_order_date[0].addon_price) - itemAddonDiff));
    const projectedTax = roundMoney(
      (projectedSub + projectedAddon) * (parseFloat(old_order_date[0].tax) / 100),
    );
    const projectedGross = roundMoney(
      projectedSub + projectedTax + projectedAddon - roundMoney(old_order_date[0].extra_discount),
    );

    if (paidAmt > 0.009 && projectedGross < paidAmt - 0.009) {
      return res.status(400).json({
        success: false,
        message: `Cannot remove item: new order total (${projectedGross.toFixed(2)}) would be less than already paid amount (${paidAmt.toFixed(2)}). Void a payment first.`,
      });
    }

    currentList = currentList.filter((sId) => sId != String(serviceId));
    const updatedListStr = currentList.join(",");
    const shopCommission = store_data && store_data[0] ? Number(store_data[0].shop_commission) || 0 : 0;

    const orderupdate = await DataUpdate(
      `tbl_order`,
      `
        coupon_id = '0',
        coupon_discount = '0',
        service_list = '${updatedListStr}',
        sub_total = ROUND(GREATEST(0, sub_total - ${diff}), 2),
        tax_amount = ROUND((sub_total + addon_price - coupon_discount) * tax / 100, 2),
        gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
        balance_amount = ROUND(gross_total - paid_amount, 2),
        master_comission = ROUND((gross_total * ${shopCommission}) / 100, 2)
      `,
      `id='${orderId}'`,
      req.hostname,
      req.protocol,
    );

    if (orderupdate == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    if (
      (await DataDelete(
        `tbl_cart_servicelist`,
        `id = '${serviceId}'`,
        req.hostname,
        req.protocol,
      )) == -1
    ) {
      req.flash("error", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const removedItemAddons = parseItemAddons(service[0].addons_json);
    if (removedItemAddons.length > 0 || itemAddonDiff > 0) {
      await recalcOrderAddonAndTotals(orderId, req.hostname, req.protocol);
    }

    const order_date = await mySqlQury(
      "SELECT * FROM tbl_order WHERE id = ? LIMIT 1",
      [orderId],
    );

    logSecurityAuditEvent({
      storeId: Number(old_order_date[0].store_id) || 0,
      orderId: orderId,
      orderCode: old_order_date[0].order_id,
      eventType: "item_removed",
      severity: paidAmt > 0 ? "high" : "warning",
      req,
      accessdata,
      amountBefore: oldGross,
      amountAfter: order_date && order_date[0] ? roundMoney(order_date[0].gross_total) : projectedGross,
      reason: `Removed item "${service[0].service_name || "Item"}" (qty ${service[0].service_quntity}, rate ${service[0].service_type_price})`,
      metadata: {
        removed_service_list_id: serviceId,
        service_name: service[0].service_name || "",
        qty: Number(service[0].service_quntity) || 0,
        unit_price: Number(service[0].service_type_price) || 0,
        line_diff: diff,
      },
    }).catch(() => {});

    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        order_date[0].service_list +
        "')",
    );
    res.status(200).json({ order_date: order_date[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// remove service to cart
router.get("/removeservicelist/:id", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const serviceid = req.params.id;

    const service = await DataFind(
      `SELECT * FROM tbl_cart_servicelist WHERE ID=${serviceid} `,
    );

    const diff = parseFloat(
      (
        parseFloat(service[0].service_type_price) *
        parseFloat(service[0].service_quntity)
      ).toFixed(2),
    );

    // const cartupdate = await DataFind(
    //   "UPDATE tbl_cart SET coupon_id='0', coupon_discount='0', service_list_id=REPLACE(service_list_id,'," +
    //     serviceid +
    //     "',''),sub_total= ROUND(sub_total - " +
    //     diff +
    //     ",2), tax_amount =ROUND((sub_total + addon_price - coupon_discount - extra_discount)*tax / 100,2), gross_total =ROUND( sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance =ROUND( gross_total - paid_amount,2) WHERE created_by='" +
    //     loginas +
    //     "," +
    //     id +
    //     "'"
    // );

    const cartupdate = await DataUpdate(
      `tbl_cart`,
      `
    coupon_id = '0',
    coupon_discount = '0',
    service_list_id = REPLACE(service_list_id, ',${serviceid}', ''),
    sub_total = ROUND(sub_total - ${diff}, 2),
    tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * tax / 100, 2),
    gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
    balance = ROUND(gross_total - paid_amount, 2)
  `,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cartupdate == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    // const deletservice = await DataFind(
    //   "DELETE FROM tbl_cart_servicelist WHERE id=" + serviceid + ""
    // );

    if (
      (await DataDelete(
        `tbl_cart_servicelist`,
        `id = '${serviceid}'`,
        req.hostname,
        req.protocol,
      )) == -1
    ) {
      req.flash("error", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    await recalcCartAddonAndTotals(`${loginas},${id}`, req.hostname, req.protocol);

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        cart[0].service_list_id +
        "')",
    );

    res.status(200).json({ cart: cart[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// get service type id from service
router.get("/getservicetype/:id", auth, async (req, res) => {
  try {
    const accessdata = await access(req.user);
    const serviceId = parseInt(req.params.id);
    if (!serviceId) {
      return res.status(200).json({ data: [], serviceid: "", accessdata });
    }
    const ServiceType = await DataFind(
      "SELECT id, store_ID, services_type_id, services_type_price, services_type_sequence, services_type_items, services_type_ready_time, name, image, no_of_items FROM tbl_services WHERE id = " +
        serviceId,
    );
    if (!ServiceType || ServiceType.length === 0) {
      return res.status(200).json({ data: [], serviceid: "", accessdata });
    }

    const s = ServiceType[0];
    const prices = (s.services_type_price || "")
      .toString()
      .split(",")
      .map((p) => p.trim());
    const types = (s.services_type_id || "")
      .toString()
      .split(",")
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
    const sequences = (s.services_type_sequence || "")
      .toString()
      .split(",")
      .map((sq) => sq.trim());
    const itemsList = (s.services_type_items || "")
      .toString()
      .split(",")
      .map((it) => it.trim());
    const readyTimes = (s.services_type_ready_time || "")
      .toString()
      .split(",")
      .map((rt) => rt.trim());
    const service =
      s.id +
      "," +
      (s.name || "") +
      "," +
      (s.image || "default.png") +
      "," +
      (s.no_of_items || 1);

    const typlist = [];
    const parsedTypeIds = types
      .map((t) => parseInt(t, 10))
      .filter((n) => Number.isInteger(n) && n > 0);
    const uniqueTypeIds = [...new Set(parsedTypeIds)];
    const jtMap = new Map();
    const stMap = new Map();
    if (uniqueTypeIds.length > 0) {
      const placeholders = uniqueTypeIds.map(() => "?").join(",");
      const [jtRows, stRows] = await Promise.all([
        mySqlQury(
          `SELECT id, name FROM tbl_job_types WHERE id IN (${placeholders}) AND store_id = ? AND (parent_id IS NULL OR parent_id = 0)`,
          [...uniqueTypeIds, parseInt(s.store_ID, 10) || 0],
        ),
        mySqlQury(
          `SELECT id, services_type FROM tbl_services_type WHERE id IN (${placeholders})`,
          uniqueTypeIds,
        ),
      ]);
      (jtRows || []).forEach((r) => jtMap.set(Number(r.id), r.name));
      (stRows || []).forEach((r) => stMap.set(Number(r.id), r.services_type));
    }
    for (let i = 0; i < types.length; i++) {
      const typeId = types[i];
      if (!typeId) continue;
      const numericId = parseInt(typeId, 10) || 0;
      const typeName = jtMap.get(numericId) || stMap.get(numericId) || "";
      if (typeName) {
        typlist.push({
          id: typeId,
          servicetype: typeName,
          price:
            prices[i] !== undefined && prices[i] !== "" ? prices[i] : "0.00",
          sequence: parseInt(sequences[i]) || i + 1,
          items: parseInt(itemsList[i]) || 1,
          ready_time: parseInt(readyTimes[i]) || 1440,
        });
      }
    }

    typlist.sort((a, b) => a.sequence - b.sequence);

    return res
      .status(200)
      .json({ data: typlist, serviceid: service, accessdata });
  } catch (error) {
    console.error("Error in /getservicetype/:id:", error);
    return res
      .status(500)
      .json({ error: error.message, data: [], serviceid: "" });
  }
});

// customer change save in cart & return customer intelligence stats
router.get("/newcustomerid/:id", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var customerid = req.params.id;
    const cleanCustomerId = String(customerid).trim().replace(/'/g, "\\'");

    let stats = {
      total_orders: 0,
      unpaid_orders: 0,
      unpaid_amount: 0,
      memo: "",
      communication_preference_id: null,
      communication_preference_code: "not_set",
      communication_preference_name: "Not Set",
      sms_opt_in: false,
    };

    let custType = "Counter • Counter";
    if (cleanCustomerId && cleanCustomerId !== "0" && cleanCustomerId !== "null" && cleanCustomerId !== "undefined") {
      const custData = await DataFind(`
        SELECT c.id, c.name, c.memo, c.customer_type, c.address, c.city, c.state, c.zipcode,
               c.communication_preference_id, c.sms_opt_in,
               cp.code AS communication_preference_code,
               cp.name AS communication_preference_name
        FROM tbl_customer c
        LEFT JOIN tbl_communication_preferences cp ON cp.id = c.communication_preference_id
        WHERE c.id='${cleanCustomerId}' LIMIT 1
      `);
      if (custData && custData.length > 0) {
        stats.memo = custData[0].memo || "";
        stats.communication_preference_id = custData[0].communication_preference_id || null;
        stats.communication_preference_code = custData[0].communication_preference_code || "not_set";
        stats.communication_preference_name = custData[0].communication_preference_name || "Not Set";
        stats.sms_opt_in = Number(custData[0].sms_opt_in) === 1;
        if (custData[0].customer_type) {
          custType = custData[0].customer_type;
        }
      }

      const orderStats = await DataFind(`
        SELECT 
          COUNT(CASE WHEN COALESCE(order_status, 1) NOT IN (6, 8) THEN 1 END) as total_orders, 
          COALESCE(SUM(CASE WHEN COALESCE(order_status, 1) NOT IN (6, 8) AND balance_amount > 0 THEN 1 ELSE 0 END), 0) as unpaid_orders, 
          COALESCE(SUM(CASE WHEN COALESCE(order_status, 1) NOT IN (6, 8) AND balance_amount > 0 THEN balance_amount ELSE 0 END), 0) as unpaid_amount 
        FROM tbl_order 
        WHERE customer_id = '${cleanCustomerId}'
      `);

      if (orderStats && orderStats.length > 0) {
        stats.total_orders = parseInt(orderStats[0].total_orders) || 0;
        stats.unpaid_orders = parseInt(orderStats[0].unpaid_orders) || 0;
        stats.unpaid_amount = parseFloat(orderStats[0].unpaid_amount) || 0;
      }
    }

    const cleanCustType = String(custType).replace(/'/g, "\\'");
    let cart = await DataUpdate(
      `tbl_cart`,
      `customer_id=${customerid}, order_type='${cleanCustType}'`,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cart == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    return res.status(200).json({ status: 200, success: true, stats, customer_type: custType });
  } catch (error) {
    console.error("Error in /newcustomerid:", error);
    return res.status(500).json({ status: 500, success: false, message: error.message });
  }
});

// Standalone Customer Stats & Memo lookup for POS
router.get("/customer-stats/:id", auth, async (req, res) => {
  try {
    const customerid = req.params.id;
    const cleanCustomerId = String(customerid).trim().replace(/'/g, "\\'");
    let stats = {
      total_orders: 0,
      unpaid_orders: 0,
      unpaid_amount: 0,
      memo: "",
      communication_preference_id: null,
      communication_preference_code: "not_set",
      communication_preference_name: "Not Set",
      sms_opt_in: false,
    };

    if (cleanCustomerId && cleanCustomerId !== "0" && cleanCustomerId !== "null" && cleanCustomerId !== "undefined") {
      const custData = await DataFind(`
        SELECT c.id, c.name, c.memo,
               c.communication_preference_id, c.sms_opt_in,
               cp.code AS communication_preference_code,
               cp.name AS communication_preference_name
        FROM tbl_customer c
        LEFT JOIN tbl_communication_preferences cp ON cp.id = c.communication_preference_id
        WHERE c.id='${cleanCustomerId}' LIMIT 1
      `);
      if (custData && custData.length > 0) {
        stats.memo = custData[0].memo || "";
        stats.communication_preference_id = custData[0].communication_preference_id || null;
        stats.communication_preference_code = custData[0].communication_preference_code || "not_set";
        stats.communication_preference_name = custData[0].communication_preference_name || "Not Set";
        stats.sms_opt_in = Number(custData[0].sms_opt_in) === 1;
      }

      const orderStats = await DataFind(`
        SELECT 
          COUNT(CASE WHEN COALESCE(order_status, 1) NOT IN (6, 8) THEN 1 END) as total_orders, 
          COALESCE(SUM(CASE WHEN COALESCE(order_status, 1) NOT IN (6, 8) AND balance_amount > 0 THEN 1 ELSE 0 END), 0) as unpaid_orders, 
          COALESCE(SUM(CASE WHEN COALESCE(order_status, 1) NOT IN (6, 8) AND balance_amount > 0 THEN balance_amount ELSE 0 END), 0) as unpaid_amount 
        FROM tbl_order 
        WHERE customer_id = '${cleanCustomerId}'
      `);

      if (orderStats && orderStats.length > 0) {
        stats.total_orders = parseInt(orderStats[0].total_orders) || 0;
        stats.unpaid_orders = parseInt(orderStats[0].unpaid_orders) || 0;
        stats.unpaid_amount = parseFloat(orderStats[0].unpaid_amount) || 0;
      }
    }

    return res.status(200).json({ success: true, stats });
  } catch (error) {
    console.error("Error fetching customer stats:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Complete Read-Only Customer Details & Recent Orders for POS Modal
router.get("/customer-details/:id", auth, async (req, res) => {
  try {
    const customerId = parseInt(req.params.id, 10) || 0;
    if (!customerId) {
      return res.status(400).json({
        success: false,
        message: "Please select a customer first.",
      });
    }

    const { id: userId, store, loginas } = req.user;
    const accessdata = await access(req.user);
    const isCustomerLogin = Number(loginas) === 0 || accessdata?.logas === "custmor";
    const isMaster = Boolean(accessdata?.logas === "master" || accessdata?.roll?.rollType === "master");

    if (isCustomerLogin && Number(userId) !== customerId) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to view this customer.",
      });
    }

    const custRows = await mySqlQury(
      `SELECT c.id, c.name, c.first_name, c.last_name,
              DATE_FORMAT(c.dob, '%Y-%m-%d') AS dob,
              c.number, c.email, c.address, c.city, c.state, c.zipcode,
              c.customer_type, c.communication_preference_id, c.sms_opt_in,
              c.memo, c.taxnumber, c.username, c.store_ID, c.approved,
              DATE_FORMAT(c.created_at, '%Y-%m-%d') AS created_at,
              cp.code AS communication_preference_code,
              cp.name AS communication_preference_name,
              COALESCE(s.name, '') AS store_name
       FROM tbl_customer c
       LEFT JOIN tbl_communication_preferences cp ON cp.id = c.communication_preference_id
       LEFT JOIN tbl_store s ON s.id = c.store_ID
       WHERE c.id = ?
       LIMIT 1`,
      [customerId]
    );

    if (!custRows || custRows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Customer not found.",
      });
    }

    const cust = custRows[0];
    if (!isMaster && !isCustomerLogin && Number(cust.store_ID) !== Number(store)) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to view customers from another store.",
      });
    }

    const statsRows = await mySqlQury(
      `SELECT
         COUNT(CASE WHEN COALESCE(order_status, 1) NOT IN (6, 8) THEN 1 END) AS total_orders,
         COALESCE(SUM(CASE WHEN COALESCE(order_status, 1) NOT IN (6, 8) AND balance_amount > 0 THEN 1 ELSE 0 END), 0) AS unpaid_orders,
         COALESCE(SUM(CASE WHEN COALESCE(order_status, 1) NOT IN (6, 8) AND balance_amount > 0 THEN balance_amount ELSE 0 END), 0) AS unpaid_amount,
         COALESCE(SUM(CASE WHEN COALESCE(order_status, 1) NOT IN (6, 8) THEN gross_total ELSE 0 END), 0) AS total_spent,
         COALESCE(SUM(CASE WHEN COALESCE(order_status, 1) NOT IN (6, 8) THEN paid_amount ELSE 0 END), 0) AS total_paid
       FROM tbl_order
       WHERE customer_id = ?`,
      [customerId]
    );

    const recentRows = await mySqlQury(
      `SELECT o.id, o.order_id, o.order_type,
              DATE_FORMAT(o.order_date, '%Y-%m-%d') AS order_date,
              DATE_FORMAT(o.ready_date, '%Y-%m-%d %H:%i') AS ready_date,
              DATE_FORMAT(o.delivery_date, '%Y-%m-%d') AS delivery_date,
              o.order_status,
              COALESCE(os.status, 'Pending') AS status_name,
              COALESCE(jt.name, '') AS job_type_name,
              o.gross_total, o.paid_amount, o.balance_amount,
              o.service_list
       FROM tbl_order o
       LEFT JOIN tbl_orderstatus os ON os.id = o.order_status
       LEFT JOIN tbl_job_types jt ON jt.id = o.job_type_id
       WHERE o.customer_id = ?
       ORDER BY o.id DESC
       LIMIT 20`,
      [customerId]
    );

    const canOpenInPos = !isCustomerLogin;
    const displayName =
      cust.last_name && cust.first_name
        ? `${cust.last_name}, ${cust.first_name}`
        : cust.name || "Customer";

    const st = (statsRows && statsRows[0]) || {};
    const recentOrders = (recentRows || []).map((o) => {
      const itemCount = String(o.service_list || "")
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean).length;
      return {
        id: Number(o.id),
        order_id: String(o.order_id || ""),
        order_type: String(o.order_type || ""),
        order_date: o.order_date || "",
        ready_date: o.ready_date || "",
        delivery_date: o.delivery_date || "",
        order_status: Number(o.order_status) || 0,
        status_name: String(o.status_name || "Pending"),
        job_type_name: String(o.job_type_name || ""),
        items_count: itemCount,
        gross_total: Number(o.gross_total) || 0,
        paid_amount: Number(o.paid_amount) || 0,
        balance_amount: Number(o.balance_amount) || 0,
        editUrl: canOpenInPos ? `/admin/edit/${o.id}` : null,
      };
    });

    return res.status(200).json({
      success: true,
      canOpenInPos,
      customer: {
        id: Number(cust.id),
        display_name: displayName,
        name: cust.name || "",
        first_name: cust.first_name || "",
        last_name: cust.last_name || "",
        dob: cust.dob || "",
        number: cust.number || "",
        email: cust.email || "",
        username: cust.username || "",
        address: cust.address || "",
        city: cust.city || "",
        state: cust.state || "",
        zipcode: cust.zipcode || "",
        customer_type: cust.customer_type || "",
        communication_preference_code: cust.communication_preference_code || "",
        communication_preference_name: cust.communication_preference_name || "Not Set",
        sms_opt_in: Number(cust.sms_opt_in) === 1,
        memo: cust.memo || "",
        taxnumber: cust.taxnumber || "",
        store_name: cust.store_name || "",
        approved: String(cust.approved) === "1",
        created_at: cust.created_at || "",
      },
      stats: {
        total_orders: parseInt(st.total_orders, 10) || 0,
        unpaid_orders: parseInt(st.unpaid_orders, 10) || 0,
        unpaid_amount: parseFloat(st.unpaid_amount) || 0,
        total_spent: parseFloat(st.total_spent) || 0,
        total_paid: parseFloat(st.total_paid) || 0,
      },
      recent_orders: recentOrders,
    });
  } catch (error) {
    console.error("Error fetching customer details for POS:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load customer details.",
    });
  }
});

//  POS Service Color change
router.post("/color", auth, async (req, res) => {
  try {
    var { id, color, primary_color, secondary_color, garment_pattern } = req.body;
    let updates = [];
    if (color) updates.push(`service_color='${color}'`);
    if (typeof primary_color !== "undefined") {
      const p = String(primary_color || "").replace(/'/g, "''");
      updates.push(`primary_color='${p}'`);
      const hex = resolveColorHex(p);
      if (hex) {
        updates.push(`service_color='${hex}'`);
      } else if (!p) {
        updates.push(`service_color='#000000'`);
      }
    }
    if (typeof secondary_color !== "undefined") {
      const s = String(secondary_color || "").replace(/'/g, "''");
      updates.push(`secondary_color='${s}'`);
    }
    if (typeof garment_pattern !== "undefined") {
      const pat = String(garment_pattern || "Solid").replace(/'/g, "''");
      updates.push(`garment_pattern='${pat}'`);
    }

    if (updates.length > 0) {
      let cart = await DataUpdate(
        `tbl_cart_servicelist`,
        updates.join(", "),
        `id=${id}`,
        req.hostname,
        req.protocol,
      );

      if (cart == -1) {
        req.flash("errors", process.env.dataerror);
        return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
      }
    }

    res.status(200).json({ status: 200, success: true });
  } catch (error) {
    console.error("Error in /admin/color:", error);
    res.status(500).json({ error: error.message });
  }
});

//  POS Date change
router.post("/date", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var { date, delivery_date, delivery_time } = req.body;

    let updateFields = `order_date='${date}'`;
    if (delivery_date) {
      let fullDelivery = formatMySQLDateTime(
        delivery_date,
        delivery_time || "16:00:00",
      );
      updateFields += `, delivery_date='${fullDelivery}'`;
    } else {
      const cartCheck = await DataFind(
        `SELECT delivery_date FROM tbl_cart WHERE created_by='${loginas},${id}'`,
      );
      if (cartCheck && cartCheck.length > 0 && cartCheck[0].delivery_date) {
        let currentDel = new Date(cartCheck[0].delivery_date)
          .toISOString()
          .slice(0, 10);
        if (currentDel < date) {
          updateFields += `, delivery_date='${date} 16:00:00'`;
        }
      } else {
        updateFields += `, delivery_date='${date} 16:00:00'`;
      }
    }

    let cart = await DataUpdate(
      `tbl_cart`,
      updateFields,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cart == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    res.status(200).json({ status: 200, date, delivery_date });
  } catch (error) {
    console.log(error);
    res.status(500).json({ error: error.message });
  }
});

//  POS Delivery Date change
router.post("/delivery_date", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var { delivery_date, delivery_time } = req.body;

    let fullDelivery = formatMySQLDateTime(
      delivery_date,
      delivery_time || "16:00:00",
    );

    let cart = await DataUpdate(
      `tbl_cart`,
      `delivery_date='${fullDelivery}'`,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cart == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    res.status(200).json({ status: 200, delivery_date: fullDelivery });
  } catch (error) {
    console.log(error);
    res.status(500).json({ error: error.message });
  }
});

// POS Order Type change
router.post("/pos_order_type", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const { order_type, pickup_date, pickup_time, delivery_date, delivery_time, ready_date, ready_time } = req.body;

    let updateParts = [];
    if (order_type) {
      updateParts.push(`order_type='${order_type.replace(/'/g, "\\'")}'`);
    }
    if (ready_date) {
      let fullReady = formatMySQLDateTime(ready_date, ready_time || "16:00:00");
      updateParts.push(`ready_date='${fullReady}'`);
    }
    if (pickup_date) {
      let fullPickup = formatMySQLDateTime(pickup_date, pickup_time || "10:00:00");
      updateParts.push(`pickup_date='${fullPickup}'`);
    }
    if (delivery_date && OrderTypes.hasDelivery(order_type)) {
      let fullDelivery = formatMySQLDateTime(delivery_date, delivery_time || "16:00:00");
      updateParts.push(`delivery_date='${fullDelivery}'`);
    } else if (order_type && !OrderTypes.hasDelivery(order_type) && ready_date) {
      let fullReady = formatMySQLDateTime(ready_date, ready_time || "16:00:00");
      updateParts.push(`delivery_date='${fullReady}'`);
    } else if (delivery_date) {
      let fullDelivery = formatMySQLDateTime(delivery_date, delivery_time || "16:00:00");
      updateParts.push(`delivery_date='${fullDelivery}'`);
    }

    if (updateParts.length > 0) {
      let cart = await DataUpdate(
        `tbl_cart`,
        updateParts.join(", "),
        `created_by='${loginas},${id}'`,
        req.hostname,
        req.protocol,
      );

      if (cart == -1) {
        req.flash("errors", process.env.dataerror);
        return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
      }
    }

    return res.status(200).json({ status: 200, success: true, order_type });
  } catch (error) {
    console.error("Error in /admin/pos_order_type:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// POS Pickup Date change
router.post("/pickup_date", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var { pickup_date, pickup_time } = req.body;

    let fullPickup = formatMySQLDateTime(
      pickup_date,
      pickup_time || "10:00:00",
    );

    let cart = await DataUpdate(
      `tbl_cart`,
      `pickup_date='${fullPickup}'`,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cart == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    return res.status(200).json({ status: 200, pickup_date: fullPickup });
  } catch (error) {
    console.error("Error in /admin/pickup_date:", error);
    return res.status(500).json({ error: error.message });
  }
});

// POS Ready Date change
router.post("/ready_date", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var { ready_date, ready_time } = req.body;

    let fullReady = formatMySQLDateTime(
      ready_date,
      ready_time || "16:00:00",
    );

    const cartCheck = await DataFind(`SELECT order_type FROM tbl_cart WHERE created_by='${loginas},${id}'`);
    let orderType = cartCheck && cartCheck.length > 0 ? cartCheck[0].order_type : 'Counter & Counter';
    let isDel = (orderType === 'Counter & Route' || orderType === 'Route & Route' || orderType === 'C & R' || orderType === 'R & R');

    let updateSql = `ready_date='${fullReady}'`;
    if (!isDel) {
      updateSql += `, delivery_date='${fullReady}'`;
    }

    let cart = await DataUpdate(
      `tbl_cart`,
      updateSql,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cart == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    return res.status(200).json({ status: 200, ready_date: fullReady });
  } catch (error) {
    console.error("Error in /admin/ready_date:", error);
    return res.status(500).json({ error: error.message });
  }
});

//  POS Edit Order Date change
router.post("/edit_date", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const { date, delivery_date, delivery_time, order_id } = req.body;

    let updateFields = `order_date='${date}'`;
    if (delivery_date) {
      let fullDelivery = formatMySQLDateTime(
        delivery_date,
        delivery_time || "16:00:00",
      );
      updateFields += `, delivery_date='${fullDelivery}'`;
    } else {
      const orderCheck = await DataFind(
        `SELECT delivery_date FROM tbl_order WHERE id='${order_id}'`,
      );
      if (orderCheck && orderCheck.length > 0 && orderCheck[0].delivery_date) {
        let currentDel = new Date(orderCheck[0].delivery_date)
          .toISOString()
          .slice(0, 10);
        if (currentDel < date) {
          updateFields += `, delivery_date='${date} 16:00:00'`;
        }
      }
    }

    let orderUpdate = await DataUpdate(
      `tbl_order`,
      updateFields,
      `id='${order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (orderUpdate == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    res.status(200).json({ status: 200, date, delivery_date });
  } catch (error) {
    console.log(error);
    res.status(500).json({ error: error.message });
  }
});

//  POS Edit Delivery Date change
router.post("/edit_delivery_date", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const { delivery_date, delivery_time, order_id } = req.body;

    let fullDelivery = formatMySQLDateTime(
      delivery_date,
      delivery_time || "16:00:00",
    );

    let orderUpdate = await DataUpdate(
      `tbl_order`,
      `delivery_date='${fullDelivery}'`,
      `id='${order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (orderUpdate == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    res.status(200).json({ status: 200, delivery_date: fullDelivery });
  } catch (error) {
    console.log(error);
    res.status(500).json({ error: error.message });
  }
});

// POS Edit Order Type change
router.post("/edit_pos_order_type", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const { order_id, order_type, pickup_date, pickup_time, delivery_date, delivery_time, ready_date, ready_time } = req.body;

    let updateParts = [];
    if (order_type) {
      updateParts.push(`order_type='${order_type.replace(/'/g, "\\'")}'`);
    }
    if (ready_date) {
      let fullReady = formatMySQLDateTime(ready_date, ready_time || "16:00:00");
      updateParts.push(`ready_date='${fullReady}'`);
    }
    if (pickup_date) {
      let fullPickup = formatMySQLDateTime(pickup_date, pickup_time || "10:00:00");
      updateParts.push(`pickup_date='${fullPickup}'`);
    }
    if (delivery_date && OrderTypes.hasDelivery(order_type)) {
      let fullDelivery = formatMySQLDateTime(delivery_date, delivery_time || "16:00:00");
      updateParts.push(`delivery_date='${fullDelivery}'`);
    } else if (order_type && !OrderTypes.hasDelivery(order_type) && ready_date) {
      let fullReady = formatMySQLDateTime(ready_date, ready_time || "16:00:00");
      updateParts.push(`delivery_date='${fullReady}'`);
    } else if (delivery_date) {
      let fullDelivery = formatMySQLDateTime(delivery_date, delivery_time || "16:00:00");
      updateParts.push(`delivery_date='${fullDelivery}'`);
    }

    if (updateParts.length > 0 && order_id) {
      let orderUpdate = await DataUpdate(
        `tbl_order`,
        updateParts.join(", "),
        `id='${order_id}'`,
        req.hostname,
        req.protocol,
      );

      if (orderUpdate == -1) {
        req.flash("errors", process.env.dataerror);
        return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
      }
    }

    return res.status(200).json({ status: 200, success: true, order_type });
  } catch (error) {
    console.error("Error in /admin/edit_pos_order_type:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// POS Edit Pickup Date change
router.post("/edit_pickup_date", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const { pickup_date, pickup_time, order_id } = req.body;

    let fullPickup = formatMySQLDateTime(
      pickup_date,
      pickup_time || "10:00:00",
    );

    let orderUpdate = await DataUpdate(
      `tbl_order`,
      `pickup_date='${fullPickup}'`,
      `id='${order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (orderUpdate == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    return res.status(200).json({ status: 200, pickup_date: fullPickup });
  } catch (error) {
    console.error("Error in /admin/edit_pickup_date:", error);
    return res.status(500).json({ error: error.message });
  }
});

// POS Edit Ready Date change
router.post("/edit_ready_date", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const { ready_date, ready_time, order_id } = req.body;

    let fullReady = formatMySQLDateTime(
      ready_date,
      ready_time || "16:00:00",
    );

    const orderCheck = await DataFind(`SELECT order_type FROM tbl_order WHERE id='${order_id}'`);
    let orderType = orderCheck && orderCheck.length > 0 ? orderCheck[0].order_type : 'Counter & Counter';
    let isDel = (orderType === 'Counter & Route' || orderType === 'Route & Route' || orderType === 'C & R' || orderType === 'R & R');

    let updateSql = `ready_date='${fullReady}'`;
    if (!isDel) {
      updateSql += `, delivery_date='${fullReady}'`;
    }

    let orderUpdate = await DataUpdate(
      `tbl_order`,
      updateSql,
      `id='${order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (orderUpdate == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    return res.status(200).json({ status: 200, ready_date: fullReady });
  } catch (error) {
    console.error("Error in /admin/edit_ready_date:", error);
    return res.status(500).json({ error: error.message });
  }
});

//  POS Clear cart
router.get("/clearcart", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;

    const cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    const storeId = (cart && cart.length > 0) ? cart[0].store_id : store;
    var orderid = await idfororder(storeId);

    var tax = await DataFind(
      "SELECT tax_percent FROM tbl_store WHERE id=" + cart[0].store_id + "",
    );
    if (cart.length > 0) {
      const servicelist = cart[0].service_list_id.split(",");
      await Promise.all(
        servicelist.map(async (data, i) => {
          if (
            (await DataDelete(
              `tbl_cart_servicelist`,
              `id = '${data}'`,
              req.hostname,
              req.protocol,
            )) == -1
          ) {
            req.flash("error", process.env.dataerror);
            return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
          }
        }),
      );

      let cartReset = await DataUpdate(
        `tbl_cart`,
        `
    order_date = CURRENT_TIMESTAMP,
    service_list_id = 0,
    order_id = '${orderid}',
    addon_id = 0,
    addon_price = 0,
    delivery_date = CURRENT_TIMESTAMP,
    pickup_date = CURRENT_TIMESTAMP,
    order_type = 'Counter • Counter',
    extra_discount = 0,
    coupon_id = 0,
    coupon_discount = 0,
    tax_amount = 0,
    sub_total = 0,
    gross_total = 0,
    paid_amount = 0,
    payment_type = 0,
    balance = 0,
    notes = '',
    job_type_id = NULL,
    tax = ${tax[0].tax_percent}
  `,
        `created_by='${loginas},${id}'`,
        req.hostname,
        req.protocol,
      );

      if (cartReset == -1) {
        req.flash("errors", process.env.dataerror);
        return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
      }

      var cartdata = await DataFind(
        " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
      );
      var cartservice = await DataFind(
        "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
          cart[0].service_list_id +
          "')",
      );

      res.status(200).json({ cart: cartdata[0], cartservice, loginas });
    } else {
      return res.status(200).json({ cart: null, cartservice: [], loginas });
    }
  } catch (error) {
    console.log(error);
    return res.status(500).json({ error: error.message });
  }
});

// Void current POS cart or existing order with full audit trail
router.post("/void_order", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (!requireStaffOrAdmin(req, res, accessdata, { json: true })) return;

    const scope = await resolveUserStoreScope(req.user, accessdata);
    const { order_id, reason, note, is_edit } = req.body;
    const rawReason = String(reason || "").trim();
    const safeReason = (rawReason || "Customer requested void").replace(/'/g, "\\'");
    const safeNote = (note || "").trim().replace(/'/g, "\\'");
    const voidActor = scope.actorLabel;

    // Case 1: Void an existing order (Edit mode or saved order)
    if (String(is_edit) === "1" || String(is_edit) === "true") {
      if (!canVoidOrders(accessdata, scope)) {
        return res.status(403).json({
          success: false,
          message: "You do not have permission to void existing orders.",
        });
      }
      if (!rawReason) {
        return res.status(400).json({
          success: false,
          message: "A void reason is required to void an existing order.",
        });
      }

      const rawOrderKey = String(order_id || "").trim();
      const numericOrderId = /^\d+$/.test(rawOrderKey) ? Number(rawOrderKey) : -1;
      const existingOrder = await mySqlQury(
        "SELECT * FROM tbl_order WHERE id = ? OR order_id = ? LIMIT 1",
        [numericOrderId, rawOrderKey]
      );
      if (!existingOrder || existingOrder.length === 0) {
        return res.status(404).json({ success: false, message: "Order not found." });
      }

      const ord = existingOrder[0];
      if (!assertOrderStoreAccess(ord, scope)) {
        return res.status(403).json({
          success: false,
          message: "You are not authorized to void orders from another store.",
        });
      }

      if (Number(ord.order_status) === 6) {
        return res.status(400).json({
          success: false,
          message: `Order #${ord.order_id} is already voided/cancelled.`,
        });
      }

      const depositInfo = await hasOrderEverReceivedDeposit(ord);
      const activePaid = depositInfo.activePaid;
      if (depositInfo.hasDeposit) {
        logSecurityAuditEvent({
          storeId: Number(ord.store_id) || 0,
          orderId: Number(ord.id),
          orderCode: ord.order_id,
          eventType: "blocked_void_after_deposit",
          severity: "high",
          req,
          accessdata,
          amountBefore: roundMoney(ord.gross_total),
          amountAfter: depositInfo.totalEverPaid,
          reason: `Blocked attempt to void order #${ord.order_id} after deposit/payment was recorded (via POS void).`,
          metadata: {
            payment_count: depositInfo.paymentCount,
            active_paid: depositInfo.activePaid,
            total_ever_paid: depositInfo.totalEverPaid,
            attempted_reason: rawReason,
          },
        }).catch(() => {});

        return res.status(400).json({
          success: false,
          message: `Order #${ord.order_id} cannot be voided because a deposit or payment has already been recorded. Orders can only be voided before any deposit is made.`,
        });
      }

      const validVoidEditCust = await validateOrderCustomer(ord.customer_id);
      if (!validVoidEditCust) {
        return res.status(400).json({
          success: false,
          message: "Please select a valid customer before voiding an order.",
        });
      }
      const combinedNote = (ord.note ? (ord.note + " | ") : "") + `[VOID: ${safeReason}${safeNote ? (' - ' + safeNote) : ''}]`;
      const updateSql = `
        order_status = 6,
        commission_status = 0,
        balance_amount = 0,
        rack_ids = NULL,
        void_reason = '${safeReason}',
        voided_by = '${voidActor}',
        note = '${combinedNote.replace(/'/g, "\\'")}',
        stutus_change_date = CURRENT_TIMESTAMP
      `;

      await DataUpdate("tbl_order", updateSql, `id = ${ord.id}`, req.hostname, req.protocol);
      await closeOrderRackHistory({
        orderId: ord.id,
        reason: "voided",
        actor: voidActor,
      });

      logSecurityAuditEvent({
        storeId: Number(ord.store_id) || 0,
        orderId: Number(ord.id),
        orderCode: ord.order_id,
        eventType: "order_void",
        severity: "high",
        req,
        accessdata,
        amountBefore: roundMoney(ord.gross_total),
        amountAfter: 0,
        reason: rawReason + (note ? ` - ${String(note).trim()}` : ""),
        metadata: {
          previous_status: Number(ord.order_status) || 0,
          print_count: Number(ord.print_count) || 0,
          paid_amount: activePaid,
        },
      }).catch(() => {});

      // Create notification for void
      await DataInsert(
        "tbl_notification",
        "invoice, date, sender, received, notification",
        `'${ord.order_id}', CURRENT_TIMESTAMP, '${id}', '${ord.store_id}', 'Order #${ord.order_id} has been VOIDED. Reason: ${safeReason}'`,
        req.hostname,
        req.protocol
      );

      dispatchCustomerNotification({
        eventKey: "order_cancelled",
        storeId: ord.store_id,
        customerId: ord.customer_id,
        orderId: ord.id,
        extraData: { cancelReason: safeReason },
      }).catch((e) => console.error("Void notification error:", e.message));

      return res.status(200).json({
        success: true,
        message: `Order #${ord.order_id} has been voided successfully.`,
        order_id: ord.order_id,
        is_edit: true
      });
    }

    // Case 2: Void an active intake cart in tbl_cart
    const cart = await DataFind(
      `SELECT * FROM tbl_cart WHERE created_by = '${loginas},${id}' LIMIT 1`
    );

    if (!cart || cart.length === 0) {
      return res.status(400).json({ success: false, message: "No active cart found to void." });
    }

    const cartRow = cart[0];
    const candidateVoidCustomerId = (req.body.customer_id && Number(req.body.customer_id) > 0)
      ? Number(req.body.customer_id)
      : (cartRow.customer_id && Number(cartRow.customer_id) > 0 ? Number(cartRow.customer_id) : 0);

    const validVoidCustomer = await validateOrderCustomer(candidateVoidCustomerId);
    if (!validVoidCustomer) {
      return res.status(400).json({
        success: false,
        message: "Please select a valid customer before voiding an order.",
      });
    }
    const voidCustomerId = validVoidCustomer.id;

    const targetStoreId = cartRow.store_id || store || "1";
    const currentOrderId = cartRow.order_id || (await idfororder(targetStoreId));

    // Gather existing service line items from cart
    let serviceListVal = cartRow.service_list_id || "0";
    let combinedNote = `[VOID: ${safeReason}${safeNote ? (' - ' + safeNote) : ''}]`;

    // Persist this active cart as a VOID record in tbl_order
    const voidJobTypeId = cartRow.job_type_id ? Number(cartRow.job_type_id) : null;
    const voidInsertRes = await DataInsert(
      "tbl_order",
      "order_id, order_type, order_date, ready_date, delivery_date, pickup_date, order_status, service_list, customer_id, store_id, created_by, addon_data, addon_price, sub_total, tax, coupon_id, coupon_discount, extra_discount, gross_total, paid_amount, balance_amount, payment_data, tax_amount, note, void_reason, voided_by, commission_status, stutus_change_date, job_type_id",
      `'${currentOrderId}',
       '${(cartRow.order_type || "Counter & Counter").replace(/'/g, "\\'")}',
       CURRENT_TIMESTAMP,
       CURRENT_TIMESTAMP,
       CURRENT_TIMESTAMP,
       CURRENT_TIMESTAMP,
       6,
       '${serviceListVal}',
       ${voidCustomerId},
       ${targetStoreId},
       '${cartRow.created_by}',
       '${cartRow.addon_id || "0"}',
       ${cartRow.addon_price || 0},
       ${cartRow.sub_total || 0},
       '${cartRow.tax || 0}',
       ${cartRow.coupon_id || 0},
       ${cartRow.coupon_discount || 0},
       ${cartRow.extra_discount || 0},
       0,
       0,
       0,
       '0',
       ${cartRow.tax_amount || 0},
       '${combinedNote.replace(/'/g, "\\'")}',
       '${safeReason}',
       '${voidActor}',
       0,
       CURRENT_TIMESTAMP,
       ${voidJobTypeId ? voidJobTypeId : "NULL"}`,
      req.hostname,
      req.protocol
    );

    logSecurityAuditEvent({
      storeId: Number(targetStoreId) || 0,
      orderId: voidInsertRes && voidInsertRes.insertId ? Number(voidInsertRes.insertId) : null,
      orderCode: currentOrderId,
      eventType: "order_void",
      severity: roundMoney(cartRow.gross_total) > 0 ? "warning" : "info",
      req,
      accessdata,
      amountBefore: roundMoney(cartRow.gross_total),
      amountAfter: 0,
      reason: `Intake cart voided: ${rawReason || "Customer requested void"}${note ? " - " + String(note).trim() : ""}`,
      metadata: {
        is_intake_cart_void: true,
        cart_subtotal: roundMoney(cartRow.sub_total),
        cart_gross_total: roundMoney(cartRow.gross_total),
      },
    }).catch(() => {});

    // Record notification
    await DataInsert(
      "tbl_notification",
      "invoice, date, sender, received, notification",
      `'${currentOrderId}', CURRENT_TIMESTAMP, '${id}', '${targetStoreId}', 'Order #${currentOrderId} was VOIDED at intake. Reason: ${safeReason}'`,
      req.hostname,
      req.protocol
    );

    // Generate brand new next sequential order ID for this store
    const nextOrderId = await idfororder(targetStoreId);

    // Reset tbl_cart with the new order ID
    const taxData = await DataFind(`SELECT tax_percent FROM tbl_store WHERE id = '${targetStoreId}'`);
    const taxVal = taxData.length > 0 ? (taxData[0].tax_percent || 0) : 0;

    await DataUpdate(
      "tbl_cart",
      `order_id = '${nextOrderId}',
       order_date = CURRENT_TIMESTAMP,
       service_list_id = '0',
       addon_id = '0',
       addon_price = 0,
       sub_total = 0,
       tax = ${taxVal},
       tax_amount = 0,
       extra_discount = 0,
       coupon_id = 0,
       coupon_discount = 0,
       gross_total = 0,
       paid_amount = 0,
       balance = 0,
       payment_type = 0,
       notes = '',
       customer_id = 0,
       order_type = 'Counter • Counter',
       job_type_id = NULL`,
      `created_by = '${loginas},${id}'`,
      req.hostname,
      req.protocol
    );

    return res.status(200).json({
      success: true,
      message: `Order #${currentOrderId} has been recorded as VOID.`,
      voided_order_id: currentOrderId,
      new_order_id: nextOrderId
    });
  } catch (error) {
    console.error("Error in /admin/void_order:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Start a fresh new order session in POS
router.post("/new_order", auth, async (req, res) => {
  try {
    const { id, store, loginas } = req.user;
    const createdBy = `${loginas},${id}`;
    const cart = await mySqlQury(
      `SELECT * FROM tbl_cart WHERE created_by = ? LIMIT 1`,
      [createdBy]
    );

    if (!cart || cart.length === 0) {
      return res.status(200).json({
        success: true,
        message: "New order session started.",
        new_order_id: "",
        redirect: "/pos-2",
      });
    }

    const cartRow = cart[0];
    const targetStoreId =
      cartRow.store_id && String(cartRow.store_id) !== "0"
        ? String(cartRow.store_id)
        : store && String(store) !== "0"
          ? String(store)
          : "0";

    // Clean up any unlinked items in tbl_cart_servicelist (sanitized integer IDs only)
    if (cartRow.service_list_id && String(cartRow.service_list_id).trim() !== "0") {
      const oldIdList = String(cartRow.service_list_id)
        .split(",")
        .map((x) => parseInt(String(x).trim(), 10))
        .filter((n) => Number.isInteger(n) && n > 0);

      if (oldIdList.length > 0) {
        const placeholders = oldIdList.map(() => "?").join(",");
        await mySqlQury(
          `DELETE FROM tbl_cart_servicelist WHERE id IN (${placeholders})`,
          oldIdList
        );
      }
    }

    // Generate next order ID and resolve store tax rate
    const nextOrderId =
      targetStoreId && targetStoreId !== "0"
        ? await idfororder(targetStoreId)
        : await idfororder();
    let taxVal = 0;
    if (targetStoreId && targetStoreId !== "0") {
      const taxData = await mySqlQury(
        `SELECT tax_percent FROM tbl_store WHERE id = ? LIMIT 1`,
        [targetStoreId]
      );
      if (taxData && taxData.length > 0 && taxData[0].tax_percent !== null && taxData[0].tax_percent !== undefined) {
        taxVal = Number(taxData[0].tax_percent) || 0;
      }
    }

    await mySqlQury(
      `UPDATE tbl_cart
       SET order_id = ?,
           order_date = CURRENT_TIMESTAMP,
           ready_date = NULL,
           pickup_date = NULL,
           delivery_date = CURRENT_TIMESTAMP,
           service_list_id = '0',
           addon_id = '0',
           addon_price = 0,
           sub_total = 0,
           tax = ?,
           tax_amount = 0,
           extra_discount = 0,
           coupon_id = '0',
           coupon_discount = 0,
           gross_total = 0,
           paid_amount = 0,
           balance = 0,
           payment_type = '0',
           notes = '',
           customer_id = '0',
           order_type = 'Counter • Counter',
           job_type_id = NULL
       WHERE created_by = ?`,
      [nextOrderId, taxVal, createdBy]
    );

    return res.status(200).json({
      success: true,
      message: "New order session started.",
      new_order_id: nextOrderId,
      redirect: "/pos-2",
    });
  } catch (error) {
    console.error("Error in /admin/new_order:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to start new order.",
    });
  }
});

// Save current POS cart as a Draft order (order_status = 8)
router.post("/save_draft_order", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (!requireStaffOrAdmin(req, res, accessdata, { json: true })) return;

    const cart = await DataFind(
      `SELECT * FROM tbl_cart WHERE created_by = '${loginas},${id}' LIMIT 1`
    );

    if (!cart || cart.length === 0) {
      return res.status(400).json({ success: false, message: "Cart not found." });
    }

    const cartRow = cart[0];
    const serviceListId = (cartRow.service_list_id && String(cartRow.service_list_id).trim() !== "0")
      ? cartRow.service_list_id
      : "";

    if (!serviceListId) {
      return res.status(400).json({ success: false, message: "Cart is empty. Please add services before saving draft." });
    }

    // Resolve and strictly validate customer ID against tbl_customer
    const candidateDraftCustomerId = (req.body.customer_id && Number(req.body.customer_id) > 0)
      ? Number(req.body.customer_id)
      : (cartRow.customer_id && Number(cartRow.customer_id) > 0)
        ? Number(cartRow.customer_id)
        : 0;

    const validDraftCustomer = await validateOrderCustomer(candidateDraftCustomerId);
    if (!validDraftCustomer) {
      return res.status(400).json({
        success: false,
        message: "Please select a valid customer before saving the order.",
      });
    }
    const customerId = validDraftCustomer.id;

    const targetStoreId = cartRow.store_id || store || "1";

    let orderid = (cartRow.order_id && cartRow.order_id.trim()) ? cartRow.order_id.trim() : null;
    const existingOrder = orderid ? await DataFind(`SELECT id FROM tbl_order WHERE order_id = '${orderid}' LIMIT 1`) : [];
    if (!orderid || existingOrder.length > 0) {
      orderid = await idfororder(targetStoreId);
    }

    let order_date = new Date(cartRow.order_date || Date.now());
    let order_day = (order_date.getDate() < 10 ? "0" : "") + order_date.getDate();
    let order_month = (order_date.getMonth() + 1 < 10 ? "0" : "") + (order_date.getMonth() + 1);
    let order_year = order_date.getFullYear();
    let order_fullDate = `${order_year}-${order_month}-${order_day}`;

    let order_type = req.body.order_type || cartRow.order_type || "Counter & Counter";

    let finalReadyDate = req.body.readydate || cartRow.ready_date;
    let finalDeliveryDate = req.body.deliverydate || cartRow.delivery_date;
    let finalPickupDate = req.body.pickupdate || cartRow.pickup_date || null;

    if (finalReadyDate && !(finalReadyDate instanceof Date)) {
      finalReadyDate = new Date(finalReadyDate);
    }
    if (finalReadyDate && !isNaN(finalReadyDate.getTime())) {
      let rDay = (finalReadyDate.getDate() < 10 ? "0" : "") + finalReadyDate.getDate();
      let rMonth = (finalReadyDate.getMonth() + 1 < 10 ? "0" : "") + (finalReadyDate.getMonth() + 1);
      let rYear = finalReadyDate.getFullYear();
      let rHours = (finalReadyDate.getHours() < 10 ? "0" : "") + finalReadyDate.getHours();
      let rMins = (finalReadyDate.getMinutes() < 10 ? "0" : "") + finalReadyDate.getMinutes();
      finalReadyDate = `${rYear}-${rMonth}-${rDay} ${rHours}:${rMins}:00`;
    } else {
      finalReadyDate = `${order_fullDate} 17:00:00`;
    }

    if (finalDeliveryDate && !(finalDeliveryDate instanceof Date)) {
      finalDeliveryDate = new Date(finalDeliveryDate);
    }
    if (finalDeliveryDate && !isNaN(finalDeliveryDate.getTime())) {
      let dDay = (finalDeliveryDate.getDate() < 10 ? "0" : "") + finalDeliveryDate.getDate();
      let dMonth = (finalDeliveryDate.getMonth() + 1 < 10 ? "0" : "") + (finalDeliveryDate.getMonth() + 1);
      let dYear = finalDeliveryDate.getFullYear();
      let dHours = (finalDeliveryDate.getHours() < 10 ? "0" : "") + finalDeliveryDate.getHours();
      let dMins = (finalDeliveryDate.getMinutes() < 10 ? "0" : "") + finalDeliveryDate.getMinutes();
      finalDeliveryDate = `${dYear}-${dMonth}-${dDay} ${dHours}:${dMins}:00`;
    } else {
      finalDeliveryDate = finalReadyDate;
    }

    if (finalPickupDate && !(finalPickupDate instanceof Date)) {
      finalPickupDate = new Date(finalPickupDate);
    }
    if (finalPickupDate && !isNaN(finalPickupDate.getTime())) {
      let pDay = (finalPickupDate.getDate() < 10 ? "0" : "") + finalPickupDate.getDate();
      let pMonth = (finalPickupDate.getMonth() + 1 < 10 ? "0" : "") + (finalPickupDate.getMonth() + 1);
      let pYear = finalPickupDate.getFullYear();
      let pHours = (finalPickupDate.getHours() < 10 ? "0" : "") + finalPickupDate.getHours();
      let pMins = (finalPickupDate.getMinutes() < 10 ? "0" : "") + finalPickupDate.getMinutes();
      finalPickupDate = `${pYear}-${pMonth}-${pDay} ${pHours}:${pMins}:00`;
    } else {
      finalPickupDate = null;
    }

    const cartGross = parseFloat(cartRow.gross_total) || 0;
    const cartSub = parseFloat(cartRow.sub_total) || 0;
    const cartAddon = parseFloat(cartRow.addon_price) || 0;
    const cartCoupon = parseFloat(cartRow.coupon_discount) || 0;
    const cartTaxAmt = parseFloat(cartRow.tax_amount) || 0;
    let rawDraftDiscount = parseNonNegativeNumber(
      req.body.extradiscount !== undefined && req.body.extradiscount !== ""
        ? req.body.extradiscount
        : (cartRow.extra_discount || 0),
    );
    if (rawDraftDiscount === null) {
      return res.status(400).json({ success: false, message: "Extra discount cannot be negative." });
    }
    if (!canOverridePosPriceDiscount(accessdata)) {
      if (rawDraftDiscount > 0.009) {
        return res.status(403).json({
          success: false,
          message: "You do not have permission to apply manual discounts.",
        });
      }
      rawDraftDiscount = 0;
    }
    if (rawDraftDiscount > cartGross + 0.009) {
      return res.status(400).json({
        success: false,
        message: `Extra discount (${rawDraftDiscount.toFixed(2)}) cannot exceed order total (${cartGross.toFixed(2)}).`,
      });
    }
    const extraDiscount = roundMoney(rawDraftDiscount);
    const gross = roundMoney(Math.max(0, cartGross - extraDiscount));
    const paid_amount = 0;
    const balance = gross;
    const note = req.body.note || cartRow.notes || "";
    const reference_number = req.body.reference_number || "";

    // Insert order with order_status = 8 (Draft)
    const draftJobTypeId = cartRow.job_type_id ? Number(cartRow.job_type_id) : null;
    const order = await DataInsert(
      `tbl_order`,
      `order_id,order_date,ready_date,delivery_date,pickup_date,order_type,order_status,service_list,customer_id,created_by,store_id,addon_data,addon_price,sub_total,tax,coupon_id,coupon_discount,extra_discount,gross_total,paid_amount,balance_amount,payment_data,tax_amount,note,master_comission,commission_status,reference_number,job_type_id`,
      `'${orderid}',
       '${order_fullDate}','${finalReadyDate}','${finalDeliveryDate}',${finalPickupDate ? `'${finalPickupDate}'` : 'NULL'},'${order_type.replace(/'/g, "\\'")}',8,'${serviceListId}','${customerId}','${cartRow.created_by}','${targetStoreId}','${cartRow.addon_id || '0'}',${cartAddon},${cartSub},'${cartRow.tax || 0}','${cartRow.coupon_id || 0}',${cartCoupon},${extraDiscount},${gross},${paid_amount},${balance},'0',${cartTaxAmt},'${note.replace(/'/g, "\\'")}',0,'1','${reference_number.replace(/'/g, "\\'")}',${draftJobTypeId ? draftJobTypeId : 'NULL'}`,
      req.hostname,
      req.protocol
    );

    if (order == -1) {
      return res.status(500).json({
        success: false,
        message: process.env.dataerror || "Database error creating draft order."
      });
    }

    // Reset cashier's cart and allocate brand new order ID for next order
    const nextOrderId = await idfororder(targetStoreId);
    const taxData = await DataFind(`SELECT tax_percent FROM tbl_store WHERE id = '${targetStoreId}'`);
    const taxVal = taxData.length > 0 ? (taxData[0].tax_percent || 0) : 0;

    await DataUpdate(
      "tbl_cart",
      `order_id = '${nextOrderId}',
       order_date = CURRENT_TIMESTAMP,
       service_list_id = '0',
       addon_id = '0',
       addon_price = 0,
       sub_total = 0,
       tax = ${taxVal},
       tax_amount = 0,
       extra_discount = 0,
       coupon_id = 0,
       coupon_discount = 0,
       gross_total = 0,
       paid_amount = 0,
       balance = 0,
       payment_type = 0,
       notes = '',
       customer_id = 0,
       order_type = 'Counter • Counter',
       job_type_id = NULL`,
      `created_by = '${loginas},${id}'`,
      req.hostname,
      req.protocol
    );

    return res.status(200).json({
      success: true,
      order_id: orderid,
      id: order.insertId,
      new_order_id: nextOrderId,
      message: `Draft order #${orderid} saved successfully.`
    });
  } catch (error) {
    console.error("Error in /admin/save_draft_order:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Helper to resolve the original catalog rate of a cart/order service line item
async function resolveOriginalServiceRate(serviceRow) {
  if (!serviceRow) return 0;
  const storedOrig = parseFloat(serviceRow.original_rate);
  if (!isNaN(storedOrig) && storedOrig > 0) {
    return storedOrig;
  }
  try {
    if (serviceRow.service_id) {
      const svcRows = await DataFind(
        `SELECT services_type_id, services_type_price FROM tbl_services WHERE id = '${serviceRow.service_id}' LIMIT 1`,
      );
      if (svcRows && svcRows.length > 0) {
        const types = String(svcRows[0].services_type_id || "")
          .split(",")
          .map((t) => t.trim());
        const prices = String(svcRows[0].services_type_price || "")
          .split(",")
          .map((p) => p.trim());
        const idx = types.indexOf(String(serviceRow.service_type_id || "").trim());
        if (idx !== -1 && prices[idx] !== undefined) {
          const catPrice = parseFloat(prices[idx]);
          if (!isNaN(catPrice) && catPrice >= 0) {
            return catPrice;
          }
        }
      }
    }
  } catch (e) {
    console.error("Error resolving original service rate:", e);
  }
  return parseFloat(serviceRow.service_type_price) || 0;
}

// change service value (overrides rate to store's override_rate_percent of value, or resets to original_rate)
router.post("/changevalue", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (!canOverridePosPriceDiscount(accessdata)) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to override item rates.",
      });
    }
    const { id: serviceid, item_value, reset } = req.body;

    const service = await DataFind(
      `SELECT * FROM tbl_cart_servicelist WHERE id=${serviceid}`,
    );
    if (!service || service.length === 0) {
      return res.status(404).json({ error: "Service item not found" });
    }

    const cartCheck = await DataFind(
      "SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    const storeId =
      cartCheck && cartCheck.length > 0 && cartCheck[0].store_id
        ? cartCheck[0].store_id
        : store;
    const storeRows = storeId
      ? await DataFind(
          `SELECT override_rate_percent FROM tbl_store WHERE id='${storeId}' LIMIT 1`,
        )
      : [];
    const overridePercent =
      storeRows &&
      storeRows.length > 0 &&
      storeRows[0].override_rate_percent !== undefined &&
      storeRows[0].override_rate_percent !== null
        ? parseFloat(storeRows[0].override_rate_percent)
        : 10;

    const origRate = await resolveOriginalServiceRate(service[0]);
    const isReset =
      reset === true ||
      reset === "true" ||
      reset === 1 ||
      reset === "1" ||
      item_value === "" ||
      item_value === null ||
      item_value === undefined ||
      isNaN(parseFloat(item_value)) ||
      parseFloat(item_value) <= 0;

    const finalItemValue = isReset
      ? 0
      : parseFloat(parseFloat(item_value).toFixed(2));
    const valueExtraCharge = isReset
      ? 0
      : parseFloat(((finalItemValue * overridePercent) / 100).toFixed(2));
    const finalPrice = isReset
      ? origRate
      : parseFloat((origRate + valueExtraCharge).toFixed(2));

    const amount_diff = parseFloat(
      (
        parseFloat(finalPrice) * parseFloat(service[0].service_quntity) -
        parseFloat(service[0].service_type_price) *
          parseFloat(service[0].service_quntity)
      ).toFixed(2),
    );

    const updateservice = await DataUpdate(
      `tbl_cart_servicelist`,
      `service_type_price=${finalPrice}, item_value=${finalItemValue}, original_rate=${origRate}, brand_id=0, brand_label='', brand_category='', brand_upcharge_percent=0, brand_price_multiplier=1`,
      `id=${serviceid}`,
      req.hostname,
      req.protocol,
    );

    if (updateservice == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const cartupdate = await DataUpdate(
      `tbl_cart`,
      `
        coupon_id='0',
        coupon_discount='0',
        sub_total = ROUND(sub_total + ${amount_diff}, 2),
        tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * tax / 100, 2),
        gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
        balance = ROUND(gross_total - paid_amount, 2)
      `,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cartupdate == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const cart = await DataFind(
      "SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    const cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        cart[0].service_list_id +
        "')",
    );

    return res.status(200).json({
      cart: cart[0],
      cartservice,
      loginas,
      override_rate_percent: overridePercent,
    });
  } catch (error) {
    console.log(error);
    return res.status(500).json({ error: error.message });
  }
});

// edit mode change service value (overrides rate to store's override_rate_percent of value, or resets to original_rate)
router.post("/edit_changevalue", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (!canOverridePosPriceDiscount(accessdata)) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to override item rates.",
      });
    }
    const { id: serviceid, item_value, reset, order_id } = req.body;

    const service = await DataFind(
      `SELECT * FROM tbl_cart_servicelist WHERE id=${serviceid}`,
    );
    if (!service || service.length === 0) {
      return res.status(404).json({ error: "Service item not found" });
    }

    const old_order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${order_id}'`,
    );
    if (!old_order_date || old_order_date.length === 0) {
      return res.status(404).json({ error: "Order not found" });
    }

    const store_data = await DataFind(
      `SELECT * FROM tbl_store WHERE id = '${old_order_date[0].store_id}'`,
    );
    const overridePercent =
      store_data &&
      store_data.length > 0 &&
      store_data[0].override_rate_percent !== undefined &&
      store_data[0].override_rate_percent !== null
        ? parseFloat(store_data[0].override_rate_percent)
        : 10;

    const origRate = await resolveOriginalServiceRate(service[0]);
    const isReset =
      reset === true ||
      reset === "true" ||
      reset === 1 ||
      reset === "1" ||
      item_value === "" ||
      item_value === null ||
      item_value === undefined ||
      isNaN(parseFloat(item_value)) ||
      parseFloat(item_value) <= 0;

    const finalItemValue = isReset
      ? 0
      : parseFloat(parseFloat(item_value).toFixed(2));
    const valueExtraCharge = isReset
      ? 0
      : parseFloat(((finalItemValue * overridePercent) / 100).toFixed(2));
    const finalPrice = isReset
      ? origRate
      : parseFloat((origRate + valueExtraCharge).toFixed(2));

    const amount_diff = parseFloat(
      (
        parseFloat(finalPrice) * parseFloat(service[0].service_quntity) -
        parseFloat(service[0].service_type_price) *
          parseFloat(service[0].service_quntity)
      ).toFixed(2),
    );

    const updateservice = await DataUpdate(
      `tbl_cart_servicelist`,
      `service_type_price = ${finalPrice}, item_value = ${finalItemValue}, original_rate = ${origRate}, brand_id = 0, brand_label = '', brand_category = '', brand_upcharge_percent = 0, brand_price_multiplier = 1`,
      `id = ${serviceid}`,
      req.hostname,
      req.protocol,
    );

    if (updateservice === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const shopCommission =
      store_data && store_data[0] ? store_data[0].shop_commission || 0 : 0;

    const updateOrder = await DataUpdate(
      `tbl_order`,
      ` coupon_id = '0',
        coupon_discount = '0',
        sub_total = ROUND(sub_total + ${amount_diff}, 2),
        tax_amount = ROUND((sub_total + addon_price - coupon_discount) * tax / 100, 2),
        gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
        balance_amount = ROUND(gross_total - paid_amount, 2),
        master_comission = ROUND((gross_total * ${shopCommission}) / 100, 2)
      `,
      `id = '${order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (updateOrder === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const order_date = await DataFind(
      "SELECT * FROM tbl_order WHERE id = '" + order_id + "'",
    );
    const cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        order_date[0].service_list +
        "')",
    );

    return res.status(200).json({
      order_date: order_date[0],
      cartservice,
      loginas,
      override_rate_percent: overridePercent,
    });
  } catch (error) {
    console.log(error);
    return res.status(500).json({ error: error.message });
  }
});

// search garment brands by pos_search_key (and brand_label)
router.get("/search_brands", auth, async (req, res) => {
  try {
    const rawQ = String(req.query.q || "").trim();
    const safeQ = rawQ.replace(/'/g, "''");
    const normKey = rawQ
      .toUpperCase()
      .replace(/[^A-Z0-9\s]/g, "")
      .trim()
      .replace(/'/g, "''");

    let sql = "";
    if (!rawQ) {
      sql = `SELECT id, brand_label, category, upcharge_percent, price_multiplier, garment_specialty_note, manager_approval, classification_status, pos_search_key 
             FROM tbl_garment_brands 
             ORDER BY brand_label ASC 
             LIMIT 100`;
    } else {
      const searchCond = normKey
        ? `(pos_search_key LIKE '%${normKey}%' OR pos_search_key LIKE '%${safeQ}%' OR brand_label LIKE '%${safeQ}%')`
        : `(pos_search_key LIKE '%${safeQ}%' OR brand_label LIKE '%${safeQ}%')`;
      const prefixKey = normKey || safeQ.toUpperCase();
      sql = `SELECT id, brand_label, category, upcharge_percent, price_multiplier, garment_specialty_note, manager_approval, classification_status, pos_search_key 
             FROM tbl_garment_brands 
             WHERE ${searchCond}
             ORDER BY (CASE WHEN pos_search_key = '${prefixKey}' THEN 0 WHEN pos_search_key LIKE '${prefixKey}%' THEN 1 ELSE 2 END), brand_label ASC 
             LIMIT 150`;
    }

    const brands = await DataFind(sql);
    return res.status(200).json({ success: true, brands: brands || [] });
  } catch (error) {
    console.error("Error in /admin/search_brands:", error);
    return res.status(500).json({ success: false, brands: [], error: error.message });
  }
});

// Check Garment Tag OCR Microservice health
router.get("/scan_ocr_health", auth, async (req, res) => {
  try {
    const { store } = req.user;
    let url = (req.query.url || "").trim();
    if (!url) {
      const targetStoreId = req.query.store_id || store || "";
      let ocrServerUrl = "http://127.0.0.1:5000/api/scan";
      if (targetStoreId) {
        const storeRows = await DataFind(`SELECT ocr_server_url FROM tbl_store WHERE id='${targetStoreId}' LIMIT 1`);
        if (storeRows && storeRows.length > 0 && storeRows[0].ocr_server_url) {
          ocrServerUrl = storeRows[0].ocr_server_url.trim();
        }
      }
      if (!ocrServerUrl || ocrServerUrl === "http://127.0.0.1:5000/api/scan") {
        const masterRows = await DataFind(`SELECT ocr_server_url FROM tbl_master_shop LIMIT 1`);
        if (masterRows && masterRows.length > 0 && masterRows[0].ocr_server_url) {
          ocrServerUrl = masterRows[0].ocr_server_url.trim();
        }
      }
      url = ocrServerUrl || "http://127.0.0.1:5000/api/scan";
    }

    let healthUrl = url;
    if (healthUrl.endsWith("/api/scan")) {
      healthUrl = healthUrl.replace(/\/api\/scan$/, "/health");
    } else {
      try {
        const u = new URL(healthUrl);
        healthUrl = `${u.origin}/health`;
      } catch (e) {
        healthUrl = url.replace(/\/+$/, "") + "/health";
      }
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4000);
    const healthRes = await fetch(healthUrl, { method: "GET", signal: controller.signal });
    clearTimeout(timeoutId);

    if (healthRes.ok) {
      const data = await healthRes.json();
      return res.status(200).json({ ok: true, url, healthUrl, data });
    } else {
      return res.status(healthRes.status).json({ ok: false, url, healthUrl, status: healthRes.status });
    }
  } catch (err) {
    return res.status(502).json({ ok: false, error: err.message });
  }
});

// Scan garment cloth details via OCR Microservice proxy
router.post("/scan_ocr", auth, upload.single("image"), async (req, res) => {
  try {
    const { store } = req.user;
    const targetStoreId = req.body.store_id || store || "";
    const threshold = req.body.threshold || "80";

    // Resolve OCR server endpoint
    let ocrServerUrl = "http://127.0.0.1:5000/api/scan";
    if (targetStoreId) {
      const storeRows = await DataFind(`SELECT ocr_server_url FROM tbl_store WHERE id='${targetStoreId}' LIMIT 1`);
      if (storeRows && storeRows.length > 0 && storeRows[0].ocr_server_url) {
        ocrServerUrl = storeRows[0].ocr_server_url.trim();
      }
    }
    if (!ocrServerUrl || ocrServerUrl === "http://127.0.0.1:5000/api/scan") {
      const masterRows = await DataFind(`SELECT ocr_server_url FROM tbl_master_shop LIMIT 1`);
      if (masterRows && masterRows.length > 0 && masterRows[0].ocr_server_url) {
        ocrServerUrl = masterRows[0].ocr_server_url.trim();
      }
    }
    if (!ocrServerUrl) {
      ocrServerUrl = process.env.OCR_SERVER_URL || "http://127.0.0.1:5000/api/scan";
    }

    let forwardFormData = new FormData();
    forwardFormData.append("threshold", String(threshold));

    if (req.file) {
      const fileBytes = fs.readFileSync(req.file.path);
      const blob = new Blob([fileBytes], { type: req.file.mimetype || "image/jpeg" });
      forwardFormData.append("image", blob, req.file.originalname || "capture.jpg");
      try { fs.unlinkSync(req.file.path); } catch (e) {}
    } else if (req.body.image_base64) {
      forwardFormData.append("image_base64", String(req.body.image_base64));
    } else {
      return res.status(400).json({ ok: false, error: "No image provided for OCR scan." });
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12000);

    let ocrResponse;
    try {
      ocrResponse = await fetch(ocrServerUrl, {
        method: "POST",
        body: forwardFormData,
        signal: controller.signal,
      });
    } catch (netErr) {
      clearTimeout(timeoutId);
      console.error("OCR Microservice connection error:", netErr.message);
      return res.status(502).json({
        ok: false,
        error: `OCR Microservice unreachable at ${ocrServerUrl}. Please verify the Python service is running. (${netErr.message})`,
      });
    }
    clearTimeout(timeoutId);

    if (!ocrResponse.ok) {
      const errText = await ocrResponse.text();
      return res.status(ocrResponse.status).json({
        ok: false,
        error: `OCR service responded with status ${ocrResponse.status}: ${errText}`,
      });
    }

    const ocrData = await ocrResponse.json();
    return res.status(200).json(ocrData);
  } catch (err) {
    console.error("Error in /admin/scan_ocr:", err);
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// apply or clear garment brand on POS cart item
router.post("/changebrand", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const { id: serviceid, brand_id, primary_color, secondary_color, garment_pattern, gender } = req.body;

    const service = await DataFind(
      `SELECT * FROM tbl_cart_servicelist WHERE id=${serviceid}`,
    );
    if (!service || service.length === 0) {
      return res.status(404).json({ error: "Service item not found" });
    }

    const origRate = await resolveOriginalServiceRate(service[0]);
    let finalPrice = origRate;
    let bId = 0;
    let bLabel = "";
    let bCategory = "";
    let bUpcharge = 0;
    let bMultiplier = 1;

    if (brand_id && parseInt(brand_id) > 0) {
      const brandRows = await DataFind(
        `SELECT * FROM tbl_garment_brands WHERE id = ${parseInt(brand_id)} LIMIT 1`,
      );
      if (brandRows && brandRows.length > 0) {
        const b = brandRows[0];
        bId = parseInt(b.id) || 0;
        bLabel = String(b.brand_label || "").replace(/'/g, "''");
        bCategory = String(b.category || "").replace(/'/g, "''");
        bUpcharge = parseFloat(b.upcharge_percent) || 0;
        bMultiplier = parseFloat(b.price_multiplier) || 1;
        finalPrice = parseFloat((origRate * bMultiplier).toFixed(2));
      }
    }

    const amount_diff =
      parseFloat(finalPrice) * parseFloat(service[0].service_quntity) -
      parseFloat(service[0].service_type_price) *
        parseFloat(service[0].service_quntity);

    let extraFields = [];
    if (typeof primary_color !== "undefined") {
      const p = String(primary_color || "").replace(/'/g, "''");
      extraFields.push(`primary_color='${p}'`);
      const hex = resolveColorHex(p);
      if (hex) {
        extraFields.push(`service_color='${hex}'`);
      } else if (!p) {
        extraFields.push(`service_color='#000000'`);
      }
    }
    if (typeof secondary_color !== "undefined") {
      const s = String(secondary_color || "").replace(/'/g, "''");
      extraFields.push(`secondary_color='${s}'`);
    }
    if (typeof garment_pattern !== "undefined") {
      const pat = String(garment_pattern || "Solid").replace(/'/g, "''");
      extraFields.push(`garment_pattern='${pat}'`);
    }
    if (typeof gender !== "undefined") {
      const resolvedGender = await resolveActiveGender(gender);
      const safeGender = String(resolvedGender.fullname || "None").replace(/'/g, "''");
      extraFields.push(`gender='${safeGender}'`);
    }
    const extraSql = extraFields.length > 0 ? `, ${extraFields.join(", ")}` : "";

    const updateservice = await DataUpdate(
      `tbl_cart_servicelist`,
      `service_type_price=${finalPrice}, original_rate=${origRate}, brand_id=${bId}, brand_label='${bLabel}', brand_category='${bCategory}', brand_upcharge_percent=${bUpcharge}, brand_price_multiplier=${bMultiplier}${extraSql}`,
      `id=${serviceid}`,
      req.hostname,
      req.protocol,
    );

    if (updateservice == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const cartupdate = await DataUpdate(
      `tbl_cart`,
      `
        coupon_id='0',
        coupon_discount='0',
        sub_total = ROUND(sub_total + ${amount_diff}, 2),
        tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * tax / 100, 2),
        gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
        balance = ROUND(gross_total - paid_amount, 2)
      `,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cartupdate == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const cart = await DataFind(
      "SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    const cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        cart[0].service_list_id +
        "')",
    );

    return res.status(200).json({
      cart: cart[0],
      cartservice,
      loginas,
    });
  } catch (error) {
    console.error("Error in /admin/changebrand:", error);
    return res.status(500).json({ error: error.message });
  }
});

// apply or clear garment brand on Edit Order cart item
router.post("/edit_changebrand", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const { id: serviceid, brand_id, order_id, primary_color, secondary_color, garment_pattern, gender } = req.body;

    const service = await DataFind(
      `SELECT * FROM tbl_cart_servicelist WHERE id=${serviceid}`,
    );
    if (!service || service.length === 0) {
      return res.status(404).json({ error: "Service item not found" });
    }

    const old_order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${order_id}'`,
    );
    if (!old_order_date || old_order_date.length === 0) {
      return res.status(404).json({ error: "Order not found" });
    }

    const origRate = await resolveOriginalServiceRate(service[0]);
    let finalPrice = origRate;
    let bId = 0;
    let bLabel = "";
    let bCategory = "";
    let bUpcharge = 0;
    let bMultiplier = 1;

    if (brand_id && parseInt(brand_id) > 0) {
      const brandRows = await DataFind(
        `SELECT * FROM tbl_garment_brands WHERE id = ${parseInt(brand_id)} LIMIT 1`,
      );
      if (brandRows && brandRows.length > 0) {
        const b = brandRows[0];
        bId = parseInt(b.id) || 0;
        bLabel = String(b.brand_label || "").replace(/'/g, "''");
        bCategory = String(b.category || "").replace(/'/g, "''");
        bUpcharge = parseFloat(b.upcharge_percent) || 0;
        bMultiplier = parseFloat(b.price_multiplier) || 1;
        finalPrice = parseFloat((origRate * bMultiplier).toFixed(2));
      }
    }

    const amount_diff =
      parseFloat(finalPrice) * parseFloat(service[0].service_quntity) -
      parseFloat(service[0].service_type_price) *
        parseFloat(service[0].service_quntity);

    let extraFields = [];
    if (typeof primary_color !== "undefined") {
      const p = String(primary_color || "").replace(/'/g, "''");
      extraFields.push(`primary_color='${p}'`);
      const hex = resolveColorHex(p);
      if (hex) {
        extraFields.push(`service_color='${hex}'`);
      } else if (!p) {
        extraFields.push(`service_color='#000000'`);
      }
    }
    if (typeof secondary_color !== "undefined") {
      const s = String(secondary_color || "").replace(/'/g, "''");
      extraFields.push(`secondary_color='${s}'`);
    }
    if (typeof garment_pattern !== "undefined") {
      const pat = String(garment_pattern || "Solid").replace(/'/g, "''");
      extraFields.push(`garment_pattern='${pat}'`);
    }
    if (typeof gender !== "undefined") {
      const resolvedGender = await resolveActiveGender(gender);
      const safeGender = String(resolvedGender.fullname || "None").replace(/'/g, "''");
      extraFields.push(`gender='${safeGender}'`);
    }
    const extraSql = extraFields.length > 0 ? `, ${extraFields.join(", ")}` : "";

    const updateservice = await DataUpdate(
      `tbl_cart_servicelist`,
      `service_type_price = ${finalPrice}, original_rate = ${origRate}, brand_id = ${bId}, brand_label = '${bLabel}', brand_category = '${bCategory}', brand_upcharge_percent = ${bUpcharge}, brand_price_multiplier = ${bMultiplier}${extraSql}`,
      `id = ${serviceid}`,
      req.hostname,
      req.protocol,
    );

    if (updateservice === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const store_data = await DataFind(
      `SELECT * FROM tbl_store WHERE id = '${old_order_date[0].store_id}'`,
    );
    const shopCommission =
      store_data && store_data[0] ? store_data[0].shop_commission || 0 : 0;

    const updateOrder = await DataUpdate(
      `tbl_order`,
      ` coupon_id = '0',
        coupon_discount = '0',
        sub_total = ROUND(sub_total + ${amount_diff}, 2),
        tax_amount = ROUND((sub_total + addon_price - coupon_discount) * tax / 100, 2),
        gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
        balance_amount = ROUND(gross_total - paid_amount, 2),
        master_comission = ROUND((gross_total * ${shopCommission}) / 100, 2)
      `,
      `id = '${order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (updateOrder === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const order_date = await DataFind(
      "SELECT * FROM tbl_order WHERE id = '" + order_id + "'",
    );
    const cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        order_date[0].service_list +
        "')",
    );

    return res.status(200).json({
      order_date: order_date[0],
      cartservice,
      loginas,
    });
  } catch (error) {
    console.error("Error in /admin/edit_changebrand:", error);
    return res.status(500).json({ error: error.message });
  }
});

// change garment gender on POS / POS-2 cart item
router.post("/changegender", auth, async (req, res) => {
  try {
    const serviceId = parseInt(req.body.id, 10);
    if (!Number.isInteger(serviceId) || serviceId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid cart item ID" });
    }
    const resolvedGender = await resolveActiveGender(req.body.gender);
    const safeGender = String(resolvedGender.fullname || "None").replace(/'/g, "''");
    const existing = await DataFind(
      `SELECT id FROM tbl_cart_servicelist WHERE id=${serviceId} LIMIT 1`,
    );
    if (!existing || existing.length === 0) {
      return res.status(404).json({ success: false, message: "Service item not found" });
    }

    const updated = await DataUpdate(
      `tbl_cart_servicelist`,
      `gender='${safeGender}'`,
      `id=${serviceId}`,
      req.hostname,
      req.protocol,
    );
    if (updated === -1) {
      return res.status(500).json({
        success: false,
        message: process.env.dataerror || "Database operation failed",
      });
    }

    return res.status(200).json({
      success: true,
      id: serviceId,
      gender: resolvedGender.fullname,
      code: resolvedGender.code,
    });
  } catch (error) {
    console.error("Error in /admin/changegender:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// change garment gender on Edit Order cart item
router.post("/edit_changegender", auth, async (req, res) => {
  try {
    const serviceId = parseInt(req.body.id, 10);
    const orderId = parseInt(req.body.order_id, 10);
    if (!Number.isInteger(serviceId) || serviceId <= 0 || !Number.isInteger(orderId) || orderId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid order or item ID" });
    }
    const resolvedGender = await resolveActiveGender(req.body.gender);
    const safeGender = String(resolvedGender.fullname || "None").replace(/'/g, "''");
    const ordRows = await DataFind(
      `SELECT id, service_list FROM tbl_order WHERE id=${orderId} LIMIT 1`,
    );
    if (!ordRows || ordRows.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }
    const itemIds = String(ordRows[0].service_list || "")
      .split(",")
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => !isNaN(n) && n > 0);
    if (!itemIds.includes(serviceId)) {
      return res.status(404).json({ success: false, message: "Item does not belong to this order" });
    }

    const updated = await DataUpdate(
      `tbl_cart_servicelist`,
      `gender='${safeGender}'`,
      `id=${serviceId}`,
      req.hostname,
      req.protocol,
    );
    if (updated === -1) {
      return res.status(500).json({
        success: false,
        message: process.env.dataerror || "Database operation failed",
      });
    }

    return res.status(200).json({
      success: true,
      id: serviceId,
      order_id: orderId,
      gender: resolvedGender.fullname,
      code: resolvedGender.code,
    });
  } catch (error) {
    console.error("Error in /admin/edit_changegender:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// change service amount
router.post("/changeamount", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (!requireStaffOrAdmin(req, res, accessdata, { json: true })) return;

    if (!canOverridePosPriceDiscount(accessdata)) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to override item rates.",
      });
    }

    const serviceid = parseInt(req.body.id, 10);
    const validPrice = parseNonNegativeNumber(req.body.price);
    if (!Number.isInteger(serviceid) || serviceid <= 0) {
      return res.status(400).json({ success: false, message: "Invalid cart item ID." });
    }
    if (validPrice === null) {
      return res.status(400).json({ success: false, message: "Item rate must be a valid non-negative number." });
    }
    const price = roundMoney(validPrice);

    const activeCartRows = await mySqlQury(
      "SELECT * FROM tbl_cart WHERE created_by = ? LIMIT 1",
      [`${loginas},${id}`],
    );
    if (!activeCartRows || activeCartRows.length === 0) {
      return res.status(404).json({ success: false, message: "Active cart not found." });
    }
    const cartItemIds = String(activeCartRows[0].service_list_id || "")
      .split(",")
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => Number.isInteger(n) && n > 0);
    if (!cartItemIds.includes(serviceid)) {
      return res.status(403).json({ success: false, message: "Item does not belong to your active cart." });
    }

    const service = await mySqlQury(
      "SELECT * FROM tbl_cart_servicelist WHERE id = ? LIMIT 1",
      [serviceid],
    );
    if (!service || service.length === 0) {
      return res.status(404).json({ success: false, message: "Cart item not found." });
    }

    const oldUnitPrice = roundMoney(service[0].service_type_price);
    const amount_diff = roundMoney(
      price * parseFloat(service[0].service_quntity) -
      oldUnitPrice * parseFloat(service[0].service_quntity),
    );

    let updateservice = await DataUpdate(
      `tbl_cart_servicelist`,
      `service_type_price=${price}`,
      `id=${serviceid}`,
      req.hostname,
      req.protocol,
    );

    if (updateservice == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    let cartupdate = await DataUpdate(
      `tbl_cart`,
      `
                         coupon_id='0',
                         coupon_discount='0',
                         sub_total = ROUND(GREATEST(0, sub_total + ${amount_diff}), 2),
                         tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * tax / 100, 2),
                         gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
                         balance = ROUND(gross_total - paid_amount, 2)
                       `,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cartupdate == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    if (Math.abs(price - oldUnitPrice) > 0.009) {
      logSecurityAuditEvent({
        storeId: Number(activeCartRows[0].store_id) || Number(store) || 0,
        orderCode: activeCartRows[0].order_id || null,
        eventType: "price_override",
        severity: price < oldUnitPrice ? "warning" : "info",
        req,
        accessdata,
        amountBefore: oldUnitPrice,
        amountAfter: price,
        reason: `POS cart rate override on "${service[0].service_name || "Item"}"`,
        metadata: { service_list_id: serviceid, qty: Number(service[0].service_quntity) || 1, line_diff: amount_diff },
      }).catch(() => {});
    }

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        cart[0].service_list_id +
        "')",
    );

    res.status(200).json({ cart: cart[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// change service amount
router.post("/edit_changeamount", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (!requireStaffOrAdmin(req, res, accessdata, { json: true })) return;

    const scope = await resolveUserStoreScope(req.user, accessdata);
    if (!canEditOrders(accessdata, scope)) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to edit orders.",
      });
    }
    if (!canOverridePosPriceDiscount(accessdata)) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to override item rates.",
      });
    }

    const serviceid = parseInt(req.body.id, 10);
    const order_id = parseInt(req.body.order_id, 10);
    const validPrice = parseNonNegativeNumber(req.body.price);
    if (!Number.isInteger(serviceid) || serviceid <= 0 || !Number.isInteger(order_id) || order_id <= 0) {
      return res.status(400).json({ success: false, message: "Invalid order or item ID." });
    }
    if (validPrice === null) {
      return res.status(400).json({ success: false, message: "Item rate must be a valid non-negative number." });
    }
    const price = roundMoney(validPrice);

    const old_order_date = await mySqlQury(
      "SELECT * FROM tbl_order WHERE id = ? LIMIT 1",
      [order_id],
    );
    if (!old_order_date || old_order_date.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found." });
    }
    if (!assertOrderStoreAccess(old_order_date[0], scope)) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to modify orders from another store.",
      });
    }
    const editLock = checkOrderFinancialEditable(old_order_date[0], scope);
    if (!editLock.allowed) {
      return res.status(403).json({ success: false, message: editLock.message });
    }

    const orderItemIds = String(old_order_date[0].service_list || "")
      .split(",")
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => Number.isInteger(n) && n > 0);
    if (!orderItemIds.includes(serviceid)) {
      return res.status(404).json({ success: false, message: "Item does not belong to this order." });
    }

    const service = await mySqlQury(
      "SELECT * FROM tbl_cart_servicelist WHERE id = ? LIMIT 1",
      [serviceid],
    );
    if (!service || service.length === 0) {
      return res.status(404).json({ success: false, message: "Order item not found." });
    }

    const oldUnitPrice = roundMoney(service[0].service_type_price);
    const amount_diff = roundMoney(
      price * parseFloat(service[0].service_quntity) -
      oldUnitPrice * parseFloat(service[0].service_quntity),
    );

    const projectedSub = roundMoney(Math.max(0, roundMoney(old_order_date[0].sub_total) + amount_diff));
    const projectedTax = roundMoney(
      (projectedSub + roundMoney(old_order_date[0].addon_price)) *
        (parseFloat(old_order_date[0].tax) / 100),
    );
    const projectedGross = roundMoney(
      projectedSub +
        projectedTax +
        roundMoney(old_order_date[0].addon_price) -
        roundMoney(old_order_date[0].extra_discount),
    );
    const paidAmt = roundMoney(old_order_date[0].paid_amount);

    if (paidAmt > 0.009 && projectedGross < paidAmt - 0.009) {
      return res.status(400).json({
        success: false,
        message: `Cannot lower rate: new order total (${projectedGross.toFixed(2)}) would be less than already paid amount (${paidAmt.toFixed(2)}). Void a payment first.`,
      });
    }

    const updateservice = await DataUpdate(
      `tbl_cart_servicelist`,
      `service_type_price = ${price}`,
      `id = ${serviceid}`,
      req.hostname,
      req.protocol,
    );

    if (updateservice === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const store_data = await mySqlQury(
      "SELECT * FROM tbl_store WHERE id = ? LIMIT 1",
      [old_order_date[0].store_id],
    );
    const shopCommission = store_data && store_data[0] ? Number(store_data[0].shop_commission) || 0 : 0;

    const updateOrder = await DataUpdate(
      `tbl_order`,
      ` coupon_id = '0',
            coupon_discount = '0',
            sub_total = ROUND(GREATEST(0, sub_total + ${amount_diff}), 2),
            tax_amount = ROUND((sub_total + addon_price - coupon_discount) * tax / 100, 2),
            gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
            balance_amount = ROUND(gross_total - paid_amount, 2),
            master_comission = ROUND((gross_total * ${shopCommission}) / 100, 2)
          `,
      `id = '${order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (updateOrder === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    if (Math.abs(price - oldUnitPrice) > 0.009) {
      logSecurityAuditEvent({
        storeId: Number(old_order_date[0].store_id) || 0,
        orderId: order_id,
        orderCode: old_order_date[0].order_id,
        eventType: "price_override",
        severity: price < oldUnitPrice ? "high" : "warning",
        req,
        accessdata,
        amountBefore: oldUnitPrice,
        amountAfter: price,
        reason: `Saved order rate override on "${service[0].service_name || "Item"}"`,
        metadata: { service_list_id: serviceid, qty: Number(service[0].service_quntity) || 1, line_diff: amount_diff },
      }).catch(() => {});
    }

    const order_date = await mySqlQury(
      "SELECT * FROM tbl_order WHERE id = ? LIMIT 1",
      [order_id],
    );
    const cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        order_date[0].service_list +
        "')",
    );

    res.status(200).json({ order_date: order_date[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// change service Quntity
router.post("/edit_changequntity", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (!requireStaffOrAdmin(req, res, accessdata, { json: true })) return;

    const scope = await resolveUserStoreScope(req.user, accessdata);
    if (!canEditOrders(accessdata, scope)) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to edit orders.",
      });
    }

    const serviceid = parseInt(req.body.id, 10);
    const order_id = parseInt(req.body.order_id, 10);
    const validQty = parsePositiveNumber(req.body.qty);
    if (!Number.isInteger(serviceid) || serviceid <= 0 || !Number.isInteger(order_id) || order_id <= 0) {
      return res.status(400).json({ success: false, message: "Invalid order or item ID." });
    }
    if (validQty === null) {
      return res.status(400).json({ success: false, message: "Quantity must be greater than zero." });
    }
    const qty = roundMoney(validQty);

    const old_order_date = await mySqlQury(
      "SELECT * FROM tbl_order WHERE id = ? LIMIT 1",
      [order_id],
    );
    if (!old_order_date || old_order_date.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found." });
    }
    if (!assertOrderStoreAccess(old_order_date[0], scope)) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to modify orders from another store.",
      });
    }
    const editLock = checkOrderFinancialEditable(old_order_date[0], scope);
    if (!editLock.allowed) {
      return res.status(403).json({ success: false, message: editLock.message });
    }

    const orderItemIds = String(old_order_date[0].service_list || "")
      .split(",")
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => Number.isInteger(n) && n > 0);
    if (!orderItemIds.includes(serviceid)) {
      return res.status(404).json({ success: false, message: "Item does not belong to this order." });
    }

    const service = await mySqlQury(
      "SELECT * FROM tbl_cart_servicelist WHERE id = ? LIMIT 1",
      [serviceid],
    );
    if (!service || service.length === 0) {
      return res.status(404).json({ success: false, message: "Order item not found." });
    }

    const oldQty = parseFloat(service[0].service_quntity) || 0;
    const amount_diff = roundMoney(
      parseFloat(service[0].service_type_price) * qty -
      parseFloat(service[0].service_type_price) * oldQty,
    );

    const existingItemAddons = parseItemAddons(service[0].addons_json);
    const { lineTotal: updatedItemAddonTotal } = calculateItemAddonLineTotal(existingItemAddons, qty);
    const oldItemAddonTotal = roundMoney(service[0].addon_price || 0);
    const addonDiff = roundMoney(updatedItemAddonTotal - oldItemAddonTotal);

    const projectedSub = roundMoney(Math.max(0, roundMoney(old_order_date[0].sub_total) + amount_diff));
    const projectedAddon = roundMoney(Math.max(0, roundMoney(old_order_date[0].addon_price) + addonDiff));
    const projectedTax = roundMoney(
      (projectedSub + projectedAddon) * (parseFloat(old_order_date[0].tax) / 100),
    );
    const projectedGross = roundMoney(
      projectedSub + projectedTax + projectedAddon - roundMoney(old_order_date[0].extra_discount),
    );
    const paidAmt = roundMoney(old_order_date[0].paid_amount);

    if (paidAmt > 0.009 && projectedGross < paidAmt - 0.009) {
      return res.status(400).json({
        success: false,
        message: `Cannot reduce quantity: new order total (${projectedGross.toFixed(2)}) would be less than already paid amount (${paidAmt.toFixed(2)}). Void a payment first.`,
      });
    }

    const updateServiceQty = await DataUpdate(
      `tbl_cart_servicelist`,
      `service_quntity = ${qty}, addon_price = ${updatedItemAddonTotal}`,
      `id = ${serviceid}`,
      req.hostname,
      req.protocol,
    );

    if (updateServiceQty === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const store_data = await mySqlQury(
      "SELECT * FROM tbl_store WHERE id = ? LIMIT 1",
      [old_order_date[0].store_id],
    );
    const shopCommission = store_data && store_data[0] ? Number(store_data[0].shop_commission) || 0 : 0;

    const updateOrder = await DataUpdate(
      `tbl_order`,
      `
    coupon_id = '0',
    coupon_discount = '0',
    sub_total = ROUND(GREATEST(0, sub_total + ${amount_diff}), 2),
    tax_amount = ROUND((sub_total + addon_price - coupon_discount) * (tax / 100), 2),
    gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
    balance_amount = ROUND(gross_total - paid_amount, 2),
    master_comission = ROUND((gross_total * ${shopCommission}) / 100, 2)
  `,
      `id = '${order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (updateOrder === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    if (existingItemAddons.length > 0 || oldItemAddonTotal > 0) {
      await recalcOrderAddonAndTotals(order_id, req.hostname, req.protocol);
    }

    if (qty < oldQty) {
      logSecurityAuditEvent({
        storeId: Number(old_order_date[0].store_id) || 0,
        orderId: order_id,
        orderCode: old_order_date[0].order_id,
        eventType: "qty_reduced",
        severity: paidAmt > 0 ? "high" : "warning",
        req,
        accessdata,
        amountBefore: roundMoney(old_order_date[0].gross_total),
        amountAfter: projectedGross,
        reason: `Quantity reduced on "${service[0].service_name || "Item"}" from ${oldQty} to ${qty}`,
        metadata: { service_list_id: serviceid, old_qty: oldQty, new_qty: qty, line_diff: amount_diff },
      }).catch(() => {});
    }

    const order_date = await mySqlQury(
      "SELECT * FROM tbl_order WHERE id = ? LIMIT 1",
      [order_id],
    );
    const cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        order_date[0].service_list +
        "')",
    );

    res.status(200).json({ order_date: order_date[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// change service Quntity
router.post("/changequntity", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (!requireStaffOrAdmin(req, res, accessdata, { json: true })) return;

    const serviceid = parseInt(req.body.id, 10);
    const validQty = parsePositiveNumber(req.body.qty);
    if (!Number.isInteger(serviceid) || serviceid <= 0) {
      return res.status(400).json({ success: false, message: "Invalid cart item ID." });
    }
    if (validQty === null) {
      return res.status(400).json({ success: false, message: "Quantity must be greater than zero." });
    }
    const qty = roundMoney(validQty);

    const activeCartRows = await mySqlQury(
      "SELECT * FROM tbl_cart WHERE created_by = ? LIMIT 1",
      [`${loginas},${id}`],
    );
    if (!activeCartRows || activeCartRows.length === 0) {
      return res.status(404).json({ success: false, message: "Active cart not found." });
    }
    const cartItemIds = String(activeCartRows[0].service_list_id || "")
      .split(",")
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => Number.isInteger(n) && n > 0);
    if (!cartItemIds.includes(serviceid)) {
      return res.status(403).json({ success: false, message: "Item does not belong to your active cart." });
    }

    const service = await mySqlQury(
      "SELECT * FROM tbl_cart_servicelist WHERE id = ? LIMIT 1",
      [serviceid],
    );
    if (!service || service.length === 0) {
      return res.status(404).json({ success: false, message: "Cart item not found." });
    }
    const amount_diff = roundMoney(
      parseFloat(service[0].service_type_price) * qty -
      parseFloat(service[0].service_type_price) *
        parseFloat(service[0].service_quntity),
    );

    const existingCartItemAddons = parseItemAddons(service[0].addons_json);
    const { lineTotal: updatedCartItemAddonTotal } = calculateItemAddonLineTotal(existingCartItemAddons, qty);

    const updateservice = await DataUpdate(
      "tbl_cart_servicelist",
      `service_quntity = ${qty}, addon_price = ${updatedCartItemAddonTotal}`,
      `id = ${serviceid}`,
      req.hostname,
      req.protocol,
    );

    if (updateservice === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const cartupdate = await DataUpdate(
      "tbl_cart",
      `coupon_id = '0', 
        coupon_discount = '0',
        sub_total = ROUND(GREATEST(0, sub_total + ${amount_diff}), 2),
        tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * (tax / 100), 2),
        gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
        balance = ROUND(gross_total - paid_amount, 2)`,
      `created_by = '${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cartupdate === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    await recalcCartAddonAndTotals(`${loginas},${id}`, req.hostname, req.protocol);

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        cart[0].service_list_id +
        "')",
    );

    res.status(200).json({ cart: cart[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// Per-Item Addons on POS / POS-2 active cart
router.post("/item_addons", auth, async (req, res) => {
  try {
    const { id, loginas } = req.user;
    const accessdata = await access(req.user);
    if (!requireStaffOrAdmin(req, res, accessdata, { json: true })) return;
    const canOverrideAddonPrice = canOverridePosPriceDiscount(accessdata);

    const serviceListId = parseInt(req.body.service_list_id, 10);
    if (!Number.isInteger(serviceListId) || serviceListId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid cart item ID." });
    }

    const createdByKey = `${loginas},${id}`;
    const cartRows = await mySqlQury("SELECT * FROM tbl_cart WHERE created_by = ? LIMIT 1", [createdByKey]);
    if (!cartRows || cartRows.length === 0) {
      return res.status(404).json({ success: false, message: "Active cart not found." });
    }
    const cartItemIds = String(cartRows[0].service_list_id || "")
      .split(",")
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => Number.isInteger(n) && n > 0);
    if (!cartItemIds.includes(serviceListId)) {
      return res.status(403).json({ success: false, message: "Item does not belong to your active cart." });
    }

    const itemRows = await mySqlQury("SELECT * FROM tbl_cart_servicelist WHERE id = ? LIMIT 1", [serviceListId]);
    if (!itemRows || itemRows.length === 0) {
      return res.status(404).json({ success: false, message: "Cart item not found." });
    }
    const itemRow = itemRows[0];
    const itemQty = Math.max(1, parseFloat(itemRow.service_quntity) || 1);

    const isClear = String(req.body.clear_addons || "") === "1";
    const rawAddon = req.body.addon;
    const addonIds = isClear
      ? []
      : (Array.isArray(rawAddon) ? rawAddon : String(rawAddon || "").split(","))
          .map((v) => parseInt(String(v).trim(), 10))
          .filter((n) => Number.isInteger(n) && n > 0);

    const cartStoreId = Number(cartRows[0].store_id) || 0;
    const cartJobTypeId = Number(cartRows[0].job_type_id) || 0;
    const itemJobTypeId = parseInt(itemRow.service_type_id, 10) || 0;

    const selectedAddons = [];
    const overriddenAddons = [];
    const cartAddonMap = new Map();
    const cartResolvedPrices = new Map();
    if (addonIds.length > 0) {
      const uniqueIds = [...new Set(addonIds)];
      const placeholders = uniqueIds.map(() => "?").join(",");
      const [allAddonRows, resolvedList] = await Promise.all([
        mySqlQury(`SELECT id, addon, price FROM tbl_addons WHERE id IN (${placeholders})`, uniqueIds),
        Promise.all(
          uniqueIds.map((aid) =>
            resolveAddonUnitPriceForItem({
              storeId: cartStoreId,
              addonId: aid,
              itemJobTypeId,
              fallbackJobTypeId: cartJobTypeId,
            }),
          ),
        ),
      ]);
      (allAddonRows || []).forEach((r) => cartAddonMap.set(Number(r.id), r));
      uniqueIds.forEach((aid, idx) => cartResolvedPrices.set(aid, resolvedList[idx]));
    }
    for (const addonId of addonIds) {
      const addonRow = cartAddonMap.get(addonId);
      if (addonRow) {
        const resolvedJobPrice = cartResolvedPrices.has(addonId) ? cartResolvedPrices.get(addonId) : null;
        const effectiveDefaultPrice =
          resolvedJobPrice !== null ? resolvedJobPrice : Math.max(0, parseFloat(addonRow.price) || 0);
        const customRaw = req.body["addon_price_" + addonId];
        let unitPrice = effectiveDefaultPrice;
        if (customRaw !== undefined && String(customRaw).trim() !== "") {
          const parsedCustom = parseNonNegativeNumber(customRaw);
          if (parsedCustom === null) {
            return res.status(400).json({ success: false, message: "Addon price cannot be negative." });
          }
          if (Math.abs(parsedCustom - effectiveDefaultPrice) > 0.009) {
            if (!canOverrideAddonPrice) {
              return res.status(403).json({
                success: false,
                message: "You do not have permission to override addon prices.",
              });
            }
            unitPrice = roundMoney(parsedCustom);
            overriddenAddons.push({
              addon_id: Number(addonRow.id),
              name: String(addonRow.addon || "").trim(),
              default_price: roundMoney(effectiveDefaultPrice),
              override_price: unitPrice,
            });
          } else {
            unitPrice = roundMoney(effectiveDefaultPrice);
          }
        }
        const aRows = [addonRow];
        selectedAddons.push({
          id: Number(aRows[0].id),
          name: String(aRows[0].addon || "").trim(),
          price: Number(unitPrice.toFixed(2)),
          default_price: Number(effectiveDefaultPrice.toFixed(2)),
        });
      }
    }

    const { lineTotal } = calculateItemAddonLineTotal(selectedAddons, itemQty);
    const serializedJson = selectedAddons.length > 0 ? JSON.stringify(selectedAddons).replace(/'/g, "''") : "";
    const jsonSql = serializedJson ? `'${serializedJson}'` : "NULL";

    const upd = await DataUpdate(
      "tbl_cart_servicelist",
      `addons_json = ${jsonSql}, addon_price = ${lineTotal}`,
      `id = ${serviceListId}`,
      req.hostname,
      req.protocol,
    );
    if (upd === -1) {
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    if (overriddenAddons.length > 0) {
      const defSum = overriddenAddons.reduce((s, a) => s + a.default_price, 0);
      const ovrSum = overriddenAddons.reduce((s, a) => s + a.override_price, 0);
      logSecurityAuditEvent({
        storeId: cartStoreId,
        orderCode: cartRows[0].order_id || null,
        eventType: "addon_price_override",
        severity: ovrSum < defSum ? "warning" : "info",
        req,
        accessdata,
        amountBefore: defSum,
        amountAfter: ovrSum,
        reason: `POS cart addon price override on "${itemRow.service_name || "Item"}"`,
        metadata: { service_list_id: serviceListId, overrides: overriddenAddons },
      }).catch(() => {});
    }

    const updatedCart = await recalcCartAddonAndTotals(createdByKey, req.hostname, req.protocol);
    const cartservice = await DataFind(
      "SELECT * FROM tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        updatedCart.service_list_id +
        "')",
    );

    return res.status(200).json({
      success: true,
      cart: updatedCart,
      cartservice,
      itemId: serviceListId,
      itemAddons: selectedAddons,
      loginas,
    });
  } catch (error) {
    console.error("Error in POST /admin/item_addons:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Per-Item Addons on Edit Order mode
router.post("/edit_item_addons", auth, async (req, res) => {
  try {
    const { loginas } = req.user;
    const accessdata = await access(req.user);
    if (!requireStaffOrAdmin(req, res, accessdata, { json: true })) return;

    const scope = await resolveUserStoreScope(req.user, accessdata);
    if (!canEditOrders(accessdata, scope)) {
      return res.status(403).json({ success: false, message: "You do not have permission to edit orders." });
    }
    const canOverrideAddonPrice = canOverridePosPriceDiscount(accessdata);

    const serviceListId = parseInt(req.body.service_list_id, 10);
    const orderId = parseInt(req.body.order_id, 10);
    if (!Number.isInteger(serviceListId) || serviceListId <= 0 || !Number.isInteger(orderId) || orderId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid order or item ID." });
    }

    const ordRows = await mySqlQury("SELECT * FROM tbl_order WHERE id = ? LIMIT 1", [orderId]);
    if (!ordRows || ordRows.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found." });
    }
    if (!assertOrderStoreAccess(ordRows[0], scope)) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to modify orders from another store.",
      });
    }
    const editLock = checkOrderFinancialEditable(ordRows[0], scope);
    if (!editLock.allowed) {
      return res.status(403).json({ success: false, message: editLock.message });
    }

    const itemIds = String(ordRows[0].service_list || "")
      .split(",")
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => Number.isInteger(n) && n > 0);
    if (!itemIds.includes(serviceListId)) {
      return res.status(404).json({ success: false, message: "Item does not belong to this order." });
    }

    const itemRows = await mySqlQury("SELECT * FROM tbl_cart_servicelist WHERE id = ? LIMIT 1", [serviceListId]);
    if (!itemRows || itemRows.length === 0) {
      return res.status(404).json({ success: false, message: "Order item not found." });
    }
    const itemRow = itemRows[0];
    const itemQty = Math.max(1, parseFloat(itemRow.service_quntity) || 1);

    const isClear = String(req.body.clear_addons || "") === "1";
    const rawAddon = req.body.addon;
    const addonIds = isClear
      ? []
      : (Array.isArray(rawAddon) ? rawAddon : String(rawAddon || "").split(","))
          .map((v) => parseInt(String(v).trim(), 10))
          .filter((n) => Number.isInteger(n) && n > 0);

    const orderStoreId = Number(ordRows[0].store_id) || 0;
    const orderJobTypeId = Number(ordRows[0].job_type_id) || 0;
    const itemJobTypeId = parseInt(itemRow.service_type_id, 10) || 0;

    const selectedAddons = [];
    const overriddenAddons = [];
    const orderAddonMap = new Map();
    const orderResolvedPrices = new Map();
    if (addonIds.length > 0) {
      const uniqueIds = [...new Set(addonIds)];
      const placeholders = uniqueIds.map(() => "?").join(",");
      const [allAddonRows, resolvedList] = await Promise.all([
        mySqlQury(`SELECT id, addon, price FROM tbl_addons WHERE id IN (${placeholders})`, uniqueIds),
        Promise.all(
          uniqueIds.map((aid) =>
            resolveAddonUnitPriceForItem({
              storeId: orderStoreId,
              addonId: aid,
              itemJobTypeId,
              fallbackJobTypeId: orderJobTypeId,
            }),
          ),
        ),
      ]);
      (allAddonRows || []).forEach((r) => orderAddonMap.set(Number(r.id), r));
      uniqueIds.forEach((aid, idx) => orderResolvedPrices.set(aid, resolvedList[idx]));
    }
    for (const addonId of addonIds) {
      const addonRow = orderAddonMap.get(addonId);
      if (addonRow) {
        const resolvedJobPrice = orderResolvedPrices.has(addonId) ? orderResolvedPrices.get(addonId) : null;
        const effectiveDefaultPrice =
          resolvedJobPrice !== null ? resolvedJobPrice : Math.max(0, parseFloat(addonRow.price) || 0);
        const customRaw = req.body["addon_price_" + addonId];
        let unitPrice = effectiveDefaultPrice;
        if (customRaw !== undefined && String(customRaw).trim() !== "") {
          const parsedCustom = parseNonNegativeNumber(customRaw);
          if (parsedCustom === null) {
            return res.status(400).json({ success: false, message: "Addon price cannot be negative." });
          }
          if (Math.abs(parsedCustom - effectiveDefaultPrice) > 0.009) {
            if (!canOverrideAddonPrice) {
              return res.status(403).json({
                success: false,
                message: "You do not have permission to override addon prices.",
              });
            }
            unitPrice = roundMoney(parsedCustom);
            overriddenAddons.push({
              addon_id: Number(addonRow.id),
              name: String(addonRow.addon || "").trim(),
              default_price: roundMoney(effectiveDefaultPrice),
              override_price: unitPrice,
            });
          } else {
            unitPrice = roundMoney(effectiveDefaultPrice);
          }
        }
        const aRows = [addonRow];
        selectedAddons.push({
          id: Number(aRows[0].id),
          name: String(aRows[0].addon || "").trim(),
          price: Number(unitPrice.toFixed(2)),
          default_price: Number(effectiveDefaultPrice.toFixed(2)),
        });
      }
    }

    const { lineTotal } = calculateItemAddonLineTotal(selectedAddons, itemQty);
    const oldItemAddonTotal = roundMoney(itemRow.addon_price || 0);
    const addonDiff = roundMoney(lineTotal - oldItemAddonTotal);
    const projectedAddon = roundMoney(Math.max(0, roundMoney(ordRows[0].addon_price) + addonDiff));
    const projectedSub = roundMoney(ordRows[0].sub_total);
    const projectedCoupon = roundMoney(ordRows[0].coupon_discount);
    const projectedTax = roundMoney((projectedSub + projectedAddon - projectedCoupon) * (parseFloat(ordRows[0].tax) / 100));
    const projectedGross = roundMoney(
      projectedSub + projectedTax + projectedAddon - projectedCoupon - roundMoney(ordRows[0].extra_discount),
    );
    const paidAmt = roundMoney(ordRows[0].paid_amount);

    if (paidAmt > 0.009 && projectedGross < paidAmt - 0.009) {
      return res.status(400).json({
        success: false,
        message: `Cannot reduce addons: new order total (${projectedGross.toFixed(2)}) would be less than already paid amount (${paidAmt.toFixed(2)}). Void a payment first.`,
      });
    }

    const serializedJson = selectedAddons.length > 0 ? JSON.stringify(selectedAddons).replace(/'/g, "''") : "";
    const jsonSql = serializedJson ? `'${serializedJson}'` : "NULL";

    const upd = await DataUpdate(
      "tbl_cart_servicelist",
      `addons_json = ${jsonSql}, addon_price = ${lineTotal}`,
      `id = ${serviceListId}`,
      req.hostname,
      req.protocol,
    );
    if (upd === -1) {
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    if (overriddenAddons.length > 0) {
      const defSum = overriddenAddons.reduce((s, a) => s + a.default_price, 0);
      const ovrSum = overriddenAddons.reduce((s, a) => s + a.override_price, 0);
      logSecurityAuditEvent({
        storeId: orderStoreId,
        orderId: orderId,
        orderCode: ordRows[0].order_id,
        eventType: "addon_price_override",
        severity: ovrSum < defSum ? "high" : "warning",
        req,
        accessdata,
        amountBefore: defSum,
        amountAfter: ovrSum,
        reason: `Saved order addon price override on "${itemRow.service_name || "Item"}"`,
        metadata: { service_list_id: serviceListId, overrides: overriddenAddons },
      }).catch(() => {});
    }

    const updatedOrder = await recalcOrderAddonAndTotals(orderId, req.hostname, req.protocol);
    const cartservice = await DataFind(
      "SELECT * FROM tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        updatedOrder.service_list +
        "')",
    );

    return res.status(200).json({
      success: true,
      order_date: updatedOrder,
      cartservice,
      itemId: serviceListId,
      itemAddons: selectedAddons,
      loginas,
    });
  } catch (error) {
    console.error("Error in POST /admin/edit_item_addons:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Add Addons's to cart
router.post("/addonsadd", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var addon = req.body.addon;
    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );

    const isClear = String(req.body.clear_addons || "") === "1";
    const hasCustomTotal =
      !isClear &&
      req.body.custom_addon_price !== undefined &&
      req.body.custom_addon_price !== "";

    if (isClear) {
      addon = "0";
    } else if (addon !== undefined) {
      addon = Array.isArray(addon) ? addon.join(",") : String(addon || "0");
      if (!addon.trim()) addon = "0";
    } else if (hasCustomTotal && cart && cart.length > 0) {
      addon = String(cart[0].addon_id || "0");
    } else {
      addon = "0";
    }

    const newaddonarry = String(addon)
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s && s !== "0");

    var price = 0;
    const selected_addons = [];

    const cleanAddonIds = [...new Set(newaddonarry.map((a) => parseInt(a, 10)).filter((n) => Number.isInteger(n) && n > 0))];
    const batchAddonMap = new Map();
    if (cleanAddonIds.length > 0) {
      const placeholders = cleanAddonIds.map(() => "?").join(",");
      const batchRows = await mySqlQury(`SELECT id, addon, price FROM tbl_addons WHERE id IN (${placeholders})`, cleanAddonIds);
      (batchRows || []).forEach((r) => batchAddonMap.set(Number(r.id), r));
    }

    for (const addonId of newaddonarry) {
      const cleanId = parseInt(addonId, 10);
      if (!cleanId) continue;
      const row = batchAddonMap.get(cleanId);
      if (row) {
        const customItemRateRaw = req.body["addon_price_" + cleanId];
        const itemPrice =
          customItemRateRaw !== undefined && String(customItemRateRaw).trim() !== ""
            ? Math.max(0, parseFloat(customItemRateRaw) || 0)
            : Math.max(0, parseFloat(row.price) || 0);
        price += itemPrice;
        selected_addons.push({
          id: row.id,
          addon: row.addon,
          price: Number(itemPrice.toFixed(2)),
          default_price: Number((parseFloat(row.price) || 0).toFixed(2)),
        });
      }
    }

    if (hasCustomTotal) {
      price = Math.max(0, parseFloat(req.body.custom_addon_price) || 0);
    }
    price = Number(price.toFixed(2));
    const finalAddonStr = newaddonarry.length > 0 ? newaddonarry.join(",") : "0";

    const cartupdate = await DataUpdate(
      "tbl_cart",
      `addon_id = '${finalAddonStr}',
   addon_price = ${price},
   tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * tax / 100, 2),
   gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
   balance = ROUND(gross_total - paid_amount, 2)`,
      `created_by = '${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cartupdate === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        cart[0].service_list_id +
        "')",
    );

    return res.status(200).json({
      success: true,
      cart: cart[0],
      cartservice,
      selected_addons,
      loginas,
    });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// Add Addons's to cart (Edit Order Mode)
router.post("/edit_onsadd", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var addon = req.body.addon;

    const old_order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.body.order_id}'`,
    );
    if (!old_order_date || old_order_date.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    const isClear = String(req.body.clear_addons || "") === "1";
    const hasCustomTotal =
      !isClear &&
      req.body.custom_addon_price !== undefined &&
      req.body.custom_addon_price !== "";

    if (isClear) {
      addon = "0";
    } else if (addon !== undefined) {
      addon = Array.isArray(addon) ? addon.join(",") : String(addon || "0");
      if (!addon.trim()) addon = "0";
    } else if (hasCustomTotal) {
      addon = String(old_order_date[0].addon_data || "0");
    } else {
      addon = "0";
    }

    const newaddonarry = String(addon)
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s && s !== "0");

    var price = 0;
    const selected_addons = [];

    const cleanAddonIds = [...new Set(newaddonarry.map((a) => parseInt(a, 10)).filter((n) => Number.isInteger(n) && n > 0))];
    const batchAddonMap = new Map();
    if (cleanAddonIds.length > 0) {
      const placeholders = cleanAddonIds.map(() => "?").join(",");
      const batchRows = await mySqlQury(`SELECT id, addon, price FROM tbl_addons WHERE id IN (${placeholders})`, cleanAddonIds);
      (batchRows || []).forEach((r) => batchAddonMap.set(Number(r.id), r));
    }

    for (const addonId of newaddonarry) {
      const cleanId = parseInt(addonId, 10);
      if (!cleanId) continue;
      const row = batchAddonMap.get(cleanId);
      if (row) {
        const customItemRateRaw = req.body["addon_price_" + cleanId];
        const itemPrice =
          customItemRateRaw !== undefined && String(customItemRateRaw).trim() !== ""
            ? Math.max(0, parseFloat(customItemRateRaw) || 0)
            : Math.max(0, parseFloat(row.price) || 0);
        price += itemPrice;
        selected_addons.push({
          id: row.id,
          addon: row.addon,
          price: Number(itemPrice.toFixed(2)),
          default_price: Number((parseFloat(row.price) || 0).toFixed(2)),
        });
      }
    }

    if (hasCustomTotal) {
      price = Math.max(0, parseFloat(req.body.custom_addon_price) || 0);
    }
    price = Number(price.toFixed(2));
    const finalAddonStr = newaddonarry.length > 0 ? newaddonarry.join(",") : "0";

    const sub_total = parseFloat(old_order_date[0].sub_total) || 0;

    const tax_amount = (
      (parseFloat(sub_total) +
        parseFloat(price) -
        (parseFloat(old_order_date[0].coupon_discount) || 0)) *
      ((parseFloat(old_order_date[0].tax) || 0) / 100)
    ).toFixed(2);

    const gross_total = (
      parseFloat(sub_total) +
      parseFloat(tax_amount) +
      parseFloat(price) -
      (parseFloat(old_order_date[0].coupon_discount) || 0) -
      (parseFloat(old_order_date[0].extra_discount) || 0)
    ).toFixed(2);

    if (parseFloat(gross_total) < (parseFloat(old_order_date[0].paid_amount) || 0)) {
      req.flash("error", "gross_total Less-than paid_amount");
      return res.json(400);
    }

    const store_data = await DataFind(
      `SELECT * FROM tbl_store WHERE id = '${old_order_date[0].store_id}'`,
    );
    const shopCommission =
      store_data && store_data.length > 0 ? store_data[0].shop_commission : 0;

    const updateOrder = await DataUpdate(
      "tbl_order",
      `addon_data = '${finalAddonStr}',
   addon_price = ${price},
   tax_amount = ROUND((sub_total + addon_price - coupon_discount) * tax / 100, 2),
   gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
   balance_amount = ROUND(gross_total - paid_amount, 2),
   master_comission = ROUND((gross_total * '${shopCommission}') / 100, 2)`,
      `id = '${req.body.order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (updateOrder === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    var order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.body.order_id}'`,
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        order_date[0].service_list +
        "')",
    );

    return res.status(200).json({
      success: true,
      order_date: order_date[0],
      cartservice,
      selected_addons,
      loginas,
    });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// coupon list on ajax call
router.get("/couponlist/:id", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);

    const couid = req.params.id;
    const customer = await DataFind(
      "SELECT store_ID From tbl_customer WHERE id=" + couid + "",
    );
    var customer_order = await DataFind(
      "SELECT * From tbl_order WHERE customer_id=" + couid + "",
    );

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );

    if (customer_order.length > 0) {
      if (
        customer[0].store_ID == "" ||
        accessdata.masterstore.customer_selection == "1"
      ) {
        var coupons = await DataFind(
          "select * from tbl_coupon where start_date <= date(now()) AND end_date >= date(now()) AND status = 0 AND find_in_set('" +
            cart[0].store_id +
            "',store_list_id) AND coupon_type = 1",
        );
      } else {
        var coupons = await DataFind(
          "select * from tbl_coupon where start_date <= date(now()) AND end_date >= date(now()) AND status = 0 AND find_in_set('" +
            customer[0].store_ID +
            "',store_list_id) AND coupon_type = 1",
        );
      }

      var usedcoupon = customer_order.map((data) => data.coupon_id);
      var couponlist = coupons.filter((data, i) => {
        if (
          data.limit_forsame_user >
          usedcoupon.filter((i) => i == data.id).length
        ) {
          return true;
        }
      });
    } else {
      if (
        customer[0].store_ID == "" ||
        accessdata.masterstore.customer_selection == "1"
      ) {
        var couponlist = await DataFind(
          "select * from tbl_coupon where start_date <=date(now()) AND end_date >=date(now()) AND status=0 AND find_in_set('" +
            cart[0].store_id +
            "',store_list_id)",
        );
      } else {
        var couponlist = await DataFind(
          "select * from tbl_coupon where start_date <=date(now()) AND end_date >=date(now()) AND status=0 AND find_in_set('" +
            customer[0].store_ID +
            "',store_list_id)",
        );
      }

      // var couponlist = await DataFind(
      //   "select * from tbl_coupon where start_date <=date(now()) AND end_date >=date(now()) AND status=0 AND find_in_set('" +
      //     customer[0].store_ID +
      //     "',store_list_id)"
      // );
    }

    console.log("cart", cart);
    res.status(200).json({ cart: cart[0], couponlist });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// coupon list on ajax call
router.post("/edit_couponlist", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const couid = req.body.customer;

    const accessdata = await access(req.user);

    const customer = await DataFind(
      "SELECT store_ID From tbl_customer WHERE id=" + couid + "",
    );
    var customer_order = await DataFind(
      "SELECT * From tbl_order WHERE customer_id=" + couid + "",
    );

    const order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.body.order_id}'`,
    );
    if (customer_order.length > 0) {
      if (
        customer[0].store_ID == "" ||
        accessdata.masterstore.customer_selection == "1"
      ) {
        var couponlist = await DataFind(
          "select * from tbl_coupon where start_date <=date(now()) AND end_date >=date(now()) AND status=0 AND find_in_set('" +
            order_date[0].store_id +
            "',store_list_id) AND coupon_type=1",
        );
      } else {
        var couponlist = await DataFind(
          "select * from tbl_coupon where start_date <=date(now()) AND end_date >=date(now()) AND status=0 AND find_in_set('" +
            customer[0].store_ID +
            "',store_list_id) AND coupon_type=1",
        );
      }

      var usedcoupon = customer_order.map((data) => data.coupon_id);
    } else {
      if (
        customer[0].store_ID == "" ||
        accessdata.masterstore.customer_selection == "1"
      ) {
        var couponlist = await DataFind(
          "select * from tbl_coupon where start_date <=date(now()) AND end_date >=date(now()) AND status=0 AND find_in_set('" +
            order_date[0].store_id +
            "',store_list_id)",
        );
      } else {
        var couponlist = await DataFind(
          "select * from tbl_coupon where start_date <=date(now()) AND end_date >=date(now()) AND status=0 AND find_in_set('" +
            customer[0].store_ID +
            "',store_list_id)",
        );
      }
    }
    res.status(200).json({ order_date: order_date[0], couponlist });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// Add coupons to cart
router.get("/couponadd/:id", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var couponid = req.params.id;

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    var coupon = await DataFind(
      "select * from tbl_coupon where id=" + couponid + "",
    );

    // const cartupdate = await DataFind(
    //   "UPDATE tbl_cart SET coupon_id='" +
    //     couponid +
    //     "', coupon_discount=" +
    //     coupon[0].discount +
    //     ", tax_amount =ROUND((sub_total + addon_price - coupon_discount - extra_discount)*tax / 100,2), gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance = ROUND(gross_total - paid_amount ,2) WHERE created_by='" +
    //     loginas +
    //     "," +
    //     id +
    //     "'"
    // );

    const updateCart = await DataUpdate(
      "tbl_cart",
      `coupon_id = '${couponid}',
   coupon_discount = ${coupon[0].discount},
   tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * tax / 100, 2),
   gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
   balance = ROUND(gross_total - paid_amount, 2)`,
      `created_by = '${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (updateCart === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        cart[0].service_list_id +
        "')",
    );

    res.status(200).json({ cart: cart[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.get("/removecoupon/:id", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var couponid = req.params.id;

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    // var coupon = await DataFind(
    //   "select * from tbl_coupon where id=" + couponid + ""
    // );

    //     const cartupdate = await DataFind(`
    //   UPDATE tbl_cart
    //   SET
    //     coupon_id = '${"0"}',
    //     coupon_discount = ${"0"},
    //     tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * tax / 100, 2),
    //     gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
    //     balance = ROUND(gross_total - paid_amount, 2)
    //   WHERE
    //     created_by = '${loginas},${id}'
    // `);

    const cartupdate = await DataUpdate(
      "tbl_cart",
      `coupon_id = '0',
   coupon_discount = 0,
   tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * tax / 100, 2),
   gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
   balance = ROUND(gross_total - paid_amount, 2)`,
      `created_by = '${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cartupdate === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    var cart = await DataFind(
      "SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        cart[0].service_list_id +
        "')",
    );

    res.status(200).json({ cart: cart[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// Add coupons to cart
router.post("/edit_couponadd", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var couponid = req.body.couponid;

    // var cart = await DataFind(" SELECT * FROM tbl_cart WHERE created_by='"+loginas+','+id+"'");

    var coupon = await DataFind(
      "select * from tbl_coupon where id=" + couponid + "",
    );

    const old_order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.body.order_id}'`,
    );

    const sub_total = parseFloat(old_order_date[0].sub_total);
    const tax_amount = (
      (parseFloat(sub_total) +
        parseFloat(old_order_date[0].addon_price) -
        parseFloat(coupon[0].discount)) *
      (parseFloat(old_order_date[0].tax) / 100)
    ).toFixed(2);
    const gross_total = (
      parseFloat(sub_total) +
      parseFloat(tax_amount) +
      parseFloat(old_order_date[0].addon_price) -
      parseFloat(coupon[0].discount) -
      parseFloat(old_order_date[0].extra_discount)
    ).toFixed(2);

    if (gross_total < old_order_date[0].paid_amount) {
      req.flash("error", "gross_total Less-than paid_amount");
      return res.json(400);
    }

    const store_data = await DataFind(
      `SELECT * FROM tbl_store WHERE id = '${old_order_date[0].store_id}'`,
    );

    // await DataFind(
    //   "UPDATE tbl_order SET coupon_id='" +
    //     couponid +
    //     "', coupon_discount=" +
    //     coupon[0].discount +
    //     ", tax_amount =ROUND((sub_total + addon_price - coupon_discount)*tax / 100,2), gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance_amount = ROUND(gross_total - paid_amount ,2), master_comission = ROUND((gross_total * '" +
    //     store_data[0].shop_commission +
    //     "') / 100,2) WHERE id='" +
    //     req.body.order_id +
    //     "'"
    // );

    const orderUpdate = await DataUpdate(
      "tbl_order",
      `coupon_id = '${couponid}',
     coupon_discount = ${coupon[0].discount},
     tax_amount = ROUND((sub_total + addon_price - coupon_discount) * tax / 100, 2),
     gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
     balance_amount = ROUND(gross_total - paid_amount, 2),
     master_comission = ROUND((gross_total * ${store_data[0].shop_commission}) / 100, 2)`,
      `id = '${req.body.order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (orderUpdate === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    // const cartupdate = await DataFind("UPDATE tbl_cart SET coupon_id='"+couponid+"', coupon_discount="+coupon[0].discount+", tax_amount =ROUND((sub_total + addon_price - coupon_discount - extra_discount)*tax / 100,2), gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance = ROUND(gross_total - paid_amount ,2) WHERE created_by='"+loginas+','+id+"'");

    // var cart = await DataFind(" SELECT * FROM tbl_cart WHERE created_by='"+loginas+','+id+"'");
    const order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.body.order_id}'`,
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        order_date[0].service_list +
        "')",
    );

    res.status(200).json({ order_date: order_date[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.post("/edit_couponremove/", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var couponid = req.body.couponid;

    // var cart = await DataFind(" SELECT * FROM tbl_cart WHERE created_by='"+loginas+','+id+"'");

    var coupon = await DataFind(
      "select * from tbl_coupon where id=" + couponid + "",
    );

    const old_order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.body.order_id}'`,
    );

    const sub_total = parseFloat(old_order_date[0].sub_total);
    const tax_amount = (
      (parseFloat(sub_total) +
        parseFloat(old_order_date[0].addon_price) -
        parseFloat(coupon[0].discount)) *
      (parseFloat(old_order_date[0].tax) / 100)
    ).toFixed(2);
    const gross_total = (
      parseFloat(sub_total) +
      parseFloat(tax_amount) +
      parseFloat(old_order_date[0].addon_price) -
      parseFloat(coupon[0].discount) -
      parseFloat(old_order_date[0].extra_discount)
    ).toFixed(2);

    if (gross_total < old_order_date[0].paid_amount) {
      req.flash("error", "gross_total Less-than paid_amount");
      return res.json(400);
    }

    const store_data = await DataFind(
      `SELECT * FROM tbl_store WHERE id = '${old_order_date[0].store_id}'`,
    );

    // await DataFind(
    //   "UPDATE tbl_order SET coupon_id='0', coupon_discount='0', tax_amount =ROUND((sub_total + addon_price - coupon_discount)*tax / 100,2), gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance_amount = ROUND(gross_total - paid_amount ,2), master_comission = ROUND((gross_total * '" +
    //     store_data[0].shop_commission +
    //     "') / 100,2) WHERE id='" +
    //     req.body.order_id +
    //     "'"
    // );

    const orderUpdate = await DataUpdate(
      "tbl_order",
      `coupon_id = '0',
   coupon_discount = 0,
   tax_amount = ROUND((sub_total + addon_price - coupon_discount) * tax / 100, 2),
   gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
   balance_amount = ROUND(gross_total - paid_amount, 2),
   master_comission = ROUND((gross_total * ${store_data[0].shop_commission}) / 100, 2)`,
      `id = '${req.body.order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (orderUpdate === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    // const cartupdate = await DataFind("UPDATE tbl_cart SET coupon_id='"+couponid+"', coupon_discount="+coupon[0].discount+", tax_amount =ROUND((sub_total + addon_price - coupon_discount - extra_discount)*tax / 100,2), gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance = ROUND(gross_total - paid_amount ,2) WHERE created_by='"+loginas+','+id+"'");

    // var cart = await DataFind(" SELECT * FROM tbl_cart WHERE created_by='"+loginas+','+id+"'");
    const order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.body.order_id}'`,
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        order_date[0].service_list +
        "')",
    );

    res.status(200).json({ order_date: order_date[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// Add manual coupons to cart
router.get("/manualcoupon/:id", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (!requireStaffOrAdmin(req, res, accessdata, { json: true })) return;

    var couponcode = String(req.params.id || "").trim().toUpperCase();

    var cart = await mySqlQury(
      "SELECT * FROM tbl_cart WHERE created_by = ? LIMIT 1",
      [`${loginas},${id}`],
    );
    if (!cart || cart.length === 0) {
      return res.status(404).json({ status: "error", message: "Active cart not found" });
    }

    const subtotalWithAddons = roundMoney(
      (parseFloat(cart[0].sub_total) || 0) + (parseFloat(cart[0].addon_price) || 0),
    );
    const couponCheck = await validateCouponForStore(
      couponcode,
      cart[0].store_id || store,
      subtotalWithAddons,
    );

    if (!couponCheck.valid) {
      return res.status(200).json({
        cart: cart[0],
        status: "error",
        message: couponCheck.message,
      });
    }

    const couponRow = couponCheck.coupon;
    const customer_order = await mySqlQury(
      "SELECT id, coupon_id FROM tbl_order WHERE customer_id = ?",
      [cart[0].customer_id || 0],
    );

    if (Number(couponRow.coupon_type) === 2 && customer_order.length > 0) {
      return res.status(200).json({
        cart: cart[0],
        status: "error",
        message: "This coupon is valid only for the customer's first order.",
      });
    }
    const usedCount = customer_order.filter((o) => String(o.coupon_id) === String(couponRow.id)).length;
    if (Number(couponRow.limit_forsame_user) > 0 && Number(couponRow.limit_forsame_user) <= usedCount) {
      return res.status(200).json({
        cart: cart[0],
        status: "error",
        message: "Customer has reached the usage limit for this coupon.",
      });
    }

    const couponDiscount = Math.min(couponCheck.discount, subtotalWithAddons);

    const cartupdate = await DataUpdate(
      "tbl_cart",
      `coupon_id = '${couponRow.id}',
   coupon_discount = ${couponDiscount},
   tax_amount = ROUND(GREATEST(0, sub_total + addon_price - coupon_discount - extra_discount) * tax / 100, 2),
   gross_total = ROUND(GREATEST(0, sub_total + tax_amount + addon_price - coupon_discount - extra_discount), 2),
   balance = ROUND(gross_total - paid_amount, 2)`,
      `created_by = '${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cartupdate === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        cart[0].service_list_id +
        "')",
    );

    res.status(200).json({ cart: cart[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// edit manual coupons to cart
router.post("/edit_manualcoupon", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (!requireStaffOrAdmin(req, res, accessdata, { json: true })) return;

    const scope = await resolveUserStoreScope(req.user, accessdata);
    if (!canEditOrders(accessdata, scope)) {
      return res.status(403).json({
        success: false,
        status: "error",
        message: "You do not have permission to edit orders.",
      });
    }

    const orderId = parseInt(req.body.order_id, 10);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      return res.status(400).json({ success: false, status: "error", message: "Invalid order ID." });
    }

    const couponcode = String(req.body.code || "").trim().toUpperCase();
    const old_order_date = await mySqlQury(
      "SELECT * FROM tbl_order WHERE id = ? LIMIT 1",
      [orderId],
    );
    if (!old_order_date || old_order_date.length === 0) {
      return res.status(404).json({ success: false, status: "error", message: "Order not found." });
    }
    if (!assertOrderStoreAccess(old_order_date[0], scope)) {
      return res.status(403).json({
        success: false,
        status: "error",
        message: "You are not authorized to modify orders from another store.",
      });
    }
    const editLock = checkOrderFinancialEditable(old_order_date[0], scope);
    if (!editLock.allowed) {
      return res.status(403).json({ success: false, status: "error", message: editLock.message });
    }

    const subtotalWithAddons = roundMoney(
      (parseFloat(old_order_date[0].sub_total) || 0) + (parseFloat(old_order_date[0].addon_price) || 0),
    );
    const couponCheck = await validateCouponForStore(
      couponcode,
      old_order_date[0].store_id,
      subtotalWithAddons,
    );
    if (!couponCheck.valid) {
      return res.status(200).json({
        old_order_date: old_order_date[0],
        status: "error",
        message: couponCheck.message,
      });
    }

    const coupon = [couponCheck.coupon];
    const couponDiscount = Math.min(couponCheck.discount, subtotalWithAddons);

    const customer_order = await mySqlQury(
      "SELECT id, coupon_id FROM tbl_order WHERE customer_id = ? AND id != ?",
      [old_order_date[0].customer_id || 0, orderId],
    );

    if (Number(coupon[0].coupon_type) === 2 && customer_order.length > 0) {
      return res.status(200).json({
        old_order_date: old_order_date[0],
        status: "error",
        message: "This coupon is valid only for the customer's first order.",
      });
    }
    const usedCount = customer_order.filter((o) => String(o.coupon_id) === String(coupon[0].id)).length;
    if (Number(coupon[0].limit_forsame_user) > 0 && Number(coupon[0].limit_forsame_user) <= usedCount) {
      return res.status(200).json({
        old_order_date: old_order_date[0],
        status: "error",
        message: "Customer has reached the usage limit for this coupon.",
      });
    }

    const sub_total = roundMoney(old_order_date[0].sub_total);
    const addon_price = roundMoney(old_order_date[0].addon_price);
    const tax_amount = roundMoney(
      Math.max(0, sub_total + addon_price - couponDiscount) * (parseFloat(old_order_date[0].tax) / 100),
    );
    const gross_total = roundMoney(
      Math.max(0, sub_total + tax_amount + addon_price - couponDiscount - roundMoney(old_order_date[0].extra_discount)),
    );
    const paidAmt = roundMoney(old_order_date[0].paid_amount);

    if (paidAmt > 0.009 && gross_total < paidAmt - 0.009) {
      return res.status(400).json({
        success: false,
        status: "error",
        message: `Cannot apply coupon: resulting total (${gross_total.toFixed(2)}) would be less than already paid amount (${paidAmt.toFixed(2)}).`,
      });
    }

    coupon[0].discount = couponDiscount;

    const store_data = await mySqlQury(
      "SELECT * FROM tbl_store WHERE id = ? LIMIT 1",
      [old_order_date[0].store_id],
    );

    const orderUpdate = await DataUpdate(
      "tbl_order",
      `coupon_id = '${coupon[0].id}',
         coupon_discount = ${coupon[0].discount},
         tax_amount = ROUND((sub_total + addon_price - coupon_discount) * tax / 100, 2),
         gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
         balance_amount = ROUND(gross_total - paid_amount, 2),
         master_comission = ROUND((gross_total * ${store_data[0].shop_commission}) / 100, 2)`,
      `id = '${req.body.order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (orderUpdate === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    // const cartupdate = await DataFind("UPDATE tbl_cart SET coupon_id='"+coupon[0].id+"', coupon_discount="+coupon[0].discount+", tax_amount =ROUND((sub_total + addon_price - coupon_discount - extra_discount)*tax / 100,2), gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance = ROUND(gross_total - paid_amount,2)  WHERE created_by='"+loginas+','+id+"'");

    const order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id='${req.body.order_id}'`,
    );
    // var cart = await DataFind(" SELECT * FROM tbl_cart WHERE created_by='"+loginas+','+id+"'");
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        order_date[0].service_list +
        "')",
    );

    res.status(200).json({ order_date: order_date[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// payment model require data
router.get("/paymentdata", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    if (!cart || cart.length === 0) {
      return res.status(404).json({ success: false, message: "Cart not found" });
    }

    const storeId = cart[0].store_id || store || 1;
    var payment = await DataFind(
      "SELECT id, ac_name From tbl_account WHERE store_ID=" +
        storeId +
        " AND delet_flage != '1'  ",
    );

    let defaultTypeSetting = "Cash";
    const storeSettings = await DataFind(
      `SELECT default_payment_type FROM tbl_store WHERE id = '${storeId}' LIMIT 1`
    );
    if (storeSettings.length > 0 && storeSettings[0].default_payment_type && String(storeSettings[0].default_payment_type).trim()) {
      defaultTypeSetting = String(storeSettings[0].default_payment_type).trim();
    } else {
      const masterSettings = await DataFind(
        `SELECT default_payment_type FROM tbl_master_shop WHERE id = 1 LIMIT 1`
      );
      if (masterSettings.length > 0 && masterSettings[0].default_payment_type && String(masterSettings[0].default_payment_type).trim()) {
        defaultTypeSetting = String(masterSettings[0].default_payment_type).trim();
      }
    }

    let defaultAccountId = "";
    if (payment && payment.length > 0) {
      const matched = payment.find(
        (p) => String(p.id) === String(defaultTypeSetting) || String(p.ac_name).toLowerCase() === defaultTypeSetting.toLowerCase()
      );
      defaultAccountId = matched ? String(matched.id) : String(payment[0].id);
    }

    return res.status(200).json({ cart: cart[0], payment: payment || [], default_payment_type: defaultAccountId });
  } catch (error) {
    console.error("Error in /paymentdata:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// edit payment model require data
router.post("/edit_paymentdata", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (!requireStaffOrAdmin(req, res, accessdata, { json: true })) return;

    const scope = await resolveUserStoreScope(req.user, accessdata);
    const reqOrderId = parseInt(req.body.order_id, 10);
    if (!Number.isInteger(reqOrderId) || reqOrderId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid order ID." });
    }

    const order_date = await mySqlQury(
      "SELECT * FROM tbl_order WHERE id = ? LIMIT 1",
      [reqOrderId],
    );
    if (!order_date || order_date.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }
    if (!assertOrderStoreAccess(order_date[0], scope)) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to access orders from another store.",
      });
    }

    const storeId = order_date[0].store_id || store || 1;
    var payment = await DataFind(
      "SELECT id, ac_name From tbl_account WHERE store_ID=" +
        storeId +
        " AND delet_flage != '1'  ",
    );

    let defaultTypeSetting = "Cash";
    const storeSettings = await DataFind(
      `SELECT default_payment_type FROM tbl_store WHERE id = '${storeId}' LIMIT 1`
    );
    if (storeSettings.length > 0 && storeSettings[0].default_payment_type && String(storeSettings[0].default_payment_type).trim()) {
      defaultTypeSetting = String(storeSettings[0].default_payment_type).trim();
    } else {
      const masterSettings = await DataFind(
        `SELECT default_payment_type FROM tbl_master_shop WHERE id = 1 LIMIT 1`
      );
      if (masterSettings.length > 0 && masterSettings[0].default_payment_type && String(masterSettings[0].default_payment_type).trim()) {
        defaultTypeSetting = String(masterSettings[0].default_payment_type).trim();
      }
    }

    let defaultAccountId = "";
    if (payment && payment.length > 0) {
      const matched = payment.find(
        (p) => String(p.id) === String(defaultTypeSetting) || String(p.ac_name).toLowerCase() === defaultTypeSetting.toLowerCase()
      );
      defaultAccountId = matched ? String(matched.id) : String(payment[0].id);
    }

    const payment_history = await getOrderPaymentHistory(order_date[0].id, { includeVoided: true });
    const payment_status = computeOrderPaymentStatus(
      order_date[0].gross_total,
      order_date[0].paid_amount,
      order_date[0].balance_amount,
    );

    return res.status(200).json({
      order_date: order_date[0],
      payment: payment || [],
      default_payment_type: defaultAccountId,
      payment_history,
      payment_status,
    });
  } catch (error) {
    console.error("Error in /edit_paymentdata:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Edit order save from modal
router.post("/edit_order", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (!requireStaffOrAdmin(req, res, accessdata, { json: true })) return;

    const scope = await resolveUserStoreScope(req.user, accessdata);
    if (!canEditOrders(accessdata, scope)) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to edit orders.",
      });
    }

    var {
      order_id,
      deliverydate,
      extradiscount,
      paid_amount,
      payment_type,
      note,
      reference_number,
    } = req.body;
    const parsedOrderId = parseInt(order_id, 10);
    if (!Number.isInteger(parsedOrderId) || parsedOrderId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid order ID." });
    }

    const validPaid = parseNonNegativeNumber(paid_amount === undefined || paid_amount === "" ? 0 : paid_amount);
    if (validPaid === null) {
      return res.status(400).json({ success: false, message: "Payment amount cannot be negative." });
    }
    paid_amount = roundMoney(validPaid);

    const validExtraDiscount = parseNonNegativeNumber(extradiscount === undefined || extradiscount === "" ? 0 : extradiscount);
    if (validExtraDiscount === null) {
      return res.status(400).json({ success: false, message: "Extra discount cannot be negative." });
    }
    extradiscount = roundMoney(validExtraDiscount);

    if (paid_amount > 0.009 && !canCollectOrderPayment(accessdata, scope)) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to collect payments.",
      });
    }

    const old_order = await mySqlQury(
      "SELECT * FROM tbl_order WHERE id = ? LIMIT 1",
      [parsedOrderId],
    );
    if (!old_order || old_order.length === 0) {
      return res
        .status(404)
        .json({ success: false, message: "Order not found" });
    }

    const order = old_order[0];
    if (!assertOrderStoreAccess(order, scope)) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to modify orders from another store.",
      });
    }
    if (Number(order.order_status) === 6) {
      return res.status(400).json({
        success: false,
        message: "Cannot update or collect payment on a voided/cancelled order.",
      });
    }

    const validEditOrderCustomer = await validateOrderCustomer(order.customer_id);
    if (!validEditOrderCustomer) {
      return res
        .status(400)
        .json({ success: false, message: "Cannot save order without a valid customer." });
    }
    const previousExtraDiscount = roundMoney(order.extra_discount);
    if (!canOverridePosPriceDiscount(accessdata)) {
      extradiscount = previousExtraDiscount;
    }
    const sub_total = roundMoney(order.sub_total);
    const addon_price = roundMoney(order.addon_price);
    const coupon_discount = roundMoney(order.coupon_discount);
    const tax_rate = parseFloat(order.tax) || 0;

    const tax_amount = roundMoney(
      Math.max(0, sub_total + addon_price - coupon_discount) * (tax_rate / 100),
    );
    const maxGrossBeforeExtra = roundMoney(sub_total + tax_amount + addon_price - coupon_discount);
    if (extradiscount > maxGrossBeforeExtra + 0.009) {
      return res.status(400).json({
        success: false,
        message: `Extra discount (${extradiscount.toFixed(2)}) cannot exceed order total (${maxGrossBeforeExtra.toFixed(2)}).`,
      });
    }
    const gross_total = roundMoney(Math.max(0, maxGrossBeforeExtra - extradiscount));
    if (Math.abs(extradiscount - previousExtraDiscount) > 0.009) {
      logSecurityAuditEvent({
        storeId: Number(order.store_id) || 0,
        orderId: Number(order.id),
        orderCode: order.order_id,
        eventType: "manual_discount",
        severity: extradiscount > previousExtraDiscount ? "high" : "warning",
        req,
        accessdata,
        amountBefore: previousExtraDiscount,
        amountAfter: extradiscount,
        reason: `Extra discount updated on saved order #${order.order_id}`,
        metadata: { old_gross: roundMoney(order.gross_total), new_gross: gross_total },
      }).catch(() => {});
    }

    const previous_paid = parseFloat(order.paid_amount) || 0;
    if (gross_total < previous_paid - 0.009) {
      return res.status(400).json({
        success: false,
        message: `Order total (${gross_total.toFixed(2)}) cannot be less than already paid amount (${previous_paid.toFixed(2)}).`,
      });
    }
    const remaining_before_pay = parseFloat(Math.max(0, gross_total - previous_paid).toFixed(2));
    if (paid_amount < 0) {
      return res.status(400).json({
        success: false,
        message: "Payment amount cannot be negative.",
      });
    }
    if (paid_amount > remaining_before_pay + 0.009) {
      return res.status(400).json({
        success: false,
        message: `New payment (${paid_amount.toFixed(2)}) cannot exceed remaining balance (${remaining_before_pay.toFixed(2)}).`,
      });
    }
    if (paid_amount > 0 && (!payment_type || String(payment_type) === "0")) {
      return res.status(400).json({
        success: false,
        message: "Please select a payment method / account.",
      });
    }

    const total_paid = previous_paid;
    const balance_amount = remaining_before_pay;

    const store_data = await DataFind(
      `SELECT * FROM tbl_store WHERE id = '${order.store_id}'`,
    );
    const shop_commission =
      store_data && store_data[0]
        ? parseFloat(store_data[0].shop_commission)
        : 0;
    const master_comission = parseFloat(
      ((gross_total * shop_commission) / 100).toFixed(2),
    );

    let delDate = deliverydate || order.delivery_date;
    if (delDate) {
      delDate = formatMySQLDateTime(
        delDate,
        req.body.deliverytime || "16:00:00",
      );
    }

    let pickDate = req.body.pickupdate || order.pickup_date || delDate;
    if (pickDate) {
      pickDate = formatMySQLDateTime(
        pickDate,
        req.body.pickuptime || "16:00:00",
      );
    }

    let editOrderType = req.body.order_type || order.order_type || "Counter & Counter";

    const orderNotes = note !== undefined ? note : order.note;
    const refNum =
      reference_number !== undefined
        ? reference_number
        : order.reference_number || "";

    const promoteDraftClause =
      Number(order.order_status) === 8 &&
      String(order.service_list || "").trim() !== "" &&
      String(order.service_list || "").trim() !== "0"
        ? "order_status = 1, stutus_change_date = CURRENT_TIMESTAMP,"
        : "";

    await DataUpdate(
      `tbl_order`,
      `
        ${promoteDraftClause}
        order_type = '${editOrderType.replace(/'/g, "\\'")}',
        pickup_date = '${pickDate}',
        delivery_date = '${delDate}',
        extra_discount = ${extradiscount},
        sub_total = ${sub_total},
        tax_amount = ${tax_amount},
        gross_total = ${gross_total},
        paid_amount = ${total_paid},
        balance_amount = ${balance_amount},
        master_comission = ${master_comission},
        note = '${String(orderNotes || "").replace(/'/g, "\\'")}',
        reference_number = '${String(refNum || "").replace(/'/g, "\\'")}'
      `,
      `id = '${parsedOrderId}'`,
      req.hostname,
      req.protocol,
    );

    let recordedPaymentMethodLabel = "";
    if (paid_amount > 0 && payment_type) {
      const editPayResult = await recordOrderPayment({
        orderId: parsedOrderId,
        amount: paid_amount,
        paymentAccount: payment_type,
        referenceNumber: refNum,
        note: req.body.payment_note || "",
        source: "pos_edit",
        actor: `${loginas},${id}`,
        actorName: (accessdata && accessdata.topbardata && accessdata.topbardata.name) || req.user.username || "",
      });
      recordedPaymentMethodLabel =
        (editPayResult && editPayResult.payment && editPayResult.payment.payment_method) || "";
    }

    const updated_order = await mySqlQury(
      "SELECT * FROM tbl_order WHERE id = ? LIMIT 1",
      [parsedOrderId],
    );
    const customer_data = await DataFind(
      `SELECT * FROM tbl_customer WHERE id = '${order.customer_id}'`,
    );
    const cartservice = await DataFind(
      `SELECT * FROM tbl_cart_servicelist WHERE find_in_set(id, '${order.service_list}')`,
    );
    let addonslist = [];
    if (order.addon_data && order.addon_data.length > 0) {
      addonslist = await DataFind(
        `SELECT id, addon as name, price FROM tbl_addons WHERE find_in_set(id, '${order.addon_data}')`,
      );
    }

    if (updated_order && updated_order.length > 0) {
      broadcastCalendarChange({
        action: "order_updated",
        order_id: updated_order[0].id,
        order_code: updated_order[0].order_id,
        store_id: updated_order[0].store_id,
      });

      const oldDelStr = order.delivery_date ? new Date(order.delivery_date).toISOString().slice(0, 16) : "";
      const newDelStr = updated_order[0].delivery_date ? new Date(updated_order[0].delivery_date).toISOString().slice(0, 16) : "";
      const scheduleChanged = Boolean(oldDelStr && newDelStr && oldDelStr !== newDelStr);
      const isRouteIntake = isRoutePickupOrderType(updated_order[0].order_type) && cartservice && cartservice.length > 0;

      let editEventKey = "order_modified";
      if (isRouteIntake && Number(order.extra_discount || 0) === 0 && Number(order.paid_amount || 0) === 0 && !req.body._already_priced) {
        editEventKey = "route_intake_priced";
      } else if (scheduleChanged) {
        editEventKey = "schedule_rescheduled";
      }

      dispatchCustomerNotification({
        eventKey: editEventKey,
        storeId: updated_order[0].store_id,
        customerId: updated_order[0].customer_id,
        orderId: updated_order[0].id,
        dispatchMode: "auto",
        sourcePage: "pos_edit",
        triggeredBy: req.user ? (req.user.username || req.user.name || "pos_cashier") : "pos_cashier",
        accessdata,
      }).catch((e) => console.error("Edit order notification error:", e.message));

      if (paid_amount > 0) {
        dispatchCustomerNotification({
          eventKey: "payment_received",
          storeId: updated_order[0].store_id,
          customerId: updated_order[0].customer_id,
          orderId: updated_order[0].id,
          dispatchMode: "auto",
          sourcePage: "pos_edit",
          triggeredBy: req.user ? (req.user.username || req.user.name || "pos_cashier") : "pos_cashier",
          extraData: {
            paidNow: paid_amount,
            paymentMethod: recordedPaymentMethodLabel || "Payment",
            referenceNumber: refNum,
          },
          accessdata,
        }).catch((e) => console.error("Edit order payment notification error:", e.message));
      }
    }

    return res.json({
      success: true,
      order: updated_order[0],
      shope: store_data[0] || {},
      customer: customer_data[0] || {},
      cartservice: cartservice || [],
      addonslist: addonslist || [],
      paymenttype: recordedPaymentMethodLabel || payment_type || "cash",
    });
  } catch (error) {
    console.error("Error in /admin/edit_order:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// Edit order direct quick save
router.post("/edit_order_direct", auth, async (req, res) => {
  try {
    const accessdata = await access(req.user);
    if (!requireStaffOrAdmin(req, res, accessdata, { json: true })) return;

    const scope = await resolveUserStoreScope(req.user, accessdata);
    if (!canEditOrders(accessdata, scope)) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to edit orders.",
      });
    }

    const { order_id, delivery_date } = req.body;
    const parsedDirectOrderId = parseInt(order_id, 10);
    if (!Number.isInteger(parsedDirectOrderId) || parsedDirectOrderId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid order ID." });
    }

    const old_order = await mySqlQury(
      "SELECT * FROM tbl_order WHERE id = ? LIMIT 1",
      [parsedDirectOrderId],
    );
    if (!old_order || old_order.length === 0) {
      return res
        .status(404)
        .json({ success: false, message: "Order not found" });
    }

    const order = old_order[0];
    if (!assertOrderStoreAccess(order, scope)) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to modify orders from another store.",
      });
    }
    const editLock = checkOrderFinancialEditable(order, scope);
    if (!editLock.allowed) {
      return res.status(403).json({ success: false, message: editLock.message });
    }

    const validDirectEditCustomer = await validateOrderCustomer(order.customer_id);
    if (!validDirectEditCustomer) {
      return res
        .status(400)
        .json({ success: false, message: "Cannot save order without a valid customer." });
    }
    let cartservice = [];
    if (order.service_list && order.service_list.trim().length > 0 && order.service_list.trim() !== "0") {
      cartservice = await DataFind(
        `SELECT * FROM tbl_cart_servicelist WHERE find_in_set(id, '${order.service_list}')`,
      );
    }

    let sub_total = 0;
    cartservice.forEach((item) => {
      sub_total +=
        (parseFloat(item.service_type_price) || 0) *
        (parseFloat(item.service_quntity) || 1);
    });
    sub_total = roundMoney(sub_total);

    const addon_price = roundMoney(order.addon_price);
    const coupon_discount = roundMoney(order.coupon_discount);
    const extra_discount = roundMoney(order.extra_discount);
    const tax_rate = parseFloat(order.tax) || 0;

    const tax_amount = roundMoney(
      Math.max(0, sub_total + addon_price - coupon_discount) * (tax_rate / 100),
    );
    const gross_total = roundMoney(
      Math.max(0, sub_total + tax_amount + addon_price - coupon_discount - extra_discount),
    );
    const paid_amount = roundMoney(order.paid_amount);
    if (paid_amount > 0.009 && gross_total < paid_amount - 0.009) {
      return res.status(400).json({
        success: false,
        message: `Order total (${gross_total.toFixed(2)}) cannot be less than already paid amount (${paid_amount.toFixed(2)}).`,
      });
    }
    const balance_amount = roundMoney(Math.max(0, gross_total - paid_amount));

    const store_data = await mySqlQury(
      "SELECT * FROM tbl_store WHERE id = ? LIMIT 1",
      [order.store_id],
    );
    const shop_commission =
      store_data && store_data[0]
        ? parseFloat(store_data[0].shop_commission)
        : 0;
    const master_comission = roundMoney((gross_total * shop_commission) / 100);

    let deliveryUpdate = "";
    if (req.body.ready_date) {
      let fullReady = formatMySQLDateTime(
        req.body.ready_date,
        req.body.ready_time || "16:00:00",
      );
      deliveryUpdate += `ready_date = '${fullReady}',`;
    }
    if (delivery_date) {
      let fullDelivery = formatMySQLDateTime(
        delivery_date,
        req.body.delivery_time || "16:00:00",
      );
      deliveryUpdate += `delivery_date = '${fullDelivery}',`;
    }
    if (req.body.pickup_date) {
      let fullPickup = formatMySQLDateTime(
        req.body.pickup_date,
        req.body.pickup_time || "16:00:00",
      );
      deliveryUpdate += `pickup_date = '${fullPickup}',`;
    }
    if (req.body.order_type) {
      deliveryUpdate += `order_type = '${req.body.order_type.replace(/'/g, "\\'")}',`;
    }
    if (Number(order.order_status) === 8 && cartservice.length > 0) {
      deliveryUpdate += `order_status = 1, stutus_change_date = CURRENT_TIMESTAMP,`;
    }

    await DataUpdate(
      `tbl_order`,
      `
        ${deliveryUpdate}
        sub_total = ${sub_total},
        tax_amount = ${tax_amount},
        gross_total = ${gross_total},
        balance_amount = ${balance_amount},
        master_comission = ${master_comission}
      `,
      `id = '${parsedDirectOrderId}'`,
      req.hostname,
      req.protocol,
    );

    broadcastCalendarChange({
      action: "order_updated",
      order_id: order.id,
      order_code: order.order_id,
      store_id: order.store_id,
    });

    const oldDelDirect = order.delivery_date ? new Date(order.delivery_date).toISOString().slice(0, 16) : "";
    const newDelDirect = delivery_date ? formatMySQLDateTime(delivery_date, req.body.delivery_time || "16:00:00").slice(0, 16).replace(" ", "T") : oldDelDirect;
    const directScheduleChanged = Boolean(oldDelDirect && newDelDirect && oldDelDirect !== newDelDirect);
    const directEventKey = (isRoutePickupOrderType(req.body.order_type || order.order_type) && cartservice.length > 0 && Number(order.paid_amount || 0) === 0)
      ? "route_intake_priced"
      : (directScheduleChanged ? "schedule_rescheduled" : "order_modified");

    dispatchCustomerNotification({
      eventKey: directEventKey,
      storeId: order.store_id,
      customerId: order.customer_id,
      orderId: order.id,
    }).catch((e) => console.error("Direct edit notification error:", e.message));

    return res.json({ success: true, order_id });
  } catch (error) {
    console.error("Error in /admin/edit_order_direct:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

async function buildRouteOrderNotificationPayload({
  orderPrimaryId,
  orderCode,
  orderType,
  orderFullDate,
  pickupDate,
  deliveryDate,
  customerId,
  storeId,
  user,
  accessdata,
}) {
  const isRouteOrder =
    Boolean(orderType) &&
    orderType !== "Counter & Counter" &&
    orderType !== "Customer drop-off & Store collection";
  const isCustomerCreator =
    String(user?.loginas) === "0" || accessdata?.logas === "custmor";
  const isStaffCreator =
    !isCustomerCreator && String(accessdata?.topbardata?.is_staff) !== "0";
  const shouldAlertAdmin =
    isRouteOrder && (isCustomerCreator || isStaffCreator);

  const custRows = customerId
    ? await DataFind(
        `SELECT first_name, last_name, name FROM tbl_customer WHERE id = '${customerId}' LIMIT 1`,
      )
    : [];
  const custObj = custRows && custRows[0] ? custRows[0] : {};
  const customerName =
    custObj.last_name || custObj.first_name
      ? `${custObj.last_name || ""}, ${custObj.first_name || ""}`
          .trim()
          .replace(/^,\s*|,\s*$/g, "")
      : custObj.name || "Customer";

  const creatorRole = isCustomerCreator
    ? "Customer"
    : isStaffCreator
      ? "Staff"
      : "Admin";
  const creatorName = accessdata?.topbardata?.name || creatorRole;

  const hasPickup =
    orderType === "Route & Route" ||
    orderType === "Route & Counter" ||
    orderType === "R & R" ||
    orderType === "R & C" ||
    orderType === "Pick-up & Delivery" ||
    orderType === "Pick-up & Counter" ||
    orderType === "Store collection & Store delivery";
  const hasDelivery =
    orderType === "Route & Route" ||
    orderType === "Counter & Route" ||
    orderType === "R & R" ||
    orderType === "C & R" ||
    orderType === "Pick-up & Delivery" ||
    orderType === "Counter & Delivery" ||
    orderType === "Customer drop-off & Store delivery" ||
    orderType === "Store collection & Store delivery";

  const fmtDT = (dt) => {
    if (!dt) return "";
    const d = new Date(dt);
    if (isNaN(d.getTime())) return String(dt);
    return d.toLocaleString("en-US", {
      month: "short",
      day: "2-digit",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    });
  };

  const scheduleParts = [];
  if (hasPickup && pickupDate) {
    scheduleParts.push(`Pick-up: ${fmtDT(pickupDate)}`);
  }
  if (hasDelivery && deliveryDate) {
    scheduleParts.push(`Delivery: ${fmtDT(deliveryDate)}`);
  }
  const scheduleSummary = scheduleParts.join(" | ");

  const rawNotificationMsg = isRouteOrder
    ? `Route Order #${orderCode} (${orderType}) placed by ${creatorRole} (${creatorName}) for ${customerName}${scheduleSummary ? " — " + scheduleSummary : ""}`
    : `There is a new order registered, please check it orderid ${orderCode}.`;

  return {
    isRouteOrder,
    shouldAlertAdmin,
    creatorRole,
    creatorName,
    customerName,
    scheduleSummary,
    notificationMsg: rawNotificationMsg.replace(/'/g, "\\'"),
    rawNotificationMsg,
    broadcastPayload: {
      action: "order_created",
      order_id: orderPrimaryId,
      order_code: orderCode,
      store_id: storeId,
      is_route_order_alert: shouldAlertAdmin,
      order_type: orderType,
      placed_by_role: creatorRole,
      placed_by_name: creatorName,
      customer_name: customerName,
      schedule_summary: scheduleSummary,
      notification_text: rawNotificationMsg,
      date: orderFullDate,
    },
  };
}

//save order
router.post("/order", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (!requireStaffOrAdmin(req, res, accessdata, { json: true })) return;

    const scope = await resolveUserStoreScope(req.user, accessdata);

    var {
      deliverydate,
      deliverytime,
      extradiscount,
      paid_amount,
      note,
      reference_number,
    } = req.body;

    const validPaid = parseNonNegativeNumber(paid_amount === undefined || paid_amount === "" ? 0 : paid_amount);
    if (validPaid === null) {
      return res.status(400).json({
        status: "error",
        success: false,
        message: "Payment amount cannot be negative.",
      });
    }
    paid_amount = roundMoney(validPaid);

    const validDiscount = parseNonNegativeNumber(extradiscount === undefined || extradiscount === "" ? 0 : extradiscount);
    if (validDiscount === null) {
      return res.status(400).json({
        status: "error",
        success: false,
        message: "Extra discount cannot be negative.",
      });
    }
    extradiscount = roundMoney(validDiscount);

    if (!canOverridePosPriceDiscount(accessdata) && extradiscount > 0.009) {
      return res.status(403).json({
        status: "error",
        success: false,
        message: "You do not have permission to apply manual discounts.",
      });
    }
    if (paid_amount > 0.009 && !canCollectOrderPayment(accessdata, scope)) {
      return res.status(403).json({
        status: "error",
        success: false,
        message: "You do not have permission to collect payments.",
      });
    }
    var payment_type = req.body.payment_type;
    payment_type ? payment_type : (payment_type = 0);
    const cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    if (!cart || cart.length === 0) {
      return res.status(400).json({
        status: "error",
        success: false,
        message: "Cart not found.",
      });
    }

    const candidateOrderCustomerId = (req.body.customer_id && Number(req.body.customer_id) > 0)
      ? Number(req.body.customer_id)
      : (cart[0].customer_id && Number(cart[0].customer_id) > 0)
        ? Number(cart[0].customer_id)
        : 0;

    const validOrderCustomer = await validateOrderCustomer(candidateOrderCustomerId);
    if (!validOrderCustomer) {
      return res.status(400).json({
        status: "error",
        success: false,
        message: "Please select a valid customer before saving the order.",
      });
    }
    cart[0].customer_id = validOrderCustomer.id;

    const storeId = (cart && cart.length > 0) ? cart[0].store_id : store;
    let orderid = (cart && cart.length > 0 && cart[0].order_id && cart[0].order_id.trim()) ? cart[0].order_id.trim() : null;
    const existingOrder = orderid ? await DataFind(`SELECT id FROM tbl_order WHERE order_id = '${orderid}' LIMIT 1`) : [];
    if (!orderid || existingOrder.length > 0) {
      orderid = await idfororder(storeId);
    }

    const cartGrossTotal = roundMoney(cart[0].gross_total);
    if (extradiscount > cartGrossTotal + 0.009) {
      return res.status(400).json({
        status: "error",
        success: false,
        message: `Extra discount (${extradiscount.toFixed(2)}) cannot exceed order total (${cartGrossTotal.toFixed(2)}).`,
      });
    }
    const gross = roundMoney(Math.max(0, cartGrossTotal - extradiscount));
    if (paid_amount > gross + 0.009) {
      return res.status(400).json({
        status: "error",
        success: false,
        message: `Payment amount (${paid_amount.toFixed(2)}) cannot exceed order total (${gross.toFixed(2)}).`,
      });
    }
    if (paid_amount > 0.009 && (!payment_type || String(payment_type) === "0")) {
      return res.status(400).json({
        status: "error",
        success: false,
        message: "Please select a payment method / account.",
      });
    }
    const balance = roundMoney(Math.max(0, gross - paid_amount));
    const comiss = await DataFind(
      "SELECT shop_commission From tbl_store WHERE id=" + cart[0].store_id + "",
    );
    const comi_amount =
      (parseFloat(gross) * parseFloat(comiss[0].shop_commission)) /
      parseFloat(100);

    let order_date = new Date(cart[0].order_date);
    let order_day =
      (order_date.getDate() < 10 ? "0" : "") + order_date.getDate();
    let order_month =
      (order_date.getMonth() + 1 < 10 ? "0" : "") + (order_date.getMonth() + 1);
    let order_year = order_date.getFullYear();
    let order_fullDate = `${order_year}-${order_month}-${order_day}`;
    let order_type = req.body.order_type || cart[0].order_type || "Counter & Counter";
    let isRoutePickup = OrderTypes.hasPickup(order_type);
    let isRouteDelivery = OrderTypes.hasDelivery(order_type);

    let finalReadyDate = req.body.readydate
      ? formatMySQLDateTime(req.body.readydate, req.body.readytime || "16:00:00")
      : cart[0].ready_date
        ? formatMySQLDateTime(cart[0].ready_date)
        : deliverydate
          ? formatMySQLDateTime(deliverydate, deliverytime || "16:00:00")
          : `${order_fullDate} 16:00:00`;

    let finalDeliveryDate = deliverydate
      ? formatMySQLDateTime(deliverydate, deliverytime || "16:00:00")
      : cart[0].delivery_date
        ? formatMySQLDateTime(cart[0].delivery_date)
        : finalReadyDate;

    let finalPickupDate = req.body.pickupdate
      ? formatMySQLDateTime(req.body.pickupdate, req.body.pickuptime || "10:00:00")
      : cart[0].pickup_date
        ? formatMySQLDateTime(cart[0].pickup_date)
        : (isRoutePickup ? `${order_fullDate} 10:00:00` : null);

    const serviceListVal = (cart[0].service_list_id && String(cart[0].service_list_id).trim() !== '0') ? cart[0].service_list_id : '';

    const orderJobTypeId = cart[0].job_type_id ? Number(cart[0].job_type_id) : null;
    const order = await DataInsert(
      `tbl_order`,
      `order_id,order_date,ready_date,delivery_date,pickup_date,order_type,order_status,service_list,customer_id,created_by,store_id,addon_data,
        addon_price,sub_total,tax,coupon_id,coupon_discount,extra_discount,gross_total,paid_amount,balance_amount,payment_data,tax_amount,note,master_comission, commission_status,reference_number,job_type_id`,
      `'${orderid}',
        '${order_fullDate}','${finalReadyDate}','${finalDeliveryDate}',${finalPickupDate ? `'${finalPickupDate}'` : 'NULL'},'${order_type.replace(/'/g, "\\'")}',${1},'${
          serviceListVal
        }','${cart[0].customer_id}','${cart[0].created_by}','${
          cart[0].store_id
        }','${cart[0].addon_id || '0'}',
        ${cart[0].addon_price || 0},${cart[0].sub_total || 0},'${cart[0].tax || 0}','${
          cart[0].coupon_id || 0
        }',${
          cart[0].coupon_discount || 0
        },${extradiscount},${gross},0,${gross},
        '',${cart[0].tax_amount || 0},'${note}',${comi_amount},'1','${reference_number || ""}',${orderJobTypeId ? orderJobTypeId : 'NULL'}`,
      req.hostname,
      req.protocol,
    );

    if (order == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    if (extradiscount > 0.009) {
      logSecurityAuditEvent({
        storeId: Number(cart[0].store_id) || Number(storeId) || 0,
        orderId: Number(order.insertId),
        orderCode: orderid,
        eventType: "manual_discount",
        severity: "warning",
        req,
        accessdata,
        amountBefore: cartGrossTotal,
        amountAfter: gross,
        amountDelta: -extradiscount,
        reason: `Manual extra discount (${extradiscount.toFixed(2)}) applied at POS checkout`,
        metadata: { source: "pos_order", extra_discount: extradiscount },
      }).catch(() => {});
    }

    const notifMeta = await buildRouteOrderNotificationPayload({
      orderPrimaryId: order.insertId,
      orderCode: orderid,
      orderType: order_type,
      orderFullDate: order_fullDate,
      pickupDate: finalPickupDate,
      deliveryDate: finalDeliveryDate,
      customerId: cart[0].customer_id,
      storeId: cart[0].store_id,
      user: req.user,
      accessdata,
    });

    const custnofication = await DataInsert(
      `tbl_notification`,
      `invoice, date, sender, received, notification`,
      `'${orderid}', '${order_fullDate}', '${accessdata.topbardata.id}', '${cart[0].customer_id}', 'There is a new order registered, please check it orderid ${orderid}. '`,
      req.hostname,
      req.protocol,
    );

    if (custnofication == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const storenotification = await DataInsert(
      `tbl_notification`,
      `invoice, date, sender, received, notification`,
      `'${orderid}', '${order_fullDate}', '${accessdata.topbardata.id}', '${cart[0].store_id}', '${notifMeta.notificationMsg}'`,
      req.hostname,
      req.protocol,
    );

    if (storenotification == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    // await DataFind(
    //   `INSERT INTO tbl_notification (invoice, date, sender, received, notification) VALUE ('${orderid}', '${order_fullDate}', '${accessdata.topbardata.id}', '1', 'There is a new order registered, please check it.')`
    // );

    // const paymentdata =
    //   await DataFind(`INSERT INTO tbl_order_payment (payment_amount,payment_date,payment_account,order_id) VALUE (${paid_amount},'${order_fullDate}',
    //     '${payment_type}','${order.insertId}')`);

    const customer_data = await DataFind(
      `SELECT * FROM tbl_customer WHERE id = '${cart[0].customer_id}'`,
    );

    if (parseFloat(paid_amount) > 0) {
      await recordOrderPayment({
        orderId: order.insertId,
        amount: parseFloat(paid_amount),
        paymentAccount: payment_type,
        referenceNumber: reference_number || "",
        note: req.body.payment_note || "",
        source: "pos",
        actor: `${loginas},${id}`,
        actorName: (accessdata && accessdata.topbardata && accessdata.topbardata.name) || req.user.username || "",
      });
    }

    // clear cart
    orderid = await idfororder(cart[0].store_id);
    var tax = await DataFind(
      "SELECT tax_percent FROM tbl_store WHERE id=" + cart[0].store_id + "",
    );

    // await DataFind(`UPDATE tbl_cart SET order_date=CURRENT_TIMESTAMP,service_list_id=0,addon_id=0,addon_price=0,delivery_date=CURRENT_TIMESTAMP,extra_discount=0,
    //     coupon_id=0,coupon_discount=0,tax_amount=0,sub_total=0,gross_total=0,paid_amount=0,payment_type=0, order_id='${orderid}',customer_id='0',
    //     balance=0,notes='', tax=${tax[0].tax_percent} WHERE created_by='${loginas},${id}'`);

    const updateCart = await DataUpdate(
      "tbl_cart",
      `order_date = CURRENT_TIMESTAMP,
   ready_date = CURRENT_TIMESTAMP,
   service_list_id = 0,
   addon_id = 0,
   addon_price = 0,
   delivery_date = CURRENT_TIMESTAMP,
   pickup_date = CURRENT_TIMESTAMP,
   order_type = 'Counter • Counter',
   extra_discount = 0,
   coupon_id = 0,
   coupon_discount = 0,
   tax_amount = 0,
   sub_total = 0,
   gross_total = 0,
   paid_amount = 0,
   payment_type = 0,
   order_id = '${orderid}',
   customer_id = '0',
   balance = 0,
   notes = '',
   job_type_id = NULL,
   tax = ${tax[0].tax_percent}`,
      `created_by = '${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (updateCart === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    // data for invoice
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        cart[0].service_list_id +
        "')",
    );
    var shope = await DataFind(
      "SELECT * FROM tbl_store WHERE id=" + cart[0].store_id + "",
    );
    var orderdata = await DataFind(
      "SELECT * FROM tbl_order WHERE id=" + order.insertId + "",
    );

    const addon =
      orderdata && orderdata.length > 0 && orderdata[0].addon_data
        ? orderdata[0].addon_data.split(",")
        : ["0"];
    if (addon[0] != 0) {
      var addonslist = await Promise.all(
        addon.map(async (data, i) => {
          var addondata = await DataFind(
            "SELECT * FROM tbl_addons WHERE id=" + data + "",
          );

          return {
            id: addondata[0].id,
            name: addondata[0].addon,
            price: addondata[0].price,
          };
        }),
      );
    } else {
      var addonslist = [];
    }

    const paymentHistory = await getOrderPaymentHistory(orderdata[0].id, { includeVoided: false });
    let paymenttype = "Unpaid";
    if (paymentHistory.length > 0) {
      paymenttype = paymentHistory.map((p) => p.payment_method).filter(Boolean).join(", ") || "Payment";
    } else if (parseFloat(paid_amount) > 0 && payment_type && payment_type != 0 && payment_type != "0") {
      const payment = /^\d+$/.test(String(payment_type))
        ? await DataFind("SELECT ac_name From tbl_account WHERE id=" + Number(payment_type) + " LIMIT 1")
        : [];
      paymenttype = (payment && payment[0] && payment[0].ac_name) ? payment[0].ac_name : String(payment_type);
    }

    var coust = await DataFind(
      "SELECT * From tbl_customer WHERE id=" + orderdata[0].customer_id + "",
    );

    const hasServicesInOrder = Boolean(
      orderdata[0].service_list &&
      String(orderdata[0].service_list).trim() !== "" &&
      String(orderdata[0].service_list).trim() !== "0"
    );
    const createdEventKey =
      isRoutePickupOrderType(orderdata[0].order_type) && !hasServicesInOrder
        ? "route_pickup_scheduled"
        : "order_placed";

    const autoSendNotification = req.body.auto_send_notification !== "0" && req.body.auto_send_notification !== false;
    let notificationResult = null;
    if (autoSendNotification) {
      dispatchCustomerNotification({
        eventKey: createdEventKey,
        storeId: cart[0].store_id,
        customerId: orderdata[0].customer_id,
        orderId: orderdata[0].id,
        dispatchMode: "auto",
        sourcePage: "pos",
        triggeredBy: req.user ? (req.user.username || req.user.name || "pos_cashier") : "pos_cashier",
        accessdata,
      }).catch((e) => console.error("Order notification error:", e.message));
      notificationResult = { queued: true, sent: false, skipped: false };
    } else {
      notificationResult = { sent: false, skipped: true, reason: "auto_send_disabled_at_checkout" };
    }

    if (orderdata && orderdata.length > 0) {
      broadcastCalendarChange(notifMeta.broadcastPayload);
    }

    res.status(200).json({
      status: "success",
      cartservice,
      shope: shope[0],
      order: orderdata[0],
      addonslist,
      paymenttype,
      paymentHistory,
      customer: coust[0],
      notificationResult,
    });
  } catch (error) {
    console.error("Error in POST /order:", error);
    return res.status(500).json({ status: "error", message: error.message });
  }
});

router.post("/save_order", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (!requireStaffOrAdmin(req, res, accessdata, { json: true })) return;

    const scope = await resolveUserStoreScope(req.user, accessdata);

    var {
      deliverydate,
      deliverytime,
      extradiscount,
      paid_amount,
      note,
      reference_number,
    } = req.body;

    const validPaid = parseNonNegativeNumber(paid_amount === undefined || paid_amount === "" ? 0 : paid_amount);
    if (validPaid === null) {
      return res.status(400).json({ success: false, message: "Payment amount cannot be negative." });
    }
    paid_amount = roundMoney(validPaid);

    const validDiscount = parseNonNegativeNumber(extradiscount === undefined || extradiscount === "" ? 0 : extradiscount);
    if (validDiscount === null) {
      return res.status(400).json({ success: false, message: "Extra discount cannot be negative." });
    }
    extradiscount = roundMoney(validDiscount);

    if (!canOverridePosPriceDiscount(accessdata) && extradiscount > 0.009) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to apply manual discounts.",
      });
    }
    if (paid_amount > 0.009 && !canCollectOrderPayment(accessdata, scope)) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to collect payments.",
      });
    }
    var payment_type = req.body.payment_type;
    payment_type = payment_type ? payment_type : 0;

    const cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    if (!cart || cart.length === 0) {
      return res
        .status(400)
        .json({ success: false, message: "Cart not found." });
    }

    const candidateSaveCustomerId = (req.body.customer_id && Number(req.body.customer_id) > 0)
      ? Number(req.body.customer_id)
      : (cart[0].customer_id && Number(cart[0].customer_id) > 0)
        ? Number(cart[0].customer_id)
        : (req.body.customer && Number(req.body.customer) > 0 ? Number(req.body.customer) : 0);

    const validSaveCustomer = await validateOrderCustomer(candidateSaveCustomerId);
    if (!validSaveCustomer) {
      return res
        .status(400)
        .json({ success: false, message: "Please select a valid customer before saving the order." });
    }
    const customerId = validSaveCustomer.id;

    const storeId = scope.isGlobalMaster && req.body.store_id && req.body.store_id != "0"
      ? req.body.store_id
      : (cart[0].store_id || scope.assignedStoreId || store);

    let orderid = (cart[0].order_id && cart[0].order_id.trim()) ? cart[0].order_id.trim() : null;
    const existingOrder = orderid ? await DataFind(`SELECT id FROM tbl_order WHERE order_id = '${orderid}' LIMIT 1`) : [];
    if (!orderid || existingOrder.length > 0) {
      orderid = await idfororder(storeId);
    }

    const serviceListId = (cart[0].service_list_id && String(cart[0].service_list_id).trim() !== "0")
      ? cart[0].service_list_id
      : "";

    const cartGross = roundMoney(cart[0].gross_total);
    const cartSub = roundMoney(cart[0].sub_total);
    const cartAddon = roundMoney(cart[0].addon_price);
    const cartCoupon = roundMoney(cart[0].coupon_discount);
    const cartTaxAmt = roundMoney(cart[0].tax_amount);
    if (extradiscount > cartGross + 0.009) {
      return res.status(400).json({
        success: false,
        message: `Extra discount (${extradiscount.toFixed(2)}) cannot exceed order total (${cartGross.toFixed(2)}).`,
      });
    }
    const gross = roundMoney(Math.max(0, cartGross - extradiscount));
    if (paid_amount > gross + 0.009) {
      return res.status(400).json({
        success: false,
        message: `Payment amount (${paid_amount.toFixed(2)}) cannot exceed order total (${gross.toFixed(2)}).`,
      });
    }
    if (paid_amount > 0.009 && (!payment_type || String(payment_type) === "0")) {
      return res.status(400).json({
        success: false,
        message: "Please select a payment method / account.",
      });
    }
    const balance = roundMoney(Math.max(0, gross - paid_amount));

    const comiss = await DataFind(
      "SELECT shop_commission From tbl_store WHERE id=" + storeId + "",
    );

    const comi_amount =
      (parseFloat(gross) *
        parseFloat(
          (comiss && comiss.length > 0 && comiss[0].shop_commission) || 0,
        )) /
      parseFloat(100);

    let order_date = new Date(cart[0].order_date);
    let order_day =
      (order_date.getDate() < 10 ? "0" : "") + order_date.getDate();
    let order_month =
      (order_date.getMonth() + 1 < 10 ? "0" : "") + (order_date.getMonth() + 1);
    let order_year = order_date.getFullYear();
    let order_fullDate = `${order_year}-${order_month}-${order_day}`;
    let order_type = req.body.order_type || cart[0].order_type || "Counter & Counter";
    let isDelivery = OrderTypes.hasDelivery(order_type);
    let isRoutePickup = OrderTypes.hasPickup(order_type);

    let finalReadyDate = req.body.readydate
      ? formatMySQLDateTime(req.body.readydate, req.body.readytime || "16:00:00")
      : cart[0].ready_date
        ? formatMySQLDateTime(cart[0].ready_date)
        : deliverydate
          ? formatMySQLDateTime(deliverydate, deliverytime || "16:00:00")
          : `${order_fullDate} 16:00:00`;

    let finalDeliveryDate = deliverydate
      ? formatMySQLDateTime(deliverydate, deliverytime || "16:00:00")
      : cart[0].delivery_date
        ? formatMySQLDateTime(cart[0].delivery_date)
        : finalReadyDate;

    let finalPickupDate = req.body.pickupdate
      ? formatMySQLDateTime(req.body.pickupdate, req.body.pickuptime || "10:00:00")
      : cart[0].pickup_date
        ? formatMySQLDateTime(cart[0].pickup_date)
        : (isRoutePickup ? `${order_fullDate} 10:00:00` : null);

    const saveOrderJobTypeId = cart[0].job_type_id ? Number(cart[0].job_type_id) : null;
    const order = await DataInsert(
      `tbl_order`,
      `order_id,order_date,ready_date,delivery_date,pickup_date,order_type,order_status,service_list,customer_id,created_by,store_id,addon_data,
        addon_price,sub_total,tax,coupon_id,coupon_discount,extra_discount,gross_total,paid_amount,balance_amount,payment_data,tax_amount,note,master_comission,commission_status,reference_number,job_type_id`,
      `'${orderid}',
        '${order_fullDate}','${finalReadyDate}','${finalDeliveryDate}',${finalPickupDate ? `'${finalPickupDate}'` : 'NULL'},'${order_type.replace(/'/g, "\\'")}',${1},'${
          serviceListId
        }','${customerId}','${cart[0].created_by}','${
          storeId
        }','${cart[0].addon_id || '0'}',
        ${cartAddon},${cartSub},'${cart[0].tax || 0}','${
          cart[0].coupon_id || 0
        }',${
          cartCoupon
        },${extradiscount},${gross},0,${gross},
        '',${cartTaxAmt},'${(note || "").replace(/'/g, "\\'")}',${comi_amount},'1','${(reference_number || "").replace(/'/g, "\\'")}',${saveOrderJobTypeId ? saveOrderJobTypeId : 'NULL'}`,
      req.hostname,
      req.protocol,
    );

    if (order == -1) {
      return res.status(500).json({
        success: false,
        message: process.env.dataerror || "Database error creating order.",
      });
    }

    if (extradiscount > 0.009) {
      logSecurityAuditEvent({
        storeId: Number(storeId) || 0,
        orderId: Number(order.insertId),
        orderCode: orderid,
        eventType: "manual_discount",
        severity: "warning",
        req,
        accessdata,
        amountBefore: cartGross,
        amountAfter: gross,
        amountDelta: -extradiscount,
        reason: `Manual extra discount (${extradiscount.toFixed(2)}) applied at POS save`,
        metadata: { source: "pos_save_order", extra_discount: extradiscount },
      }).catch(() => {});
    }

    const notifMeta = await buildRouteOrderNotificationPayload({
      orderPrimaryId: order.insertId,
      orderCode: orderid,
      orderType: order_type,
      orderFullDate: order_fullDate,
      pickupDate: finalPickupDate,
      deliveryDate: finalDeliveryDate,
      customerId,
      storeId,
      user: req.user,
      accessdata,
    });

    const custnotifiction = await DataInsert(
      `tbl_notification`,
      `invoice, date, sender, received, notification`,
      `'${orderid}', '${order_fullDate}', '${accessdata.topbardata.id}', '${customerId}', 'There is a new order registered, please check it orderid ${orderid}.'`,
      req.hostname,
      req.protocol,
    );

    const storenotifiction = await DataInsert(
      `tbl_notification`,
      `invoice, date, sender, received, notification`,
      `'${orderid}', '${order_fullDate}', '${accessdata.topbardata.id}', '${storeId}', '${notifMeta.notificationMsg}'`,
      req.hostname,
      req.protocol,
    );

    const customer_data = await DataFind(
      `SELECT * FROM tbl_customer WHERE id = '${customerId}'`,
    );

    if (parseFloat(paid_amount) > 0) {
      await recordOrderPayment({
        orderId: order.insertId,
        amount: parseFloat(paid_amount),
        paymentAccount: payment_type,
        referenceNumber: reference_number || "",
        note: req.body.payment_note || "",
        source: "pos",
        actor: `${loginas},${id}`,
        actorName: (accessdata && accessdata.topbardata && accessdata.topbardata.name) || req.user.username || "",
      });
    }

    // clear cart
    var neworderid = await idfororder(storeId);
    var tax = await DataFind(
      "SELECT tax_percent FROM tbl_store WHERE id=" + storeId + "",
    );

    await DataUpdate(
      "tbl_cart",
      `order_date = CURRENT_TIMESTAMP,
   service_list_id = 0,
   addon_id = 0,
   addon_price = 0,
   delivery_date = CURRENT_TIMESTAMP,
   pickup_date = CURRENT_TIMESTAMP,
   ready_date = CURRENT_TIMESTAMP,
   order_type = 'Counter • Counter',
   extra_discount = 0,
   coupon_id = 0,
   coupon_discount = 0,
   tax_amount = 0,
   sub_total = 0,
   gross_total = 0,
   paid_amount = 0,
   payment_type = 0,
   order_id = '${neworderid}',
   customer_id = '0',
   balance = 0,
   notes = '',
   job_type_id = NULL,
   tax = ${(tax && tax.length > 0 && tax[0].tax_percent) ? tax[0].tax_percent : 0}`,
      `created_by = '${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    const saveOrderEventKey =
      isRoutePickup && (!serviceListId || serviceListId === "0")
        ? "route_pickup_scheduled"
        : "order_placed";

    const autoSendNotification = req.body.auto_send_notification !== "0" && req.body.auto_send_notification !== false;
    let notificationResult = null;
    if (autoSendNotification) {
      try {
        notificationResult = await Promise.race([
          dispatchCustomerNotification({
            eventKey: saveOrderEventKey,
            storeId: storeId,
            customerId: customerId,
            orderId: order.insertId,
            dispatchMode: "auto",
            sourcePage: "pos",
            triggeredBy: req.user ? (req.user.username || req.user.name || "pos_cashier") : "pos_cashier",
            accessdata,
          }),
          new Promise((_, reject) => setTimeout(() => reject(new Error("Notification dispatch timeout")), 4000)),
        ]);
      } catch (e) {
        console.error("Save order notification error:", e.message);
        notificationResult = { sent: false, skipped: false, error: e.message };
      }
    } else {
      notificationResult = { sent: false, skipped: true, reason: "auto_send_disabled_at_checkout" };
    }

    broadcastCalendarChange(notifMeta.broadcastPayload);

    return res.status(200).json({
      success: true,
      message: "Order placed successfully!",
      order_id: orderid,
      id: order.insertId,
      notificationResult,
    });
  } catch (error) {
    console.error("Error saving order:", error);
    return res.status(500).json({
      success: false,
      message: "An unexpected error occurred while placing the order.",
    });
  }
});

// GET /posprint - renders invoice & wash tags by order ID
const renderPosPrint = async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);

    var orderid =
      req.query.id ||
      req.query.orderid ||
      req.params.id ||
      (req.body && (req.body.id || req.body.orderid));

    if (!orderid) {
      req.flash("errors", "Order ID is required");
      return res.redirect("/pos-2");
    }

    var orderdata = await DataFind(`
      SELECT ord.*, COALESCE(tbl_orderstatus.status, "") as order_status_name  
      FROM tbl_order as ord
      LEFT JOIN tbl_orderstatus on ord.order_status = tbl_orderstatus.id
      WHERE ord.id = '${orderid}' OR ord.order_id = '${orderid}'
      LIMIT 1
    `);

    if (!orderdata || orderdata.length === 0) {
      req.flash("errors", "Order not found");
      return res.redirect("/pos-2");
    }

    const { isStaff, staffStoreId } = await getStaffScope(id, loginas);
    if (isStaff && staffStoreId && orderdata[0].store_id != staffStoreId) {
      req.flash(
        "errors",
        "You are not authorized to view orders from other stores",
      );
      return res.redirect("/pos-2");
    }

    var shope = await DataFind(
      "SELECT * FROM tbl_store WHERE id=" + orderdata[0].store_id + "",
    );

    let cartservice = [];
    const rawServiceList = (orderdata[0].service_list || "").trim();
    if (rawServiceList && rawServiceList !== "0") {
      cartservice = await DataFind(
        "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
          rawServiceList +
          "')",
      );
    }

    let addonslist = [];
    if (orderdata[0].addon_data) {
      const addon = orderdata[0].addon_data.toString().split(",");
      if (addon[0] && addon[0] != "0") {
        addonslist = await Promise.all(
          addon.filter(Boolean).map(async (data) => {
            var addondata = await DataFind(
              "SELECT * FROM tbl_addons WHERE id=" + data + "",
            );
            return addondata && addondata.length > 0
              ? {
                  id: addondata[0].id,
                  name: addondata[0].addon,
                  price: addondata[0].price,
                }
              : null;
          }),
        );
        addonslist = addonslist.filter(Boolean);
      }
    }

    const paymentHistory = await getOrderPaymentHistory(orderdata[0].id, { includeVoided: false });
    const uniquePaymentMethods = Array.from(
      new Set(paymentHistory.map((p) => p.payment_method).filter(Boolean))
    );
    var paymenttype = uniquePaymentMethods.length > 0 ? uniquePaymentMethods.join(", ") : "Unpaid";

    var coust = await DataFind(
      "SELECT * From tbl_customer WHERE id=" + orderdata[0].customer_id + "",
    );

    let oate = new Date(orderdata[0].order_date).toLocaleDateString("en-US", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    let oate2 = new Date(orderdata[0].order_date)
      .toLocaleString("en-US", {
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
      })
      .replace(",", "");
    let delDateObj = new Date(orderdata[0].delivery_date);
    let ddate = "";

    if (!isNaN(delDateObj.getTime())) {
      ddate = delDateObj
        .toLocaleString("en-US", {
          weekday: "short",
          month: "2-digit",
          day: "2-digit",
          year: "numeric",
          hour: "numeric",
          minute: "2-digit",
          hour12: true,
        })
        .replace(",", ""); // Removes the comma after the day name
    }

    let pickDateObj = new Date(orderdata[0].pickup_date || orderdata[0].delivery_date);
    let pdate = "";
    if (!isNaN(pickDateObj.getTime())) {
      pdate = pickDateObj
        .toLocaleString("en-US", {
          weekday: "short",
          month: "2-digit",
          day: "2-digit",
          year: "numeric",
          hour: "numeric",
          minute: "2-digit",
          hour12: true,
        })
        .replace(",", "");
    }

    let readyDateObj = new Date(orderdata[0].ready_date || orderdata[0].delivery_date);
    let rdate = "";
    if (!isNaN(readyDateObj.getTime())) {
      rdate = readyDateObj
        .toLocaleString("en-US", {
          weekday: "short",
          month: "2-digit",
          day: "2-digit",
          year: "numeric",
          hour: "numeric",
          minute: "2-digit",
          hour12: true,
        })
        .replace(",", "");
    }

    let logoFileName = "";
    if (
      shope &&
      shope.length > 0 &&
      shope[0].logo &&
      shope[0].logo.trim() !== ""
    ) {
      logoFileName = shope[0].logo.trim();
    } else if (
      accessdata &&
      accessdata.masterstore &&
      accessdata.masterstore.app_logo
    ) {
      logoFileName = accessdata.masterstore.app_logo;
    } else if (
      accessdata &&
      accessdata.masterstore &&
      accessdata.masterstore.app_favicon
    ) {
      logoFileName = accessdata.masterstore.app_favicon;
    }

    let invoice_logo_base64 = "";
    if (logoFileName) {
      try {
        const logoPath = path.join(
          __dirname,
          "../public/uploads",
          logoFileName,
        );
        if (fs.existsSync(logoPath)) {
          const ext = path.extname(logoFileName).toLowerCase().replace(".", "");
          const mimeType =
            ext === "jpg" || ext === "jpeg"
              ? "image/jpeg"
              : ext === "svg"
                ? "image/svg+xml"
                : ext === "webp"
                  ? "image/webp"
                  : "image/png";
          const fileBuf = fs.readFileSync(logoPath);
          invoice_logo_base64 = `data:${mimeType};base64,${fileBuf.toString("base64")}`;
        }
      } catch (logoErr) {
        console.warn(
          "Could not encode invoice logo to base64:",
          logoErr.message,
        );
      }
    }

    const customerPreference = await resolveCustomerCommunicationPreference(orderdata[0].customer_id).catch(() => null);
    const communicationLogs = await getOrderCommunicationLogs(orderdata[0].id).catch(() => []);

    // Track invoice print/reprint count in immutable audit log
    await trackOrderInvoicePrint({
      order: orderdata[0],
      req,
      accessdata,
      source: "posprint",
    }).catch(() => {});

    const returnPosUrl = "/pos-2";

    res.render("posprint", {
      cartservice,
      shope: shope && shope.length > 0 ? shope[0] : {},
      order: orderdata[0],
      orderdata: orderdata,
      addonslist,
      paymenttype,
      paymentHistory,
      customer:
        coust && coust.length > 0 ? coust[0] : { name: "Unknown Customer" },
      customerPreference,
      communicationLogs,
      master: accessdata.masterstore,
      oate,
      ddate,
      pdate,
      rdate,
      oate2,
      accessdata,
      invoice_logo_base64,
      returnPosUrl,
    });

  } catch (error) {
    console.error("Error in renderPosPrint:", error);
    res.redirect("/pos-2");
  }
};

router.get("/posprint", auth, renderPosPrint);
router.get("/posprint/:id", auth, renderPosPrint);
router.post("/posprint", auth, renderPosPrint);

router.get("/notification", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);

    const hasOrderRead = Boolean(
      accessdata.logas === "master" ||
      accessdata.isDriver === true ||
      (accessdata.roll?.orders && accessdata.roll.orders.includes("read"))
    );

    if (!hasOrderRead) {
      req.flash("error", "You do not have permission to access notifications.");
      return res.redirect(accessdata.topbardata?.is_staff ? "/index" : "/");
    }

    res.render("notification", {
      accessdata,
      notification_data: [],
      order_date: [],
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("Error loading notification page:", error);
    req.flash("error", "Failed to load notifications page");
    return res.redirect("/dashboard");
  }
});

router.get("/notification/data", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    if (loginas == 0) {
      return res.status(403).json({
        draw: parseInt(req.query.draw) || 1,
        recordsTotal: 0,
        recordsFiltered: 0,
        data: [],
      });
    }

    const accessdata = await access(req.user);
    const hasOrderRead = Boolean(
      accessdata.logas === "master" ||
      accessdata.isDriver === true ||
      (accessdata.roll?.orders && accessdata.roll.orders.includes("read"))
    );

    if (!hasOrderRead) {
      return res.status(403).json({
        draw: parseInt(req.query.draw) || 1,
        recordsTotal: 0,
        recordsFiltered: 0,
        data: [],
      });
    }

    let scopeConditions = [];
    if (accessdata.isDriver === true) {
      scopeConditions.push(
        `tbl_notification.received = '${accessdata.topbardata.id}'`,
      );
    } else if (accessdata.logas == "master") {
      // master admin sees all store notifications
    } else if (accessdata.logas == "store") {
      scopeConditions.push(
        `tbl_notification.received = '${accessdata.topbardata.store_ID}'`,
      );
    } else {
      scopeConditions.push(
        `tbl_notification.received = '${accessdata.topbardata.id}'`,
      );
    }

    const filterConditions = [];
    const dateParam = req.query.date_filter;
    if (dateParam && dateParam.trim() !== "") {
      const cleanDate = String(dateParam).trim().replace(/'/g, "\\'");
      filterConditions.push(`DATE(tbl_notification.date) = '${cleanDate}'`);
    }

    const result = await paginateDataTable(req, {
      select: `tbl_notification.id, tbl_notification.invoice, tbl_notification.date, tbl_notification.sender, tbl_notification.received, tbl_notification.notification, tbl_order.id as order_primary_id`,
      from: `tbl_notification LEFT JOIN tbl_order ON tbl_notification.invoice = tbl_order.order_id`,
      searchColumns: [
        "tbl_notification.invoice",
        "tbl_notification.notification",
        "tbl_notification.date",
      ],
      baseWhere: scopeConditions,
      filterWhere: filterConditions,
      defaultOrder: "tbl_notification.id DESC",
      columnMap: {
        0: "tbl_notification.invoice",
        1: "tbl_notification.date",
        2: "tbl_notification.notification",
      },
      postProcess: async (rows) => {
        return rows.map((n) => ({
          id: n.id,
          invoice: n.invoice || "",
          date: n.date || "",
          notification: n.notification || "",
          order_id: n.order_primary_id || null,
        }));
      },
    });

    return res.json(result);
  } catch (error) {
    console.error("Notification list data error:", error);
    return res.status(500).json({ error: error.message, data: [] });
  }
});

// ==========================================
// Communication Logs & Preference Endpoints
// ==========================================

// Server-side DataTable endpoint for communication logs
router.get("/notification/communication-logs/data", auth, async (req, res) => {
  try {
    const accessdata = await access(req.user);
    const hasOrderRead = Boolean(
      accessdata.logas === "master" ||
      (accessdata.roll?.orders && accessdata.roll.orders.includes("read"))
    );
    if (!hasOrderRead) {
      return res.status(403).json({
        draw: parseInt(req.query.draw) || 1,
        recordsTotal: 0,
        recordsFiltered: 0,
        data: [],
      });
    }

    let scopeConditions = [];
    if (accessdata.logas == "master") {
      // master admin sees all
    } else if (accessdata.logas == "store") {
      scopeConditions.push(`tbl_communication_logs.store_id = '${accessdata.topbardata.store_ID || accessdata.topbardata.id}'`);
    } else {
      const storeId = accessdata.topbardata?.store_ID || accessdata.topbardata?.store_id;
      if (storeId) {
        scopeConditions.push(`tbl_communication_logs.store_id = '${storeId}'`);
      }
    }

    const filterConditions = [];
    if (req.query.date_filter && req.query.date_filter.trim() !== "") {
      const cleanDate = String(req.query.date_filter).trim().replace(/'/g, "\\'");
      filterConditions.push(`DATE(tbl_communication_logs.created_at) = '${cleanDate}'`);
    }
    if (req.query.channel && req.query.channel.trim() !== "" && req.query.channel !== "all") {
      const cleanChannel = String(req.query.channel).trim().replace(/'/g, "\\'");
      filterConditions.push(`tbl_communication_logs.channel = '${cleanChannel}'`);
    }
    if (req.query.status && req.query.status.trim() !== "" && req.query.status !== "all") {
      const cleanStatus = String(req.query.status).trim().replace(/'/g, "\\'");
      filterConditions.push(`tbl_communication_logs.status = '${cleanStatus}'`);
    }
    if (req.query.order_id && req.query.order_id.trim() !== "") {
      const cleanOrderId = String(req.query.order_id).trim().replace(/'/g, "\\'");
      filterConditions.push(`(tbl_communication_logs.order_id = '${cleanOrderId}' OR tbl_communication_logs.order_code = '${cleanOrderId}')`);
    }
    if (req.query.customer_id && req.query.customer_id.trim() !== "") {
      const cleanCustId = String(req.query.customer_id).trim().replace(/'/g, "\\'");
      filterConditions.push(`tbl_communication_logs.customer_id = '${cleanCustId}'`);
    }

    const result = await paginateDataTable(req, {
      select: `tbl_communication_logs.*, COALESCE(tbl_store.name, '') as store_name`,
      from: `tbl_communication_logs LEFT JOIN tbl_store ON tbl_communication_logs.store_id = tbl_store.id`,
      searchColumns: [
        "tbl_communication_logs.order_code",
        "tbl_communication_logs.customer_name",
        "tbl_communication_logs.recipient",
        "tbl_communication_logs.channel",
        "tbl_communication_logs.status",
        "tbl_communication_logs.subject",
        "tbl_communication_logs.message_preview",
        "tbl_communication_logs.error_message",
      ],
      baseWhere: scopeConditions,
      filterWhere: filterConditions,
      defaultOrder: "tbl_communication_logs.id DESC",
      columnMap: {
        0: "tbl_communication_logs.id",
        1: "tbl_communication_logs.created_at",
        2: "tbl_communication_logs.order_code",
        3: "tbl_communication_logs.customer_name",
        4: "tbl_communication_logs.preference_code",
        5: "tbl_communication_logs.channel",
        6: "tbl_communication_logs.dispatch_mode",
        7: "tbl_communication_logs.recipient",
        8: "tbl_communication_logs.status",
      },
      postProcess: async (rows) => {
        return rows.map((r) => ({
          id: r.id,
          created_at: r.created_at,
          order_id: r.order_id,
          order_code: r.order_code || "",
          customer_id: r.customer_id,
          customer_name: r.customer_name || "",
          preference_code: r.preference_code || "not_set",
          channel: r.channel,
          dispatch_mode: r.dispatch_mode || "auto",
          recipient: r.recipient || "",
          subject: r.subject || "",
          message_preview: r.message_preview || "",
          status: r.status,
          provider: r.provider || "",
          provider_message_id: r.provider_message_id || "",
          error_message: r.error_message || "",
          triggered_by: r.triggered_by || "",
          source_page: r.source_page || "",
          store_name: r.store_name || "",
        }));
      },
    });

    return res.json(result);
  } catch (error) {
    console.error("Communication logs data error:", error);
    return res.status(500).json({ error: error.message, data: [] });
  }
});

// Retry failed/skipped communication log
router.post("/notification/communication-logs/retry", auth, async (req, res) => {
  try {
    const { log_id, id } = req.body;
    const targetId = log_id || id;
    if (!targetId) {
      return res.status(400).json({ success: false, message: "Log ID is required." });
    }

    const logRows = await DataFind(`SELECT * FROM tbl_communication_logs WHERE id = '${targetId}' LIMIT 1`);
    if (!logRows || logRows.length === 0) {
      return res.status(404).json({ success: false, message: "Communication log entry not found." });
    }
    const log = logRows[0];
    const accessdata = await access(req.user);

    const forceEmail = log.channel === "email";
    const forceSms = log.channel === "sms";
    const forceWhatsapp = log.channel === "whatsapp";

    const result = await dispatchCustomerNotification({
      eventKey: log.event_key || "invoice_sent",
      storeId: log.store_id,
      customerId: log.customer_id,
      orderId: log.order_id,
      dispatchMode: "manual",
      forceEmail,
      forceSms,
      forceWhatsapp,
      overrideRecipient: log.recipient,
      sourcePage: "notification_retry",
      triggeredBy: req.user ? (req.user.username || req.user.name || "admin") : "admin",
      accessdata,
    });

    return res.status(200).json({
      success: Boolean(result && !result.error),
      result,
      message: result && !result.error ? "Retry dispatched successfully!" : (result?.error || "Retry failed"),
    });
  } catch (error) {
    console.error("Error retrying communication log:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// POS interactive dispatch by customer preference or channel
router.post("/pos/send-by-preference", auth, async (req, res) => {
  try {
    const accessdata = await access(req.user);
    if (!requireStaffOrAdmin(req, res, accessdata, { json: true })) return;
    const scope = await resolveUserStoreScope(req.user, accessdata);

    const { order_id, channel, force } = req.body;
    if (!order_id) {
      return res.status(400).json({ success: false, message: "Order ID is required." });
    }

    const rawOrdKey = String(order_id).trim();
    const numOrdId = /^\d+$/.test(rawOrdKey) ? Number(rawOrdKey) : -1;
    const ordRows = await mySqlQury(
      "SELECT * FROM tbl_order WHERE id = ? OR order_id = ? LIMIT 1",
      [numOrdId, rawOrdKey],
    );
    if (!ordRows || ordRows.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found." });
    }
    const order = ordRows[0];
    if (!assertOrderStoreAccess(order, scope)) {
      return res.status(403).json({ success: false, message: "Not authorized for this store's order." });
    }

    let targetChannel = channel;
    const pref = await resolveCustomerCommunicationPreference(order.customer_id).catch(() => null);

    if (!targetChannel || targetChannel === "auto") {
      targetChannel = pref?.preferenceCode;
      if (!targetChannel || targetChannel === "print" || targetChannel === "not_set") {
        return res.status(400).json({
          success: false,
          preference: pref,
          message: `Customer preference is '${pref?.preferenceName || 'Print / Not Set'}'. Electronic auto-send is not available; please print invoice or pick a specific channel.`,
        });
      }
      if (targetChannel === "chat") targetChannel = "whatsapp";
    }

    const normalizedChannel = targetChannel === "chat" ? "whatsapp" : targetChannel;

    // Check if already sent
    const alreadySent = await hasOrderChannelAlreadySent(order.id, normalizedChannel).catch(() => false);
    if (alreadySent && !force) {
      return res.status(200).json({
        success: false,
        alreadySent: true,
        channel: normalizedChannel,
        message: `This invoice has already been sent to this customer via ${normalizedChannel.toUpperCase()}. Are you sure you want to send it again?`,
      });
    }

    const result = await dispatchCustomerNotification({
      eventKey: "invoice_sent",
      storeId: order.store_id,
      customerId: order.customer_id,
      orderId: order.id,
      dispatchMode: "manual",
      forceEmail: normalizedChannel === "email",
      forceSms: normalizedChannel === "sms",
      forceWhatsapp: normalizedChannel === "whatsapp",
      sourcePage: "pos_invoice_modal",
      triggeredBy: req.user ? (req.user.username || req.user.name || "pos_cashier") : "pos_cashier",
      accessdata,
    });

    return res.status(200).json({
      success: Boolean(result && !result.error),
      alreadySent: false,
      channel: normalizedChannel,
      result,
      message: result && !result.error ? `Invoice sent via ${normalizedChannel.toUpperCase()} successfully!` : (result?.error || "Send failed"),
    });
  } catch (error) {
    console.error("Error in /pos/send-by-preference:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;
