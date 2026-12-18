const { conn, mySqlQury } = require("./db");
const {
  PICKUP_DAYS: DELIVERY_DAYS,
  TIME_SLOTS,
  formatTime12h,
  parseTimeToMinutes,
  calculateNextPickupOccurrence,
} = require("./pickupSettingsHelper");

const DELIVERY_DAY_BY_NUM = new Map(DELIVERY_DAYS.map((d) => [d.value, d]));

/**
 * Validates weekday and start/end delivery time window.
 */
function validateDeliveryWindow({ day_of_week, start_time, end_time }) {
  const dayNum = parseInt(day_of_week, 10);
  const dayMeta = DELIVERY_DAY_BY_NUM.get(dayNum);
  if (!dayMeta) {
    return { valid: false, message: "Please select a valid delivery day." };
  }

  const cleanStart = String(start_time || "").trim().slice(0, 5);
  const cleanEnd = String(end_time || "").trim().slice(0, 5);
  const startMin = parseTimeToMinutes(cleanStart);
  const endMin = parseTimeToMinutes(cleanEnd);

  if (startMin === null) {
    return { valid: false, message: "Please select a valid start time." };
  }
  if (endMin === null) {
    return { valid: false, message: "Please select a valid end time." };
  }
  if (endMin <= startMin) {
    return { valid: false, message: "End time must be later than start time." };
  }

  return {
    valid: true,
    day_of_week: dayMeta.value,
    day_name: dayMeta.name,
    start_time: cleanStart,
    end_time: cleanEnd,
  };
}

/**
 * Validates a batch of delivery time slot windows for a single weekday.
 * Overlapping sliding windows (e.g. 8:00-11:00, 9:00-12:00) are allowed;
 * only invalid ranges (end <= start) or exact duplicate (start, end) pairs are rejected.
 */
function validateDeliverySlotsBatch({ day_of_week, slots }) {
  const dayNum = parseInt(day_of_week, 10);
  const dayMeta = DELIVERY_DAY_BY_NUM.get(dayNum);
  if (!dayMeta) {
    return { valid: false, message: "Please select a valid delivery day." };
  }

  if (!Array.isArray(slots) || slots.length === 0) {
    return { valid: false, message: "Please add at least one time slot." };
  }
  if (slots.length > 24) {
    return { valid: false, message: "You can save at most 24 time slots at once." };
  }

  const seenKeys = new Set();
  const normalized = [];

  for (let i = 0; i < slots.length; i++) {
    const raw = slots[i] || {};
    const single = validateDeliveryWindow({
      day_of_week: dayMeta.value,
      start_time: raw.start_time,
      end_time: raw.end_time,
    });
    if (!single.valid) {
      const prefix = slots.length > 1 ? `Time Slot #${i + 1}: ` : "";
      return { valid: false, message: `${prefix}${single.message}` };
    }

    const key = `${single.start_time}-${single.end_time}`;
    const windowLabel = `${formatTime12h(single.start_time)} – ${formatTime12h(single.end_time)}`;
    if (seenKeys.has(key)) {
      return {
        valid: false,
        message: `Duplicate time slot (${windowLabel}) found in your list. Please remove or adjust it.`,
      };
    }
    seenKeys.add(key);
    normalized.push({
      start_time: single.start_time,
      end_time: single.end_time,
      windowLabel,
    });
  }

  return {
    valid: true,
    day_of_week: dayMeta.value,
    day_name: dayMeta.name,
    slots: normalized,
  };
}

let schemaVerified = false;

/**
 * Runtime idempotent guard ensuring `tbl_delivery_settings` and `delivery_settings` role columns exist.
 */
async function ensureDeliverySettingsSchema() {
  if (schemaVerified) return;
  try {
    const promiseConn = conn.promise();
    await promiseConn.query(`
      CREATE TABLE IF NOT EXISTS tbl_delivery_settings (
        id INT AUTO_INCREMENT PRIMARY KEY,
        store_id INT NOT NULL DEFAULT 0,
        day_of_week TINYINT NOT NULL COMMENT '0=Sunday, 1=Monday, ..., 6=Saturday',
        day_name VARCHAR(20) NOT NULL,
        start_time VARCHAR(10) NOT NULL COMMENT '24h HH:MM e.g. 08:00',
        end_time VARCHAR(10) NOT NULL COMMENT '24h HH:MM e.g. 18:00',
        status TINYINT(1) NOT NULL DEFAULT 1 COMMENT '1=Active, 0=Inactive',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_delivery_settings_store_day (store_id, day_of_week, start_time)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    for (const tbl of ["tbl_roll", "tbl_staff_roll"]) {
      const [cols] = await promiseConn.query(`SHOW COLUMNS FROM \`${tbl}\` LIKE 'delivery_settings'`);
      if (!cols || cols.length === 0) {
        await promiseConn.query(
          `ALTER TABLE \`${tbl}\` ADD COLUMN \`delivery_settings\` VARCHAR(100) NOT NULL DEFAULT ''`
        );
        if (tbl === "tbl_roll") {
          await promiseConn.query(
            `UPDATE tbl_roll SET delivery_settings = 'read,write,edit,delete' WHERE id IN (1, 2) OR LOWER(COALESCE(rollType, '')) = 'master'`
          );
        } else {
          await promiseConn.query(
            `UPDATE tbl_staff_roll SET delivery_settings = 'read,write,edit,delete' WHERE (is_staff = 0 OR is_staff = '0' OR is_staff IS NULL)`
          );
        }
      }
    }
    schemaVerified = true;
  } catch (err) {
    console.error("Warning: ensureDeliverySettingsSchema failed:", err.message);
  }
}

/**
 * Checks whether an exact duplicate delivery slot (same store, weekday, start_time, and end_time)
 * already exists. Overlapping sliding windows are allowed.
 */
async function findConflictingDeliverySlot({ storeId, dayOfWeek, startTime, endTime, excludeId = null }) {
  const newStart = parseTimeToMinutes(startTime);
  const newEnd = parseTimeToMinutes(endTime);
  if (newStart === null || newEnd === null) return null;

  const params = [Number(storeId) || 0, Number(dayOfWeek)];
  let sql = `SELECT id, day_name, start_time, end_time FROM tbl_delivery_settings WHERE store_id = ? AND day_of_week = ?`;
  if (excludeId && Number(excludeId) > 0) {
    sql += ` AND id != ?`;
    params.push(Number(excludeId));
  }

  const rows = await mySqlQury(sql, params);
  for (const row of rows || []) {
    const rStart = parseTimeToMinutes(row.start_time);
    const rEnd = parseTimeToMinutes(row.end_time);
    if (rStart === null || rEnd === null) continue;
    if (newStart === rStart && newEnd === rEnd) {
      return {
        id: row.id,
        day_name: row.day_name,
        start_time: row.start_time,
        end_time: row.end_time,
        windowLabel: `${formatTime12h(row.start_time)} – ${formatTime12h(row.end_time)}`,
      };
    }
  }
  return null;
}

/**
 * Reusable query returning active delivery days & time windows for a store,
 * ordered Monday -> Sunday then start_time ASC, end_time ASC.
 */
async function getStoreDeliverySettings(storeId, includeInactive = false) {
  await ensureDeliverySettingsSchema();
  const cleanStoreId = parseInt(storeId, 10) || 0;
  const where = includeInactive ? "store_id = ?" : "store_id = ? AND status = 1";
  const rows = await mySqlQury(
    `SELECT id, store_id, day_of_week, day_name, start_time, end_time, status
     FROM tbl_delivery_settings
     WHERE ${where}
     ORDER BY CASE WHEN day_of_week = 0 THEN 7 ELSE day_of_week END ASC, start_time ASC, end_time ASC, id ASC`,
    [cleanStoreId]
  );
  return (rows || []).map((r) => ({
    ...r,
    start_time_label: formatTime12h(r.start_time),
    end_time_label: formatTime12h(r.end_time),
    window_label: `${formatTime12h(r.start_time)} – ${formatTime12h(r.end_time)}`,
  }));
}

/**
 * Calculates the next upcoming calendar occurrence for a store delivery setting slot.
 */
function calculateNextDeliveryOccurrence(slot, referenceNow = new Date(), weekOffset = 0) {
  return calculateNextPickupOccurrence(slot, referenceNow, weekOffset);
}

module.exports = {
  DELIVERY_DAYS,
  TIME_SLOTS,
  formatTime12h,
  parseTimeToMinutes,
  validateDeliveryWindow,
  validateDeliverySlotsBatch,
  ensureDeliverySettingsSchema,
  findConflictingDeliverySlot,
  getStoreDeliverySettings,
  calculateNextDeliveryOccurrence,
};
