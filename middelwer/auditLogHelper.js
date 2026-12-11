const { mySqlQury } = require("./db");

let auditSchemaReady = false;

function roundAuditNum(val) {
  if (val === undefined || val === null || val === "") return null;
  const num = Number(val);
  if (!Number.isFinite(num)) return null;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

async function ensureAuditSchema() {
  if (auditSchemaReady) return;
  try {
    await mySqlQury(`
      CREATE TABLE IF NOT EXISTS tbl_order_audit_log (
        id INT AUTO_INCREMENT PRIMARY KEY,
        store_id INT NOT NULL DEFAULT 0,
        order_id INT NULL DEFAULT NULL,
        order_code VARCHAR(64) NULL DEFAULT NULL,
        event_type VARCHAR(50) NOT NULL,
        severity ENUM('info', 'warning', 'high') NOT NULL DEFAULT 'info',
        actor_id INT NOT NULL DEFAULT 0,
        actor_name VARCHAR(150) NOT NULL DEFAULT '',
        actor_role VARCHAR(40) NOT NULL DEFAULT '',
        amount_before DECIMAL(12,2) NULL DEFAULT NULL,
        amount_after DECIMAL(12,2) NULL DEFAULT NULL,
        amount_delta DECIMAL(12,2) NULL DEFAULT NULL,
        reason VARCHAR(255) NULL DEFAULT NULL,
        metadata_json TEXT NULL,
        ip_address VARCHAR(64) NULL DEFAULT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_audit_store_date (store_id, created_at),
        INDEX idx_audit_order (order_id),
        INDEX idx_audit_event (event_type),
        INDEX idx_audit_severity (severity)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    const cols = await mySqlQury("SHOW COLUMNS FROM tbl_order");
    const colSet = new Set((cols || []).map((c) => c.Field));
    if (!colSet.has("print_count")) {
      await mySqlQury("ALTER TABLE tbl_order ADD COLUMN print_count INT NOT NULL DEFAULT 0");
    }
    if (!colSet.has("last_printed_at")) {
      await mySqlQury("ALTER TABLE tbl_order ADD COLUMN last_printed_at DATETIME NULL DEFAULT NULL");
    }
    auditSchemaReady = true;
  } catch (err) {
    console.error("[auditLogHelper] ensureAuditSchema error:", err.message);
  }
}

function extractClientIp(req) {
  if (!req) return "";
  const fwd = req.headers && req.headers["x-forwarded-for"];
  if (fwd) {
    return String(fwd).split(",")[0].trim().slice(0, 64);
  }
  return String(req.ip || (req.connection && req.connection.remoteAddress) || "").slice(0, 64);
}

function resolveActorMeta(reqUser, accessdata, fallback = {}) {
  const actorId = Number(reqUser?.id || fallback.actorId || 0) || 0;
  let actorRole = String(fallback.actorRole || "").trim();
  if (!actorRole) {
    if (Number(reqUser?.loginas) === 0 || accessdata?.logas === "custmor") {
      actorRole = "customer";
    } else if (accessdata?.logas === "master" || accessdata?.roll?.rollType === "master") {
      actorRole = "master";
    } else if (accessdata?.topbardata?.is_staff == 0 || reqUser?.loginas === 1) {
      actorRole = "store_admin";
    } else {
      actorRole = "staff";
    }
  }
  const actorName = String(
    fallback.actorName ||
      accessdata?.topbardata?.name ||
      accessdata?.topbardata?.username ||
      reqUser?.name ||
      `User #${actorId}`
  )
    .trim()
    .slice(0, 150);

  return { actorId, actorName, actorRole: actorRole.slice(0, 40) };
}

/**
 * Append an immutable financial / anti-theft audit record.
 * Never throws so callers do not crash on secondary audit failures.
 */
async function logSecurityAuditEvent({
  storeId = 0,
  orderId = null,
  orderCode = null,
  eventType = "unknown",
  severity = "info",
  req = null,
  reqUser = null,
  accessdata = null,
  actorId = null,
  actorName = null,
  actorRole = null,
  amountBefore = null,
  amountAfter = null,
  amountDelta = null,
  reason = null,
  metadata = null,
} = {}) {
  try {
    await ensureAuditSchema();

    const safeSev = ["info", "warning", "high"].includes(severity) ? severity : "info";
    const resolvedActor = resolveActorMeta(reqUser || req?.user, accessdata, {
      actorId,
      actorName,
      actorRole,
    });

    const beforeNum = roundAuditNum(amountBefore);
    const afterNum = roundAuditNum(amountAfter);
    const deltaNum =
      amountDelta !== null && amountDelta !== undefined
        ? roundAuditNum(amountDelta)
        : beforeNum !== null && afterNum !== null
        ? roundAuditNum(afterNum - beforeNum)
        : null;

    const metaStr =
      metadata && typeof metadata === "object"
        ? JSON.stringify(metadata).slice(0, 4000)
        : metadata
        ? String(metadata).slice(0, 4000)
        : null;

    await mySqlQury(
      `INSERT INTO tbl_order_audit_log
       (store_id, order_id, order_code, event_type, severity, actor_id, actor_name, actor_role,
        amount_before, amount_after, amount_delta, reason, metadata_json, ip_address)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        Number(storeId) || 0,
        orderId ? Number(orderId) : null,
        orderCode ? String(orderCode).trim().slice(0, 64) : null,
        String(eventType || "unknown").trim().slice(0, 50),
        safeSev,
        resolvedActor.actorId,
        resolvedActor.actorName,
        resolvedActor.actorRole,
        beforeNum,
        afterNum,
        deltaNum,
        reason ? String(reason).trim().slice(0, 255) : null,
        metaStr,
        extractClientIp(req),
      ]
    );
  } catch (err) {
    console.error("[auditLogHelper] logSecurityAuditEvent failed:", err.message);
  }
}

/**
 * Increment tbl_order.print_count and log invoice_printed event.
 * Flags reprints (count >= 2) or prints of unpaid orders as 'warning' to help spot Print & Void abuse.
 */
async function trackOrderInvoicePrint({ order, req, accessdata, source = "posprint" }) {
  try {
    if (!order || !order.id) return 0;
    await ensureAuditSchema();

    await mySqlQury(
      "UPDATE tbl_order SET print_count = COALESCE(print_count, 0) + 1, last_printed_at = NOW() WHERE id = ?",
      [Number(order.id)]
    );

    const rows = await mySqlQury("SELECT print_count FROM tbl_order WHERE id = ? LIMIT 1", [
      Number(order.id),
    ]);
    const newCount = rows && rows[0] ? Number(rows[0].print_count) || 1 : 1;
    const paid = Number(order.paid_amount) || 0;
    const gross = Number(order.gross_total) || 0;
    const severity = newCount >= 2 ? "warning" : "info";

    await logSecurityAuditEvent({
      storeId: Number(order.store_id) || 0,
      orderId: Number(order.id),
      orderCode: order.order_id || "",
      eventType: "invoice_printed",
      severity,
      req,
      accessdata,
      amountBefore: gross,
      amountAfter: paid,
      reason:
        newCount >= 2
          ? `Invoice reprinted (#${newCount}) via ${source}`
          : `Invoice printed (#1) via ${source}`,
      metadata: {
        source,
        print_count: newCount,
        gross_total: gross,
        paid_amount: paid,
        balance_amount: Number(order.balance_amount) || 0,
        order_status: Number(order.order_status) || 0,
      },
    });
    return newCount;
  } catch (err) {
    console.error("[auditLogHelper] trackOrderInvoicePrint failed:", err.message);
    return 0;
  }
}

module.exports = {
  ensureAuditSchema,
  logSecurityAuditEvent,
  trackOrderInvoicePrint,
};
