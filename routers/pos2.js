const express = require("express");
const router = express.Router();
const path = require("path");
const auth = require("../middelwer/auth");
const access = require("../middelwer/access");
const { mySqlQury } = require("../middelwer/db");
const {
  DataDelete,
  DataUpdate,
  DataInsert,
  DataFind,
} = require("../middelwer/databaseQurey");
const {
  getEffectiveReadySchedule,
  calculateReadyDateTime,
} = require("../middelwer/readyScheduleHelper");
const {
  attachPosImageMeta,
  getEffectivePosImageSize,
  getEffectiveShowPosAddonTotal,
} = require("../middelwer/posImageHelper");
const { getActiveGenders } = require("../middelwer/genderHelper");
const {
  parseItemAddons,
  calculateItemAddonLineTotal,
  recalcCartAddonAndTotals,
  recalcOrderAddonAndTotals,
} = require("../middelwer/itemAddonsHelper");
const { generateOrderId } = require("../middelwer/orderIdHelper");
const { resolveAddonsForJobTypeLineage } = require("../middelwer/addonJobPriceHelper");
const {
  ensureJobTypesSequenceSchema,
  compareJobTypesBySequence,
} = require("../middelwer/jobTypeOrderHelper");
const {
  requireStaffOrAdmin,
  resolveUserStoreScope: resolveSecStoreScope,
  canEditOrders,
  checkOrderFinancialEditable,
} = require("../middelwer/posSecurityHelper");

function canOverridePosPriceDiscount(accessdata) {
  if (!accessdata || accessdata.logas === "custmor") return false;
  if (accessdata.logas === "master" || accessdata.roll?.rollType === "master") {
    return true;
  }
  return Boolean(
    accessdata.roll?.pos_price_discount_override &&
      String(accessdata.roll.pos_price_discount_override).includes("edit")
  );
}

function buildJobTypeTreeWithPrices(rows) {
  const byId = new Map();
  const roots = [];

  for (const r of rows || []) {
    byId.set(Number(r.id), {
      id: Number(r.id),
      store_id: Number(r.store_id) || 0,
      parent_id: r.parent_id !== null && r.parent_id !== undefined ? Number(r.parent_id) : null,
      name: r.name || "",
      description: r.description || "",
      image: r.image || "",
      image_url: r.image ? `/uploads/job-types/${encodeURIComponent(path.basename(r.image))}` : "",
      sequence_no: Number(r.sequence_no) || 0,
      pricedCount: Number(r.priced_count) || 0,
      children: [],
      depth: 0,
      breadcrumb: [],
    });
  }

  for (const node of byId.values()) {
    const parentNode = node.parent_id !== null ? byId.get(node.parent_id) : null;
    if (parentNode && parentNode.id !== node.id && parentNode.store_id === node.store_id) {
      parentNode.children.push(node);
    } else {
      roots.push(node);
    }
  }

  function sortAndWalk(nodes, depth, ancestorTrail) {
    nodes.sort(compareJobTypesBySequence);
    for (const node of nodes) {
      node.depth = depth;
      node.breadcrumb = [...ancestorTrail, { id: node.id, name: node.name }];
      sortAndWalk(node.children, depth + 1, node.breadcrumb);
    }
  }

  sortAndWalk(roots, 0, []);
  return roots;
}

function buildJobTypeBreadcrumb(rows, targetId) {
  const byId = new Map();
  for (const r of rows || []) {
    byId.set(Number(r.id), {
      id: Number(r.id),
      parent_id: r.parent_id !== null && r.parent_id !== undefined ? Number(r.parent_id) : null,
      name: r.name || "",
    });
  }
  const chain = [];
  const visited = new Set();
  let cur = byId.get(Number(targetId));
  while (cur && !visited.has(cur.id)) {
    visited.add(cur.id);
    chain.unshift({ id: cur.id, name: cur.name });
    cur = cur.parent_id !== null ? byId.get(cur.parent_id) : null;
  }
  return chain;
}

async function fetchStoreJobTypesTree(storeId) {
  const safeStoreId = Number(storeId) || 0;
  if (safeStoreId <= 0) return { rows: [], tree: [] };

  await ensureJobTypesSequenceSchema();
  const rows = await mySqlQury(
    `SELECT jt.id, jt.store_id, jt.parent_id, jt.name, jt.description, jt.image, jt.status, jt.sequence_no,
            COALESCE(p.priced_count, 0) AS priced_count
     FROM tbl_job_types jt
     LEFT JOIN (
       SELECT jp.job_type_id, COUNT(*) AS priced_count
       FROM tbl_job_item_prices jp
       INNER JOIN tbl_services s ON jp.service_id = s.id
       WHERE jp.store_id = ? AND jp.price > 0 AND s.store_ID = ? AND s.status = '0'
       GROUP BY jp.job_type_id
     ) p ON p.job_type_id = jt.id
     WHERE jt.store_id = ? AND LOWER(TRIM(jt.status)) = 'active'
     ORDER BY jt.sequence_no ASC, jt.name ASC, jt.id ASC`,
    [safeStoreId, String(safeStoreId), safeStoreId]
  );

  const tree = buildJobTypeTreeWithPrices(rows);
  return { rows, tree };
}

function collectActiveSubtreeJobTypes(rows, rootJobTypeId) {
  const safeRootId = Number(rootJobTypeId) || 0;
  if (safeRootId <= 0) return { ids: [], orderedNodes: [] };

  const byId = new Map();
  const childrenByParent = new Map();

  for (const r of rows || []) {
    const node = {
      id: Number(r.id),
      parent_id: r.parent_id !== null && r.parent_id !== undefined ? Number(r.parent_id) : null,
      name: r.name || "",
      store_id: Number(r.store_id) || 0,
      sequence_no: Number(r.sequence_no) || 0,
    };
    byId.set(node.id, node);
    if (node.parent_id !== null && node.parent_id !== node.id) {
      if (!childrenByParent.has(node.parent_id)) {
        childrenByParent.set(node.parent_id, []);
      }
      childrenByParent.get(node.parent_id).push(node);
    }
  }

  for (const list of childrenByParent.values()) {
    list.sort(compareJobTypesBySequence);
  }

  const orderedNodes = [];
  const visited = new Set();

  function walk(nodeId) {
    if (visited.has(nodeId)) return;
    visited.add(nodeId);
    const node = byId.get(nodeId);
    if (node) {
      orderedNodes.push(node);
    } else if (nodeId === safeRootId) {
      orderedNodes.push({ id: safeRootId, parent_id: null, name: "", store_id: 0 });
    }
    const kids = childrenByParent.get(nodeId) || [];
    for (const k of kids) {
      walk(k.id);
    }
  }

  walk(safeRootId);
  return {
    ids: orderedNodes.map((n) => n.id),
    orderedNodes,
  };
}

async function fetchPricedServicesForJobType(storeId, jobTypeId, preloadedJtRows = null) {
  const safeStoreId = Number(storeId) || 0;
  const safeJtId = Number(jobTypeId) || 0;
  if (safeStoreId <= 0 || safeJtId <= 0) {
    return { services: [], posImageSize: "medium", subTypeFilters: [], hasSubTypeItems: false };
  }

  await ensureJobTypesSequenceSchema();
  const jtRows = Array.isArray(preloadedJtRows)
    ? preloadedJtRows
    : await mySqlQury(
        `SELECT id, store_id, parent_id, name, status, sequence_no
         FROM tbl_job_types
         WHERE store_id = ? AND LOWER(TRIM(status)) = 'active'
         ORDER BY sequence_no ASC, name ASC, id ASC`,
        [safeStoreId]
      );

  const { ids: subtreeIds, orderedNodes } = collectActiveSubtreeJobTypes(jtRows, safeJtId);
  const queryIds = subtreeIds.length > 0 ? subtreeIds : [safeJtId];
  const placeholders = queryIds.map(() => "?").join(",");

  const services = await mySqlQury(
    `SELECT s.*,
            jp.price AS job_item_price,
            jp.job_type_id AS item_job_type_id,
            jt.name AS item_job_type_name
     FROM tbl_services s
     INNER JOIN tbl_job_item_prices jp
       ON jp.service_id = s.id
      AND jp.job_type_id IN (${placeholders})
      AND jp.store_id = ?
      AND jp.price > 0
     INNER JOIN tbl_job_types jt
       ON jt.id = jp.job_type_id
      AND LOWER(TRIM(jt.status)) = 'active'
     WHERE s.store_ID = ? AND s.status = '0'
     ORDER BY CASE WHEN jp.job_type_id = ? THEN 0 ELSE 1 END,
              jt.sequence_no ASC,
              jt.name ASC,
              s.sequence_no ASC,
              s.name ASC,
              s.id ASC`,
    [...queryIds, safeStoreId, String(safeStoreId), safeJtId]
  );

  const countByJtId = new Map();
  for (const svc of services) {
    const itemJtId = Number(svc.item_job_type_id) || safeJtId;
    svc.item_job_type_id = itemJtId;
    svc.item_job_type_name = svc.item_job_type_name || "";
    svc.is_sub_type = itemJtId !== safeJtId;
    countByJtId.set(itemJtId, (countByJtId.get(itemJtId) || 0) + 1);
  }

  const subTypeFilters = [];
  for (const node of orderedNodes) {
    const cnt = countByJtId.get(node.id) || 0;
    if (cnt > 0) {
      subTypeFilters.push({
        id: node.id,
        name: node.name || "",
        sequence_no: Number(node.sequence_no) || 0,
        count: cnt,
        isParent: node.id === safeJtId,
      });
    }
  }
  const hasSubTypeItems = subTypeFilters.some((f) => !f.isParent);

  const posImageSize = await getEffectivePosImageSize(safeStoreId);
  await attachPosImageMeta(services, safeStoreId, posImageSize);
  return { services, posImageSize, subTypeFilters, hasSubTypeItems };
}

async function getStoreScopedCustomers(storeId) {
  if (!storeId || storeId == "0" || storeId == "") return [];
  return await DataFind(`
    SELECT 
      tbl_customer.id, 
      tbl_customer.name, 
      tbl_customer.first_name, 
      tbl_customer.last_name, 
      tbl_customer.number, 
      tbl_customer.email, 
      tbl_customer.username, 
      tbl_customer.customer_type, 
      tbl_customer.address, 
      tbl_customer.city, 
      tbl_customer.state, 
      tbl_customer.zipcode, 
      tbl_customer.memo, 
      tbl_customer.taxnumber, 
      tbl_customer.communication_preference_id,
      tbl_customer.sms_opt_in,
      COALESCE(tbl_communication_preferences.code, 'not_set') AS communication_preference_code,
      COALESCE(tbl_communication_preferences.name, 'Not Set') AS communication_preference_name,
      tbl_store.name AS store_name,
      COALESCE(ord_stats.total_orders, 0) AS total_orders,
      COALESCE(ord_stats.unpaid_orders, 0) AS unpaid_orders,
      COALESCE(ord_stats.unpaid_amount, 0) AS unpaid_amount
    FROM tbl_customer
    LEFT JOIN tbl_store ON tbl_customer.store_ID = tbl_store.id
    LEFT JOIN tbl_communication_preferences ON tbl_customer.communication_preference_id = tbl_communication_preferences.id
    LEFT JOIN (
      SELECT 
        customer_id,
        COUNT(CASE WHEN COALESCE(order_status, 1) NOT IN (6, 8) THEN 1 END) AS total_orders,
        COALESCE(SUM(CASE WHEN COALESCE(order_status, 1) NOT IN (6, 8) AND balance_amount > 0 THEN 1 ELSE 0 END), 0) AS unpaid_orders,
        COALESCE(SUM(CASE WHEN COALESCE(order_status, 1) NOT IN (6, 8) AND balance_amount > 0 THEN balance_amount ELSE 0 END), 0) AS unpaid_amount
      FROM tbl_order
      GROUP BY customer_id
    ) ord_stats ON ord_stats.customer_id = tbl_customer.id
    WHERE 
      tbl_customer.approved = 1 
      AND tbl_customer.delet_flage = 0 
      AND tbl_customer.store_ID = '${storeId}'
      AND LOWER(COALESCE(tbl_customer.name, '')) NOT LIKE '%walk%in%'
      AND LOWER(COALESCE(tbl_customer.name, '')) NOT LIKE '%walkin%'
    ORDER BY tbl_customer.last_name ASC, tbl_customer.first_name ASC, tbl_customer.name ASC
  `);
}

async function resolveUserStoreScope(req) {
  const { id, roll, store, loginas } = req.user;
  const accessdata = await access(req.user);

  if (accessdata.roll?.rollType === "customer" || loginas == 0) {
    const canRead = Boolean(accessdata.roll?.pos && accessdata.roll.pos.includes("read"));
    const customerData = await DataFind(
      `SELECT store_ID, reffstore FROM tbl_customer WHERE id = ${Number(id) || 0} LIMIT 1`
    );
    let resolvedStore =
      customerData.length > 0 && customerData[0].store_ID && String(customerData[0].store_ID) !== "0"
        ? Number(customerData[0].store_ID)
        : customerData.length > 0 && customerData[0].reffstore && String(customerData[0].reffstore) !== "0"
          ? Number(customerData[0].reffstore)
          : Number(store) || 0;
    if (!resolvedStore) {
      const defStore = await DataFind("SELECT id FROM tbl_store WHERE status=1 AND delete_flage=0 ORDER BY id ASC LIMIT 1");
      resolvedStore = defStore.length > 0 ? Number(defStore[0].id) : 1;
    }
    return { accessdata, isMaster: false, isCustomer: true, isStaff: false, assignedStoreId: resolvedStore, canRead };
  }

  const [adminData, rolldetail] = await Promise.all([
    mySqlQury("SELECT store_ID, is_staff FROM tbl_admin WHERE id = ? LIMIT 1", [id]),
    mySqlQury(
      `SELECT sr.*, r.roll_status, r.rollType
       FROM tbl_staff_roll sr
       JOIN tbl_roll r ON sr.main_roll_id = r.id
       WHERE sr.id = ? LIMIT 1`,
      [roll]
    ),
  ]);

  const a0 = adminData && adminData.length > 0 ? adminData[0] : {};
  const r0 = rolldetail && rolldetail.length > 0 ? rolldetail[0] : {};
  const canRead = Boolean(r0.pos && String(r0.pos).includes("read"));
  const isStaff = a0.is_staff !== undefined && String(a0.is_staff) !== "0";
  const isMaster =
    r0.rollType === "master" &&
    !isStaff &&
    (!a0.store_ID || String(a0.store_ID) === "0" || String(a0.store_ID).trim() === "");

  const assignedStoreId =
    a0.store_ID && String(a0.store_ID) !== "0" && String(a0.store_ID).trim() !== ""
      ? Number(a0.store_ID)
      : store && String(store) !== "0"
        ? Number(store)
        : 0;

  return { accessdata, isMaster, isCustomer: false, isStaff, assignedStoreId, canRead };
}

// =====================================================================
// GET /pos-2 — POS-2 Screen (Job-Type First Flow)
// =====================================================================
router.get("/", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);

    let orderid = await generateOrderId();
    let login,
      service_list = [],
      storeList = [],
      ismulty = false,
      customerList = [],
      cartservice = [],
      cart,
      addonlist = [],
      isStaff = false,
      staffStoreId = null,
      staffStoreName = "",
      targetStoreId = 0,
      showStoreSelect = false,
      assignedStoreName = "",
      isMaster = false,
      isDefaultCustomerEnabled = false;

    if (
      accessdata.roll.rollType == "customer" &&
      accessdata.roll.pos.includes("read")
    ) {
      login = "customer";
      const customerData = await DataFind(
        `SELECT tbl_customer.id, tbl_customer.name, tbl_customer.number, tbl_customer.email, tbl_customer.store_ID, tbl_customer.reffstore, tbl_customer.customer_type,
                tbl_customer.communication_preference_id, tbl_customer.sms_opt_in,
                COALESCE(tbl_communication_preferences.code, 'not_set') AS communication_preference_code,
                COALESCE(tbl_communication_preferences.name, 'Not Set') AS communication_preference_name
         FROM tbl_customer
         LEFT JOIN tbl_communication_preferences ON tbl_customer.communication_preference_id = tbl_communication_preferences.id
         WHERE tbl_customer.id = ${id}`
      );
      customerList =
        customerData.length > 0
          ? customerData
          : [{ id, name: "Customer", number: "", email: "", customer_type: "Counter • Counter" }];

      let resolvedStore =
        customerData.length > 0 && customerData[0].store_ID && String(customerData[0].store_ID) !== "0" && String(customerData[0].store_ID).trim() !== ""
          ? String(customerData[0].store_ID)
          : customerData.length > 0 && customerData[0].reffstore && String(customerData[0].reffstore) !== "0" && String(customerData[0].reffstore).trim() !== ""
            ? String(customerData[0].reffstore)
            : store && String(store) !== "0" && String(store).trim() !== ""
              ? String(store)
              : "";

      if (!resolvedStore) {
        const defaultStore = await DataFind(
          "SELECT id, name FROM tbl_store WHERE status=1 AND delete_flage=0 ORDER BY id ASC LIMIT 1"
        );
        resolvedStore = defaultStore.length > 0 ? String(defaultStore[0].id) : "1";
      }

      targetStoreId = resolvedStore;
      showStoreSelect = false;

      const storeDetails = await DataFind(
        `SELECT id, name, tax_percent FROM tbl_store WHERE id = '${targetStoreId}'`
      );
      assignedStoreName = storeDetails.length > 0 ? storeDetails[0].name : "Main Store";
      const taxValue = storeDetails.length > 0 ? storeDetails[0].tax_percent || 0 : 0;
      storeList = await DataFind(
        "SELECT id, name, override_rate_percent FROM tbl_store WHERE status=1 AND delete_flage=0"
      );

      const cartdata = await DataFind(
        "SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'"
      );

      if (cartdata.length > 0 && cartdata[0].order_id && String(cartdata[0].store_id) === String(targetStoreId)) {
        orderid = cartdata[0].order_id;
      } else {
        orderid = await generateOrderId(targetStoreId);
      }

      if (cartdata.length > 0) {
        const currentCartStore = String(cartdata[0].store_id || "0");
        if (currentCartStore !== String(targetStoreId)) {
          if (cartdata[0].service_list_id && cartdata[0].service_list_id !== "0") {
            const oldIds = cartdata[0].service_list_id.split(",").filter((x) => x && x !== "0").join(",");
            if (oldIds) {
              await DataDelete("tbl_cart_servicelist", `id IN (${oldIds})`, req.hostname, req.protocol);
            }
          }
          await DataUpdate(
            `tbl_cart`,
            `order_id='${orderid}', store_id='${targetStoreId}', customer_id='${id}', tax='${taxValue}', job_type_id=NULL, service_list_id='0', sub_total=0, addon_id=0, addon_price=0, extra_discount=0, coupon_id=0, coupon_discount=0, tax_amount=0, gross_total=0, paid_amount=0, balance=0`,
            `created_by='${loginas},${id}'`,
            req.hostname,
            req.protocol
          );
        } else {
          await DataUpdate(
            `tbl_cart`,
            `order_id='${orderid}', tax='${taxValue}', store_id='${targetStoreId}', customer_id='${id}'`,
            `created_by='${loginas},${id}'`,
            req.hostname,
            req.protocol
          );
        }
      } else {
        await DataInsert(
          `tbl_cart`,
          `created_by, store_id, customer_id, order_id, tax`,
          `'${loginas},${id}', '${targetStoreId}', ${id}, '${orderid}', '${taxValue}'`,
          req.hostname,
          req.protocol
        );
      }

      cart = await DataFind(
        "SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'"
      );
      addonlist = await DataFind(
        "SELECT * FROM tbl_addons WHERE status=0 AND store_ID=" + targetStoreId
      );

      if (cart.length > 0 && cart[0].service_list_id && cart[0].service_list_id !== "0") {
        cartservice = await DataFind(
          "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
            cart[0].service_list_id +
            "')"
        );
      }
    } else {
      const adminData = await DataFind(
        `SELECT store_ID, is_staff FROM tbl_admin WHERE id = ${id}`
      );
      isStaff = adminData.length > 0 && adminData[0].is_staff != 0;
      const assignedStore =
        adminData.length > 0 && adminData[0].store_ID && String(adminData[0].store_ID) !== "0"
          ? String(adminData[0].store_ID)
          : store
            ? String(store)
            : "";

      const rolldetail = await DataFind(`
        SELECT sr.*, r.roll_status, r.rollType 
        FROM tbl_staff_roll sr
        JOIN tbl_roll r ON sr.main_roll_id = r.id
        WHERE sr.id = ${roll}
      `);

      if (
        !rolldetail ||
        rolldetail.length === 0 ||
        !rolldetail[0].pos ||
        !rolldetail[0].pos.includes("read")
      ) {
        req.flash("error", "You Are Not Authorized For this");
        return res.redirect(req.get("Referrer") || "/");
      }

      isMaster =
        rolldetail.length > 0 &&
        rolldetail[0].rollType === "master" &&
        !isStaff &&
        (!adminData[0] || !adminData[0].store_ID || String(adminData[0].store_ID) === "0");

      const multiy = await DataFind("SELECT type, customer_selection FROM tbl_master_shop");
      ismulty = multiy[0].type == 1;
      storeList = await DataFind(
        "SELECT id, name, override_rate_percent FROM tbl_store WHERE status=1 AND delete_flage=0"
      );

      if (isMaster) {
        showStoreSelect = true;
        login = "master";
        targetStoreId = 0;
      } else {
        showStoreSelect = false;
        login = "store";
        targetStoreId = assignedStore;
        staffStoreId = assignedStore;
        if (assignedStore) {
          const sName = await DataFind(`SELECT name FROM tbl_store WHERE id = '${assignedStore}'`);
          if (sName.length > 0) {
            assignedStoreName = sName[0].name;
            staffStoreName = sName[0].name;
          }
        }
      }

      let taxVal = 0;
      if (targetStoreId && targetStoreId != 0) {
        const taxData = await DataFind("SELECT tax_percent FROM tbl_store WHERE id=" + targetStoreId);
        taxVal = taxData.length > 0 ? taxData[0].tax_percent : 0;
      }

      const cartdata = await DataFind(
        "SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'"
      );

      // For Master Admin who already has an active cart with items + store_id, preserve store on refresh
      if (isMaster && cartdata.length > 0 && cartdata[0].store_id && String(cartdata[0].store_id) !== "0" && cartdata[0].service_list_id && String(cartdata[0].service_list_id) !== "0") {
        targetStoreId = String(cartdata[0].store_id);
        const taxData = await DataFind("SELECT tax_percent FROM tbl_store WHERE id=" + targetStoreId);
        taxVal = taxData.length > 0 ? taxData[0].tax_percent : 0;
      }

      if (cartdata.length > 0 && cartdata[0].order_id && String(cartdata[0].store_id) === String(targetStoreId)) {
        orderid = cartdata[0].order_id;
      } else if (targetStoreId && targetStoreId != 0) {
        orderid = await generateOrderId(targetStoreId);
      }

      if (cartdata.length > 0) {
        const storeChanged = String(cartdata[0].store_id || "0") !== String(targetStoreId);
        await DataUpdate(
          `tbl_cart`,
          `order_id='${orderid}', store_id='${targetStoreId}', tax=${taxVal}${storeChanged ? ", job_type_id=NULL" : ""}`,
          `created_by='${loginas},${id}'`,
          req.hostname,
          req.protocol
        );
      } else {
        await DataInsert(
          `tbl_cart`,
          `created_by, order_id, store_id, tax, customer_id`,
          `'${loginas},${id}', '${orderid}', '${targetStoreId}', ${taxVal}, '0'`,
          req.hostname,
          req.protocol
        );
      }

      cart = await DataFind(
        "SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'"
      );

      // Never auto-assign a walk-in/default customer; clear invalid or legacy walk-in cart customer
      if (cart && cart.length > 0 && cart[0].customer_id && Number(cart[0].customer_id) > 0) {
        const currentCus = await DataFind(
          `SELECT id, name, delet_flage FROM tbl_customer WHERE id = ? LIMIT 1`,
          [parseInt(cart[0].customer_id, 10) || 0]
        );
        const c0 = currentCus && currentCus.length > 0 ? currentCus[0] : null;
        const lowerName = c0 ? String(c0.name || "").trim().toLowerCase() : "";
        if (
          !c0 ||
          String(c0.delet_flage) === "1" ||
          lowerName.includes("walk in") ||
          lowerName.includes("walk-in") ||
          lowerName.includes("walkin")
        ) {
          await DataUpdate(
            `tbl_cart`,
            `customer_id='0'`,
            `created_by='${loginas},${id}'`,
            req.hostname,
            req.protocol
          );
          cart[0].customer_id = 0;
        }
      }

      if (targetStoreId && targetStoreId != 0) {
        customerList = await getStoreScopedCustomers(targetStoreId);
        if (
          cart &&
          cart.length > 0 &&
          Number(cart[0].customer_id) > 0 &&
          !customerList.some((c) => String(c.id) === String(cart[0].customer_id))
        ) {
          await DataUpdate(
            `tbl_cart`,
            `customer_id='0'`,
            `created_by='${loginas},${id}'`,
            req.hostname,
            req.protocol
          );
          cart[0].customer_id = 0;
        }
        addonlist = await DataFind("SELECT * FROM tbl_addons WHERE status=0 AND store_ID=" + targetStoreId);
        if (cart[0].service_list_id && cart[0].service_list_id !== "0") {
          cartservice = await DataFind(
            "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
              cart[0].service_list_id +
              "')"
          );
        }
      }
    }

    if (!cart || cart.length === 0) {
      return res.status(400).send("Cart not found");
    }

    orderid = cart[0].order_id;
    const splite_id = orderid.split(/[A-Za-z]/).join("");

    const readySchedule = await getEffectiveReadySchedule(targetStoreId);
    let storePrinterConfig = null;
    let overrideRatePercent = 10;
    if (targetStoreId && targetStoreId != 0) {
      const spRows = await DataFind(
        `SELECT printing_server_url, invoice_printer_name, invoice_printer_format, tag_printer_name, tag_printer_format, silent_print_enabled, printer_auto_cut, printer_open_cash_drawer, printer_copies, override_rate_percent FROM tbl_store WHERE id = '${targetStoreId}' LIMIT 1`
      );
      if (spRows.length > 0) {
        storePrinterConfig = spRows[0];
        if (spRows[0].override_rate_percent !== undefined && spRows[0].override_rate_percent !== null) {
          overrideRatePercent = parseFloat(spRows[0].override_rate_percent);
        }
      }
    }

    if (
      !cart[0].delivery_date ||
      String(cart[0].delivery_date).slice(0, 10) === String(cart[0].order_date).slice(0, 10)
    ) {
      const autoReady = calculateReadyDateTime(cart[0].order_date || new Date(), readySchedule);
      cart[0].delivery_date = autoReady.combinedTimestamp;
      await DataUpdate(
        `tbl_cart`,
        `delivery_date='${autoReady.combinedTimestamp}'`,
        `created_by='${loginas},${id}'`,
        req.hostname,
        req.protocol
      );
    }

    const customer_types = await DataFind("SELECT * FROM tbl_customer_type WHERE status = 1 ORDER BY id ASC");
    const communication_preferences = await DataFind(
      "SELECT * FROM tbl_communication_preferences WHERE status = 1 ORDER BY sort_order ASC"
    ).catch(() => []);

    // POS-2 Specific: Load Job Types Tree & Priced Services for Active Job Type
    const posImageSize = await getEffectivePosImageSize(targetStoreId);
    const showPosAddonTotal = await getEffectiveShowPosAddonTotal(targetStoreId);
    let jobTypeRows = [];
    let jobTypeTree = [];
    let activeJobType = null;
    let activeJobTypeBreadcrumb = [];
    let subTypeFilters = [];
    let hasSubTypeItems = false;

    if (targetStoreId && Number(targetStoreId) > 0) {
      const jtBundle = await fetchStoreJobTypesTree(targetStoreId);
      jobTypeRows = jtBundle.rows;
      jobTypeTree = jtBundle.tree;

      const cartJtId = cart[0].job_type_id ? Number(cart[0].job_type_id) : 0;
      if (cartJtId > 0) {
        const matched = jobTypeRows.find((r) => Number(r.id) === cartJtId);
        if (matched) {
          const pricedResult = await fetchPricedServicesForJobType(targetStoreId, cartJtId, jobTypeRows);
          service_list = pricedResult.services || [];
          subTypeFilters = pricedResult.subTypeFilters || [];
          hasSubTypeItems = Boolean(pricedResult.hasSubTypeItems);
          activeJobType = {
            id: Number(matched.id),
            name: matched.name,
            pricedCount: service_list.length,
            store_id: Number(matched.store_id),
          };
          activeJobTypeBreadcrumb = buildJobTypeBreadcrumb(jobTypeRows, cartJtId);
        } else {
          // Stale job_type_id from another store or deleted/inactive job type
          await mySqlQury("UPDATE tbl_cart SET job_type_id = NULL WHERE created_by = ?", [`${loginas},${id}`]);
          cart[0].job_type_id = null;
        }
      }
    }

    // Always require BOTH Job Type and Customer before starting a new order on POS-2
    const hasValidSelectedCustomer =
      login === "customer" ||
      Boolean(
        cart[0] &&
          Number(cart[0].customer_id) > 0 &&
          customerList.some((c) => String(c.id) === String(cart[0].customer_id))
      );
    const shouldOpenJobTypeModal = !activeJobType || !hasValidSelectedCustomer || cartservice.length === 0;
    const genderList = await getActiveGenders();

    return res.render("pos", {
      isPos2: true,
      posBaseUrl: "/pos-2",
      genderList,
      jobTypeTree,
      activeJobType,
      activeJobTypeBreadcrumb,
      subTypeFilters,
      hasSubTypeItems,
      shouldOpenJobTypeModal,
      posImageSize,
      storePrinterConfig,
      showPosAddonTotal,
      overrideRatePercent,
      canOverridePriceDiscount: canOverridePosPriceDiscount(accessdata),
      login,
      storeList,
      customer_types,
      communication_preferences: communication_preferences || [],
      service_list,
      ismulty,
      customerList,
      addonlist,
      cartservice,
      cart: cart[0],
      accessdata,
      readySchedule,
      isStaff,
      staffStoreId,
      staffStoreName,
      showStoreSelect,
      assignedStoreId: targetStoreId,
      assignedStoreName,
      isMaster,
      isDefaultCustomerEnabled,
      language: req.language_data,
      language_name: req.language_name,
      splite_id,
    });
  } catch (error) {
    console.error("Error in GET /pos-2:", error);
    return res.status(500).send("Internal Server Error");
  }
});

// =====================================================================
// GET /pos-2/job-types/:storeId — Fetch Active Job Types Tree w/ Counts
// =====================================================================
router.get("/job-types/:storeId", auth, async (req, res) => {
  try {
    const scope = await resolveUserStoreScope(req);
    if (!scope.canRead) {
      return res.status(403).json({ success: false, message: "Not authorized.", jobTypeTree: [] });
    }

    const targetStoreId = scope.isMaster
      ? Number(req.params.storeId) || 0
      : scope.assignedStoreId;

    if (!Number.isInteger(targetStoreId) || targetStoreId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid store ID.", jobTypeTree: [] });
    }

    const { tree } = await fetchStoreJobTypesTree(targetStoreId);
    return res.status(200).json({
      success: true,
      store_id: targetStoreId,
      jobTypeTree: tree,
    });
  } catch (error) {
    console.error("Error in GET /pos-2/job-types/:storeId:", error);
    return res.status(500).json({ success: false, message: "Failed to load job types.", jobTypeTree: [] });
  }
});

// =====================================================================
// POST /pos-2/select-job-type — Confirm Job Type & Load Priced Services
// =====================================================================
router.post("/select-job-type", auth, async (req, res) => {
  try {
    const { id, loginas } = req.user;
    const scope = await resolveUserStoreScope(req);
    if (!scope.canRead) {
      return res.status(403).json({ success: false, message: "Not authorized." });
    }

    const jobTypeId = Number(req.body.job_type_id);
    if (!Number.isInteger(jobTypeId) || jobTypeId <= 0) {
      return res.status(400).json({ success: false, message: "Please select a valid Job Type." });
    }

    const jtRows = await mySqlQury(
      "SELECT id, store_id, parent_id, name, status FROM tbl_job_types WHERE id = ? LIMIT 1",
      [jobTypeId]
    );
    if (!jtRows || jtRows.length === 0) {
      return res.status(404).json({ success: false, message: "Job Type not found." });
    }

    const jt = jtRows[0];
    if (String(jt.status || "").trim().toLowerCase() !== "active") {
      return res.status(400).json({ success: false, message: "Selected Job Type is inactive." });
    }

    const targetStoreId = Number(jt.store_id);
    if (!scope.isMaster && targetStoreId !== scope.assignedStoreId) {
      return res.status(403).json({ success: false, message: "Selected Job Type belongs to another store." });
    }

    const { rows: storeJtRows } = await fetchStoreJobTypesTree(targetStoreId);
    const {
      services = [],
      posImageSize,
      subTypeFilters = [],
      hasSubTypeItems = false,
    } = await fetchPricedServicesForJobType(targetStoreId, jobTypeId, storeJtRows);

    // Edit Order Mode: switch right-side catalog to selected Job Type without clearing existing order items
    const editOrderId = Number(req.body.order_id) || 0;
    if (editOrderId > 0) {
      const orderRows = await mySqlQury("SELECT id, store_id FROM tbl_order WHERE id = ? LIMIT 1", [editOrderId]);
      if (!orderRows || orderRows.length === 0) {
        return res.status(404).json({ success: false, message: "Order not found." });
      }
      if (Number(orderRows[0].store_id) !== targetStoreId) {
        return res.status(403).json({ success: false, message: "Selected Job Type does not belong to this order's store." });
      }
      const breadcrumb = buildJobTypeBreadcrumb(storeJtRows, jobTypeId);
      return res.status(200).json({
        success: true,
        cartCleared: false,
        activeJobType: {
          id: jobTypeId,
          name: jt.name,
          store_id: targetStoreId,
          pricedCount: services.length,
        },
        breadcrumb,
        subTypeFilters,
        hasSubTypeItems,
        service_list: services,
        pos_image_size: posImageSize,
        loginas,
      });
    }

    const createdByKey = `${loginas},${id}`;
    const cartRows = await mySqlQury("SELECT * FROM tbl_cart WHERE created_by = ? LIMIT 1", [createdByKey]);
    if (!cartRows || cartRows.length === 0) {
      return res.status(400).json({ success: false, message: "Active cart not found. Please reload POS-2." });
    }

    const cartRow = cartRows[0];
    const existingIds = String(cartRow.service_list_id || "")
      .split(",")
      .map((x) => x.trim())
      .filter((x) => x && x !== "0");
    const hasCartItems = existingIds.length > 0;
    const isDifferentJobType = Number(cartRow.job_type_id || 0) !== jobTypeId;
    const clearRequested =
      req.body.clear_cart === true ||
      String(req.body.clear_cart || "").toLowerCase() === "true" ||
      String(req.body.clear_cart || "") === "1";

    if (hasCartItems && isDifferentJobType && !clearRequested) {
      return res.status(409).json({
        success: false,
        requiresClear: true,
        message: "Your cart has items from another Job Type. Clear the cart to switch?",
      });
    }

    // Optional atomic customer selection on Confirm (persists customer_id + order_type with job_type_id)
    const reqCustomerId = Number(req.body.customer_id) || 0;
    let selectedCustomer = null;
    let customerStats = null;
    let resolvedCustomerIdForCart = Number(cartRow.customer_id) || 0;
    let resolvedOrderTypeForCart = cartRow.order_type || "Counter • Counter";
    let shouldPersistCustomer = false;

    if (!scope.isCustomer && reqCustomerId > 0) {
      const custRows = await mySqlQury(
        `SELECT c.id, c.name, c.first_name, c.last_name, c.number, c.email,
                c.store_ID, c.customer_type, c.memo,
                c.communication_preference_id, c.sms_opt_in,
                COALESCE(cp.code, 'not_set') AS communication_preference_code,
                COALESCE(cp.name, 'Not Set') AS communication_preference_name
         FROM tbl_customer c
         LEFT JOIN tbl_communication_preferences cp ON cp.id = c.communication_preference_id
         WHERE c.id = ? AND c.delet_flage = 0 AND c.approved = 1
         LIMIT 1`,
        [reqCustomerId]
      );
      const validCust = custRows && custRows.length > 0 ? custRows[0] : null;
      const lowerCustName = validCust ? String(validCust.name || "").trim().toLowerCase() : "";
      const isWalkIn =
        lowerCustName.includes("walk in") ||
        lowerCustName.includes("walk-in") ||
        lowerCustName.includes("walkin");

      if (!validCust || isWalkIn || String(validCust.store_ID) !== String(targetStoreId)) {
        return res.status(400).json({
          success: false,
          requiresCustomer: true,
          message: "Please select a valid active customer for this store.",
        });
      }

      resolvedCustomerIdForCart = Number(validCust.id);
      resolvedOrderTypeForCart = validCust.customer_type || "Counter • Counter";
      shouldPersistCustomer = true;
      selectedCustomer = {
        id: resolvedCustomerIdForCart,
        name: validCust.name || "",
        first_name: validCust.first_name || "",
        last_name: validCust.last_name || "",
        number: validCust.number || "",
        email: validCust.email || "",
        customer_type: resolvedOrderTypeForCart,
      };

      const orderStatsRows = await mySqlQury(
        `SELECT
           COUNT(CASE WHEN COALESCE(order_status, 1) NOT IN (6, 8) THEN 1 END) AS total_orders,
           COALESCE(SUM(CASE WHEN COALESCE(order_status, 1) NOT IN (6, 8) AND balance_amount > 0 THEN 1 ELSE 0 END), 0) AS unpaid_orders,
           COALESCE(SUM(CASE WHEN COALESCE(order_status, 1) NOT IN (6, 8) AND balance_amount > 0 THEN balance_amount ELSE 0 END), 0) AS unpaid_amount
         FROM tbl_order
         WHERE customer_id = ?`,
        [resolvedCustomerIdForCart]
      );
      const os0 = orderStatsRows && orderStatsRows.length > 0 ? orderStatsRows[0] : {};
      customerStats = {
        total_orders: parseInt(os0.total_orders, 10) || 0,
        unpaid_orders: parseInt(os0.unpaid_orders, 10) || 0,
        unpaid_amount: parseFloat(os0.unpaid_amount) || 0,
        memo: validCust.memo || "",
        communication_preference_id: validCust.communication_preference_id || null,
        communication_preference_code: validCust.communication_preference_code || "not_set",
        communication_preference_name: validCust.communication_preference_name || "Not Set",
        sms_opt_in: Number(validCust.sms_opt_in) === 1,
      };
    }

    let cartCleared = false;
    if (hasCartItems && clearRequested) {
      await mySqlQury("DELETE FROM tbl_cart_servicelist WHERE id IN (?)", [existingIds.map(Number)]);
      if (shouldPersistCustomer) {
        await mySqlQury(
          `UPDATE tbl_cart
           SET service_list_id = '0',
               addon_id = '0',
               addon_price = 0,
               extra_discount = 0,
               coupon_id = '0',
               coupon_discount = 0,
               sub_total = 0,
               tax_amount = 0,
               gross_total = 0,
               paid_amount = 0,
               balance = 0,
               job_type_id = ?,
               customer_id = ?,
               order_type = ?
           WHERE created_by = ?`,
          [jobTypeId, String(resolvedCustomerIdForCart), resolvedOrderTypeForCart, createdByKey]
        );
      } else {
        await mySqlQury(
          `UPDATE tbl_cart
           SET service_list_id = '0',
               addon_id = '0',
               addon_price = 0,
               extra_discount = 0,
               coupon_id = '0',
               coupon_discount = 0,
               sub_total = 0,
               tax_amount = 0,
               gross_total = 0,
               paid_amount = 0,
               balance = 0,
               job_type_id = ?
           WHERE created_by = ?`,
          [jobTypeId, createdByKey]
        );
      }
      cartCleared = true;
    } else if (shouldPersistCustomer) {
      await mySqlQury(
        "UPDATE tbl_cart SET job_type_id = ?, customer_id = ?, order_type = ? WHERE created_by = ?",
        [jobTypeId, String(resolvedCustomerIdForCart), resolvedOrderTypeForCart, createdByKey]
      );
    } else {
      await mySqlQury(
        "UPDATE tbl_cart SET job_type_id = ? WHERE created_by = ?",
        [jobTypeId, createdByKey]
      );
    }

    const updatedCartRows = await mySqlQury("SELECT * FROM tbl_cart WHERE created_by = ? LIMIT 1", [createdByKey]);

    const updatedCart = updatedCartRows[0];
    let updatedCartService = [];
    if (updatedCart && updatedCart.service_list_id && String(updatedCart.service_list_id) !== "0") {
      updatedCartService = await DataFind(
        "SELECT * FROM tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
          updatedCart.service_list_id +
          "')"
      );
    }

    const breadcrumb = buildJobTypeBreadcrumb(storeJtRows, jobTypeId);

    return res.status(200).json({
      success: true,
      cartCleared,
      activeJobType: {
        id: jobTypeId,
        name: jt.name,
        store_id: targetStoreId,
        pricedCount: services.length,
      },
      breadcrumb,
      subTypeFilters,
      hasSubTypeItems,
      service_list: services,
      pos_image_size: posImageSize,
      cart: updatedCart,
      cartservice: updatedCartService,
      selectedCustomer,
      customerStats,
      customer_type: resolvedOrderTypeForCart,
      loginas,
    });
  } catch (error) {
    console.error("Error in POST /pos-2/select-job-type:", error);
    return res.status(500).json({ success: false, message: "Failed to select Job Type." });
  }
});

// =====================================================================
// POST /pos-2/direct-add — Direct One-Click Add to Cart w/ DB Price
// =====================================================================
router.post("/direct-add", auth, async (req, res) => {
  try {
    const { id, loginas } = req.user;
    const scope = await resolveUserStoreScope(req);
    if (!scope.canRead) {
      return res.status(403).json({ success: false, message: "Not authorized." });
    }

    const serviceId = Number(req.body.service_id);
    if (!Number.isInteger(serviceId) || serviceId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid service item." });
    }

    // Edit Order Mode: add/increment item directly on existing tbl_order
    const editOrderId = Number(req.body.order_id) || 0;
    if (editOrderId > 0) {
      const orderRows = await mySqlQury("SELECT * FROM tbl_order WHERE id = ? LIMIT 1", [editOrderId]);
      if (!orderRows || orderRows.length === 0) {
        return res.status(404).json({ success: false, message: "Order not found." });
      }
      const orderRow = orderRows[0];
      const orderStoreId = Number(orderRow.store_id) || 0;
      if (!scope.isMaster && scope.assignedStoreId > 0 && orderStoreId !== scope.assignedStoreId) {
        return res.status(403).json({ success: false, message: "Not authorized to edit orders from another store." });
      }
      const secScope = await resolveSecStoreScope(req.user, scope.accessdata);
      if (!canEditOrders(scope.accessdata, secScope)) {
        return res.status(403).json({ success: false, message: "You do not have permission to edit orders." });
      }
      const editLock = checkOrderFinancialEditable(orderRow, secScope);
      if (!editLock.allowed) {
        return res.status(403).json({ success: false, message: editLock.message });
      }

      const jobTypeId = Number(req.body.job_type_id) || Number(orderRow.job_type_id) || 0;
      if (jobTypeId <= 0) {
        return res.status(400).json({ success: false, message: "Please select a Job Type first." });
      }

      const pricedRows = await mySqlQury(
        `SELECT jp.price,
                s.id AS service_id, s.name AS service_name, s.image AS service_img, s.no_of_items,
                jt.id AS job_type_id, jt.name AS job_type_name
         FROM tbl_job_item_prices jp
         INNER JOIN tbl_services s ON jp.service_id = s.id
         INNER JOIN tbl_job_types jt ON jp.job_type_id = jt.id
         WHERE jp.job_type_id = ?
           AND jp.service_id = ?
           AND jp.store_id = ?
           AND jp.price > 0
           AND s.store_ID = ?
           AND s.status = '0'
           AND LOWER(TRIM(jt.status)) = 'active'
         LIMIT 1`,
        [jobTypeId, serviceId, orderStoreId, String(orderStoreId)]
      );

      if (!pricedRows || pricedRows.length === 0) {
        return res.status(404).json({
          success: false,
          message: "This service item does not have a valid price configured for the selected Job Type.",
        });
      }

      const item = pricedRows[0];
      const itemPrice = Number(Number(item.price).toFixed(2));
      const servicePieces = parseInt(item.no_of_items, 10) > 0 ? parseInt(item.no_of_items, 10) : 1;
      const storeRows = await mySqlQury("SELECT shop_commission FROM tbl_store WHERE id = ? LIMIT 1", [orderStoreId]);
      const shopCommission = storeRows && storeRows.length > 0 ? (Number(storeRows[0].shop_commission) || 0) : 0;

      const existingIds = String(orderRow.service_list || "")
        .split(",")
        .map((s) => parseInt(s.trim(), 10))
        .filter((n) => Number.isInteger(n) && n > 0);

      let existingMatch = null;
      if (existingIds.length > 0) {
        const placeholders = existingIds.map(() => "?").join(",");
        const matchRows = await mySqlQury(
          `SELECT * FROM tbl_cart_servicelist
           WHERE id IN (${placeholders})
             AND service_id = ?
             AND service_type_id = ?
           ORDER BY id DESC
           LIMIT 1`,
          [...existingIds, String(item.service_id), String(item.job_type_id)]
        );
        if (matchRows && matchRows.length > 0) {
          existingMatch = matchRows[0];
        }
      }

      let targetRowId;
      let newQuantity = 1;
      let priceDelta = itemPrice;
      let wasIncremented = false;

      if (existingMatch) {
        targetRowId = existingMatch.id;
        newQuantity = (parseInt(existingMatch.service_quntity, 10) || 1) + 1;
        priceDelta = Number(Number(existingMatch.service_type_price || itemPrice).toFixed(2));
        wasIncremented = true;

        const existingAddons = parseItemAddons(existingMatch.addons_json);
        const { lineTotal: updatedAddonLineTotal } = calculateItemAddonLineTotal(existingAddons, newQuantity);

        await mySqlQury(
          "UPDATE tbl_cart_servicelist SET service_quntity = ?, addon_price = ? WHERE id = ?",
          [newQuantity, updatedAddonLineTotal, targetRowId]
        );

        await mySqlQury(
          `UPDATE tbl_order
           SET sub_total = ROUND(sub_total + ?, 2),
               tax_amount = ROUND(GREATEST(0, sub_total + addon_price - coupon_discount) * (COALESCE(tax, 0) / 100), 2),
               gross_total = ROUND(GREATEST(0, sub_total + tax_amount + addon_price - coupon_discount - extra_discount), 2),
               balance_amount = ROUND(GREATEST(0, gross_total - paid_amount), 2),
               master_comission = ROUND((gross_total * ?) / 100, 2)
           WHERE id = ?`,
          [priceDelta, shopCommission, editOrderId]
        );

        if (existingAddons.length > 0 || Number(existingMatch.addon_price) > 0) {
          await recalcOrderAddonAndTotals(editOrderId, req.hostname, req.protocol);
        }
      } else {
        const insertResult = await mySqlQury(
          `INSERT INTO tbl_cart_servicelist
             (service_id, service_type_id, service_type_price, original_rate, item_value,
              service_quntity, service_color, service_name, service_type_name, service_img,
              no_of_items, garment_pattern, gender)
           VALUES (?, ?, ?, ?, 0, 1, '#000000', ?, ?, ?, ?, 'Solid', 'None')`,
          [
            String(item.service_id),
            String(item.job_type_id),
            itemPrice,
            itemPrice,
            item.service_name || "",
            item.job_type_name || "",
            item.service_img || "default.png",
            servicePieces,
          ]
        );
        targetRowId = insertResult.insertId;
        const updatedListStr = [...existingIds, targetRowId].join(",");

        await mySqlQury(
          `UPDATE tbl_order
           SET service_list = ?,
               job_type_id = COALESCE(NULLIF(job_type_id, 0), ?),
               sub_total = ROUND(sub_total + ?, 2),
               tax_amount = ROUND(GREATEST(0, sub_total + addon_price - coupon_discount) * (COALESCE(tax, 0) / 100), 2),
               gross_total = ROUND(GREATEST(0, sub_total + tax_amount + addon_price - coupon_discount - extra_discount), 2),
               balance_amount = ROUND(GREATEST(0, gross_total - paid_amount), 2),
               master_comission = ROUND((gross_total * ?) / 100, 2)
           WHERE id = ?`,
          [updatedListStr, jobTypeId, priceDelta, shopCommission, editOrderId]
        );
      }

      const updatedOrderRows = await mySqlQury("SELECT * FROM tbl_order WHERE id = ? LIMIT 1", [editOrderId]);
      const updatedOrder = updatedOrderRows[0];
      const cartservice = updatedOrder.service_list
        ? await DataFind(
            "SELECT * FROM tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
              updatedOrder.service_list +
              "')"
          )
        : [];
      const cartPayload = {
        ...updatedOrder,
        balance: Number(updatedOrder.balance_amount) || 0,
      };

      return res.status(200).json({
        success: true,
        cart: cartPayload,
        order_date: updatedOrder,
        cartservice,
        loginas,
        addedItem: {
          id: targetRowId,
          service_id: item.service_id,
          service_name: item.service_name,
          job_type_name: item.job_type_name,
          price: priceDelta,
          quantity: newQuantity,
          incremented: wasIncremented,
        },
      });
    }

    const createdByKey = `${loginas},${id}`;
    const cartRows = await mySqlQury("SELECT * FROM tbl_cart WHERE created_by = ? LIMIT 1", [createdByKey]);
    if (!cartRows || cartRows.length === 0) {
      return res.status(400).json({ success: false, message: "Active cart not found." });
    }

    const cartRow = cartRows[0];
    const targetStoreId = scope.isMaster ? Number(cartRow.store_id) || 0 : scope.assignedStoreId;
    if (targetStoreId <= 0) {
      return res.status(400).json({ success: false, message: "Please select a store first." });
    }

    const jobTypeId = Number(req.body.job_type_id) || Number(cartRow.job_type_id) || 0;
    if (jobTypeId <= 0) {
      return res.status(400).json({ success: false, requiresJobType: true, message: "Please select a Job Type first." });
    }

    // Enforce rule: a new order cannot begin until BOTH Job Type and Customer are selected
    const reqCustomerId = Number(req.body.customer_id) || 0;
    const effectiveCustomerId = scope.isCustomer
      ? Number(id) || 0
      : (reqCustomerId > 0 ? reqCustomerId : (Number(cartRow.customer_id) || 0));

    if (effectiveCustomerId <= 0) {
      return res.status(400).json({
        success: false,
        requiresCustomer: true,
        message: "Please select both a Service and a Customer to start a new order.",
      });
    }

    if (!scope.isCustomer) {
      const custRows = await mySqlQury(
        `SELECT id, name, store_ID, customer_type
         FROM tbl_customer
         WHERE id = ? AND delet_flage = 0 AND approved = 1
         LIMIT 1`,
        [effectiveCustomerId]
      );
      const validCust = custRows && custRows.length > 0 ? custRows[0] : null;
      const lowerCustName = validCust ? String(validCust.name || "").trim().toLowerCase() : "";
      const isWalkIn =
        lowerCustName.includes("walk in") ||
        lowerCustName.includes("walk-in") ||
        lowerCustName.includes("walkin");

      if (!validCust || isWalkIn || String(validCust.store_ID) !== String(targetStoreId)) {
        return res.status(400).json({
          success: false,
          requiresCustomer: true,
          message: "Please select a valid active customer for this store before starting the order.",
        });
      }

      if (Number(cartRow.customer_id) !== effectiveCustomerId) {
        const custType = validCust.customer_type || cartRow.order_type || "Counter • Counter";
        await mySqlQury(
          "UPDATE tbl_cart SET customer_id = ?, order_type = ? WHERE created_by = ?",
          [String(effectiveCustomerId), custType, createdByKey]
        );
        cartRow.customer_id = effectiveCustomerId;
      }
    }

    // Authoritatively look up service + price + job type from DB (never trust client price)
    const pricedRows = await mySqlQury(
      `SELECT jp.price,
              s.id AS service_id, s.name AS service_name, s.image AS service_img, s.no_of_items,
              jt.id AS job_type_id, jt.name AS job_type_name
       FROM tbl_job_item_prices jp
       INNER JOIN tbl_services s ON jp.service_id = s.id
       INNER JOIN tbl_job_types jt ON jp.job_type_id = jt.id
       WHERE jp.job_type_id = ?
         AND jp.service_id = ?
         AND jp.store_id = ?
         AND jp.price > 0
         AND s.store_ID = ?
         AND s.status = '0'
         AND LOWER(TRIM(jt.status)) = 'active'
       LIMIT 1`,
      [jobTypeId, serviceId, targetStoreId, String(targetStoreId)]
    );

    if (!pricedRows || pricedRows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "This service item does not have a valid price configured for the selected Job Type.",
      });
    }

    const item = pricedRows[0];
    const itemPrice = Number(Number(item.price).toFixed(2));
    const servicePieces = parseInt(item.no_of_items, 10) > 0 ? parseInt(item.no_of_items, 10) : 1;

    // Check if this service item (for the active job type) is already in the cart -> increment qty
    const existingIds = String(cartRow.service_list_id || "")
      .split(",")
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => Number.isInteger(n) && n > 0);

    let existingMatch = null;
    if (existingIds.length > 0) {
      const placeholders = existingIds.map(() => "?").join(",");
      const matchRows = await mySqlQury(
        `SELECT * FROM tbl_cart_servicelist
         WHERE id IN (${placeholders})
           AND service_id = ?
           AND service_type_id = ?
         ORDER BY id DESC
         LIMIT 1`,
        [...existingIds, String(item.service_id), String(item.job_type_id)]
      );
      if (matchRows && matchRows.length > 0) {
        existingMatch = matchRows[0];
      }
    }

    let targetRowId;
    let newQuantity = 1;
    let priceDelta = itemPrice;
    let wasIncremented = false;

    if (existingMatch) {
      targetRowId = existingMatch.id;
      newQuantity = (parseInt(existingMatch.service_quntity, 10) || 1) + 1;
      priceDelta = Number(Number(existingMatch.service_type_price || itemPrice).toFixed(2));
      wasIncremented = true;

      const existingAddons = parseItemAddons(existingMatch.addons_json);
      const { lineTotal: updatedAddonLineTotal } = calculateItemAddonLineTotal(existingAddons, newQuantity);

      await mySqlQury(
        `UPDATE tbl_cart_servicelist
         SET service_quntity = ?, addon_price = ?
         WHERE id = ?`,
        [newQuantity, updatedAddonLineTotal, targetRowId]
      );

      await mySqlQury(
        `UPDATE tbl_cart
         SET job_type_id = COALESCE(NULLIF(job_type_id, 0), ?),
             sub_total = ROUND(sub_total + ?, 2),
             tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * (COALESCE(tax, 0) / 100), 2),
             gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
             balance = ROUND(gross_total - paid_amount, 2)
         WHERE created_by = ?`,
        [jobTypeId, priceDelta, createdByKey]
      );

      if (existingAddons.length > 0 || Number(existingMatch.addon_price) > 0) {
        await recalcCartAddonAndTotals(createdByKey, req.hostname, req.protocol);
      }
    } else {
      const insertResult = await mySqlQury(
        `INSERT INTO tbl_cart_servicelist
           (service_id, service_type_id, service_type_price, original_rate, item_value,
            service_quntity, service_color, service_name, service_type_name, service_img,
            no_of_items, garment_pattern, gender)
         VALUES (?, ?, ?, ?, 0, 1, '#000000', ?, ?, ?, ?, 'Solid', 'None')`,
        [
          String(item.service_id),
          String(item.job_type_id),
          itemPrice,
          itemPrice,
          item.service_name || "",
          item.job_type_name || "",
          item.service_img || "default.png",
          servicePieces,
        ]
      );

      targetRowId = insertResult.insertId;

      await mySqlQury(
        `UPDATE tbl_cart
         SET job_type_id = COALESCE(NULLIF(job_type_id, 0), ?),
             service_list_id = CONCAT(service_list_id, ',', ?),
             sub_total = ROUND(sub_total + ?, 2),
             tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * (COALESCE(tax, 0) / 100), 2),
             gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
             balance = ROUND(gross_total - paid_amount, 2)
         WHERE created_by = ?`,
        [jobTypeId, targetRowId, priceDelta, createdByKey]
      );
    }

    const updatedCartRows = await mySqlQury("SELECT * FROM tbl_cart WHERE created_by = ? LIMIT 1", [createdByKey]);
    const updatedCart = updatedCartRows[0];
    const cartservice = await DataFind(
      "SELECT * FROM tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        updatedCart.service_list_id +
        "')"
    );

    return res.status(200).json({
      success: true,
      cart: updatedCart,
      cartservice,
      loginas,
      addedItem: {
        id: targetRowId,
        service_id: item.service_id,
        service_name: item.service_name,
        job_type_name: item.job_type_name,
        price: priceDelta,
        quantity: newQuantity,
        incremented: wasIncremented,
      },
    });
  } catch (error) {
    console.error("Error in POST /pos-2/direct-add:", error);
    return res.status(500).json({ success: false, message: "Failed to add item to cart." });
  }
});

// =====================================================================
// GET /pos-2/item-addons — Strict Lineage-Filtered Addons for a Cart Item
// =====================================================================
router.get("/item-addons", auth, async (req, res) => {
  try {
    const { id, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (!requireStaffOrAdmin(req, res, accessdata, { json: true })) return;
    const isMaster = Boolean(accessdata?.logas === "master" || accessdata?.roll?.rollType === "master");

    const orderId = parseInt(req.query.order_id, 10) || 0;
    const serviceListId = parseInt(req.query.service_list_id, 10) || 0;
    let itemJobTypeId = parseInt(req.query.job_type_id, 10) || 0;
    let fallbackJobTypeId = parseInt(req.query.fallback_job_type_id, 10) || 0;
    let targetStoreId = 0;

    if (orderId > 0) {
      const ordRows = await mySqlQury(
        "SELECT id, store_id, job_type_id FROM tbl_order WHERE id = ? LIMIT 1",
        [orderId]
      );
      if (ordRows && ordRows.length > 0) {
        targetStoreId = Number(ordRows[0].store_id) || 0;
        if (!fallbackJobTypeId && ordRows[0].job_type_id) {
          fallbackJobTypeId = Number(ordRows[0].job_type_id) || 0;
        }
      }
    } else {
      const createdByKey = `${loginas},${id}`;
      const cartRows = await mySqlQury(
        "SELECT store_id, job_type_id FROM tbl_cart WHERE created_by = ? LIMIT 1",
        [createdByKey]
      );
      if (cartRows && cartRows.length > 0) {
        targetStoreId = Number(cartRows[0].store_id) || 0;
        if (!fallbackJobTypeId && cartRows[0].job_type_id) {
          fallbackJobTypeId = Number(cartRows[0].job_type_id) || 0;
        }
      }
    }

    const reqStoreId = parseInt(req.query.store_id, 10) || 0;
    if (isMaster && reqStoreId > 0) {
      targetStoreId = reqStoreId;
    } else if (!targetStoreId) {
      targetStoreId = Number(store) || 0;
    }

    if (!itemJobTypeId && serviceListId > 0) {
      const itemRows = await mySqlQury(
        "SELECT service_type_id FROM tbl_cart_servicelist WHERE id = ? LIMIT 1",
        [serviceListId]
      );
      if (itemRows && itemRows.length > 0) {
        itemJobTypeId = parseInt(itemRows[0].service_type_id, 10) || 0;
      }
    }

    const { addons, lineageLabel } = await resolveAddonsForJobTypeLineage({
      storeId: targetStoreId,
      itemJobTypeId,
      fallbackJobTypeId,
    });

    return res.status(200).json({
      success: true,
      store_id: targetStoreId,
      item_job_type_id: itemJobTypeId,
      fallback_job_type_id: fallbackJobTypeId,
      lineage_label: lineageLabel,
      addons,
    });
  } catch (error) {
    console.error("Error in GET /pos-2/item-addons:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load addons for this job type.",
      addons: [],
    });
  }
});

// =====================================================================
// GET /pos-2/find-order — Lookup Order(s) by Order #, Customer Name, or Phone
// =====================================================================
router.get("/find-order", auth, async (req, res) => {
  try {
    const { store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (Number(loginas) === 0 || accessdata?.logas === "custmor") {
      return res.status(403).json({
        success: false,
        found: false,
        orders: [],
        message: "You are not authorized to search orders.",
      });
    }

    const rawQuery = String(req.query.q || req.query.order_no || "").trim();
    const cleanQuery = rawQuery.replace(/^#+/, "").trim();
    const modeParam = String(req.query.mode || "").trim().toLowerCase();
    const isAutocompleteMode = modeParam === "autocomplete";
    const isMultiMode = modeParam === "multi";

    if (!cleanQuery) {
      return res.status(400).json({
        success: false,
        found: false,
        orders: [],
        message: "Please enter an order number to search.",
      });
    }

    const isMaster = Boolean(accessdata?.logas === "master" || accessdata?.roll?.rollType === "master");
    const reqStoreId = parseInt(req.query.store_id, 10) || 0;
    const scopedStoreId = isMaster ? reqStoreId : (Number(store) || 0);

    const mapOrderRow = (ord) => {
      const f = String(ord.first_name || "").trim();
      const l = String(ord.last_name || "").trim();
      const customerName = l && f ? `${l}, ${f}` : String(ord.customer_name || "").trim();
      return {
        id: Number(ord.id),
        order_id: String(ord.order_id || ""),
        store_id: Number(ord.store_id) || 0,
        customer_id: Number(ord.customer_id) || 0,
        customer_name: customerName,
        customer_phone: String(ord.customer_phone || ""),
        order_date: ord.order_date || "",
        order_status: ord.order_status,
        status_name: String(ord.status_name || "Pending"),
        job_type_name: String(ord.job_type_name || ""),
        gross_total: Number(ord.gross_total) || 0,
        balance_amount: Number(ord.balance_amount) || 0,
        editUrl: `/admin/edit/${ord.id}`,
      };
    };

    if (isAutocompleteMode || isMultiMode) {
      const likeTerm = `%${cleanQuery}%`;
      const prefixTerm = `${cleanQuery}%`;
      const digitsOnly = cleanQuery.replace(/\D/g, "");
      const hasNumericId = /^\d+$/.test(cleanQuery);

      const whereParts = [];
      const params = [];

      if (!isMaster) {
        whereParts.push("o.store_id = ?");
        params.push(scopedStoreId);
      } else if (scopedStoreId > 0) {
        whereParts.push("o.store_id = ?");
        params.push(scopedStoreId);
      }

      const matchClauses = [
        "LOWER(TRIM(COALESCE(o.order_id, ''))) LIKE LOWER(?)",
      ];
      params.push(likeTerm);

      if (hasNumericId) {
        matchClauses.push("o.id = ?");
        params.push(parseInt(cleanQuery, 10));
      }

      if (isMultiMode) {
        matchClauses.push(
          "LOWER(COALESCE(c.name, '')) LIKE LOWER(?)",
          "LOWER(COALESCE(c.first_name, '')) LIKE LOWER(?)",
          "LOWER(COALESCE(c.last_name, '')) LIKE LOWER(?)",
          "LOWER(CONCAT_WS(' ', COALESCE(c.first_name, ''), COALESCE(c.last_name, ''))) LIKE LOWER(?)",
          "LOWER(CONCAT_WS(', ', COALESCE(c.last_name, ''), COALESCE(c.first_name, ''))) LIKE LOWER(?)",
          "COALESCE(c.number, '') LIKE ?"
        );
        params.push(likeTerm, likeTerm, likeTerm, likeTerm, likeTerm, likeTerm);

        if (digitsOnly.length >= 3) {
          matchClauses.push(
            "REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(c.number, ''), '-', ''), ' ', ''), '(', ''), ')', ''), '+', '') LIKE ?"
          );
          params.push(`%${digitsOnly}%`);
        }
      }

      whereParts.push(`(${matchClauses.join(" OR ")})`);

      const orderByParams = [cleanQuery, prefixTerm];
      const limitNum = isAutocompleteMode ? 12 : 15;
      const rows = await mySqlQury(
        `SELECT o.id, o.order_id, o.store_id, o.customer_id, o.order_status,
                DATE_FORMAT(o.order_date, '%Y-%m-%d') AS order_date,
                o.gross_total, o.balance_amount,
                COALESCE(c.name, '') AS customer_name,
                COALESCE(c.first_name, '') AS first_name,
                COALESCE(c.last_name, '') AS last_name,
                COALESCE(c.number, '') AS customer_phone,
                COALESCE(os.status, 'Pending') AS status_name,
                COALESCE(jt.name, '') AS job_type_name
         FROM tbl_order o
         LEFT JOIN tbl_customer c ON c.id = o.customer_id
         LEFT JOIN tbl_orderstatus os ON os.id = o.order_status
         LEFT JOIN tbl_job_types jt ON jt.id = o.job_type_id
         WHERE ${whereParts.join(" AND ")}
         ORDER BY (LOWER(TRIM(COALESCE(o.order_id, ''))) = LOWER(?)) DESC,
                  (LOWER(TRIM(COALESCE(o.order_id, ''))) LIKE LOWER(?)) DESC,
                  o.id DESC
         LIMIT ${limitNum}`,
        [...params, ...orderByParams]
      );

      const orders = (rows || []).map(mapOrderRow);
      if (orders.length > 0) {
        return res.status(200).json({
          success: true,
          found: true,
          multiple: orders.length > 1,
          order: orders[0],
          editUrl: orders[0].editUrl,
          orders,
        });
      }

      return res.status(200).json({
        success: true,
        found: false,
        multiple: false,
        orders: [],
        searchedOrderNo: cleanQuery,
        message: `No order found matching "${cleanQuery}".`,
      });
    }

    let rows = [];
    if (isMaster) {
      rows = await mySqlQury(
        `SELECT o.id, o.order_id, o.store_id, o.customer_id, o.order_status,
                DATE_FORMAT(o.order_date, '%Y-%m-%d') AS order_date,
                o.gross_total, o.balance_amount,
                COALESCE(c.name, '') AS customer_name,
                COALESCE(c.first_name, '') AS first_name,
                COALESCE(c.last_name, '') AS last_name,
                COALESCE(c.number, '') AS customer_phone,
                COALESCE(os.status, 'Pending') AS status_name,
                COALESCE(jt.name, '') AS job_type_name
         FROM tbl_order o
         LEFT JOIN tbl_customer c ON c.id = o.customer_id
         LEFT JOIN tbl_orderstatus os ON os.id = o.order_status
         LEFT JOIN tbl_job_types jt ON jt.id = o.job_type_id
         WHERE LOWER(TRIM(o.order_id)) = LOWER(?)
         ORDER BY (o.store_id = ?) DESC, o.id DESC
         LIMIT 1`,
        [cleanQuery, scopedStoreId]
      );
      if ((!rows || rows.length === 0) && /^\d+$/.test(cleanQuery)) {
        rows = await mySqlQury(
          `SELECT o.id, o.order_id, o.store_id, o.customer_id, o.order_status,
                  DATE_FORMAT(o.order_date, '%Y-%m-%d') AS order_date,
                  o.gross_total, o.balance_amount,
                  COALESCE(c.name, '') AS customer_name,
                  COALESCE(c.first_name, '') AS first_name,
                  COALESCE(c.last_name, '') AS last_name,
                  COALESCE(c.number, '') AS customer_phone,
                  COALESCE(os.status, 'Pending') AS status_name,
                  COALESCE(jt.name, '') AS job_type_name
           FROM tbl_order o
           LEFT JOIN tbl_customer c ON c.id = o.customer_id
           LEFT JOIN tbl_orderstatus os ON os.id = o.order_status
           LEFT JOIN tbl_job_types jt ON jt.id = o.job_type_id
           WHERE o.id = ?
           LIMIT 1`,
          [parseInt(cleanQuery, 10)]
        );
      }
    } else {
      rows = await mySqlQury(
        `SELECT o.id, o.order_id, o.store_id, o.customer_id, o.order_status,
                DATE_FORMAT(o.order_date, '%Y-%m-%d') AS order_date,
                o.gross_total, o.balance_amount,
                COALESCE(c.name, '') AS customer_name,
                COALESCE(c.first_name, '') AS first_name,
                COALESCE(c.last_name, '') AS last_name,
                COALESCE(c.number, '') AS customer_phone,
                COALESCE(os.status, 'Pending') AS status_name,
                COALESCE(jt.name, '') AS job_type_name
         FROM tbl_order o
         LEFT JOIN tbl_customer c ON c.id = o.customer_id
         LEFT JOIN tbl_orderstatus os ON os.id = o.order_status
         LEFT JOIN tbl_job_types jt ON jt.id = o.job_type_id
         WHERE o.store_id = ?
           AND LOWER(TRIM(o.order_id)) = LOWER(?)
         ORDER BY o.id DESC
         LIMIT 1`,
        [scopedStoreId, cleanQuery]
      );
      if ((!rows || rows.length === 0) && /^\d+$/.test(cleanQuery)) {
        rows = await mySqlQury(
          `SELECT o.id, o.order_id, o.store_id, o.customer_id, o.order_status,
                  DATE_FORMAT(o.order_date, '%Y-%m-%d') AS order_date,
                  o.gross_total, o.balance_amount,
                  COALESCE(c.name, '') AS customer_name,
                  COALESCE(c.first_name, '') AS first_name,
                  COALESCE(c.last_name, '') AS last_name,
                  COALESCE(c.number, '') AS customer_phone,
                  COALESCE(os.status, 'Pending') AS status_name,
                  COALESCE(jt.name, '') AS job_type_name
           FROM tbl_order o
           LEFT JOIN tbl_customer c ON c.id = o.customer_id
           LEFT JOIN tbl_orderstatus os ON os.id = o.order_status
           LEFT JOIN tbl_job_types jt ON jt.id = o.job_type_id
           WHERE o.store_id = ? AND o.id = ?
           LIMIT 1`,
          [scopedStoreId, parseInt(cleanQuery, 10)]
        );
      }
    }

    if (rows && rows.length > 0) {
      const ord = mapOrderRow(rows[0]);
      return res.status(200).json({
        success: true,
        found: true,
        multiple: false,
        order: ord,
        orders: [ord],
        editUrl: ord.editUrl,
      });
    }

    return res.status(200).json({
      success: true,
      found: false,
      multiple: false,
      orders: [],
      searchedOrderNo: cleanQuery,
      message: `No order found matching "${cleanQuery}".`,
    });
  } catch (error) {
    console.error("Error in GET /pos-2/find-order:", error);
    return res.status(500).json({
      success: false,
      found: false,
      orders: [],
      message: "Failed to search for order. Please try again.",
    });
  }
});

// =====================================================================
// GET /pos-2/rules-guide — In-App Printable POS Rules & Operations Manual
// =====================================================================
router.get("/rules-guide", auth, async (req, res) => {
  try {
    const accessdata = await access(req.user);
    if (!requireStaffOrAdmin(req, res, accessdata, { json: false, redirectTo: "/" })) {
      return;
    }

    const secScope = await resolveSecStoreScope(req.user, accessdata);
    const userRoleLabel = secScope.isMaster
      ? "Master Admin"
      : secScope.isStoreOwner
      ? "Store Admin"
      : "Staff / Cashier";

    const canViewAuditReport = Boolean(
      secScope.isMaster ||
        secScope.isStoreOwner ||
        String(accessdata?.roll?.financial_reports || "").includes("read")
    );

    const canOverridePrice = canOverridePosPriceDiscount(accessdata);
    const canCollectPayment = Boolean(
      secScope.isMaster ||
        secScope.isStoreOwner ||
        String(accessdata?.roll?.order_payment_collect || "").includes("write") ||
        String(accessdata?.roll?.order_payment_collect || "").includes("edit")
    );

    return res.render("pos_rules_guide", {
      accessdata,
      userRoleLabel,
      isMasterRole: secScope.isMaster,
      isStoreAdminRole: secScope.isStoreOwner,
      isStaffRole: secScope.isStaff,
      canViewAuditReport,
      canOverridePrice,
      canCollectPayment,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("Error in GET /pos-2/rules-guide:", error);
    req.flash("error", "Unable to load the POS Rules Guide. Please try again.");
    return res.redirect("/index");
  }
});

router._helpers = {
  buildJobTypeTreeWithPrices,
  buildJobTypeBreadcrumb,
  collectActiveSubtreeJobTypes,
  fetchStoreJobTypesTree,
  fetchPricedServicesForJobType,
};

module.exports = router;
