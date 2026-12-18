const { conn, mySqlQury } = require("./db");

/**
 * Canonical weekdays ordered Monday -> Sunday for scheduling & display.
 * day_of_week matches JS Date.prototype.getDay() (0=Sunday .. 6=Saturday).
 */
const PICKUP_DAYS = [
  { value: 1, name: "Monday", short: "Mon", sortOrder: 1 },
  { value: 2, name: "Tuesday", short: "Tue", sortOrder: 2 },
  { value: 3, name: "Wednesday", short: "Wed", sortOrder: 3 },
  { value: 4, name: "Thursday", short: "Thu", sortOrder: 4 },
  { value: 5, name: "Friday", short: "Fri", sortOrder: 5 },
  { value: 6, name: "Saturday", short: "Sat", sortOrder: 6 },
  { value: 0, name: "Sunday", short: "Sun", sortOrder: 7 },
];

const PICKUP_DAY_BY_NUM = new Map(PICKUP_DAYS.map((d) => [d.value, d]));

/**
 * Formats 24-hour HH:MM into 12-hour readable AM/PM label (e.g. "08:00" -> "8:00 AM", "18:00" -> "6:00 PM").
 */
function formatTime12h(hhmm) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || "").trim());
  if (!m) return String(hhmm || "").trim();
  const hour24 = parseInt(m[1], 10);
  const minute = m[2];
  if (isNaN(hour24) || hour24 < 0 || hour24 > 23) return String(hhmm || "").trim();
  const suffix = hour24 >= 12 ? "PM" : "AM";
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour12}:${minute} ${suffix}`;
}

/**
 * Generates 30-minute time slot dropdown options across the full day (12:00 AM .. 11:30 PM).
 */
function generateTimeSlots(stepMinutes = 30) {
  const slots = [];
  for (let totalMin = 0; totalMin < 24 * 60; totalMin += stepMinutes) {
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    const value = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    slots.push({
      value,
      label: formatTime12h(value),
      minutes: totalMin,
    });
  }
  return slots;
}

const TIME_SLOTS = generateTimeSlots(30);

function parseTimeToMinutes(hhmm) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(hhmm || "").trim());
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

/**
 * Validates weekday and start/end time window.
 */
function validatePickupWindow({ day_of_week, start_time, end_time }) {
  const dayNum = parseInt(day_of_week, 10);
  const dayMeta = PICKUP_DAY_BY_NUM.get(dayNum);
  if (!dayMeta) {
    return { valid: false, message: "Please select a valid pick-up day." };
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
 * Validates a batch of time slot windows for a single weekday.
 * Overlapping sliding windows (e.g. 8:00-11:00, 9:00-12:00, 10:00-13:00) are allowed;
 * only invalid ranges (end <= start) or exact duplicate (start, end) pairs are rejected.
 */
function validatePickupSlotsBatch({ day_of_week, slots }) {
  const dayNum = parseInt(day_of_week, 10);
  const dayMeta = PICKUP_DAY_BY_NUM.get(dayNum);
  if (!dayMeta) {
    return { valid: false, message: "Please select a valid pick-up day." };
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
    const single = validatePickupWindow({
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
 * Runtime idempotent guard ensuring `tbl_pickup_settings` and `pickup_settings` role columns exist.
 */
async function ensurePickupSettingsSchema() {
  if (schemaVerified) return;
  try {
    const promiseConn = conn.promise();
    await promiseConn.query(`
      CREATE TABLE IF NOT EXISTS tbl_pickup_settings (
        id INT AUTO_INCREMENT PRIMARY KEY,
        store_id INT NOT NULL DEFAULT 0,
        day_of_week TINYINT NOT NULL COMMENT '0=Sunday, 1=Monday, ..., 6=Saturday',
        day_name VARCHAR(20) NOT NULL,
        start_time VARCHAR(10) NOT NULL COMMENT '24h HH:MM e.g. 08:00',
        end_time VARCHAR(10) NOT NULL COMMENT '24h HH:MM e.g. 18:00',
        status TINYINT(1) NOT NULL DEFAULT 1 COMMENT '1=Active, 0=Inactive',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_pickup_settings_store_day (store_id, day_of_week, start_time)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    for (const tbl of ["tbl_roll", "tbl_staff_roll"]) {
      const [cols] = await promiseConn.query(`SHOW COLUMNS FROM \`${tbl}\` LIKE 'pickup_settings'`);
      if (!cols || cols.length === 0) {
        await promiseConn.query(
          `ALTER TABLE \`${tbl}\` ADD COLUMN \`pickup_settings\` VARCHAR(100) NOT NULL DEFAULT ''`
        );
        if (tbl === "tbl_roll") {
          await promiseConn.query(
            `UPDATE tbl_roll SET pickup_settings = 'read,write,edit,delete' WHERE id IN (1, 2) OR LOWER(COALESCE(rollType, '')) = 'master'`
          );
        } else {
          await promiseConn.query(
            `UPDATE tbl_staff_roll SET pickup_settings = 'read,write,edit,delete' WHERE (is_staff = 0 OR is_staff = '0' OR is_staff IS NULL)`
          );
        }
      }
    }
    schemaVerified = true;
  } catch (err) {
    console.error("Warning: ensurePickupSettingsSchema failed:", err.message);
  }
}

/**
 * Checks whether an exact duplicate slot (same store, weekday, start_time, and end_time)
 * already exists. Overlapping sliding windows (e.g. 08:00-11:00 and 09:00-12:00) are allowed.
 */
async function findConflictingPickupSlot({ storeId, dayOfWeek, startTime, endTime, excludeId = null }) {
  const newStart = parseTimeToMinutes(startTime);
  const newEnd = parseTimeToMinutes(endTime);
  if (newStart === null || newEnd === null) return null;

  const params = [Number(storeId) || 0, Number(dayOfWeek)];
  let sql = `SELECT id, day_name, start_time, end_time FROM tbl_pickup_settings WHERE store_id = ? AND day_of_week = ?`;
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
 * Reusable query returning active pick-up days & time windows for a store,
 * ordered Monday -> Sunday then start_time ASC, end_time ASC.
 */
async function getStorePickupSettings(storeId, includeInactive = false) {
  await ensurePickupSettingsSchema();
  const cleanStoreId = parseInt(storeId, 10) || 0;
  const where = includeInactive ? "store_id = ?" : "store_id = ? AND status = 1";
  const rows = await mySqlQury(
    `SELECT id, store_id, day_of_week, day_name, start_time, end_time, status
     FROM tbl_pickup_settings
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
 * Calculates the next upcoming calendar occurrence for a store pick-up setting slot.
 *
 * Same-day rule (Option A):
 * - If today matches slot.day_of_week and current time is BEFORE slot.end_time,
 *   returns today (daysAhead = 0).
 * - If current time is AT OR AFTER slot.end_time, advances to next week (+7 days).
 * - Optional weekOffset (0 = upcoming, 1 = following week +7 days) shifts further forward.
 */
function calculateNextPickupOccurrence(slot, referenceNow = new Date(), weekOffset = 0) {
  if (!slot) return null;
  const targetDow = parseInt(slot.day_of_week, 10);
  const dayMeta = PICKUP_DAY_BY_NUM.get(targetDow);
  if (!dayMeta) return null;

  const ref =
    referenceNow instanceof Date && !isNaN(referenceNow.getTime())
      ? new Date(referenceNow.getTime())
      : new Date();

  const cleanStart = String(slot.start_time || "08:00").trim().slice(0, 5);
  const cleanEnd = String(slot.end_time || "18:00").trim().slice(0, 5);
  const startMin = parseTimeToMinutes(cleanStart);
  const endMin = parseTimeToMinutes(cleanEnd);
  const safeStartMin = startMin !== null ? startMin : 8 * 60;
  const safeEndMin = endMin !== null ? endMin : 18 * 60;

  let daysAhead = (targetDow - ref.getDay() + 7) % 7;
  const nowMin = ref.getHours() * 60 + ref.getMinutes();
  if (daysAhead === 0 && nowMin >= safeEndMin) {
    daysAhead = 7;
  }

  const safeWeekOffset = Math.max(0, Math.min(4, parseInt(weekOffset, 10) || 0));
  const totalDaysAhead = daysAhead + safeWeekOffset * 7;

  const startHour = Math.floor(safeStartMin / 60);
  const startMinute = safeStartMin % 60;
  const dateObj = new Date(
    ref.getFullYear(),
    ref.getMonth(),
    ref.getDate() + totalDaysAhead,
    startHour,
    startMinute,
    0,
    0
  );

  const yyyy = dateObj.getFullYear();
  const mm = String(dateObj.getMonth() + 1).padStart(2, "0");
  const dd = String(dateObj.getDate()).padStart(2, "0");
  const hh = String(startHour).padStart(2, "0");
  const minStr = String(startMinute).padStart(2, "0");
  const isoDate = `${yyyy}-${mm}-${dd}`;
  const mysqlDateTime = `${isoDate} ${hh}:${minStr}:00`;

  const humanDate = dateObj.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  const shortMonthDay = dateObj.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });

  const startTimeLabel = formatTime12h(cleanStart);
  const endTimeLabel = formatTime12h(cleanEnd);
  const windowLabel = `${startTimeLabel} – ${endTimeLabel}`;
  const fullDateLabel = `${dayMeta.name}, ${humanDate}`;
  const shortDateBadge =
    totalDaysAhead === 0
      ? `Today · ${shortMonthDay}`
      : totalDaysAhead === 1
      ? `Tomorrow · ${shortMonthDay}`
      : `${dayMeta.short}, ${shortMonthDay}`;

  return {
    isoDate,
    mysqlDateTime,
    dayOfWeek: dayMeta.value,
    dayName: dayMeta.name,
    shortDay: dayMeta.short,
    humanDate,
    fullDateLabel,
    shortDateBadge,
    startTime: cleanStart,
    endTime: cleanEnd,
    startTimeLabel,
    endTimeLabel,
    windowLabel,
    displayWithWindow: `${dayMeta.short}, ${humanDate} (${windowLabel})`,
    isToday: totalDaysAhead === 0,
    daysAhead: totalDaysAhead,
    weekOffset: safeWeekOffset,
    dateObj,
  };
}

module.exports = {
  PICKUP_DAYS,
  TIME_SLOTS,
  formatTime12h,
  parseTimeToMinutes,
  validatePickupWindow,
  validatePickupSlotsBatch,
  ensurePickupSettingsSchema,
  findConflictingPickupSlot,
  getStorePickupSettings,
  calculateNextPickupOccurrence,
};
