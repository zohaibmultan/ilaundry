/**
 * Centralized Customer Notification Service (Email, SMS, WhatsApp/Open-WA & Push)
 * Supports two-tier configuration (Global defaults + Per-store overrides)
 * and dispatches notifications across all customer lifecycle events.
 */
const nodemailer = require("nodemailer");
const sendNotification = require("../middelwer/send");
const { DataFind, DataInsert, DataUpdate } = require("../middelwer/databaseQurey");
const { conn } = require("../middelwer/db");
const { ensureStoreWhatsappColumn } = require("../middelwer/customerPortalHelper");

let tableVerified = false;
let openWaSenderColumnsVerified = false;
const openWaSessionUuidCache = new Map();

async function ensureOpenWaSenderColumns() {
  if (openWaSenderColumnsVerified) return;
  try {
    const promiseConn = conn.promise();
    for (const tbl of ["tbl_master_shop", "tbl_store"]) {
      const [phoneCols] = await promiseConn.query(`SHOW COLUMNS FROM \`${tbl}\` LIKE 'openwa_sender_phone'`);
      if (!phoneCols || phoneCols.length === 0) {
        await promiseConn.query(`ALTER TABLE \`${tbl}\` ADD COLUMN \`openwa_sender_phone\` VARCHAR(30) NULL DEFAULT NULL`);
      }
      const [nameCols] = await promiseConn.query(`SHOW COLUMNS FROM \`${tbl}\` LIKE 'openwa_sender_name'`);
      if (!nameCols || nameCols.length === 0) {
        await promiseConn.query(`ALTER TABLE \`${tbl}\` ADD COLUMN \`openwa_sender_name\` VARCHAR(120) NULL DEFAULT NULL`);
      }
    }
    openWaSenderColumnsVerified = true;
  } catch (err) {
    console.warn("[NotificationService] ensureOpenWaSenderColumns warning:", err.message);
  }
}

async function ensureSettingsTable() {
  if (tableVerified) return;
  try {
    const promiseConn = conn.promise();
    await promiseConn.query(`
      CREATE TABLE IF NOT EXISTS tbl_notification_settings (
        id INT AUTO_INCREMENT PRIMARY KEY,
        store_id INT NOT NULL DEFAULT 0,
        email_enabled TINYINT(1) NOT NULL DEFAULT 1,
        sms_enabled TINYINT(1) NOT NULL DEFAULT 1,
        whatsapp_enabled TINYINT(1) NOT NULL DEFAULT 1,
        push_enabled TINYINT(1) NOT NULL DEFAULT 1,
        events_config LONGTEXT NULL,
        templates_config LONGTEXT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY idx_notif_store_id (store_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);
    const [cols] = await promiseConn.query("SHOW COLUMNS FROM tbl_notification_settings");
    const colNames = cols.map((c) => c.Field);
    if (!colNames.includes("whatsapp_enabled")) {
      await promiseConn.query(
        "ALTER TABLE tbl_notification_settings ADD COLUMN whatsapp_enabled TINYINT(1) NOT NULL DEFAULT 1 AFTER sms_enabled"
      );
    }
    if (!colNames.includes("templates_config")) {
      await promiseConn.query(
        "ALTER TABLE tbl_notification_settings ADD COLUMN templates_config LONGTEXT NULL AFTER events_config"
      );
    }
    tableVerified = true;
  } catch (e) {
    console.error("Warning: ensureSettingsTable failed:", e.message);
  }
}

let commLogsTableVerified = false;

async function ensureCommunicationLogsTable() {
  if (commLogsTableVerified) return;
  try {
    const promiseConn = conn.promise();
    await promiseConn.query(`
      CREATE TABLE IF NOT EXISTS tbl_communication_logs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        store_id INT NOT NULL DEFAULT 0,
        order_id INT NULL DEFAULT NULL,
        order_code VARCHAR(60) NULL DEFAULT NULL,
        customer_id INT NULL DEFAULT NULL,
        customer_name VARCHAR(150) NULL DEFAULT NULL,
        preference_id INT NULL DEFAULT NULL,
        preference_code VARCHAR(30) NULL DEFAULT NULL,
        event_key VARCHAR(60) NOT NULL DEFAULT 'order_placed',
        channel VARCHAR(20) NOT NULL,
        dispatch_mode VARCHAR(20) NOT NULL DEFAULT 'auto',
        recipient VARCHAR(150) NULL DEFAULT NULL,
        subject VARCHAR(255) NULL DEFAULT NULL,
        message_preview TEXT NULL,
        status VARCHAR(20) NOT NULL,
        provider VARCHAR(40) NULL DEFAULT NULL,
        provider_message_id VARCHAR(150) NULL DEFAULT NULL,
        error_message VARCHAR(500) NULL DEFAULT NULL,
        triggered_by VARCHAR(80) NULL DEFAULT NULL,
        source_page VARCHAR(40) NULL DEFAULT 'pos',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_comm_log_order (order_id),
        INDEX idx_comm_log_customer (customer_id),
        INDEX idx_comm_log_store_date (store_id, created_at),
        INDEX idx_comm_log_channel_status (channel, status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);
    commLogsTableVerified = true;
  } catch (e) {
    console.error("Warning: ensureCommunicationLogsTable failed:", e.message);
  }
}

async function recordCommunicationLog({
  storeId = 0,
  orderId = null,
  orderCode = null,
  customerId = null,
  customerName = null,
  preferenceId = null,
  preferenceCode = null,
  eventKey = 'order_placed',
  channel = 'none',
  dispatchMode = 'auto',
  recipient = null,
  subject = null,
  messagePreview = null,
  status = 'sent',
  provider = null,
  providerMessageId = null,
  errorMessage = null,
  triggeredBy = null,
  sourcePage = 'pos'
} = {}) {
  try {
    await ensureCommunicationLogsTable();
    const promiseConn = conn.promise();
    const cleanStoreId = parseInt(storeId, 10) || 0;
    const cleanOrderId = orderId ? (parseInt(orderId, 10) || null) : null;
    const cleanOrderCode = orderCode ? String(orderCode).trim().slice(0, 60) : null;
    const cleanCustId = customerId ? (parseInt(customerId, 10) || null) : null;
    const cleanCustName = customerName ? String(customerName).trim().slice(0, 150) : null;
    const cleanPrefId = preferenceId ? (parseInt(preferenceId, 10) || null) : null;
    const cleanPrefCode = preferenceCode ? String(preferenceCode).toLowerCase().trim().slice(0, 30) : null;
    const cleanEventKey = eventKey ? String(eventKey).trim().slice(0, 60) : 'order_placed';
    const cleanChannel = channel ? String(channel).toLowerCase().trim().slice(0, 20) : 'none';
    const cleanMode = dispatchMode ? String(dispatchMode).toLowerCase().trim().slice(0, 20) : 'auto';
    const cleanRecipient = recipient ? String(recipient).trim().slice(0, 150) : null;
    const cleanSubject = subject ? String(subject).trim().slice(0, 255) : null;
    const cleanPreview = messagePreview ? String(messagePreview).slice(0, 1000) : null;
    const cleanStatus = status ? String(status).toLowerCase().trim().slice(0, 20) : 'sent';
    const cleanProvider = provider ? String(provider).trim().slice(0, 40) : null;
    const cleanMsgId = providerMessageId ? String(providerMessageId).trim().slice(0, 150) : null;
    const cleanError = errorMessage ? String(errorMessage).trim().slice(0, 500) : null;
    const cleanTriggered = triggeredBy ? String(triggeredBy).trim().slice(0, 80) : null;
    const cleanSource = sourcePage ? String(sourcePage).trim().slice(0, 40) : 'pos';

    const [insertResult] = await promiseConn.query(
      `INSERT INTO tbl_communication_logs
        (store_id, order_id, order_code, customer_id, customer_name, preference_id, preference_code,
         event_key, channel, dispatch_mode, recipient, subject, message_preview, status,
         provider, provider_message_id, error_message, triggered_by, source_page)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        cleanStoreId, cleanOrderId, cleanOrderCode, cleanCustId, cleanCustName, cleanPrefId, cleanPrefCode,
        cleanEventKey, cleanChannel, cleanMode, cleanRecipient, cleanSubject, cleanPreview, cleanStatus,
        cleanProvider, cleanMsgId, cleanError, cleanTriggered, cleanSource
      ]
    );
    return insertResult ? insertResult.insertId : null;
  } catch (err) {
    console.error("Error in recordCommunicationLog:", err.message);
    return null;
  }
}

async function hasOrderChannelAlreadySent(arg1, arg2) {
  let orderId = null;
  let orderCode = null;
  let channel = null;

  if (typeof arg1 === "object" && arg1 !== null) {
    orderId = arg1.orderId;
    orderCode = arg1.orderCode;
    channel = arg1.channel;
  } else {
    orderId = arg1;
    channel = arg2;
  }

  if (!channel || (!orderId && !orderCode)) return false;
  try {
    await ensureCommunicationLogsTable();
    const promiseConn = conn.promise();
    let where = "channel = ? AND status = 'sent'";
    const params = [String(channel).toLowerCase().trim()];
    if (orderId && orderCode) {
      where += " AND (order_id = ? OR order_code = ?)";
      params.push(orderId, orderCode);
    } else if (orderId) {
      where += " AND order_id = ?";
      params.push(orderId);
    } else {
      where += " AND order_code = ?";
      params.push(orderCode);
    }
    const [rows] = await promiseConn.query(`SELECT id FROM tbl_communication_logs WHERE ${where} LIMIT 1`, params);
    return Boolean(rows && rows.length > 0);
  } catch (err) {
    console.error("hasOrderChannelAlreadySent error:", err);
    return false;
  }
}

async function getOrderCommunicationLogs(orderIdOrCode) {
  if (!orderIdOrCode) return [];
  try {
    await ensureCommunicationLogsTable();
    const promiseConn = conn.promise();
    const clean = String(orderIdOrCode).trim();
    const [rows] = await promiseConn.query(
      `SELECT * FROM tbl_communication_logs
       WHERE order_id = ? OR order_code = ?
       ORDER BY id DESC LIMIT 50`,
      [clean, clean]
    );
    return rows || [];
  } catch (err) {
    console.error("getOrderCommunicationLogs error:", err);
    return [];
  }
}

async function getCustomerCommunicationLogs(customerId, limit = 20) {
  if (!customerId) return [];
  try {
    await ensureCommunicationLogsTable();
    const promiseConn = conn.promise();
    const [rows] = await promiseConn.query(
      `SELECT * FROM tbl_communication_logs
       WHERE customer_id = ?
       ORDER BY id DESC LIMIT ?`,
      [parseInt(customerId, 10) || 0, parseInt(limit, 10) || 20]
    );
    return rows || [];
  } catch (err) {
    console.error("getCustomerCommunicationLogs error:", err);
    return [];
  }
}

async function resolveCustomerCommunicationPreference(customerObjOrId) {
  if (!customerObjOrId || customerObjOrId === "0" || customerObjOrId === 0) {
    return { preferenceId: null, preferenceCode: 'not_set', preferenceName: 'Not Set', isPrintOnly: true };
  }
  let prefId = null;
  if (typeof customerObjOrId === "object") {
    prefId = customerObjOrId.communication_preference_id;
  } else {
    try {
      const promiseConn = conn.promise();
      const [cRows] = await promiseConn.query(
        `SELECT communication_preference_id FROM tbl_customer WHERE id = ? LIMIT 1`,
        [customerObjOrId]
      );
      if (cRows && cRows.length > 0) {
        prefId = cRows[0].communication_preference_id;
      }
    } catch (err) {
      console.error("resolveCustomerCommunicationPreference customer lookup error:", err);
    }
  }

  if (!prefId || String(prefId) === '0' || String(prefId).trim() === '') {
    return { preferenceId: null, preferenceCode: 'not_set', preferenceName: 'Not Set', isPrintOnly: true };
  }
  try {
    const promiseConn = conn.promise();
    const [rows] = await promiseConn.query(
      `SELECT id, code, name FROM tbl_communication_preferences WHERE id = ? LIMIT 1`,
      [parseInt(prefId, 10)]
    );
    if (rows && rows.length > 0) {
      const code = String(rows[0].code || '').toLowerCase().trim();
      return {
        preferenceId: rows[0].id,
        preferenceCode: code,
        preferenceName: rows[0].name || 'Not Set',
        isPrintOnly: code === 'print' || code === 'not_set'
      };
    }
  } catch (err) {
    console.error("resolveCustomerCommunicationPreference error:", err);
  }
  return { preferenceId: null, preferenceCode: 'not_set', preferenceName: 'Not Set', isPrintOnly: true };
}

/**
 * Supported Dynamic Template Variables (Merge Tags)
 */
const TEMPLATE_VARIABLES = [
  { tag: "{customer_name}", label: "Customer Name", sample: "Ahmad, Zohaib" },
  { tag: "{order_id}", label: "Order Number", sample: "ORD-1024" },
  { tag: "{store_name}", label: "Store Name", sample: "Green Process" },
  { tag: "{store_phone}", label: "Store Phone", sample: "(718) 555-0199" },
  { tag: "{store_email}", label: "Store Email", sample: "info@icleaners.com" },
  { tag: "{store_address}", label: "Store Address", sample: "123 Main St, NY" },
  { tag: "{gross_total}", label: "Order Gross Total", sample: "$48.50" },
  { tag: "{paid_amount}", label: "Total Paid Amount", sample: "$20.00" },
  { tag: "{balance_due}", label: "Remaining Balance", sample: "$28.50" },
  { tag: "{total_pieces}", label: "Total Garment Pieces", sample: "4" },
  { tag: "{ready_date}", label: "Target Ready Date/Time", sample: "Nov 5, 2026 at 4:00 PM" },
  { tag: "{delivery_date}", label: "Route Delivery Date/Time", sample: "Nov 5, 2026 at 5:00 PM" },
  { tag: "{pickup_date}", label: "Route Pick-up Date/Time", sample: "Nov 3, 2026 at 10:00 AM" },
  { tag: "{rack_names}", label: "Assigned Rack(s)", sample: "Rack A1, Rack B2" },
  { tag: "{paid_now}", label: "Payment Just Received", sample: "$20.00" },
  { tag: "{payment_method}", label: "Payment Method", sample: "Cash" },
  { tag: "{cancel_reason}", label: "Cancellation / Decline Reason", sample: "Customer request" },
  { tag: "{customer_address}", label: "Customer Address", sample: "123 Main St, NY 10001" },
  { tag: "{pickup_address}", label: "Pick-up Address", sample: "123 Main St, NY 10001" },
  { tag: "{delivery_address}", label: "Delivery Address", sample: "123 Main St, NY 10001" },
  { tag: "{customer_maps_link}", label: "Customer Google Maps Directions Link", sample: "https://www.google.com/maps/dir/?api=1&destination=123%20Main%20St%2C%20NY%2010001" },
  { tag: "{pickup_maps_link}", label: "Pick-up Google Maps Directions Link", sample: "https://www.google.com/maps/dir/?api=1&destination=123%20Main%20St%2C%20NY%2010001" },
  { tag: "{delivery_maps_link}", label: "Delivery Google Maps Directions Link", sample: "https://www.google.com/maps/dir/?api=1&destination=123%20Main%20St%2C%20NY%2010001" },
  { tag: "{items_summary}", label: "Itemized Garments with Gender", sample: "Shirt (Male) x1, Trousers (None) x2" },
];

/**
 * Master catalog of all 12 Customer Notification Events
 */
const NOTIFICATION_EVENTS = [
  // Category 1: Order Intake & Placement
  {
    key: "order_placed",
    category: "intake",
    categoryTitle: "1. Order Intake & Placement",
    categoryIcon: "fa-shopping-basket",
    title: "Order Placed (Counter Drop-Off)",
    triggerBadge: "POS Save / Print",
    description: "Sent immediately when a new order is placed at the counter with itemized summary, gross total, paid amount, balance due, and estimated ready date.",
    defaultEmail: true,
    defaultSms: true,
    defaultWhatsapp: true,
    defaultEmailSubject: "Order Confirmation #{order_id} - {store_name}",
    defaultEmailHeadline: "Thank You for Your Order!",
    defaultEmailBody: "Hi {customer_name}, we have received your garments at {store_name}. Below is your order summary and target completion schedule.",
    defaultSmsBody: "Hi {customer_name}, thank you for your order #{order_id} at {store_name} ({total_pieces} pcs)! Total: {gross_total} (Balance: {balance_due}). Ready by: {ready_date}.",
    defaultWhatsappBody: "🧾 *ORDER CONFIRMATION #{order_id}*\nHello *{customer_name}*, thank you for choosing *{store_name}*! We have received your garments ({total_pieces} pcs).\n⏰ *Target Ready:* {ready_date}",
    sampleSms: "Hi {customer_name}, thank you for your order #{order_id} at {store_name} ({total_pieces} pcs)! Total: {gross_total} (Balance: {balance_due}). Ready by: {ready_date}."
  },
  {
    key: "route_pickup_scheduled",
    category: "intake",
    categoryTitle: "1. Order Intake & Placement",
    categoryIcon: "fa-shopping-basket",
    title: "Route Pick-up Scheduled (R • R / R • C)",
    triggerBadge: "Route Order Intake",
    description: "Sent when a Route Pick-up order (including 0-item pending intake) is scheduled, confirming the pickup date and 1-hour driver time slot.",
    defaultEmail: true,
    defaultSms: true,
    defaultWhatsapp: true,
    defaultEmailSubject: "Route Pick-up Scheduled (#{order_id}) - {store_name}",
    defaultEmailHeadline: "Your Garment Pick-up is Scheduled",
    defaultEmailBody: "Hi {customer_name}, your route garment pick-up with {store_name} has been scheduled for {pickup_date}.\nPick-up Address: {pickup_address}\nDirections: {pickup_maps_link}\nOnce our driver brings your garments to the store, we will inspect, itemize, and send you your updated order total.",
    defaultSmsBody: "Hi {customer_name}, your garment pick-up (#{order_id}) with {store_name} is scheduled for {pickup_date}. Address: {pickup_address}. Directions: {pickup_maps_link} Call {store_phone} for any special instructions.",
    defaultWhatsappBody: "🚚 *ROUTE PICK-UP SCHEDULED (#{order_id})*\nHello *{customer_name}*, your garment pick-up with *{store_name}* is scheduled for *{pickup_date}*.\n📍 *Pick-up Address:* {pickup_address}\n🗺️ *Directions:* {pickup_maps_link}\nOnce our driver collects your garments, we will inspect, itemize, and send your updated receipt.",
    sampleSms: "Hi {customer_name}, your garment pick-up (#{order_id}) with {store_name} is scheduled for {pickup_date}. Address: {pickup_address}. Directions: {pickup_maps_link} Call {store_phone} for any special instructions."
  },
  {
    key: "pickup_request_accepted",
    category: "intake",
    categoryTitle: "1. Order Intake & Placement",
    categoryIcon: "fa-shopping-basket",
    title: "Customer Pick-up Request Accepted",
    triggerBadge: "Pickup Request Approved",
    description: "Sent immediately when Admin or Staff accepts a customer's submitted pick-up request and converts it into an active order.",
    defaultEmail: true,
    defaultSms: true,
    defaultWhatsapp: true,
    defaultEmailSubject: "Pick-up Request Accepted (#{order_id}) - {store_name}",
    defaultEmailHeadline: "Your Pick-up Request Has Been Accepted!",
    defaultEmailBody: "Hi {customer_name}, great news! Your clothes pick-up request #{order_id} with {store_name} has been accepted and scheduled for {pickup_date}.\nPick-up Address: {pickup_address}\nDirections: {pickup_maps_link}\nOur driver will collect your garments at the scheduled time.",
    defaultSmsBody: "Hi {customer_name}, your pick-up request #{order_id} at {store_name} has been ACCEPTED! Confirmed pick-up: {pickup_date}. Address: {pickup_address}. Directions: {pickup_maps_link} Call {store_phone} for any questions.",
    defaultWhatsappBody: "✅ *PICK-UP REQUEST ACCEPTED (#{order_id})*\nHello *{customer_name}*, great news! Your pick-up request with *{store_name}* has been accepted.\n📅 *Confirmed Pick-up:* {pickup_date}\n📍 *Pick-up Address:* {pickup_address}\n🗺️ *Directions:* {pickup_maps_link}\n⏰ *Est. Ready Target:* {ready_date}\nOur driver will collect your garments at the scheduled window.",
    sampleSms: "Hi {customer_name}, your pick-up request #{order_id} at {store_name} has been ACCEPTED! Confirmed pick-up: {pickup_date}. Address: {pickup_address}. Directions: {pickup_maps_link} Call {store_phone} for any questions."
  },
  {
    key: "route_intake_priced",
    category: "intake",
    categoryTitle: "1. Order Intake & Placement",
    categoryIcon: "fa-shopping-basket",
    title: "Garments Inspected & Priced (Post Route Pick-up)",
    triggerBadge: "Pending Intake Itemized",
    description: "Sent when a 0-item route pick-up order is inspected, counted, and priced at the store, providing the customer with the itemized list and total.",
    defaultEmail: true,
    defaultSms: true,
    defaultWhatsapp: true,
    defaultEmailSubject: "Your Garments Have Been Itemized (#{order_id}) - {store_name}",
    defaultEmailHeadline: "Route Pick-up Inspected & Priced",
    defaultEmailBody: "Hi {customer_name}, we have received and inspected the garments collected during your route pick-up ({total_pieces} piece(s)). Here is your itemized order breakdown and completion schedule.",
    defaultSmsBody: "Hi {customer_name}, we have inspected & itemized your garments for Order #{order_id} ({total_pieces} pcs) at {store_name}. Total: {gross_total} (Balance: {balance_due}). Ready/Delivery: {ready_date}.",
    defaultWhatsappBody: "📋 *GARMENTS ITEMIZED & PRICED (#{order_id})*\nHello *{customer_name}*, we have inspected the garments from your route pick-up at *{store_name}* ({total_pieces} pcs).\n⏰ *Ready / Delivery:* {ready_date}",
    sampleSms: "Hi {customer_name}, we have inspected & itemized your garments for Order #{order_id} ({total_pieces} pcs) at {store_name}. Total: {gross_total} (Balance: {balance_due}). Ready/Delivery: {ready_date}."
  },
  {
    key: "order_modified",
    category: "intake",
    categoryTitle: "1. Order Intake & Placement",
    categoryIcon: "fa-shopping-basket",
    title: "Order Modified / Updated",
    triggerBadge: "Order Edited",
    description: "Sent when items, quantities, or totals are updated on an existing order.",
    defaultEmail: true,
    defaultSms: false,
    defaultWhatsapp: false,
    defaultEmailSubject: "Order Updated (#{order_id}) - {store_name}",
    defaultEmailHeadline: "Your Order Details Have Been Updated",
    defaultEmailBody: "Hi {customer_name}, your order #{order_id} at {store_name} has been updated. Please review the revised summary below.",
    defaultSmsBody: "Hi {customer_name}, your Order #{order_id} at {store_name} has been updated. Revised Total: {gross_total} (Balance Due: {balance_due}).",
    defaultWhatsappBody: "✏️ *ORDER UPDATED (#{order_id})*\nHello *{customer_name}*, your order at *{store_name}* has been updated. Please review your revised receipt summary below.",
    sampleSms: "Hi {customer_name}, your Order #{order_id} at {store_name} has been updated. Revised Total: {gross_total} (Balance Due: {balance_due})."
  },

  // Category 2: Cleaning & Processing Lifecycle
  {
    key: "order_processing",
    category: "processing",
    categoryTitle: "2. Cleaning & Processing Lifecycle",
    categoryIcon: "fa-sync-alt",
    title: "Order In Process",
    triggerBadge: "Status: Processing",
    description: "Sent when order status moves to Processing, reassuring the customer that their garments are being cleaned.",
    defaultEmail: true,
    defaultSms: false,
    defaultWhatsapp: false,
    defaultEmailSubject: "Your Order #{order_id} is In Process - {store_name}",
    defaultEmailHeadline: "Garments In Cleaning Process",
    defaultEmailBody: "Hi {customer_name}, your garments for Order #{order_id} are currently being cleaned and cared for by our specialists at {store_name}.",
    defaultSmsBody: "Hi {customer_name}, your Order #{order_id} is now in cleaning process at {store_name}. Estimated ready date: {ready_date}.",
    defaultWhatsappBody: "🧺 *GARMENTS IN PROCESS (#{order_id})*\nHello *{customer_name}*, your garments are now being cleaned and cared for by our team at *{store_name}*.\n⏰ *Estimated Ready:* {ready_date}",
    sampleSms: "Hi {customer_name}, your Order #{order_id} is now in cleaning process at {store_name}. Estimated ready date: {ready_date}."
  },
  {
    key: "schedule_rescheduled",
    category: "processing",
    categoryTitle: "2. Cleaning & Processing Lifecycle",
    categoryIcon: "fa-sync-alt",
    title: "Ready / Delivery Schedule Rescheduled",
    triggerBadge: "Schedule Updated",
    description: "Sent when the Ready Schedule or Route Delivery Date/Time is changed on an active order.",
    defaultEmail: true,
    defaultSms: true,
    defaultWhatsapp: true,
    defaultEmailSubject: "Updated Schedule for Order #{order_id} - {store_name}",
    defaultEmailHeadline: "Order Schedule Updated",
    defaultEmailBody: "Hi {customer_name}, the completion/delivery schedule for your Order #{order_id} at {store_name} has been updated to {ready_date}.",
    defaultSmsBody: "Hi {customer_name}, the schedule for your Order #{order_id} at {store_name} has been updated. New Ready/Delivery schedule: {ready_date}.",
    defaultWhatsappBody: "📅 *SCHEDULE UPDATED (#{order_id})*\nHello *{customer_name}*, the schedule for your order at *{store_name}* has been updated.\n⏰ *New Target Schedule:* {ready_date}",
    sampleSms: "Hi {customer_name}, the schedule for your Order #{order_id} at {store_name} has been updated. New Ready/Delivery schedule: {ready_date}."
  },

  // Category 3: Ready for Pickup & Route Delivery
  {
    key: "order_ready_pickup",
    category: "ready",
    categoryTitle: "3. Ready for Pickup & Route Delivery",
    categoryIcon: "fa-check-double",
    title: "Order Ready for Counter Pickup (C • C / R • C)",
    triggerBadge: "Status: Ready (Counter)",
    description: "Sent when a Counter Pickup order is marked Ready, including total garment pieces, store address/phone, and remaining balance due.",
    defaultEmail: true,
    defaultSms: true,
    defaultWhatsapp: true,
    defaultEmailSubject: "Your Order #{order_id} is Ready for Pickup! - {store_name}",
    defaultEmailHeadline: "Your Garments Are Clean & Ready!",
    defaultEmailBody: "Good news, {customer_name}! Your Order #{order_id} ({total_pieces} piece(s)) is clean, pressed, and ready for pickup at {store_name}.",
    defaultSmsBody: "Good news {customer_name}! Your Order #{order_id} ({total_pieces} pcs) at {store_name} is clean and READY for pickup. Balance Due: {balance_due}.",
    defaultWhatsappBody: "✨ *READY FOR PICKUP (#{order_id})*\nGood news *{customer_name}*! Your order ({total_pieces} pcs) at *{store_name}* is clean, pressed, and ready for counter pickup.\n📍 *Store:* {store_address}",
    sampleSms: "Good news {customer_name}! Your Order #{order_id} ({total_pieces} pcs) at {store_name} is clean and READY for pickup. Balance Due: {balance_due}."
  },
  {
    key: "order_out_for_delivery",
    category: "ready",
    categoryTitle: "3. Ready for Pickup & Route Delivery",
    categoryIcon: "fa-check-double",
    title: "Out for Route Delivery (C • R / R • R)",
    triggerBadge: "Status: Ready / En Route",
    description: "Sent when a Route Delivery order is marked Ready or Out for Delivery, notifying the customer of the scheduled delivery window and balance due.",
    defaultEmail: true,
    defaultSms: true,
    defaultWhatsapp: true,
    defaultEmailSubject: "Your Order #{order_id} is Ready for Route Delivery - {store_name}",
    defaultEmailHeadline: "Scheduled for Route Delivery",
    defaultEmailBody: "Hi {customer_name}, your clean garments for Order #{order_id} ({total_pieces} piece(s)) are ready and scheduled for route delivery on {delivery_date}.\nDelivery Address: {delivery_address}\nDirections: {delivery_maps_link}",
    defaultSmsBody: "Hi {customer_name}, your clean garments for Order #{order_id} ({total_pieces} pcs) from {store_name} are ready for delivery on {delivery_date}. Address: {delivery_address}. Directions: {delivery_maps_link} Balance Due: {balance_due}.",
    defaultWhatsappBody: "🚐 *READY FOR ROUTE DELIVERY (#{order_id})*\nHello *{customer_name}*, your clean garments ({total_pieces} pcs) from *{store_name}* are ready and scheduled for delivery on *{delivery_date}*.\n📍 *Delivery Address:* {delivery_address}\n🗺️ *Directions:* {delivery_maps_link}",
    sampleSms: "Hi {customer_name}, your clean garments for Order #{order_id} ({total_pieces} pcs) from {store_name} are ready for delivery on {delivery_date}. Address: {delivery_address}. Directions: {delivery_maps_link} Balance Due: {balance_due}."
  },
  {
    key: "delivery_request_submitted",
    category: "ready",
    categoryTitle: "3. Ready for Pickup & Route Delivery",
    categoryIcon: "fa-check-double",
    title: "Customer Delivery Request Submitted",
    triggerBadge: "Delivery Request Sent",
    description: "Sent immediately when a customer submits a route delivery date & time request for a ready order.",
    defaultEmail: true,
    defaultSms: true,
    defaultWhatsapp: true,
    defaultEmailSubject: "Delivery Request Received (#{order_id}) - {store_name}",
    defaultEmailHeadline: "We Received Your Delivery Request!",
    defaultEmailBody: "Hi {customer_name}, we have received your route delivery request for Order #{order_id} at {store_name}.\nRequested Delivery Window: {delivery_date}\nDelivery Address: {delivery_address}\nDirections: {delivery_maps_link}\nOur team will review and confirm your delivery slot shortly.",
    defaultSmsBody: "Hi {customer_name}, your delivery request for Order #{order_id} at {store_name} ({delivery_date}) has been received. Address: {delivery_address}. Directions: {delivery_maps_link} Call {store_phone} for questions.",
    defaultWhatsappBody: "📦 *DELIVERY REQUEST RECEIVED (#{order_id})*\nHello *{customer_name}*, we received your delivery request at *{store_name}*.\n📅 *Requested Delivery:* {delivery_date}\n📍 *Address:* {delivery_address}\n🗺️ *Directions:* {delivery_maps_link}\nWe will notify you once the store confirms your driver slot.",
    sampleSms: "Hi {customer_name}, your delivery request for Order #{order_id} at {store_name} ({delivery_date}) has been received. Address: {delivery_address}. Directions: {delivery_maps_link} Call {store_phone} for questions."
  },
  {
    key: "delivery_request_accepted",
    category: "ready",
    categoryTitle: "3. Ready for Pickup & Route Delivery",
    categoryIcon: "fa-check-double",
    title: "Customer Delivery Request Accepted",
    triggerBadge: "Delivery Request Approved",
    description: "Sent immediately when Admin or Staff accepts and confirms a customer's route delivery request.",
    defaultEmail: true,
    defaultSms: true,
    defaultWhatsapp: true,
    defaultEmailSubject: "Delivery Request Confirmed (#{order_id}) - {store_name}",
    defaultEmailHeadline: "Your Delivery Request Has Been Confirmed!",
    defaultEmailBody: "Hi {customer_name}, great news! Your route delivery request for Order #{order_id} with {store_name} has been confirmed.\nConfirmed Delivery Window: {delivery_date}\nDelivery Address: {delivery_address}\nDirections: {delivery_maps_link}\nBalance Due: {balance_due}\nOur driver will deliver your garments during the confirmed window.",
    defaultSmsBody: "Hi {customer_name}, your delivery for Order #{order_id} from {store_name} is CONFIRMED for {delivery_date}. Address: {delivery_address}. Directions: {delivery_maps_link} Balance Due: {balance_due}. Call {store_phone} for any questions.",
    defaultWhatsappBody: "✅ *DELIVERY REQUEST CONFIRMED (#{order_id})*\nHello *{customer_name}*, great news! Your route delivery with *{store_name}* is confirmed.\n📅 *Confirmed Delivery:* {delivery_date}\n📍 *Address:* {delivery_address}\n🗺️ *Directions:* {delivery_maps_link}\n💰 *Balance Due:* {balance_due}\nOur driver will deliver your garments during the scheduled window.",
    sampleSms: "Hi {customer_name}, your delivery for Order #{order_id} from {store_name} is CONFIRMED for {delivery_date}. Address: {delivery_address}. Directions: {delivery_maps_link} Balance Due: {balance_due}. Call {store_phone} for any questions."
  },
  {
    key: "delivery_request_declined",
    category: "ready",
    categoryTitle: "3. Ready for Pickup & Route Delivery",
    categoryIcon: "fa-check-double",
    title: "Customer Delivery Request Declined",
    triggerBadge: "Delivery Request Declined",
    description: "Sent when Admin or Staff declines a customer's delivery request, prompting them to choose another available delivery slot.",
    defaultEmail: true,
    defaultSms: true,
    defaultWhatsapp: true,
    defaultEmailSubject: "Delivery Request Update (#{order_id}) - {store_name}",
    defaultEmailHeadline: "Please Select Another Delivery Slot",
    defaultEmailBody: "Hi {customer_name}, we could not accommodate your requested delivery slot ({delivery_date}) for Order #{order_id} at {store_name}.\nReason: {cancel_reason}\nPlease log in to your customer portal to select another available delivery slot or call us at {store_phone}.",
    defaultSmsBody: "Hi {customer_name}, your delivery request for Order #{order_id} at {store_name} could not be confirmed ({cancel_reason}). Please choose another slot in the portal or call {store_phone}.",
    defaultWhatsappBody: "⚠️ *DELIVERY SLOT UNAVAILABLE (#{order_id})*\nHello *{customer_name}*, we could not confirm your requested delivery slot (*{delivery_date}*) at *{store_name}*.\n📝 *Reason:* {cancel_reason}\nPlease select another available delivery slot in your portal or call us at {store_phone}.",
    sampleSms: "Hi {customer_name}, your delivery request for Order #{order_id} at {store_name} could not be confirmed ({cancel_reason}). Please choose another slot in the portal or call {store_phone}."
  },
  {
    key: "order_delivered",
    category: "ready",
    categoryTitle: "3. Ready for Pickup & Route Delivery",
    categoryIcon: "fa-check-double",
    title: "Order Completed / Delivered",
    triggerBadge: "Status: Delivered",
    description: "Sent when the customer picks up their garments or the driver completes delivery, providing a final digital receipt.",
    defaultEmail: true,
    defaultSms: true,
    defaultWhatsapp: true,
    defaultEmailSubject: "Order #{order_id} Completed & Delivered - {store_name}",
    defaultEmailHeadline: "Order Completed — Thank You!",
    defaultEmailBody: "Thank you, {customer_name}! Your Order #{order_id} has been marked as completed and delivered. We truly appreciate your trust in {store_name}.",
    defaultSmsBody: "Thank you {customer_name}! Your Order #{order_id} from {store_name} has been completed and delivered. We appreciate your business!",
    defaultWhatsappBody: "🎉 *ORDER COMPLETED & DELIVERED (#{order_id})*\nThank you *{customer_name}*! Your order from *{store_name}* has been completed and delivered. We appreciate your business!",
    sampleSms: "Thank you {customer_name}! Your Order #{order_id} from {store_name} has been completed and delivered. We appreciate your business!"
  },

  // Category 4: Payment, Cancellation & Account Lifecycle
  {
    key: "payment_received",
    category: "billing",
    categoryTitle: "4. Payment, Cancellation & Customer Account",
    categoryIcon: "fa-credit-card",
    title: "Payment Received (Full or Partial)",
    triggerBadge: "Add Payment Modal",
    description: "Sent when a payment is recorded against an order via the Add Payment modal, showing amount paid, payment method, and remaining balance.",
    defaultEmail: true,
    defaultSms: true,
    defaultWhatsapp: true,
    defaultEmailSubject: "Payment Receipt for Order #{order_id} - {store_name}",
    defaultEmailHeadline: "Payment Received — Thank You!",
    defaultEmailBody: "Hi {customer_name}, we have received your payment of {paid_now} for Order #{order_id} at {store_name}.",
    defaultSmsBody: "Payment confirmed! We received {paid_now} for Order #{order_id} at {store_name}. Remaining Balance: {balance_due}. Thank you!",
    defaultWhatsappBody: "💳 *PAYMENT RECEIVED (#{order_id})*\nHello *{customer_name}*, we received your payment of *{paid_now}* ({payment_method}) at *{store_name}*.\n💰 *Remaining Balance:* {balance_due}",
    sampleSms: "Payment confirmed! We received {paid_now} for Order #{order_id} at {store_name}. Remaining Balance: {balance_due}. Thank you!"
  },
  {
    key: "order_cancelled",
    category: "billing",
    categoryTitle: "4. Payment, Cancellation & Customer Account",
    categoryIcon: "fa-credit-card",
    title: "Order Voided / Cancelled",
    triggerBadge: "Void / Cancelled",
    description: "Sent when an order is voided from POS or marked as Cancelled, including the cancellation reason.",
    defaultEmail: true,
    defaultSms: true,
    defaultWhatsapp: true,
    defaultEmailSubject: "Order #{order_id} Cancelled - {store_name}",
    defaultEmailHeadline: "Order Cancellation Notice",
    defaultEmailBody: "Hi {customer_name}, your Order #{order_id} at {store_name} has been cancelled/voided. Reason: {cancel_reason}",
    defaultSmsBody: "Hi {customer_name}, your Order #{order_id} at {store_name} has been cancelled ({cancel_reason}). Please call {store_phone} if you have any questions.",
    defaultWhatsappBody: "❌ *ORDER CANCELLED (#{order_id})*\nHello *{customer_name}*, your order at *{store_name}* has been cancelled/voided.\n📝 *Reason:* {cancel_reason}\n📞 Questions? Call us at {store_phone}.",
    sampleSms: "Hi {customer_name}, your Order #{order_id} at {store_name} has been cancelled ({cancel_reason}). Please call {store_phone} if you have any questions."
  },
  {
    key: "welcome_customer",
    category: "billing",
    categoryTitle: "4. Payment, Cancellation & Customer Account",
    categoryIcon: "fa-credit-card",
    title: "Welcome New Customer",
    triggerBadge: "Customer Registration",
    description: "Sent when a new customer profile is registered at the store or via POS, welcoming them with store contact information.",
    defaultEmail: true,
    defaultSms: true,
    defaultWhatsapp: true,
    defaultEmailSubject: "Welcome to {store_name}, {customer_name}!",
    defaultEmailHeadline: "Welcome to {store_name}!",
    defaultEmailBody: "Hi {customer_name}, welcome to {store_name}! Your customer profile has been registered. Whether you prefer counter drop-off or route pick-up & delivery, we look forward to caring for your garments.",
    defaultSmsBody: "Welcome to {store_name}, {customer_name}! Your customer profile is active. Call us at {store_phone} anytime for dry cleaning & laundry service.",
    defaultWhatsappBody: "👋 *WELCOME TO {store_name}!*\nHello *{customer_name}*, your customer profile is now active! Whether you prefer counter drop-off or route pick-up & delivery, we look forward to caring for your garments.\n📞 Store Phone: {store_phone}",
    sampleSms: "Welcome to {store_name}, {customer_name}! Your customer profile is active. Call us at {store_phone} anytime for dry cleaning & laundry service."
  }
];

function getDefaultEventsMap() {
  const map = {};
  NOTIFICATION_EVENTS.forEach((ev) => {
    map[ev.key] = {
      email: Boolean(ev.defaultEmail),
      sms: Boolean(ev.defaultSms),
      whatsapp: ev.defaultWhatsapp !== undefined ? Boolean(ev.defaultWhatsapp) : Boolean(ev.defaultSms)
    };
  });
  return map;
}

function getDefaultTemplatesMap() {
  const map = {};
  NOTIFICATION_EVENTS.forEach((ev) => {
    map[ev.key] = {
      emailSubject: ev.defaultEmailSubject,
      emailHeadline: ev.defaultEmailHeadline,
      emailBody: ev.defaultEmailBody,
      smsBody: ev.defaultSmsBody,
      whatsappBody: ev.defaultWhatsappBody || ev.defaultSmsBody
    };
  });
  return map;
}

function mergeTemplatesConfig(rawJson, fallbackMap) {
  const base = fallbackMap ? JSON.parse(JSON.stringify(fallbackMap)) : getDefaultTemplatesMap();
  if (!rawJson) return base;
  try {
    const parsed = typeof rawJson === "string" ? JSON.parse(rawJson) : rawJson;
    if (parsed && typeof parsed === "object") {
      NOTIFICATION_EVENTS.forEach((ev) => {
        const custom = parsed[ev.key];
        if (custom && typeof custom === "object") {
          if (typeof custom.emailSubject === "string" && custom.emailSubject.trim() !== "") {
            base[ev.key].emailSubject = custom.emailSubject.trim();
          }
          if (typeof custom.emailHeadline === "string" && custom.emailHeadline.trim() !== "") {
            base[ev.key].emailHeadline = custom.emailHeadline.trim();
          }
          if (typeof custom.emailBody === "string" && custom.emailBody.trim() !== "") {
            base[ev.key].emailBody = custom.emailBody.trim();
          }
          if (typeof custom.smsBody === "string" && custom.smsBody.trim() !== "") {
            base[ev.key].smsBody = custom.smsBody.trim();
          }
          if (typeof custom.whatsappBody === "string" && custom.whatsappBody.trim() !== "") {
            base[ev.key].whatsappBody = custom.whatsappBody.trim();
          }
        }
      });
    }
  } catch (e) {
    // ignore malformed json
  }
  return base;
}

function mergeEventsConfig(rawJson, fallbackMap) {
  const base = fallbackMap ? JSON.parse(JSON.stringify(fallbackMap)) : getDefaultEventsMap();
  if (!rawJson) return base;
  try {
    const parsed = typeof rawJson === "string" ? JSON.parse(rawJson) : rawJson;
    if (parsed && typeof parsed === "object") {
      NOTIFICATION_EVENTS.forEach((ev) => {
        if (parsed[ev.key] && typeof parsed[ev.key] === "object") {
          base[ev.key] = {
            email: parsed[ev.key].email !== undefined ? Boolean(parsed[ev.key].email) : base[ev.key].email,
            sms: parsed[ev.key].sms !== undefined ? Boolean(parsed[ev.key].sms) : base[ev.key].sms,
            whatsapp: parsed[ev.key].whatsapp !== undefined ? Boolean(parsed[ev.key].whatsapp) : base[ev.key].whatsapp
          };
        }
      });
    }
  } catch (e) {
    // ignore malformed json
  }
  return base;
}

/**
 * Resolve effective notification settings & templates for a store (with fallback to store_id = 0 global settings)
 */
async function getEffectiveNotificationSettings(storeId = 0) {
  await ensureSettingsTable();
  const cleanStoreId = parseInt(storeId, 10) || 0;

  const builtInDefaults = getDefaultTemplatesMap();
  const globalRows = await DataFind(`SELECT * FROM tbl_notification_settings WHERE store_id = 0 LIMIT 1`);
  const globalRow = globalRows && globalRows.length > 0 ? globalRows[0] : null;
  const globalEvents = mergeEventsConfig(globalRow ? globalRow.events_config : null, getDefaultEventsMap());
  const globalTemplates = mergeTemplatesConfig(globalRow ? globalRow.templates_config : null, builtInDefaults);

  const computeCustomFlags = (resolvedTpls, compareTpls) => {
    const flags = {};
    NOTIFICATION_EVENTS.forEach((ev) => {
      const a = resolvedTpls[ev.key] || {};
      const b = compareTpls[ev.key] || {};
      flags[ev.key] = Boolean(
        a.emailSubject !== b.emailSubject ||
        a.emailHeadline !== b.emailHeadline ||
        a.emailBody !== b.emailBody ||
        a.smsBody !== b.smsBody ||
        a.whatsappBody !== b.whatsappBody
      );
    });
    return flags;
  };

  let globalSettings = {
    store_id: 0,
    is_custom_store_override: false,
    email_enabled: globalRow ? Number(globalRow.email_enabled) === 1 : true,
    sms_enabled: globalRow ? Number(globalRow.sms_enabled) === 1 : true,
    whatsapp_enabled: globalRow && globalRow.whatsapp_enabled !== undefined ? Number(globalRow.whatsapp_enabled) === 1 : true,
    push_enabled: globalRow ? Number(globalRow.push_enabled) === 1 : true,
    events: globalEvents,
    templates: globalTemplates,
    defaultTemplates: builtInDefaults,
    customTemplateFlags: computeCustomFlags(globalTemplates, builtInDefaults)
  };

  if (cleanStoreId === 0) {
    return globalSettings;
  }

  const storeRows = await DataFind(`SELECT * FROM tbl_notification_settings WHERE store_id = ${cleanStoreId} LIMIT 1`);
  if (!storeRows || storeRows.length === 0) {
    return {
      ...globalSettings,
      store_id: cleanStoreId,
      is_custom_store_override: false,
      customTemplateFlags: computeCustomFlags(globalTemplates, builtInDefaults)
    };
  }

  const sRow = storeRows[0];
  const storeTemplates = mergeTemplatesConfig(sRow.templates_config, globalTemplates);
  return {
    store_id: cleanStoreId,
    is_custom_store_override: true,
    email_enabled: Number(sRow.email_enabled) === 1,
    sms_enabled: Number(sRow.sms_enabled) === 1,
    whatsapp_enabled: sRow.whatsapp_enabled !== undefined ? Number(sRow.whatsapp_enabled) === 1 : globalSettings.whatsapp_enabled,
    push_enabled: Number(sRow.push_enabled) === 1,
    events: mergeEventsConfig(sRow.events_config, globalEvents),
    templates: storeTemplates,
    defaultTemplates: builtInDefaults,
    customTemplateFlags: computeCustomFlags(storeTemplates, builtInDefaults)
  };
}

/**
 * Save notification settings for storeId (0 = Global Master, >0 = Store Override)
 */
async function saveNotificationSettings(storeId, bodyData, req) {
  await ensureSettingsTable();
  const cleanStoreId = parseInt(storeId, 10) || 0;

  const emailEnabled = (bodyData.email_enabled == "1" || bodyData.email_enabled === "on" || bodyData.email_enabled === true) ? 1 : 0;
  const smsEnabled = (bodyData.sms_enabled == "1" || bodyData.sms_enabled === "on" || bodyData.sms_enabled === true) ? 1 : 0;
  const whatsappEnabled = (bodyData.whatsapp_enabled == "1" || bodyData.whatsapp_enabled === "on" || bodyData.whatsapp_enabled === true) ? 1 : 0;
  const pushEnabled = (bodyData.push_enabled == "1" || bodyData.push_enabled === "on" || bodyData.push_enabled === true) ? 1 : 0;

  const eventsMap = {};
  NOTIFICATION_EVENTS.forEach((ev) => {
    const emailField = `event_${ev.key}_email`;
    const smsField = `event_${ev.key}_sms`;
    const waField = `event_${ev.key}_whatsapp`;
    eventsMap[ev.key] = {
      email: (bodyData[emailField] == "1" || bodyData[emailField] === "on" || bodyData[emailField] === true),
      sms: (bodyData[smsField] == "1" || bodyData[smsField] === "on" || bodyData[smsField] === true),
      whatsapp: (bodyData[waField] == "1" || bodyData[waField] === "on" || bodyData[waField] === true)
    };
  });

  const jsonStr = JSON.stringify(eventsMap).replace(/'/g, "\\'");
  const existing = await DataFind(`SELECT id FROM tbl_notification_settings WHERE store_id = ${cleanStoreId} LIMIT 1`);

  if (existing && existing.length > 0) {
    await DataUpdate(
      "tbl_notification_settings",
      `email_enabled = ${emailEnabled}, sms_enabled = ${smsEnabled}, whatsapp_enabled = ${whatsappEnabled}, push_enabled = ${pushEnabled}, events_config = '${jsonStr}'`,
      `store_id = ${cleanStoreId}`,
      req ? req.hostname : "localhost",
      req ? req.protocol : "http"
    );
  } else {
    await DataInsert(
      "tbl_notification_settings",
      `store_id, email_enabled, sms_enabled, whatsapp_enabled, push_enabled, events_config`,
      `${cleanStoreId}, ${emailEnabled}, ${smsEnabled}, ${whatsappEnabled}, ${pushEnabled}, '${jsonStr}'`,
      req ? req.hostname : "localhost",
      req ? req.protocol : "http"
    );
  }
  return true;
}

/**
 * Save Email (SMTP), Twilio (SMS), and Open-WA (WhatsApp) Gateway Settings for storeId (0 = Global Master, >0 = Store)
 */
async function saveEmailAndTwilioGateways(storeId, bodyData, req) {
  const cleanStoreId = parseInt(storeId, 10) || 0;
  const host = bodyData.smtp_host !== undefined ? bodyData.smtp_host : bodyData.host;
  const port = bodyData.smtp_port !== undefined ? bodyData.smtp_port : bodyData.port;
  const username = bodyData.smtp_username !== undefined ? bodyData.smtp_username : bodyData.username;
  const password = bodyData.smtp_password !== undefined ? bodyData.smtp_password : bodyData.password;
  const frommail = bodyData.smtp_frommail !== undefined ? bodyData.smtp_frommail : bodyData.frommail;
  const smtpStatusRaw = bodyData.smtp_status !== undefined ? bodyData.smtp_status : bodyData.status;

  // 1. Save Email (SMTP) settings into tbl_email if SMTP fields are present in form
  if (
    host !== undefined ||
    port !== undefined ||
    username !== undefined ||
    password !== undefined ||
    frommail !== undefined
  ) {
    const safeHost = String(host || "").trim().replace(/'/g, "\\'");
    const safePort = String(port || "587").trim().replace(/'/g, "\\'");
    const safeUser = String(username || "").trim().replace(/'/g, "\\'");
    const safePass = String(password || "").trim().replace(/'/g, "\\'");
    const safeFrom = String(frommail || "").trim().replace(/'/g, "\\'");
    const safeStatus = (smtpStatusRaw === "0" || smtpStatusRaw === 0 || smtpStatusRaw === false) ? "0" : "1";

    const existingMail = await DataFind(`SELECT id FROM tbl_email WHERE store_id = '${cleanStoreId}' LIMIT 1`);
    if (existingMail && existingMail.length > 0) {
      await DataUpdate(
        "tbl_email",
        `host='${safeHost}', port='${safePort}', username='${safeUser}', password='${safePass}', frommail='${safeFrom}', status='${safeStatus}'`,
        `store_id='${cleanStoreId}'`,
        req ? req.hostname : "localhost",
        req ? req.protocol : "http"
      );
    } else {
      await DataInsert(
        "tbl_email",
        `host, port, username, password, frommail, status, store_id`,
        `'${safeHost}', '${safePort}', '${safeUser}', '${safePass}', '${safeFrom}', '${safeStatus}', ${cleanStoreId}`,
        req ? req.hostname : "localhost",
        req ? req.protocol : "http"
      );
    }
  }

  // 2. Save Twilio (SMS) settings into tbl_store (if storeId > 0) or tbl_master_shop (if storeId === 0)
  if (
    bodyData.twilio_sid !== undefined ||
    bodyData.twilio_auth_token !== undefined ||
    bodyData.twilio_phone_no !== undefined
  ) {
    const safeSid = String(bodyData.twilio_sid || "").trim().replace(/'/g, "\\'");
    const safeToken = String(bodyData.twilio_auth_token || "").trim().replace(/'/g, "\\'");
    const safePhone = String(bodyData.twilio_phone_no || "").trim().replace(/'/g, "\\'");
    const safeTwilioStatus = (bodyData.twilio_status === "0" || bodyData.twilio_status === 0 || bodyData.twilio_status === false) ? 0 : 1;

    if (cleanStoreId > 0) {
      await DataUpdate(
        "tbl_store",
        `twilio_sid='${safeSid}', twilio_auth_token='${safeToken}', twilio_phone_no='${safePhone}', twilio_status=${safeTwilioStatus}`,
        `id=${cleanStoreId}`,
        req ? req.hostname : "localhost",
        req ? req.protocol : "http"
      );
    } else {
      await DataUpdate(
        "tbl_master_shop",
        `twilio_sid='${safeSid}', twilio_auth_token='${safeToken}', twilio_phone_no='${safePhone}', twilio_status=${safeTwilioStatus}`,
        `id=1`,
        req ? req.hostname : "localhost",
        req ? req.protocol : "http"
      );
    }
  }

  // 3. Save Open-WA (WhatsApp) Gateway settings into tbl_store (if storeId > 0) or tbl_master_shop (if storeId === 0)
  if (
    bodyData.openwa_base_url !== undefined ||
    bodyData.openwa_api_key !== undefined ||
    bodyData.openwa_session_id !== undefined ||
    bodyData.openwa_country_code !== undefined ||
    bodyData.openwa_sender_phone !== undefined ||
    bodyData.openwa_sender_name !== undefined ||
    bodyData.openwa_status !== undefined
  ) {
    await ensureOpenWaSenderColumns();
    const promiseConn = conn.promise();
    const setClauses = [];
    const setParams = [];

    if (cleanStoreId > 0) {
      // Load master server values so store saves never accidentally pin inherited global URL/API key onto tbl_store
      const [mRows] = await promiseConn.query(
        "SELECT openwa_base_url, openwa_api_key FROM tbl_master_shop WHERE id = 1 LIMIT 1"
      );
      const mBase = String((mRows && mRows[0] && mRows[0].openwa_base_url) || process.env.OPENWA_BASE_URL || "").trim().replace(/\/+$/, "");
      const mKey = String((mRows && mRows[0] && mRows[0].openwa_api_key) || process.env.OPENWA_API_KEY || "").trim();

      if (bodyData.openwa_base_url !== undefined) {
        const cleanBase = String(bodyData.openwa_base_url || "").trim().replace(/\/+$/, "");
        setClauses.push("openwa_base_url = ?");
        setParams.push(cleanBase && cleanBase === mBase ? "" : cleanBase);
      }
      if (bodyData.openwa_api_key !== undefined) {
        const cleanKey = String(bodyData.openwa_api_key || "").trim();
        setClauses.push("openwa_api_key = ?");
        setParams.push(cleanKey && cleanKey === mKey ? "" : cleanKey);
      }
      if (bodyData.openwa_session_id !== undefined) {
        setClauses.push("openwa_session_id = ?");
        setParams.push(String(bodyData.openwa_session_id || "").trim());
      }
      if (bodyData.openwa_country_code !== undefined) {
        const safeCC = String(bodyData.openwa_country_code || "1").replace(/\D/g, "").slice(0, 5) || "1";
        setClauses.push("openwa_country_code = ?");
        setParams.push(safeCC);
      }
      if (bodyData.openwa_sender_phone !== undefined) {
        const rawPh = String(bodyData.openwa_sender_phone || "").trim();
        setClauses.push("openwa_sender_phone = ?");
        setParams.push(rawPh ? rawPh.replace(/\D/g, "").slice(0, 20) : null);
      }
      if (bodyData.openwa_sender_name !== undefined) {
        const rawNm = String(bodyData.openwa_sender_name || "").trim().slice(0, 120);
        setClauses.push("openwa_sender_name = ?");
        setParams.push(rawNm || null);
      }
      if (bodyData.openwa_status !== undefined) {
        const safeOpenWaStatus = (bodyData.openwa_status === "0" || bodyData.openwa_status === 0 || bodyData.openwa_status === false) ? 0 : 1;
        setClauses.push("openwa_status = ?");
        setParams.push(safeOpenWaStatus);
      }

      if (setClauses.length > 0) {
        setParams.push(cleanStoreId);
        await promiseConn.query(`UPDATE tbl_store SET ${setClauses.join(", ")} WHERE id = ?`, setParams);
      }
    } else {
      if (bodyData.openwa_base_url !== undefined) {
        setClauses.push("openwa_base_url = ?");
        setParams.push(String(bodyData.openwa_base_url || "").trim().replace(/\/+$/, ""));
      }
      if (bodyData.openwa_api_key !== undefined) {
        setClauses.push("openwa_api_key = ?");
        setParams.push(String(bodyData.openwa_api_key || "").trim());
      }
      if (bodyData.openwa_session_id !== undefined) {
        setClauses.push("openwa_session_id = ?");
        setParams.push(String(bodyData.openwa_session_id || "").trim());
      }
      if (bodyData.openwa_country_code !== undefined) {
        const safeCC = String(bodyData.openwa_country_code || "1").replace(/\D/g, "").slice(0, 5) || "1";
        setClauses.push("openwa_country_code = ?");
        setParams.push(safeCC);
      }
      if (bodyData.openwa_sender_phone !== undefined) {
        const rawPh = String(bodyData.openwa_sender_phone || "").trim();
        setClauses.push("openwa_sender_phone = ?");
        setParams.push(rawPh ? rawPh.replace(/\D/g, "").slice(0, 20) : null);
      }
      if (bodyData.openwa_sender_name !== undefined) {
        const rawNm = String(bodyData.openwa_sender_name || "").trim().slice(0, 120);
        setClauses.push("openwa_sender_name = ?");
        setParams.push(rawNm || null);
      }
      if (bodyData.openwa_status !== undefined) {
        const safeOpenWaStatus = (bodyData.openwa_status === "0" || bodyData.openwa_status === 0 || bodyData.openwa_status === false) ? 0 : 1;
        setClauses.push("openwa_status = ?");
        setParams.push(safeOpenWaStatus);
      }

      if (setClauses.length > 0) {
        await promiseConn.query(`UPDATE tbl_master_shop SET ${setClauses.join(", ")} WHERE id = 1`, setParams);
      }
    }
    openWaSessionUuidCache.clear();
  }

  return true;
}

/**
 * Save custom notification templates for storeId (0 = Global Master, >0 = Store Override)
 */
async function saveNotificationTemplates(storeId, bodyData, req) {
  await ensureSettingsTable();
  const cleanStoreId = parseInt(storeId, 10) || 0;

  const existing = await DataFind(`SELECT * FROM tbl_notification_settings WHERE store_id = ${cleanStoreId} LIMIT 1`);
  let currentTemplates = {};
  if (existing && existing.length > 0 && existing[0].templates_config) {
    try {
      const parsed = typeof existing[0].templates_config === "string"
        ? JSON.parse(existing[0].templates_config)
        : existing[0].templates_config;
      if (parsed && typeof parsed === "object") {
        currentTemplates = parsed;
      }
    } catch (e) {
      currentTemplates = {};
    }
  }

  NOTIFICATION_EVENTS.forEach((ev) => {
    const subjKey = `tpl_${ev.key}_emailSubject`;
    const headKey = `tpl_${ev.key}_emailHeadline`;
    const bodyKey = `tpl_${ev.key}_emailBody`;
    const smsKey = `tpl_${ev.key}_smsBody`;
    const waKey = `tpl_${ev.key}_whatsappBody`;

    if (
      bodyData[subjKey] !== undefined ||
      bodyData[headKey] !== undefined ||
      bodyData[bodyKey] !== undefined ||
      bodyData[smsKey] !== undefined ||
      bodyData[waKey] !== undefined
    ) {
      const prev = currentTemplates[ev.key] || {};
      currentTemplates[ev.key] = {
        emailSubject: bodyData[subjKey] !== undefined ? String(bodyData[subjKey]).trim() : (prev.emailSubject || ev.defaultEmailSubject || ""),
        emailHeadline: bodyData[headKey] !== undefined ? String(bodyData[headKey]).trim() : (prev.emailHeadline || ev.defaultEmailHeadline || ""),
        emailBody: bodyData[bodyKey] !== undefined ? String(bodyData[bodyKey]).trim() : (prev.emailBody || ev.defaultEmailBody || ""),
        smsBody: bodyData[smsKey] !== undefined ? String(bodyData[smsKey]).trim() : (prev.smsBody || ev.defaultSmsBody || ""),
        whatsappBody: bodyData[waKey] !== undefined ? String(bodyData[waKey]).trim() : (prev.whatsappBody || ev.defaultWhatsappBody || ev.defaultSmsBody || "")
      };
    }
  });

  const jsonStr = JSON.stringify(currentTemplates).replace(/\\/g, "\\\\").replace(/'/g, "\\'");

  if (existing && existing.length > 0) {
    await DataUpdate(
      "tbl_notification_settings",
      `templates_config = '${jsonStr}'`,
      `store_id = ${cleanStoreId}`,
      req ? req.hostname : "localhost",
      req ? req.protocol : "http"
    );
  } else {
    const defaultEventsJson = JSON.stringify(getDefaultEventsMap()).replace(/'/g, "\\'");
    await DataInsert(
      "tbl_notification_settings",
      `store_id, email_enabled, sms_enabled, whatsapp_enabled, push_enabled, events_config, templates_config`,
      `${cleanStoreId}, 1, 1, 1, 1, '${defaultEventsJson}', '${jsonStr}'`,
      req ? req.hostname : "localhost",
      req ? req.protocol : "http"
    );
  }
  return true;
}

/**
 * Reset custom notification templates to default for a single eventKey or all events
 */
async function resetNotificationTemplates(storeId, eventKey = null, req) {
  await ensureSettingsTable();
  const cleanStoreId = parseInt(storeId, 10) || 0;
  const existing = await DataFind(`SELECT * FROM tbl_notification_settings WHERE store_id = ${cleanStoreId} LIMIT 1`);
  if (!existing || existing.length === 0) return true;

  if (!eventKey || eventKey === "all") {
    await DataUpdate(
      "tbl_notification_settings",
      `templates_config = NULL`,
      `store_id = ${cleanStoreId}`,
      req ? req.hostname : "localhost",
      req ? req.protocol : "http"
    );
    return true;
  }

  let currentTemplates = {};
  if (existing[0].templates_config) {
    try {
      const parsed = typeof existing[0].templates_config === "string"
        ? JSON.parse(existing[0].templates_config)
        : existing[0].templates_config;
      if (parsed && typeof parsed === "object") {
        currentTemplates = parsed;
      }
    } catch (e) {
      currentTemplates = {};
    }
  }

  delete currentTemplates[eventKey];
  const keysRemaining = Object.keys(currentTemplates);
  if (keysRemaining.length === 0) {
    await DataUpdate(
      "tbl_notification_settings",
      `templates_config = NULL`,
      `store_id = ${cleanStoreId}`,
      req ? req.hostname : "localhost",
      req ? req.protocol : "http"
    );
  } else {
    const jsonStr = JSON.stringify(currentTemplates).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
    await DataUpdate(
      "tbl_notification_settings",
      `templates_config = '${jsonStr}'`,
      `store_id = ${cleanStoreId}`,
      req ? req.hostname : "localhost",
      req ? req.protocol : "http"
    );
  }
  return true;
}

/**
 * Remove store-specific override so the branch inherits Global Defaults
 */
async function resetStoreNotificationSettings(storeId) {
  await ensureSettingsTable();
  const cleanStoreId = parseInt(storeId, 10) || 0;
  if (cleanStoreId <= 0) return false;
  const promiseConn = conn.promise();
  await promiseConn.query(`DELETE FROM tbl_notification_settings WHERE store_id = ?`, [cleanStoreId]);
  return true;
}

/**
 * Replace {variable_name} placeholders in template strings
 */
function interpolateTemplate(templateStr, varsMap = {}) {
  if (!templateStr) return "";
  return String(templateStr).replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key) => {
    if (Object.prototype.hasOwnProperty.call(varsMap, key) && varsMap[key] !== undefined && varsMap[key] !== null) {
      return String(varsMap[key]);
    }
    return match;
  });
}

function formatCustomerDisplayName(cust) {
  if (!cust) return "Valued Customer";
  const lName = (cust.last_name || "").trim();
  const fName = (cust.first_name || "").trim();
  if (lName && fName) return `${lName}, ${fName}`;
  const rawName = (cust.name || "").trim();
  if (rawName) {
    if (rawName.includes(",")) {
      const parts = rawName.split(",");
      const pLast = parts[0].trim();
      const pFirst = parts.slice(1).join(",").trim();
      if (pLast && pFirst) return `${pLast}, ${pFirst}`;
      return pLast || pFirst || "Valued Customer";
    }
    const tokens = rawName.split(/\s+/).filter(Boolean);
    if (tokens.length >= 2) {
      const pFirst = tokens[0];
      const pLast = tokens.slice(1).join(" ");
      return `${pLast}, ${pFirst}`;
    }
    return rawName;
  }
  return lName || fName || "Valued Customer";
}

function formatDateTimeReadable(val, dateOnly = false) {
  if (!val) return "TBD";
  const d = new Date(val);
  if (isNaN(d.getTime())) return String(val);
  const datePart = d.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric"
  });
  if (dateOnly) return datePart;
  const timePart = d.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true
  });
  return `${datePart} at ${timePart}`;
}

function formatOrderPickupDisplay(order, fallback = "TBD") {
  if (!order) return fallback;
  const rawDt = order.pickup_date || order.order_date;
  const cleanWin = order.pickup_time_window ? String(order.pickup_time_window).trim() : "";
  if (cleanWin) {
    if (!rawDt) return cleanWin;
    const d = new Date(rawDt);
    if (isNaN(d.getTime())) return `${rawDt} (${cleanWin})`;
    const dateWithDay = d.toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    return `${dateWithDay} (${cleanWin})`;
  }
  return rawDt ? formatDateTimeReadable(rawDt) : fallback;
}

function formatOrderDeliveryDisplay(order, fallback = "TBD") {
  if (!order) return fallback;
  const rawDt = order.delivery_date || order.ready_date;
  const cleanWin = order.delivery_time_window ? String(order.delivery_time_window).trim() : "";
  if (cleanWin) {
    if (!rawDt) return cleanWin;
    const d = new Date(rawDt);
    if (isNaN(d.getTime())) return `${rawDt} (${cleanWin})`;
    const dateWithDay = d.toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    return `${dateWithDay} (${cleanWin})`;
  }
  return rawDt ? formatDateTimeReadable(rawDt) : fallback;
}

function isRouteDeliveryOrderType(orderType) {
  if (!orderType) return false;
  try {
    const OrderTypes = require("../public/js/shared/orderTypes");
    return OrderTypes.hasDelivery(orderType);
  } catch (e) {
    const t = String(orderType).trim();
    return (
      t === "Counter • Route" ||
      t === "Route • Route" ||
      t === "C • R" ||
      t === "R • R" ||
      t === "Counter & Route" ||
      t === "Route & Route" ||
      t === "C & R" ||
      t === "R & R" ||
      t === "Counter & Delivery" ||
      t === "Pick-up & Delivery" ||
      t === "Customer drop-off & Store delivery" ||
      t === "Store collection & Store delivery"
    );
  }
}

function isRoutePickupOrderType(orderType) {
  if (!orderType) return false;
  try {
    const OrderTypes = require("../public/js/shared/orderTypes");
    return OrderTypes.hasPickup(orderType);
  } catch (e) {
    const t = String(orderType).trim();
    return (
      t === "Route • Route" ||
      t === "Route • Counter" ||
      t === "R • R" ||
      t === "R • C" ||
      t === "Route & Route" ||
      t === "Route & Counter" ||
      t === "R & R" ||
      t === "R & C" ||
      t === "Pick-up • Delivery" ||
      t === "Pick-up • Counter" ||
      t === "Pick-up & Delivery" ||
      t === "Pick-up & Counter" ||
      t === "Store collection • Store delivery" ||
      t === "Store collection & Store delivery"
    );
  }
}

/**
 * Resolve SMTP configuration for a store (falling back to master store / any active tbl_email)
 */
async function resolveSmtpConfig(storeId) {
  if (storeId && storeId != "0") {
    const storeMail = await DataFind(`SELECT * FROM tbl_email WHERE store_id = '${storeId}' AND host IS NOT NULL AND host != '' ORDER BY id DESC LIMIT 1`);
    if (storeMail && storeMail.length > 0) return storeMail[0];
  }
  const globalMail = await DataFind(`SELECT * FROM tbl_email WHERE (store_id = '0' OR store_id = 0) AND host IS NOT NULL AND host != '' ORDER BY id DESC LIMIT 1`);
  if (globalMail && globalMail.length > 0) return globalMail[0];
  const fallbackMail = await DataFind(`SELECT * FROM tbl_email WHERE host IS NOT NULL AND host != '' ORDER BY id ASC LIMIT 1`);
  return fallbackMail && fallbackMail.length > 0 ? fallbackMail[0] : null;
}

/**
 * Normalize phone numbers into E.164 format for Twilio (+1XXXXXXXXXX or +CountryCode...)
 */
function formatE164Phone(rawPhone) {
  if (!rawPhone) return "";
  const str = String(rawPhone).trim();
  const hasPlus = str.startsWith("+");
  const digits = str.replace(/\D/g, "");
  if (!digits) return "";
  if (hasPlus) return `+${digits}`;
  // Standard 10-digit US/Canada number without country code -> prepend +1
  if (digits.length === 10) return `+1${digits}`;
  // 11+ digits starting with country code -> prepend +
  return `+${digits}`;
}

/**
 * Normalize phone numbers into WhatsApp JID (<digits>@c.us) for Open-WA
 */
function formatOpenWaChatId(rawPhone, defaultCountryCode = "1") {
  if (!rawPhone) return "";
  const trimmed = String(rawPhone).trim();
  if (!trimmed) return "";

  // Allow explicit WhatsApp JIDs (individual @c.us, group @g.us, or @lid)
  if (/@(c\.us|g\.us|lid|s\.whatsapp\.net)$/i.test(trimmed)) {
    return trimmed;
  }

  const cleanCC = String(defaultCountryCode || "1").replace(/\D/g, "") || "1";
  const hasPlus = trimmed.startsWith("+");
  const hasDoubleZero = trimmed.startsWith("00");
  const digits = trimmed.replace(/\D/g, "");
  if (!digits || digits.length < 7) return "";

  let resolvedDigits = digits;
  if (hasPlus) {
    resolvedDigits = digits;
  } else if (hasDoubleZero && digits.length > 9) {
    resolvedDigits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith("03")) {
    // Common Pakistan mobile format 03XXXXXXXXX -> 923XXXXXXXXX
    resolvedDigits = `92${digits.slice(1)}`;
  } else if (digits.length === 10) {
    resolvedDigits = `${cleanCC}${digits}`;
  } else if (digits.startsWith("0") && digits.length >= 10) {
    resolvedDigits = `${cleanCC}${digits.slice(1)}`;
  }

  return `${resolvedDigits}@c.us`;
}

/**
 * Normalize a sender WhatsApp phone number to international digits (8-15 digits, no '+')
 */
function normalizeSenderPhoneDigits(rawPhone, defaultCountryCode = "1") {
  if (!rawPhone) return "";
  const trimmed = String(rawPhone).trim();
  if (!trimmed) return "";

  const cleanCC = String(defaultCountryCode || "1").replace(/\D/g, "") || "1";
  const hasPlus = trimmed.startsWith("+");
  const hasDoubleZero = trimmed.startsWith("00");
  const digits = trimmed.replace(/\D/g, "");
  if (!digits || digits.length < 7) return "";

  let resolvedDigits = digits;
  if (hasPlus) {
    resolvedDigits = digits;
  } else if (hasDoubleZero && digits.length > 9) {
    resolvedDigits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith("03")) {
    resolvedDigits = `92${digits.slice(1)}`;
  } else if (digits.length === 10) {
    resolvedDigits = `${cleanCC}${digits}`;
  } else if (digits.startsWith("0") && digits.length >= 10) {
    resolvedDigits = `${cleanCC}${digits.slice(1)}`;
  }

  if (resolvedDigits.length < 8 || resolvedDigits.length > 15) return "";
  return resolvedDigits;
}

/**
 * Deterministic, collision-safe Open-WA session name for a store or master sender number
 * Always matches Open-WA's [a-zA-Z0-9-]{3,50} requirement.
 */
function buildManagedOpenWaSessionName(storeId, phoneDigits) {
  const cleanStoreId = parseInt(storeId, 10) || 0;
  const cleanDigits = String(phoneDigits || "").replace(/\D/g, "");
  const prefix = cleanStoreId > 0 ? `ic-s${cleanStoreId}-` : "ic-master-";
  return `${prefix}${cleanDigits}`.replace(/[^a-zA-Z0-9-]/g, "").slice(0, 50);
}

/**
 * Check whether an Open-WA session name is app-managed (and optionally owned by a specific storeId)
 */
function isAppManagedSessionName(sessionName, storeId = null) {
  const clean = String(sessionName || "").trim().toLowerCase();
  if (!clean) return false;
  if (storeId !== null && storeId !== undefined) {
    const cleanStoreId = parseInt(storeId, 10) || 0;
    return cleanStoreId > 0 ? clean.startsWith(`ic-s${cleanStoreId}-`) : clean.startsWith("ic-master-");
  }
  return /^ic-(master|s\d+)-/.test(clean);
}

/**
 * Resolve Open-WA credentials for a store (two-tier fallback: tbl_store -> tbl_master_shop -> config.env)
 * Accepts either (storeId) OR (storeObj, masterObj)
 */
async function resolveOpenWaConfig(storeOrId, masterObj) {
  await ensureOpenWaSenderColumns();
  let storeObj = null;
  let effectiveMaster = masterObj || null;

  if (typeof storeOrId === "object" && storeOrId !== null) {
    storeObj = storeOrId;
  } else if (storeOrId && Number(storeOrId) > 0) {
    const sRows = await DataFind(`SELECT * FROM tbl_store WHERE id = '${parseInt(storeOrId, 10)}' LIMIT 1`);
    if (sRows && sRows.length > 0) storeObj = sRows[0];
  }

  if (!effectiveMaster) {
    const mRows = await DataFind(`SELECT * FROM tbl_master_shop WHERE id = 1 LIMIT 1`);
    if (mRows && mRows.length > 0) effectiveMaster = mRows[0];
  }

  const pickVal = (storeKey, envKey) => {
    if (storeObj && storeObj[storeKey] && String(storeObj[storeKey]).trim() !== "") {
      return { value: String(storeObj[storeKey]).trim(), fromStore: true };
    }
    if (effectiveMaster && effectiveMaster[storeKey] && String(effectiveMaster[storeKey]).trim() !== "") {
      return { value: String(effectiveMaster[storeKey]).trim(), fromStore: false };
    }
    if (envKey && process.env[envKey] && String(process.env[envKey]).trim() !== "") {
      return { value: String(process.env[envKey]).trim(), fromStore: false };
    }
    return { value: "", fromStore: false };
  };

  const baseRes = pickVal("openwa_base_url", "OPENWA_BASE_URL");
  const keyRes = pickVal("openwa_api_key", "OPENWA_API_KEY");
  const sessRes = pickVal("openwa_session_id", "OPENWA_SESSION_ID");
  const ccRes = pickVal("openwa_country_code", "OPENWA_DEFAULT_COUNTRY_CODE");
  const senderPhoneRes = pickVal("openwa_sender_phone", null);
  const senderNameRes = pickVal("openwa_sender_name", null);

  const baseUrl = (baseRes.value || "").replace(/\/+$/, "");
  const apiKey = keyRes.value || "";
  const sessionId = sessRes.value || "";
  const defaultCountryCode = String(ccRes.value || "1").replace(/\D/g, "") || "1";

  const ownSessionId = (storeObj && storeObj.openwa_session_id) ? String(storeObj.openwa_session_id).trim() : "";
  const ownSenderPhone = (storeObj && storeObj.openwa_sender_phone) ? String(storeObj.openwa_sender_phone).trim() : "";
  const ownSenderName = (storeObj && storeObj.openwa_sender_name) ? String(storeObj.openwa_sender_name).trim() : "";
  const masterSessionId = (effectiveMaster && effectiveMaster.openwa_session_id) ? String(effectiveMaster.openwa_session_id).trim() : "";
  const masterSenderPhone = (effectiveMaster && effectiveMaster.openwa_sender_phone) ? String(effectiveMaster.openwa_sender_phone).trim() : "";
  const masterSenderName = (effectiveMaster && effectiveMaster.openwa_sender_name) ? String(effectiveMaster.openwa_sender_name).trim() : "";

  const status = (storeObj && storeObj.openwa_status !== undefined && storeObj.openwa_status !== null)
    ? String(storeObj.openwa_status)
    : (effectiveMaster && effectiveMaster.openwa_status !== undefined && effectiveMaster.openwa_status !== null
      ? String(effectiveMaster.openwa_status)
      : "1");

  return {
    baseUrl,
    apiKey,
    sessionId,
    defaultCountryCode,
    senderPhone: senderPhoneRes.value || "",
    senderName: senderNameRes.value || "",
    ownSessionId: storeObj ? ownSessionId : masterSessionId,
    ownSenderPhone: storeObj ? ownSenderPhone : masterSenderPhone,
    ownSenderName: storeObj ? ownSenderName : masterSenderName,
    senderFromStore: Boolean(sessRes.fromStore || senderPhoneRes.fromStore),
    status,
    serverConfigured: Boolean(baseUrl && apiKey),
    hasStoreOverride: Boolean(baseRes.fromStore || keyRes.fromStore || sessRes.fromStore || senderPhoneRes.fromStore),
    isConfigured: Boolean(baseUrl && apiKey && sessionId && status !== "0")
  };
}

/**
 * Low-level HTTP fetch helper for Open-WA API with AbortController timeout
 */
async function openWaRequest(cfg, apiPath, options = {}) {
  const cleanBase = String(cfg?.baseUrl || "").trim().replace(/\/+$/, "");
  const cleanKey = String(cfg?.apiKey || "").trim();
  if (!cleanBase || !cleanKey) {
    throw new Error("Open-WA Base URL and API Key are required.");
  }

  const timeoutMs = options.timeoutMs || 10000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${cleanBase}${apiPath}`, {
      method: options.method || "GET",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "X-API-Key": cleanKey,
        ...(options.headers || {})
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal
    });

    const rawText = await res.text();
    let parsed = null;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch (_) {
      parsed = { raw: rawText };
    }

    if (!res.ok) {
      const msg = (parsed && (parsed.message || parsed.error)) || `Open-WA HTTP ${res.status}`;
      const err = new Error(Array.isArray(msg) ? msg.join(", ") : String(msg));
      err.status = res.status;
      err.payload = parsed;
      throw err;
    }

    return parsed;
  } catch (err) {
    if (err.name === "AbortError") {
      throw new Error(`Open-WA request timed out after ${timeoutMs}ms (${cleanBase})`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * List all sessions registered on the configured Open-WA server
 */
async function listOpenWaSessions(cfg) {
  const sessions = await openWaRequest(cfg, "/api/sessions", { timeoutMs: 8000 });
  return Array.isArray(sessions) ? sessions : [];
}

/**
 * Resolve configured session name or UUID to live Open-WA session record
 */
async function resolveOpenWaSession(cfg, forceRefresh = false) {
  const target = String(cfg?.sessionId || "").trim();
  if (!target) {
    throw new Error("Open-WA Session Name or UUID is not configured.");
  }

  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(target);
  const cacheKey = `${cfg.baseUrl}|${target}`;

  if (!forceRefresh) {
    const cached = openWaSessionUuidCache.get(cacheKey);
    if (cached && (Date.now() - cached.cachedAt) < 60000) {
      return cached.session;
    }
  }

  if (isUuid && forceRefresh) {
    const direct = await openWaRequest(cfg, `/api/sessions/${encodeURIComponent(target)}`, { timeoutMs: 8000 });
    openWaSessionUuidCache.set(cacheKey, { session: direct, cachedAt: Date.now() });
    return direct;
  }

  const sessions = await listOpenWaSessions(cfg);
  const lowerTarget = target.toLowerCase();
  const matched = sessions.find(
    (s) => String(s.id || "").toLowerCase() === lowerTarget || String(s.name || "").toLowerCase() === lowerTarget
  );

  if (!matched) {
    return null;
  }

  openWaSessionUuidCache.set(cacheKey, { session: matched, cachedAt: Date.now() });
  return matched;
}

/**
 * Fetch live Open-WA session status and QR code (starts or creates session if requested)
 */
async function getOpenWaSessionStatusAndQr({ storeId = 0, baseUrl, apiKey, sessionId, autoStart = false, createIfMissing = false } = {}) {
  const resolved = await resolveOpenWaConfig(storeId);
  const cfg = {
    baseUrl: (baseUrl !== undefined && String(baseUrl).trim() !== "") ? String(baseUrl).trim().replace(/\/+$/, "") : resolved.baseUrl,
    apiKey: (apiKey !== undefined && String(apiKey).trim() !== "") ? String(apiKey).trim() : resolved.apiKey,
    sessionId: (sessionId !== undefined && String(sessionId).trim() !== "") ? String(sessionId).trim() : resolved.sessionId,
    defaultCountryCode: resolved.defaultCountryCode,
    status: "1"
  };

  if (!cfg.baseUrl || !cfg.apiKey) {
    return { success: false, message: "Open-WA Base URL and API Key must be configured first." };
  }

  const allSessions = await listOpenWaSessions(cfg);
  let session = null;
  if (cfg.sessionId) {
    const lowerTarget = cfg.sessionId.toLowerCase();
    session = allSessions.find(
      (s) => String(s.id || "").toLowerCase() === lowerTarget || String(s.name || "").toLowerCase() === lowerTarget
    ) || null;
  }

  if (!session && createIfMissing && cfg.sessionId) {
    const safeName = cfg.sessionId.replace(/[^a-zA-Z0-9-]/g, "-").slice(0, 50);
    session = await openWaRequest(cfg, "/api/sessions", {
      method: "POST",
      body: { name: safeName, config: { autoReconnect: true } },
      timeoutMs: 12000
    });
    if (session && session.id) {
      await openWaRequest(cfg, `/api/sessions/${encodeURIComponent(session.id)}/start`, {
        method: "POST",
        timeoutMs: 15000
      });
      session = await resolveOpenWaSession({ ...cfg, sessionId: session.id }, true);
    }
  } else if (session && autoStart && ["created", "disconnected", "failed"].includes(String(session.status || "").toLowerCase()) && !session.engineLoaded) {
    await openWaRequest(cfg, `/api/sessions/${encodeURIComponent(session.id)}/start`, {
      method: "POST",
      timeoutMs: 15000
    });
    session = await resolveOpenWaSession({ ...cfg, sessionId: session.id }, true);
  }

  let qrCode = null;
  if (session && session.id && ["qr_ready", "initializing", "authenticating"].includes(String(session.status || "").toLowerCase())) {
    try {
      const qrRes = await openWaRequest(cfg, `/api/sessions/${encodeURIComponent(session.id)}/qr`, { timeoutMs: 8000 });
      if (qrRes && qrRes.qrCode) {
        qrCode = qrRes.qrCode;
      }
    } catch (_) {
      // QR may not be ready yet if still initializing
    }
  }

  return {
    success: true,
    session,
    qrCode,
    sessions: allSessions.map((s) => ({
      id: s.id,
      name: s.name,
      status: s.status,
      phone: s.phone || null,
      pushName: s.pushName || null,
      engineLoaded: Boolean(s.engineLoaded)
    }))
  };
}

/**
 * Send a WhatsApp text message via Open-WA API
 */
async function sendOpenWaTextMessage({ storeId = 0, storeObj = null, masterObj = null, recipientPhone = "", text = "", overrideConfig = null }) {
  const baseCfg = storeObj ? await resolveOpenWaConfig(storeObj, masterObj) : await resolveOpenWaConfig(storeId, masterObj);
  const cfg = overrideConfig ? { ...baseCfg, ...overrideConfig } : baseCfg;

  if (!cfg.baseUrl || !cfg.apiKey || !cfg.sessionId) {
    return {
      success: false,
      notConfigured: true,
      message: "Open-WA WhatsApp gateway is not configured yet (Base URL, API Key, or Session missing)."
    };
  }
  if (String(cfg.status) === "0") {
    return {
      success: false,
      paused: true,
      message: "Open-WA WhatsApp gateway is currently paused in Notification Settings."
    };
  }

  const chatId = formatOpenWaChatId(recipientPhone, cfg.defaultCountryCode);
  if (!chatId) {
    return {
      success: false,
      invalidPhone: true,
      message: "Please provide a valid recipient phone number with country/area code."
    };
  }

  const cleanText = String(text || "").trim().slice(0, 4096);
  if (!cleanText) {
    return { success: false, message: "WhatsApp message body cannot be empty." };
  }

  let session = await resolveOpenWaSession(cfg, false);
  if (!session || !session.id) {
    openWaSessionUuidCache.clear();
    session = await resolveOpenWaSession(cfg, true);
  }
  if (!session || !session.id) {
    return {
      success: false,
      message: `Open-WA session '${cfg.sessionId}' was not found on ${cfg.baseUrl}.`
    };
  }

  // Verify live session status when cached or previously non-ready
  if (String(session.status || "").toLowerCase() !== "ready") {
    session = await resolveOpenWaSession(cfg, true);
  }
  const st = String(session?.status || "").toLowerCase();
  if (st !== "ready") {
    return {
      success: false,
      sessionNotReady: true,
      sessionStatus: st,
      message: st === "qr_ready"
        ? `Open-WA session '${session.name}' is waiting for QR code scan. Open Notification Settings -> Scan WhatsApp QR to link your phone.`
        : `Open-WA session '${session.name}' is currently '${st}' (not connected).`
    };
  }

  try {
    const resp = await openWaRequest(cfg, `/api/sessions/${encodeURIComponent(session.id)}/messages/send-text`, {
      method: "POST",
      body: { chatId, text: cleanText },
      timeoutMs: 10000
    });
    return {
      success: true,
      messageId: resp?.messageId || null,
      timestamp: resp?.timestamp || null,
      chatId,
      sessionName: session.name,
      sessionId: session.id
    };
  } catch (sendErr) {
    // If session changed status/UUID, invalidate cache once
    openWaSessionUuidCache.delete(`${cfg.baseUrl}|${cfg.sessionId}`);
    return {
      success: false,
      message: sendErr.message || "Failed to send WhatsApp message via Open-WA."
    };
  }
}

/**
 * Resolve Twilio credentials for a store (falling back to tbl_master_shop)
 * Accepts either (storeId) OR (storeObj, masterObj)
 */
async function resolveTwilioConfig(storeOrId, masterObj) {
  let storeObj = null;
  let effectiveMaster = masterObj || null;

  if (typeof storeOrId === "object" && storeOrId !== null) {
    storeObj = storeOrId;
  } else if (storeOrId && Number(storeOrId) > 0) {
    const sRows = await DataFind(`SELECT * FROM tbl_store WHERE id = '${parseInt(storeOrId, 10)}' LIMIT 1`);
    if (sRows && sRows.length > 0) storeObj = sRows[0];
  }

  if (!effectiveMaster) {
    const mRows = await DataFind(`SELECT * FROM tbl_master_shop WHERE id = 1 LIMIT 1`);
    if (mRows && mRows.length > 0) effectiveMaster = mRows[0];
  }

  const sid = (storeObj && storeObj.twilio_sid && String(storeObj.twilio_sid).trim() !== "")
    ? String(storeObj.twilio_sid).trim()
    : (effectiveMaster && effectiveMaster.twilio_sid ? String(effectiveMaster.twilio_sid).trim() : "");
  const token = (storeObj && storeObj.twilio_auth_token && String(storeObj.twilio_auth_token).trim() !== "")
    ? String(storeObj.twilio_auth_token).trim()
    : (effectiveMaster && effectiveMaster.twilio_auth_token ? String(effectiveMaster.twilio_auth_token).trim() : "");
  const rawFromPhone = (storeObj && storeObj.twilio_phone_no && String(storeObj.twilio_phone_no).trim() !== "")
    ? String(storeObj.twilio_phone_no).trim()
    : (effectiveMaster && effectiveMaster.twilio_phone_no ? String(effectiveMaster.twilio_phone_no).trim() : "");
  const fromPhone = formatE164Phone(rawFromPhone);
  const status = (storeObj && storeObj.twilio_status !== undefined && storeObj.twilio_status !== null)
    ? String(storeObj.twilio_status)
    : (effectiveMaster && effectiveMaster.twilio_status !== undefined && effectiveMaster.twilio_status !== null ? String(effectiveMaster.twilio_status) : "1");

  return {
    sid,
    token,
    fromPhone,
    phone: rawFromPhone || fromPhone,
    status,
    isConfigured: Boolean(sid && token && fromPhone && status !== "0")
  };
}

function normalizeItemGender(it) {
  const g = it && it.gender ? String(it.gender).trim() : "";
  if (!g) return "None";
  if (/^male$/i.test(g)) return "Men";
  if (/^female$/i.test(g)) return "Women";
  return g;
}

function parseNotifItemAddons(it) {
  if (!it || !it.addons_json) return [];
  try {
    const raw = typeof it.addons_json === "string" ? JSON.parse(it.addons_json) : it.addons_json;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((a) => a && (a.name || a.addon))
      .map((a) => ({
        name: String(a.name || a.addon || "").trim(),
        price: Number(Number(a.price || 0).toFixed(2)),
      }));
  } catch (_) {
    return [];
  }
}

function buildCompactItemsSummary(items) {
  if (!Array.isArray(items) || items.length === 0) return "";
  return items
    .map((it) => {
      const sName = it.service_name || "Service";
      const genderVal = normalizeItemGender(it);
      const addons = parseNotifItemAddons(it);
      const addonPart = addons.length > 0 ? ` [+${addons.map((a) => a.name).join(", ")}]` : "";
      const qty = parseFloat(it.service_quntity || 1) || 1;
      return `${sName} (${genderVal})${addonPart} x${qty}`;
    })
    .join(", ");
}

/**
 * Build itemized WhatsApp order summary block appended to order lifecycle WhatsApp notifications
 */
function buildWhatsAppOrderSummaryBlock({ eventKey, order, items, sym, grossTotal, paidAmount, balanceDue, resolvedRacks, storeName, storePhone }) {
  if (!order) return "";
  const lines = [];
  const showItemListEvents = new Set([
    "order_placed",
    "route_intake_priced",
    "order_modified",
    "order_ready_pickup",
    "order_out_for_delivery",
    "order_delivered"
  ]);

  if (showItemListEvents.has(eventKey) && Array.isArray(items) && items.length > 0) {
    lines.push("");
    lines.push("*ITEMIZED GARMENTS:*");
    items.forEach((it) => {
      const sName = it.service_name || "Service";
      const sType = it.service_type_name ? ` [${it.service_type_name}]` : "";
      const genderVal = normalizeItemGender(it);
      const addons = parseNotifItemAddons(it);
      const itemAddonTotal = Number(Number(it.addon_price || 0).toFixed(2));
      const addonTag = addons.length > 0
        ? ` [Addons: ${addons.map((a) => a.name).join(", ")}${itemAddonTotal > 0 ? ` (+${sym}${itemAddonTotal.toFixed(2)})` : ""}]`
        : "";
      const qty = parseFloat(it.service_quntity || 1) || 1;
      const pcs = parseInt(it.no_of_items || 1, 10) || 1;
      const pcsBadge = pcs > 1 ? ` (${pcs} Pcs)` : "";
      const unitPrice = parseFloat(it.service_type_price || it.service_price || 0) || 0;
      const lineTotal = unitPrice * qty;
      lines.push(`• ${sName}${sType} [Gender: ${genderVal}]${addonTag}${pcsBadge} x ${qty} = ${sym}${lineTotal.toFixed(2)}`);
    });
  }

  if (resolvedRacks && String(resolvedRacks).trim() !== "") {
    lines.push(`📍 *Storage Rack(s):* ${resolvedRacks}`);
  }

  const hasFinancialSummary = (Array.isArray(items) && items.length > 0) || parseFloat(order.gross_total || 0) > 0 || eventKey === "payment_received";
  if (hasFinancialSummary && eventKey !== "order_cancelled") {
    lines.push("--------------------------------");
    lines.push(`💰 *Gross Total:* ${grossTotal}`);
    lines.push(`💳 *Paid Amount:* ${paidAmount}`);
    lines.push(`❗ *Balance Due:* *${balanceDue}*`);
  }

  if (storePhone && eventKey !== "order_cancelled" && eventKey !== "welcome_customer") {
    lines.push(`📞 Questions? Call ${storeName} at ${storePhone}`);
  }

  return lines.join("\n");
}

/**
 * Build Subject, HTML Email, SMS text, and WhatsApp text for any of the 12 events
 * Respects custom templates (store or global) when provided, with {tag} interpolation
 */
function buildNotificationContent({ eventKey, customer, store, master, order, items, extraData, templates = null, rackNames = "" }) {
  const sym = (master && master.currency_symbol) ? master.currency_symbol : "$";
  const storeName = (store && store.name) ? store.name : ((master && master.app_name) ? master.app_name : "Green Process");
  const storePhone = (store && store.mobile_number) ? store.mobile_number : "";
  const storeEmail = (store && store.store_email) ? store.store_email : "";
  const storeAddress = [store?.address, store?.city, store?.state, store?.zipcode].filter(Boolean).join(", ");
  const custName = formatCustomerDisplayName(customer);

  const orderCode = order ? (order.order_id || order.id) : (extraData?.orderCode || "");
  const orderType = order ? (order.order_type || "Counter • Counter") : "Counter • Counter";
  const grossTotal = order ? `${sym}${parseFloat(order.gross_total || 0).toFixed(2)}` : `${sym}0.00`;
  const paidAmount = order ? `${sym}${parseFloat(order.paid_amount || 0).toFixed(2)}` : `${sym}0.00`;
  const balanceDue = order ? `${sym}${parseFloat(order.balance_amount || 0).toFixed(2)}` : `${sym}0.00`;
  const readyDateStr = order ? formatDateTimeReadable(order.ready_date || order.delivery_date) : "TBD";
  const deliveryDateStr = (extraData && extraData.deliveryDateDisplay)
    ? String(extraData.deliveryDateDisplay).trim()
    : formatOrderDeliveryDisplay(order, "TBD");
  const pickupDateStr = formatOrderPickupDisplay(order, "TBD");
  const profileAddressStr = [customer?.address, customer?.city, customer?.state, customer?.zipcode].filter(Boolean).join(", ");
  const pickupAddressStr = (extraData && extraData.pickupAddress)
    ? String(extraData.pickupAddress).trim()
    : ((order && order.pickup_address && String(order.pickup_address).trim())
        ? String(order.pickup_address).trim()
        : profileAddressStr);
  const deliveryAddressStr = (extraData && extraData.deliveryAddress)
    ? String(extraData.deliveryAddress).trim()
    : ((order && order.delivery_address && String(order.delivery_address).trim())
        ? String(order.delivery_address).trim()
        : profileAddressStr);
  const customerAddressStr =
    (eventKey === "route_pickup_scheduled" || eventKey === "pickup_request_accepted")
      ? (pickupAddressStr || deliveryAddressStr || profileAddressStr)
      : (deliveryAddressStr || pickupAddressStr || profileAddressStr);

  const pickupMapsUrl = buildGoogleMapsDirectionsUrl(pickupAddressStr);
  const deliveryMapsUrl = buildGoogleMapsDirectionsUrl(deliveryAddressStr);
  const customerMapsUrl = buildGoogleMapsDirectionsUrl(customerAddressStr);

  let totalPieces = 0;
  if (Array.isArray(items) && items.length > 0) {
    items.forEach((it) => {
      const qty = parseFloat(it.service_quntity || 1) || 1;
      const pcs = parseInt(it.no_of_items || 1, 10) || 1;
      totalPieces += qty * pcs;
    });
  }

  const paidNowNum = parseFloat(extraData?.paidNow || 0);
  const paidNowFormatted = `${sym}${paidNowNum.toFixed(2)}`;
  const paymentMethodStr = extraData?.paymentMethod ? String(extraData.paymentMethod) : "Card / Cash";
  const cancelReasonStr = extraData?.cancelReason || (order && order.note) || "Cancelled by store";
  const resolvedRacks = rackNames || extraData?.rackNames || "";

  const itemsSummary = buildCompactItemsSummary(items);

  const varsMap = {
    customer_name: custName,
    order_id: orderCode,
    store_name: storeName,
    store_phone: storePhone || "our store",
    store_email: storeEmail,
    store_address: storeAddress,
    gross_total: grossTotal,
    paid_amount: paidAmount,
    balance_due: balanceDue,
    total_pieces: totalPieces,
    ready_date: readyDateStr,
    delivery_date: deliveryDateStr,
    pickup_date: pickupDateStr,
    rack_names: resolvedRacks,
    paid_now: paidNowFormatted,
    payment_method: paymentMethodStr,
    cancel_reason: cancelReasonStr,
    customer_address: customerAddressStr || "On file",
    pickup_address: pickupAddressStr || "On file",
    delivery_address: deliveryAddressStr || "On file",
    customer_maps_link: customerMapsUrl,
    pickup_maps_link: pickupMapsUrl,
    delivery_maps_link: deliveryMapsUrl,
    items_summary: itemsSummary
  };

  let badgeText = "Notification";
  let badgeColor = "#2563eb";

  switch (eventKey) {
    case "order_placed":
      badgeText = `Order #${orderCode} Confirmed`;
      badgeColor = "#2563eb";
      break;
    case "route_pickup_scheduled":
      badgeText = `Route Pick-up #${orderCode}`;
      badgeColor = "#0284c7";
      break;
    case "pickup_request_accepted":
      badgeText = `Pick-up Accepted #${orderCode}`;
      badgeColor = "#16a34a";
      break;
    case "route_intake_priced":
      badgeText = `Order #${orderCode} Itemized`;
      badgeColor = "#0d9488";
      break;
    case "order_modified":
      badgeText = `Order #${orderCode} Updated`;
      badgeColor = "#4f46e5";
      break;
    case "order_processing":
      badgeText = `In Process`;
      badgeColor = "#d97706";
      break;
    case "schedule_rescheduled":
      badgeText = `Rescheduled`;
      badgeColor = "#ea580c";
      break;
    case "order_ready_pickup":
      badgeText = `Ready for Counter Pickup`;
      badgeColor = "#16a34a";
      break;
    case "order_out_for_delivery":
      badgeText = `Out for Delivery`;
      badgeColor = "#059669";
      break;
    case "delivery_request_submitted":
      badgeText = `Delivery Requested #${orderCode}`;
      badgeColor = "#0284c7";
      break;
    case "delivery_request_accepted":
      badgeText = `Delivery Confirmed #${orderCode}`;
      badgeColor = "#16a34a";
      break;
    case "delivery_request_declined":
      badgeText = `Delivery Slot Unavailable #${orderCode}`;
      badgeColor = "#d97706";
      break;
    case "order_delivered":
      badgeText = `Delivered / Completed`;
      badgeColor = "#15803d";
      break;
    case "payment_received":
      badgeText = `Payment Confirmed: ${paidNowFormatted}`;
      badgeColor = "#16a34a";
      break;
    case "order_cancelled":
      badgeText = `Cancelled / Voided`;
      badgeColor = "#dc2626";
      break;
    case "welcome_customer":
      badgeText = `New Customer Profile`;
      badgeColor = "#2563eb";
      break;
    default:
      badgeText = "Notification";
      badgeColor = "#2563eb";
      break;
  }

  const defaultMap = getDefaultTemplatesMap();
  const activeTpl = (templates && templates[eventKey])
    ? templates[eventKey]
    : (defaultMap[eventKey] || {
        emailSubject: "{store_name} Notification",
        emailHeadline: "Update from {store_name}",
        emailBody: "Hi {customer_name}, here is an update from {store_name} regarding Order #{order_id}.",
        smsBody: "Hi {customer_name}, update from {store_name} regarding Order #{order_id}.",
        whatsappBody: "Hi *{customer_name}*, update from *{store_name}* regarding Order *#{order_id}*."
      });

  const resolveAutoMapsUrlForTemplate = (tplText) => {
    const raw = String(tplText || "");
    if (/\{delivery_address\}/.test(raw)) return deliveryMapsUrl;
    if (/\{pickup_address\}/.test(raw)) return pickupMapsUrl;
    if (/\{customer_address\}/.test(raw)) return customerMapsUrl;
    return "";
  };

  const subject = interpolateTemplate(activeTpl.emailSubject, varsMap);
  const headline = interpolateTemplate(activeTpl.emailHeadline, varsMap);

  let rawEmailBody = stripEmptyMapsLines(interpolateTemplate(activeTpl.emailBody, varsMap));
  const autoEmailMapsUrl = resolveAutoMapsUrlForTemplate(activeTpl.emailBody);
  if (autoEmailMapsUrl && !rawEmailBody.includes("google.com/maps/dir")) {
    rawEmailBody += `\nDirections: ${autoEmailMapsUrl}`;
  }
  const introHtml = `<p style="line-height:1.6;margin-top:0;">${linkifyGoogleMapsUrlsForEmailHtml(rawEmailBody)}</p>`;

  const smsItemizedEvents = new Set([
    "order_placed",
    "route_intake_priced",
    "order_modified",
    "order_ready_pickup",
    "order_out_for_delivery",
    "order_delivered"
  ]);
  let rawSmsBody = stripEmptyMapsLines(interpolateTemplate(activeTpl.smsBody, varsMap));
  const autoSmsMapsUrl = resolveAutoMapsUrlForTemplate(activeTpl.smsBody);
  if (autoSmsMapsUrl && !rawSmsBody.includes("google.com/maps/dir")) {
    rawSmsBody += `\nDirections: ${autoSmsMapsUrl}`;
  }
  const templateHasItemsTag = String(activeTpl.smsBody || "").includes("{items_summary}");
  const smsBody = (order && itemsSummary && smsItemizedEvents.has(eventKey) && !templateHasItemsTag)
    ? `${rawSmsBody}\nItems: ${itemsSummary}`
    : rawSmsBody;

  const rawWaTpl = activeTpl.whatsappBody || activeTpl.smsBody;
  let rawWaBody = stripEmptyMapsLines(interpolateTemplate(rawWaTpl, varsMap));
  const autoWaMapsUrl = resolveAutoMapsUrlForTemplate(rawWaTpl);
  if (autoWaMapsUrl && !rawWaBody.includes("google.com/maps/dir")) {
    rawWaBody += `\n🗺️ *Directions:* ${autoWaMapsUrl}`;
  }
  const waSummaryBlock = buildWhatsAppOrderSummaryBlock({
    eventKey,
    order,
    items,
    sym,
    grossTotal,
    paidAmount,
    balanceDue,
    resolvedRacks,
    storeName,
    storePhone
  });
  const whatsappBody = waSummaryBlock ? `${rawWaBody}\n${waSummaryBlock}` : rawWaBody;

  // Build itemized table HTML if order is present
  let orderDetailsHtml = "";
  if (order) {
    let itemsRowsHtml = "";
    if (Array.isArray(items) && items.length > 0) {
      items.forEach((it) => {
        const sName = it.service_name || "Service";
        const sType = it.service_type_name ? ` <span style="color:#64748b;font-size:12px;">[${it.service_type_name}]</span>` : "";
        const genderVal = normalizeItemGender(it);
        const colorPat = [it.primary_color, it.secondary_color].filter(Boolean).join("/");
        const patBadge = (it.garment_pattern && it.garment_pattern !== "Solid") ? ` (${it.garment_pattern})` : "";
        const metaParts = [];
        if (it.brand_label) metaParts.push(`<strong>${it.brand_label}</strong>`);
        if (colorPat || patBadge) metaParts.push(`${colorPat}${patBadge}`);
        metaParts.push(`Gender: <strong>${genderVal}</strong>`);
        const itemAddons = parseNotifItemAddons(it);
        const itemAddonLineTotal = Number(Number(it.addon_price || 0).toFixed(2));
        const addonHtml = itemAddons.length > 0
          ? `<div style="font-size:11px;color:#0369a1;margin-top:2px;">Addons: ${itemAddons.map((a) => `${a.name} (${sym}${a.price.toFixed(2)})`).join(", ")}${itemAddonLineTotal > 0 ? ` <strong>(+${sym}${itemAddonLineTotal.toFixed(2)})</strong>` : ""}</div>`
          : "";
        const metaStr = `<div style="font-size:11px;color:#64748b;">${metaParts.join(" &bull; ")}</div>${addonHtml}`;
        const qty = it.service_quntity || 1;
        const price = `${sym}${parseFloat(it.service_type_price || 0).toFixed(2)}`;
        itemsRowsHtml += `
          <tr>
            <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;"><strong>${sName}</strong>${sType}${metaStr}</td>
            <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;text-align:center;">${qty}</td>
            <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:600;">${price}</td>
          </tr>
        `;
      });
    } else {
      itemsRowsHtml = `
        <tr>
          <td colspan="3" style="padding:12px;text-align:center;color:#64748b;font-style:italic;">
            Garments pending store intake inspection & itemization
          </td>
        </tr>
      `;
    }

    const rackBadgeRow = resolvedRacks
      ? `<div><span style="color:#64748b;font-size:12px;">ASSIGNED RACK(S)</span><div style="font-weight:700;font-size:13px;color:#16a34a;">${resolvedRacks}</div></div>`
      : "";
    const pickupBadgeRow = (order.pickup_date && isRoutePickupOrderType(orderType))
      ? `<div><span style="color:#64748b;font-size:12px;">PICK-UP SCHEDULE</span><div style="font-weight:700;font-size:13px;color:#0284c7;">${pickupDateStr}</div></div>`
      : "";

    const showPickupAddrInCard = isRoutePickupOrderType(orderType) && Boolean(pickupMapsUrl);
    const showDeliveryAddrInCard = isRouteDeliveryOrderType(orderType) && Boolean(deliveryMapsUrl);
    let routeAddressCardHtml = "";
    if (showPickupAddrInCard && showDeliveryAddrInCard && pickupAddressStr.toLowerCase() === deliveryAddressStr.toLowerCase()) {
      routeAddressCardHtml = `
        <div style="margin-bottom:12px;padding:10px 12px;background:#ffffff;border:1px solid #e2e8f0;border-radius:6px;font-size:13px;">
          <div style="color:#64748b;font-size:11px;font-weight:700;text-transform:uppercase;margin-bottom:2px;">Customer Pick-up &amp; Delivery Address</div>
          <div style="color:#0f172a;font-weight:600;">${escapeHtmlEmail(deliveryAddressStr)}</div>
          <div style="margin-top:4px;">${formatEmailGoogleMapsLinkHtml(deliveryMapsUrl)}</div>
        </div>`;
    } else {
      if (showPickupAddrInCard) {
        routeAddressCardHtml += `
          <div style="margin-bottom:10px;padding:10px 12px;background:#ffffff;border:1px solid #e2e8f0;border-radius:6px;font-size:13px;">
            <div style="color:#64748b;font-size:11px;font-weight:700;text-transform:uppercase;margin-bottom:2px;">Pick-up Address</div>
            <div style="color:#0f172a;font-weight:600;">${escapeHtmlEmail(pickupAddressStr)}</div>
            <div style="margin-top:4px;">${formatEmailGoogleMapsLinkHtml(pickupMapsUrl)}</div>
          </div>`;
      }
      if (showDeliveryAddrInCard) {
        routeAddressCardHtml += `
          <div style="margin-bottom:10px;padding:10px 12px;background:#ffffff;border:1px solid #e2e8f0;border-radius:6px;font-size:13px;">
            <div style="color:#64748b;font-size:11px;font-weight:700;text-transform:uppercase;margin-bottom:2px;">Delivery Address</div>
            <div style="color:#0f172a;font-weight:600;">${escapeHtmlEmail(deliveryAddressStr)}</div>
            <div style="margin-top:4px;">${formatEmailGoogleMapsLinkHtml(deliveryMapsUrl)}</div>
          </div>`;
      }
    }

    orderDetailsHtml = `
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:16px;margin:18px 0;">
        <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:12px;border-bottom:1px solid #e2e8f0;padding-bottom:10px;">
          <div><span style="color:#64748b;font-size:12px;">ORDER NUMBER</span><div style="font-weight:700;font-size:15px;color:#0f172a;">#${orderCode}</div></div>
          <div><span style="color:#64748b;font-size:12px;">SERVICE TYPE</span><div style="font-weight:600;font-size:13px;color:#0f172a;">${orderType}</div></div>
          ${pickupBadgeRow}
          <div><span style="color:#64748b;font-size:12px;">READY / DELIVERY SCHEDULE</span><div style="font-weight:700;font-size:13px;color:#2563eb;">${readyDateStr}</div></div>
          ${rackBadgeRow}
        </div>
        ${routeAddressCardHtml}
        <table style="width:100%;border-collapse:collapse;font-size:13px;">
          <thead>
            <tr style="background:#eff6ff;color:#1e3a8a;text-align:left;">
              <th style="padding:8px 10px;border-bottom:1px solid #bfdbfe;">Garment / Service</th>
              <th style="padding:8px 10px;border-bottom:1px solid #bfdbfe;text-align:center;">Qty</th>
              <th style="padding:8px 10px;border-bottom:1px solid #bfdbfe;text-align:right;">Price</th>
            </tr>
          </thead>
          <tbody>
            ${itemsRowsHtml}
          </tbody>
        </table>
        <div style="margin-top:14px;padding-top:10px;border-top:1px solid #cbd5e1;text-align:right;font-size:13px;">
          <div style="margin-bottom:4px;">Gross Total: <strong>${grossTotal}</strong></div>
          <div style="margin-bottom:4px;color:#16a34a;">Amount Paid: <strong>${paidAmount}</strong></div>
          <div style="font-size:15px;color:#dc2626;">Balance Due: <strong>${balanceDue}</strong></div>
        </div>
      </div>
    `;
  }

  const htmlBody = `
    <div style="font-family:'Segoe UI',Arial,sans-serif;max-width:620px;margin:0 auto;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;background:#ffffff;color:#1e293b;">
      <div style="background:${badgeColor};color:#ffffff;padding:20px 24px;">
        <div style="font-size:11px;text-transform:uppercase;letter-spacing:1px;opacity:0.9;margin-bottom:4px;">${badgeText}</div>
        <h2 style="margin:0;font-size:20px;font-weight:700;">${headline}</h2>
      </div>
      <div style="padding:24px;">
        ${introHtml}
        ${orderDetailsHtml}
        <div style="margin-top:20px;padding-top:16px;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;">
          <strong style="color:#0f172a;">${storeName}</strong><br>
          ${storeAddress ? `${storeAddress}<br>` : ""}
          ${storePhone ? `Phone: ${storePhone} ` : ""}${storeEmail ? `| Email: ${storeEmail}` : ""}
        </div>
      </div>
    </div>
  `;

  return { subject, htmlBody, smsBody, whatsappBody };
}

/**
 * Main Dispatcher: Checks Notification Settings and sends Email, SMS, WhatsApp (Open-WA), and Push
 * Respects customer's saved communication preference (Print, Email, SMS, Chat, or Not Set)
 * and records full audit entries in tbl_communication_logs.
 */
async function dispatchCustomerNotification({
  eventKey,
  storeId,
  customerId,
  orderId = null,
  extraData = {},
  accessdata = null,
  forceEmail = false,
  forceSms = false,
  forceWhatsapp = false,
  sendAllChannels = false,
  overrideRecipient = null,
  customMessage = null,
  dispatchMode = 'auto',
  triggeredBy = null,
  sourcePage = 'pos',
  skipPreferenceCheck = false
}) {
  try {
    let orderObj = null;
    let itemsList = [];
    let resolvedRackNames = "";

    if (orderId) {
      const cleanOrderId = String(orderId).trim().replace(/'/g, "\\'");
      const ordRows = await DataFind(
        `SELECT * FROM tbl_order WHERE id = '${cleanOrderId}' OR order_id = '${cleanOrderId}' LIMIT 1`
      );
      if (ordRows && ordRows.length > 0) {
        orderObj = ordRows[0];
        if (!storeId) storeId = orderObj.store_id;
        if (!customerId) customerId = orderObj.customer_id;

        if (orderObj.service_list && String(orderObj.service_list).trim() !== "0" && String(orderObj.service_list).trim() !== "") {
          itemsList = await DataFind(
            `SELECT * FROM tbl_cart_servicelist WHERE FIND_IN_SET(id, '${orderObj.service_list}')`
          );
        }

        if (orderObj.rack_ids && String(orderObj.rack_ids).trim() !== "") {
          const cleanRacks = String(orderObj.rack_ids)
            .split(",")
            .map((r) => parseInt(r.trim(), 10))
            .filter((n) => !isNaN(n) && n > 0);
          if (cleanRacks.length > 0) {
            const rackRows = await DataFind(
              `SELECT rack_name FROM tbl_racks WHERE id IN (${cleanRacks.join(",")}) AND delet_flage = 0`
            );
            if (rackRows && rackRows.length > 0) {
              resolvedRackNames = rackRows.map((r) => r.rack_name || r.name).filter(Boolean).join(", ");
            }
          }
        }
      }
    }

    const effectiveStoreId = parseInt(storeId, 10) || 0;
    const settings = await getEffectiveNotificationSettings(effectiveStoreId);
    const eventCfg = settings.events[eventKey] || { email: false, sms: false, whatsapp: false };

    let customerObj = null;
    if (customerId && String(customerId) !== "0") {
      const cleanCustId = String(customerId).trim().replace(/'/g, "\\'");
      const custRows = await DataFind(`SELECT * FROM tbl_customer WHERE id = '${cleanCustId}' LIMIT 1`);
      if (custRows && custRows.length > 0) {
        customerObj = custRows[0];
      }
    }

    const pref = await resolveCustomerCommunicationPreference(customerObj);
    const isManualForce = Boolean(forceEmail || forceSms || forceWhatsapp);
    const bypassPreference = Boolean(isManualForce || skipPreferenceCheck || sendAllChannels);

    let shouldSendEmail = Boolean(sendAllChannels || forceEmail || (settings.email_enabled && eventCfg.email));
    let shouldSendSms = Boolean(sendAllChannels || forceSms || (settings.sms_enabled && eventCfg.sms));
    let shouldSendWhatsapp = Boolean(sendAllChannels || forceWhatsapp || (settings.whatsapp_enabled && eventCfg.whatsapp));
    const shouldSendPush = Boolean(!isManualForce && settings.push_enabled);

    // Apply strict preference check during automated flows
    if (!bypassPreference) {
      if (!customerObj || pref.preferenceCode === 'not_set') {
        const skipReason = !customerObj
          ? 'Customer record missing — auto-messaging skipped'
          : 'Customer has no communication preference set — auto-messaging skipped (Print / manual send only)';
        await recordCommunicationLog({
          storeId: effectiveStoreId,
          orderId: orderObj ? orderObj.id : (orderId || null),
          orderCode: orderObj ? orderObj.order_id : null,
          customerId: customerObj ? customerObj.id : (customerId || null),
          customerName: customerObj ? customerObj.name : 'Unknown Customer',
          preferenceId: pref.preferenceId,
          preferenceCode: pref.preferenceCode,
          eventKey,
          channel: 'none',
          dispatchMode,
          status: 'skipped',
          provider: 'none',
          errorMessage: skipReason,
          triggeredBy,
          sourcePage
        });
        return {
          sentEmail: false,
          sentSms: false,
          sentWhatsapp: false,
          sentPush: false,
          skipped: true,
          preference: pref,
          reason: !customerObj ? 'missing_customer' : 'not_set',
          message: skipReason
        };
      }

      if (pref.preferenceCode === 'print') {
        const skipReason = 'Customer communication preference is Print (paper receipt only)';
        await recordCommunicationLog({
          storeId: effectiveStoreId,
          orderId: orderObj ? orderObj.id : (orderId || null),
          orderCode: orderObj ? orderObj.order_id : null,
          customerId: customerObj ? customerObj.id : (customerId || null),
          customerName: customerObj ? customerObj.name : 'Customer',
          preferenceId: pref.preferenceId,
          preferenceCode: pref.preferenceCode,
          eventKey,
          channel: 'print',
          dispatchMode,
          status: 'skipped',
          provider: 'none',
          errorMessage: skipReason,
          triggeredBy,
          sourcePage
        });
        return {
          sentEmail: false,
          sentSms: false,
          sentWhatsapp: false,
          sentPush: false,
          skipped: true,
          preference: pref,
          reason: 'print_preference',
          message: skipReason
        };
      }

      if (pref.preferenceCode === 'email') {
        shouldSendEmail = Boolean(settings.email_enabled && eventCfg.email);
        shouldSendSms = false;
        shouldSendWhatsapp = false;
        if (!shouldSendEmail) {
          const skipReason = !settings.email_enabled
            ? 'Email delivery is disabled in Notification Settings'
            : `Email is turned off for event '${eventKey}' in Notification Settings`;
          await recordCommunicationLog({
            storeId: effectiveStoreId,
            orderId: orderObj ? orderObj.id : (orderId || null),
            orderCode: orderObj ? orderObj.order_id : null,
            customerId: customerObj ? customerObj.id : (customerId || null),
            customerName: customerObj ? customerObj.name : 'Customer',
            preferenceId: pref.preferenceId,
            preferenceCode: pref.preferenceCode,
            eventKey,
            channel: 'email',
            dispatchMode,
            recipient: customerObj ? customerObj.email : null,
            status: 'skipped',
            provider: 'smtp',
            errorMessage: skipReason,
            triggeredBy,
            sourcePage
          });
          return { sentEmail: false, sentSms: false, sentWhatsapp: false, sentPush: false, skipped: true, preference: pref, reason: 'channel_disabled', message: skipReason };
        }
      } else if (pref.preferenceCode === 'sms') {
        shouldSendSms = Boolean(settings.sms_enabled && eventCfg.sms);
        shouldSendEmail = false;
        shouldSendWhatsapp = false;
        if (!shouldSendSms) {
          const skipReason = !settings.sms_enabled
            ? 'SMS delivery is disabled in Notification Settings'
            : `SMS is turned off for event '${eventKey}' in Notification Settings`;
          await recordCommunicationLog({
            storeId: effectiveStoreId,
            orderId: orderObj ? orderObj.id : (orderId || null),
            orderCode: orderObj ? orderObj.order_id : null,
            customerId: customerObj ? customerObj.id : (customerId || null),
            customerName: customerObj ? customerObj.name : 'Customer',
            preferenceId: pref.preferenceId,
            preferenceCode: pref.preferenceCode,
            eventKey,
            channel: 'sms',
            dispatchMode,
            recipient: customerObj ? customerObj.number : null,
            status: 'skipped',
            provider: 'twilio',
            errorMessage: skipReason,
            triggeredBy,
            sourcePage
          });
          return { sentEmail: false, sentSms: false, sentWhatsapp: false, sentPush: false, skipped: true, preference: pref, reason: 'channel_disabled', message: skipReason };
        }
      } else if (pref.preferenceCode === 'chat') {
        shouldSendWhatsapp = Boolean(settings.whatsapp_enabled && eventCfg.whatsapp);
        shouldSendEmail = false;
        shouldSendSms = false;
        if (!shouldSendWhatsapp) {
          const skipReason = !settings.whatsapp_enabled
            ? 'WhatsApp delivery is disabled in Notification Settings'
            : `WhatsApp is turned off for event '${eventKey}' in Notification Settings`;
          await recordCommunicationLog({
            storeId: effectiveStoreId,
            orderId: orderObj ? orderObj.id : (orderId || null),
            orderCode: orderObj ? orderObj.order_id : null,
            customerId: customerObj ? customerObj.id : (customerId || null),
            customerName: customerObj ? customerObj.name : 'Customer',
            preferenceId: pref.preferenceId,
            preferenceCode: pref.preferenceCode,
            eventKey,
            channel: 'whatsapp',
            dispatchMode,
            recipient: customerObj ? customerObj.number : null,
            status: 'skipped',
            provider: 'openwa',
            errorMessage: skipReason,
            triggeredBy,
            sourcePage
          });
          return { sentEmail: false, sentSms: false, sentWhatsapp: false, sentPush: false, skipped: true, preference: pref, reason: 'channel_disabled', message: skipReason };
        }
      }
    }

    if (!shouldSendEmail && !shouldSendSms && !shouldSendWhatsapp && !shouldSendPush) {
      return { sentEmail: false, sentSms: false, sentWhatsapp: false, sentPush: false, skipped: true, preference: pref };
    }

    const storeRows = effectiveStoreId > 0
      ? await DataFind(`SELECT * FROM tbl_store WHERE id = '${effectiveStoreId}' LIMIT 1`)
      : [];
    const storeObj = storeRows && storeRows.length > 0 ? storeRows[0] : {};

    const masterRows = await DataFind(`SELECT * FROM tbl_master_shop LIMIT 1`);
    const masterObj = masterRows && masterRows.length > 0 ? masterRows[0] : (accessdata?.masterstore || {});

    const { subject, htmlBody, smsBody, whatsappBody } = buildNotificationContent({
      eventKey,
      customer: customerObj,
      store: storeObj,
      master: masterObj,
      order: orderObj,
      items: itemsList,
      extraData,
      templates: settings.templates,
      rackNames: resolvedRackNames
    });

    let sentEmail = false;
    let sentSms = false;
    let sentWhatsapp = false;
    let sentPush = false;
    let emailError = null;
    let smsError = null;
    let whatsappError = null;
    let whatsappMessageId = null;

    const effectiveDispatchMode = isManualForce ? 'manual' : dispatchMode;

    // 1. Send Email if enabled/forced and recipient email is available
    const targetEmail = (overrideRecipient && forceEmail)
      ? String(overrideRecipient).trim()
      : ((customerObj && customerObj.email) ? String(customerObj.email).trim() : "");

    const runEmailDispatch = async () => {
      if (!shouldSendEmail) return;
      if (targetEmail !== "") {
        const smtp = await resolveSmtpConfig(effectiveStoreId);
        if (smtp && smtp.host && smtp.port && smtp.username && smtp.password && smtp.frommail && String(smtp.status) !== "0") {
          try {
            const port = Number(smtp.port) || 465;
            const transporter = nodemailer.createTransport({
              host: smtp.host,
              port: port,
              secure: port === 465,
              auth: {
                user: smtp.username,
                pass: smtp.password
              },
              tls: {
                rejectUnauthorized: false
              }
            });
            const senderName = (storeObj && storeObj.name) ? storeObj.name.replace(/"/g, "'") : ((masterObj && masterObj.name) ? masterObj.name.replace(/"/g, "'") : "Green Process");
            const replyToEmail = (storeObj && storeObj.email) ? storeObj.email : ((masterObj && masterObj.email) ? masterObj.email : smtp.frommail);
            await transporter.sendMail({
              from: `"${senderName}" <${smtp.frommail}>`,
              replyTo: replyToEmail,
              to: targetEmail,
              subject: subject,
              text: smsBody || subject,
              html: htmlBody
            });
            sentEmail = true;
            await recordCommunicationLog({
              storeId: effectiveStoreId,
              orderId: orderObj ? orderObj.id : (orderId || null),
              orderCode: orderObj ? orderObj.order_id : null,
              customerId: customerObj ? customerObj.id : (customerId || null),
              customerName: customerObj ? formatCustomerDisplayName(customerObj) : null,
              preferenceId: pref.preferenceId,
              preferenceCode: pref.preferenceCode,
              eventKey,
              channel: 'email',
              dispatchMode: effectiveDispatchMode,
              recipient: targetEmail,
              subject,
              messagePreview: smsBody || subject,
              status: 'sent',
              provider: 'smtp',
              triggeredBy,
              sourcePage
            });
          } catch (emailErr) {
            emailError = emailErr.message || "Email delivery failed.";
            console.error(`[NotificationService] Email error (${eventKey}):`, emailError);
            await recordCommunicationLog({
              storeId: effectiveStoreId,
              orderId: orderObj ? orderObj.id : (orderId || null),
              orderCode: orderObj ? orderObj.order_id : null,
              customerId: customerObj ? customerObj.id : (customerId || null),
              customerName: customerObj ? formatCustomerDisplayName(customerObj) : null,
              preferenceId: pref.preferenceId,
              preferenceCode: pref.preferenceCode,
              eventKey,
              channel: 'email',
              dispatchMode: effectiveDispatchMode,
              recipient: targetEmail,
              subject,
              status: 'failed',
              provider: 'smtp',
              errorMessage: emailError,
              triggeredBy,
              sourcePage
            });
            if (forceEmail) throw emailErr;
          }
        } else {
          const cfgErr = "SMTP mail server is not configured yet. Please configure Email (SMTP) Settings in Notification Settings first.";
          emailError = cfgErr;
          await recordCommunicationLog({
            storeId: effectiveStoreId,
            orderId: orderObj ? orderObj.id : (orderId || null),
            orderCode: orderObj ? orderObj.order_id : null,
            customerId: customerObj ? customerObj.id : (customerId || null),
            customerName: customerObj ? formatCustomerDisplayName(customerObj) : null,
            preferenceId: pref.preferenceId,
            preferenceCode: pref.preferenceCode,
            eventKey,
            channel: 'email',
            dispatchMode: effectiveDispatchMode,
            recipient: targetEmail,
            subject,
            status: 'failed',
            provider: 'smtp',
            errorMessage: cfgErr,
            triggeredBy,
            sourcePage
          });
          if (forceEmail) throw new Error(cfgErr);
        }
      } else {
        const missErr = "Customer email address is missing or empty.";
        emailError = missErr;
        await recordCommunicationLog({
          storeId: effectiveStoreId,
          orderId: orderObj ? orderObj.id : (orderId || null),
          orderCode: orderObj ? orderObj.order_id : null,
          customerId: customerObj ? customerObj.id : (customerId || null),
          customerName: customerObj ? formatCustomerDisplayName(customerObj) : null,
          preferenceId: pref.preferenceId,
          preferenceCode: pref.preferenceCode,
          eventKey,
          channel: 'email',
          dispatchMode: effectiveDispatchMode,
          status: 'failed',
          provider: 'smtp',
          errorMessage: missErr,
          triggeredBy,
          sourcePage
        });
        if (forceEmail) throw new Error(missErr);
      }
    };

    // 2. Send SMS if enabled/forced and recipient phone is available
    const targetPhone = (overrideRecipient && (forceSms || forceWhatsapp))
      ? String(overrideRecipient).trim()
      : ((customerObj && customerObj.number) ? String(customerObj.number).trim() : "");

    const runSmsDispatch = async () => {
      if (!shouldSendSms) return;
      if (targetPhone !== "") {
        const twilioCfg = await resolveTwilioConfig(storeObj, masterObj);
        const formattedTo = formatE164Phone(targetPhone);
        if (twilioCfg.isConfigured && formattedTo) {
          try {
            const clientSms = require("twilio")(twilioCfg.sid, twilioCfg.token);
            const twilioRes = await clientSms.messages.create({
              body: smsBody,
              from: twilioCfg.fromPhone,
              to: formattedTo
            });
            sentSms = true;
            await recordCommunicationLog({
              storeId: effectiveStoreId,
              orderId: orderObj ? orderObj.id : (orderId || null),
              orderCode: orderObj ? orderObj.order_id : null,
              customerId: customerObj ? customerObj.id : (customerId || null),
              customerName: customerObj ? formatCustomerDisplayName(customerObj) : null,
              preferenceId: pref.preferenceId,
              preferenceCode: pref.preferenceCode,
              eventKey,
              channel: 'sms',
              dispatchMode: effectiveDispatchMode,
              recipient: formattedTo,
              messagePreview: smsBody,
              status: 'sent',
              provider: 'twilio',
              providerMessageId: (twilioRes && twilioRes.sid) || null,
              triggeredBy,
              sourcePage
            });
          } catch (twilioErr) {
            smsError = twilioErr.message || "Twilio SMS delivery failed.";
            console.error(`[NotificationService] Twilio error (${eventKey}):`, smsError);
            await recordCommunicationLog({
              storeId: effectiveStoreId,
              orderId: orderObj ? orderObj.id : (orderId || null),
              orderCode: orderObj ? orderObj.order_id : null,
              customerId: customerObj ? customerObj.id : (customerId || null),
              customerName: customerObj ? formatCustomerDisplayName(customerObj) : null,
              preferenceId: pref.preferenceId,
              preferenceCode: pref.preferenceCode,
              eventKey,
              channel: 'sms',
              dispatchMode: effectiveDispatchMode,
              recipient: targetPhone,
              messagePreview: smsBody,
              status: 'failed',
              provider: 'twilio',
              errorMessage: smsError,
              triggeredBy,
              sourcePage
            });
            if (forceSms) throw twilioErr;
          }
        } else {
          const cfgErr = !formattedTo ? "Invalid recipient phone number format." : "Twilio SMS is not configured yet. Please configure Twilio Settings first.";
          smsError = cfgErr;
          await recordCommunicationLog({
            storeId: effectiveStoreId,
            orderId: orderObj ? orderObj.id : (orderId || null),
            orderCode: orderObj ? orderObj.order_id : null,
            customerId: customerObj ? customerObj.id : (customerId || null),
            customerName: customerObj ? formatCustomerDisplayName(customerObj) : null,
            preferenceId: pref.preferenceId,
            preferenceCode: pref.preferenceCode,
            eventKey,
            channel: 'sms',
            dispatchMode: effectiveDispatchMode,
            recipient: targetPhone,
            messagePreview: smsBody,
            status: 'failed',
            provider: 'twilio',
            errorMessage: cfgErr,
            triggeredBy,
            sourcePage
          });
          if (forceSms) throw new Error(cfgErr);
        }
      } else {
        const missErr = "Customer phone number is missing or empty.";
        smsError = missErr;
        await recordCommunicationLog({
          storeId: effectiveStoreId,
          orderId: orderObj ? orderObj.id : (orderId || null),
          orderCode: orderObj ? orderObj.order_id : null,
          customerId: customerObj ? customerObj.id : (customerId || null),
          customerName: customerObj ? formatCustomerDisplayName(customerObj) : null,
          preferenceId: pref.preferenceId,
          preferenceCode: pref.preferenceCode,
          eventKey,
          channel: 'sms',
          dispatchMode: effectiveDispatchMode,
          status: 'failed',
          provider: 'twilio',
          errorMessage: missErr,
          triggeredBy,
          sourcePage
        });
        if (forceSms) throw new Error(missErr);
      }
    };

    // 3. Send WhatsApp via Open-WA if enabled/forced and recipient phone is available
    const targetWaPhone = (overrideRecipient && forceWhatsapp)
      ? String(overrideRecipient).trim()
      : ((customerObj && customerObj.number) ? String(customerObj.number).trim() : "");

    const runWhatsappDispatch = async () => {
      if (!shouldSendWhatsapp) return;
      if (targetWaPhone !== "") {
        const waText = (customMessage && String(customMessage).trim() !== "")
          ? String(customMessage).trim()
          : (extraData && extraData.whatsappText ? String(extraData.whatsappText).trim() : whatsappBody);

        const waRes = await sendOpenWaTextMessage({
          storeId: effectiveStoreId,
          storeObj,
          masterObj,
          recipientPhone: targetWaPhone,
          text: waText
        });

        if (waRes && waRes.success) {
          sentWhatsapp = true;
          whatsappMessageId = waRes.messageId || null;
          await recordCommunicationLog({
            storeId: effectiveStoreId,
            orderId: orderObj ? orderObj.id : (orderId || null),
            orderCode: orderObj ? orderObj.order_id : null,
            customerId: customerObj ? customerObj.id : (customerId || null),
            customerName: customerObj ? formatCustomerDisplayName(customerObj) : null,
            preferenceId: pref.preferenceId,
            preferenceCode: pref.preferenceCode,
            eventKey,
            channel: 'whatsapp',
            dispatchMode: effectiveDispatchMode,
            recipient: targetWaPhone,
            messagePreview: waText,
            status: 'sent',
            provider: 'openwa',
            providerMessageId: waRes.messageId || null,
            triggeredBy,
            sourcePage
          });
        } else {
          whatsappError = (waRes && waRes.message) || "Open-WA dispatch failed.";
          if (waRes && !waRes.notConfigured && !waRes.paused) {
            console.warn(`[NotificationService] Open-WA notice (${eventKey}):`, whatsappError);
          }
          await recordCommunicationLog({
            storeId: effectiveStoreId,
            orderId: orderObj ? orderObj.id : (orderId || null),
            orderCode: orderObj ? orderObj.order_id : null,
            customerId: customerObj ? customerObj.id : (customerId || null),
            customerName: customerObj ? formatCustomerDisplayName(customerObj) : null,
            preferenceId: pref.preferenceId,
            preferenceCode: pref.preferenceCode,
            eventKey,
            channel: 'whatsapp',
            dispatchMode: effectiveDispatchMode,
            recipient: targetWaPhone,
            messagePreview: waText,
            status: 'failed',
            provider: 'openwa',
            errorMessage: whatsappError,
            triggeredBy,
            sourcePage
          });
          if (forceWhatsapp) {
            throw new Error(whatsappError);
          }
        }
      } else {
        const missErr = "Customer phone number is missing or empty.";
        whatsappError = missErr;
        await recordCommunicationLog({
          storeId: effectiveStoreId,
          orderId: orderObj ? orderObj.id : (orderId || null),
          orderCode: orderObj ? orderObj.order_id : null,
          customerId: customerObj ? customerObj.id : (customerId || null),
          customerName: customerObj ? formatCustomerDisplayName(customerObj) : null,
          preferenceId: pref.preferenceId,
          preferenceCode: pref.preferenceCode,
          eventKey,
          channel: 'whatsapp',
          dispatchMode: effectiveDispatchMode,
          status: 'failed',
          provider: 'openwa',
          errorMessage: missErr,
          triggeredBy,
          sourcePage
        });
        if (forceWhatsapp) throw new Error(missErr);
      }
    };

    if (sendAllChannels && !isManualForce) {
      await Promise.allSettled([runEmailDispatch(), runSmsDispatch(), runWhatsappDispatch()]);
    } else {
      await runEmailDispatch();
      await runSmsDispatch();
      await runWhatsappDispatch();
    }

    // 4. Send Push Notification via OneSignal if enabled
    if (shouldSendPush) {
      const onesignalAppId = (storeObj && storeObj.onesignal_app_id)
        ? storeObj.onesignal_app_id
        : (masterObj && masterObj.onesignal_app_id ? masterObj.onesignal_app_id : "");
      if (onesignalAppId) {
        try {
          const pushMsg = {
            app_id: onesignalAppId,
            contents: { en: smsBody },
            headings: { en: storeObj.name || masterObj.app_name || "Green Process" },
            included_segments: ["Subscribed Users"],
            filters: [
              { field: "tag", key: "subscription_user_Type", relation: "=", value: "master" },
              { operator: "AND" },
              { field: "tag", key: "Login_ID", relation: "=", value: "1" }
            ]
          };
          sendNotification(pushMsg);
          sentPush = true;
        } catch (pushErr) {
          console.error(`[NotificationService] Push error (${eventKey}):`, pushErr.message);
        }
      }
    }

    return {
      sentEmail,
      sentSms,
      sentWhatsapp,
      sentPush,
      emailError,
      smsError,
      whatsappMessageId,
      whatsappError,
      preference: pref,
      customerName: customerObj ? formatCustomerDisplayName(customerObj) : null,
      orderId: orderObj ? orderObj.id : (orderId || null),
      orderCode: orderObj ? orderObj.order_id : null
    };
  } catch (err) {
    console.error(`[NotificationService] Error dispatching ${eventKey}:`, err);
    return { sentEmail: false, sentSms: false, sentWhatsapp: false, sentPush: false, error: err.message };
  }
}

/**
 * Live Test Notification Sender (from Notification Settings UI)
 */
async function sendTestNotification({ storeId = 0, channel = "email", recipient = "" }) {
  const cleanRecipient = String(recipient || "").trim();
  if (!cleanRecipient) {
    return { success: false, message: "Please enter a valid recipient email or phone number." };
  }

  const effectiveStoreId = parseInt(storeId, 10) || 0;
  const storeRows = effectiveStoreId > 0
    ? await DataFind(`SELECT * FROM tbl_store WHERE id = '${effectiveStoreId}' LIMIT 1`)
    : [];
  const storeObj = storeRows && storeRows.length > 0 ? storeRows[0] : {};
  const masterRows = await DataFind(`SELECT * FROM tbl_master_shop LIMIT 1`);
  const masterObj = masterRows && masterRows.length > 0 ? masterRows[0] : {};
  const storeName = storeObj.name || masterObj.app_name || "Green Process";

  if (channel === "email") {
    const smtp = await resolveSmtpConfig(effectiveStoreId);
    if (!smtp || !smtp.host || !smtp.username || !smtp.password || !smtp.frommail) {
      return {
        success: false,
        message: "SMTP mail server is not configured yet. Please configure Email (SMTP) Settings in Notification Settings first."
      };
    }

    try {
      const port = Number(smtp.port) || 465;
      const transporter = nodemailer.createTransport({
        host: smtp.host,
        port: port,
        secure: port === 465,
        auth: {
          user: smtp.username,
          pass: smtp.password
        },
        tls: {
          rejectUnauthorized: false
        }
      });

      const senderName = storeName ? storeName.replace(/"/g, "'") : "Green Process";
      await transporter.sendMail({
        from: `"${senderName}" <${smtp.frommail}>`,
        replyTo: smtp.frommail,
        to: cleanRecipient,
        subject: `[Test] ${storeName} Notification System Verification`,
        text: `This is a test notification verifying that the ${storeName} email notification system is functioning properly.`,
        html: `
          <div style="font-family:'Segoe UI',Arial,sans-serif;max-width:560px;margin:0 auto;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;background:#ffffff;">
            <div style="background:#2563eb;color:#ffffff;padding:18px 24px;">
              <h3 style="margin:0;">${storeName} — Test Email Successful!</h3>
            </div>
            <div style="padding:24px;color:#1e293b;font-size:14px;line-height:1.6;">
              <p>Your outgoing SMTP notification channel is active and properly configured.</p>
              <p style="margin-bottom:0;color:#64748b;font-size:12px;">Sent at: ${new Date().toLocaleString()}</p>
            </div>
          </div>
        `
      });

      return { success: true, message: `Test email sent successfully to ${cleanRecipient}!` };
    } catch (err) {
      return { success: false, message: `SMTP Error: ${err.message}` };
    }
  } else if (channel === "sms") {
    const twilioCfg = await resolveTwilioConfig(storeObj, masterObj);
    if (!twilioCfg.isConfigured) {
      return {
        success: false,
        message: "Twilio SMS credentials (SID, Auth Token, Phone Number) are not configured in Store / Master Settings."
      };
    }

    const formattedRecipient = formatE164Phone(cleanRecipient);
    if (!formattedRecipient) {
      return { success: false, message: "Please enter a valid recipient phone number." };
    }

    try {
      const clientSms = require("twilio")(twilioCfg.sid, twilioCfg.token);
      const msgResult = await clientSms.messages.create({
        body: `[${storeName}] Test SMS successful! Your automated customer SMS notifications are active.`,
        from: twilioCfg.fromPhone,
        to: formattedRecipient
      });
      return {
        success: true,
        sid: msgResult.sid,
        status: msgResult.status,
        to: formattedRecipient,
        from: twilioCfg.fromPhone,
        message: `Test SMS dispatched successfully to ${formattedRecipient}! (Twilio SID: ${msgResult.sid})`
      };
    } catch (err) {
      return { success: false, message: `Twilio SMS Error: ${err.message}` };
    }
  } else if (channel === "whatsapp") {
    const waCfg = await resolveOpenWaConfig(storeObj, masterObj);
    if (!waCfg.baseUrl || !waCfg.apiKey || !waCfg.sessionId) {
      return {
        success: false,
        message: "Open-WA Gateway (Base URL, API Key, Session Name/ID) is not configured yet."
      };
    }

    const res = await sendOpenWaTextMessage({
      storeId: effectiveStoreId,
      storeObj,
      masterObj,
      recipientPhone: cleanRecipient,
      text: `✅ *${storeName}* — Test WhatsApp Message Successful!\nYour automated Open-WA customer notifications are connected and active.\n⏰ Sent: ${new Date().toLocaleString()}`
    });

    if (res && res.success) {
      return {
        success: true,
        messageId: res.messageId,
        chatId: res.chatId,
        message: `Test WhatsApp sent via Open-WA session '${res.sessionName}' to ${res.chatId}!`
      };
    }
    return {
      success: false,
      sessionNotReady: Boolean(res?.sessionNotReady),
      sessionStatus: res?.sessionStatus || null,
      message: (res && res.message) || "Failed to send test WhatsApp message via Open-WA."
    };
  }

  return { success: false, message: "Unsupported test channel." };
}

/**
 * Format structured WhatsApp Invoice Receipt message
 */
function formatWhatsAppInvoiceMessage({ order, items, customer, store, master, rackNames = "" }) {
  const sym = (master && master.currency_symbol) ? master.currency_symbol : "$";
  const storeName = (store && store.name) ? store.name : ((master && master.app_name) ? master.app_name : "Green Process");
  const storePhone = (store && store.mobile_number) ? store.mobile_number : "";
  const custName = formatCustomerDisplayName(customer);

  const orderCode = order ? (order.order_id || order.id) : "";
  const grossTotal = order ? `${sym}${parseFloat(order.gross_total || 0).toFixed(2)}` : `${sym}0.00`;
  const paidAmount = order ? `${sym}${parseFloat(order.paid_amount || 0).toFixed(2)}` : `${sym}0.00`;
  const balanceDue = order ? `${sym}${parseFloat(order.balance_amount || 0).toFixed(2)}` : `${sym}0.00`;
  const readyDateStr = order ? formatDateTimeReadable(order.ready_date || order.delivery_date) : "TBD";
  const orderDateStr = order ? formatDateTimeReadable(order.order_date, true) : "Today";

  let totalPieces = 0;
  let itemsLines = [];

  if (Array.isArray(items) && items.length > 0) {
    items.forEach((it) => {
      const sName = it.service_name || "Service";
      const genderVal = normalizeItemGender(it);
      const addons = parseNotifItemAddons(it);
      const itemAddonTotal = Number(Number(it.addon_price || 0).toFixed(2));
      const addonTag = addons.length > 0
        ? ` [Addons: ${addons.map((a) => a.name).join(", ")}${itemAddonTotal > 0 ? ` (+${sym}${itemAddonTotal.toFixed(2)})` : ""}]`
        : "";
      const qty = parseFloat(it.service_quntity || 1) || 1;
      const pcs = parseInt(it.no_of_items || 1, 10) || 1;
      const totalPcsLine = qty * pcs;
      totalPieces += totalPcsLine;
      const pcsBadge = pcs > 1 ? ` (${pcs} Pcs)` : "";
      const unitPrice = parseFloat(it.service_type_price || it.service_price || 0) || 0;
      const price = unitPrice * qty;
      itemsLines.push(`• ${sName} [Gender: ${genderVal}]${addonTag}${pcsBadge} x ${qty} = ${sym}${price.toFixed(2)}`);
    });
  }

  let lines = [
    `*${storeName}*`,
    `🧾 *INVOICE RECEIPT*`,
    `--------------------------------`,
    `Hello *${custName}*, here is your order receipt:`,
    ``,
    `📋 *Order #:* #${orderCode}`,
    `📅 *Order Date:* ${orderDateStr}`,
    `⏰ *Target Ready:* ${readyDateStr}`,
    `👕 *Total Pieces:* ${totalPieces > 0 ? totalPieces + " Pcs" : "1 Pc"}`
  ];

  if (rackNames && String(rackNames).trim() !== "") {
    lines.push(`📍 *Storage Rack:* ${rackNames}`);
  }

  const orderTypeForWa = order && order.order_type ? order.order_type : "";
  if (isRoutePickupOrderType(orderTypeForWa) || isRouteDeliveryOrderType(orderTypeForWa)) {
    const routeAddr =
      (order && order.delivery_address && String(order.delivery_address).trim()) ||
      (order && order.pickup_address && String(order.pickup_address).trim()) ||
      [customer?.address, customer?.city, customer?.state, customer?.zipcode].filter(Boolean).join(", ");
    const routeMapsUrl = buildGoogleMapsDirectionsUrl(routeAddr);
    if (routeAddr && routeMapsUrl) {
      lines.push(`📍 *Customer Address:* ${routeAddr}`);
      lines.push(`🗺️ *Directions:* ${routeMapsUrl}`);
    }
  }

  if (itemsLines.length > 0) {
    lines.push(``);
    lines.push(`*ITEMIZED SERVICES:*`);
    lines = lines.concat(itemsLines);
  }

  lines.push(`--------------------------------`);
  lines.push(`💰 *Gross Total:* ${grossTotal}`);
  lines.push(`💳 *Paid Amount:* ${paidAmount}`);
  lines.push(`❗ *Balance Due:* *${balanceDue}*`);
  lines.push(`--------------------------------`);

  if (storePhone) {
    lines.push(`📞 Questions? Call us at ${storePhone}`);
  }
  lines.push(`Thank you for choosing ${storeName}!`);

  return lines.join("\n");
}

function formatWhatsAppNumber(phone, defaultCountryCode = "1") {
  const jid = formatOpenWaChatId(phone, defaultCountryCode);
  if (jid && jid.includes("@")) {
    return jid.split("@")[0];
  }
  if (!phone) return "";
  const digits = String(phone).replace(/\D/g, "");
  if (!digits) return "";
  const cleanCC = String(defaultCountryCode || "1").replace(/\D/g, "") || "1";
  if (digits.length === 10) return `${cleanCC}${digits}`;
  return digits;
}

/**
 * Control Open-WA session lifecycle (start | stop | logout | create) from Settings UI
 */
async function controlOpenWaSession({ storeId = 0, action = "start", baseUrl, apiKey, sessionId } = {}) {
  const resolved = await resolveOpenWaConfig(storeId);
  const cfg = {
    baseUrl: (baseUrl !== undefined && String(baseUrl).trim() !== "") ? String(baseUrl).trim().replace(/\/+$/, "") : resolved.baseUrl,
    apiKey: (apiKey !== undefined && String(apiKey).trim() !== "") ? String(apiKey).trim() : resolved.apiKey,
    sessionId: (sessionId !== undefined && String(sessionId).trim() !== "") ? String(sessionId).trim() : resolved.sessionId,
    defaultCountryCode: resolved.defaultCountryCode,
    status: "1"
  };

  if (!cfg.baseUrl || !cfg.apiKey || !cfg.sessionId) {
    return { success: false, message: "Open-WA Base URL, API Key, and Session Name/ID are required." };
  }

  openWaSessionUuidCache.clear();
  const cleanAction = String(action || "start").toLowerCase().trim();

  if (cleanAction === "create") {
    return await getOpenWaSessionStatusAndQr({
      storeId,
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      sessionId: cfg.sessionId,
      autoStart: true,
      createIfMissing: true
    });
  }

  let session = await resolveOpenWaSession(cfg, true);
  if (!session || !session.id) {
    if (cleanAction === "start") {
      return await getOpenWaSessionStatusAndQr({
        storeId,
        baseUrl: cfg.baseUrl,
        apiKey: cfg.apiKey,
        sessionId: cfg.sessionId,
        autoStart: true,
        createIfMissing: true
      });
    }
    return { success: false, message: `Session '${cfg.sessionId}' not found on Open-WA server.` };
  }

  if (cleanAction === "start") {
    if (!session.engineLoaded) {
      await openWaRequest(cfg, `/api/sessions/${encodeURIComponent(session.id)}/start`, {
        method: "POST",
        timeoutMs: 15000
      });
    }
  } else if (cleanAction === "stop") {
    await openWaRequest(cfg, `/api/sessions/${encodeURIComponent(session.id)}/stop`, {
      method: "POST",
      timeoutMs: 12000
    });
  } else if (cleanAction === "logout") {
    await openWaRequest(cfg, `/api/sessions/${encodeURIComponent(session.id)}/logout`, {
      method: "POST",
      timeoutMs: 12000
    });
  } else if (cleanAction === "restart") {
    try {
      await openWaRequest(cfg, `/api/sessions/${encodeURIComponent(session.id)}/stop`, {
        method: "POST",
        timeoutMs: 10000
      });
    } catch (_) {
      // ignore if already stopped
    }
    await openWaRequest(cfg, `/api/sessions/${encodeURIComponent(session.id)}/start`, {
      method: "POST",
      timeoutMs: 15000
    });
  } else {
    return { success: false, message: `Unsupported Open-WA session action '${cleanAction}'.` };
  }

  return await getOpenWaSessionStatusAndQr({
    storeId,
    baseUrl: cfg.baseUrl,
    apiKey: cfg.apiKey,
    sessionId: session.id,
    autoStart: false,
    createIfMissing: false
  });
}

function delayMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchOpenWaQrSafe(cfg, session) {
  if (!session || !session.id) return null;
  const st = String(session.status || "").toLowerCase();
  if (!["qr_ready", "initializing", "authenticating"].includes(st)) return null;
  try {
    const qrRes = await openWaRequest(cfg, `/api/sessions/${encodeURIComponent(session.id)}/qr`, { timeoutMs: 8000 });
    return (qrRes && qrRes.qrCode) ? qrRes.qrCode : null;
  } catch (_) {
    return null;
  }
}

/**
 * Persist a newly connected (status === "ready") Open-WA session to tbl_store or tbl_master_shop,
 * ensure WhatsApp channel is enabled, clean up any replaced app-managed session, and flush cache.
 */
async function activateConnectedOpenWaSender({ storeId = 0, session, fallbackPhone = "", countryCode = "", serverCfg = null } = {}) {
  await ensureOpenWaSenderColumns();
  await ensureSettingsTable();

  const cleanStoreId = parseInt(storeId, 10) || 0;
  const promiseConn = conn.promise();
  const newSessionName = String((session && (session.name || session.id)) || "").trim();
  const actualPhone = String((session && session.phone) || fallbackPhone || "").replace(/\D/g, "").slice(0, 20);
  const actualPushName = String((session && session.pushName) || "").trim().slice(0, 120);
  const cleanCC = countryCode ? (String(countryCode).replace(/\D/g, "").slice(0, 5) || "") : "";

  if (!newSessionName) {
    throw new Error("Cannot activate Open-WA sender: missing session identifier.");
  }

  let prevSessionId = "";
  if (cleanStoreId > 0) {
    const [rows] = await promiseConn.query("SELECT openwa_session_id FROM tbl_store WHERE id = ? LIMIT 1", [cleanStoreId]);
    prevSessionId = (rows && rows[0] && rows[0].openwa_session_id) ? String(rows[0].openwa_session_id).trim() : "";

    const setParts = [
      "openwa_session_id = ?",
      "openwa_sender_phone = ?",
      "openwa_sender_name = ?",
      "openwa_status = 1",
    ];
    const params = [newSessionName, actualPhone || null, actualPushName || null];
    if (cleanCC) {
      setParts.push("openwa_country_code = ?");
      params.push(cleanCC);
    }
    params.push(cleanStoreId);
    await promiseConn.query(`UPDATE tbl_store SET ${setParts.join(", ")} WHERE id = ?`, params);
  } else {
    const [rows] = await promiseConn.query("SELECT openwa_session_id FROM tbl_master_shop WHERE id = 1 LIMIT 1");
    prevSessionId = (rows && rows[0] && rows[0].openwa_session_id) ? String(rows[0].openwa_session_id).trim() : "";

    const setParts = [
      "openwa_session_id = ?",
      "openwa_sender_phone = ?",
      "openwa_sender_name = ?",
      "openwa_status = 1",
    ];
    const params = [newSessionName, actualPhone || null, actualPushName || null];
    if (cleanCC) {
      setParts.push("openwa_country_code = ?");
      params.push(cleanCC);
    }
    await promiseConn.query(`UPDATE tbl_master_shop SET ${setParts.join(", ")} WHERE id = 1`, params);
  }

  // Ensure whatsapp_enabled = 1 in tbl_notification_settings for this scope without clobbering existing rules
  const [existingNotifRows] = await promiseConn.query(
    "SELECT id, whatsapp_enabled FROM tbl_notification_settings WHERE store_id = ? LIMIT 1",
    [cleanStoreId]
  );
  if (existingNotifRows && existingNotifRows.length > 0) {
    if (Number(existingNotifRows[0].whatsapp_enabled) !== 1) {
      await promiseConn.query(
        "UPDATE tbl_notification_settings SET whatsapp_enabled = 1 WHERE id = ?",
        [existingNotifRows[0].id]
      );
    }
  } else {
    const eff = await getEffectiveNotificationSettings(cleanStoreId);
    if (!eff.whatsapp_enabled) {
      await promiseConn.query(
        `INSERT INTO tbl_notification_settings (store_id, email_enabled, sms_enabled, whatsapp_enabled, push_enabled, events_config, templates_config)
         VALUES (?, ?, ?, 1, ?, ?, ?)
         ON DUPLICATE KEY UPDATE whatsapp_enabled = 1`,
        [
          cleanStoreId,
          eff.email_enabled ? 1 : 0,
          eff.sms_enabled ? 1 : 0,
          eff.push_enabled ? 1 : 0,
          JSON.stringify(eff.events || {}),
          JSON.stringify(eff.templates || {}),
        ]
      );
    }
  }

  openWaSessionUuidCache.clear();

  // Best-effort cleanup of replaced app-managed session on Open-WA server
  if (
    serverCfg &&
    serverCfg.baseUrl &&
    serverCfg.apiKey &&
    prevSessionId &&
    prevSessionId.toLowerCase() !== newSessionName.toLowerCase() &&
    isAppManagedSessionName(prevSessionId, cleanStoreId)
  ) {
    try {
      const oldSess = await resolveOpenWaSession({ ...serverCfg, sessionId: prevSessionId }, true);
      if (oldSess && oldSess.id && String(oldSess.id) !== String(session.id)) {
        try {
          await openWaRequest(serverCfg, `/api/sessions/${encodeURIComponent(oldSess.id)}/logout`, {
            method: "POST",
            timeoutMs: 8000,
          });
        } catch (_) {}
        try {
          await openWaRequest(serverCfg, `/api/sessions/${encodeURIComponent(oldSess.id)}`, {
            method: "DELETE",
            timeoutMs: 8000,
          });
        } catch (_) {}
      }
    } catch (_) {
      // Non-fatal cleanup error
    }
  }

  return {
    sessionId: newSessionName,
    senderPhone: actualPhone,
    senderName: actualPushName,
  };
}

/**
 * Resolve Open-WA API server config while ensuring non-master users can never override server URL or API key.
 */
async function resolveEffectiveOpenWaServerCfg({ storeId = 0, baseUrl, apiKey, countryCode, isMaster = false } = {}) {
  const cleanStoreId = parseInt(storeId, 10) || 0;
  const resolved = await resolveOpenWaConfig(cleanStoreId);
  const allowOverride = Boolean(isMaster);
  const effBase = (allowOverride && baseUrl !== undefined && String(baseUrl).trim() !== "")
    ? String(baseUrl).trim().replace(/\/+$/, "")
    : resolved.baseUrl;
  const effKey = (allowOverride && apiKey !== undefined && String(apiKey).trim() !== "")
    ? String(apiKey).trim()
    : resolved.apiKey;
  const effCC = (countryCode !== undefined && String(countryCode).trim() !== "")
    ? (String(countryCode).replace(/\D/g, "").slice(0, 5) || resolved.defaultCountryCode)
    : resolved.defaultCountryCode;

  return {
    resolved,
    cfg: {
      baseUrl: effBase,
      apiKey: effKey,
      defaultCountryCode: effCC,
      status: "1",
    },
  };
}

/**
 * Create/start an Open-WA session for the user's own WhatsApp number and return live QR code (or activate immediately if already ready)
 */
async function connectOwnWhatsAppSender({ storeId = 0, senderPhone = "", countryCode = "", baseUrl, apiKey, isMaster = false } = {}) {
  await ensureOpenWaSenderColumns();
  const cleanStoreId = parseInt(storeId, 10) || 0;
  const { cfg } = await resolveEffectiveOpenWaServerCfg({ storeId: cleanStoreId, baseUrl, apiKey, countryCode, isMaster });

  if (!cfg.baseUrl || !cfg.apiKey) {
    return {
      success: false,
      message: isMaster
        ? "Please configure the Open-WA Server Base URL and API Key in Advanced Server Settings first."
        : "Open-WA API Server is not configured yet by the Master Admin. Please contact your system administrator.",
    };
  }

  const phoneDigits = normalizeSenderPhoneDigits(senderPhone, cfg.defaultCountryCode);
  if (!phoneDigits) {
    return {
      success: false,
      message: "Please enter a valid WhatsApp phone number including country code (8 to 15 digits).",
    };
  }

  const managedName = buildManagedOpenWaSessionName(cleanStoreId, phoneDigits);
  openWaSessionUuidCache.clear();

  const allSessions = await listOpenWaSessions(cfg);
  let session = allSessions.find(
    (s) => String(s.name || "").toLowerCase() === managedName.toLowerCase()
  ) || null;

  if (!session) {
    session = await openWaRequest(cfg, "/api/sessions", {
      method: "POST",
      body: {
        name: managedName,
        config: {
          maxReconnectAttempts: 10,
          reconnectBaseDelay: 5000,
        },
      },
      timeoutMs: 12000,
    });
  }

  if (!session || !session.id) {
    return { success: false, message: "Open-WA server did not return a valid session ID." };
  }

  const initialStatus = String(session.status || "").toLowerCase();
  if (initialStatus !== "ready" && (!session.engineLoaded || ["created", "disconnected", "failed"].includes(initialStatus))) {
    await openWaRequest(cfg, `/api/sessions/${encodeURIComponent(session.id)}/start`, {
      method: "POST",
      timeoutMs: 15000,
    });
  }

  // Brief retry loop (max ~2.1s) so QR image is immediately available on first modal render whenever possible
  let qrCode = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    session = await resolveOpenWaSession({ ...cfg, sessionId: session.id }, true);
    const st = String(session?.status || "").toLowerCase();
    if (st === "ready") {
      break;
    }
    qrCode = await fetchOpenWaQrSafe(cfg, session);
    if (qrCode) {
      break;
    }
    if (attempt < 3) {
      await delayMs(700);
    }
  }

  const finalStatus = String(session?.status || "").toLowerCase();
  if (finalStatus === "ready") {
    const activated = await activateConnectedOpenWaSender({
      storeId: cleanStoreId,
      session,
      fallbackPhone: phoneDigits,
      countryCode: cfg.defaultCountryCode,
      serverCfg: cfg,
    });
    const actualDigits = String(activated.senderPhone || "").replace(/\D/g, "");
    return {
      success: true,
      connected: true,
      activated: true,
      session,
      sessionName: activated.sessionId,
      targetPhone: phoneDigits,
      senderPhone: activated.senderPhone,
      senderName: activated.senderName,
      phoneMismatch: Boolean(actualDigits && phoneDigits && actualDigits !== phoneDigits),
      qrCode: null,
      message: `WhatsApp +${activated.senderPhone || phoneDigits} is connected and active for outgoing messages.`,
    };
  }

  return {
    success: true,
    connected: false,
    activated: false,
    session,
    sessionName: session?.name || managedName,
    targetPhone: phoneDigits,
    qrCode,
    message: qrCode
      ? "QR code is ready. Scan it from WhatsApp → Linked Devices on your phone."
      : "WhatsApp session is initializing. Generating QR code...",
  };
}

/**
 * Poll a pending Open-WA session and auto-activate it into tbl_store / tbl_master_shop as soon as status === "ready".
 */
async function pollAndActivateOpenWaSender({ storeId = 0, sessionId = "", expectedPhone = "", countryCode = "", baseUrl, apiKey, isMaster = false } = {}) {
  await ensureOpenWaSenderColumns();
  const cleanStoreId = parseInt(storeId, 10) || 0;
  const { resolved, cfg } = await resolveEffectiveOpenWaServerCfg({ storeId: cleanStoreId, baseUrl, apiKey, countryCode, isMaster });

  if (!cfg.baseUrl || !cfg.apiKey) {
    return { success: false, message: "Open-WA API Server is not configured." };
  }

  const targetSession = String(sessionId || resolved.ownSessionId || resolved.sessionId || "").trim();
  if (!targetSession) {
    return { success: false, message: "No WhatsApp session specified." };
  }

  // Pre-flight ownership guard for non-master store users BEFORE any outbound Open-WA call
  if (!isMaster && cleanStoreId > 0) {
    const targetLower = targetSession.toLowerCase();
    const ownLower = String(resolved.ownSessionId || "").toLowerCase();
    const inheritedLower = String(resolved.sessionId || "").toLowerCase();
    const isTargetUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetSession);
    if (isAppManagedSessionName(targetSession) && !isAppManagedSessionName(targetSession, cleanStoreId)) {
      return {
        success: false,
        forbidden: true,
        message: "You are not authorized to access another store's Open-WA session.",
      };
    }
    const allowedName =
      isAppManagedSessionName(targetSession, cleanStoreId) ||
      (ownLower && targetLower === ownLower) ||
      (inheritedLower && targetLower === inheritedLower);
    if (!isTargetUuid && !allowedName) {
      return {
        success: false,
        forbidden: true,
        message: "You are not authorized to access this Open-WA session.",
      };
    }
  }

  // Verify live session from Open-WA
  const session = await resolveOpenWaSession({ ...cfg, sessionId: targetSession }, true);
  if (!session || !session.id) {
    return {
      success: true,
      connected: false,
      activated: false,
      session: null,
      qrCode: null,
      message: `Session '${targetSession}' was not found on the Open-WA server.`,
    };
  }

  // Post-resolution ownership check for non-master store users (covers UUID lookups too)
  let isOwnedStoreSession = true;
  if (!isMaster && cleanStoreId > 0) {
    const sessNameLower = String(session.name || "").toLowerCase();
    const ownSessLower = String(resolved.ownSessionId || "").toLowerCase();
    const inheritedSessLower = String(resolved.sessionId || "").toLowerCase();
    isOwnedStoreSession =
      isAppManagedSessionName(session.name, cleanStoreId) ||
      Boolean(ownSessLower && (sessNameLower === ownSessLower || String(session.id || "").toLowerCase() === ownSessLower));
    const isInheritedReadOnly = Boolean(!ownSessLower && inheritedSessLower && (sessNameLower === inheritedSessLower || String(session.id || "").toLowerCase() === inheritedSessLower));
    if (!isOwnedStoreSession && !isInheritedReadOnly) {
      return {
        success: false,
        forbidden: true,
        message: "You are not authorized to access this Open-WA session.",
      };
    }
  }

  const st = String(session.status || "").toLowerCase();
  if (st === "ready") {
    const expectedDigits = expectedPhone ? normalizeSenderPhoneDigits(expectedPhone, cfg.defaultCountryCode) : "";
    const shouldActivate =
      isOwnedStoreSession && (
        String(resolved.ownSessionId || "").toLowerCase() !== String(session.name || "").toLowerCase() ||
        String(resolved.ownSenderPhone || "") !== String(session.phone || expectedDigits || "") ||
        String(resolved.ownSenderName || "") !== String(session.pushName || "")
      );

    let activatedInfo = {
      sessionId: session.name || session.id,
      senderPhone: String(session.phone || expectedDigits || "").replace(/\D/g, ""),
      senderName: String(session.pushName || "").trim(),
    };

    if (shouldActivate || (isOwnedStoreSession && !resolved.ownSessionId)) {
      activatedInfo = await activateConnectedOpenWaSender({
        storeId: cleanStoreId,
        session,
        fallbackPhone: expectedDigits,
        countryCode: cfg.defaultCountryCode,
        serverCfg: cfg,
      });
    }

    const actualDigits = String(activatedInfo.senderPhone || "").replace(/\D/g, "");
    return {
      success: true,
      connected: true,
      activated: Boolean(isOwnedStoreSession),
      session,
      sessionName: activatedInfo.sessionId,
      senderPhone: activatedInfo.senderPhone,
      senderName: activatedInfo.senderName,
      phoneMismatch: Boolean(actualDigits && expectedDigits && actualDigits !== expectedDigits),
      qrCode: null,
      message: isOwnedStoreSession
        ? `WhatsApp +${activatedInfo.senderPhone || expectedDigits} connected and saved as the active outgoing sender.`
        : `Inherited Global Default WhatsApp (+${activatedInfo.senderPhone || ""}) is connected.`,
    };
  }

  const qrCode = await fetchOpenWaQrSafe(cfg, session);
  return {
    success: true,
    connected: false,
    activated: false,
    session,
    sessionName: session.name || targetSession,
    qrCode,
  };
}

/**
 * Request an 8-character phone pairing code from Open-WA as an alternative to scanning QR
 */
async function requestOpenWaPairingCode({ storeId = 0, sessionId = "", senderPhone = "", countryCode = "", baseUrl, apiKey, isMaster = false } = {}) {
  await ensureOpenWaSenderColumns();
  const cleanStoreId = parseInt(storeId, 10) || 0;
  const { resolved, cfg } = await resolveEffectiveOpenWaServerCfg({ storeId: cleanStoreId, baseUrl, apiKey, countryCode, isMaster });

  if (!cfg.baseUrl || !cfg.apiKey) {
    return { success: false, message: "Open-WA API Server is not configured." };
  }

  const phoneDigits = normalizeSenderPhoneDigits(senderPhone, cfg.defaultCountryCode);
  if (!phoneDigits) {
    return { success: false, message: "Enter a valid WhatsApp number with country code (8-15 digits) to generate a pairing code." };
  }

  const targetSession = String(sessionId || buildManagedOpenWaSessionName(cleanStoreId, phoneDigits)).trim();

  if (!isMaster && cleanStoreId > 0) {
    const targetLower = targetSession.toLowerCase();
    const ownLower = String(resolved.ownSessionId || "").toLowerCase();
    const isTargetUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetSession);
    if (
      (isAppManagedSessionName(targetSession) && !isAppManagedSessionName(targetSession, cleanStoreId)) ||
      (!isTargetUuid && !isAppManagedSessionName(targetSession, cleanStoreId) && !(ownLower && targetLower === ownLower))
    ) {
      return { success: false, forbidden: true, message: "You are not authorized to pair this Open-WA session." };
    }
  }

  let session = await resolveOpenWaSession({ ...cfg, sessionId: targetSession }, true);
  if (!session || !session.id) {
    return { success: false, message: "Session not initialized yet. Click Connect via QR Code first." };
  }

  if (!isMaster && cleanStoreId > 0) {
    const sessNameLower = String(session.name || "").toLowerCase();
    const ownSessLower = String(resolved.ownSessionId || "").toLowerCase();
    const isOwned =
      isAppManagedSessionName(session.name, cleanStoreId) ||
      (ownSessLower && (sessNameLower === ownSessLower || String(session.id || "").toLowerCase() === ownSessLower));
    if (!isOwned) {
      return { success: false, forbidden: true, message: "You are not authorized to pair this Open-WA session." };
    }
  }

  if (!session.engineLoaded) {
    await openWaRequest(cfg, `/api/sessions/${encodeURIComponent(session.id)}/start`, {
      method: "POST",
      timeoutMs: 15000,
    });
    await delayMs(800);
  }

  const resp = await openWaRequest(cfg, `/api/sessions/${encodeURIComponent(session.id)}/pairing-code`, {
    method: "POST",
    body: { phoneNumber: phoneDigits },
    timeoutMs: 15000,
  });

  const code = (resp && (resp.pairingCode || resp.code)) ? String(resp.pairingCode || resp.code).trim() : "";
  if (!code) {
    return { success: false, message: (resp && resp.message) || "Open-WA server did not return a pairing code. Please use QR Code scan instead." };
  }

  return {
    success: true,
    pairingCode: code,
    phoneNumber: phoneDigits,
    sessionName: session.name,
    message: "Enter this code on your phone in WhatsApp → Linked Devices → Link with phone number.",
  };
}

/**
 * Disconnect / unlink the store's (or master's) own WhatsApp number from Open-WA and clear DB sender override.
 */
async function disconnectOwnWhatsAppSender({ storeId = 0, deleteSession = true, baseUrl, apiKey, isMaster = false } = {}) {
  await ensureOpenWaSenderColumns();
  const cleanStoreId = parseInt(storeId, 10) || 0;
  const { cfg } = await resolveEffectiveOpenWaServerCfg({ storeId: cleanStoreId, baseUrl, apiKey, isMaster });
  const promiseConn = conn.promise();

  let ownSessionId = "";
  let ownSenderPhone = "";
  if (cleanStoreId > 0) {
    const [rows] = await promiseConn.query(
      "SELECT openwa_session_id, openwa_sender_phone FROM tbl_store WHERE id = ? LIMIT 1",
      [cleanStoreId]
    );
    if (rows && rows[0]) {
      ownSessionId = String(rows[0].openwa_session_id || "").trim();
      ownSenderPhone = String(rows[0].openwa_sender_phone || "").trim();
    }
    if (!ownSessionId && !ownSenderPhone) {
      return {
        success: false,
        message: "This store does not have a custom WhatsApp number linked (it is inheriting the Global Default).",
      };
    }
  } else {
    const [rows] = await promiseConn.query(
      "SELECT openwa_session_id, openwa_sender_phone FROM tbl_master_shop WHERE id = 1 LIMIT 1"
    );
    if (rows && rows[0]) {
      ownSessionId = String(rows[0].openwa_session_id || "").trim();
      ownSenderPhone = String(rows[0].openwa_sender_phone || "").trim();
    }
  }

  let deletedFromServer = false;
  if (ownSessionId && cfg.baseUrl && cfg.apiKey) {
    try {
      const session = await resolveOpenWaSession({ ...cfg, sessionId: ownSessionId }, true);
      if (session && session.id) {
        try {
          await openWaRequest(cfg, `/api/sessions/${encodeURIComponent(session.id)}/logout`, {
            method: "POST",
            timeoutMs: 12000,
          });
        } catch (_) {
          // Ignore if already disconnected
        }
        if (deleteSession && isAppManagedSessionName(session.name, cleanStoreId)) {
          try {
            await openWaRequest(cfg, `/api/sessions/${encodeURIComponent(session.id)}`, {
              method: "DELETE",
              timeoutMs: 10000,
            });
            deletedFromServer = true;
          } catch (_) {
            // Non-fatal delete error
          }
        }
      }
    } catch (_) {
      // Proceed to clear local DB binding even if Open-WA server is temporarily unreachable
    }
  }

  if (cleanStoreId > 0) {
    await promiseConn.query(
      "UPDATE tbl_store SET openwa_session_id = '', openwa_sender_phone = NULL, openwa_sender_name = NULL WHERE id = ?",
      [cleanStoreId]
    );
  } else {
    await promiseConn.query(
      "UPDATE tbl_master_shop SET openwa_session_id = '', openwa_sender_phone = NULL, openwa_sender_name = NULL WHERE id = 1"
    );
  }

  openWaSessionUuidCache.clear();

  return {
    success: true,
    disconnected: true,
    deletedFromServer,
    message: cleanStoreId > 0
      ? "Store WhatsApp number disconnected. This store will now inherit the Global Default sender (or you can link a new number)."
      : "Global WhatsApp sender disconnected. You can link a new WhatsApp number at any time.",
  };
}

/**
 * Format structured WhatsApp Pick-up Request Acceptance confirmation message
 */
function formatWhatsAppPickupAcceptedMessage({ order, customer, store, master }) {
  const storeName = (store && store.name) ? store.name : ((master && master.app_name) ? master.app_name : "Green Process");
  const storePhone = (store && store.mobile_number) ? store.mobile_number : "";
  const custName = formatCustomerDisplayName(customer);
  const orderCode = order ? (order.order_id || order.id) : "";
  const orderType = order && order.order_type ? order.order_type : "Pick-up & Delivery";
  const pickupDateStr = formatOrderPickupDisplay(order, "Scheduled");
  const readyDateStr = order && (order.ready_date || order.delivery_date) ? formatDateTimeReadable(order.ready_date || order.delivery_date) : "TBD";
  const pickupAddress = (order && order.pickup_address && String(order.pickup_address).trim())
    ? String(order.pickup_address).trim()
    : [customer?.address, customer?.city, customer?.state, customer?.zipcode].filter(Boolean).join(", ");

  const lines = [
    `*${storeName}*`,
    `✅ *PICK-UP REQUEST ACCEPTED*`,
    `--------------------------------`,
    `Hello *${custName}*,`,
    `Your clothes pick-up request *#${orderCode}* has been accepted and scheduled into our route!`,
    ``,
    `📋 *Order #:* #${orderCode}`,
    `🚚 *Service Type:* ${orderType}`,
    `📅 *Confirmed Pick-up:* ${pickupDateStr}`,
  ];

  if (pickupAddress) {
    lines.push(`📍 *Pick-up Address:* ${pickupAddress}`);
    const pickupMapsUrl = buildGoogleMapsDirectionsUrl(pickupAddress);
    if (pickupMapsUrl) {
      lines.push(`🗺️ *Directions:* ${pickupMapsUrl}`);
    }
  }
  lines.push(`⏰ *Est. Ready Target:* ${readyDateStr}`);

  if (order && order.note && String(order.note).trim() !== "") {
    lines.push(`📝 *Note:* ${String(order.note).trim()}`);
  }

  lines.push(`--------------------------------`);
  lines.push(`Our driver will collect your garments at the scheduled time. Itemized pricing will update once inspected at the store.`);
  if (storePhone) {
    lines.push(`📞 Questions? Call us at ${storePhone}`);
  }
  lines.push(`Thank you for choosing ${storeName}!`);

  return lines.join("\n");
}

/**
 * Build a WhatsApp click-to-chat URL using api.whatsapp.com/send directly.
 * Note: wa.me's 302 redirect corrupts UTF-8 emojis into U+FFFD () in the redirected text param;
 * api.whatsapp.com/send preserves full UTF-8 emojis for WhatsApp Web, Desktop, and Mobile.
 */
function buildWhatsAppSendUrl(waNumber, message) {
  const cleanNum = String(waNumber || "").replace(/\D/g, "");
  if (!cleanNum) return "";
  return `https://api.whatsapp.com/send?phone=${cleanNum}&text=${encodeURIComponent(String(message || ""))}`;
}

function escapeHtmlEmail(str) {
  return String(str === null || str === undefined ? "" : str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Build an official Google Maps Directions link pointing to the customer's address.
 * Omits `origin` so Google Maps automatically navigates from the driver's / recipient's current GPS location.
 */
function buildGoogleMapsDirectionsUrl(address, { origin = "" } = {}) {
  const cleanDest = String(address || "").trim();
  if (!cleanDest || /^(n\/a|none|null|undefined|on file|no address provided|-|—)$/i.test(cleanDest)) {
    return "";
  }
  let url = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(cleanDest)}`;
  const cleanOrigin = String(origin || "").trim();
  if (cleanOrigin) {
    url += `&origin=${encodeURIComponent(cleanOrigin)}`;
  }
  return url;
}

/**
 * Render an inline clickable Google Maps Directions anchor for HTML emails.
 */
function formatEmailGoogleMapsLinkHtml(mapsUrl, label = "Get Directions (Google Maps)") {
  if (!mapsUrl) return "";
  return `<a href="${escapeHtmlEmail(mapsUrl)}" target="_blank" rel="noopener" style="color:#0284c7;font-weight:600;text-decoration:underline;">&#x1F5FA;&#xFE0F; ${escapeHtmlEmail(label)}</a>`;
}

/**
 * Strip empty "Directions:" / "Map:" placeholders when a customer has no address on file.
 */
function stripEmptyMapsLines(text) {
  if (!text) return "";
  return String(text)
    .replace(/(^|\r?\n)[^\r\n]*?\b(?:Directions|Google Maps|Map)\*?\s*:\*?\s*(?=\r?\n|$)/gi, "")
    .replace(/\s*\b(?:Directions|Map):\s+(?=(?:Call|Balance)\b)/gi, " ")
    .replace(/\s*\b(?:Directions|Map):\s*(?=\.|$)/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Convert raw Google Maps Directions URLs in plain email text into clean clickable HTML links.
 */
function linkifyGoogleMapsUrlsForEmailHtml(rawText) {
  const urlRegex = /https:\/\/www\.google\.com\/maps\/dir\/\?[^\s<"]+/g;
  const parts = [];
  let lastIndex = 0;
  let match;
  const src = String(rawText || "");
  while ((match = urlRegex.exec(src)) !== null) {
    if (match.index > lastIndex) {
      parts.push(escapeHtmlEmail(src.slice(lastIndex, match.index)).replace(/\r?\n/g, "<br>"));
    }
    parts.push(formatEmailGoogleMapsLinkHtml(match[0]));
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < src.length) {
    parts.push(escapeHtmlEmail(src.slice(lastIndex)).replace(/\r?\n/g, "<br>"));
  }
  return parts.join("");
}

/**
 * Format structured WhatsApp alert sent via Open-WA API to the store's WhatsApp number
 * when a customer submits a new pick-up request.
 */
function formatStorePickupRequestWhatsAppMessage({
  orderCode = "",
  orderType = "Pick-up • Delivery",
  pickupDate = null,
  readyDate = null,
  pickupAddress = "",
  note = "",
  customer = null,
  store = null,
  master = null,
}) {
  const storeName = (store && store.name)
    ? String(store.name).trim()
    : ((master && master.app_name) ? String(master.app_name).trim() : "Green Process");
  const custName = formatCustomerDisplayName(customer);
  const custPhone = customer && customer.number ? String(customer.number).trim() : "N/A";
  const pickupDateStr = pickupDate ? formatDateTimeReadable(pickupDate) : "Scheduled";
  const readyDateStr = readyDate ? formatDateTimeReadable(readyDate) : "TBD";
  const cleanAddress = String(pickupAddress || "").trim();
  const cleanNote = String(note || "").trim();

  const lines = [
    `🚚 *NEW PICK-UP REQUEST RECEIVED*`,
    `*${storeName}*`,
    `--------------------------------`,
    `📋 *Request #:* #${orderCode}`,
    `👤 *Customer:* ${custName}`,
    `📞 *Customer Phone:* ${custPhone}`,
    `🏷️ *Service Type:* ${orderType}`,
    `📅 *Requested Pick-up:* ${pickupDateStr}`,
  ];

  if (cleanAddress) {
    lines.push(`📍 *Pick-up Address:* ${cleanAddress}`);
    const pickupMapsUrl = buildGoogleMapsDirectionsUrl(cleanAddress);
    if (pickupMapsUrl) {
      lines.push(`🗺️ *Directions:* ${pickupMapsUrl}`);
    }
  }
  lines.push(`⏰ *Est. Ready Target:* ${readyDateStr}`);
  if (cleanNote) {
    lines.push(`📝 *Customer Note:* ${cleanNote}`);
  }
  lines.push(`--------------------------------`);
  lines.push(`Please review and accept this request in *Pick-up Requests*.`);

  return lines.join("\n");
}

/**
 * Build HTML email body sent to the store's email address when a customer submits a new pick-up request.
 */
function buildStorePickupRequestEmailHtml({
  storeName,
  orderCode,
  orderType,
  pickupDateStr,
  readyDateStr,
  pickupAddress,
  note,
  custName,
  custPhone,
  custEmail,
}) {
  const rows = [
    ["Request #", `#${orderCode}`],
    ["Customer", custName],
    ["Customer Phone", custPhone || "N/A"],
    ["Customer Email", custEmail || "N/A"],
    ["Service Type", orderType || "Pick-up • Delivery"],
    ["Requested Pick-up", pickupDateStr || "Scheduled"],
    ["Pick-up Address", pickupAddress || "N/A"],
    ["Est. Ready Target", readyDateStr || "TBD"],
  ];
  if (note) {
    rows.push(["Customer Note", note]);
  }

  const pickupMapsUrl = buildGoogleMapsDirectionsUrl(pickupAddress);
  const rowsHtml = rows
    .map(([label, val]) => {
      const valueHtml =
        label === "Pick-up Address" && pickupMapsUrl
          ? `<div>${escapeHtmlEmail(val)}</div><div style="margin-top:6px;"><a href="${escapeHtmlEmail(pickupMapsUrl)}" target="_blank" rel="noopener" style="display:inline-block;background:#026002;color:#ffffff;padding:6px 12px;border-radius:6px;text-decoration:none;font-size:12px;font-weight:600;">&#x1F5FA;&#xFE0F; Get Directions (Google Maps) &rarr;</a></div>`
          : escapeHtmlEmail(val);
      return `
        <tr>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;color:#475569;font-weight:600;width:38%;vertical-align:top;">${escapeHtmlEmail(label)}</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;color:#0f172a;vertical-align:top;">${valueHtml}</td>
        </tr>`;
    })
    .join("");

  return `
    <div style="font-family:Arial,Helvetica,sans-serif;background:#f8fafc;padding:24px;">
      <div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
        <div style="background:#026002;color:#ffffff;padding:20px 24px;">
          <div style="font-size:12px;letter-spacing:0.06em;text-transform:uppercase;opacity:0.9;">${escapeHtmlEmail(storeName)}</div>
          <h2 style="margin:6px 0 0;font-size:20px;line-height:1.3;">New Pick-up Request #${escapeHtmlEmail(orderCode)}</h2>
        </div>
        <div style="padding:20px 24px;">
          <p style="margin:0 0 16px;color:#334155;font-size:14px;line-height:1.6;">
            A customer has submitted a new pick-up request through the portal. Please review and accept it from <strong>Pick-up Requests</strong>.
          </p>
          <table style="width:100%;border-collapse:collapse;font-size:14px;border:1px solid #e2e8f0;border-radius:8px;">
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
        <div style="background:#f1f5f9;padding:14px 24px;color:#64748b;font-size:12px;text-align:center;">
          Automated store alert from ${escapeHtmlEmail(storeName)}
        </div>
      </div>
    </div>`;
}

/**
 * Dispatches operational alerts to the store when a customer submits a new pick-up request:
 * 1) Open-WA WhatsApp text message to `tbl_store.whatsapp_number` (when configured)
 * 2) Email notification via SMTP to `tbl_store.store_email` (when configured)
 */
async function notifyStoreOfNewPickupRequest({
  storeId = 0,
  storeObj = null,
  masterObj = null,
  customer = null,
  orderId = null,
  orderCode = "",
  orderType = "Pick-up • Delivery",
  pickupDate = null,
  readyDate = null,
  pickupAddress = "",
  note = "",
}) {
  await ensureStoreWhatsappColumn();

  const effectiveStoreId = Number(storeId || (storeObj && storeObj.id) || 0) || 0;
  let fullStore = storeObj;
  if (effectiveStoreId > 0 && (!fullStore || fullStore.whatsapp_number === undefined || fullStore.openwa_base_url === undefined)) {
    const sRows = await DataFind(`SELECT * FROM tbl_store WHERE id = ${effectiveStoreId} LIMIT 1`);
    if (sRows && sRows.length > 0) {
      fullStore = sRows[0];
    }
  }

  let master = masterObj;
  if (!master) {
    const mRows = await DataFind("SELECT * FROM tbl_master_shop WHERE id = 1 LIMIT 1");
    master = (mRows && mRows.length > 0) ? mRows[0] : {};
  }

  const storeName = (fullStore && fullStore.name)
    ? String(fullStore.name).trim()
    : ((master && master.app_name) ? String(master.app_name).trim() : "Green Process");
  const cleanOrderCode = String(orderCode || orderId || "").trim();
  const custName = formatCustomerDisplayName(customer);
  const custPhone = customer && customer.number ? String(customer.number).trim() : "";
  const custEmail = customer && customer.email ? String(customer.email).trim() : "";
  const pickupDateStr = pickupDate ? formatDateTimeReadable(pickupDate) : "Scheduled";
  const readyDateStr = readyDate ? formatDateTimeReadable(readyDate) : "TBD";
  const cleanAddress = String(pickupAddress || "").trim();
  const cleanNote = String(note || "").trim();

  const waText = formatStorePickupRequestWhatsAppMessage({
    orderCode: cleanOrderCode,
    orderType,
    pickupDate,
    readyDate,
    pickupAddress: cleanAddress,
    note: cleanNote,
    customer,
    store: fullStore,
    master,
  });

  const emailSubject = `New Pick-up Request #${cleanOrderCode} - ${custName}`;
  const emailHtml = buildStorePickupRequestEmailHtml({
    storeName,
    orderCode: cleanOrderCode,
    orderType,
    pickupDateStr,
    readyDateStr,
    pickupAddress: cleanAddress,
    note: cleanNote,
    custName,
    custPhone,
    custEmail,
  });

  const result = {
    whatsappSent: false,
    whatsappSkipped: false,
    whatsappError: null,
    whatsappMessageId: null,
    emailSent: false,
    emailSkipped: false,
    emailError: null,
  };

  // 1. Store WhatsApp alert via Open-WA API (if optional store whatsapp_number is set)
  const sendWaTask = async () => {
    const storeWaNumber = fullStore && fullStore.whatsapp_number ? String(fullStore.whatsapp_number).trim() : "";
    if (!storeWaNumber) {
      result.whatsappSkipped = true;
      return;
    }

    try {
      const waRes = await sendOpenWaTextMessage({
        storeId: effectiveStoreId,
        storeObj: fullStore,
        masterObj: master,
        recipientPhone: storeWaNumber,
        text: waText,
      });

      if (waRes && waRes.success) {
        result.whatsappSent = true;
        result.whatsappMessageId = waRes.messageId || null;
        await recordCommunicationLog({
          storeId: effectiveStoreId,
          orderId,
          orderCode: cleanOrderCode,
          customerId: customer ? customer.id : null,
          customerName: custName,
          eventKey: "store_pickup_request_alert",
          channel: "whatsapp",
          dispatchMode: "auto",
          recipient: storeWaNumber,
          subject: emailSubject,
          messagePreview: waText,
          status: "sent",
          provider: "openwa",
          providerMessageId: waRes.messageId || null,
          triggeredBy: "Customer Portal",
          sourcePage: "customer_portal",
        });
      } else {
        result.whatsappError = (waRes && waRes.message) || "Open-WA failed to send store WhatsApp alert.";
        await recordCommunicationLog({
          storeId: effectiveStoreId,
          orderId,
          orderCode: cleanOrderCode,
          customerId: customer ? customer.id : null,
          customerName: custName,
          eventKey: "store_pickup_request_alert",
          channel: "whatsapp",
          dispatchMode: "auto",
          recipient: storeWaNumber,
          subject: emailSubject,
          messagePreview: waText,
          status: "failed",
          provider: "openwa",
          errorMessage: result.whatsappError,
          triggeredBy: "Customer Portal",
          sourcePage: "customer_portal",
        });
      }
    } catch (waErr) {
      result.whatsappError = waErr.message || "Unexpected error sending store WhatsApp alert.";
      console.error("[NotificationService] Store pickup WhatsApp alert error:", result.whatsappError);
      await recordCommunicationLog({
        storeId: effectiveStoreId,
        orderId,
        orderCode: cleanOrderCode,
        customerId: customer ? customer.id : null,
        customerName: custName,
        eventKey: "store_pickup_request_alert",
        channel: "whatsapp",
        dispatchMode: "auto",
        recipient: storeWaNumber,
        subject: emailSubject,
        status: "failed",
        provider: "openwa",
        errorMessage: result.whatsappError,
        triggeredBy: "Customer Portal",
        sourcePage: "customer_portal",
      });
    }
  };

  // 2. Store Email alert via SMTP (to tbl_store.store_email)
  const sendEmailTask = async () => {
    const storeEmail = fullStore && fullStore.store_email ? String(fullStore.store_email).trim() : "";
    if (!storeEmail) {
      result.emailSkipped = true;
      return;
    }

    const smtp = await resolveSmtpConfig(effectiveStoreId);
    if (!smtp || !smtp.host || !smtp.port || !smtp.username || !smtp.password || !smtp.frommail || String(smtp.status) === "0") {
      result.emailError = (smtp && String(smtp.status) === "0")
        ? "SMTP mail server is currently paused in Notification Settings."
        : "SMTP mail server is not configured.";
      await recordCommunicationLog({
        storeId: effectiveStoreId,
        orderId,
        orderCode: cleanOrderCode,
        customerId: customer ? customer.id : null,
        customerName: custName,
        eventKey: "store_pickup_request_alert",
        channel: "email",
        dispatchMode: "auto",
        recipient: storeEmail,
        subject: emailSubject,
        status: "failed",
        provider: "smtp",
        errorMessage: result.emailError,
        triggeredBy: "Customer Portal",
        sourcePage: "customer_portal",
      });
      return;
    }

    try {
      const port = Number(smtp.port) || 465;
      const transporter = nodemailer.createTransport({
        host: smtp.host,
        port,
        secure: port === 465,
        connectionTimeout: 8000,
        greetingTimeout: 8000,
        socketTimeout: 10000,
        auth: {
          user: smtp.username,
          pass: smtp.password,
        },
        tls: {
          rejectUnauthorized: false,
        },
      });
      const senderName = storeName.replace(/"/g, "'");
      await transporter.sendMail({
        from: `"${senderName}" <${smtp.frommail}>`,
        replyTo: custEmail || smtp.frommail,
        to: storeEmail,
        subject: emailSubject,
        text: waText,
        html: emailHtml,
      });
      result.emailSent = true;
      await recordCommunicationLog({
        storeId: effectiveStoreId,
        orderId,
        orderCode: cleanOrderCode,
        customerId: customer ? customer.id : null,
        customerName: custName,
        eventKey: "store_pickup_request_alert",
        channel: "email",
        dispatchMode: "auto",
        recipient: storeEmail,
        subject: emailSubject,
        messagePreview: waText,
        status: "sent",
        provider: "smtp",
        triggeredBy: "Customer Portal",
        sourcePage: "customer_portal",
      });
    } catch (emailErr) {
      result.emailError = emailErr.message || "Failed to send store pickup request email.";
      console.error("[NotificationService] Store pickup email alert error:", result.emailError);
      await recordCommunicationLog({
        storeId: effectiveStoreId,
        orderId,
        orderCode: cleanOrderCode,
        customerId: customer ? customer.id : null,
        customerName: custName,
        eventKey: "store_pickup_request_alert",
        channel: "email",
        dispatchMode: "auto",
        recipient: storeEmail,
        subject: emailSubject,
        status: "failed",
        provider: "smtp",
        errorMessage: result.emailError,
        triggeredBy: "Customer Portal",
        sourcePage: "customer_portal",
      });
    }
  };

  await Promise.allSettled([sendWaTask(), sendEmailTask()]);
  return result;
}

/**
 * Format structured WhatsApp Delivery Request Confirmation message (for Open-WA & api.whatsapp.com/send fallback)
 */
function formatWhatsAppDeliveryAcceptedMessage({ order, deliveryRequest = null, customer, store, master }) {
  const storeName = (store && store.name) ? store.name : ((master && master.app_name) ? master.app_name : "Green Process");
  const storePhone = (store && store.mobile_number) ? store.mobile_number : "";
  const sym = (master && master.currency_symbol) ? master.currency_symbol : "$";
  const custName = formatCustomerDisplayName(customer);
  const orderCode = (order && (order.order_id || order.id)) || (deliveryRequest && deliveryRequest.order_code) || "";
  const orderType = (order && order.order_type) ? order.order_type : "Route • Route";
  const deliveryDateStr = formatOrderDeliveryDisplay(
    order && order.delivery_time_window
      ? order
      : {
          delivery_date: (deliveryRequest && deliveryRequest.confirmed_date) || (order && order.delivery_date),
          delivery_time_window: (deliveryRequest && deliveryRequest.confirmed_time_window) || (order && order.delivery_time_window),
        },
    "Scheduled"
  );
  const deliveryAddress =
    (deliveryRequest && deliveryRequest.delivery_address && String(deliveryRequest.delivery_address).trim()) ||
    (order && order.delivery_address && String(order.delivery_address).trim()) ||
    [customer?.address, customer?.city, customer?.state, customer?.zipcode].filter(Boolean).join(", ");
  const balanceNum = order ? parseFloat(order.balance_amount || 0) : 0;
  const balanceStr = `${sym}${balanceNum.toFixed(2)}`;
  const adminNote = (deliveryRequest && deliveryRequest.admin_note) ? String(deliveryRequest.admin_note).trim() : "";

  const lines = [
    `*${storeName}*`,
    `✅ *DELIVERY REQUEST CONFIRMED*`,
    `--------------------------------`,
    `Hello *${custName}*,`,
    `Your route delivery request for Order *#${orderCode}* has been confirmed and scheduled into our delivery route!`,
    ``,
    `📋 *Order #:* #${orderCode}`,
    `🚚 *Service Type:* ${orderType}`,
    `📅 *Confirmed Delivery:* ${deliveryDateStr}`,
  ];

  if (deliveryAddress) {
    lines.push(`📍 *Delivery Address:* ${deliveryAddress}`);
    const deliveryMapsUrl = buildGoogleMapsDirectionsUrl(deliveryAddress);
    if (deliveryMapsUrl) {
      lines.push(`🗺️ *Directions:* ${deliveryMapsUrl}`);
    }
  }
  lines.push(`💰 *Balance Due:* ${balanceStr}`);
  if (adminNote) {
    lines.push(`📝 *Driver / Store Note:* ${adminNote}`);
  }

  lines.push(`--------------------------------`);
  lines.push(`Our driver will deliver your clean garments during the confirmed time window.`);
  if (storePhone) {
    lines.push(`📞 Questions? Call us at ${storePhone}`);
  }
  lines.push(`Thank you for choosing ${storeName}!`);

  return lines.join("\n");
}

/**
 * Format structured WhatsApp alert sent via Open-WA API to the store's WhatsApp number
 * when a customer submits (or updates) a delivery request for an existing order.
 */
function formatStoreDeliveryRequestWhatsAppMessage({
  orderCode = "",
  orderType = "Route • Route",
  deliveryDisplay = "",
  deliveryAddress = "",
  balanceDue = "",
  note = "",
  isUpdate = false,
  customer = null,
  store = null,
  master = null,
}) {
  const storeName = (store && store.name)
    ? String(store.name).trim()
    : ((master && master.app_name) ? String(master.app_name).trim() : "Green Process");
  const custName = formatCustomerDisplayName(customer);
  const custPhone = customer && customer.number ? String(customer.number).trim() : "N/A";
  const cleanAddress = String(deliveryAddress || "").trim();
  const cleanNote = String(note || "").trim();
  const headerLine = isUpdate
    ? `🔄 *DELIVERY REQUEST UPDATED*`
    : `📦 *NEW DELIVERY REQUEST RECEIVED*`;

  const lines = [
    headerLine,
    `*${storeName}*`,
    `--------------------------------`,
    `📋 *Order #:* #${orderCode}`,
    `👤 *Customer:* ${custName}`,
    `📞 *Customer Phone:* ${custPhone}`,
    `🏷️ *Service Type:* ${orderType}`,
    `📅 *Requested Delivery:* ${deliveryDisplay || "Scheduled"}`,
  ];

  if (cleanAddress) {
    lines.push(`📍 *Delivery Address:* ${cleanAddress}`);
    const deliveryMapsUrl = buildGoogleMapsDirectionsUrl(cleanAddress);
    if (deliveryMapsUrl) {
      lines.push(`🗺️ *Directions:* ${deliveryMapsUrl}`);
    }
  }
  if (balanceDue) {
    lines.push(`💰 *Balance Due:* ${balanceDue}`);
  }
  if (cleanNote) {
    lines.push(`📝 *Customer Note:* ${cleanNote}`);
  }
  lines.push(`--------------------------------`);
  lines.push(`Please review and confirm this delivery in *Delivery Requests*.`);

  return lines.join("\n");
}

/**
 * Build HTML email body sent to the store's email address when a customer submits/updates a delivery request.
 */
function buildStoreDeliveryRequestEmailHtml({
  storeName,
  orderCode,
  orderType,
  deliveryDisplay,
  deliveryAddress,
  balanceDue,
  note,
  isUpdate = false,
  custName,
  custPhone,
  custEmail,
}) {
  const rows = [
    ["Order #", `#${orderCode}`],
    ["Customer", custName],
    ["Customer Phone", custPhone || "N/A"],
    ["Customer Email", custEmail || "N/A"],
    ["Service Type", orderType || "Route • Route"],
    ["Requested Delivery", deliveryDisplay || "Scheduled"],
    ["Delivery Address", deliveryAddress || "N/A"],
  ];
  if (balanceDue) {
    rows.push(["Balance Due", balanceDue]);
  }
  if (note) {
    rows.push(["Customer Note", note]);
  }

  const deliveryMapsUrl = buildGoogleMapsDirectionsUrl(deliveryAddress);
  const rowsHtml = rows
    .map(([label, val]) => {
      const valueHtml =
        label === "Delivery Address" && deliveryMapsUrl
          ? `<div>${escapeHtmlEmail(val)}</div><div style="margin-top:6px;"><a href="${escapeHtmlEmail(deliveryMapsUrl)}" target="_blank" rel="noopener" style="display:inline-block;background:#026002;color:#ffffff;padding:6px 12px;border-radius:6px;text-decoration:none;font-size:12px;font-weight:600;">&#x1F5FA;&#xFE0F; Get Directions (Google Maps) &rarr;</a></div>`
          : escapeHtmlEmail(val);
      return `
        <tr>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;color:#475569;font-weight:600;width:38%;vertical-align:top;">${escapeHtmlEmail(label)}</td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;color:#0f172a;vertical-align:top;">${valueHtml}</td>
        </tr>`;
    })
    .join("");

  const heading = isUpdate
    ? `Delivery Request Updated #${escapeHtmlEmail(orderCode)}`
    : `New Delivery Request #${escapeHtmlEmail(orderCode)}`;
  const introText = isUpdate
    ? `A customer has updated their preferred delivery date/time for Order #${escapeHtmlEmail(orderCode)}. Please review and confirm it from <strong>Delivery Requests</strong>.`
    : `A customer has submitted a new route delivery request for Order #${escapeHtmlEmail(orderCode)}. Please review and confirm it from <strong>Delivery Requests</strong>.`;

  return `
    <div style="font-family:Arial,Helvetica,sans-serif;background:#f8fafc;padding:24px;">
      <div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
        <div style="background:#026002;color:#ffffff;padding:20px 24px;">
          <div style="font-size:12px;letter-spacing:0.06em;text-transform:uppercase;opacity:0.9;">${escapeHtmlEmail(storeName)}</div>
          <h2 style="margin:6px 0 0;font-size:20px;line-height:1.3;">${heading}</h2>
        </div>
        <div style="padding:20px 24px;">
          <p style="margin:0 0 16px;color:#334155;font-size:14px;line-height:1.6;">
            ${introText}
          </p>
          <table style="width:100%;border-collapse:collapse;font-size:14px;border:1px solid #e2e8f0;border-radius:8px;">
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
        <div style="background:#f1f5f9;padding:14px 24px;color:#64748b;font-size:12px;text-align:center;">
          Automated store alert from ${escapeHtmlEmail(storeName)}
        </div>
      </div>
    </div>`;
}

/**
 * Dispatches operational alerts to the store when a customer submits/updates a delivery request:
 * 1) Open-WA WhatsApp text message to `tbl_store.whatsapp_number` (when configured)
 * 2) Email notification via SMTP to `tbl_store.store_email` (when configured)
 */
async function notifyStoreOfNewDeliveryRequest({
  storeId = 0,
  storeObj = null,
  masterObj = null,
  customer = null,
  orderId = null,
  orderCode = "",
  orderType = "Route • Route",
  deliveryDisplay = "",
  deliveryAddress = "",
  balanceDue = "",
  note = "",
  isUpdate = false,
}) {
  await ensureStoreWhatsappColumn();

  const effectiveStoreId = Number(storeId || (storeObj && storeObj.id) || 0) || 0;
  let fullStore = storeObj;
  if (effectiveStoreId > 0 && (!fullStore || fullStore.whatsapp_number === undefined || fullStore.openwa_base_url === undefined)) {
    const sRows = await DataFind(`SELECT * FROM tbl_store WHERE id = ${effectiveStoreId} LIMIT 1`);
    if (sRows && sRows.length > 0) {
      fullStore = sRows[0];
    }
  }

  let master = masterObj;
  if (!master) {
    const mRows = await DataFind("SELECT * FROM tbl_master_shop WHERE id = 1 LIMIT 1");
    master = (mRows && mRows.length > 0) ? mRows[0] : {};
  }

  const storeName = (fullStore && fullStore.name)
    ? String(fullStore.name).trim()
    : ((master && master.app_name) ? String(master.app_name).trim() : "Green Process");
  const cleanOrderCode = String(orderCode || orderId || "").trim();
  const custName = formatCustomerDisplayName(customer);
  const custPhone = customer && customer.number ? String(customer.number).trim() : "";
  const custEmail = customer && customer.email ? String(customer.email).trim() : "";
  const cleanAddress = String(deliveryAddress || "").trim();
  const cleanNote = String(note || "").trim();

  const waText = formatStoreDeliveryRequestWhatsAppMessage({
    orderCode: cleanOrderCode,
    orderType,
    deliveryDisplay,
    deliveryAddress: cleanAddress,
    balanceDue,
    note: cleanNote,
    isUpdate,
    customer,
    store: fullStore,
    master,
  });

  const emailSubject = isUpdate
    ? `Delivery Request Updated #${cleanOrderCode} - ${custName}`
    : `New Delivery Request #${cleanOrderCode} - ${custName}`;
  const emailHtml = buildStoreDeliveryRequestEmailHtml({
    storeName,
    orderCode: cleanOrderCode,
    orderType,
    deliveryDisplay,
    deliveryAddress: cleanAddress,
    balanceDue,
    note: cleanNote,
    isUpdate,
    custName,
    custPhone,
    custEmail,
  });

  const result = {
    whatsappSent: false,
    whatsappSkipped: false,
    whatsappError: null,
    whatsappMessageId: null,
    emailSent: false,
    emailSkipped: false,
    emailError: null,
  };

  // 1. Store WhatsApp alert via Open-WA API (if optional store whatsapp_number is set)
  const sendWaTask = async () => {
    const storeWaNumber = fullStore && fullStore.whatsapp_number ? String(fullStore.whatsapp_number).trim() : "";
    if (!storeWaNumber) {
      result.whatsappSkipped = true;
      return;
    }

    try {
      const waRes = await sendOpenWaTextMessage({
        storeId: effectiveStoreId,
        storeObj: fullStore,
        masterObj: master,
        recipientPhone: storeWaNumber,
        text: waText,
      });

      if (waRes && waRes.success) {
        result.whatsappSent = true;
        result.whatsappMessageId = waRes.messageId || null;
        await recordCommunicationLog({
          storeId: effectiveStoreId,
          orderId,
          orderCode: cleanOrderCode,
          customerId: customer ? customer.id : null,
          customerName: custName,
          eventKey: "store_delivery_request_alert",
          channel: "whatsapp",
          dispatchMode: "auto",
          recipient: storeWaNumber,
          subject: emailSubject,
          messagePreview: waText,
          status: "sent",
          provider: "openwa",
          providerMessageId: waRes.messageId || null,
          triggeredBy: "Customer Portal",
          sourcePage: "customer_portal",
        });
      } else {
        result.whatsappError = (waRes && waRes.message) || "Open-WA failed to send store WhatsApp alert.";
        await recordCommunicationLog({
          storeId: effectiveStoreId,
          orderId,
          orderCode: cleanOrderCode,
          customerId: customer ? customer.id : null,
          customerName: custName,
          eventKey: "store_delivery_request_alert",
          channel: "whatsapp",
          dispatchMode: "auto",
          recipient: storeWaNumber,
          subject: emailSubject,
          messagePreview: waText,
          status: "failed",
          provider: "openwa",
          errorMessage: result.whatsappError,
          triggeredBy: "Customer Portal",
          sourcePage: "customer_portal",
        });
      }
    } catch (waErr) {
      result.whatsappError = waErr.message || "Unexpected error sending store WhatsApp alert.";
      console.error("[NotificationService] Store delivery WhatsApp alert error:", result.whatsappError);
      await recordCommunicationLog({
        storeId: effectiveStoreId,
        orderId,
        orderCode: cleanOrderCode,
        customerId: customer ? customer.id : null,
        customerName: custName,
        eventKey: "store_delivery_request_alert",
        channel: "whatsapp",
        dispatchMode: "auto",
        recipient: storeWaNumber,
        subject: emailSubject,
        status: "failed",
        provider: "openwa",
        errorMessage: result.whatsappError,
        triggeredBy: "Customer Portal",
        sourcePage: "customer_portal",
      });
    }
  };

  // 2. Store Email alert via SMTP (to tbl_store.store_email)
  const sendEmailTask = async () => {
    const storeEmail = fullStore && fullStore.store_email ? String(fullStore.store_email).trim() : "";
    if (!storeEmail) {
      result.emailSkipped = true;
      return;
    }

    const smtp = await resolveSmtpConfig(effectiveStoreId);
    if (!smtp || !smtp.host || !smtp.port || !smtp.username || !smtp.password || !smtp.frommail || String(smtp.status) === "0") {
      result.emailError = (smtp && String(smtp.status) === "0")
        ? "SMTP mail server is currently paused in Notification Settings."
        : "SMTP mail server is not configured.";
      await recordCommunicationLog({
        storeId: effectiveStoreId,
        orderId,
        orderCode: cleanOrderCode,
        customerId: customer ? customer.id : null,
        customerName: custName,
        eventKey: "store_delivery_request_alert",
        channel: "email",
        dispatchMode: "auto",
        recipient: storeEmail,
        subject: emailSubject,
        status: "failed",
        provider: "smtp",
        errorMessage: result.emailError,
        triggeredBy: "Customer Portal",
        sourcePage: "customer_portal",
      });
      return;
    }

    try {
      const port = Number(smtp.port) || 465;
      const transporter = nodemailer.createTransport({
        host: smtp.host,
        port,
        secure: port === 465,
        connectionTimeout: 8000,
        greetingTimeout: 8000,
        socketTimeout: 10000,
        auth: {
          user: smtp.username,
          pass: smtp.password,
        },
        tls: {
          rejectUnauthorized: false,
        },
      });
      const senderName = storeName.replace(/"/g, "'");
      await transporter.sendMail({
        from: `"${senderName}" <${smtp.frommail}>`,
        replyTo: custEmail || smtp.frommail,
        to: storeEmail,
        subject: emailSubject,
        text: waText,
        html: emailHtml,
      });
      result.emailSent = true;
      await recordCommunicationLog({
        storeId: effectiveStoreId,
        orderId,
        orderCode: cleanOrderCode,
        customerId: customer ? customer.id : null,
        customerName: custName,
        eventKey: "store_delivery_request_alert",
        channel: "email",
        dispatchMode: "auto",
        recipient: storeEmail,
        subject: emailSubject,
        messagePreview: waText,
        status: "sent",
        provider: "smtp",
        triggeredBy: "Customer Portal",
        sourcePage: "customer_portal",
      });
    } catch (emailErr) {
      result.emailError = emailErr.message || "Failed to send store delivery request email.";
      console.error("[NotificationService] Store delivery email alert error:", result.emailError);
      await recordCommunicationLog({
        storeId: effectiveStoreId,
        orderId,
        orderCode: cleanOrderCode,
        customerId: customer ? customer.id : null,
        customerName: custName,
        eventKey: "store_delivery_request_alert",
        channel: "email",
        dispatchMode: "auto",
        recipient: storeEmail,
        subject: emailSubject,
        status: "failed",
        provider: "smtp",
        errorMessage: result.emailError,
        triggeredBy: "Customer Portal",
        sourcePage: "customer_portal",
      });
    }
  };

  await Promise.allSettled([sendWaTask(), sendEmailTask()]);
  return result;
}

/**
 * Formats a structured UTF-8 WhatsApp dispatch alert for an assigned Delivery Man,
 * including customer name (Last, First), phone, confirmed delivery window, balance due,
 * delivery address, and a clickable Google Maps Directions URL.
 */
function formatDriverDeliveryAssignedWhatsAppMessage({
  order,
  driver,
  customer,
  store,
  master,
  deliveryAddress = "",
  deliveryDateDisplay = "",
  mode = "manual",
  matchedZipcode = "",
} = {}) {
  const storeName =
    (store && store.name) ||
    (master && master.app_name) ||
    "Green Process";
  const sym = (master && master.currency_symbol) || "$";
  const orderCode = String((order && (order.order_id || order.id)) || "").trim();
  const driverName = (driver && driver.full_name) ? String(driver.full_name).trim() : "Driver";
  const custName = formatCustomerDisplayName(customer);
  const custPhone = customer && customer.number ? String(customer.number).trim() : "";
  const cleanAddr =
    String(deliveryAddress || (order && order.delivery_address) || "").trim() ||
    [customer?.address, customer?.city, customer?.state, customer?.zipcode].filter(Boolean).join(", ");
  const mapsUrl = buildGoogleMapsDirectionsUrl(cleanAddr);
  const balNum = Number(parseFloat((order && order.balance_amount) || 0).toFixed(2));
  const balanceText = balNum > 0.009 ? `${sym}${balNum.toFixed(2)} (Collect on Delivery)` : "Paid in Full";
  const assignTag =
    mode === "auto_zip"
      ? `Auto-Assigned (ZIP ${matchedZipcode || customer?.zipcode || "Match"})`
      : "Assigned by Dispatch";

  const lines = [
    `*${storeName}*`,
    `🚚 *DELIVERY ASSIGNED TO YOU*`,
    `--------------------------------`,
    `Hello ${driverName},`,
    `A customer delivery has been assigned to your route (${assignTag}).`,
    ``,
    `🧾 *Order #:* #${orderCode}`,
    `👤 *Customer:* ${custName}`,
  ];
  if (custPhone) lines.push(`📞 *Customer Phone:* ${custPhone}`);
  if (deliveryDateDisplay) lines.push(`📅 *Delivery Window:* ${deliveryDateDisplay}`);
  lines.push(`💳 *Balance Due:* ${balanceText}`);
  if (cleanAddr) lines.push(`📍 *Delivery Address:* ${cleanAddr}`);
  if (mapsUrl) lines.push(`🗺️ *Directions:* ${mapsUrl}`);
  if (order && order.note && String(order.note).trim()) {
    lines.push(`📝 *Order Note:* ${String(order.note).trim()}`);
  }
  lines.push(`--------------------------------`);
  lines.push(`Please log in to view your assigned deliveries and mark completed once handed off.`);

  return lines.join("\n");
}

/**
 * Builds an HTML email dispatch alert for an assigned Delivery Man with a green
 * Google Maps Directions CTA button when an address is present.
 */
function buildDriverDeliveryAssignedEmailHtml({
  storeName = "Green Process",
  driverName = "Driver",
  orderCode = "",
  customerName = "Customer",
  customerPhone = "",
  deliveryDateDisplay = "",
  deliveryAddress = "",
  balanceText = "Paid in Full",
  assignTag = "Assigned by Dispatch",
  note = "",
} = {}) {
  const esc = (v) =>
    String(v === undefined || v === null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const mapsUrl = buildGoogleMapsDirectionsUrl(deliveryAddress);
  const mapsCta = mapsUrl
    ? `<div style="margin-top:8px;"><a href="${esc(mapsUrl)}" target="_blank" rel="noopener" style="display:inline-block;padding:7px 14px;background:#0f766e;color:#ffffff;text-decoration:none;border-radius:6px;font-size:13px;font-weight:600;">Get Directions (Google Maps) &rarr;</a></div>`
    : "";

  const row = (label, valueHtml) =>
    `<tr><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;color:#475569;font-weight:600;width:36%;vertical-align:top;">${esc(label)}</td><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;color:#0f172a;">${valueHtml}</td></tr>`;

  return `<!DOCTYPE html>
<html>
<body style="margin:0;padding:20px;background:#f8fafc;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
    <div style="background:#082050;color:#ffffff;padding:18px 22px;">
      <div style="font-size:12px;letter-spacing:0.08em;text-transform:uppercase;opacity:0.85;">${esc(storeName)}</div>
      <h2 style="margin:6px 0 0;font-size:19px;">Delivery Assigned: Order #${esc(orderCode)}</h2>
    </div>
    <div style="padding:20px 22px;font-size:14px;line-height:1.5;">
      <p style="margin-top:0;">Hello <strong>${esc(driverName)}</strong>,</p>
      <p>A customer delivery has been assigned to your route (<strong>${esc(assignTag)}</strong>).</p>
      <table style="width:100%;border-collapse:collapse;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;margin:14px 0;">
        ${row("Order #", `<strong>#${esc(orderCode)}</strong>`)}
        ${row("Customer", esc(customerName))}
        ${customerPhone ? row("Customer Phone", `<a href="tel:${esc(customerPhone)}" style="color:#082050;text-decoration:none;">${esc(customerPhone)}</a>`) : ""}
        ${deliveryDateDisplay ? row("Delivery Window", `<strong>${esc(deliveryDateDisplay)}</strong>`) : ""}
        ${row("Balance Due", `<strong>${esc(balanceText)}</strong>`)}
        ${deliveryAddress ? row("Delivery Address", `${esc(deliveryAddress)}${mapsCta}`) : ""}
        ${note ? row("Notes", esc(note)) : ""}
      </table>
      <p style="margin-bottom:0;color:#64748b;font-size:12px;">Sent automatically by ${esc(storeName)} Dispatch.</p>
    </div>
  </div>
</body>
</html>`;
}

/**
 * Non-blocking dispatch notification to an assigned Delivery Man via Open-WA WhatsApp
 * (`whatsapp_number || mobile_number`) and SMTP Email (`driver.email`).
 */
async function notifyAssignedDeliveryMan({
  storeId,
  storeObj = null,
  masterObj = null,
  order = null,
  driver = null,
  customer = null,
  deliveryAddress = "",
  deliveryDateDisplay = "",
  mode = "manual",
  matchedZipcode = "",
  triggeredBy = "System",
  sourcePage = "delivery_assignments",
} = {}) {
  const result = {
    whatsappSent: false,
    whatsappSkipped: false,
    whatsappError: null,
    whatsappMessageId: null,
    waUrl: "",
    waText: "",
    emailSent: false,
    emailSkipped: false,
    emailError: null,
  };

  if (!driver || !order) {
    result.whatsappSkipped = true;
    result.emailSkipped = true;
    return result;
  }

  let fullStore = storeObj;
  const effectiveStoreId = Number(storeId || (fullStore && fullStore.id) || order.store_id || 0);
  if (!fullStore && effectiveStoreId > 0) {
    const sRows = await DataFind(`SELECT * FROM tbl_store WHERE id = '${effectiveStoreId}' LIMIT 1`);
    fullStore = sRows && sRows[0] ? sRows[0] : null;
  }
  let master = masterObj;
  if (!master) {
    const mRows = await DataFind("SELECT * FROM tbl_master_shop WHERE id = 1 LIMIT 1");
    master = mRows && mRows[0] ? mRows[0] : {};
  }

  const storeName =
    (fullStore && fullStore.name) ||
    (master && master.app_name) ||
    "Green Process";
  const sym = (master && master.currency_symbol) || "$";
  const orderCode = String(order.order_id || order.id || "").trim();
  const custName = formatCustomerDisplayName(customer);
  const custPhone = customer && customer.number ? String(customer.number).trim() : "";
  const cleanAddr =
    String(deliveryAddress || order.delivery_address || "").trim() ||
    [customer?.address, customer?.city, customer?.state, customer?.zipcode].filter(Boolean).join(", ");
  const balNum = Number(parseFloat(order.balance_amount || 0).toFixed(2));
  const balanceText = balNum > 0.009 ? `${sym}${balNum.toFixed(2)} (Collect on Delivery)` : "Paid in Full";
  const assignTag =
    mode === "auto_zip"
      ? `Auto-Assigned (ZIP ${matchedZipcode || customer?.zipcode || "Match"})`
      : "Assigned by Dispatch";

  const waText = formatDriverDeliveryAssignedWhatsAppMessage({
    order,
    driver,
    customer,
    store: fullStore,
    master,
    deliveryAddress: cleanAddr,
    deliveryDateDisplay,
    mode,
    matchedZipcode,
  });
  result.waText = waText;

  const driverWaPhone = String(driver.whatsapp_number || driver.mobile_number || "").trim();
  const openwaCfg = await resolveOpenWaConfig(fullStore || effectiveStoreId, master);
  const driverWaDigits = formatWhatsAppNumber(driverWaPhone, openwaCfg.defaultCountryCode);
  result.waUrl = driverWaDigits ? buildWhatsAppSendUrl(driverWaDigits, waText) : "";

  const emailSubject = `Delivery Assigned: Order #${orderCode} (${custName})`;
  const emailHtml = buildDriverDeliveryAssignedEmailHtml({
    storeName,
    driverName: driver.full_name || "Driver",
    orderCode,
    customerName: custName,
    customerPhone: custPhone,
    deliveryDateDisplay,
    deliveryAddress: cleanAddr,
    balanceText,
    assignTag,
    note: order.note || "",
  });

  const sendWaTask = async () => {
    if (!driverWaPhone) {
      result.whatsappSkipped = true;
      return;
    }
    try {
      const waRes = await sendOpenWaTextMessage({
        storeId: effectiveStoreId,
        storeObj: fullStore,
        masterObj: master,
        recipientPhone: driverWaPhone,
        text: waText,
      });
      if (waRes && waRes.success) {
        result.whatsappSent = true;
        result.whatsappMessageId = waRes.messageId || null;
        await recordCommunicationLog({
          storeId: effectiveStoreId,
          orderId: order.id,
          orderCode,
          customerId: customer ? customer.id : null,
          customerName: driver.full_name || custName,
          eventKey: "driver_delivery_assigned",
          channel: "whatsapp",
          dispatchMode: "auto",
          recipient: driverWaPhone,
          subject: emailSubject,
          messagePreview: waText,
          status: "sent",
          provider: "openwa",
          providerMessageId: waRes.messageId || null,
          triggeredBy,
          sourcePage,
        });
      } else {
        result.whatsappError = (waRes && waRes.message) || "Open-WA unavailable for driver alert.";
        await recordCommunicationLog({
          storeId: effectiveStoreId,
          orderId: order.id,
          orderCode,
          customerId: customer ? customer.id : null,
          customerName: driver.full_name || custName,
          eventKey: "driver_delivery_assigned",
          channel: "whatsapp",
          dispatchMode: "auto",
          recipient: driverWaPhone,
          subject: emailSubject,
          messagePreview: waText,
          status: "failed",
          provider: "openwa",
          errorMessage: result.whatsappError,
          triggeredBy,
          sourcePage,
        });
      }
    } catch (err) {
      result.whatsappError = err.message || "Unexpected error sending driver WhatsApp alert.";
      console.error("[NotificationService] Driver WhatsApp dispatch error:", result.whatsappError);
    }
  };

  const sendEmailTask = async () => {
    const driverEmail = driver.email ? String(driver.email).trim() : "";
    if (!driverEmail) {
      result.emailSkipped = true;
      return;
    }
    try {
      const smtp = await resolveSmtpConfig(effectiveStoreId);
      if (!smtp || !smtp.host || !smtp.port || !smtp.username || !smtp.password || !smtp.frommail || String(smtp.status) === "0") {
        result.emailError = (smtp && String(smtp.status) === "0")
          ? "SMTP mail server is paused."
          : "SMTP mail server is not configured.";
        return;
      }
      const port = Number(smtp.port) || 465;
      const transporter = nodemailer.createTransport({
        host: smtp.host,
        port,
        secure: port === 465,
        connectionTimeout: 8000,
        greetingTimeout: 8000,
        socketTimeout: 10000,
        auth: { user: smtp.username, pass: smtp.password },
        tls: { rejectUnauthorized: false },
      });
      await transporter.sendMail({
        from: `"${storeName.replace(/"/g, "'")}" <${smtp.frommail}>`,
        to: driverEmail,
        subject: emailSubject,
        text: waText,
        html: emailHtml,
      });
      result.emailSent = true;
      await recordCommunicationLog({
        storeId: effectiveStoreId,
        orderId: order.id,
        orderCode,
        customerId: customer ? customer.id : null,
        customerName: driver.full_name || custName,
        eventKey: "driver_delivery_assigned",
        channel: "email",
        dispatchMode: "auto",
        recipient: driverEmail,
        subject: emailSubject,
        messagePreview: waText,
        status: "sent",
        provider: "smtp",
        triggeredBy,
        sourcePage,
      });
    } catch (err) {
      result.emailError = err.message || "Failed to send driver assignment email.";
      console.error("[NotificationService] Driver email dispatch error:", result.emailError);
    }
  };

  await Promise.allSettled([sendWaTask(), sendEmailTask()]);
  return result;
}

/**
 * Formats a structured UTF-8 WhatsApp dispatch alert for an assigned Pick-up Driver,
 * including customer name (Last, First), phone, confirmed pick-up window,
 * pick-up address, notes, and a clickable Google Maps Directions URL.
 */
function formatDriverPickupAssignedWhatsAppMessage({
  order,
  driver,
  customer,
  store,
  master,
  pickupAddress = "",
  pickupDateDisplay = "",
  mode = "manual",
  matchedZipcode = "",
} = {}) {
  const storeName =
    (store && store.name) ||
    (master && master.app_name) ||
    "Green Process";
  const orderCode = String((order && (order.order_id || order.id)) || "").trim();
  const driverName = (driver && driver.full_name) ? String(driver.full_name).trim() : "Driver";
  const custName = formatCustomerDisplayName(customer);
  const custPhone = customer && customer.number ? String(customer.number).trim() : "";
  const cleanAddr =
    String(pickupAddress || (order && order.pickup_address) || "").trim() ||
    [customer?.address, customer?.city, customer?.state, customer?.zipcode].filter(Boolean).join(", ");
  const mapsUrl = buildGoogleMapsDirectionsUrl(cleanAddr);
  const assignTag =
    mode === "auto_zip"
      ? `Auto-Assigned (ZIP ${matchedZipcode || customer?.zipcode || "Match"})`
      : "Assigned by Dispatch";

  const lines = [
    `*${storeName}*`,
    `📦 *PICK-UP ASSIGNED TO YOU*`,
    `--------------------------------`,
    `Hello ${driverName},`,
    `A customer garment pick-up has been assigned to your route (${assignTag}).`,
    ``,
    `🧾 *Order #:* #${orderCode}`,
    `👤 *Customer:* ${custName}`,
  ];
  if (custPhone) lines.push(`📞 *Customer Phone:* ${custPhone}`);
  if (pickupDateDisplay) lines.push(`📅 *Pick-up Window:* ${pickupDateDisplay}`);
  if (cleanAddr) lines.push(`📍 *Pick-up Address:* ${cleanAddr}`);
  if (mapsUrl) lines.push(`🗺️ *Directions:* ${mapsUrl}`);
  if (order && order.note && String(order.note).trim()) {
    lines.push(`📝 *Notes:* ${String(order.note).trim()}`);
  }
  lines.push(`--------------------------------`);
  lines.push(`Please log in to view your assigned pick-ups and mark picked up once collected.`);

  return lines.join("\n");
}

/**
 * Builds an HTML email dispatch alert for an assigned Pick-up Driver with a green
 * Google Maps Directions CTA button when an address is present.
 */
function buildDriverPickupAssignedEmailHtml({
  storeName = "Green Process",
  driverName = "Driver",
  orderCode = "",
  customerName = "Customer",
  customerPhone = "",
  pickupDateDisplay = "",
  pickupAddress = "",
  assignTag = "Assigned by Dispatch",
  note = "",
} = {}) {
  const esc = (v) =>
    String(v === undefined || v === null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const mapsUrl = buildGoogleMapsDirectionsUrl(pickupAddress);
  const mapsCta = mapsUrl
    ? `<div style="margin-top:8px;"><a href="${esc(mapsUrl)}" target="_blank" rel="noopener" style="display:inline-block;padding:7px 14px;background:#0f766e;color:#ffffff;text-decoration:none;border-radius:6px;font-size:13px;font-weight:600;">Get Directions (Google Maps) &rarr;</a></div>`
    : "";

  const row = (label, valueHtml) =>
    `<tr><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;color:#475569;font-weight:600;width:36%;vertical-align:top;">${esc(label)}</td><td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;color:#0f172a;">${valueHtml}</td></tr>`;

  return `<!DOCTYPE html>
<html>
<body style="margin:0;padding:20px;background:#f8fafc;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
    <div style="background:#b45309;color:#ffffff;padding:18px 22px;">
      <div style="font-size:12px;letter-spacing:0.08em;text-transform:uppercase;opacity:0.85;">${esc(storeName)}</div>
      <h2 style="margin:6px 0 0;font-size:19px;">Pick-up Assigned: Order #${esc(orderCode)}</h2>
    </div>
    <div style="padding:20px 22px;font-size:14px;line-height:1.5;">
      <p style="margin-top:0;">Hello <strong>${esc(driverName)}</strong>,</p>
      <p>A customer garment pick-up has been assigned to your route (<strong>${esc(assignTag)}</strong>).</p>
      <table style="width:100%;border-collapse:collapse;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;margin:14px 0;">
        ${row("Order #", `<strong>#${esc(orderCode)}</strong>`)}
        ${row("Customer", esc(customerName))}
        ${customerPhone ? row("Customer Phone", `<a href="tel:${esc(customerPhone)}" style="color:#082050;text-decoration:none;">${esc(customerPhone)}</a>`) : ""}
        ${pickupDateDisplay ? row("Pick-up Window", `<strong>${esc(pickupDateDisplay)}</strong>`) : ""}
        ${pickupAddress ? row("Pick-up Address", `${esc(pickupAddress)}${mapsCta}`) : ""}
        ${note ? row("Notes", esc(note)) : ""}
      </table>
      <p style="margin-bottom:0;color:#64748b;font-size:12px;">Sent automatically by ${esc(storeName)} Dispatch.</p>
    </div>
  </div>
</body>
</html>`;
}

/**
 * Non-blocking dispatch notification to an assigned Pick-up Driver via Open-WA WhatsApp
 * (`whatsapp_number || mobile_number`) and SMTP Email (`driver.email`).
 */
async function notifyAssignedPickupDriver({
  storeId,
  storeObj = null,
  masterObj = null,
  order = null,
  driver = null,
  customer = null,
  pickupAddress = "",
  pickupDateDisplay = "",
  mode = "manual",
  matchedZipcode = "",
  triggeredBy = "System",
  sourcePage = "pickup_assignments",
} = {}) {
  const result = {
    whatsappSent: false,
    whatsappSkipped: false,
    whatsappError: null,
    whatsappMessageId: null,
    waUrl: "",
    waText: "",
    emailSent: false,
    emailSkipped: false,
    emailError: null,
  };

  if (!driver || !order) {
    result.whatsappSkipped = true;
    result.emailSkipped = true;
    return result;
  }

  let fullStore = storeObj;
  const effectiveStoreId = Number(storeId || (fullStore && fullStore.id) || order.store_id || 0);
  if (!fullStore && effectiveStoreId > 0) {
    const sRows = await DataFind(`SELECT * FROM tbl_store WHERE id = '${effectiveStoreId}' LIMIT 1`);
    fullStore = sRows && sRows[0] ? sRows[0] : null;
  }
  let master = masterObj;
  if (!master) {
    const mRows = await DataFind("SELECT * FROM tbl_master_shop WHERE id = 1 LIMIT 1");
    master = mRows && mRows[0] ? mRows[0] : {};
  }

  const storeName =
    (fullStore && fullStore.name) ||
    (master && master.app_name) ||
    "Green Process";
  const orderCode = String(order.order_id || order.id || "").trim();
  const custName = formatCustomerDisplayName(customer);
  const custPhone = customer && customer.number ? String(customer.number).trim() : "";
  const cleanAddr =
    String(pickupAddress || order.pickup_address || "").trim() ||
    [customer?.address, customer?.city, customer?.state, customer?.zipcode].filter(Boolean).join(", ");
  const assignTag =
    mode === "auto_zip"
      ? `Auto-Assigned (ZIP ${matchedZipcode || customer?.zipcode || "Match"})`
      : "Assigned by Dispatch";

  const waText = formatDriverPickupAssignedWhatsAppMessage({
    order,
    driver,
    customer,
    store: fullStore,
    master,
    pickupAddress: cleanAddr,
    pickupDateDisplay,
    mode,
    matchedZipcode,
  });
  result.waText = waText;

  const driverWaPhone = String(driver.whatsapp_number || driver.mobile_number || "").trim();
  const openwaCfg = await resolveOpenWaConfig(fullStore || effectiveStoreId, master);
  const driverWaDigits = formatWhatsAppNumber(driverWaPhone, openwaCfg.defaultCountryCode);
  result.waUrl = driverWaDigits ? buildWhatsAppSendUrl(driverWaDigits, waText) : "";

  const emailSubject = `Pick-up Assigned: Order #${orderCode} (${custName})`;
  const emailHtml = buildDriverPickupAssignedEmailHtml({
    storeName,
    driverName: driver.full_name || "Driver",
    orderCode,
    customerName: custName,
    customerPhone: custPhone,
    pickupDateDisplay,
    pickupAddress: cleanAddr,
    assignTag,
    note: order.note || "",
  });

  const sendWaTask = async () => {
    if (!driverWaPhone) {
      result.whatsappSkipped = true;
      return;
    }
    try {
      const waRes = await sendOpenWaTextMessage({
        storeId: effectiveStoreId,
        storeObj: fullStore,
        masterObj: master,
        recipientPhone: driverWaPhone,
        text: waText,
      });
      if (waRes && waRes.success) {
        result.whatsappSent = true;
        result.whatsappMessageId = waRes.messageId || null;
        await recordCommunicationLog({
          storeId: effectiveStoreId,
          orderId: order.id,
          orderCode,
          customerId: customer ? customer.id : null,
          customerName: driver.full_name || custName,
          eventKey: "driver_pickup_assigned",
          channel: "whatsapp",
          dispatchMode: "auto",
          recipient: driverWaPhone,
          subject: emailSubject,
          messagePreview: waText,
          status: "sent",
          provider: "openwa",
          providerMessageId: waRes.messageId || null,
          triggeredBy,
          sourcePage,
        });
      } else {
        result.whatsappError = (waRes && waRes.message) || "Open-WA unavailable for driver alert.";
        await recordCommunicationLog({
          storeId: effectiveStoreId,
          orderId: order.id,
          orderCode,
          customerId: customer ? customer.id : null,
          customerName: driver.full_name || custName,
          eventKey: "driver_pickup_assigned",
          channel: "whatsapp",
          dispatchMode: "auto",
          recipient: driverWaPhone,
          subject: emailSubject,
          messagePreview: waText,
          status: "failed",
          provider: "openwa",
          errorMessage: result.whatsappError,
          triggeredBy,
          sourcePage,
        });
      }
    } catch (err) {
      result.whatsappError = err.message || "Unexpected error sending pickup driver WhatsApp alert.";
      console.error("[NotificationService] Pickup driver WhatsApp dispatch error:", result.whatsappError);
    }
  };

  const sendEmailTask = async () => {
    const driverEmail = driver.email ? String(driver.email).trim() : "";
    if (!driverEmail) {
      result.emailSkipped = true;
      return;
    }
    try {
      const smtp = await resolveSmtpConfig(effectiveStoreId);
      if (!smtp || !smtp.host || !smtp.port || !smtp.username || !smtp.password || !smtp.frommail || String(smtp.status) === "0") {
        result.emailError = (smtp && String(smtp.status) === "0")
          ? "SMTP mail server is paused."
          : "SMTP mail server is not configured.";
        return;
      }
      const port = Number(smtp.port) || 465;
      const transporter = nodemailer.createTransport({
        host: smtp.host,
        port,
        secure: port === 465,
        connectionTimeout: 8000,
        greetingTimeout: 8000,
        socketTimeout: 10000,
        auth: { user: smtp.username, pass: smtp.password },
        tls: { rejectUnauthorized: false },
      });
      await transporter.sendMail({
        from: `"${storeName.replace(/"/g, "'")}" <${smtp.frommail}>`,
        to: driverEmail,
        subject: emailSubject,
        text: waText,
        html: emailHtml,
      });
      result.emailSent = true;
      await recordCommunicationLog({
        storeId: effectiveStoreId,
        orderId: order.id,
        orderCode,
        customerId: customer ? customer.id : null,
        customerName: driver.full_name || custName,
        eventKey: "driver_pickup_assigned",
        channel: "email",
        dispatchMode: "auto",
        recipient: driverEmail,
        subject: emailSubject,
        messagePreview: waText,
        status: "sent",
        provider: "smtp",
        triggeredBy,
        sourcePage,
      });
    } catch (err) {
      result.emailError = err.message || "Failed to send pickup driver assignment email.";
      console.error("[NotificationService] Pickup driver email dispatch error:", result.emailError);
    }
  };

  await Promise.allSettled([sendWaTask(), sendEmailTask()]);
  return result;
}

/**
 * Shared low-level dispatcher/driver multi-channel helper (WhatsApp Open-WA + SMTP Email + Communication Logs).
 */
async function dispatchDirectWaAndEmailAlert({
  storeId = 0,
  storeObj = null,
  masterObj = null,
  order = null,
  customer = null,
  recipientName = "",
  recipientPhone = "",
  recipientEmail = "",
  eventKey = "pickup_workflow_alert",
  subject = "",
  textMessage = "",
  htmlBody = "",
  triggeredBy = "System",
  sourcePage = "driver_portal",
} = {}) {
  const result = {
    whatsappSent: false,
    whatsappSkipped: false,
    whatsappError: null,
    emailSent: false,
    emailSkipped: false,
    emailError: null,
  };

  let fullStore = storeObj;
  const effectiveStoreId = Number(storeId || (fullStore && fullStore.id) || (order && order.store_id) || 0);
  if (!fullStore && effectiveStoreId > 0) {
    const sRows = await DataFind(`SELECT * FROM tbl_store WHERE id = '${effectiveStoreId}' LIMIT 1`);
    fullStore = sRows && sRows[0] ? sRows[0] : null;
  }
  let master = masterObj;
  if (!master) {
    const mRows = await DataFind("SELECT * FROM tbl_master_shop WHERE id = 1 LIMIT 1");
    master = mRows && mRows[0] ? mRows[0] : {};
  }

  const storeName = (fullStore && fullStore.name) || (master && master.app_name) || "Green Process";
  const orderCode = order ? String(order.order_id || order.id || "").trim() : "";

  const cleanPhone = String(recipientPhone || "").trim();
  const cleanEmail = String(recipientEmail || "").trim();
  const isEmailValid = Boolean(cleanEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail));

  const sendWa = async () => {
    if (!cleanPhone) {
      result.whatsappSkipped = true;
      return;
    }
    try {
      const waRes = await sendOpenWaTextMessage({
        storeId: effectiveStoreId,
        storeObj: fullStore,
        masterObj: master,
        recipientPhone: cleanPhone,
        text: textMessage,
      });
      if (waRes && waRes.success) {
        result.whatsappSent = true;
        await recordCommunicationLog({
          storeId: effectiveStoreId,
          orderId: order ? order.id : null,
          orderCode,
          customerId: customer ? customer.id : null,
          customerName: recipientName || storeName,
          eventKey,
          channel: "whatsapp",
          dispatchMode: "auto",
          recipient: cleanPhone,
          subject,
          messagePreview: textMessage,
          status: "sent",
          provider: "openwa",
          providerMessageId: waRes.messageId || null,
          triggeredBy,
          sourcePage,
        });
      } else {
        result.whatsappError = (waRes && waRes.message) || "Open-WA unavailable.";
        await recordCommunicationLog({
          storeId: effectiveStoreId,
          orderId: order ? order.id : null,
          orderCode,
          customerId: customer ? customer.id : null,
          customerName: recipientName || storeName,
          eventKey,
          channel: "whatsapp",
          dispatchMode: "auto",
          recipient: cleanPhone,
          subject,
          messagePreview: textMessage,
          status: "failed",
          provider: "openwa",
          errorMessage: result.whatsappError,
          triggeredBy,
          sourcePage,
        });
      }
    } catch (err) {
      result.whatsappError = err.message || "WhatsApp dispatch error.";
    }
  };

  const sendEmail = async () => {
    if (!isEmailValid) {
      result.emailSkipped = true;
      return;
    }
    try {
      const smtp = await resolveSmtpConfig(effectiveStoreId);
      if (!smtp || !smtp.host || !smtp.port || !smtp.username || !smtp.password || !smtp.frommail || String(smtp.status) === "0") {
        result.emailError = (smtp && String(smtp.status) === "0")
          ? "SMTP mail server is paused."
          : "SMTP mail server is not configured.";
        return;
      }
      const port = Number(smtp.port) || 465;
      const transporter = nodemailer.createTransport({
        host: smtp.host,
        port,
        secure: port === 465,
        connectionTimeout: 8000,
        greetingTimeout: 8000,
        socketTimeout: 10000,
        auth: { user: smtp.username, pass: smtp.password },
        tls: { rejectUnauthorized: false },
      });
      await transporter.sendMail({
        from: `"${storeName.replace(/"/g, "'")}" <${smtp.frommail}>`,
        to: cleanEmail,
        subject,
        text: textMessage,
        html: htmlBody || `<pre style="font-family:sans-serif;white-space:pre-wrap;">${escapeHtmlEmail(textMessage)}</pre>`,
      });
      result.emailSent = true;
      await recordCommunicationLog({
        storeId: effectiveStoreId,
        orderId: order ? order.id : null,
        orderCode,
        customerId: customer ? customer.id : null,
        customerName: recipientName || storeName,
        eventKey,
        channel: "email",
        dispatchMode: "auto",
        recipient: cleanEmail,
        subject,
        messagePreview: textMessage,
        status: "sent",
        provider: "smtp",
        triggeredBy,
        sourcePage,
      });
    } catch (err) {
      result.emailError = err.message || "Email dispatch error.";
    }
  };

  await Promise.allSettled([sendWa(), sendEmail()]);
  return result;
}

/**
 * Step 2: Driver Accepted Pick-up Task -> Confirmation Notice to Dispatcher / Store
 */
async function notifyDispatcherPickupTaskAccepted({
  storeId = 0,
  storeObj = null,
  masterObj = null,
  order = null,
  driver = null,
  customer = null,
  pickupDateDisplay = "",
  triggeredBy = "Driver",
  sourcePage = "driver_portal",
} = {}) {
  if (!order || !driver) return { whatsappSkipped: true, emailSkipped: true };
  let fullStore = storeObj;
  const effStoreId = Number(storeId || order.store_id || 0);
  if (!fullStore && effStoreId > 0) {
    const sRows = await DataFind(`SELECT * FROM tbl_store WHERE id = '${effStoreId}' LIMIT 1`);
    fullStore = sRows && sRows[0] ? sRows[0] : null;
  }
  const storeName = (fullStore && fullStore.name) || "Store Dispatch";
  const orderCode = String(order.order_id || order.id || "");
  const custName = formatCustomerDisplayName(customer);
  const storeWa = String((fullStore && (fullStore.whatsapp_number || fullStore.mobile_number)) || "").trim();
  const storeEmail = String((fullStore && (fullStore.store_email || fullStore.contact_email)) || "").trim();

  const textMessage = [
    `${storeName.toUpperCase()}`,
    `PICK-UP TASK ACCEPTED BY DRIVER`,
    `--------------------------------`,
    `Driver: ${driver.full_name || "Driver"}${driver.mobile_number ? ` (${driver.mobile_number})` : ""}`,
    `Order #: #${orderCode}`,
    `Customer: ${custName}`,
    pickupDateDisplay ? `Scheduled Pick-up: ${pickupDateDisplay}` : "",
    `Status: Task Accepted — Preparing for Pick-up`,
    `--------------------------------`,
    `You will be notified once the driver arrives at the customer's location.`,
  ].filter(Boolean).join("\n");

  const subject = `Pick-up Task Accepted: #${orderCode} (${driver.full_name || "Driver"})`;
  return dispatchDirectWaAndEmailAlert({
    storeId: effStoreId,
    storeObj: fullStore,
    masterObj,
    order,
    customer,
    recipientName: storeName,
    recipientPhone: storeWa,
    recipientEmail: storeEmail,
    eventKey: "driver_pickup_task_accepted",
    subject,
    textMessage,
    triggeredBy,
    sourcePage,
  });
}

/**
 * Step 5: Driver On-Site Issue (Customer Not There / No Bag) -> Urgent Communication Request to Dispatcher
 */
async function notifyDispatcherPickupCommRequest({
  storeId = 0,
  storeObj = null,
  masterObj = null,
  order = null,
  driver = null,
  customer = null,
  reasonLabel = "",
  note = "",
  pickupAddress = "",
  triggeredBy = "Driver",
  sourcePage = "driver_portal",
} = {}) {
  if (!order || !driver) return { whatsappSkipped: true, emailSkipped: true };
  let fullStore = storeObj;
  const effStoreId = Number(storeId || order.store_id || 0);
  if (!fullStore && effStoreId > 0) {
    const sRows = await DataFind(`SELECT * FROM tbl_store WHERE id = '${effStoreId}' LIMIT 1`);
    fullStore = sRows && sRows[0] ? sRows[0] : null;
  }
  const storeName = (fullStore && fullStore.name) || "Store Dispatch";
  const orderCode = String(order.order_id || order.id || "");
  const custName = formatCustomerDisplayName(customer);
  const custPhone = customer && customer.number ? String(customer.number).trim() : "";
  const mapsUrl = pickupAddress ? buildGoogleMapsDirectionsUrl(pickupAddress) : "";
  const storeWa = String((fullStore && (fullStore.whatsapp_number || fullStore.mobile_number)) || "").trim();
  const storeEmail = String((fullStore && (fullStore.store_email || fullStore.contact_email)) || "").trim();

  const textMessage = [
    `${storeName.toUpperCase()}`,
    `ACTION NEEDED: DRIVER COMMUNICATION REQUEST`,
    `--------------------------------`,
    `Order #: #${orderCode}`,
    `Driver: ${driver.full_name || "Driver"}${driver.mobile_number ? ` (${driver.mobile_number})` : ""}`,
    `Customer: ${custName}${custPhone ? ` (${custPhone})` : ""}`,
    `Issue Reported: ${reasonLabel || "Customer Not Available / No Bag"}`,
    note ? `Driver Note: ${note}` : "",
    pickupAddress ? `Location: ${pickupAddress}` : "",
    mapsUrl ? `Map: ${mapsUrl}` : "",
    `--------------------------------`,
    `Please open Assign Driver (Pick-ups tab) to send Next Action Direction to the driver immediately.`,
  ].filter(Boolean).join("\n");

  const subject = `ACTION NEEDED: Pick-up #${orderCode} — ${reasonLabel || "Driver Communication Request"}`;
  return dispatchDirectWaAndEmailAlert({
    storeId: effStoreId,
    storeObj: fullStore,
    masterObj,
    order,
    customer,
    recipientName: storeName,
    recipientPhone: storeWa,
    recipientEmail: storeEmail,
    eventKey: "driver_pickup_comm_request",
    subject,
    textMessage,
    triggeredBy,
    sourcePage,
  });
}

/**
 * Step 5 Reply: Dispatcher Next Action Direction -> Notice to Driver
 */
async function notifyDriverDispatcherDirection({
  storeId = 0,
  storeObj = null,
  masterObj = null,
  order = null,
  driver = null,
  customer = null,
  actionLabel = "",
  directionText = "",
  dispatcherName = "Dispatcher",
  rescheduledDisplay = "",
  triggeredBy = "Dispatcher",
  sourcePage = "pickup_assignments",
} = {}) {
  if (!order || !driver) return { whatsappSkipped: true, emailSkipped: true };
  let fullStore = storeObj;
  const effStoreId = Number(storeId || order.store_id || 0);
  if (!fullStore && effStoreId > 0) {
    const sRows = await DataFind(`SELECT * FROM tbl_store WHERE id = '${effStoreId}' LIMIT 1`);
    fullStore = sRows && sRows[0] ? sRows[0] : null;
  }
  const storeName = (fullStore && fullStore.name) || "Store Dispatch";
  const orderCode = String(order.order_id || order.id || "");
  const custName = formatCustomerDisplayName(customer);
  const driverWa = String(driver.whatsapp_number || driver.mobile_number || "").trim();
  const driverEmail = String(driver.email || "").trim();

  const textMessage = [
    `${storeName.toUpperCase()}`,
    `DISPATCHER DIRECTION FOR PICK-UP #${orderCode}`,
    `--------------------------------`,
    `Hello ${driver.full_name || "Driver"},`,
    `Dispatcher (${dispatcherName}) sent next action direction for Order #${orderCode} (${custName}):`,
    `Action: ${actionLabel || "Follow Instruction"}`,
    directionText ? `Direction: ${directionText}` : "",
    rescheduledDisplay ? `New Pick-up Time: ${rescheduledDisplay}` : "",
    `--------------------------------`,
    `Open your Driver Portal to view updated stop details.`,
  ].filter(Boolean).join("\n");

  const subject = `Dispatcher Direction: Pick-up #${orderCode} — ${actionLabel || "Next Action"}`;
  return dispatchDirectWaAndEmailAlert({
    storeId: effStoreId,
    storeObj: fullStore,
    masterObj,
    order,
    customer,
    recipientName: driver.full_name || "Driver",
    recipientPhone: driverWa,
    recipientEmail: driverEmail,
    eventKey: "dispatcher_pickup_direction",
    subject,
    textMessage,
    triggeredBy,
    sourcePage,
  });
}

/**
 * Step 4: Driver Collected Bag & Confirmed Job Completed -> Notice to Dispatcher / Store
 */
async function notifyDispatcherPickupCompleted({
  storeId = 0,
  storeObj = null,
  masterObj = null,
  order = null,
  driver = null,
  customer = null,
  bagCount = null,
  note = "",
  triggeredBy = "Driver",
  sourcePage = "driver_portal",
} = {}) {
  if (!order || !driver) return { whatsappSkipped: true, emailSkipped: true };
  let fullStore = storeObj;
  const effStoreId = Number(storeId || order.store_id || 0);
  if (!fullStore && effStoreId > 0) {
    const sRows = await DataFind(`SELECT * FROM tbl_store WHERE id = '${effStoreId}' LIMIT 1`);
    fullStore = sRows && sRows[0] ? sRows[0] : null;
  }
  const storeName = (fullStore && fullStore.name) || "Store Dispatch";
  const orderCode = String(order.order_id || order.id || "");
  const custName = formatCustomerDisplayName(customer);
  const storeWa = String((fullStore && (fullStore.whatsapp_number || fullStore.mobile_number)) || "").trim();
  const storeEmail = String((fullStore && (fullStore.store_email || fullStore.contact_email)) || "").trim();

  const textMessage = [
    `${storeName.toUpperCase()}`,
    `PICK-UP JOB COMPLETED`,
    `--------------------------------`,
    `Order #: #${orderCode}`,
    `Customer: ${custName}`,
    `Driver: ${driver.full_name || "Driver"}`,
    bagCount ? `Bags Collected: ${bagCount}` : "",
    note ? `Driver Note: ${note}` : "",
    `--------------------------------`,
    `Garments collected and heading to store for intake & itemization.`,
  ].filter(Boolean).join("\n");

  const subject = `Pick-up Completed: #${orderCode}${bagCount ? ` (${bagCount} ${Number(bagCount) === 1 ? "bag" : "bags"})` : ""}`;
  return dispatchDirectWaAndEmailAlert({
    storeId: effStoreId,
    storeObj: fullStore,
    masterObj,
    order,
    customer,
    recipientName: storeName,
    recipientPhone: storeWa,
    recipientEmail: storeEmail,
    eventKey: "driver_pickup_completed",
    subject,
    textMessage,
    triggeredBy,
    sourcePage,
  });
}

module.exports = {
  NOTIFICATION_EVENTS,
  TEMPLATE_VARIABLES,
  getDefaultTemplatesMap,
  getEffectiveNotificationSettings,
  saveNotificationSettings,
  saveNotificationTemplates,
  resetNotificationTemplates,
  saveEmailAndTwilioGateways,
  resetStoreNotificationSettings,
  buildNotificationContent,
  interpolateTemplate,
  dispatchCustomerNotification,
  sendTestNotification,
  resolveSmtpConfig,
  resolveTwilioConfig,
  resolveOpenWaConfig,
  normalizeSenderPhoneDigits,
  buildManagedOpenWaSessionName,
  isAppManagedSessionName,
  ensureOpenWaSenderColumns,
  formatOpenWaChatId,
  listOpenWaSessions,
  resolveOpenWaSession,
  getOpenWaSessionStatusAndQr,
  controlOpenWaSession,
  connectOwnWhatsAppSender,
  pollAndActivateOpenWaSender,
  requestOpenWaPairingCode,
  disconnectOwnWhatsAppSender,
  sendOpenWaTextMessage,
  formatWhatsAppInvoiceMessage,
  formatWhatsAppPickupAcceptedMessage,
  formatWhatsAppDeliveryAcceptedMessage,
  formatStorePickupRequestWhatsAppMessage,
  formatStoreDeliveryRequestWhatsAppMessage,
  buildStorePickupRequestEmailHtml,
  buildStoreDeliveryRequestEmailHtml,
  formatDriverDeliveryAssignedWhatsAppMessage,
  buildDriverDeliveryAssignedEmailHtml,
  formatDriverPickupAssignedWhatsAppMessage,
  buildDriverPickupAssignedEmailHtml,
  formatOrderPickupDisplay,
  formatOrderDeliveryDisplay,
  formatCustomerDisplayName,
  notifyStoreOfNewPickupRequest,
  notifyStoreOfNewDeliveryRequest,
  notifyAssignedDeliveryMan,
  notifyAssignedPickupDriver,
  notifyDispatcherPickupTaskAccepted,
  notifyDispatcherPickupCommRequest,
  notifyDriverDispatcherDirection,
  notifyDispatcherPickupCompleted,
  formatWhatsAppNumber,
  buildWhatsAppSendUrl,
  buildGoogleMapsDirectionsUrl,
  isRouteDeliveryOrderType,
  isRoutePickupOrderType,
  ensureCommunicationLogsTable,
  recordCommunicationLog,
  hasOrderChannelAlreadySent,
  getOrderCommunicationLogs,
  getCustomerCommunicationLogs,
  resolveCustomerCommunicationPreference
};

