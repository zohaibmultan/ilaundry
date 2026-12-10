const { ensureJobAddonPricesTable } = require("./addonJobPriceHelper");
const { conn, mySqlQury } = require("./db");

/**
 * Fetch non-transactional setup & catalog record counts for an existing store
 * (used for live preview on the Add New Store form).
 */
async function getStoreCloneSummary(sourceStoreId) {
  const safeId = parseInt(sourceStoreId, 10) || 0;
  if (safeId <= 0) return null;

  const storeRows = await mySqlQury(
    "SELECT id, name FROM tbl_store WHERE id = ? AND delete_flage = 0 LIMIT 1",
    [safeId]
  );
  if (!storeRows || storeRows.length === 0) return null;

  const [countsRow] = await mySqlQury(
    `SELECT
      (SELECT COUNT(*) FROM tbl_job_types WHERE store_id = ? AND (parent_id IS NULL OR parent_id = 0)) AS parent_job_types,
      (SELECT COUNT(*) FROM tbl_job_types WHERE store_id = ? AND parent_id IS NOT NULL AND parent_id > 0) AS sub_job_types,
      (SELECT COUNT(*) FROM tbl_services WHERE store_ID = ?) AS services,
      (SELECT COUNT(*) FROM tbl_job_item_prices WHERE store_id = ? AND price > 0) AS job_item_prices,
      (SELECT COUNT(*) FROM tbl_addons WHERE store_ID = ?) AS addons,
      (SELECT COUNT(*) FROM tbl_racks WHERE store_id = ? AND delet_flage = '0') AS racks,
      (SELECT COUNT(*) FROM tbl_account WHERE store_ID = ? AND delet_flage = '0') AS accounts,
      (SELECT COUNT(*) FROM tbl_exp_cat WHERE store_ID = ? AND delet_flage = '0') AS expense_categories,
      (SELECT COUNT(*) FROM tbl_exp_cat_type WHERE store_ID = ? AND delet_flage = '0') AS expense_category_types`,
    [
      safeId,
      safeId,
      String(safeId),
      safeId,
      String(safeId),
      safeId,
      String(safeId),
      String(safeId),
      String(safeId),
    ]
  );

  const c = countsRow || {};
  return {
    store: { id: Number(storeRows[0].id), name: storeRows[0].name },
    summary: {
      parent_job_types: Number(c.parent_job_types) || 0,
      sub_job_types: Number(c.sub_job_types) || 0,
      services: Number(c.services) || 0,
      job_item_prices: Number(c.job_item_prices) || 0,
      addons: Number(c.addons) || 0,
      racks: Number(c.racks) || 0,
      accounts: Number(c.accounts) || 0,
      expense_categories: Number(c.expense_categories) || 0,
      expense_category_types: Number(c.expense_category_types) || 0,
    },
  };
}

/**
 * Atomically clone selected non-transactional catalog & setup data from sourceStoreId
 * into targetStoreId. Strictly excludes orders, sales, payments, transactions, customers,
 * staff, logs, rack history, and private gateway credentials.
 *
 * Accepts an optional `externalConn` (mysql2 promise connection already inside a transaction)
 * for dry-run / rollback testing.
 */
async function cloneStoreSetupData({
  sourceStoreId,
  targetStoreId,
  targetStoreName = "",
  options = {},
  externalConn = null,
}) {
  const srcId = parseInt(sourceStoreId, 10) || 0;
  const dstId = parseInt(targetStoreId, 10) || 0;
  if (srcId <= 0 || dstId <= 0 || srcId === dstId) {
    return {
      success: false,
      message: "Invalid source or target store ID.",
      counts: {},
    };
  }

  const opts = {
    importJobTypes: Boolean(options.importJobTypes),
    importServices: Boolean(options.importServices),
    importJobPrices: Boolean(options.importJobPrices),
    importAddons: Boolean(options.importAddons),
    importAccounts: Boolean(options.importAccounts),
    importRacks: Boolean(options.importRacks),
    importExpenseCategories: Boolean(options.importExpenseCategories),
    importStoreSettings: Boolean(options.importStoreSettings),
  };

  const counts = {
    parentJobTypes: 0,
    subJobTypes: 0,
    serviceTypes: 0,
    categories: 0,
    subcategories: 0,
    services: 0,
    jobItemPrices: 0,
    addons: 0,
    racks: 0,
    accounts: 0,
    expenseCategoryTypes: 0,
    expenseCategories: 0,
    storeSettingsCopied: false,
  };

  const manageTx = !externalConn;
  const dbConn = externalConn || (await conn.promise().getConnection());

  try {
    if (manageTx) {
      await dbConn.beginTransaction();
    }

    const jobTypeIdMap = new Map(); // oldJtId -> newJtId
    const parentJobTypeIdMap = new Map(); // oldParentJtId -> newParentJtId
    const serviceTypeIdMap = new Map(); // oldSvcTypeId -> newSvcTypeId
    const categoryIdMap = new Map(); // oldCatId -> newCatId
    const subcategoryIdMap = new Map(); // oldSubcatId -> newSubcatId
    const serviceIdMap = new Map(); // oldSvcId -> newSvcId

    // 1. Job Types & Sub-Types (topological BFS so multi-level parent_id always remaps cleanly)
    if (opts.importJobTypes) {
      const [srcJobTypes] = await dbConn.query(
        `SELECT id, parent_id, name, description, image, status
         FROM tbl_job_types
         WHERE store_id = ?
         ORDER BY COALESCE(parent_id, 0) ASC, id ASC`,
        [srcId]
      );

      const remaining = [...(srcJobTypes || [])];
      let safetyPass = 0;
      const maxPasses = remaining.length + 5;

      while (remaining.length > 0 && safetyPass < maxPasses) {
        safetyPass++;
        let progressed = false;

        for (let i = 0; i < remaining.length; ) {
          const jt = remaining[i];
          const oldParent = jt.parent_id ? Number(jt.parent_id) : 0;

          if (oldParent === 0 || jobTypeIdMap.has(oldParent)) {
            const newParentId = oldParent === 0 ? null : jobTypeIdMap.get(oldParent);
            const [ins] = await dbConn.query(
              `INSERT INTO tbl_job_types (store_id, parent_id, name, description, image, status)
               VALUES (?, ?, ?, ?, ?, ?)`,
              [
                dstId,
                newParentId,
                jt.name || "",
                jt.description !== undefined ? jt.description : null,
                jt.image !== undefined ? jt.image : null,
                jt.status || "active",
              ]
            );
            const newJtId = Number(ins.insertId);
            jobTypeIdMap.set(Number(jt.id), newJtId);
            if (newParentId === null) {
              parentJobTypeIdMap.set(Number(jt.id), newJtId);
              counts.parentJobTypes++;
            } else {
              counts.subJobTypes++;
            }
            remaining.splice(i, 1);
            progressed = true;
          } else {
            i++;
          }
        }

        // If any orphaned child points to a missing parent, attach as root rather than looping forever
        if (!progressed && remaining.length > 0) {
          const orphan = remaining.shift();
          const [ins] = await dbConn.query(
            `INSERT INTO tbl_job_types (store_id, parent_id, name, description, image, status)
             VALUES (?, NULL, ?, ?, ?, ?)`,
            [
              dstId,
              orphan.name || "",
              orphan.description !== undefined ? orphan.description : null,
              orphan.image !== undefined ? orphan.image : null,
              orphan.status || "active",
            ]
          );
          const newJtId = Number(ins.insertId);
          jobTypeIdMap.set(Number(orphan.id), newJtId);
          parentJobTypeIdMap.set(Number(orphan.id), newJtId);
          counts.parentJobTypes++;
        }
      }
    }

    // 2. Service Items + Legacy Service Types & Categories (needed to keep FK / CSV links valid)
    if (opts.importServices) {
      // 2a. Legacy tbl_services_type (if present on source store)
      const [srcSvcTypes] = await dbConn.query(
        `SELECT id, services_type, status, sequence_no
         FROM tbl_services_type
         WHERE store_ID = ?
         ORDER BY sequence_no ASC, id ASC`,
        [String(srcId)]
      );
      for (const st of srcSvcTypes || []) {
        const [ins] = await dbConn.query(
          `INSERT INTO tbl_services_type (services_type, status, store_ID, sequence_no)
           VALUES (?, ?, ?, ?)`,
          [st.services_type || "", st.status !== undefined ? String(st.status) : "0", String(dstId), Number(st.sequence_no) || 0]
        );
        serviceTypeIdMap.set(Number(st.id), Number(ins.insertId));
        counts.serviceTypes++;
      }

      // 2b. Service categories & subcategories (if present on source store)
      const [srcCats] = await dbConn.query(
        `SELECT id, name, sequence_no, status
         FROM tbl_service_category
         WHERE store_ID = ? AND delete_flage = '0'
         ORDER BY sequence_no ASC, id ASC`,
        [String(srcId)]
      );
      for (const cat of srcCats || []) {
        const [ins] = await dbConn.query(
          `INSERT INTO tbl_service_category (name, sequence_no, status, store_ID, delete_flage)
           VALUES (?, ?, ?, ?, '0')`,
          [cat.name || "", Number(cat.sequence_no) || 0, cat.status !== undefined ? String(cat.status) : "0", String(dstId)]
        );
        categoryIdMap.set(Number(cat.id), Number(ins.insertId));
        counts.categories++;
      }

      const [srcSubcats] = await dbConn.query(
        `SELECT id, category_id, name, sequence_no, status
         FROM tbl_service_subcategory
         WHERE store_ID = ? AND delete_flage = '0'
         ORDER BY sequence_no ASC, id ASC`,
        [String(srcId)]
      );
      for (const sub of srcSubcats || []) {
        const mappedCat = sub.category_id ? categoryIdMap.get(Number(sub.category_id)) : null;
        if (!mappedCat) continue;
        const [ins] = await dbConn.query(
          `INSERT INTO tbl_service_subcategory (category_id, name, sequence_no, status, store_ID, delete_flage)
           VALUES (?, ?, ?, ?, ?, '0')`,
          [mappedCat, sub.name || "", Number(sub.sequence_no) || 0, sub.status !== undefined ? String(sub.status) : "0", String(dstId)]
        );
        subcategoryIdMap.set(Number(sub.id), Number(ins.insertId));
        counts.subcategories++;
      }

      // 2c. Clone tbl_services with smart services_type_id CSV remapping
      const [srcServices] = await dbConn.query(
        `SELECT id, category_id, subcategory_id, services_type_id, item_code, name, image,
                services_type_price, status, sequance_no, sequence_no,
                services_type_sequence, services_type_items, services_type_ready_time, no_of_items
         FROM tbl_services
         WHERE store_ID = ?
         ORDER BY sequence_no ASC, id ASC`,
        [String(srcId)]
      );

      for (const svc of srcServices || []) {
        const rawTypeTokens = String(svc.services_type_id || "")
          .split(",")
          .map((t) => parseInt(t.trim(), 10))
          .filter((n) => !isNaN(n) && n > 0);

        const allMatchParentJt =
          rawTypeTokens.length > 0 &&
          parentJobTypeIdMap.size > 0 &&
          rawTypeTokens.every((tid) => parentJobTypeIdMap.has(tid));

        const remappedTypeTokens = [];
        for (const tid of rawTypeTokens) {
          if (allMatchParentJt && parentJobTypeIdMap.has(tid)) {
            remappedTypeTokens.push(String(parentJobTypeIdMap.get(tid)));
          } else if (serviceTypeIdMap.has(tid)) {
            remappedTypeTokens.push(String(serviceTypeIdMap.get(tid)));
          } else if (parentJobTypeIdMap.has(tid)) {
            remappedTypeTokens.push(String(parentJobTypeIdMap.get(tid)));
          }
        }

        const newCatId = svc.category_id && categoryIdMap.has(Number(svc.category_id))
          ? categoryIdMap.get(Number(svc.category_id))
          : null;
        const newSubcatId = svc.subcategory_id && subcategoryIdMap.has(Number(svc.subcategory_id))
          ? subcategoryIdMap.get(Number(svc.subcategory_id))
          : null;

        const cleanSeq = Number(svc.sequence_no) || Number(svc.sequance_no) || 0;
        const cleanItems = parseInt(svc.no_of_items, 10) > 0 ? parseInt(svc.no_of_items, 10) : 1;

        const [ins] = await dbConn.query(
          `INSERT INTO tbl_services
            (store_ID, category_id, subcategory_id, services_type_id, item_code, name, image,
             services_type_price, status, sequance_no, sequence_no,
             services_type_sequence, services_type_items, services_type_ready_time, no_of_items)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            String(dstId),
            newCatId,
            newSubcatId,
            remappedTypeTokens.join(","),
            svc.item_code !== undefined ? svc.item_code : null,
            svc.name || "",
            svc.image || "",
            svc.services_type_price || "",
            svc.status !== undefined ? String(svc.status) : "0",
            cleanSeq,
            cleanSeq,
            svc.services_type_sequence || "",
            svc.services_type_items || "",
            svc.services_type_ready_time || "",
            cleanItems,
          ]
        );
        serviceIdMap.set(Number(svc.id), Number(ins.insertId));
        counts.services++;
      }
    }

    // 3. POS-2 Job Item Prices (requires both Job Types & Services to be cloned)
    if (opts.importJobPrices && opts.importJobTypes && opts.importServices && jobTypeIdMap.size > 0 && serviceIdMap.size > 0) {
      const [srcPrices] = await dbConn.query(
        `SELECT job_type_id, service_id, price
         FROM tbl_job_item_prices
         WHERE store_id = ? AND price > 0`,
        [srcId]
      );

      const batchValues = [];
      for (const p of srcPrices || []) {
        const newJt = jobTypeIdMap.get(Number(p.job_type_id));
        const newSvc = serviceIdMap.get(Number(p.service_id));
        const numPrice = Number(parseFloat(p.price));
        if (!newJt || !newSvc || !Number.isFinite(numPrice) || numPrice <= 0) continue;
        batchValues.push([dstId, newJt, newSvc, Number(numPrice.toFixed(2))]);
      }

      // Chunk bulk inserts in groups of 250
      for (let i = 0; i < batchValues.length; i += 250) {
        const chunk = batchValues.slice(i, i + 250);
        await dbConn.query(
          `INSERT INTO tbl_job_item_prices (store_id, job_type_id, service_id, price)
           VALUES ?
           ON DUPLICATE KEY UPDATE
             store_id = VALUES(store_id),
             price = VALUES(price),
             updated_at = CURRENT_TIMESTAMP`,
          [chunk]
        );
      }
      counts.jobItemPrices = batchValues.length;
    }

    // 4. Service Add-ons (+ POS-2 Job Addon Prices when Job Types & Job Prices are cloned)
    const addonIdMap = new Map();
    if (opts.importAddons) {
      const [srcAddons] = await dbConn.query(
        `SELECT id, addon, price, status FROM tbl_addons WHERE store_ID = ? ORDER BY id ASC`,
        [String(srcId)]
      );
      for (const a of srcAddons || []) {
        const [ins] = await dbConn.query(
          `INSERT INTO tbl_addons (addon, price, status, store_ID) VALUES (?, ?, ?, ?)`,
          [a.addon || "", Number(a.price) || 0, a.status !== undefined ? String(a.status) : "0", String(dstId)]
        );
        addonIdMap.set(Number(a.id), Number(ins.insertId));
        counts.addons++;
      }

      if (opts.importJobPrices && opts.importJobTypes && jobTypeIdMap.size > 0 && addonIdMap.size > 0) {
        await ensureJobAddonPricesTable();
        const [srcAddonPrices] = await dbConn.query(
          `SELECT job_type_id, addon_id, price
           FROM tbl_job_addon_prices
           WHERE store_id = ? AND price > 0`,
          [srcId]
        );
        const addonPriceBatch = [];
        for (const ap of srcAddonPrices || []) {
          const newJt = jobTypeIdMap.get(Number(ap.job_type_id));
          const newAddon = addonIdMap.get(Number(ap.addon_id));
          const numPrice = Number(parseFloat(ap.price));
          if (!newJt || !newAddon || !Number.isFinite(numPrice) || numPrice <= 0) continue;
          addonPriceBatch.push([dstId, newJt, newAddon, Number(numPrice.toFixed(2))]);
        }
        for (let i = 0; i < addonPriceBatch.length; i += 250) {
          const chunk = addonPriceBatch.slice(i, i + 250);
          await dbConn.query(
            `INSERT INTO tbl_job_addon_prices (store_id, job_type_id, addon_id, price)
             VALUES ?
             ON DUPLICATE KEY UPDATE
               store_id = VALUES(store_id),
               price = VALUES(price),
               updated_at = CURRENT_TIMESTAMP`,
            [chunk]
          );
        }
        counts.jobAddonPrices = addonPriceBatch.length;
      }
    }

    // 5. Garment Racks (optional)
    if (opts.importRacks) {
      const [srcRacks] = await dbConn.query(
        `SELECT rack_name FROM tbl_racks WHERE store_id = ? AND delet_flage = '0' ORDER BY id ASC`,
        [srcId]
      );
      for (const r of srcRacks || []) {
        await dbConn.query(
          `INSERT INTO tbl_racks (rack_name, store_id, delet_flage) VALUES (?, ?, '0')`,
          [r.rack_name || "", dstId]
        );
        counts.racks++;
      }
    }

    // 6. Payment Accounts (ALWAYS initialized with balance = 0 — zero financial leakage)
    if (opts.importAccounts) {
      const [srcAccounts] = await dbConn.query(
        `SELECT ac_name, ac_number, ac_decrip FROM tbl_account WHERE store_ID = ? AND delet_flage = '0' ORDER BY id ASC`,
        [String(srcId)]
      );
      for (const acc of srcAccounts || []) {
        await dbConn.query(
          `INSERT INTO tbl_account (ac_name, ac_number, ac_decrip, store_ID, balance, store_name, delet_flage)
           VALUES (?, ?, ?, ?, 0, ?, '0')`,
          [
            acc.ac_name || "",
            acc.ac_number || "N/A",
            acc.ac_decrip || "",
            String(dstId),
            targetStoreName || "",
          ]
        );
        counts.accounts++;
      }
    }

    // 7. Expense Category Types & Expense Categories (zero expenses copied)
    if (opts.importExpenseCategories) {
      const expTypeIdMap = new Map();
      const [srcExpTypes] = await dbConn.query(
        `SELECT id, type_name FROM tbl_exp_cat_type WHERE store_ID = ? AND delet_flage = '0' ORDER BY id ASC`,
        [String(srcId)]
      );
      for (const et of srcExpTypes || []) {
        const [ins] = await dbConn.query(
          `INSERT INTO tbl_exp_cat_type (type_name, delet_flage, store_ID) VALUES (?, '0', ?)`,
          [et.type_name || "", String(dstId)]
        );
        expTypeIdMap.set(Number(et.id), Number(ins.insertId));
        counts.expenseCategoryTypes++;
      }

      const [srcExpCats] = await dbConn.query(
        `SELECT exp_cat_type_id, cat_name FROM tbl_exp_cat WHERE store_ID = ? AND delet_flage = '0' ORDER BY id ASC`,
        [String(srcId)]
      );
      for (const ec of srcExpCats || []) {
        const mappedType = ec.exp_cat_type_id ? expTypeIdMap.get(Number(ec.exp_cat_type_id)) : null;
        await dbConn.query(
          `INSERT INTO tbl_exp_cat (exp_cat_type_id, cat_name, delet_flage, store_ID) VALUES (?, ?, '0', ?)`,
          [mappedType || 0, ec.cat_name || "", String(dstId)]
        );
        counts.expenseCategories++;
      }
    }

    // 8. Non-secret Operational POS & Ready Schedule Settings
    if (opts.importStoreSettings) {
      const [srcSettings] = await dbConn.query(
        `SELECT ready_lead_days, ready_cutoff_time, ready_time, ready_working_days,
                pos_image_size, show_pos_addon_total, default_payment_type
         FROM tbl_store WHERE id = ? LIMIT 1`,
        [srcId]
      );
      if (srcSettings && srcSettings.length > 0) {
        const s = srcSettings[0];
        await dbConn.query(
          `UPDATE tbl_store
           SET ready_lead_days = ?,
               ready_cutoff_time = ?,
               ready_time = ?,
               ready_working_days = ?,
               pos_image_size = ?,
               show_pos_addon_total = ?,
               default_payment_type = ?
           WHERE id = ?`,
          [
            s.ready_lead_days,
            s.ready_cutoff_time,
            s.ready_time,
            s.ready_working_days,
            s.pos_image_size,
            s.show_pos_addon_total,
            s.default_payment_type,
            dstId,
          ]
        );
        counts.storeSettingsCopied = true;
      }
    }

    if (manageTx) {
      await dbConn.commit();
    }

    return { success: true, counts };
  } catch (err) {
    if (manageTx) {
      try {
        await dbConn.rollback();
      } catch (rbErr) {
        console.error("storeCloneHelper rollback error:", rbErr.message);
      }
    }
    console.error("cloneStoreSetupData error:", err);
    return { success: false, message: err.message, counts };
  } finally {
    if (manageTx && dbConn) {
      dbConn.release();
    }
  }
}

function formatCloneSummaryMessage(sourceStoreName, counts) {
  if (!counts) return "";
  const parts = [];
  if (counts.parentJobTypes > 0) {
    parts.push(`${counts.parentJobTypes} Job Type${counts.parentJobTypes === 1 ? "" : "s"}`);
  }
  if (counts.subJobTypes > 0) {
    parts.push(`${counts.subJobTypes} Sub-Type${counts.subJobTypes === 1 ? "" : "s"}`);
  }
  if (counts.services > 0) {
    parts.push(`${counts.services} Service${counts.services === 1 ? "" : "s"}`);
  }
  if (counts.jobItemPrices > 0) {
    parts.push(`${counts.jobItemPrices} POS-2 Price${counts.jobItemPrices === 1 ? "" : "s"}`);
  }
  if (counts.addons > 0) {
    parts.push(`${counts.addons} Add-on${counts.addons === 1 ? "" : "s"}`);
  }
  if (counts.accounts > 0) {
    parts.push(`${counts.accounts} Account${counts.accounts === 1 ? "" : "s"}`);
  }
  if (counts.racks > 0) {
    parts.push(`${counts.racks} Rack${counts.racks === 1 ? "" : "s"}`);
  }
  if (counts.expenseCategories > 0 || counts.expenseCategoryTypes > 0) {
    parts.push(`${counts.expenseCategories + counts.expenseCategoryTypes} Expense Cat.`);
  }
  if (counts.storeSettingsCopied) {
    parts.push("POS/Schedule Settings");
  }
  if (parts.length === 0) return "";
  return ` Imported from ${sourceStoreName}: ${parts.join(", ")}.`;
}

module.exports = {
  getStoreCloneSummary,
  cloneStoreSetupData,
  formatCloneSummaryMessage,
};
