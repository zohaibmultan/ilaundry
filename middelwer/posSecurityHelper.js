const { mySqlQury } = require("./db");

function roundMoney(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

/**
 * Returns true if the authenticated session belongs to a Customer (loginas === 0 / logas === 'custmor').
 */
function isCustomerUser(reqUser, accessdata) {
  if (!reqUser) return true;
  if (
    reqUser.loginas === 0 ||
    String(reqUser.loginas) === "0" ||
    String(reqUser.loginas).toLowerCase() === "custmor" ||
    String(reqUser.loginas).toLowerCase() === "customer"
  ) {
    return true;
  }
  if (accessdata && accessdata.logas === "custmor") {
    return true;
  }
  return false;
}

/**
 * Guard helper: blocks customer accounts from accessing staff/admin routes.
 * Returns true when allowed, false when rejected (after sending the HTTP response).
 */
function requireStaffOrAdmin(req, res, accessdata, { json = true, redirectTo = "/" } = {}) {
  if (isCustomerUser(req.user, accessdata)) {
    if (json) {
      res.status(403).json({
        success: false,
        status: "error",
        message: "Access denied. Staff or administrator privileges required.",
      });
    } else {
      if (typeof req.flash === "function") {
        req.flash("error", "You are not authorized to access this page.");
      }
      res.redirect(redirectTo);
    }
    return false;
  }
  return true;
}

/**
 * Resolves exact store/role authority for the logged-in admin/staff user.
 */
async function resolveUserStoreScope(reqUser, accessdata) {
  if (isCustomerUser(reqUser, accessdata)) {
    return {
      isCustomer: true,
      isMaster: false,
      isStoreOwner: false,
      isStaff: false,
      assignedStoreId: 0,
      actorLabel: `customer,${reqUser?.id || 0}`,
    };
  }

  const userId = Number(reqUser?.id) || 0;
  let adminRow = null;
  if (userId > 0) {
    const rows = await mySqlQury(
      "SELECT id, store_ID, is_staff, name FROM tbl_admin WHERE id = ? LIMIT 1",
      [userId]
    );
    if (rows && rows.length > 0) {
      adminRow = rows[0];
    }
  }

  const isStaff = adminRow
    ? Number(adminRow.is_staff) !== 0
    : accessdata?.topbardata?.is_staff != 0;

  const rawStoreId =
    adminRow && adminRow.store_ID && String(adminRow.store_ID).trim() !== "0"
      ? String(adminRow.store_ID).trim()
      : reqUser?.store && String(reqUser.store).trim() !== "0"
      ? String(reqUser.store).trim()
      : "";

  const assignedStoreId = Number(rawStoreId) || 0;

  const isMaster = Boolean(
    !isStaff &&
      (accessdata?.logas === "master" || accessdata?.roll?.rollType === "master") &&
      (assignedStoreId === 0 || accessdata?.mutibranch !== false)
  );

  // A master assigned strictly to a single store still has master privileges for that store,
  // while multi-branch master can access all stores.
  const isGlobalMaster = Boolean(
    !isStaff &&
      (accessdata?.logas === "master" || accessdata?.roll?.rollType === "master") &&
      (assignedStoreId === 0 || accessdata?.mutibranch === true)
  );

  const isStoreOwner = Boolean(!isStaff && !isGlobalMaster);

  const actorPrefix = isGlobalMaster || isMaster ? "master" : isStaff ? "staff" : "store";

  return {
    isCustomer: false,
    isMaster: isGlobalMaster || isMaster,
    isGlobalMaster,
    isStoreOwner,
    isStaff,
    assignedStoreId,
    actorLabel: `${actorPrefix},${userId}`,
  };
}

/**
 * Verifies the logged-in user is allowed to read/modify the target order based on store_id.
 */
function assertOrderStoreAccess(order, scope) {
  if (!order || !scope || scope.isCustomer) return false;
  if (scope.isGlobalMaster) return true;

  const orderStoreId = Number(order.store_id) || 0;
  if (scope.assignedStoreId > 0) {
    return orderStoreId === scope.assignedStoreId;
  }
  return Boolean(scope.isMaster);
}

/**
 * Permission check: can collect payments (mirrors routers/order.js).
 */
function canCollectOrderPayment(accessdata, scope) {
  if (!scope || scope.isCustomer) return false;
  if (scope.isMaster || scope.isStoreOwner) return true;
  const perm = String(accessdata?.roll?.order_payment_collect || "");
  return perm.includes("write") || perm.includes("edit");
}

/**
 * Permission check: ONLY Master or Store Owner (non-staff admin) can void recorded payments.
 */
function canVoidOrderPayment(accessdata, scope) {
  if (!scope || scope.isCustomer) return false;
  return Boolean(scope.isMaster || scope.isStoreOwner);
}

/**
 * Checks whether an order has EVER received any deposit or payment (full or partial),
 * including historical payment rows that were later voided.
 * Anti-theft invariant: once any deposit/payment is recorded, the order can NEVER be voided by anyone.
 */
async function hasOrderEverReceivedDeposit(order) {
  if (!order || !order.id) {
    return { hasDeposit: false, activePaid: 0, totalEverPaid: 0, paymentCount: 0 };
  }
  const rows = await mySqlQury(
    `SELECT
       COUNT(*) AS payment_count,
       COALESCE(SUM(CASE WHEN COALESCE(is_voided, 0) = 0 THEN payment_amount ELSE 0 END), 0) AS active_paid,
       COALESCE(SUM(payment_amount), 0) AS total_ever_paid
     FROM tbl_order_payment
     WHERE order_id = ? AND payment_amount > 0`,
    [String(order.id)]
  );
  const paymentCount = Number(rows?.[0]?.payment_count || 0);
  const activePaid = roundMoney(rows?.[0]?.active_paid || 0);
  const totalEverPaid = roundMoney(rows?.[0]?.total_ever_paid || 0);
  const orderPaid = roundMoney(order.paid_amount);
  const hasLegacyPaymentData = Boolean(
    order.payment_data &&
      String(order.payment_data).trim() !== "" &&
      String(order.payment_data).trim() !== "0"
  );
  return {
    hasDeposit:
      orderPaid > 0.009 ||
      activePaid > 0.009 ||
      totalEverPaid > 0.009 ||
      paymentCount > 0 ||
      hasLegacyPaymentData,
    activePaid: Math.max(orderPaid, activePaid),
    totalEverPaid: Math.max(orderPaid, totalEverPaid),
    paymentCount,
  };
}

/**
 * Validates whether transitioning `order` to `targetStatusId` is allowed under store workflow & anti-theft rules.
 * - Cancelled/Voided (6) is terminal.
 * - Internal statuses (7 Transfer, 8 Draft, 9 Submitted) cannot be manually set via status dropdown.
 * - Draft (8) and Submitted (9) cannot jump straight to Deliver (4) or Returned (5).
 * - Cannot Void/Cancel (6) an order once ANY deposit/payment (full or partial) has ever been recorded — for anyone (Master/Store Admin/Staff).
 * - Marking Deliver (4) with unpaid balance_amount > 0 is blocked for staff (Master/Store Admin override allowed).
 */
function validateStatusTransition({ order, targetStatusId, scope, depositInfo = null }) {
  if (!order || !scope || scope.isCustomer) {
    return { allowed: false, code: 403, message: "Unauthorized to change order status." };
  }

  const currentStatus = Number(order.order_status) || 0;
  const target = Number(targetStatusId) || 0;
  const paidAmt = roundMoney(order.paid_amount);
  const balanceAmt = roundMoney(order.balance_amount);

  if (target <= 0) {
    return { allowed: false, code: 400, message: "Invalid target order status." };
  }

  if (currentStatus === target) {
    return { allowed: true, unchanged: true };
  }

  if (currentStatus === 6) {
    return {
      allowed: false,
      code: 400,
      message: `Order #${order.order_id} is Voided/Cancelled and cannot be reopened. Please create a new order.`,
    };
  }

  if ([7, 8, 9].includes(target)) {
    return {
      allowed: false,
      code: 400,
      message: "This internal status cannot be set manually from the status dropdown.",
    };
  }

  if ([8, 9].includes(currentStatus) && [4, 5].includes(target)) {
    return {
      allowed: false,
      code: 400,
      message: "Draft or submitted pickup orders must be finalized into intake before marking as Delivered or Returned.",
    };
  }

  if (target === 6 && (paidAmt > 0.009 || (depositInfo && depositInfo.hasDeposit))) {
    return {
      allowed: false,
      code: 400,
      blockedByDeposit: true,
      message: `Order #${order.order_id} cannot be voided/cancelled because a deposit or payment has already been recorded. Orders can only be voided before any deposit is made.`,
    };
  }

  let unpaidDeliveryOverride = false;
  if (target === 4 && balanceAmt > 0.009) {
    if (!scope.isMaster && !scope.isStoreOwner) {
      return {
        allowed: false,
        code: 400,
        message: `Cannot mark order #${order.order_id} as Delivered while balance of ${balanceAmt.toFixed(2)} is still unpaid. Please collect payment first or ask a Store Admin.`,
      };
    }
    unpaidDeliveryOverride = true;
  }

  return { allowed: true, unpaidDeliveryOverride };
}

/**
 * Maps an order status transition to the exact customer notification event key.
 * Evaluates numeric status IDs first so "Ready To deliver" (id=3) NEVER falsely triggers "order_delivered" (id=4).
 */
function resolveStatusNotificationEventKey(statusId, statusName, isRouteDelivery) {
  const sIdNum = Number(statusId) || 0;
  const statusLower = String(statusName || "").trim().toLowerCase();

  if (sIdNum === 6 || sIdNum === 5) return "order_cancelled";
  if (sIdNum === 4) return "order_delivered";
  if (sIdNum === 3) {
    return isRouteDelivery ? "order_out_for_delivery" : "order_ready_pickup";
  }
  if (sIdNum === 10) return "pickup_request_accepted";
  if (sIdNum === 1 || sIdNum === 2) return "order_processing";

  // Fallback for any custom statuses: check cancel/return & ready BEFORE deliver
  if (statusLower.includes("cancel") || statusLower.includes("void") || statusLower.includes("return")) {
    return "order_cancelled";
  }
  if (statusLower.includes("out for delivery") || statusLower.includes("en route") || statusLower.includes("shipped")) {
    return "order_out_for_delivery";
  }
  if (statusLower.includes("ready")) {
    return isRouteDelivery ? "order_out_for_delivery" : "order_ready_pickup";
  }
  if (statusLower.includes("deliver") || statusLower.includes("complet")) {
    return "order_delivered";
  }
  if (statusLower.includes("accept")) {
    return "pickup_request_accepted";
  }
  return "order_processing";
}

/**
 * Permission check: can edit existing orders.
 */
function canEditOrders(accessdata, scope) {
  if (!scope || scope.isCustomer) return false;
  if (scope.isMaster || scope.isStoreOwner) return true;
  const perm = String(accessdata?.roll?.orders || "");
  return perm.includes("edit");
}

/**
 * Permission check: can void or delete orders.
 */
function canVoidOrders(accessdata, scope) {
  if (!scope || scope.isCustomer) return false;
  if (scope.isMaster || scope.isStoreOwner) return true;
  const perm = String(accessdata?.roll?.orders || "");
  return perm.includes("delete");
}

/**
 * Permission check: can override prices / addon prices / extra discounts.
 */
function canOverridePriceOrDiscount(accessdata, scope) {
  if (!scope || scope.isCustomer) return false;
  if (scope.isMaster || scope.isStoreOwner) return true;
  const perm = String(accessdata?.roll?.pos_price_discount_override || "");
  return perm.includes("edit");
}

/**
 * Locks Fully Paid, Delivered (4), or Cancelled/Voided (6) orders against line-item/price/discount tampering by staff.
 * Master and Store Owners retain override ability (subject to gross >= paid_amount invariant).
 */
function checkOrderFinancialEditable(order, scope) {
  if (!order || !scope || scope.isCustomer) {
    return { allowed: false, message: "Unauthorized to modify this order." };
  }

  const status = Number(order.order_status) || 0;
  if (status === 6) {
    return {
      allowed: false,
      message: "Cannot modify a voided/cancelled order.",
    };
  }

  if (scope.isMaster || scope.isStoreOwner) {
    return { allowed: true };
  }

  if (status === 4) {
    return {
      allowed: false,
      message: "Delivered orders are locked from item/price edits. Contact a Store Admin.",
    };
  }

  const gross = roundMoney(order.gross_total);
  const paid = roundMoney(order.paid_amount);
  const balance = roundMoney(order.balance_amount);
  if (paid > 0.009 && (balance <= 0.009 || paid >= gross - 0.009)) {
    return {
      allowed: false,
      message: "Fully paid orders are locked from item/price edits. Contact a Store Admin to void payment first.",
    };
  }

  return { allowed: true };
}

/**
 * Strict finite numeric validators.
 */
function parsePositiveNumber(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return null;
  return num;
}

function parseNonNegativeNumber(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return null;
  return num;
}

/**
 * Parameterized, store-scoped, active & non-expired coupon validator.
 */
async function validateCouponForStore(code, storeId, orderSubtotal) {
  const cleanCode = String(code || "").trim();
  if (!cleanCode) {
    return { valid: false, message: "Please enter a coupon code." };
  }

  const rows = await mySqlQury(
    "SELECT * FROM tbl_coupon WHERE LOWER(TRIM(code)) = LOWER(?) LIMIT 1",
    [cleanCode]
  );

  if (!rows || rows.length === 0) {
    return { valid: false, message: "Invalid coupon code." };
  }

  const coupon = rows[0];

  // In this schema status === 0 is active, 1 is inactive/disabled
  if (Number(coupon.status) !== 0) {
    return { valid: false, message: "This coupon is currently inactive." };
  }

  // Date window check (YYYY-MM-DD comparison using server local date)
  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
    now.getDate()
  ).padStart(2, "0")}`;

  if (coupon.start_date) {
    const startDt = new Date(coupon.start_date);
    if (!isNaN(startDt.getTime())) {
      const startStr = `${startDt.getFullYear()}-${String(startDt.getMonth() + 1).padStart(
        2,
        "0"
      )}-${String(startDt.getDate()).padStart(2, "0")}`;
      if (todayStr < startStr) {
        return { valid: false, message: "This coupon is not active yet." };
      }
    }
  }

  if (coupon.end_date) {
    const endDt = new Date(coupon.end_date);
    if (!isNaN(endDt.getTime())) {
      const endStr = `${endDt.getFullYear()}-${String(endDt.getMonth() + 1).padStart(
        2,
        "0"
      )}-${String(endDt.getDate()).padStart(2, "0")}`;
      if (todayStr > endStr) {
        return { valid: false, message: "This coupon has expired." };
      }
    }
  }

  // Store eligibility check (empty/null/'0' means global; otherwise comma-separated store IDs)
  const storeListRaw = String(coupon.store_list_id || "").trim();
  if (storeListRaw && storeListRaw !== "0") {
    const allowedStores = storeListRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (allowedStores.length > 0 && !allowedStores.includes(String(storeId))) {
      return { valid: false, message: "This coupon is not valid for this store." };
    }
  }

  const minPurchase = roundMoney(coupon.min_purchase);
  const sub = roundMoney(orderSubtotal);
  if (minPurchase > 0 && sub < minPurchase) {
    return {
      valid: false,
      message: `Minimum purchase of ${minPurchase.toFixed(2)} is required for this coupon.`,
    };
  }

  const discountAmount = Math.max(0, roundMoney(coupon.discount));
  return {
    valid: true,
    coupon,
    discount: discountAmount,
  };
}

module.exports = {
  roundMoney,
  isCustomerUser,
  requireStaffOrAdmin,
  resolveUserStoreScope,
  assertOrderStoreAccess,
  canCollectOrderPayment,
  canVoidOrderPayment,
  canEditOrders,
  canVoidOrders,
  canOverridePriceOrDiscount,
  checkOrderFinancialEditable,
  hasOrderEverReceivedDeposit,
  validateStatusTransition,
  resolveStatusNotificationEventKey,
  parsePositiveNumber,
  parseNonNegativeNumber,
  validateCouponForStore,
};
