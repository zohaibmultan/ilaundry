const { mySqlQury } = require("./db");
const {
  ensureJobTypesSequenceSchema,
  compareJobTypesBySequence,
} = require("./jobTypeOrderHelper");

let tableEnsuredPromise = null;

/**
 * Idempotently ensure tbl_job_addon_prices exists (memoized per process).
 */
async function ensureJobAddonPricesTable() {
  if (!tableEnsuredPromise) {
    tableEnsuredPromise = mySqlQury(`
      CREATE TABLE IF NOT EXISTS tbl_job_addon_prices (
        id INT AUTO_INCREMENT PRIMARY KEY,
        store_id INT NOT NULL DEFAULT 1,
        job_type_id INT NOT NULL,
        addon_id INT NOT NULL,
        price DECIMAL(10,2) NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uq_job_addon (job_type_id, addon_id),
        KEY idx_jap_store_addon (store_id, addon_id),
        KEY idx_jap_store_job (store_id, job_type_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `).catch((err) => {
      tableEnsuredPromise = null;
      throw err;
    });
  }
  return tableEnsuredPromise;
}

/**
 * Compute active job-type lineage [exactJobTypeId, parentId, ..., rootId].
 * Returns [] if startJobTypeId is not active or any ancestor is inactive (detached subtree).
 */
function resolveJobTypeLineage(activeJobTypeRows, startJobTypeId) {
  const startId = Number(startJobTypeId);
  if (!Number.isInteger(startId) || startId <= 0) return [];

  const byId = new Map();
  for (const row of activeJobTypeRows || []) {
    const id = Number(row.id);
    if (!Number.isInteger(id) || id <= 0) continue;
    byId.set(id, {
      id,
      parent_id: row.parent_id ? Number(row.parent_id) : null,
      name: String(row.name || "").trim(),
      sequence_no: Number(row.sequence_no) || 0,
    });
  }

  if (!byId.has(startId)) return [];

  const lineage = [];
  const visited = new Set();
  let cur = byId.get(startId);
  while (cur && !visited.has(cur.id)) {
    visited.add(cur.id);
    lineage.push(cur);
    if (!cur.parent_id) {
      return lineage;
    }
    if (!byId.has(cur.parent_id)) {
      // Ancestor is inactive or missing -> subtree is not reachable from an active root
      return [];
    }
    cur = byId.get(cur.parent_id);
  }
  return [];
}

/**
 * Batch-build grouped Job Maps for addon DataTable rows (grouped by root parent Job Type).
 * Matches the exact structure used by /services/list/data:
 * jobMaps: [{ parentId, parentName, parentPrice, subTypes: [{ id, name, price }] }]
 */
async function buildAddonJobMapsBatch(addonRows) {
  await ensureJobAddonPricesTable();
  const resultMap = new Map();

  if (!Array.isArray(addonRows) || addonRows.length === 0) {
    return resultMap;
  }

  const addonIds = addonRows
    .map((a) => Number(a.id))
    .filter((id) => Number.isInteger(id) && id > 0);
  const storeIds = Array.from(
    new Set(
      addonRows
        .map((a) => Number(a.store_ID))
        .filter((sid) => Number.isInteger(sid) && sid > 0)
    )
  );

  if (addonIds.length === 0 || storeIds.length === 0) {
    return resultMap;
  }

  const addonPlaceholders = addonIds.map(() => "?").join(",");
  const storePlaceholders = storeIds.map(() => "?").join(",");

  await ensureJobTypesSequenceSchema();
  const [activeJtRows, priceRows] = await Promise.all([
    mySqlQury(
      `SELECT id, store_id, parent_id, name, sequence_no
       FROM tbl_job_types
       WHERE store_id IN (${storePlaceholders})
         AND LOWER(TRIM(COALESCE(status, 'active'))) = 'active'
       ORDER BY COALESCE(parent_id, 0) ASC, sequence_no ASC, name ASC, id ASC`,
      storeIds
    ),
    mySqlQury(
      `SELECT store_id, job_type_id, addon_id, price
       FROM tbl_job_addon_prices
       WHERE addon_id IN (${addonPlaceholders})
         AND price > 0`,
      addonIds
    ),
  ]);

  // Group active job types per store and resolve reachable roots
  const storeJtMap = new Map();
  for (const jt of activeJtRows || []) {
    const sid = Number(jt.store_id);
    if (!storeJtMap.has(sid)) storeJtMap.set(sid, []);
    storeJtMap.get(sid).push(jt);
  }

  // Precompute root parent & depth for each reachable active job type per store
  const jtMetaByStore = new Map();
  for (const [sid, rows] of storeJtMap.entries()) {
    const meta = new Map();
    for (const row of rows) {
      const lineage = resolveJobTypeLineage(rows, row.id);
      if (lineage.length === 0) continue;
      const root = lineage[lineage.length - 1];
      meta.set(Number(row.id), {
        id: Number(row.id),
        name: String(row.name || "").trim(),
        sequence_no: Number(row.sequence_no) || 0,
        rootId: root.id,
        rootName: root.name,
        rootSequenceNo: Number(root.sequence_no) || 0,
        depth: lineage.length - 1,
      });
    }
    jtMetaByStore.set(sid, meta);
  }

  // Index positive prices by addon_id
  const pricesByAddon = new Map();
  for (const pr of priceRows || []) {
    const aid = Number(pr.addon_id);
    const amt = Number(pr.price);
    if (!Number.isFinite(amt) || amt <= 0) continue;
    if (!pricesByAddon.has(aid)) pricesByAddon.set(aid, []);
    pricesByAddon.get(aid).push({
      store_id: Number(pr.store_id),
      job_type_id: Number(pr.job_type_id),
      price: Number(amt.toFixed(2)),
    });
  }

  for (const addon of addonRows) {
    const aid = Number(addon.id);
    const sid = Number(addon.store_ID);
    const metaMap = jtMetaByStore.get(sid) || new Map();
    const entries = (pricesByAddon.get(aid) || []).filter((p) => p.store_id === sid);

    const groupsByRoot = new Map();
    for (const entry of entries) {
      const m = metaMap.get(entry.job_type_id);
      if (!m) continue;
      if (!groupsByRoot.has(m.rootId)) {
        groupsByRoot.set(m.rootId, {
          parentId: m.rootId,
          parentName: m.rootName,
          sequence_no: m.rootSequenceNo || 0,
          parentPrice: null,
          subTypes: [],
        });
      }
      const grp = groupsByRoot.get(m.rootId);
      if (m.depth === 0) {
        grp.parentPrice = entry.price;
      } else {
        grp.subTypes.push({
          id: m.id,
          name: m.name,
          sequence_no: m.sequence_no || 0,
          price: entry.price,
        });
      }
    }

    const jobMaps = Array.from(groupsByRoot.values())
      .map((g) => {
        g.subTypes.sort(compareJobTypesBySequence);
        return g;
      })
      .sort(compareJobTypesBySequence);

    resultMap.set(aid, {
      jobMaps,
      hasPricedJobTypes: jobMaps.length > 0,
    });
  }

  return resultMap;
}

/**
 * Strictly resolve active store addons priced (> 0) along a cart item's job-type lineage:
 * Sub-type price overrides parent; if unset on sub-type, inherit from nearest priced ancestor.
 * Unpriced addons along the entire lineage are excluded.
 */
async function resolveAddonsForJobTypeLineage({ storeId, itemJobTypeId, fallbackJobTypeId = 0 }) {
  await ensureJobAddonPricesTable();

  const sid = Number(storeId);
  if (!Number.isInteger(sid) || sid <= 0) {
    return { addons: [], lineage: [], lineageLabel: "" };
  }

  const activeJtRows = await mySqlQury(
    `SELECT id, store_id, parent_id, name
     FROM tbl_job_types
     WHERE store_id = ?
       AND LOWER(TRIM(COALESCE(status, 'active'))) = 'active'`,
    [sid]
  );

  let lineage = resolveJobTypeLineage(activeJtRows, itemJobTypeId);
  if (lineage.length === 0 && Number(fallbackJobTypeId) > 0) {
    lineage = resolveJobTypeLineage(activeJtRows, fallbackJobTypeId);
  }

  if (lineage.length === 0) {
    return { addons: [], lineage: [], lineageLabel: "" };
  }

  const lineageIds = lineage.map((n) => n.id);
  const placeholders = lineageIds.map(() => "?").join(",");

  const [addonRows, priceRows] = await Promise.all([
    mySqlQury(
      `SELECT id, addon, price, status, store_ID
       FROM tbl_addons
       WHERE store_ID = ? AND status = '0'
       ORDER BY addon ASC, id ASC`,
      [String(sid)]
    ),
    mySqlQury(
      `SELECT job_type_id, addon_id, price
       FROM tbl_job_addon_prices
       WHERE store_id = ?
         AND job_type_id IN (${placeholders})
         AND price > 0`,
      [sid, ...lineageIds]
    ),
  ]);

  // Map: addonId -> Map(jobTypeId -> price)
  const priceLookup = new Map();
  for (const pr of priceRows || []) {
    const aid = Number(pr.addon_id);
    const jtid = Number(pr.job_type_id);
    const amt = Number(pr.price);
    if (!Number.isFinite(amt) || amt <= 0) continue;
    if (!priceLookup.has(aid)) priceLookup.set(aid, new Map());
    priceLookup.get(aid).set(jtid, Number(amt.toFixed(2)));
  }

  const exactId = lineage[0].id;
  const resolvedAddons = [];

  for (const ad of addonRows || []) {
    const aid = Number(ad.id);
    const byJt = priceLookup.get(aid);
    if (!byJt) continue;

    // Walk from exact sub-type up to root parent
    let matchedNode = null;
    let matchedPrice = 0;
    for (const node of lineage) {
      if (byJt.has(node.id)) {
        matchedNode = node;
        matchedPrice = byJt.get(node.id);
        break;
      }
    }

    if (!matchedNode || matchedPrice <= 0) continue;

    resolvedAddons.push({
      id: aid,
      addon: String(ad.addon || "").trim(),
      price: matchedPrice,
      matched_job_type_id: matchedNode.id,
      matched_job_type_name: matchedNode.name,
      is_inherited: matchedNode.id !== exactId,
    });
  }

  const lineageLabel = [...lineage]
    .reverse()
    .map((n) => n.name)
    .join(" › ");

  return {
    addons: resolvedAddons,
    lineage,
    lineageLabel,
  };
}

/**
 * Resolve effective default unit price for a single addon on a given item's job-type lineage.
 * Falls back to 0 if unpriced (never throws).
 */
async function resolveAddonUnitPriceForItem({ storeId, addonId, itemJobTypeId, fallbackJobTypeId = 0 }) {
  try {
    const { addons } = await resolveAddonsForJobTypeLineage({
      storeId,
      itemJobTypeId,
      fallbackJobTypeId,
    });
    const match = addons.find((a) => Number(a.id) === Number(addonId));
    return match ? Number(match.price) : null;
  } catch (_) {
    return null;
  }
}

module.exports = {
  ensureJobAddonPricesTable,
  resolveJobTypeLineage,
  buildAddonJobMapsBatch,
  resolveAddonsForJobTypeLineage,
  resolveAddonUnitPriceForItem,
};
