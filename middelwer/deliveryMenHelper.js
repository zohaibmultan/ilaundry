const { conn, mySqlQury } = require("./db");
const access = require("./access");

const VEHICLE_TYPES = [
  "Van",
  "Car",
  "SUV",
  "Pickup Truck",
  "Motorcycle / Bike",
  "Electric Cart",
  "Other",
];

const AVAILABILITY_STATUSES = [
  { value: "available", label: "Available", badgeClass: "bg-success-subtle text-success border border-success-subtle" },
  { value: "on_route", label: "On Route", badgeClass: "bg-primary-subtle text-primary border border-primary-subtle" },
  { value: "off_duty", label: "Off Duty", badgeClass: "bg-secondary-subtle text-secondary border border-secondary-subtle" },
  { value: "on_leave", label: "On Leave", badgeClass: "bg-warning-subtle text-warning border border-warning-subtle" },
];

const AVAILABILITY_MAP = new Map(AVAILABILITY_STATUSES.map((s) => [s.value, s]));

const DRIVER_ROLE_COPY_COLUMNS = [
  "customers",
  "orders",
  "expense",
  "service",
  "reports",
  "tools",
  "mail",
  "master",
  "sms",
  "staff",
  "pos",
  "rollaccess",
  "account",
  "coupon",
  "branch_n_store",
  "master_setting",
  "Pay_Out",
  "notification_setting",
  "notification_templates",
  "store_setting",
  "printer_setting",
  "all_staff_records",
  "customer_credentials",
  "pickup_requests",
  "delivery_requests",
  "pickup_settings",
  "delivery_settings",
  "delivery_men",
  "racks",
  "route_calendar",
  "pos_price_discount_override",
  "order_payment_collect",
  "financial_reports",
];

let deliveryMenSchemaVerified = false;

/**
 * Cached idempotent runtime guard ensuring `tbl_delivery_men` and `delivery_men` role columns exist.
 */
async function ensureDeliveryMenSchema() {
  if (deliveryMenSchemaVerified) return;
  try {
    const promiseConn = conn.promise();
    await promiseConn.query(`
      CREATE TABLE IF NOT EXISTS tbl_delivery_men (
        id INT AUTO_INCREMENT PRIMARY KEY,
        store_id INT NOT NULL DEFAULT 0,
        admin_id INT NULL DEFAULT NULL,
        full_name VARCHAR(150) NOT NULL,
        id_card_number VARCHAR(60) NOT NULL,
        driving_license_number VARCHAR(60) NOT NULL,
        driving_license_expiry DATE NULL DEFAULT NULL,
        mobile_number VARCHAR(30) NOT NULL,
        whatsapp_number VARCHAR(30) NULL DEFAULT NULL,
        email VARCHAR(150) NULL DEFAULT NULL,
        address VARCHAR(255) NULL DEFAULT NULL,
        city VARCHAR(100) NULL DEFAULT NULL,
        state VARCHAR(100) NULL DEFAULT NULL,
        zipcode VARCHAR(20) NULL DEFAULT NULL,
        service_zipcodes TEXT NULL,
        username VARCHAR(80) NOT NULL,
        password VARCHAR(255) NOT NULL,
        vehicle_type VARCHAR(40) NOT NULL DEFAULT 'Van',
        vehicle_number VARCHAR(40) NULL DEFAULT NULL,
        vehicle_model VARCHAR(80) NULL DEFAULT NULL,
        joining_date DATE NULL DEFAULT NULL,
        availability_status VARCHAR(20) NOT NULL DEFAULT 'available',
        emergency_contact_name VARCHAR(120) NULL DEFAULT NULL,
        emergency_contact_phone VARCHAR(30) NULL DEFAULT NULL,
        notes VARCHAR(500) NULL DEFAULT NULL,
        profile_photo VARCHAR(255) NULL DEFAULT NULL,
        id_card_image VARCHAR(255) NULL DEFAULT NULL,
        driving_license_image VARCHAR(255) NULL DEFAULT NULL,
        status TINYINT(1) NOT NULL DEFAULT 1,
        delet_flage TINYINT(1) NOT NULL DEFAULT 0,
        created_by INT NULL DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_delivery_men_store_active (store_id, delet_flage, status),
        INDEX idx_delivery_men_username (username, delet_flage),
        INDEX idx_delivery_men_mobile (mobile_number, delet_flage),
        INDEX idx_delivery_men_admin (admin_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    for (const tbl of ["tbl_roll", "tbl_staff_roll"]) {
      const [cols] = await promiseConn.query(`SHOW COLUMNS FROM \`${tbl}\` LIKE 'delivery_men'`);
      if (!cols || cols.length === 0) {
        await promiseConn.query(
          `ALTER TABLE \`${tbl}\` ADD COLUMN \`delivery_men\` VARCHAR(100) NOT NULL DEFAULT ''`
        );
        if (tbl === "tbl_roll") {
          await promiseConn.query(
            `UPDATE tbl_roll SET delivery_men = 'read,write,edit,delete' WHERE id IN (1, 2) OR LOWER(COALESCE(rollType, '')) = 'master'`
          );
        } else {
          await promiseConn.query(
            `UPDATE tbl_staff_roll SET delivery_men = 'read,write,edit,delete' WHERE (is_staff = 0 OR is_staff = '0' OR is_staff IS NULL)`
          );
        }
      }
    }
    deliveryMenSchemaVerified = true;
  } catch (err) {
    console.error("Warning: ensureDeliveryMenSchema failed:", err.message);
  }
}

function normalizePhoneDigits(val) {
  return String(val || "").replace(/\D/g, "");
}

function normalizeIdCode(val) {
  return String(val || "").replace(/[\s\-_]+/g, "").toUpperCase();
}

function cleanText(val, maxLen = 255) {
  if (val === undefined || val === null) return "";
  return String(val).trim().slice(0, maxLen);
}

function normalizeServiceZipcodes(raw) {
  const parts = String(raw || "")
    .split(/[\s,;]+/)
    .map((z) => z.trim())
    .filter(Boolean);
  return Array.from(new Set(parts)).join(", ").slice(0, 1000);
}

function parseOptionalIsoDate(raw) {
  const clean = String(raw || "").trim();
  if (!clean) return { valid: true, value: null };
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
  if (!m) return { valid: false, value: null };
  const y = parseInt(m[1], 10);
  const mo = parseInt(m[2], 10);
  const d = parseInt(m[3], 10);
  const dt = new Date(y, mo - 1, d, 12, 0, 0, 0);
  if (isNaN(dt.getTime()) || dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) {
    return { valid: false, value: null };
  }
  return { valid: true, value: clean };
}

function formatSqlDateIso(val) {
  if (!val) return "";
  if (typeof val === "string" && /^\d{4}-\d{2}-\d{2}$/.test(val.trim())) return val.trim();
  const d = val instanceof Date ? val : new Date(val);
  if (isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatHumanDate(val) {
  const iso = formatSqlDateIso(val);
  if (!iso) return "—";
  const parts = iso.split("-").map((n) => parseInt(n, 10));
  const d = new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0, 0);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/**
 * Computes license expiry status metadata for badges and dashboard KPIs.
 */
function getLicenseExpiryMeta(expiryVal) {
  const iso = formatSqlDateIso(expiryVal);
  if (!iso) {
    return {
      state: "unset",
      isoDate: "",
      formattedDate: "Not Set",
      daysRemaining: null,
      badgeClass: "bg-secondary-subtle text-secondary",
      label: "No Expiry Set",
    };
  }
  const parts = iso.split("-").map((n) => parseInt(n, 10));
  const expDate = new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0);
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const diffDays = Math.round((expDate.getTime() - todayStart.getTime()) / (24 * 60 * 60 * 1000));
  const formattedDate = formatHumanDate(iso);

  if (diffDays < 0) {
    return {
      state: "expired",
      isoDate: iso,
      formattedDate,
      daysRemaining: diffDays,
      badgeClass: "bg-danger-subtle text-danger border border-danger-subtle",
      label: `Expired (${formattedDate})`,
    };
  }
  if (diffDays <= 30) {
    return {
      state: "expiring_soon",
      isoDate: iso,
      formattedDate,
      daysRemaining: diffDays,
      badgeClass: "bg-warning-subtle text-warning border border-warning-subtle",
      label: diffDays === 0 ? "Expires Today" : `Expires in ${diffDays}d (${formattedDate})`,
    };
  }
  return {
    state: "valid",
    isoDate: iso,
    formattedDate,
    daysRemaining: diffDays,
    badgeClass: "bg-success-subtle text-success border border-success-subtle",
    label: `Valid thru ${formattedDate}`,
  };
}

function getAvailabilityMeta(statusVal) {
  const key = String(statusVal || "available").trim().toLowerCase();
  return AVAILABILITY_MAP.get(key) || AVAILABILITY_STATUSES[0];
}

function formatDriverAddress(row) {
  if (!row) return "";
  return [row.address, row.city, row.state, row.zipcode]
    .map((v) => (v ? String(v).trim() : ""))
    .filter(Boolean)
    .join(", ");
}

/**
 * Validates delivery man create/edit form payload.
 */
function validateDeliveryManPayload(body, { isCreate = true } = {}) {
  const full_name = cleanText(body.full_name, 150);
  const id_card_number = cleanText(body.id_card_number, 60);
  const driving_license_number = cleanText(body.driving_license_number, 60);
  const mobile_number = cleanText(body.mobile_number, 30);
  const whatsapp_number = cleanText(body.whatsapp_number, 30);
  const email = cleanText(body.email, 150);
  const address = cleanText(body.address, 255);
  const city = cleanText(body.city, 100);
  const state = cleanText(body.state, 100);
  const zipcode = cleanText(body.zipcode, 20);
  const service_zipcodes = normalizeServiceZipcodes(body.service_zipcodes);
  const username = cleanText(body.username, 80);
  const password = body.password !== undefined && body.password !== null ? String(body.password) : "";
  const confirm_password =
    body.confirm_password !== undefined && body.confirm_password !== null ? String(body.confirm_password) : "";
  const rawVehicleType = cleanText(body.vehicle_type, 40);
  const vehicle_type = VEHICLE_TYPES.includes(rawVehicleType) ? rawVehicleType : "Van";
  const vehicle_number = cleanText(body.vehicle_number, 40);
  const vehicle_model = cleanText(body.vehicle_model, 80);
  const rawAvail = cleanText(body.availability_status, 20).toLowerCase();
  const availability_status = AVAILABILITY_MAP.has(rawAvail) ? rawAvail : "available";
  const emergency_contact_name = cleanText(body.emergency_contact_name, 120);
  const emergency_contact_phone = cleanText(body.emergency_contact_phone, 30);
  const notes = cleanText(body.notes, 500);
  const rawStatus = body.status;
  const status =
    rawStatus === "0" || rawStatus === 0 || rawStatus === false || rawStatus === "inactive" ? 0 : 1;

  if (!full_name) return { valid: false, message: "Full Name is required." };
  if (!id_card_number) return { valid: false, message: "ID Card Number is required." };
  if (!driving_license_number) return { valid: false, message: "Driving License Number is required." };
  if (!mobile_number || normalizePhoneDigits(mobile_number).length < 7) {
    return { valid: false, message: "A valid Mobile Number (at least 7 digits) is required." };
  }
  if (whatsapp_number && normalizePhoneDigits(whatsapp_number).length < 7) {
    return { valid: false, message: "WhatsApp Number must contain at least 7 digits." };
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { valid: false, message: "Please enter a valid Email Address." };
  }
  if (!zipcode) {
    return { valid: false, message: "Zip Code is required." };
  }

  if (isCreate) {
    if (!username || username.length < 3 || /\s/.test(username)) {
      return { valid: false, message: "Login Username is required (at least 3 characters, no spaces)." };
    }
    if (!password || password.length < 6) {
      return { valid: false, message: "Login Password must be at least 6 characters." };
    }
    if (confirm_password && password !== confirm_password) {
      return { valid: false, message: "Password and Confirm Password do not match." };
    }
  } else if (password) {
    if (password.length < 6) {
      return { valid: false, message: "New Password must be at least 6 characters." };
    }
    if (confirm_password && password !== confirm_password) {
      return { valid: false, message: "New Password and Confirm Password do not match." };
    }
  }

  const parsedExpiry = parseOptionalIsoDate(body.driving_license_expiry);
  if (!parsedExpiry.valid) {
    return { valid: false, message: "Invalid Driving License Expiry date." };
  }
  const parsedJoining = parseOptionalIsoDate(body.joining_date);
  if (!parsedJoining.valid) {
    return { valid: false, message: "Invalid Joining Date." };
  }

  return {
    valid: true,
    data: {
      full_name,
      id_card_number,
      driving_license_number,
      driving_license_expiry: parsedExpiry.value,
      mobile_number,
      whatsapp_number: whatsapp_number || null,
      email: email || null,
      address: address || null,
      city: city || null,
      state: state || null,
      zipcode,
      service_zipcodes: service_zipcodes || null,
      username,
      password,
      vehicle_type,
      vehicle_number: vehicle_number || null,
      vehicle_model: vehicle_model || null,
      joining_date: parsedJoining.value,
      availability_status,
      emergency_contact_name: emergency_contact_name || null,
      emergency_contact_phone: emergency_contact_phone || null,
      notes: notes || null,
      status,
    },
  };
}

/**
 * Checks uniqueness conflicts across active delivery men (and username across tbl_admin + tbl_customer).
 */
async function checkDeliveryManConflicts({
  username = "",
  mobile_number = "",
  id_card_number = "",
  driving_license_number = "",
  excludeId = null,
  excludeAdminId = null,
}) {
  await ensureDeliveryMenSchema();
  const cleanExcludeId = parseInt(excludeId, 10) || 0;
  const cleanExcludeAdminId = parseInt(excludeAdminId, 10) || 0;

  const cleanUser = cleanText(username, 80);
  if (cleanUser) {
    const dmUserRows = await mySqlQury(
      `SELECT id FROM tbl_delivery_men WHERE LOWER(TRIM(username)) = LOWER(?) AND delet_flage = 0 ${cleanExcludeId > 0 ? "AND id != ?" : ""} LIMIT 1`,
      cleanExcludeId > 0 ? [cleanUser, cleanExcludeId] : [cleanUser]
    );
    if (dmUserRows && dmUserRows.length > 0) {
      return { conflict: true, field: "username", message: "This login username is already used by another delivery man." };
    }

    const adminUserRows = await mySqlQury(
      `SELECT id FROM tbl_admin WHERE LOWER(TRIM(username)) = LOWER(?) AND delet_flage = 0 ${cleanExcludeAdminId > 0 ? "AND id != ?" : ""} LIMIT 1`,
      cleanExcludeAdminId > 0 ? [cleanUser, cleanExcludeAdminId] : [cleanUser]
    );
    if (adminUserRows && adminUserRows.length > 0) {
      return { conflict: true, field: "username", message: "This login username is already taken by an admin/staff account." };
    }

    const custUserRows = await mySqlQury(
      `SELECT id FROM tbl_customer WHERE LOWER(TRIM(username)) = LOWER(?) AND delet_flage = 0 LIMIT 1`,
      [cleanUser]
    );
    if (custUserRows && custUserRows.length > 0) {
      return { conflict: true, field: "username", message: "This login username is already taken by a customer account." };
    }
  }

  const activeDrivers = await mySqlQury(
    `SELECT id, mobile_number, id_card_number, driving_license_number
     FROM tbl_delivery_men
     WHERE delet_flage = 0 ${cleanExcludeId > 0 ? "AND id != ?" : ""}`,
    cleanExcludeId > 0 ? [cleanExcludeId] : []
  );

  const targetMobileDigits = normalizePhoneDigits(mobile_number);
  const targetIdCode = normalizeIdCode(id_card_number);
  const targetLicenseCode = normalizeIdCode(driving_license_number);

  for (const row of activeDrivers || []) {
    if (targetMobileDigits && normalizePhoneDigits(row.mobile_number) === targetMobileDigits) {
      return { conflict: true, field: "mobile_number", message: "This mobile number is already registered to another delivery man." };
    }
    if (targetIdCode && normalizeIdCode(row.id_card_number) === targetIdCode) {
      return { conflict: true, field: "id_card_number", message: "This ID card number is already registered to another delivery man." };
    }
    if (targetLicenseCode && normalizeIdCode(row.driving_license_number) === targetLicenseCode) {
      return { conflict: true, field: "driving_license_number", message: "This driving license number is already registered to another delivery man." };
    }
  }

  return { conflict: false, field: null, message: null };
}

/**
 * Resolves the `Route Driver / Dispatcher` role from `tbl_roll` (preferring id=17 or matching name).
 */
async function resolveDriverRoleTemplate(txConn) {
  const [rows] = await txConn.query(
    `SELECT * FROM tbl_roll
     WHERE delet_flage = 0
       AND (LOWER(TRIM(roll)) LIKE '%route driver%' OR LOWER(TRIM(roll)) LIKE '%driver%' OR id = 17)
     ORDER BY CASE WHEN id = 17 THEN 0 ELSE 1 END, id ASC
     LIMIT 1`
  );
  if (rows && rows.length > 0) return rows[0];
  const [fallback] = await txConn.query(
    `SELECT * FROM tbl_roll WHERE delet_flage = 0 AND rollType = 'store' ORDER BY id ASC LIMIT 1`
  );
  return (fallback && fallback[0]) || null;
}

/**
 * Inside an active transaction, creates a linked `tbl_admin` + `tbl_staff_roll` login account
 * assigned to the `Route Driver / Dispatcher` role so the delivery man can log in at `/`.
 * Enforces the workspace invariant: `tbl_admin.roll_id` ALWAYS stores `tbl_staff_roll.id`.
 */
async function createLinkedDriverAdminAccount(txConn, driverData, hashedPassword) {
  const roleRow = await resolveDriverRoleTemplate(txConn);
  const mainRollId = roleRow ? Number(roleRow.id) : 2;
  const approvedFlag = Number(driverData.status) === 1 ? 1 : 0;

  const [adminRes] = await txConn.query(
    `INSERT INTO tbl_admin
      (name, number, email, username, password, store_ID, roll_id, approved, delet_flage, img, is_staff)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, 0, ?, '1')`,
    [
      driverData.full_name,
      driverData.mobile_number,
      driverData.email || "",
      driverData.username,
      hashedPassword,
      String(driverData.store_id || 0),
      approvedFlag,
      driverData.profile_photo || "",
    ]
  );
  const adminId = adminRes.insertId;

  // Inspect actual columns present on tbl_staff_roll so insert is always schema-safe
  const [srCols] = await txConn.query("SHOW COLUMNS FROM tbl_staff_roll");
  const srColSet = new Set((srCols || []).map((c) => c.Field));

  const permCols = DRIVER_ROLE_COPY_COLUMNS.filter((col) => srColSet.has(col));
  const insertCols = [...permCols, "main_roll_id", "staff_id", "is_staff"];
  const defaultDriverPerms = {
    orders: "read,edit",
    customers: "read",
    pickup_requests: "read,edit",
    delivery_requests: "read,edit",
    racks: "read",
    route_calendar: "read,edit",
    all_staff_records: "read",
  };
  const insertVals = [
    ...permCols.map((col) => {
      if (roleRow && roleRow[col] !== undefined && roleRow[col] !== null) {
        return String(roleRow[col]);
      }
      return defaultDriverPerms[col] || "";
    }),
    mainRollId,
    adminId,
    "1",
  ];

  const placeholders = insertCols.map(() => "?").join(", ");
  const [srRes] = await txConn.query(
    `INSERT INTO tbl_staff_roll (${insertCols.map((c) => `\`${c}\``).join(", ")}) VALUES (${placeholders})`,
    insertVals
  );
  const staffRollId = srRes.insertId;

  await txConn.query("UPDATE tbl_admin SET roll_id = ? WHERE id = ?", [staffRollId, adminId]);
  return { adminId, staffRollId };
}

/**
 * Resolves RBAC & store scope for Delivery Men endpoints.
 */
async function resolveDeliveryMenScope(req, requiredAction = "read") {
  await ensureDeliveryMenSchema();
  const { id, store, loginas } = req.user;
  if (Number(loginas) === 0) {
    return {
      authorized: false,
      status: 403,
      message: "Customers are not authorized to access Delivery Men management.",
    };
  }

  const accessdata = await access(req.user);
  const isMaster = Boolean(accessdata?.logas === "master" || accessdata?.roll?.rollType === "master");
  const permStr = String(accessdata?.roll?.delivery_men || "");
  const canRead = Boolean(
    isMaster || permStr.includes("read") || permStr.includes("write") || permStr.includes("edit") || permStr.includes("delete")
  );
  const canWrite = Boolean(isMaster || permStr.includes("write"));
  const canEdit = Boolean(isMaster || permStr.includes("edit"));
  const canDelete = Boolean(isMaster || permStr.includes("delete"));

  const actionAllowed =
    requiredAction === "read"
      ? canRead
      : requiredAction === "write"
      ? canWrite
      : requiredAction === "edit"
      ? canEdit
      : requiredAction === "delete"
      ? canDelete
      : canRead;

  if (!actionAllowed) {
    return {
      authorized: false,
      status: 403,
      message: "You are not authorized to perform this action on Delivery Men.",
      accessdata,
    };
  }

  const isMultiBranch = Boolean(isMaster && accessdata?.mutibranch);
  const rawStoreId = accessdata?.topbardata?.store_ID || store || 0;
  const scopedStoreId = isMultiBranch ? null : (parseInt(rawStoreId, 10) || 0);

  return {
    authorized: true,
    accessdata,
    isMaster,
    isMultiBranch,
    scopedStoreId,
    canRead,
    canWrite,
    canEdit,
    canDelete,
    userId: Number(id) || 0,
  };
}

module.exports = {
  VEHICLE_TYPES,
  AVAILABILITY_STATUSES,
  ensureDeliveryMenSchema,
  normalizePhoneDigits,
  normalizeIdCode,
  cleanText,
  normalizeServiceZipcodes,
  formatSqlDateIso,
  formatHumanDate,
  getLicenseExpiryMeta,
  getAvailabilityMeta,
  formatDriverAddress,
  validateDeliveryManPayload,
  checkDeliveryManConflicts,
  createLinkedDriverAdminAccount,
  resolveDeliveryMenScope,
};
