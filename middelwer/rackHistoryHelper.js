const { mySqlQury } = require("./db");

let rackHistorySchemaReady = false;

async function ensureRackHistorySchema() {
  if (rackHistorySchemaReady) return;
  try {
    await mySqlQury(`
      CREATE TABLE IF NOT EXISTS tbl_rack_history (
        id INT AUTO_INCREMENT PRIMARY KEY,
        store_id INT NOT NULL DEFAULT 0,
        rack_id INT NOT NULL,
        rack_name VARCHAR(150) NOT NULL,
        order_primary_id INT NOT NULL,
        order_code VARCHAR(100) NOT NULL,
        customer_id INT NULL DEFAULT NULL,
        assigned_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        released_at TIMESTAMP NULL DEFAULT NULL,
        release_reason VARCHAR(100) NULL DEFAULT NULL,
        assigned_by VARCHAR(100) NULL DEFAULT NULL,
        released_by VARCHAR(100) NULL DEFAULT NULL,
        INDEX idx_rack_hist_store_rack (store_id, rack_id, assigned_at),
        INDEX idx_rack_hist_rack_name (store_id, rack_name),
        INDEX idx_rack_hist_order (order_primary_id),
        INDEX idx_rack_hist_dates (assigned_at, released_at),
        INDEX idx_rack_hist_active (order_primary_id, rack_id, released_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
    rackHistorySchemaReady = true;
  } catch (err) {
    console.error("ensureRackHistorySchema error:", err.message);
  }
}

function normalizeRackIdList(rawRackIds) {
  let list = [];
  if (Array.isArray(rawRackIds)) {
    list = rawRackIds;
  } else if (rawRackIds !== undefined && rawRackIds !== null && String(rawRackIds).trim() !== "") {
    list = String(rawRackIds).split(",");
  }
  return Array.from(
    new Set(
      list
        .map((v) => parseInt(String(v).trim(), 10))
        .filter((n) => !isNaN(n) && n > 0)
    )
  );
}

/**
 * Synchronize open rack occupancy rows for an order in tbl_rack_history.
 * - Closes open rows for racks removed from newRackIds.
 * - Inserts new open rows for racks added in newRackIds.
 * - Preserves original assigned_at for unchanged racks.
 */
async function syncOrderRackHistory({
  orderId,
  storeId = null,
  orderCode = null,
  customerId = null,
  newRackIds = [],
  actor = null,
  releaseReason = "reassigned",
}) {
  try {
    await ensureRackHistorySchema();
    const cleanOrderId = parseInt(orderId, 10) || 0;
    if (cleanOrderId <= 0) return;

    let resolvedStoreId = storeId !== null && storeId !== undefined ? parseInt(storeId, 10) : null;
    let resolvedOrderCode = orderCode ? String(orderCode).trim() : null;
    let resolvedCustomerId = customerId !== null && customerId !== undefined ? parseInt(customerId, 10) : null;

    if (resolvedStoreId === null || !resolvedOrderCode) {
      const ordRows = await mySqlQury(
        "SELECT id, order_id, store_id, customer_id FROM tbl_order WHERE id = ? LIMIT 1",
        [cleanOrderId]
      );
      if (ordRows && ordRows.length > 0) {
        if (resolvedStoreId === null) resolvedStoreId = parseInt(ordRows[0].store_id, 10) || 0;
        if (!resolvedOrderCode) resolvedOrderCode = String(ordRows[0].order_id || cleanOrderId);
        if (resolvedCustomerId === null) resolvedCustomerId = parseInt(ordRows[0].customer_id, 10) || null;
      }
    }

    const desiredIds = normalizeRackIdList(newRackIds);
    const desiredSet = new Set(desiredIds);
    const safeActor = actor ? String(actor).slice(0, 100) : null;
    const safeReason = releaseReason ? String(releaseReason).slice(0, 100) : "reassigned";

    const openRows = await mySqlQury(
      "SELECT id, rack_id FROM tbl_rack_history WHERE order_primary_id = ? AND released_at IS NULL",
      [cleanOrderId]
    );
    const openRackIdSet = new Set();
    const rowIdsToClose = [];

    (openRows || []).forEach((row) => {
      const rId = Number(row.rack_id);
      if (!desiredSet.has(rId)) {
        rowIdsToClose.push(Number(row.id));
      } else {
        openRackIdSet.add(rId);
      }
    });

    if (rowIdsToClose.length > 0) {
      await mySqlQury(
        `UPDATE tbl_rack_history
         SET released_at = CURRENT_TIMESTAMP,
             release_reason = ?,
             released_by = ?
         WHERE id IN (${rowIdsToClose.join(",")})`,
        [safeReason, safeActor]
      );
    }

    const rackIdsToInsert = desiredIds.filter((rId) => !openRackIdSet.has(rId));
    if (rackIdsToInsert.length > 0) {
      const rackMeta = await mySqlQury(
        `SELECT id, rack_name, store_id FROM tbl_racks WHERE id IN (${rackIdsToInsert.join(",")})`
      );
      const rackMap = {};
      (rackMeta || []).forEach((r) => {
        rackMap[String(r.id)] = r;
      });

      for (const rId of rackIdsToInsert) {
        const meta = rackMap[String(rId)];
        const rName = meta && meta.rack_name ? String(meta.rack_name) : `Rack #${rId}`;
        const finalStoreId =
          resolvedStoreId && resolvedStoreId > 0
            ? resolvedStoreId
            : meta && meta.store_id
              ? Number(meta.store_id)
              : 0;

        await mySqlQury(
          `INSERT INTO tbl_rack_history
            (store_id, rack_id, rack_name, order_primary_id, order_code, customer_id, assigned_at, released_at, release_reason, assigned_by)
           VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, NULL, NULL, ?)`,
          [
            finalStoreId,
            rId,
            rName,
            cleanOrderId,
            resolvedOrderCode || String(cleanOrderId),
            resolvedCustomerId && resolvedCustomerId > 0 ? resolvedCustomerId : null,
            safeActor,
          ]
        );
      }
    }
  } catch (err) {
    console.error("syncOrderRackHistory error:", err.message);
  }
}

/**
 * Close all currently open rack occupancy rows for an order
 * (called on Delivered, Returned, Cancelled, Voided, Deleted, or Store Transfer).
 */
async function closeOrderRackHistory({ orderId, reason = "delivered", actor = null }) {
  try {
    await ensureRackHistorySchema();
    const cleanOrderId = parseInt(orderId, 10) || 0;
    if (cleanOrderId <= 0) return;

    await mySqlQury(
      `UPDATE tbl_rack_history
       SET released_at = CURRENT_TIMESTAMP,
           release_reason = ?,
           released_by = ?
       WHERE order_primary_id = ?
         AND released_at IS NULL`,
      [
        reason ? String(reason).slice(0, 100) : "released",
        actor ? String(actor).slice(0, 100) : null,
        cleanOrderId,
      ]
    );
  } catch (err) {
    console.error("closeOrderRackHistory error:", err.message);
  }
}

function padNumberLike(num, templateDigits) {
  const str = String(num);
  if (templateDigits.length > 1 && templateDigits.startsWith("0")) {
    return str.padStart(templateDigits.length, "0");
  }
  return str;
}

/**
 * Parse a user's rack search query into exact tokens and optional ±1 neighbor tokens.
 * Supports:
 *  - Single rack: "100", "A-02", "Rack 100"
 *  - Comma list: "99, 100, 101" or "A-01, A-02"
 *  - Range: "99-101" or "A-01 to A-03"
 */
function expandRackQueryTokens(rawQuery, includeNeighbors = false) {
  const trimmed = String(rawQuery || "").trim();
  if (!trimmed) {
    return { exactTokens: [], neighborTokens: [], allTokens: [] };
  }

  const exactSet = new Set();
  const segments = trimmed.split(",").map((s) => s.trim()).filter(Boolean);

  for (const seg of segments) {
    // Check explicit numeric range: "99-101" or "99 to 101"
    const pureRange = seg.match(/^(\d+)\s*(?:-|to|\.\.)\s*(\d+)$/i);
    if (pureRange) {
      const start = parseInt(pureRange[1], 10);
      const end = parseInt(pureRange[2], 10);
      const lo = Math.min(start, end);
      const hi = Math.min(Math.max(start, end), lo + 50);
      for (let n = lo; n <= hi; n++) {
        exactSet.add(padNumberLike(n, pureRange[1]));
      }
      continue;
    }

    // Check prefixed range: "A-01 to A-05" or "Rack 99 to Rack 101"
    const prefRange = seg.match(/^(.+?)(\d+)\s+(?:to|\.\.)\s+(.+?)(\d+)$/i);
    if (prefRange && prefRange[1].trim().toLowerCase() === prefRange[3].trim().toLowerCase()) {
      const prefix = prefRange[1];
      const start = parseInt(prefRange[2], 10);
      const end = parseInt(prefRange[4], 10);
      const lo = Math.min(start, end);
      const hi = Math.min(Math.max(start, end), lo + 50);
      for (let n = lo; n <= hi; n++) {
        exactSet.add(`${prefix}${padNumberLike(n, prefRange[2])}`);
      }
      continue;
    }

    exactSet.add(seg);
  }

  const neighborSet = new Set();
  if (includeNeighbors) {
    for (const tok of exactSet) {
      const m = tok.match(/^(.*?)(\d+)$/);
      if (!m) continue;
      const prefix = m[1];
      const digits = m[2];
      const num = parseInt(digits, 10);
      if (isNaN(num)) continue;
      if (num > 1 || (num === 1 && digits.startsWith("0"))) {
        const prev = `${prefix}${padNumberLike(num - 1, digits)}`;
        if (!exactSet.has(prev)) neighborSet.add(prev);
      }
      const next = `${prefix}${padNumberLike(num + 1, digits)}`;
      if (!exactSet.has(next)) neighborSet.add(next);
    }
  }

  const exactTokens = Array.from(exactSet);
  const neighborTokens = Array.from(neighborSet);
  const allTokens = [...exactTokens, ...neighborTokens];
  return { exactTokens, neighborTokens, allTokens };
}

/**
 * Build a SQL condition matching a rack_name column against a single token.
 * - Purely numeric tokens (e.g. "2" or "100") match exact "2", "02", "Rack 2", "A-02", etc.
 *   via boundary-safe REGEXP so "2" matches "A-02" or "Rack 2" without matching "20" or "12".
 * - Prefixed tokens (e.g. "A-02") match case-insensitive exact or zero-padded numeric equivalent ("A-2" <-> "A-02").
 */
function buildSingleRackTokenSql(columnExpr, token) {
  const clean = String(token || "").trim();
  if (!clean) return null;

  if (/^\d+$/.test(clean)) {
    const num = parseInt(clean, 10);
    // Matches start-or-non-digit, optional leading zeros, exact integer, end-of-string
    return {
      sql: `${columnExpr} REGEXP ?`,
      params: [`(^|[^0-9])0*${num}$`],
    };
  }

  const m = clean.match(/^(.*?)(\d+)$/);
  if (m) {
    const escapedPrefix = m[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const num = parseInt(m[2], 10);
    return {
      sql: `LOWER(${columnExpr}) REGEXP ?`,
      params: [`^${escapedPrefix.toLowerCase()}0*${num}$`],
    };
  }

  return {
    sql: `LOWER(${columnExpr}) LIKE ?`,
    params: [`%${clean.toLowerCase()}%`],
  };
}

function matchesRackNameToToken(rackName, token) {
  const name = String(rackName || "").trim();
  const clean = String(token || "").trim();
  if (!name || !clean) return false;

  if (/^\d+$/.test(clean)) {
    const num = parseInt(clean, 10);
    return new RegExp(`(^|[^0-9])0*${num}$`, "i").test(name);
  }
  const m = clean.match(/^(.*?)(\d+)$/);
  if (m) {
    const escapedPrefix = m[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const num = parseInt(m[2], 10);
    return new RegExp(`^${escapedPrefix}0*${num}$`, "i").test(name);
  }
  return name.toLowerCase().includes(clean.toLowerCase());
}

function formatOccupancyDuration(assignedAt, releasedAt) {
  if (!assignedAt) return "—";
  const start = new Date(assignedAt).getTime();
  const end = releasedAt ? new Date(releasedAt).getTime() : Date.now();
  if (isNaN(start) || isNaN(end) || end < start) return "—";
  const totalMins = Math.floor((end - start) / 60000);
  if (totalMins < 1) return "< 1m";
  const days = Math.floor(totalMins / 1440);
  const hours = Math.floor((totalMins % 1440) / 60);
  const mins = totalMins % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

module.exports = {
  ensureRackHistorySchema,
  syncOrderRackHistory,
  closeOrderRackHistory,
  expandRackQueryTokens,
  buildSingleRackTokenSql,
  matchesRackNameToToken,
  formatOccupancyDuration,
};
