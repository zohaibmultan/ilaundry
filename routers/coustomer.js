const express = require("express");
const router = express.Router();
const auth = require("../middelwer/auth");
const access = require("../middelwer/access");
const bcrypt = require('bcrypt')
var {DataDelete,DataUpdate,DataInsert,DataFind} = require("../middelwer/databaseQurey")
const { mySqlQury } = require("../middelwer/db");

const { paginateDataTable } = require("../middelwer/dataTableHelper");
const { dispatchCustomerNotification, getCustomerCommunicationLogs } = require("../services/notificationService");
const {
  normalizePhoneDigits,
  findActiveCustomerByPhone,
  findActiveAdminPhoneOrUsernameConflict,
} = require("../middelwer/customerPhoneHelper");

function wantsJsonResponse(req) {
  return Boolean(
    req.xhr ||
      (req.headers &&
        typeof req.headers.accept === "string" &&
        req.headers.accept.includes("application/json"))
  );
}

let customerCreatedAtReady = false;
async function ensureCustomerCreatedAtSchema() {
  if (customerCreatedAtReady) return;
  try {
    const cols = await DataFind("SHOW COLUMNS FROM tbl_customer LIKE 'created_at'");
    if (!cols || cols.length === 0) {
      await mySqlQury(
        "ALTER TABLE tbl_customer ADD COLUMN created_at DATETIME NULL DEFAULT CURRENT_TIMESTAMP AFTER approved"
      );
    }
    customerCreatedAtReady = true;
  } catch (err) {
    console.error("ensureCustomerCreatedAtSchema warning:", err.message);
  }
}

function formatCustomerDisplayName(cust) {
  const fName = cust.first_name || "";
  const lName = cust.last_name || "";
  if (lName && fName) return `${lName}, ${fName}`;
  return cust.name || fName || lName || "";
}

function normalizeCustomerTypeMeta(rawType, rawCode, rawDesc) {
  let typeName = String(rawType || "Counter • Counter").replace(/\s*&\s*/g, " • ").trim();
  let typeCode = String(rawCode || "").replace(/\s*&\s*/g, " • ").trim();
  let typeDesc = rawDesc || "";

  if (!typeCode) {
    if (typeName === "Counter • Counter" || typeName === "Counter & Counter") {
      typeName = "Counter • Counter";
      typeCode = "C • C";
      typeDesc = typeDesc || "Customer will drop-off and customer will pickup";
    } else if (
      typeName === "Counter • Route" ||
      typeName === "Counter & Route" ||
      typeName === "Counter & Delivery" ||
      typeName === "Customer drop-off & Store delivery"
    ) {
      typeCode = "C • R";
      typeName = "Counter • Route";
      typeDesc = typeDesc || "Customer will drop-off and store will deliver";
    } else if (
      typeName === "Route • Route" ||
      typeName === "Route & Route" ||
      typeName === "Pick-up & Delivery" ||
      typeName === "Store collection & Store delivery"
    ) {
      typeCode = "R • R";
      typeName = "Route • Route";
      typeDesc = typeDesc || "Store will pickup and store will deliver";
    } else if (
      typeName === "Route • Counter" ||
      typeName === "Route & Counter" ||
      typeName === "Pick-up & Counter"
    ) {
      typeCode = "R • C";
      typeName = "Route • Counter";
      typeDesc = typeDesc || "Store will pickup and customer will pickup";
    } else {
      typeCode = "C • C";
    }
  }
  return { typeName, typeCode, typeDesc };
}

async function resolveCustomerScope(req) {
  const { id, roll, store, loginas } = req.user;
  const accessdata = await access(req.user);

  if (loginas == 0) {
    const canSelfRead = Boolean(
      (accessdata?.roll?.customer && accessdata.roll.customer.includes("read")) ||
      (accessdata?.roll?.customers && accessdata.roll.customers.includes("read"))
    );
    return {
      authorized: canSelfRead,
      login: "customer",
      accessdata,
      storeId: store,
      selfCustomerId: id,
    };
  }

  const adminData = await DataFind(`SELECT store_ID, is_staff FROM tbl_admin WHERE id = ${id}`);
  const isStaff = adminData.length > 0 && adminData[0].is_staff != 0;
  const staffStoreId = isStaff ? adminData[0].store_ID : null;

  const rolldetail = await DataFind(`
    SELECT sr.*, r.roll_status, r.rollType
    FROM tbl_staff_roll sr
    JOIN tbl_roll r ON sr.main_roll_id = r.id
    WHERE sr.id = ${roll}
  `);

  const hasRead = Boolean(accessdata?.roll?.customers && accessdata.roll.customers.includes("read"));

  if (isStaff && staffStoreId) {
    return {
      authorized: hasRead,
      login: rolldetail.length > 0 && rolldetail[0].rollType === "master" ? "master" : "store",
      accessdata,
      storeId: staffStoreId,
      forceStoreScope: true,
    };
  }
  if (rolldetail && rolldetail.length > 0 && rolldetail[0].rollType === "master" && hasRead) {
    return {
      authorized: true,
      login: "master",
      accessdata,
      storeId: null,
      forceStoreScope: false,
    };
  }
  if (rolldetail && rolldetail.length > 0 && rolldetail[0].rollType === "store" && hasRead) {
    return {
      authorized: true,
      login: "store",
      accessdata,
      storeId: store,
      forceStoreScope: true,
    };
  }

  return { authorized: false, login: "store", accessdata };
}

router.get("/list", auth, async (req, res) => {
  const { id, roll, store, loginas } = req.user;
  const accessdata = await access(req.user);

  const storeList = await DataFind(
    "SELECT id, name, zipcode, service_zipcodes FROM tbl_store WHERE status=1 AND delete_flage=0"
  );
  const multiy = await DataFind(
    "SELECT type , customer_selection FROM tbl_master_shop"
  );
  if (multiy[0].type == 1 && multiy[0].customer_selection == 1) {
    var ismulty = true;
  } else {
    var ismulty = false;
  }

  const adminData = await DataFind(`SELECT store_ID, is_staff FROM tbl_admin WHERE id = ${id}`);
  const isStaff = adminData.length > 0 && adminData[0].is_staff != 0;
  const staffStoreId = isStaff ? adminData[0].store_ID : null;
  let staffStoreName = "";
  if (staffStoreId) {
    const sName = await DataFind(`SELECT name FROM tbl_store WHERE id = '${staffStoreId}'`);
    if (sName.length > 0) staffStoreName = sName[0].name;
  }

  let login = "store";
  if (loginas == 0) {
    login = "customer";
  } else {
    const rolldetail = await DataFind(`
      SELECT sr.*, r.roll_status, r.rollType
      FROM tbl_staff_roll sr
      JOIN tbl_roll r ON sr.main_roll_id = r.id
      WHERE sr.id = ${roll}
    `);

    if (isStaff && staffStoreId) {
      login = (rolldetail.length > 0 && rolldetail[0].rollType === "master") ? "master" : "store";
    } else if (rolldetail.length > 0 && rolldetail[0].rollType === "master") {
      login = "master";
    }
  }

  const isStoreUser = adminData.length > 0 && adminData[0].store_ID && String(adminData[0].store_ID).trim() !== "" && String(adminData[0].store_ID).trim() !== "0";
  let assignedStoreId = "";
  if (isStaff && staffStoreId) {
    assignedStoreId = staffStoreId;
  } else if (isStoreUser) {
    assignedStoreId = adminData[0].store_ID;
  } else if (store && String(store).trim() !== "" && String(store).trim() !== "0") {
    assignedStoreId = store;
  } else if (storeList && storeList.length > 0) {
    assignedStoreId = storeList[0].id;
  }

  const customer_types = await DataFind(
    "SELECT id, name, code, description FROM tbl_customer_type WHERE status = 1 ORDER BY id ASC"
  );

  let communication_preferences = [];
  try {
    communication_preferences = await DataFind(
      "SELECT id, code, name, description FROM tbl_communication_preferences WHERE status = 1 ORDER BY sort_order ASC, id ASC"
    );
  } catch (e) {
    console.warn("Communication preferences fetch warning:", e.message);
  }

  res.render("coustomer", {
    coustormdata: [],
    login,
    ismulty,
    storeList,
    accessdata,
    customer_types,
    communication_preferences,
    is_staff: isStaff,
    staff_store_id: staffStoreId,
    staff_store_name: staffStoreName,
    assigned_store_id: assignedStoreId,
    language: req.language_data,
    language_name: req.language_name,
  });
});

router.get("/list/data", auth, async (req, res) => {
  try {
    await ensureCustomerCreatedAtSchema();
    const { loginas } = req.user;
    const scope = await resolveCustomerScope(req);
    const accessdata = scope.accessdata;

    if (!scope.authorized) {
      return res.status(403).json({ draw: parseInt(req.query.draw) || 1, recordsTotal: 0, recordsFiltered: 0, data: [] });
    }

    const login = scope.login;
    const scopeConditions = [
      "tbl_customer.delet_flage = 0",
      "tbl_customer.name != 'Walk in customer'",
      "(tbl_customer.username != '' OR tbl_customer.number != '' OR tbl_customer.email != '')"
    ];

    if (login === "customer") {
      scopeConditions.push(`tbl_customer.store_ID = '${scope.storeId}'`);
      scopeConditions.push(`tbl_customer.id = ${scope.selfCustomerId}`);
    } else if (scope.forceStoreScope && scope.storeId) {
      scopeConditions.push(
        `(tbl_customer.store_ID = '${scope.storeId}' OR (tbl_customer.approved = 0 AND (tbl_customer.store_ID IS NULL OR TRIM(tbl_customer.store_ID) = '' OR TRIM(tbl_customer.store_ID) = '0')))`
      );
    }

    const filterConditions = [];
    const statusParam = req.query.status_filter || req.query.approved;
    if (statusParam !== undefined && statusParam !== null && !["all", "ALL", ""].includes(String(statusParam).trim())) {
      const cleanApproved = String(statusParam).trim() === "1" ? "1" : "0";
      filterConditions.push(`tbl_customer.approved = ${cleanApproved}`);
    }

    const typeParam = req.query.customer_type || req.query.type_filter;
    if (typeParam && !["all", "ALL", ""].includes(String(typeParam).trim())) {
      const cleanType = String(typeParam).trim().replace(/'/g, "\\'");
      filterConditions.push(`(tbl_customer.customer_type = '${cleanType}' OR tbl_customer_type.code = '${cleanType}')`);
    }

    const storeParam = req.query.store_filter || req.query.store_id;
    if (storeParam && login === "master" && !["all", "ALL", "", "0"].includes(String(storeParam).trim())) {
      const cleanStore = String(storeParam).trim().replace(/'/g, "\\'");
      filterConditions.push(`tbl_customer.store_ID = '${cleanStore}'`);
    }

    const canEdit = Boolean(
      (accessdata && accessdata.logas === 'custmor' && accessdata.roll && accessdata.roll.customer && accessdata.roll.customer.includes('edit')) ||
      (accessdata && accessdata.roll && accessdata.roll.customers && accessdata.roll.customers.includes('edit'))
    );
    const canDelete = Boolean(
      accessdata && accessdata.roll && accessdata.roll.customers && accessdata.roll.customers.includes('delete')
    );
    const canResetCredentials = Boolean(
      loginas != 0 &&
      accessdata &&
      accessdata.roll &&
      accessdata.roll.customer_credentials &&
      accessdata.roll.customer_credentials.includes('edit')
    );

    const result = await paginateDataTable(req, {
      select: `tbl_customer.*,
               DATE_FORMAT(tbl_customer.dob, '%Y-%m-%d') AS dob_formatted,
               DATE_FORMAT(tbl_customer.created_at, '%Y-%m-%d %H:%i:%s') AS created_at_formatted,
               COALESCE(tbl_store.name, '') AS store,
               COALESCE(tbl_customer_type.code, '') AS customer_type_code,
               COALESCE(tbl_customer_type.description, '') AS customer_type_description,
               COALESCE(tbl_communication_preferences.name, '') AS communication_preference_name,
               (
                 SELECT COUNT(*)
                 FROM tbl_transections
                 WHERE tbl_transections.customer_id = tbl_customer.id
               ) AS transiction`,
      from: `tbl_customer
             LEFT JOIN tbl_store ON tbl_customer.store_ID = tbl_store.id
             LEFT JOIN tbl_customer_type ON (tbl_customer.customer_type = tbl_customer_type.name OR tbl_customer.customer_type = tbl_customer_type.code)
             LEFT JOIN tbl_communication_preferences ON tbl_customer.communication_preference_id = tbl_communication_preferences.id`,
      searchColumns: [
        'tbl_customer.name',
        'tbl_customer.first_name',
        'tbl_customer.last_name',
        'tbl_customer.username',
        'tbl_customer.customer_type',
        'tbl_customer_type.code',
        'tbl_customer.number',
        'tbl_customer.email',
        'tbl_customer.address',
        'tbl_customer.city',
        'tbl_customer.state',
        'tbl_customer.zipcode',
        'tbl_customer.taxnumber',
        'tbl_store.name'
      ],
      baseWhere: scopeConditions,
      filterWhere: filterConditions,
      defaultOrder: 'tbl_customer.id DESC',
      columnMap: {
        0: 'tbl_customer.id',
        1: 'tbl_customer.last_name',
        2: 'tbl_customer.customer_type',
        3: 'tbl_customer.number',
        4: 'tbl_customer.address',
        5: 'tbl_store.name',
        6: 'tbl_customer.approved'
      },
      postProcess: async (rows) => {
        return rows.map((cust) => {
          const displayName = formatCustomerDisplayName(cust);
          const rawCustomerType = String(cust.customer_type || '').trim();
          const isUnconfiguredPending = Number(cust.approved) !== 1 && rawCustomerType === '';
          const { typeName, typeCode, typeDesc } = isUnconfiguredPending
            ? { typeName: '', typeCode: 'Not Set', typeDesc: 'Will be configured on approval' }
            : normalizeCustomerTypeMeta(
                cust.customer_type,
                cust.customer_type_code,
                cust.customer_type_description
              );

          return {
            id: cust.id,
            name: displayName,
            first_name: cust.first_name || '',
            last_name: cust.last_name || '',
            username: cust.username || '',
            dob: cust.dob_formatted || '',
            created_at: cust.created_at_formatted || '',
            number: cust.number || '',
            email: cust.email || '',
            address: cust.address || '',
            city: cust.city || '',
            state: cust.state || '',
            zipcode: cust.zipcode || '',
            memo: cust.memo || '',
            store: cust.store || '',
            store_id: String(cust.store_ID || '').trim(),
            taxnumber: cust.taxnumber || '',
            roll_id: cust.roll_id || '',
            approved: Number(cust.approved) === 1 ? 1 : 0,
            has_credentials: Boolean(cust.username && String(cust.username).trim() !== ''),
            delet_flage: cust.delet_flage,
            transiction: parseInt(cust.transiction) || 0,
            raw_customer_type: rawCustomerType,
            customer_type: typeName,
            customer_type_code: typeCode,
            customer_type_description: typeDesc,
            communication_preference_id: cust.communication_preference_id || null,
            communication_preference_name: cust.communication_preference_name || '',
            sms_opt_in: Number(cust.sms_opt_in) === 1 ? 1 : 0,
            canEdit,
            canDelete,
            canResetCredentials,
            login
          };
        });
      }
    });

    return res.json(result);
  } catch (error) {
    console.error("Customer list data error:", error);
    return res.status(500).json({ error: error.message, data: [] });
  }
});

// Get Complete Customer Details JSON (Modal Popup View)
router.get("/detail/:id", auth, async (req, res) => {
  try {
    await ensureCustomerCreatedAtSchema();
    const customerId = parseInt(req.params.id, 10);
    if (!customerId || Number.isNaN(customerId) || customerId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid customer ID." });
    }

    const { loginas } = req.user;
    const scope = await resolveCustomerScope(req);
    if (!scope.authorized) {
      return res.status(403).json({ success: false, message: "You do not have permission to view customer details." });
    }

    let whereClause = "tbl_customer.id = ? AND tbl_customer.delet_flage = 0";
    const params = [customerId];

    if (scope.login === "customer") {
      whereClause += " AND tbl_customer.id = ? AND tbl_customer.store_ID = ?";
      params.push(scope.selfCustomerId, scope.storeId);
    } else if (scope.forceStoreScope && scope.storeId) {
      whereClause += " AND tbl_customer.store_ID = ?";
      params.push(scope.storeId);
    }

    const rows = await mySqlQury(
      `SELECT tbl_customer.*,
              DATE_FORMAT(tbl_customer.dob, '%Y-%m-%d') AS dob_formatted,
              DATE_FORMAT(tbl_customer.created_at, '%Y-%m-%d %H:%i:%s') AS created_at_formatted,
              COALESCE(tbl_store.name, '') AS store_name,
              COALESCE(tbl_customer_type.code, '') AS customer_type_code,
              COALESCE(tbl_customer_type.description, '') AS customer_type_description,
              COALESCE(tbl_communication_preferences.name, '') AS communication_preference_name,
              COALESCE(tbl_roll.roll, 'Customer') AS role_name,
              (
                SELECT COUNT(*)
                FROM tbl_transections
                WHERE tbl_transections.customer_id = tbl_customer.id
              ) AS transiction
       FROM tbl_customer
       LEFT JOIN tbl_store ON tbl_customer.store_ID = tbl_store.id
       LEFT JOIN tbl_customer_type ON (tbl_customer.customer_type = tbl_customer_type.name OR tbl_customer.customer_type = tbl_customer_type.code)
       LEFT JOIN tbl_communication_preferences ON tbl_customer.communication_preference_id = tbl_communication_preferences.id
       LEFT JOIN tbl_roll ON tbl_customer.main_roll_id = tbl_roll.id
       WHERE ${whereClause}
       LIMIT 1`,
      params
    );

    if (!rows || rows.length === 0) {
      return res.status(404).json({ success: false, message: "Customer not found or outside your store scope." });
    }

    const cust = rows[0];
    const orderStatsRows = await mySqlQury(
      `SELECT
         COUNT(CASE WHEN order_status NOT IN (6, 8, 9) THEN 1 END) AS total_orders,
         COUNT(CASE WHEN order_status = 9 THEN 1 END) AS submitted_requests,
         COALESCE(SUM(CASE WHEN order_status NOT IN (6, 8, 9) THEN gross_total ELSE 0 END), 0) AS total_spent,
         COALESCE(SUM(CASE WHEN order_status NOT IN (6, 8, 9) THEN paid_amount ELSE 0 END), 0) AS total_paid,
         COALESCE(SUM(CASE WHEN order_status NOT IN (6, 8, 9) THEN balance_amount ELSE 0 END), 0) AS balance_due,
         DATE_FORMAT(MAX(CASE WHEN order_status NOT IN (6, 8) THEN order_date END), '%Y-%m-%d %H:%i:%s') AS last_order_date
       FROM tbl_order
       WHERE CAST(customer_id AS UNSIGNED) = ?`,
      [customerId]
    );
    const stats = (orderStatsRows && orderStatsRows[0]) ? orderStatsRows[0] : {};

    const accessdata = scope.accessdata;
    const canEdit = Boolean(
      (accessdata?.logas === "custmor" && accessdata?.roll?.customer?.includes("edit")) ||
      (accessdata?.roll?.customers && accessdata.roll.customers.includes("edit"))
    );
    const canResetCredentials = Boolean(
      loginas != 0 &&
      accessdata?.roll?.customer_credentials &&
      accessdata.roll.customer_credentials.includes("edit")
    );

    const { typeName, typeCode, typeDesc } = normalizeCustomerTypeMeta(
      cust.customer_type,
      cust.customer_type_code,
      cust.customer_type_description
    );

    const addrParts = [cust.address, cust.city, cust.state, cust.zipcode]
      .map((s) => (s ? String(s).trim() : ""))
      .filter(Boolean);

    const commLogs = await getCustomerCommunicationLogs(customerId, 10).catch(() => []);

    return res.status(200).json({
      success: true,
      currency_symbol: accessdata?.symbol || "$",
      currency_placement: Number(accessdata?.plac || 0),
      customer: {
        id: cust.id,
        name: formatCustomerDisplayName(cust),
        first_name: cust.first_name || "",
        last_name: cust.last_name || "",
        username: cust.username || "",
        number: cust.number || "",
        email: cust.email || "",
        dob: cust.dob_formatted || "",
        created_at: cust.created_at_formatted || "",
        address: cust.address || "",
        city: cust.city || "",
        state: cust.state || "",
        zipcode: cust.zipcode || "",
        full_address: addrParts.join(", "),
        customer_type: typeName,
        customer_type_code: typeCode,
        customer_type_description: typeDesc,
        communication_preference_id: cust.communication_preference_id || null,
        communication_preference_name: cust.communication_preference_name || "Not Set",
        sms_opt_in: Number(cust.sms_opt_in) === 1,
        memo: cust.memo || "",
        taxnumber: cust.taxnumber || "",
        store_id: cust.store_ID || "",
        store_name: cust.store_name || "",
        role_name: cust.role_name || "Customer",
        roll_id: cust.main_roll_id || cust.roll_id || "",
        approved: Number(cust.approved) === 1 ? 1 : 0,
        active: String(cust.delet_flage) === "0",
        transiction: parseInt(cust.transiction, 10) || 0,
        canEdit,
        canResetCredentials,
        stats: {
          total_orders: parseInt(stats.total_orders, 10) || 0,
          submitted_requests: parseInt(stats.submitted_requests, 10) || 0,
          total_spent: Number(stats.total_spent || 0).toFixed(2),
          total_paid: Number(stats.total_paid || 0).toFixed(2),
          balance_due: Number(stats.balance_due || 0).toFixed(2),
          last_order_date: stats.last_order_date || "",
        },
        communication_logs: commLogs || [],
      },
    });
  } catch (error) {
    console.error("Customer detail error:", error);
    return res.status(500).json({ success: false, message: "Failed to load customer details." });
  }
});


async function checkCustomerPhoneConflict(rawNumber, excludeId = null) {
  const trimmed = String(rawNumber || "").trim();
  const digits = normalizePhoneDigits(trimmed);
  const cleanExcludeId =
    excludeId !== null &&
    excludeId !== undefined &&
    Number.isInteger(Number(excludeId)) &&
    Number(excludeId) > 0
      ? Number(excludeId)
      : null;

  if (!trimmed || !digits) {
    return { empty: true, duplicate: false, message: "Phone number is required." };
  }

  const dupCustomer = await findActiveCustomerByPhone(trimmed, cleanExcludeId);
  if (dupCustomer) {
    return {
      empty: false,
      duplicate: true,
      conflict_name: dupCustomer.name,
      message: `Phone number already exists (registered to ${dupCustomer.name}).`,
    };
  }

  const usernameSql = cleanExcludeId
    ? "SELECT id, name, first_name, last_name FROM tbl_customer WHERE username = ? AND id != ? AND delet_flage = 0 LIMIT 1"
    : "SELECT id, name, first_name, last_name FROM tbl_customer WHERE username = ? AND delet_flage = 0 LIMIT 1";
  const usernameParams = cleanExcludeId ? [digits, cleanExcludeId] : [digits];
  const dupUsername = await mySqlQury(usernameSql, usernameParams);
  if (dupUsername && dupUsername.length > 0) {
    const conflictLabel = formatCustomerDisplayName(dupUsername[0]) || `Customer #${dupUsername[0].id}`;
    return {
      empty: false,
      duplicate: true,
      conflict_name: conflictLabel,
      message: `Phone number already exists (in use by ${conflictLabel}).`,
    };
  }

  const dupAdmin = await findActiveAdminPhoneOrUsernameConflict(trimmed);
  if (dupAdmin) {
    return {
      empty: false,
      duplicate: true,
      conflict_name: dupAdmin.name || "Admin/Staff",
      message: "Phone number already exists (in use by an admin or staff account).",
    };
  }

  return { empty: false, duplicate: false, message: "Phone number is available." };
}

// Live remote phone uniqueness check for Add/Edit Customer modals
router.get("/check-phone", auth, async (req, res) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
  try {
    const rawNumber = String(req.query.number || "").trim();
    const excludeRaw = req.query.exclude_id;
    const excludeId =
      excludeRaw !== undefined && excludeRaw !== null && String(excludeRaw).trim() !== ""
        ? parseInt(excludeRaw, 10)
        : null;

    const result = await checkCustomerPhoneConflict(rawNumber, excludeId);
    if (result.empty) {
      return res.status(200).json({
        success: true,
        available: false,
        duplicate: false,
        empty: true,
        message: result.message,
      });
    }

    if (result.duplicate) {
      return res.status(200).json({
        success: true,
        available: false,
        duplicate: true,
        conflict_name: result.conflict_name,
        message: result.message,
      });
    }

    return res.status(200).json({
      success: true,
      available: true,
      duplicate: false,
      message: result.message,
    });
  } catch (error) {
    console.error("Error in GET /coustomer/check-phone:", error);
    return res.status(500).json({
      success: false,
      available: false,
      duplicate: false,
      message: "Unable to verify phone number right now.",
    });
  }
});

router.post("/update/:id", auth, async (req, res) => {
  const isJson = wantsJsonResponse(req);
  const respondErr = (statusCode, message, field = null) => {
    if (isJson) {
      return res.status(statusCode).json({ success: false, field, message });
    }
    req.flash("error", message);
    return res.redirect(req.get("Referrer") || "/coustomer/list");
  };

  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      return respondErr(400, "Invalid customer ID.");
    }

    if (req.user && Number(req.user.loginas) === 0) {
      return respondErr(403, "You are not authorized to update customer records.");
    }

    const { first_name, last_name, name, dob, number, email, tax, address, city, state, zipcode, memo, customer_type } = req.body;

    const rawNumber = String(number || "").trim();
    const digitsOnlyPhone = normalizePhoneDigits(rawNumber);
    if (!rawNumber || !digitsOnlyPhone) {
      return respondErr(400, "Phone number is required.", "number");
    }

    // Enforce unique normalized phone number across all active customers & staff (duplicate emails allowed)
    const phoneConflict = await checkCustomerPhoneConflict(rawNumber, id);
    if (phoneConflict.duplicate) {
      return respondErr(409, phoneConflict.message, "number");
    }

    var approved;
    req.body.approved == 1 ? (approved = 1) : (approved = 0);

    let fName = (first_name || '').trim();
    let lName = (last_name || '').trim();
    if (!fName && !lName && name) {
      const raw = name.trim();
      if (raw.includes(',')) {
        const parts = raw.split(',');
        lName = parts[0].trim();
        fName = parts.slice(1).join(',').trim();
      } else {
        const parts = raw.split(/\s+/);
        fName = parts[0] || '';
        lName = parts.slice(1).join(' ') || '';
      }
    }

    let combinedName = (lName && fName) ? `${lName}, ${fName}` : (lName || fName || (name ? name.trim() : ''));

    const safeFirstName = fName.replace(/'/g, "\\'");
    const safeLastName = lName.replace(/'/g, "\\'");
    const safeName = combinedName.replace(/'/g, "\\'");
    const cleanDob = (dob && String(dob).trim() !== '') ? String(dob).trim().replace(/'/g, "\\'") : null;
    const safeDobSQL = cleanDob ? `'${cleanDob}'` : 'NULL';
    const safeNumber = rawNumber.replace(/'/g, "\\'");
    const safeEmail = (email || '').trim().replace(/'/g, "\\'");
    const safeAddress = (address || '').trim().replace(/'/g, "\\'");
    const safeCity = (city || '').trim().replace(/'/g, "\\'");
    const safeState = (state || '').trim().replace(/'/g, "\\'");
    const safeZipcode = (zipcode || req.body.zip_code || '').trim().replace(/'/g, "\\'");
    const safeTax = (tax || '').trim().replace(/'/g, "\\'");
    const safeMemo = (memo || '').trim().replace(/'/g, "\\'");
    const safeCustomerType = (customer_type || '').trim().replace(/'/g, "\\'");

    let updateFields = `name='${safeName}',
       first_name='${safeFirstName}',
       last_name='${safeLastName}',
       dob=${safeDobSQL},
       number='${safeNumber}',
       email='${safeEmail}',
       address='${safeAddress}',
       city='${safeCity}',
       state='${safeState}',
       zipcode='${safeZipcode}',
       memo='${safeMemo}',
       taxnumber='${safeTax}',
       approved='${approved}'`;
    if (safeCustomerType) {
      updateFields += `, customer_type='${safeCustomerType}'`;
    }

    const rawCommPref = req.body.communication_preference_id || req.body.communication_preference;
    if (rawCommPref !== undefined) {
      const cleanCommPref = String(rawCommPref).trim();
      if (cleanCommPref && cleanCommPref !== '0' && cleanCommPref !== 'null') {
        updateFields += `, communication_preference_id='${cleanCommPref.replace(/'/g, "\\'")}'`;
      } else {
        updateFields += `, communication_preference_id=NULL`;
      }
    }

    let autoCredGenerated = null;
    if (approved === 1) {
      const existingRows = await mySqlQury(
        "SELECT id, number, username, password FROM tbl_customer WHERE id = ? LIMIT 1",
        [id]
      );
      if (existingRows && existingRows.length > 0) {
        const cur = existingRows[0];
        const hasUsername = Boolean(cur.username && String(cur.username).trim() !== "");
        const hasPassword = Boolean(cur.password && String(cur.password).trim() !== "");
        if (!hasUsername || !hasPassword) {
          const effectivePhone = (rawNumber || cur.number || "").trim();
          const defaultCred = normalizePhoneDigits(effectivePhone) || effectivePhone;
          if (!defaultCred) {
            return respondErr(400, "Phone number is required to generate customer credentials on approval.", "number");
          }

          if (!hasUsername) {
            const dupCust = await mySqlQury(
              "SELECT id FROM tbl_customer WHERE username = ? AND id != ? AND delet_flage = 0 LIMIT 1",
              [defaultCred, id]
            );
            const dupAdm = await mySqlQury(
              "SELECT id FROM tbl_admin WHERE username = ? AND delet_flage = 0 LIMIT 1",
              [defaultCred]
            );
            if ((dupCust && dupCust.length > 0) || (dupAdm && dupAdm.length > 0)) {
              return respondErr(409, `Cannot auto-approve: username "${defaultCred}" is already in use.`, "number");
            }
            updateFields += `, username='${defaultCred.replace(/'/g, "\\'")}'`;
          }

          if (!hasPassword) {
            const salt = bcrypt.genSaltSync(10);
            const hashpass = bcrypt.hashSync(defaultCred, salt);
            updateFields += `, password='${hashpass.replace(/'/g, "\\'")}'`;
          }
          autoCredGenerated = defaultCred;
        }
      }
    }

    const data = await DataUpdate(
      `tbl_customer`,
      updateFields,
      `id=${id}`,
      req.hostname,
      req.protocol
    );

    if (data == -1) {
      return respondErr(500, "Failed to update customer, please check input and try again");
    }

    const successMsg = autoCredGenerated
      ? `Customer updated and approved. Default username & initial password set to ${autoCredGenerated}.`
      : "Customer updated successfully.";

    if (isJson) {
      return res.status(200).json({ success: true, message: successMsg, customer_id: id });
    }
    req.flash("success", successMsg);
    return res.redirect("/coustomer/list");
  } catch (error) {
    console.log("Customer update error:", error);
    return respondErr(500, "Failed to update customer, please check input and try again");
  }
});

// Quick update customer memo (AJAX from POS / modal)
router.post("/update-memo", auth, async (req, res) => {
  try {
    const { customer_id, memo } = req.body;
    if (!customer_id || customer_id === '0' || customer_id === 'null') {
      return res.status(400).json({ success: false, message: "Valid Customer ID is required" });
    }
    const cleanId = String(customer_id).trim().replace(/'/g, "\\'");
    const safeMemo = (memo || '').trim().replace(/'/g, "\\'");

    await DataUpdate(
      `tbl_customer`,
      `memo='${safeMemo}'`,
      `id='${cleanId}'`,
      req.hostname,
      req.protocol
    );

    return res.status(200).json({ success: true, message: "Customer memo updated", memo: (memo || '').trim() });
  } catch (error) {
    console.error("Error updating customer memo:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Approve Pending Customer & Create Account Credentials (AJAX JSON endpoint)
router.post("/approve/:id", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({
        success: false,
        message: "For demo purpose we disabled crud operations!!",
      });
    }

    const { store, loginas } = req.user;
    const accessdata = await access(req.user);

    const canApprove = Boolean(
      loginas != 0 &&
      accessdata &&
      accessdata.roll &&
      (
        (accessdata.roll.customers && (accessdata.roll.customers.includes("edit") || accessdata.roll.customers.includes("write"))) ||
        (accessdata.roll.customer_credentials && accessdata.roll.customer_credentials.includes("edit"))
      )
    );

    if (!canApprove) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to approve customers.",
      });
    }

    const customerId = Number(req.params.id);
    if (!Number.isInteger(customerId) || customerId <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid customer ID provided.",
      });
    }

    const existingCustomers = await mySqlQury(
      "SELECT id, store_ID, name, number, username, password, approved, customer_type, communication_preference_id FROM tbl_customer WHERE id = ? AND delet_flage = 0 LIMIT 1",
      [customerId]
    );

    if (!existingCustomers || existingCustomers.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Customer record not found.",
      });
    }

    const targetCustomer = existingCustomers[0];
    const existingStoreId = String(targetCustomer.store_ID || "").trim();
    const isUnassignedPending = Number(targetCustomer.approved) !== 1 && (existingStoreId === "" || existingStoreId === "0");

    // Enforce branch/store scoping for non-master roles (store staff may claim unassigned pending signups)
    let finalStoreId = existingStoreId;
    if (accessdata.logas !== "master") {
      const callerStoreId = String(accessdata?.topbardata?.store_ID || store || "").trim();
      if (!isUnassignedPending && existingStoreId !== callerStoreId) {
        return res.status(403).json({
          success: false,
          message: "Unauthorized: you can only approve customers in your assigned store.",
        });
      }
      finalStoreId = callerStoreId || existingStoreId;
    } else {
      const submittedStoreId = String(req.body.store_id || req.body.storeid || "").trim();
      if (submittedStoreId) {
        finalStoreId = submittedStoreId;
      }
      if (!finalStoreId || finalStoreId === "0") {
        const fallbackStoreRows = await mySqlQury(
          "SELECT id FROM tbl_store WHERE status = 1 AND (delete_flage = 0 OR delete_flage IS NULL) ORDER BY id ASC LIMIT 1"
        );
        if (accessdata.mutibranch) {
          return res.status(400).json({
            success: false,
            message: "Please select an assigned store for this customer.",
          });
        }
        if (fallbackStoreRows && fallbackStoreRows.length > 0) {
          finalStoreId = String(fallbackStoreRows[0].id);
        }
      }
    }

    const submittedCustomerType = String(req.body.customer_type || "").trim();
    const finalCustomerType = submittedCustomerType || String(targetCustomer.customer_type || "").trim() || "Route • Route";

    let finalCommPrefId = targetCustomer.communication_preference_id || null;
    const rawCommPref = req.body.communication_preference_id !== undefined
      ? req.body.communication_preference_id
      : req.body.communication_preference;
    if (rawCommPref !== undefined) {
      const cleanCommPref = String(rawCommPref || "").trim();
      if (!cleanCommPref || cleanCommPref === "0" || cleanCommPref.toLowerCase() === "null") {
        finalCommPrefId = null;
      } else if (/^\d+$/.test(cleanCommPref)) {
        finalCommPrefId = Number(cleanCommPref);
      } else {
        const prefRows = await mySqlQury(
          "SELECT id FROM tbl_communication_preferences WHERE (LOWER(code) = LOWER(?) OR LOWER(name) = LOWER(?)) AND status = 1 LIMIT 1",
          [cleanCommPref, cleanCommPref]
        );
        if (prefRows && prefRows.length > 0) {
          finalCommPrefId = Number(prefRows[0].id);
        }
      }
    }

    const rawPhone = String(targetCustomer.number || "").trim();
    const digitsOnlyPhone = rawPhone.replace(/\D/g, "");
    const defaultPhoneCred = digitsOnlyPhone || rawPhone;

    const existingUsername = String(targetCustomer.username || "").trim();
    const finalUsername = existingUsername || defaultPhoneCred;

    if (!finalUsername) {
      return res.status(400).json({
        success: false,
        message: "Customer phone number is required to generate their username.",
      });
    }

    // Ensure username uniqueness across active customers and admin/staff
    const dupCustomer = await mySqlQury(
      "SELECT id FROM tbl_customer WHERE username = ? AND id != ? AND delet_flage = 0 LIMIT 1",
      [finalUsername, customerId]
    );
    if (dupCustomer && dupCustomer.length > 0) {
      return res.status(409).json({
        success: false,
        message: `Username "${finalUsername}" is already registered to another customer.`,
      });
    }

    const dupAdmin = await mySqlQury(
      "SELECT id FROM tbl_admin WHERE username = ? AND delet_flage = 0 LIMIT 1",
      [finalUsername]
    );
    if (dupAdmin && dupAdmin.length > 0) {
      return res.status(409).json({
        success: false,
        message: `Username "${finalUsername}" is already in use by an admin or staff account.`,
      });
    }

    const submittedPassword =
      req.body.initial_password !== undefined && req.body.initial_password !== null
        ? String(req.body.initial_password).trim()
        : "";
    const existingPassword = String(targetCustomer.password || "").trim();

    let finalPasswordHash = existingPassword;
    let passwordSource = "existing";

    if (submittedPassword.length > 0) {
      const salt = bcrypt.genSaltSync(10);
      finalPasswordHash = bcrypt.hashSync(submittedPassword, salt);
      passwordSource = submittedPassword === defaultPhoneCred ? "phone_default" : "custom";
    } else if (!existingPassword) {
      if (!defaultPhoneCred) {
        return res.status(400).json({
          success: false,
          message: "Initial password is required to activate this account.",
        });
      }
      const salt = bcrypt.genSaltSync(10);
      finalPasswordHash = bcrypt.hashSync(defaultPhoneCred, salt);
      passwordSource = "phone_default";
    }

    await mySqlQury(
      "UPDATE tbl_customer SET approved = 1, store_ID = ?, customer_type = ?, communication_preference_id = ?, username = ?, password = ? WHERE id = ?",
      [finalStoreId, finalCustomerType, finalCommPrefId, finalUsername, finalPasswordHash, customerId]
    );

    return res.status(200).json({
      success: true,
      message: `Customer approved and account activated. Username: ${finalUsername}`,
      username: finalUsername,
      store_id: finalStoreId,
      customer_type: finalCustomerType,
      communication_preference_id: finalCommPrefId,
      passwordSource,
    });
  } catch (error) {
    console.error("Error approving customer:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to approve customer. Please try again.",
    });
  }
});

// Update Customer Username & Reset Password (AJAX JSON endpoint, permission-gated)
router.post("/update-credentials/:id", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({
        success: false,
        message: "For demo purpose we disabled crud operations!!",
      });
    }

    const { store, loginas } = req.user;
    const accessdata = await access(req.user);

    const canResetCredentials = Boolean(
      loginas != 0 &&
      accessdata &&
      accessdata.roll &&
      accessdata.roll.customer_credentials &&
      accessdata.roll.customer_credentials.includes("edit")
    );

    if (!canResetCredentials) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to update customer credentials.",
      });
    }

    const customerId = Number(req.params.id);
    if (!Number.isInteger(customerId) || customerId <= 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid customer ID provided.",
      });
    }

    const existingCustomers = await mySqlQury(
      "SELECT id, store_ID, username, name FROM tbl_customer WHERE id = ? AND delet_flage = 0 LIMIT 1",
      [customerId]
    );

    if (!existingCustomers || existingCustomers.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Customer record not found.",
      });
    }

    const targetCustomer = existingCustomers[0];

    // Enforce branch/store scoping for non-master roles
    if (accessdata.logas !== "master") {
      const callerStoreId = accessdata?.topbardata?.store_ID || store || "";
      if (String(targetCustomer.store_ID || "") !== String(callerStoreId)) {
        return res.status(403).json({
          success: false,
          message: "Unauthorized: you can only update credentials for customers in your assigned store.",
        });
      }
    }

    // Username is immutable via Update Credentials — only password may be updated
    const newPassword =
      req.body.new_password !== undefined && req.body.new_password !== null
        ? String(req.body.new_password)
        : "";
    const confirmPassword =
      req.body.confirm_password !== undefined && req.body.confirm_password !== null
        ? String(req.body.confirm_password)
        : "";

    if (!newPassword) {
      return res.status(400).json({
        success: false,
        message: "New password is required.",
      });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({
        success: false,
        message: "New password must be at least 6 characters long.",
      });
    }

    if (newPassword !== confirmPassword) {
      return res.status(400).json({
        success: false,
        message: "New password and confirm password do not match.",
      });
    }

    const salt = bcrypt.genSaltSync(10);
    const hashedPassword = bcrypt.hashSync(newPassword, salt);
    await mySqlQury(
      "UPDATE tbl_customer SET password = ? WHERE id = ?",
      [hashedPassword, customerId]
    );

    return res.status(200).json({
      success: true,
      message: "Customer password updated successfully.",
      username: targetCustomer.username || "",
    });
  } catch (error) {
    console.error("Error updating customer credentials:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to update customer credentials. Please try again.",
    });
  }
});

router.post("/register", auth, async (req, res) => {
  const isJson = wantsJsonResponse(req);
  const respondErr = (statusCode, message, field = null) => {
    if (isJson) {
      return res.status(statusCode).json({ success: false, field, message });
    }
    req.flash("error", message);
    return res.redirect(req.get("Referrer") || "/coustomer/list");
  };

  try {
    const { id, roll, store, loginas } = req.user;
    if (loginas == 0) {
      return respondErr(403, "You are not authorized for this action.");
    } else {
      const { first_name, last_name, name, dob, number, email, customer_type, taxnumber, address, city, state, zipcode, memo, username, password } =
        req.body;
      const verfiyStore = await DataFind(`SELECT * FROM tbl_admin WHERE id=${id}`);
      const isStaff = verfiyStore.length > 0 && verfiyStore[0].is_staff != 0;
      const isStoreUser = verfiyStore.length > 0 && verfiyStore[0].store_ID && String(verfiyStore[0].store_ID).trim() !== "" && String(verfiyStore[0].store_ID).trim() !== "0";

      let storeid = req.body.storeid;
      if (isStaff || isStoreUser) {
        // Staff member or Store User can ONLY create customers for their assigned store
        storeid = verfiyStore[0].store_ID;
      }

      if (!storeid || storeid.toString().trim() === "" || storeid === "0") {
        if (store && String(store).trim() !== "" && String(store).trim() !== "0") {
          storeid = store;
        } else {
          const firstStore = await DataFind("SELECT id FROM tbl_store WHERE status=1 AND delete_flage=0 LIMIT 1");
          if (firstStore.length > 0) storeid = firstStore[0].id;
        }
      }

      if (!storeid || storeid.toString().trim() === "" || storeid === "0") {
        return respondErr(400, "No active store found to assign this customer!");
      }

      const rawNumber = (number ? String(number).trim() : '');
      const digitsOnlyPhone = normalizePhoneDigits(rawNumber);
      if (!rawNumber || !digitsOnlyPhone) {
        return respondErr(400, "Phone number is required.", "number");
      }

      const safeNumber = rawNumber.replace(/'/g, "\\'");
      // Username and initial password are always the digits-only mobile number (without symbols); customer can change password later
      let cleanUsername = digitsOnlyPhone || rawNumber;
      let cleanPassword = digitsOnlyPhone || rawNumber;
      const safeUsername = cleanUsername.replace(/'/g, "\\'");
      const cleanEmail = (email ? String(email).trim() : '');
      const safeEmail = cleanEmail.replace(/'/g, "\\'");

      // Enforce unique normalized phone number across all active customers & staff (duplicate emails are allowed)
      const phoneConflict = await checkCustomerPhoneConflict(rawNumber, null);
      if (phoneConflict.duplicate) {
        return respondErr(409, phoneConflict.message, "number");
      }

      let main_roll = await DataFind(
        "SELECT * FROM tbl_roll WHERE rollType='customer'"
      );
      let hashpass = ''
      if(cleanPassword && cleanPassword.length > 0){
        const salt = bcrypt.genSaltSync(10);
        hashpass = bcrypt.hashSync(cleanPassword, salt);
      }

      let fName = (first_name || '').trim();
      let lName = (last_name || '').trim();
      if (!fName && !lName && name) {
        const raw = name.trim();
        if (raw.includes(',')) {
          const parts = raw.split(',');
          lName = parts[0].trim();
          fName = parts.slice(1).join(',').trim();
        } else {
          const parts = raw.split(/\s+/);
          fName = parts[0] || '';
          lName = parts.slice(1).join(' ') || '';
        }
      }
      let combinedName = (lName && fName) ? `${lName}, ${fName}` : (lName || fName || (name ? name.trim() : ''));

      const safeFirstName = fName.replace(/'/g, "\\'");
      const safeLastName = lName.replace(/'/g, "\\'");
      const safeName = combinedName.replace(/'/g, "\\'");
      const cleanDob = (dob && String(dob).trim() !== '') ? String(dob).trim().replace(/'/g, "\\'") : null;
      const safeDobSQL = cleanDob ? `'${cleanDob}'` : 'NULL';
      const safeAddress = (address || '').trim().replace(/'/g, "\\'");
      const safeCity = (city || '').trim().replace(/'/g, "\\'");
      const safeState = (state || '').trim().replace(/'/g, "\\'");
      const safeZipcode = (zipcode || req.body.zip_code || '').trim().replace(/'/g, "\\'");
      const safeTaxNumber = (taxnumber || '').trim().replace(/'/g, "\\'");
      const safeCustomerType = (customer_type || 'Counter • Counter').replace(/\s*&\s*/g, ' • ').trim().replace(/'/g, "\\'");
      const safeMemo = (memo || '').trim().replace(/'/g, "\\'");

      const rawCommPref = req.body.communication_preference_id || req.body.communication_preference;
      let commPrefVal = 'NULL';
      if (rawCommPref) {
        const cleanPref = String(rawCommPref).trim().replace(/'/g, "\\'");
        if (cleanPref && cleanPref !== '0' && cleanPref !== 'null') {
          commPrefVal = `'${cleanPref}'`;
        }
      }

      const data = await DataInsert(
        `tbl_customer`,
        `name,first_name,last_name,dob,number,email,address,city,state,zipcode,customer_type,communication_preference_id,memo,taxnumber,username,password,store_ID,reffstore,main_roll_id,approved`,
        `'${safeName}','${safeFirstName}','${safeLastName}',${safeDobSQL},'${safeNumber}','${safeEmail}','${safeAddress}','${safeCity}','${safeState}','${safeZipcode}','${safeCustomerType}',${commPrefVal},'${safeMemo}','${safeTaxNumber}','${safeUsername}','${hashpass}','${storeid}','${storeid}',${main_roll[0].id},1`,
        req.hostname,
        req.protocol
      );

      if (data == -1) {
        return respondErr(500, "Failed to save customer, please check input and try again");
      }

      if (data && data.insertId) {
        dispatchCustomerNotification({
          eventKey: "welcome_customer",
          storeId: storeid,
          customerId: data.insertId,
        }).catch((e) => console.error("Welcome customer notification error:", e.message));
      }

      const referrer = req.get("Referrer") || "";
      const createdCustomerId = data && data.insertId ? Number(data.insertId) : null;
      if (createdCustomerId && referrer.includes("/pos")) {
        const cartRows = await mySqlQury(
          "SELECT id, store_id FROM tbl_cart WHERE created_by = ? LIMIT 1",
          [`${loginas},${id}`]
        );
        const activeCartStoreId = cartRows && cartRows[0] ? String(cartRows[0].store_id || "").trim() : "";
        if (!activeCartStoreId || activeCartStoreId === "0" || activeCartStoreId === String(storeid)) {
          await DataUpdate(
            `tbl_cart`,
            `customer_id='${createdCustomerId}', order_type='${safeCustomerType}'`,
            `created_by='${loginas},${id}'`,
            req.hostname,
            req.protocol
          );
        }
      }

      const successMsg = "Customer added successfully!";
      if (isJson) {
        let storeName = "";
        try {
          const stRows = await mySqlQury("SELECT name FROM tbl_store WHERE id = ? LIMIT 1", [storeid]);
          if (stRows && stRows.length > 0) storeName = stRows[0].name || "";
        } catch (_) {}

        const cleanCommPrefId =
          rawCommPref &&
          String(rawCommPref).trim() !== "" &&
          String(rawCommPref).trim() !== "0" &&
          String(rawCommPref).trim().toLowerCase() !== "null"
            ? Number(rawCommPref) || null
            : null;

        return res.status(200).json({
          success: true,
          message: successMsg,
          customer_id: createdCustomerId,
          customer: createdCustomerId
            ? {
                id: createdCustomerId,
                name: combinedName,
                first_name: fName,
                last_name: lName,
                dob: cleanDob || "",
                number: rawNumber,
                email: cleanEmail,
                address: (address || "").trim(),
                city: (city || "").trim(),
                state: (state || "").trim(),
                zipcode: (zipcode || req.body.zip_code || "").trim(),
                customer_type: (customer_type || "Counter • Counter").replace(/\s*&\s*/g, " • ").trim(),
                communication_preference_id: cleanCommPrefId,
                memo: (memo || "").trim(),
                taxnumber: (taxnumber || "").trim(),
                username: cleanUsername,
                store_ID: String(storeid),
                store_name: storeName,
                total_orders: 0,
                unpaid_orders: 0,
                unpaid_amount: 0,
              }
            : null,
        });
      }

      req.flash("success", successMsg);
      return res.redirect("back");
    }
  } catch (error) {
    console.log("Customer register error:", error);
    return respondErr(500, "Failed to save customer, please check input and try again");
  }
});

router.get("/ledger/:id", auth, async (req, res) => {
  try {
    const accessdata = await access(req.user);

    const customerData = await DataFind(`SELECT * FROM tbl_customer WHERE id = '${req.params.id}'`);
    const customer = (customerData && customerData.length > 0) ? customerData[0] : null;

    res.render("customer_ledger", {
      accessdata,
      language: req.language_data,
      language_name: req.language_name,
      transection_list: [],
      customer,
    });
  } catch (error) {
    console.log(error);
  }
});

router.get("/ledger/:id/data", auth, async (req, res) => {
  try {
    const customerId = req.params.id;
    const filterConditions = [];

    const typeParam = req.query.type_filter || req.query.transec_type;
    if (typeParam && !["all", "ALL", ""].includes(String(typeParam).trim())) {
      const cleanType = String(typeParam).trim().replace(/'/g, "\\'");
      filterConditions.push(`tbl_transections.transec_type = '${cleanType}'`);
    }

    if (req.query.start_date) {
      const cleanStartDate = String(req.query.start_date).trim().replace(/'/g, "\\'");
      filterConditions.push(`DATE(tbl_transections.date) >= '${cleanStartDate}'`);
    }
    if (req.query.end_date) {
      const cleanEndDate = String(req.query.end_date).trim().replace(/'/g, "\\'");
      filterConditions.push(`DATE(tbl_transections.date) <= '${cleanEndDate}'`);
    }

    const result = await paginateDataTable(req, {
      select: `tbl_transections.*, COALESCE(tbl_account.ac_name, "") AS ac_name`,
      from: `tbl_transections LEFT JOIN tbl_account ON tbl_transections.account_id = tbl_account.id`,
      searchColumns: [
        'tbl_account.ac_name',
        'tbl_transections.transec_type',
        'tbl_transections.transec_detail',
        'tbl_transections.debit_amount',
        'tbl_transections.credit_amount'
      ],
      baseWhere: [`tbl_transections.customer_id = '${customerId}'`],
      filterWhere: filterConditions,
      defaultOrder: 'tbl_transections.id DESC',
      columnMap: {
        0: 'tbl_transections.id',
        1: 'tbl_transections.date',
        2: 'tbl_account.ac_name',
        3: 'tbl_transections.transec_type',
        4: 'tbl_transections.transec_detail',
        5: 'tbl_transections.debit_amount',
        6: 'tbl_transections.credit_amount'
      },
      postProcess: async (rows) => {
        return rows.map((row) => {
          let dateStr = '';
          if (row.date) {
            const d = new Date(row.date);
            const day = (d.getDate() < 10 ? '0' : '') + d.getDate();
            const month = ((d.getMonth() + 1) < 10 ? '0' : '') + (d.getMonth() + 1);
            dateStr = `${d.getFullYear()}/${month}/${day}`;
          }
          return {
            id: row.id,
            date: dateStr,
            ac_name: row.ac_name || '',
            transec_type: row.transec_type || '',
            transec_detail: row.transec_detail || '',
            debit_amount: row.debit_amount || 0,
            credit_amount: row.credit_amount || 0
          };
        });
      }
    });

    return res.json(result);
  } catch (error) {
    console.error("Customer ledger data error:", error);
    return res.status(500).json({ error: error.message, data: [] });
  }
});


router.get("/delete/:id", auth, async (req, res) => {
    if (process.env.DISABLE_DB_WRITE === 'true') {
    req.flash('error', 'For demo purpose we disabled crud operations!!');
    return res.redirect(req.get("Referrer") || "/");
}
  // var qury = `UPDATE  tbl_customer SET delet_flage = '1'  WHERE id = '${req.params.id}'`;

  // const transection_list = await DataFind(qury);


const transection_list = await DataUpdate(
        `tbl_customer`,
        `delet_flage = '1'`,
        `id=${req.params.id}`,
        req.hostname,req.protocol);


      if (transection_list == -1) {
        req.flash("error", "Failed to delete customer, please try again");
        return res.redirect("back");
      }

  req.flash("success", "Customer Deleted Successfully");
  res.redirect("/coustomer/list");
});

module.exports = router;
