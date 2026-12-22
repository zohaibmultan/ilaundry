const { conn, mySqlQury } = require("./db");
const OrderTypes = require("../public/js/shared/orderTypes");
const {
  DELIVERY_DAYS,
  formatTime12h,
  parseTimeToMinutes,
  getStoreDeliverySettings,
} = require("./deliverySettingsHelper");

const ORDER_STATUS_READY_TO_DELIVER = 3;
const DELIVERY_DAY_BY_NUM = new Map(DELIVERY_DAYS.map((d) => [d.value, d]));

let deliveryRequestsSchemaVerified = false;

/**
 * Runtime idempotent guard ensuring `tbl_delivery_requests`, `tbl_order.delivery_*`,
 * and `delivery_requests` role columns exist without dropping or overwriting data.
 */
async function ensureDeliveryRequestsSchema() {
  if (deliveryRequestsSchemaVerified) return;
  try {
    const promiseConn = conn.promise();
    await promiseConn.query(`
      CREATE TABLE IF NOT EXISTS tbl_delivery_requests (
        id INT AUTO_INCREMENT PRIMARY KEY,
        order_id INT NOT NULL,
        order_code VARCHAR(50) NOT NULL DEFAULT '',
        store_id INT NOT NULL DEFAULT 0,
        customer_id INT NOT NULL DEFAULT 0,
        delivery_setting_id INT NULL DEFAULT NULL,
        requested_date DATE NOT NULL,
        requested_start_time VARCHAR(10) NOT NULL DEFAULT '09:00',
        requested_end_time VARCHAR(10) NULL DEFAULT NULL,
        requested_time_window VARCHAR(50) NULL DEFAULT NULL,
        confirmed_delivery_setting_id INT NULL DEFAULT NULL,
        confirmed_date DATETIME NULL DEFAULT NULL,
        confirmed_time_window VARCHAR(50) NULL DEFAULT NULL,
        delivery_address VARCHAR(255) NULL DEFAULT NULL,
        customer_note VARCHAR(255) NULL DEFAULT NULL,
        admin_note VARCHAR(255) NULL DEFAULT NULL,
        decline_reason VARCHAR(255) NULL DEFAULT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'submitted',
        decided_by INT NULL DEFAULT NULL,
        decided_by_name VARCHAR(100) NULL DEFAULT NULL,
        decided_at DATETIME NULL DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_deliv_req_store_status (store_id, status, created_at),
        INDEX idx_deliv_req_order_status (order_id, status),
        INDEX idx_deliv_req_customer_status (customer_id, status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    const [orderCols] = await promiseConn.query("SHOW COLUMNS FROM tbl_order");
    const orderColSet = new Set((orderCols || []).map((c) => c.Field));
    if (!orderColSet.has("delivery_address")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN delivery_address VARCHAR(255) NULL DEFAULT NULL");
    }
    if (!orderColSet.has("delivery_setting_id")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN delivery_setting_id INT NULL DEFAULT NULL");
    }
    if (!orderColSet.has("delivery_time_window")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN delivery_time_window VARCHAR(50) NULL DEFAULT NULL");
    }

    for (const tbl of ["tbl_roll", "tbl_staff_roll"]) {
      const [cols] = await promiseConn.query(`SHOW COLUMNS FROM \`${tbl}\` LIKE 'delivery_requests'`);
      if (!cols || cols.length === 0) {
        await promiseConn.query(
          `ALTER TABLE \`${tbl}\` ADD COLUMN \`delivery_requests\` VARCHAR(100) NOT NULL DEFAULT ''`
        );
        if (tbl === "tbl_roll") {
          await promiseConn.query(
            `UPDATE tbl_roll
             SET delivery_requests = COALESCE(NULLIF(TRIM(pickup_requests), ''), 'read,edit')
             WHERE id IN (1, 2) OR LOWER(COALESCE(rollType, '')) = 'master'`
          );
        } else {
          await promiseConn.query(
            `UPDATE tbl_staff_roll
             SET delivery_requests = 'read,edit'
             WHERE (is_staff = 0 OR is_staff = '0' OR is_staff IS NULL)`
          );
        }
      }
    }

    deliveryRequestsSchemaVerified = true;
  } catch (err) {
    console.error("Warning: ensureDeliveryRequestsSchema failed:", err.message);
  }
}

/**
 * Checks whether an order is eligible for a customer delivery request.
 * Per user requirement:
 * - Order type must support route delivery (Route • Route, Counter • Route / Store • Delivery, Pickup • Delivery, etc.)
 * - Order status MUST strictly be `Ready To deliver` (order_status = 3)
 * - Order must not already be marked delivered (is_delivered !== '1')
 */
function isOrderEligibleForDeliveryRequest(order) {
  if (!order) {
    return { eligible: false, reason: "Order not found." };
  }
  const orderType = order.order_type || "";
  if (!OrderTypes.hasDelivery(orderType)) {
    return {
      eligible: false,
      reason: "Delivery requests are only available for delivery order types (Route • Route, Store • Delivery, or Pickup • Delivery).",
    };
  }
  const statusNum = Number(order.order_status);
  const isDelivered = String(order.is_delivered || "0") === "1";
  if (isDelivered || statusNum === 4) {
    return { eligible: false, reason: "This order has already been delivered." };
  }
  if (statusNum !== ORDER_STATUS_READY_TO_DELIVER) {
    return {
      eligible: false,
      reason: "Delivery can only be requested once the order status is 'Ready To deliver'.",
    };
  }
  return { eligible: true, reason: null };
}

/**
 * Formats a YYYY-MM-DD string or Date object together with an optional delivery time window.
 * Example: 'Mon, Dec 21, 2026 (9:00 AM – 12:00 PM)'.
 */
function formatDeliveryDateWithWindow(dt, deliveryTimeWindow) {
  const cleanWindow = deliveryTimeWindow ? String(deliveryTimeWindow).trim() : "";
  if (!dt) return cleanWindow || "—";

  let d;
  if (dt instanceof Date) {
    d = dt;
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(String(dt).trim())) {
    const parts = String(dt).trim().split("-").map((n) => parseInt(n, 10));
    d = new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0, 0);
  } else {
    d = new Date(dt);
  }
  if (isNaN(d.getTime())) return cleanWindow || "—";

  if (!cleanWindow) {
    const datePart = d.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    const timePart = d.toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    });
    return `${datePart} at ${timePart}`;
  }

  const dateWithDay = d.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  return `${dateWithDay} (${cleanWindow})`;
}

/**
 * Extracts local YYYY-MM-DD from Date or SQL DATE/DATETIME string.
 */
function toLocalIsoDate(dt) {
  if (!dt) return "";
  if (typeof dt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dt.trim())) {
    return dt.trim();
  }
  const d = dt instanceof Date ? dt : new Date(dt);
  if (isNaN(d.getTime())) return "";
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Parses a YYYY-MM-DD string into a local Date at 00:00:00 (strict calendar check).
 */
function parseLocalIsoDate(isoDate) {
  const clean = String(isoDate || "").trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
  if (!m) return null;
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10);
  const day = parseInt(m[3], 10);
  const d = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (
    isNaN(d.getTime()) ||
    d.getFullYear() !== year ||
    d.getMonth() !== month - 1 ||
    d.getDate() !== day
  ) {
    return null;
  }
  return d;
}

/**
 * Generates upcoming selectable calendar dates derived strictly from the store's active
 * `tbl_delivery_settings` weekdays, excluding today's slots whose `end_time` has already passed.
 */
function buildSelectableDeliveryDates(activeSlots, options = {}) {
  const now =
    options.now instanceof Date && !isNaN(options.now.getTime())
      ? new Date(options.now.getTime())
      : new Date();
  const horizonDays = Math.max(7, Math.min(60, parseInt(options.horizonDays, 10) || 28));

  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  let startDate = todayStart;
  if (options.minDateObj instanceof Date && !isNaN(options.minDateObj.getTime())) {
    const minStart = new Date(
      options.minDateObj.getFullYear(),
      options.minDateObj.getMonth(),
      options.minDateObj.getDate(),
      0,
      0,
      0,
      0
    );
    if (minStart.getTime() > startDate.getTime()) {
      startDate = minStart;
    }
  }

  const slotsByDow = new Map();
  (activeSlots || []).forEach((slot) => {
    const dow = parseInt(slot.day_of_week, 10);
    if (!DELIVERY_DAY_BY_NUM.has(dow)) return;
    if (!slotsByDow.has(dow)) slotsByDow.set(dow, []);
    slotsByDow.get(dow).push(slot);
  });

  const todayIso = toLocalIsoDate(todayStart);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const upcomingDates = [];

  for (let offset = 0; offset < horizonDays; offset++) {
    const d = new Date(
      startDate.getFullYear(),
      startDate.getMonth(),
      startDate.getDate() + offset,
      0,
      0,
      0,
      0
    );
    const dow = d.getDay();
    const daySlots = slotsByDow.get(dow);
    if (!daySlots || daySlots.length === 0) continue;

    const isoDate = toLocalIsoDate(d);
    const isToday = isoDate === todayIso;
    const daysFromToday = Math.round((d.getTime() - todayStart.getTime()) / (24 * 60 * 60 * 1000));

    const validSlots = daySlots
      .filter((s) => {
        if (!isToday) return true;
        const endMin = parseTimeToMinutes(String(s.end_time || "").trim().slice(0, 5));
        if (endMin === null) return true;
        return nowMin < endMin;
      })
      .map((s) => {
        const cleanStart = String(s.start_time || "09:00").trim().slice(0, 5);
        const cleanEnd = String(s.end_time || "17:00").trim().slice(0, 5);
        const startLabel = s.start_time_label || formatTime12h(cleanStart);
        const endLabel = s.end_time_label || formatTime12h(cleanEnd);
        const windowLabel = s.window_label || `${startLabel} – ${endLabel}`;
        return {
          id: Number(s.id),
          day_of_week: dow,
          day_name: s.day_name || DELIVERY_DAY_BY_NUM.get(dow).name,
          start_time: cleanStart,
          end_time: cleanEnd,
          start_time_label: startLabel,
          end_time_label: endLabel,
          window_label: windowLabel,
        };
      });

    if (validSlots.length === 0) continue;

    const dayMeta = DELIVERY_DAY_BY_NUM.get(dow);
    const humanDate = d.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    const shortMonthDay = d.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    });
    const shortDateBadge =
      daysFromToday === 0
        ? `Today · ${shortMonthDay}`
        : daysFromToday === 1
        ? `Tomorrow · ${shortMonthDay}`
        : `${dayMeta.short}, ${shortMonthDay}`;

    upcomingDates.push({
      isoDate,
      dayOfWeek: dow,
      dayName: dayMeta.name,
      shortDay: dayMeta.short,
      humanDate,
      fullDateLabel: `${dayMeta.name}, ${humanDate}`,
      shortDateBadge,
      isToday,
      daysAhead: daysFromToday,
      slots: validSlots,
    });
  }

  return upcomingDates;
}

/**
 * Validates customer delivery date & single time slot selection against the store's active `tbl_delivery_settings`.
 * Rejects arrays/CSVs of slot IDs, mismatched weekdays, inactive/foreign slots, and past dates/windows.
 */
async function validateCustomerDeliverySelection({
  storeId,
  requestedDateIso,
  deliverySettingId,
  manualTime = "",
  now = new Date(),
}) {
  if (Array.isArray(deliverySettingId)) {
    return { valid: false, status: 400, message: "Please select only one delivery time slot." };
  }
  const rawSlotStr =
    deliverySettingId !== undefined && deliverySettingId !== null ? String(deliverySettingId).trim() : "";
  if (rawSlotStr.includes(",") || rawSlotStr.includes(";")) {
    return { valid: false, status: 400, message: "Please select only one delivery time slot." };
  }

  const parsedDate = parseLocalIsoDate(requestedDateIso);
  if (!parsedDate) {
    return { valid: false, status: 400, message: "Please select a valid delivery date (YYYY-MM-DD)." };
  }

  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  if (parsedDate.getTime() < todayStart.getTime()) {
    return { valid: false, status: 400, message: "Delivery date cannot be in the past." };
  }

  const isoDate = toLocalIsoDate(parsedDate);
  const todayIso = toLocalIsoDate(todayStart);
  const nowMin = now.getHours() * 60 + now.getMinutes();

  const activeSlots = await getStoreDeliverySettings(storeId, false);

  if (activeSlots.length > 0) {
    const cleanSlotId = parseInt(rawSlotStr, 10);
    if (!rawSlotStr || isNaN(cleanSlotId) || cleanSlotId <= 0 || String(cleanSlotId) !== rawSlotStr) {
      return { valid: false, status: 400, message: "Please select a delivery time slot from the store's schedule." };
    }

    const matchedSlot = activeSlots.find((s) => Number(s.id) === cleanSlotId);
    if (!matchedSlot) {
      return {
        valid: false,
        status: 400,
        message: "The selected delivery time slot is no longer active for this store. Please choose another slot.",
      };
    }

    if (parsedDate.getDay() !== Number(matchedSlot.day_of_week)) {
      return {
        valid: false,
        status: 400,
        message: `Selected date (${isoDate}) does not match the chosen ${matchedSlot.day_name} delivery window.`,
      };
    }

    const endMin = parseTimeToMinutes(String(matchedSlot.end_time || "").trim().slice(0, 5));
    if (isoDate === todayIso && endMin !== null && nowMin >= endMin) {
      return {
        valid: false,
        status: 400,
        message: "That delivery time window has already passed for today. Please choose a later slot or another date.",
      };
    }

    const cleanStart = String(matchedSlot.start_time || "09:00").trim().slice(0, 5);
    const cleanEnd = String(matchedSlot.end_time || "17:00").trim().slice(0, 5);
    const windowLabel = matchedSlot.window_label || `${formatTime12h(cleanStart)} – ${formatTime12h(cleanEnd)}`;
    const mysqlDateTime = `${isoDate} ${cleanStart}:00`;

    return {
      valid: true,
      hasConfiguredSchedules: true,
      slot: matchedSlot,
      deliverySettingId: Number(matchedSlot.id),
      isoDate,
      startTime: cleanStart,
      endTime: cleanEnd,
      windowLabel,
      mysqlDateTime,
      displayWithWindow: formatDeliveryDateWithWindow(mysqlDateTime, windowLabel),
    };
  }

  // Manual fallback ONLY when store has 0 active delivery settings configured
  const cleanTime = String(manualTime || "14:00").trim().slice(0, 5);
  const manualMin = parseTimeToMinutes(cleanTime);
  if (manualMin === null) {
    return { valid: false, status: 400, message: "Please select a valid preferred delivery time." };
  }
  const fullDt = new Date(
    parsedDate.getFullYear(),
    parsedDate.getMonth(),
    parsedDate.getDate(),
    Math.floor(manualMin / 60),
    manualMin % 60,
    0,
    0
  );
  if (fullDt.getTime() < now.getTime() - 5 * 60 * 1000) {
    return { valid: false, status: 400, message: "Delivery date and time cannot be in the past." };
  }

  const mysqlDateTime = `${isoDate} ${cleanTime}:00`;
  const timeLabel = formatTime12h(cleanTime);
  return {
    valid: true,
    hasConfiguredSchedules: false,
    slot: null,
    deliverySettingId: null,
    isoDate,
    startTime: cleanTime,
    endTime: null,
    windowLabel: timeLabel,
    mysqlDateTime,
    displayWithWindow: formatDeliveryDateWithWindow(mysqlDateTime, null),
  };
}

/**
 * Batch-loads the latest `tbl_delivery_requests` record for each order ID in one SQL query.
 */
async function loadLatestDeliveryRequestsByOrderIds(orderIds) {
  await ensureDeliveryRequestsSchema();
  const cleanIds = Array.from(
    new Set(
      (orderIds || [])
        .map((id) => parseInt(id, 10))
        .filter((n) => !isNaN(n) && n > 0)
    )
  );
  if (cleanIds.length === 0) return {};

  const placeholders = cleanIds.map(() => "?").join(",");
  const rows = await mySqlQury(
    `SELECT *
     FROM tbl_delivery_requests
     WHERE order_id IN (${placeholders})
     ORDER BY id DESC`,
    cleanIds
  );

  const map = {};
  (rows || []).forEach((row) => {
    const key = String(row.order_id);
    if (map[key]) return; // Keep only the latest request per order
    const reqIso = toLocalIsoDate(row.requested_date);
    const reqDt = reqIso ? `${reqIso} ${String(row.requested_start_time || "09:00").slice(0, 5)}:00` : null;
    map[key] = {
      ...row,
      requestedDateIso: reqIso,
      requestedStartTime: String(row.requested_start_time || "").slice(0, 5),
      requestedEndTime: row.requested_end_time ? String(row.requested_end_time).slice(0, 5) : "",
      formattedRequestedWindow: formatDeliveryDateWithWindow(reqDt || reqIso, row.requested_time_window),
      formattedConfirmedWindow: row.confirmed_date
        ? formatDeliveryDateWithWindow(row.confirmed_date, row.confirmed_time_window)
        : "",
    };
  });
  return map;
}

module.exports = {
  ORDER_STATUS_READY_TO_DELIVER,
  ensureDeliveryRequestsSchema,
  isOrderEligibleForDeliveryRequest,
  formatDeliveryDateWithWindow,
  toLocalIsoDate,
  parseLocalIsoDate,
  buildSelectableDeliveryDates,
  validateCustomerDeliverySelection,
  loadLatestDeliveryRequestsByOrderIds,
};
