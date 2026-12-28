const express = require("express");
const router = express.Router();
const auth = require("../middelwer/auth");
const { upload } = require("../middelwer/multer");
const access = require("../middelwer/access");
const nodemailer = require("nodemailer");
let sendNotification = require("../middelwer/send");
var {
  DataDelete,
  DataUpdate,
  DataInsert,
  DataFind,
  FullDataInsert,
} = require("../middelwer/databaseQurey");
const { paginateDataTable } = require("../middelwer/dataTableHelper");
const OrderTypes = require("../public/js/shared/orderTypes");
const {
  getEffectiveReadySchedule,
  calculateReadyDateTime,
} = require("../middelwer/readyScheduleHelper");
const {
  ORDER_STATUS_SUBMITTED,
  ORDER_STATUS_ACCEPTED,
  ensurePickupAddressSchema,
  truncateText,
  normalizeCustomerOrderType,
  parseCustomerPickupDateTime,
  extractLocalDateIso,
  extractLocalTimeIso,
  formatCustomerProfileAddress,
  formatCustomerName,
  formatHumanDateTime,
  formatPickupDateWithWindow,
  resolveCustomerStoreContext,
} = require("../middelwer/customerPortalHelper");
const {
  getStorePickupSettings,
  calculateNextPickupOccurrence,
  formatTime12h,
} = require("../middelwer/pickupSettingsHelper");
const {
  getStoreDeliverySettings,
  calculateNextDeliveryOccurrence,
} = require("../middelwer/deliverySettingsHelper");
const {
  ORDER_STATUS_READY_TO_DELIVER,
  ensureDeliveryRequestsSchema,
  isOrderEligibleForDeliveryRequest,
  formatDeliveryDateWithWindow,
  toLocalIsoDate,
  buildSelectableDeliveryDates,
  validateCustomerDeliverySelection,
  loadLatestDeliveryRequestsByOrderIds,
} = require("../middelwer/deliveryRequestHelper");
const {
  ensureDeliveryAssignmentSchema,
  extractZipCodeFromAddress,
  findBestDeliveryManByZip,
  findBestDriverByZip,
  getStoreDriversWithMatchMeta,
  assignDeliveryManToOrder,
  assignPickupDriverToOrder,
  loadActiveOtherStoreDriversWithLoad,
  evaluateStoreServiceZip,
  recordPickupDispatchComm,
} = require("../middelwer/deliveryAssignmentHelper");

const {
  addClient,
  broadcastCalendarChange,
} = require("../middelwer/calendarBroadcaster");

const { generateOrderId } = require("../middelwer/orderIdHelper");
const {
  ensureRackHistorySchema,
  syncOrderRackHistory,
  closeOrderRackHistory,
  expandRackQueryTokens,
  buildSingleRackTokenSql,
  matchesRackNameToToken,
  formatOccupancyDuration,
} = require("../middelwer/rackHistoryHelper");
const { mySqlQury } = require("../middelwer/db");
const {
  computeOrderPaymentStatus,
  getOrderPaymentHistory,
  recordOrderPayment,
  voidOrderPayment,
} = require("../middelwer/orderPaymentHelper");
const {
  roundMoney,
  resolveUserStoreScope,
  assertOrderStoreAccess,
  canCollectOrderPayment,
  canVoidOrderPayment,
  canEditOrders,
  hasOrderEverReceivedDeposit,
  validateStatusTransition,
  resolveStatusNotificationEventKey,
} = require("../middelwer/posSecurityHelper");
const {
  logSecurityAuditEvent,
  trackOrderInvoicePrint,
} = require("../middelwer/auditLogHelper");
const {
  dispatchCustomerNotification,
  isRouteDeliveryOrderType,
  resolveOpenWaConfig,
  sendOpenWaTextMessage,
  formatWhatsAppInvoiceMessage,
  formatWhatsAppPickupAcceptedMessage,
  formatWhatsAppDeliveryAcceptedMessage,
  notifyStoreOfNewPickupRequest,
  notifyStoreOfNewDeliveryRequest,
  notifyAssignedDeliveryMan,
  notifyAssignedPickupDriver,
  formatWhatsAppNumber,
  buildWhatsAppSendUrl,
  buildGoogleMapsDirectionsUrl,
  getOrderCommunicationLogs,
  hasOrderChannelAlreadySent,
  recordCommunicationLog,
  resolveCustomerCommunicationPreference,
} = require("../services/notificationService");

async function idfororder(storeId) {
  return await generateOrderId(storeId);
}

const { conn } = require("../middelwer/db");

let racksSchemaVerified = false;
async function ensureRacksSchema() {
  if (racksSchemaVerified) return;
  try {
    const promiseConn = conn.promise();
    await promiseConn.query(`
      CREATE TABLE IF NOT EXISTS tbl_racks (
        id INT AUTO_INCREMENT PRIMARY KEY,
        rack_name VARCHAR(150) NOT NULL,
        store_id INT NOT NULL DEFAULT 0,
        delet_flage VARCHAR(10) NOT NULL DEFAULT '0',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_racks_store (store_id, delet_flage)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);
    const [cols] = await promiseConn.query("SHOW COLUMNS FROM tbl_order");
    if (!cols.some((c) => c.Field === "rack_ids")) {
      await promiseConn.query("ALTER TABLE tbl_order ADD COLUMN rack_ids VARCHAR(255) NULL DEFAULT NULL");
    }
    racksSchemaVerified = true;
  } catch (e) {
    console.error("Warning: ensureRacksSchema error:", e.message);
  }
}

/**
 * Compute live item count and active order count per rack_id
 * Only active orders (not Delivered=4, Returned=5, Cancelled=6, and is_delivered != '1') occupy racks.
 */
async function computeRackUsageMap(storeFilter = null) {
  await ensureRacksSchema();
  let storeClause = "";
  if (storeFilter && storeFilter !== "all" && storeFilter !== "0") {
    storeClause = ` AND store_id = '${String(storeFilter).replace(/'/g, "\\'")}'`;
  }

  const activeOrders = await DataFind(`
    SELECT id, order_id, store_id, order_status, is_delivered, service_list, rack_ids
    FROM tbl_order
    WHERE rack_ids IS NOT NULL
      AND rack_ids != ''
      AND order_status NOT IN (4, 5, 6)
      AND COALESCE(is_delivered, '0') != '1'
      ${storeClause}
  `);

  const usageMap = {};
  if (!activeOrders || activeOrders.length === 0) return usageMap;

  // Gather all service_list item IDs across these active orders in one batch
  const allServiceIds = new Set();
  activeOrders.forEach((ord) => {
    const raw = String(ord.service_list || "").trim();
    if (raw && raw !== "0") {
      raw.split(",").forEach((s) => {
        const clean = parseInt(s.trim(), 10);
        if (clean > 0) allServiceIds.add(clean);
      });
    }
  });

  const serviceItemPiecesMap = {};
  if (allServiceIds.size > 0) {
    const idList = Array.from(allServiceIds).join(",");
    const items = await DataFind(
      `SELECT id, service_quntity, no_of_items FROM tbl_cart_servicelist WHERE id IN (${idList})`
    );
    (items || []).forEach((it) => {
      const qty = parseFloat(it.service_quntity || 1) || 1;
      const pcs = parseInt(it.no_of_items || 1, 10) || 1;
      serviceItemPiecesMap[String(it.id)] = Math.round(qty * pcs);
    });
  }

  activeOrders.forEach((ord) => {
    const rawRacks = String(ord.rack_ids || "")
      .split(",")
      .map((r) => r.trim())
      .filter(Boolean);
    if (rawRacks.length === 0) return;

    let orderPieces = 0;
    const rawServices = String(ord.service_list || "").trim();
    if (rawServices && rawServices !== "0") {
      rawServices.split(",").forEach((sId) => {
        const cleanId = String(parseInt(sId.trim(), 10));
        if (serviceItemPiecesMap[cleanId] !== undefined) {
          orderPieces += serviceItemPiecesMap[cleanId];
        }
      });
    }

    rawRacks.forEach((rId) => {
      if (!usageMap[rId]) {
        usageMap[rId] = { itemCount: 0, orderCount: 0, orders: [] };
      }
      usageMap[rId].itemCount += orderPieces;
      usageMap[rId].orderCount += 1;
      usageMap[rId].orders.push({
        id: ord.id,
        order_id: ord.order_id,
        pieces: orderPieces,
      });
    });
  });

  return usageMap;
}

async function getStaffScope(userId, loginas) {
  if (loginas == 0) return { isStaff: false, staffStoreId: null };
  const adminData = await DataFind(
    `SELECT store_ID, is_staff FROM tbl_admin WHERE id = ${userId}`,
  );
  const isStaff = adminData.length > 0 && adminData[0].is_staff != 0;
  const staffStoreId = isStaff ? adminData[0].store_ID : null;
  return { isStaff, staffStoreId };
}

async function buildOrderListQuery(
  user,
  statusParam,
  searchParam,
  limit = 10,
  offset = 0,
) {
  const { id, roll, store, loginas } = user;
  const { isStaff, staffStoreId } = await getStaffScope(id, loginas);

  // Normalize status filter
  let statusCondition = "";
  if (
    statusParam &&
    ![
      "all",
      "ALL",
      "__ALL__ORDERS__00911",
      "__ALL__ORDERS__00911#",
      "",
      "0",
      "undefined",
      "null",
    ].includes(String(statusParam).trim())
  ) {
    const cleanStatus = String(statusParam).trim().replace(/'/g, "\\'");
    const orderStatus = await DataFind(
      `SELECT * FROM tbl_orderstatus WHERE status = '${cleanStatus}' OR id = '${cleanStatus}'`,
    );
    if (orderStatus.length > 0) {
      statusCondition = `tbl_order.order_status = '${orderStatus[0].id}'`;
    }
  }

  // Normalize search filter
  let searchCondition = "";
  if (
    searchParam &&
    typeof searchParam === "string" &&
    searchParam.trim().length > 0
  ) {
    const cleanSearch = searchParam.trim().replace(/'/g, "\\'");
    searchCondition = `(tbl_order.order_id LIKE '%${cleanSearch}%' OR tbl_customer.name LIKE '%${cleanSearch}%' OR tbl_customer.number LIKE '%${cleanSearch}%' OR tbl_store.name LIKE '%${cleanSearch}%' OR tbl_orderstatus.status LIKE '%${cleanSearch}%' OR CAST(tbl_order.id AS CHAR) LIKE '%${cleanSearch}%')`;
  }

  let login = "store";
  let scopeConditions = [];

  if (loginas == 0) {
    login = "customer";
    scopeConditions.push(`tbl_order.customer_id = ${id}`);
  } else {
    const rolldetail = await DataFind(`
      SELECT 
        sr.*, 
        r.roll_status, 
        r.rollType 
      FROM tbl_staff_roll sr
      JOIN tbl_roll r ON sr.main_roll_id = r.id
      WHERE sr.id = ${roll}
    `);

    const canViewAll = Boolean(
      !isStaff ||
      (rolldetail && rolldetail.length > 0 && rolldetail[0].all_staff_records && rolldetail[0].all_staff_records.includes("read"))
    );

    if (isStaff && staffStoreId) {
      login = "store";
      scopeConditions.push(`tbl_order.store_id = '${staffStoreId}'`);
      if (!canViewAll) {
        scopeConditions.push(`(tbl_order.created_by = '1,${id}' OR tbl_order.created_by = '${id}' OR tbl_order.created_by LIKE '0,%')`);
      }
    } else if (
      rolldetail &&
      rolldetail.length > 0 &&
      rolldetail[0].rollType === "master" &&
      rolldetail[0].orders &&
      rolldetail[0].orders.includes("read")
    ) {
      const multiy = await DataFind("SELECT type FROM tbl_master_shop");
      if (multiy && multiy.length > 0 && multiy[0].type == 1) {
        login = "master";
        // master can see all stores
      } else {
        login = "store";
        const storeID = await DataFind(
          `SELECT * FROM tbl_admin WHERE id = ${id}`,
        );
        const sId = storeID && storeID.length > 0 ? storeID[0].store_ID : store;
        scopeConditions.push(`tbl_order.store_id = '${sId}'`);
      }
    } else if (
      rolldetail &&
      rolldetail.length > 0 &&
      rolldetail[0].rollType === "store" &&
      rolldetail[0].orders &&
      rolldetail[0].orders.includes("read")
    ) {
      login = "store";
      scopeConditions.push(`tbl_order.store_id = ${store}`);
    } else {
      const adminData = await DataFind(
        `SELECT * FROM tbl_admin WHERE id = ${id}`,
      );
      if (adminData.length > 0) {
        const multiy = await DataFind("SELECT type FROM tbl_master_shop");
        if (multiy && multiy.length > 0 && multiy[0].type == 1) {
          login = "master";
        } else {
          login = "store";
          scopeConditions.push(
            `tbl_order.store_id = '${adminData[0].store_ID}'`,
          );
        }
      } else {
        return { authorized: false };
      }
    }
  }

  const allConditions = [...scopeConditions];
  if (loginas != 0) {
    // Unaccepted customer pickup requests ('Submitted') live on the dedicated Pickup Requests page
    allConditions.push(`tbl_order.order_status != ${ORDER_STATUS_SUBMITTED}`);
  }
  if (statusCondition) allConditions.push(statusCondition);
  if (searchCondition) allConditions.push(searchCondition);

  const whereClause =
    allConditions.length > 0 ? `WHERE ${allConditions.join(" AND ")}` : "";
  const query = `
    SELECT tbl_order.*, 
           COALESCE(tbl_customer.name, "") as name, 
           COALESCE(tbl_customer.number, "") as number,
           COALESCE(tbl_store.name, "") as storeName, 
           COALESCE(tbl_orderstatus.status, "") as orderStatus  
    FROM tbl_order 
    LEFT JOIN tbl_orderstatus ON tbl_order.order_status = tbl_orderstatus.id
    LEFT JOIN tbl_customer ON tbl_order.customer_id = tbl_customer.id 
    LEFT JOIN tbl_store ON tbl_order.store_id = tbl_store.id
    ${whereClause} 
    ORDER BY tbl_order.id DESC, tbl_order.order_id DESC 
    LIMIT ${limit} OFFSET ${offset}
  `;

  return { authorized: true, query, login, isStaff, staffStoreId };
}

router.get("/list/data", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    const { isStaff, staffStoreId } = await getStaffScope(id, loginas);

    let scopeConditions = [];
    let login = "store";

    if (loginas == 0) {
      login = "customer";
      scopeConditions.push(`tbl_order.customer_id = ${id}`);
    } else if (accessdata && accessdata.isDriver && accessdata.driverProfile) {
      login = "store";
      const drvId = Number(accessdata.driverProfile.id);
      const drvStoreId = Number(accessdata.driverProfile.store_id || staffStoreId || store || 0);
      if (drvStoreId > 0) {
        scopeConditions.push(`tbl_order.store_id = '${drvStoreId}'`);
      }
      scopeConditions.push(`(tbl_order.pickup_man_id = ${drvId} OR tbl_order.delivery_man_id = ${drvId})`);
    } else {
      const rolldetail = await DataFind(`
        SELECT sr.*, r.roll_status, r.rollType 
        FROM tbl_staff_roll sr
        JOIN tbl_roll r ON sr.main_roll_id = r.id
        WHERE sr.id = ${roll}
      `);

      const canViewAll = Boolean(
        !isStaff ||
        (rolldetail && rolldetail.length > 0 && rolldetail[0].all_staff_records && rolldetail[0].all_staff_records.includes("read"))
      );

      if (isStaff && staffStoreId) {
        login = "store";
        scopeConditions.push(`tbl_order.store_id = '${staffStoreId}'`);
        if (!canViewAll) {
          scopeConditions.push(`(tbl_order.created_by = '1,${id}' OR tbl_order.created_by = '${id}' OR tbl_order.created_by LIKE '0,%')`);
        }
      } else if (
        rolldetail &&
        rolldetail.length > 0 &&
        rolldetail[0].rollType === "master" &&
        rolldetail[0].orders &&
        rolldetail[0].orders.includes("read")
      ) {
        const multiy = await DataFind("SELECT type FROM tbl_master_shop");
        if (multiy && multiy.length > 0 && multiy[0].type == 1) {
          login = "master";
        } else {
          login = "store";
          const storeID = await DataFind(
            `SELECT * FROM tbl_admin WHERE id = ${id}`,
          );
          const sId =
            storeID && storeID.length > 0 ? storeID[0].store_ID : store;
          scopeConditions.push(`tbl_order.store_id = '${sId}'`);
        }
      } else if (
        rolldetail &&
        rolldetail.length > 0 &&
        rolldetail[0].rollType === "store" &&
        rolldetail[0].orders &&
        rolldetail[0].orders.includes("read")
      ) {
        login = "store";
        scopeConditions.push(`tbl_order.store_id = ${store}`);
      } else {
        const adminData = await DataFind(
          `SELECT * FROM tbl_admin WHERE id = ${id}`,
        );
        if (adminData.length > 0) {
          const multiy = await DataFind("SELECT type FROM tbl_master_shop");
          if (multiy && multiy.length > 0 && multiy[0].type == 1) {
            login = "master";
          } else {
            login = "store";
            scopeConditions.push(
              `tbl_order.store_id = '${adminData[0].store_ID}'`,
            );
          }
        }
      }
    }

    if (loginas != 0) {
      // Submitted customer pickup requests remain on Pickup Requests until Accepted
      scopeConditions.push(`tbl_order.order_status != ${ORDER_STATUS_SUBMITTED}`);
    }

    const filterConditions = [];
    const statusParam = req.query.status_filter || req.query.status;
    if (
      statusParam &&
      ![
        "all",
        "ALL",
        "__ALL__ORDERS__00911",
        "__ALL__ORDERS__00911#",
        "",
        "0",
      ].includes(String(statusParam).trim())
    ) {
      const cleanStatus = String(statusParam).trim().replace(/'/g, "\\'");
      const orderStatus = await DataFind(
        `SELECT * FROM tbl_orderstatus WHERE status = '${cleanStatus}' OR id = '${cleanStatus}'`,
      );
      if (orderStatus.length > 0) {
        filterConditions.push(
          `tbl_order.order_status = '${orderStatus[0].id}'`,
        );
      }
    }

    const storeParam = req.query.store_filter || req.query.store_id;
    if (
      storeParam &&
      login === "master" &&
      !["all", "ALL", "", "0"].includes(String(storeParam).trim())
    ) {
      const cleanStore = String(storeParam).trim().replace(/'/g, "\\'");
      filterConditions.push(`tbl_order.store_id = '${cleanStore}'`);
    }

    const orderTypeParam = req.query.order_type;
    if (
      orderTypeParam &&
      !["all", "ALL", "", "0"].includes(String(orderTypeParam).trim())
    ) {
      const cleanOrderType = String(orderTypeParam).trim().replace(/'/g, "\\'");
      filterConditions.push(`tbl_order.order_type = '${cleanOrderType}'`);
    }

    if (req.query.start_date) {
      const cleanStartDate = String(req.query.start_date)
        .trim()
        .replace(/'/g, "\\'");
      filterConditions.push(
        `DATE(tbl_order.order_date) >= '${cleanStartDate}'`,
      );
    }
    if (req.query.end_date) {
      const cleanEndDate = String(req.query.end_date)
        .trim()
        .replace(/'/g, "\\'");
      filterConditions.push(`DATE(tbl_order.order_date) <= '${cleanEndDate}'`);
    }

    const isMasterRole = Boolean(
      accessdata &&
      (accessdata.logas === "master" || accessdata.roll?.rollType === "master"),
    );
    const canDelete = Boolean(
      isMasterRole ||
      (accessdata &&
      accessdata.roll &&
      accessdata.roll.orders &&
      accessdata.roll.orders.includes("delete")),
    );
    const canEdit = Boolean(
      isMasterRole ||
      (accessdata &&
      accessdata.roll &&
      accessdata.roll.orders &&
      accessdata.roll.orders.includes("edit")),
    );
    const canCollectPayment = Boolean(
      isMasterRole ||
      (accessdata &&
      accessdata.roll &&
      accessdata.roll.order_payment_collect &&
      accessdata.roll.order_payment_collect.includes("write")),
    );

    const result = await paginateDataTable(req, {
      select: `tbl_order.*, 
               COALESCE(tbl_customer.name, '') AS customer_name, 
               COALESCE(tbl_customer.number, '') AS customer_number,
               COALESCE(tbl_store.name, '') AS storeName, 
               COALESCE(tbl_orderstatus.status, '') AS orderStatusName`,
      from: `tbl_order 
             LEFT JOIN tbl_orderstatus ON tbl_order.order_status = tbl_orderstatus.id
             LEFT JOIN tbl_customer ON tbl_order.customer_id = tbl_customer.id 
             LEFT JOIN tbl_store ON tbl_order.store_id = tbl_store.id`,
      searchColumns: [
        "tbl_order.order_id",
        "tbl_customer.name",
        "tbl_customer.number",
        "tbl_store.name",
        "tbl_orderstatus.status",
        "tbl_order.reference_number",
        "tbl_order.order_type",
      ],
      baseWhere: scopeConditions,
      filterWhere: filterConditions,
      defaultOrder: 'tbl_order.id DESC, tbl_order.order_id DESC',
      columnMap: {
        0: 'tbl_order.id',
        1: 'tbl_order.order_date',
        2: 'tbl_customer.name',
        3: 'tbl_order.gross_total',
        4: 'tbl_order.paid_amount',
        5: 'tbl_order.order_status',
      },
      postProcess: async (rows) => {
        await ensureRacksSchema();
        const allRacks = await DataFind("SELECT id, rack_name FROM tbl_racks WHERE delet_flage = '0'");
        const rackMap = {};
        (allRacks || []).forEach((r) => {
          rackMap[String(r.id)] = r.rack_name;
        });

        return rows.map((order) => {
          const oDate = order.order_date
            ? new Date(order.order_date)
            : new Date();
          const dDate = order.delivery_date
            ? new Date(order.delivery_date)
            : new Date();
          const oDay = (oDate.getDate() < 10 ? "0" : "") + oDate.getDate();
          const oMonth =
            (oDate.getMonth() + 1 < 10 ? "0" : "") + (oDate.getMonth() + 1);
          const oYear = oDate.getFullYear();
          const dDay = (dDate.getDate() < 10 ? "0" : "") + dDate.getDate();
          const dMonth =
            (dDate.getMonth() + 1 < 10 ? "0" : "") + (dDate.getMonth() + 1);
          const dYear = dDate.getFullYear();

          const formattedOrderDate = `${oYear}-${oMonth}-${oDay}`;
          const formattedDeliveryDate = `${dYear}-${dMonth}-${dDay}`;

          const pDate = order.pickup_date ? new Date(order.pickup_date) : null;
          let formattedPickupDate = "";
          if (pDate && !isNaN(pDate.getTime())) {
            const pDay = (pDate.getDate() < 10 ? "0" : "") + pDate.getDate();
            const pMonth =
              (pDate.getMonth() + 1 < 10 ? "0" : "") + (pDate.getMonth() + 1);
            const pYear = pDate.getFullYear();
            formattedPickupDate = `${pYear}-${pMonth}-${pDay}`;
          }

          const rDate = order.ready_date ? new Date(order.ready_date) : (order.delivery_date ? new Date(order.delivery_date) : null);
          let formattedReadyDate = "";
          if (rDate && !isNaN(rDate.getTime())) {
            const rDay = (rDate.getDate() < 10 ? "0" : "") + rDate.getDate();
            const rMonth =
              (rDate.getMonth() + 1 < 10 ? "0" : "") + (rDate.getMonth() + 1);
            const rYear = rDate.getFullYear();
            formattedReadyDate = `${rYear}-${rMonth}-${rDay}`;
          }

          const isZeroItemOrder = !order.service_list || order.service_list === '' || order.service_list === '0' || order.service_list === 'null';

          let statusClass = "status-processing";
          if (order.order_status == 1) statusClass = "status-pending";
          else if (order.order_status == 2) statusClass = "status-processing";
          else if (order.order_status == 3) statusClass = "status-ready";
          else if (order.order_status == 4) statusClass = "status-delivered";
          else if (order.order_status == 5) statusClass = "status-returned";
          else if (order.order_status == 6) {
            statusClass = "status-cancelled";
            order.orderStatusName = order.void_reason ? `Void (${order.void_reason})` : "Voided";
          } else if (order.order_status == 8) {
            statusClass = "status-draft";
            order.orderStatusName = "Draft";
          } else if (order.order_status == 9) {
            statusClass = "status-submitted";
            order.orderStatusName = order.orderStatusName || "Submitted";
          } else if (order.order_status == 10) {
            statusClass = "status-accepted";
            order.orderStatusName = order.orderStatusName || "Accepted";
          }

          let rackNames = [];
          if (
            order.rack_ids &&
            ![4, 5, 6].includes(Number(order.order_status)) &&
            String(order.is_delivered) !== "1"
          ) {
            rackNames = String(order.rack_ids)
              .split(",")
              .map((rId) => rackMap[String(rId).trim()])
              .filter(Boolean);
          }

          return {
            ...order,
            formattedOrderDate,
            formattedDeliveryDate,
            formattedPickupDate,
            formattedReadyDate,
            isZeroItemOrder,
            order_type: order.order_type || 'Counter • Counter',
            statusClass,
            rackNames,
            canDelete: false,
            canEdit,
            canCollectPayment,
            isMaster: login === "master",
          };

        });
      },
    });

    res.json(result);
  } catch (error) {
    console.error("/order/list/data error:", error);
    res.status(500).json({ error: error.message, data: [] });
  }
});

router.get("/list", auth, async (req, res) => {
  try {
    const accessdata = await access(req.user);
    const built = await buildOrderListQuery(
      req.user,
      req.query.status,
      req.query.search,
      10,
      0,
    );
    if (!built.authorized) {
      req.flash("error", "You Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }

    const orderlist = await DataFind(built.query);
    const Ordersatus = await DataFind(
      `SELECT * FROM tbl_orderstatus WHERE id != ${ORDER_STATUS_SUBMITTED} ORDER BY id ASC`
    );
    const storeList = await DataFind(
      "SELECT id, name FROM tbl_store WHERE status=1 AND delete_flage=0",
    );

    res.render("order", {
      login: built.login,
      isStaff: built.isStaff,
      staffStoreId: built.staffStoreId,
      Ordersatus,
      orderlist,
      storeList,
      accessdata,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("/order/list error:", error);
    res.redirect(req.get("Referrer") || "/");
  }
});

router.post("/getmore", auth, async (req, res) => {
  try {
    const { from, orderstatus, search } = req.body;
    const accessdata = await access(req.user);
    const offset = parseInt(from) || 0;
    const built = await buildOrderListQuery(
      req.user,
      orderstatus,
      search,
      10,
      offset,
    );
    if (!built.authorized) {
      return res.status(403).send({ error: "Unauthorized", orderlists: [] });
    }

    const orderlists = await DataFind(built.query);
    return res.send({
      orderlists,
      accessdata,
      login: built.login,
      isStaff: built.isStaff,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("/order/getmore error:", error);
    res.status(500).send({ error: error.message, orderlists: [] });
  }
});

// Permanently disabled: Once an order is created, the record is permanent and can NEVER be deleted.
const blockOrderDeleteHandler = async (req, res) => {
  try {
    const accessdata = await access(req.user).catch(() => null);
    const orderId = parseInt(req.params.id, 10) || null;
    let orderRow = null;
    if (orderId) {
      const rows = await mySqlQury("SELECT id, order_id, store_id, gross_total, paid_amount FROM tbl_order WHERE id = ? LIMIT 1", [orderId]).catch(() => []);
      if (rows && rows.length > 0) orderRow = rows[0];
    }

    logSecurityAuditEvent({
      storeId: Number(orderRow?.store_id || req.user?.store || 0),
      orderId: orderRow ? Number(orderRow.id) : orderId,
      orderCode: orderRow ? orderRow.order_id : null,
      eventType: "blocked_order_delete",
      severity: "high",
      req,
      accessdata,
      amountBefore: orderRow ? roundMoney(orderRow.gross_total) : null,
      amountAfter: orderRow ? roundMoney(orderRow.paid_amount) : null,
      reason: "Blocked attempt to permanently delete an order record (order deletion is disabled).",
      metadata: { method: req.method, path: req.originalUrl },
    }).catch(() => {});

    const msg = "Order deletion is permanently disabled. Once created, order records are permanent and may only be voided before any deposit or payment is recorded.";
    if (req.xhr || (req.headers.accept && req.headers.accept.includes("application/json"))) {
      return res.status(403).json({ success: false, status: "error", message: msg });
    }
    req.flash("error", msg);
    return res.redirect("/order/list");
  } catch (error) {
    console.error("Error in blocked /order/delete/:id:", error);
    if (req.xhr || (req.headers.accept && req.headers.accept.includes("application/json"))) {
      return res.status(403).json({ success: false, status: "error", message: "Order deletion is permanently disabled." });
    }
    req.flash("error", "Order deletion is permanently disabled.");
    return res.redirect("/order/list");
  }
};
router.get("/delete/:id", auth, blockOrderDeleteHandler);
router.post("/delete/:id", auth, blockOrderDeleteHandler);

router.get("/view/:id", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const orderid = req.params.id;

    const order = await DataFind(
      "SELECT tbl_order.*,tbl_orderstatus.status as status FROM tbl_order join tbl_orderstatus on tbl_order.order_status=tbl_orderstatus.id WHERE tbl_order.id=" +
        orderid +
        "",
    );

    if (!order || order.length === 0) {
      req.flash("error", "Order not found");
      return res.redirect("/order/list");
    }

    if (loginas == 0 && String(order[0].customer_id) !== String(id)) {
      req.flash("error", "You are not authorized to view this order");
      return res.redirect("/index");
    }

    const { isStaff, staffStoreId } = await getStaffScope(id, loginas);
    if (isStaff && staffStoreId && order[0].store_id != staffStoreId) {
      req.flash(
        "error",
        "You are not authorized to view orders from other stores",
      );
      return res.redirect("/order/list");
    }

    var splite_id = order[0].order_id.split(/[A-Z-a-z]/).join("");

    const storedata = await DataFind(
      "SELECT * FROM tbl_store WHERE id=" + order[0].store_id + "",
    );
    const currentStatusNum = Number(order[0].order_status) || 1;
    const Ordersatus = await mySqlQury(
      `SELECT * FROM tbl_orderstatus
       WHERE (id NOT IN (7, 8, 9, 10) OR id = ?)
       ORDER BY id ASC`,
      [currentStatusNum]
    );
    const rawServiceList = (order[0].service_list || "").trim();
    const orderServiceList = (rawServiceList && rawServiceList !== "0")
      ? await DataFind(
          "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
            rawServiceList +
            "')",
        )
      : [];
    const addonlist = await DataFind(
      "SELECT * from tbl_addons WHERE find_in_set(tbl_addons.id,'" +
        order[0].addon_data +
        "')",
    );
    const payments = await getOrderPaymentHistory(orderid, { includeVoided: true });
    const paymentStatus = computeOrderPaymentStatus(
      order[0].gross_total,
      order[0].paid_amount,
      order[0].balance_amount,
    );
    let customerData = {
      id: 0,
      name: "Unknown Customer",
      number: "",
      email: "",
      address: "",
      taxnumber: "",
      memo: "",
    };
    if (order[0].customer_id) {
      const customer = await DataFind(
        "SELECT * FROM tbl_customer WHERE id=" + order[0].customer_id + "",
      );
      if (customer && customer.length > 0) {
        customerData = customer[0];
      }
    }
    const account = await DataFind(
      "SELECT * FROM tbl_account WHERE store_ID=" +
        order[0].store_id +
        "  AND delet_flage != '1' ",
    );

    const accessdata = await access(req.user);

    const isDriverView = Boolean(accessdata && accessdata.isDriver && accessdata.driverProfile);
    if (isDriverView) {
      const drvId = Number(accessdata.driverProfile.id);
      const drvStoreId = Number(accessdata.driverProfile.store_id || 0);
      const isAssignedToDriver =
        Number(order[0].pickup_man_id || 0) === drvId ||
        Number(order[0].delivery_man_id || 0) === drvId;
      if ((drvStoreId > 0 && Number(order[0].store_id) !== drvStoreId) || !isAssignedToDriver) {
        req.flash("error", "You are not authorized to view an order that is not assigned to you.");
        return res.redirect("/driver/orders");
      }
    }

    // Fetch active stores (excluding current store) for 'Deliver to Store' transfer
    const availableStores = await DataFind(
      "SELECT id, name, mobile_number, city FROM tbl_store WHERE status = '1' AND delete_flage = '0' AND id != " +
        order[0].store_id +
        " ORDER BY name ASC",
    );

    let transferredFromStore = null;
    if (order[0].transferred_from_store_id) {
      const origStore = await DataFind(
        "SELECT id, name, mobile_number, city FROM tbl_store WHERE id = " +
          order[0].transferred_from_store_id,
      );
      if (origStore && origStore.length > 0) {
        transferredFromStore = origStore[0];
      }
    }

    await ensureRacksSchema();
    const rawRacks = await DataFind(
      `SELECT id, rack_name, store_id FROM tbl_racks WHERE store_id = '${order[0].store_id}' AND delet_flage = '0' ORDER BY rack_name ASC`
    );
    const usageMap = await computeRackUsageMap(order[0].store_id);
    const currentOrderRackIds = (
      order[0].rack_ids &&
      ![4, 5, 6].includes(Number(order[0].order_status)) &&
      String(order[0].is_delivered) !== "1"
    )
      ? String(order[0].rack_ids)
          .split(",")
          .map((r) => String(r).trim())
          .filter(Boolean)
      : [];

    const storeRacks = (rawRacks || []).map((r) => {
      const u = usageMap[String(r.id)] || { itemCount: 0, orderCount: 0, orders: [] };
      return {
        ...r,
        itemCount: u.itemCount,
        orderCount: u.orderCount,
        isAssignedToThisOrder: currentOrderRackIds.includes(String(r.id)),
      };
    });

    const assignedRacks = storeRacks.filter((r) =>
      currentOrderRackIds.includes(String(r.id))
    );

    const customerPreference = await resolveCustomerCommunicationPreference(order[0].customer_id).catch(() => null);
    const communicationLogs = await getOrderCommunicationLogs(order[0].id).catch(() => []);

    const viewScope = await resolveUserStoreScope(req.user, accessdata);
    const canVoidPayment = canVoidOrderPayment(accessdata, viewScope);
    const depositInfo = await hasOrderEverReceivedDeposit(order[0]);

    await ensureDeliveryAssignmentSchema();
    let assignedDeliveryMan = null;
    if (order[0].delivery_man_id && Number(order[0].delivery_man_id) > 0) {
      const dmRows = await mySqlQury(
        `SELECT id, full_name, mobile_number, whatsapp_number, vehicle_type, vehicle_number, availability_status
         FROM tbl_delivery_men
         WHERE id = ? AND delet_flage = 0
         LIMIT 1`,
        [Number(order[0].delivery_man_id)]
      ).catch(() => []);
      if (dmRows && dmRows[0]) {
        assignedDeliveryMan = {
          ...dmRows[0],
          assignment_mode: order[0].delivery_assignment_mode || "manual",
          assigned_at: order[0].delivery_assigned_at || null,
        };
      }
    }

    let assignedPickupDriver = null;
    if (order[0].pickup_man_id && Number(order[0].pickup_man_id) > 0) {
      const pmRows = await mySqlQury(
        `SELECT id, full_name, mobile_number, whatsapp_number, vehicle_type, vehicle_number, availability_status
         FROM tbl_delivery_men
         WHERE id = ? AND delet_flage = 0
         LIMIT 1`,
        [Number(order[0].pickup_man_id)]
      ).catch(() => []);
      if (pmRows && pmRows[0]) {
        assignedPickupDriver = {
          ...pmRows[0],
          assignment_mode: order[0].pickup_assignment_mode || "manual",
          assigned_at: order[0].pickup_assigned_at || null,
        };
      }
    }

    const deliveryReqMap = await loadLatestDeliveryRequestsByOrderIds([order[0].id]).catch(() => ({}));
    const deliveryRequest = deliveryReqMap[String(order[0].id)] || null;
    const deliveryEligibility = isOrderEligibleForDeliveryRequest(order[0]);
    const hasSubmittedDeliveryRequest = Boolean(deliveryRequest && deliveryRequest.status === "submitted");
    const hasAcceptedDeliveryRequest = Boolean(deliveryRequest && deliveryRequest.status === "accepted");
    const canRequestDelivery = Boolean(
      loginas == 0 && deliveryEligibility.eligible && !hasSubmittedDeliveryRequest && !hasAcceptedDeliveryRequest
    );
    const canModifyDeliveryRequest = Boolean(
      loginas == 0 && deliveryEligibility.eligible && hasSubmittedDeliveryRequest
    );
    const formattedDeliveryDateTime = order[0].delivery_date
      ? formatDeliveryDateWithWindow(order[0].delivery_date, order[0].delivery_time_window)
      : "";
    const customerDefaultAddress = formatCustomerProfileAddress(customerData);

    const effPickupAddr =
      (order[0].pickup_address && String(order[0].pickup_address).trim()) || customerDefaultAddress || "";
    const effDeliveryAddr =
      (order[0].delivery_address && String(order[0].delivery_address).trim()) || customerDefaultAddress || "";
    const pickupMapsUrl = effPickupAddr ? buildGoogleMapsDirectionsUrl(effPickupAddr) : "";
    const deliveryMapsUrl = effDeliveryAddr ? buildGoogleMapsDirectionsUrl(effDeliveryAddr) : "";
    const customerMapsUrl = customerDefaultAddress ? buildGoogleMapsDirectionsUrl(customerDefaultAddress) : (pickupMapsUrl || deliveryMapsUrl || "");

    const actorIds = Array.from(
      new Set(
        [order[0].picked_up_by, order[0].delivered_by]
          .map((x) => parseInt(x, 10))
          .filter((n) => !isNaN(n) && n > 0)
      )
    );
    let pickedUpByName = "";
    let deliveredByName = "";
    if (actorIds.length > 0) {
      const actorRows = await mySqlQury(
        `SELECT id, name FROM tbl_admin WHERE id IN (${actorIds.map(() => "?").join(",")})`,
        actorIds
      ).catch(() => []);
      const actorMap = new Map((actorRows || []).map((a) => [Number(a.id), a.name || ""]));
      if (order[0].picked_up_by) pickedUpByName = actorMap.get(Number(order[0].picked_up_by)) || "";
      if (order[0].delivered_by) deliveredByName = actorMap.get(Number(order[0].delivered_by)) || "";
    }

    const canDriverTogglePickup = Boolean(
      isDriverView && Number(order[0].pickup_man_id || 0) === Number(accessdata.driverProfile.id)
    );
    const canDriverToggleDelivery = Boolean(
      isDriverView && Number(order[0].delivery_man_id || 0) === Number(accessdata.driverProfile.id)
    );

    res.render("order_details", {
      order: order[0],
      Ordersatus,
      orderServiceList,
      addonlist,
      payments,
      paymentStatus,
      canVoidPayment,
      hasAnyDeposit: depositInfo.hasDeposit,
      canDeleteOrder: false,
      customer: customerData,
      customerPreference,
      communicationLogs: communicationLogs || [],
      storedata: storedata && storedata.length > 0 ? storedata[0] : {},
      account,
      accessdata,
      availableStores: availableStores || [],
      transferredFromStore,
      storeRacks,
      assignedRacks,
      assignedDeliveryMan,
      assignedPickupDriver,
      deliveryRequest,
      canRequestDelivery,
      canModifyDeliveryRequest,
      formattedDeliveryDateTime,
      customerDefaultAddress,
      pickupMapsUrl,
      deliveryMapsUrl,
      customerMapsUrl,
      pickedUpByName,
      deliveredByName,
      isDriverView,
      canDriverTogglePickup,
      canDriverToggleDelivery,
      language: req.language_data,
      language_name: req.language_name,
      splite_id,
    });
  } catch (error) {
    console.log(error);
    req.flash("error", "Error loading order details: " + error.message);
    return res.redirect("/order/list");
  }
});

router.get("/changestatus/:id", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({
        status: "error",
        message: "For demo purpose we disabled crud operations!!",
        messge: "For demo purpose we disabled crud operations!!",
      });
    }
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0 || accessdata?.logas === "custmor") {
      return res
        .status(403)
        .json({ status: "error", message: "You are not authorized for this.", messge: "You are not authorized for this." });
    }

    const scope = await resolveUserStoreScope(req.user, accessdata);
    if (!canEditOrders(accessdata, scope)) {
      return res
        .status(403)
        .json({ status: "error", message: "You do not have permission to change order status.", messge: "You do not have permission to change order status." });
    }

    const parts = String(req.params.id || "").split(",");
    const statusid = parseInt(parts[0], 10);
    const orderid = parseInt(parts[1], 10);
    if (!Number.isInteger(orderid) || orderid <= 0 || !Number.isInteger(statusid) || statusid <= 0) {
      return res.status(400).json({ status: "error", message: "Invalid order or status ID.", messge: "Invalid order or status ID." });
    }

    const statusRows = await mySqlQury("SELECT id, status FROM tbl_orderstatus WHERE id = ? LIMIT 1", [statusid]);
    if (!statusRows || statusRows.length === 0) {
      return res.status(400).json({ status: "error", message: "Selected order status does not exist.", messge: "Selected order status does not exist." });
    }

    const targetOrderRows = await mySqlQury(
      "SELECT * FROM tbl_order WHERE id = ? LIMIT 1",
      [orderid],
    );
    if (!targetOrderRows || targetOrderRows.length === 0) {
      return res.status(404).json({ status: "error", message: "Order not found.", messge: "Order not found." });
    }
    const targetOrder = targetOrderRows[0];
    if (!assertOrderStoreAccess(targetOrder, scope)) {
      return res.status(403).json({
        status: "error",
        message: "You are not authorized to change status of orders from another store.",
        messge: "You are not authorized to change status of orders from another store.",
      });
    }

    const depositInfo =
      Number(statusid) === 6 ? await hasOrderEverReceivedDeposit(targetOrder) : null;
    const transitionCheck = validateStatusTransition({
      order: targetOrder,
      targetStatusId: statusid,
      scope,
      depositInfo,
    });
    if (!transitionCheck.allowed) {
      if (transitionCheck.blockedByDeposit) {
        logSecurityAuditEvent({
          storeId: Number(targetOrder.store_id) || 0,
          orderId: orderid,
          orderCode: targetOrder.order_id,
          eventType: "blocked_void_after_deposit",
          severity: "high",
          req,
          accessdata,
          amountBefore: roundMoney(targetOrder.gross_total),
          amountAfter: depositInfo ? depositInfo.totalEverPaid : roundMoney(targetOrder.paid_amount),
          reason: "Blocked attempt to void/cancel order after deposit/payment was recorded (via status change).",
          metadata: {
            target_status: statusid,
            payment_count: depositInfo ? depositInfo.paymentCount : 0,
            active_paid: depositInfo ? depositInfo.activePaid : roundMoney(targetOrder.paid_amount),
            total_ever_paid: depositInfo ? depositInfo.totalEverPaid : roundMoney(targetOrder.paid_amount),
          },
        }).catch(() => {});
      }
      return res.status(transitionCheck.code || 400).json({
        status: "error",
        message: transitionCheck.message,
        messge: transitionCheck.message,
      });
    }

    const paidAmt = roundMoney(targetOrder.paid_amount);
    const statusNum = Number(statusid);
    const prevStatusNum = Number(targetOrder.order_status) || 0;

    await ensureRacksSchema();
    let rackUpdateClause = "";
    if ([4, 5, 6].includes(statusNum)) {
      // Automatically release racks when order is Delivered, Returned, or Cancelled
      rackUpdateClause = `,rack_ids=NULL`;
    } else if (req.query.rack_ids !== undefined) {
      const cleanRacks = String(req.query.rack_ids || "")
        .split(",")
        .map((r) => parseInt(r.trim(), 10))
        .filter((n) => !isNaN(n) && n > 0)
        .join(",");
      rackUpdateClause = cleanRacks ? `,rack_ids='${cleanRacks}'` : `,rack_ids=NULL`;
    }

    // Keep is_delivered / delivered_at / delivered_by synchronized with order_status = 4 (Deliver)
    let deliverySyncClause = "";
    if (statusNum === 4) {
      deliverySyncClause = `,is_delivered='1',delivered_at=COALESCE(delivered_at, CURRENT_TIMESTAMP),delivered_by='${id}'`;
    } else if (prevStatusNum === 4 || String(targetOrder.is_delivered) === "1") {
      deliverySyncClause = `,is_delivered='0',delivered_at=NULL,delivered_by=NULL`;
    }

    // When cancelling an unpaid order (status 6), clear remaining balance_amount so dues never stay inflated
    const cancelBalanceClause = statusNum === 6 ? `,balance_amount=0` : "";

    const orderupdate = await DataUpdate(
      `tbl_order`,
      `order_status=${statusNum},commission_status=${
        statusNum === 6 ? "'0'" : "'1'"
      }${rackUpdateClause}${deliverySyncClause}${cancelBalanceClause},stutus_change_date=CURRENT_TIMESTAMP`,
      `id=${orderid}`,
      req.hostname,
      req.protocol,
    );

    if (orderupdate == -1) {
      return res.status(500).json({
        status: "error",
        message: "Failed to update order status, please try again.",
        messge: "Failed to update order status, please try again.",
      });
    }

    if ([5, 6].includes(statusNum)) {
      logSecurityAuditEvent({
        storeId: Number(targetOrder.store_id) || 0,
        orderId: orderid,
        orderCode: targetOrder.order_id,
        eventType: "status_cancelled",
        severity: statusNum === 6 ? "high" : "warning",
        req,
        accessdata,
        amountBefore: roundMoney(targetOrder.gross_total),
        amountAfter: statusNum === 6 ? 0 : roundMoney(targetOrder.gross_total),
        reason:
          statusNum === 6
            ? `Order status changed to Cancelled (from status ${targetOrder.order_status})`
            : `Order status changed to Returned (from status ${targetOrder.order_status})`,
        metadata: {
          previous_status: prevStatusNum,
          new_status: statusNum,
          print_count: Number(targetOrder.print_count) || 0,
          paid_amount: paidAmt,
        },
      }).catch(() => {});
    } else if (transitionCheck.unpaidDeliveryOverride) {
      logSecurityAuditEvent({
        storeId: Number(targetOrder.store_id) || 0,
        orderId: orderid,
        orderCode: targetOrder.order_id,
        eventType: "unpaid_delivery_override",
        severity: "warning",
        req,
        accessdata,
        amountBefore: roundMoney(targetOrder.gross_total),
        amountAfter: paidAmt,
        reason: `Admin marked order #${targetOrder.order_id} Delivered with unpaid balance of ${roundMoney(targetOrder.balance_amount).toFixed(2)}`,
        metadata: {
          previous_status: prevStatusNum,
          new_status: statusNum,
          balance_amount: roundMoney(targetOrder.balance_amount),
        },
      }).catch(() => {});
    }

    if ([4, 5, 6].includes(statusNum)) {
      const reasonMap = { 4: "delivered", 5: "returned", 6: "cancelled" };
      await closeOrderRackHistory({
        orderId: orderid,
        reason: reasonMap[statusNum] || "released",
        actor: `${req.user.loginas},${id}`,
      });
    } else if (req.query.rack_ids !== undefined) {
      await syncOrderRackHistory({
        orderId: orderid,
        newRackIds: req.query.rack_ids,
        actor: `${req.user.loginas},${id}`,
        releaseReason: "reassigned",
      });
    }

    broadcastCalendarChange({
      action: "status_changed",
      order_id: orderid,
      order_code: targetOrder.order_id,
      order_status: statusNum,
      is_delivered: statusNum === 4 ? "1" : "0",
    });

    const storedata = await mySqlQury(
      `SELECT tbl_order.order_id, tbl_order.store_id, tbl_orderstatus.status, tbl_store.name,
              tbl_store.mobile_number, tbl_store.store_email, tbl_store.city
       FROM tbl_order
       JOIN tbl_orderstatus ON tbl_order.order_status = tbl_orderstatus.id
       JOIN tbl_store ON tbl_order.store_id = tbl_store.id
       WHERE tbl_order.id = ? LIMIT 1`,
      [orderid]
    );

    const order_date = await mySqlQury("SELECT * FROM tbl_order WHERE id = ? LIMIT 1", [orderid]);
    const currentOrd = (order_date && order_date[0]) || targetOrder;
    const statusLabel = (storedata && storedata[0] && storedata[0].status) || statusRows[0].status;

    const date = new Date();
    const day = (date.getDate() < 10 ? "0" : "") + date.getDate();
    const month = (date.getMonth() + 1 < 10 ? "0" : "") + (date.getMonth() + 1);
    const year = date.getFullYear();
    const fullDate = `${year}-${month}-${day}`;

    await DataInsert(
      `tbl_notification`,
      `invoice, date, sender, received, notification`,
      `'${currentOrd.order_id}', '${fullDate}', '${accessdata.topbardata.id}', '${currentOrd.store_id}',
      'The order status ${currentOrd.order_id} has been updated to ${String(statusLabel).replace(/'/g, "\\'")}.'`,
      req.hostname,
      req.protocol,
    ).catch(() => {});

    await DataInsert(
      `tbl_notification`,
      `invoice, date, sender, received, notification`,
      `'${currentOrd.order_id}', '${fullDate}', '${accessdata.topbardata.id}', '${currentOrd.customer_id}',
      'The order status ${currentOrd.order_id} has been updated to ${String(statusLabel).replace(/'/g, "\\'")}.'`,
      req.hostname,
      req.protocol,
    ).catch(() => {});

    // Map status transition accurately by numeric status ID first (fixes Ready To deliver -> order_delivered bug)
    const statusEventKey = resolveStatusNotificationEventKey(
      statusNum,
      statusLabel,
      isRouteDeliveryOrderType(currentOrd.order_type)
    );

    dispatchCustomerNotification({
      eventKey: statusEventKey,
      storeId: currentOrd.store_id,
      customerId: currentOrd.customer_id,
      orderId: currentOrd.id,
      accessdata,
    }).catch((e) => console.error("Order status notification error:", e.message));

    return res.status(200).json({
      status: "success",
      message: "Order status changed",
      messge: "Order status changed",
      order_status: statusNum,
      status_label: statusLabel,
      is_delivered: statusNum === 4 ? "1" : "0",
    });
  } catch (error) {
    console.error("Error in /order/changestatus/:id:", error);
    return res
      .status(500)
      .json({ status: "error", message: "Failed to change order status", messge: "Failed to change order status" });
  }
});

router.post("/transfer_store", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(200).json({
        status: "error",
        message: "For demo purpose CRUD operations are disabled!",
      });
    }

    const { order_id, target_store_id } = req.body;
    const { id, roll, loginas } = req.user;

    if (loginas == 0) {
      return res.status(403).json({
        status: "error",
        message: "You are not authorized for this operation",
      });
    }

    const rolldetail = await DataFind(`
      SELECT 
        sr.*, 
        r.roll_status, 
        r.rollType 
      FROM tbl_staff_roll sr
      JOIN tbl_roll r ON sr.main_roll_id = r.id
      WHERE sr.id = ${roll}
    `);

    if (!rolldetail || rolldetail.length === 0 || !rolldetail[0].orders.includes("edit")) {
      return res.status(403).json({
        status: "error",
        message: "You are not authorized to edit or transfer orders",
      });
    }

    if (!order_id || !target_store_id) {
      return res.status(400).json({
        status: "error",
        message: "Order ID and Target Store ID are required",
      });
    }

    const existingOrder = await DataFind(
      `SELECT * FROM tbl_order WHERE id = ${parseInt(order_id, 10)}`,
    );

    if (!existingOrder || existingOrder.length === 0) {
      return res.status(404).json({
        status: "error",
        message: "Order not found",
      });
    }

    const currentStoreId = existingOrder[0].store_id;
    if (parseInt(currentStoreId, 10) === parseInt(target_store_id, 10)) {
      return res.status(400).json({
        status: "error",
        message: "Target store cannot be the same as the current store",
      });
    }

    const targetStore = await DataFind(
      `SELECT * FROM tbl_store WHERE id = ${parseInt(target_store_id, 10)} AND status = '1' AND delete_flage = '0'`,
    );

    if (!targetStore || targetStore.length === 0) {
      return res.status(404).json({
        status: "error",
        message: "Selected target store is invalid or inactive",
      });
    }

    const currentStore = await DataFind(
      `SELECT name FROM tbl_store WHERE id = ${currentStoreId}`,
    );
    const fromStoreName =
      currentStore && currentStore.length > 0
        ? currentStore[0].name
        : `Store #${currentStoreId}`;
    const targetStoreName = targetStore[0].name;

    // Retrieve or dynamically ensure 'Transfer to other Store' status
    let statusRecord = await DataFind(
      "SELECT id FROM tbl_orderstatus WHERE status = 'Transfer to other Store'",
    );
    let transferStatusId = 7;
    if (statusRecord && statusRecord.length > 0) {
      transferStatusId = statusRecord[0].id;
    }

    // Build audit note
    const now = new Date();
    const dateStr = now.toISOString().replace("T", " ").substring(0, 19);
    const transferNote = `[Transferred on ${dateStr} from "${fromStoreName}" to "${targetStoreName}"]`;
    const updatedNote = existingOrder[0].note
      ? `${existingOrder[0].note} | ${transferNote}`
      : transferNote;
    const safeNote = updatedNote.replace(/'/g, "\\'");

    // Update tbl_order (clear racks on store transfer since racks are store-scoped)
    const updateResult = await DataUpdate(
      "tbl_order",
      `store_id = ${parseInt(target_store_id, 10)}, transferred_from_store_id = ${currentStoreId}, order_status = ${transferStatusId}, rack_ids = NULL, note = '${safeNote}', stutus_change_date = CURRENT_TIMESTAMP`,
      `id = ${parseInt(order_id, 10)}`,
      req.hostname,
      req.protocol,
    );

    if (updateResult == -1) {
      return res.status(500).json({
        status: "error",
        message: "Failed to transfer order to the selected store",
      });
    }

    await closeOrderRackHistory({
      orderId: parseInt(order_id, 10),
      reason: "transferred",
      actor: `${req.user.loginas},${req.user.id}`,
    });

    // Add notification to target store
    try {
      const accessdata = await access(req.user);
      const day = (now.getDate() < 10 ? "0" : "") + now.getDate();
      const month = (now.getMonth() + 1 < 10 ? "0" : "") + (now.getMonth() + 1);
      const year = now.getFullYear();
      const fullDate = `${year}-${month}-${day}`;

      await DataInsert(
        "tbl_notification",
        "invoice, date, sender, received, notification",
        `'${existingOrder[0].order_id}', '${fullDate}', '${accessdata.topbardata.id}', '${target_store_id}', 'Order ${existingOrder[0].order_id} transferred from ${fromStoreName}.'`,
        req.hostname,
        req.protocol,
      );
    } catch (notifErr) {
      console.error("Transfer notification error:", notifErr);
    }

    return res.status(200).json({
      status: "success",
      message: `Order successfully transferred to ${targetStoreName}`,
      redirectUrl: "/order/list",
    });
  } catch (error) {
    console.error("Error in /order/transfer_store:", error);
    return res.status(500).json({
      status: "error",
      message: "An internal server error occurred while transferring the order",
    });
  }
});

router.post("/addpayment", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({
        status: "error",
        message: "For demo purpose we disabled crud operations!!",
      });
    }
    const { paid, orderid, payment, reference_number, note, source } = req.body;
    const { id, loginas } = req.user;
    if (loginas == 0) {
      return res.status(403).json({ status: "error", message: "Unauthorized to collect order payments" });
    }
    const accessdata = await access(req.user);
    const scope = await resolveUserStoreScope(req.user, accessdata);
    if (!canCollectOrderPayment(accessdata, scope)) {
      return res.status(403).json({
        status: "error",
        message: "You do not have permission to collect order payments.",
      });
    }

    const cleanOrderId = parseInt(orderid, 10) || 0;
    const orderdata = cleanOrderId
      ? await mySqlQury("SELECT * FROM tbl_order WHERE id = ? LIMIT 1", [cleanOrderId])
      : [];

    if (!orderdata || orderdata.length === 0) {
      return res.status(404).json({ status: "error", message: "Order not found" });
    }

    if (!assertOrderStoreAccess(orderdata[0], scope)) {
      return res.status(403).json({
        status: "error",
        message: "Unauthorized to add payment to orders from other stores",
      });
    }

    const paidamount = parseFloat(paid);
    if (!Number.isFinite(paidamount) || paidamount <= 0) {
      return res.status(400).json({
        status: "error",
        message: "Please enter a payment amount greater than 0.",
      });
    }

    const result = await recordOrderPayment({
      orderId: cleanOrderId,
      amount: paidamount,
      paymentAccount: payment,
      referenceNumber: reference_number || "",
      note: note || "",
      source: source || "order_details",
      actor: `${loginas},${id}`,
      actorName: (accessdata && accessdata.topbardata && accessdata.topbardata.name) || req.user.username || "",
    });

    dispatchCustomerNotification({
      eventKey: "payment_received",
      storeId: orderdata[0].store_id,
      customerId: orderdata[0].customer_id,
      orderId: orderdata[0].id,
      extraData: {
        paidNow: result.payment.payment_amount,
        paymentMethod: result.payment.payment_method || "Payment",
        referenceNumber: result.payment.reference_number || "",
      },
      accessdata,
    }).catch((e) => console.error("Add payment notification error:", e.message));

    return res.status(200).json({
      status: "success",
      message: "Payment recorded successfully.",
      payment: result.payment,
      order: result.order,
      paymentStatus: result.paymentStatus,
    });
  } catch (error) {
    console.error("Error in POST /order/addpayment:", error);
    const code = error && error.statusCode ? error.statusCode : 500;
    return res.status(code).json({
      status: "error",
      message: (error && error.message) || "Failed to record payment.",
    });
  }
});

// Admin Void / Reverse Individual Payment Entry
router.post("/void-payment/:paymentId", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({
        status: "error",
        message: "For demo purpose we disabled crud operations!!",
      });
    }
    const { id, store, loginas } = req.user;
    if (loginas == 0) {
      return res.status(403).json({ status: "error", message: "Unauthorized." });
    }
    const accessdata = await access(req.user);
    const scope = await resolveUserStoreScope(req.user, accessdata);
    if (!canVoidOrderPayment(accessdata, scope)) {
      return res.status(403).json({
        status: "error",
        message: "Only Master or Store Administrators can void recorded payments.",
      });
    }

    const reason = String((req.body && req.body.reason) || "").trim();
    if (!reason) {
      return res.status(400).json({
        status: "error",
        message: "Please provide a reason for voiding this payment.",
      });
    }

    const result = await voidOrderPayment({
      paymentId: req.params.paymentId,
      reason,
      actor: `${loginas},${id}`,
      actorName: (accessdata && accessdata.topbardata && accessdata.topbardata.name) || req.user.username || "Admin",
      isMaster: scope.isGlobalMaster,
      allowedStoreId: scope.assignedStoreId || Number(store) || 0,
    });

    return res.status(200).json({
      status: "success",
      message: "Payment voided and order balance recalculated.",
      order: result.order,
      paymentStatus: result.paymentStatus,
      payments: result.payments,
    });
  } catch (error) {
    console.error("Error in POST /order/void-payment/:paymentId:", error);
    const code = error && error.statusCode ? error.statusCode : 500;
    return res.status(code).json({
      status: "error",
      message: (error && error.message) || "Failed to void payment.",
    });
  }
});

// open payment model for order list
router.get("/paymodel/:id", auth, async (req, res) => {
  try {
    const { loginas } = req.user;
    if (loginas == 0) {
      return res.status(403).json({ status: "error", message: "Unauthorized" });
    }
    const accessdata = await access(req.user);
    const scope = await resolveUserStoreScope(req.user, accessdata);
    if (!canCollectOrderPayment(accessdata, scope)) {
      return res.status(403).json({
        status: "error",
        message: "You do not have permission to collect order payments.",
      });
    }
    const orderid = parseInt(req.params.id, 10) || 0;
    if (!orderid) {
      return res.status(400).json({ status: "error", message: "Invalid order ID." });
    }

    const order = await mySqlQury(
      `SELECT tbl_order.*, tbl_orderstatus.status AS status
       FROM tbl_order
       JOIN tbl_orderstatus ON tbl_order.order_status = tbl_orderstatus.id
       WHERE tbl_order.id = ? LIMIT 1`,
      [orderid]
    );

    if (!order || order.length === 0) {
      return res
        .status(404)
        .json({ status: "error", message: "Order not found" });
    }

    if (!assertOrderStoreAccess(order[0], scope)) {
      return res.status(403).json({
        status: "error",
        message: "Unauthorized to access orders from other stores",
      });
    }

    const oStatus = Number(order[0].order_status) || 0;
    if (oStatus === 6) {
      return res.status(400).json({ status: "error", message: "Cannot collect payment on a voided/cancelled order." });
    }
    if (oStatus === 8) {
      return res.status(400).json({ status: "error", message: "Cannot collect payment on a Draft order. Open and finalize it in POS first." });
    }
    if (oStatus === 9) {
      return res.status(400).json({ status: "error", message: "Cannot collect payment on an unaccepted Submitted pickup request." });
    }
    if (roundMoney(order[0].balance_amount) <= 0.009) {
      return res.status(400).json({ status: "error", message: "This order is already fully paid." });
    }

    const customer = await mySqlQury("SELECT * FROM tbl_customer WHERE id = ? LIMIT 1", [order[0].customer_id || 0]);
    const account = await mySqlQury(
      "SELECT * FROM tbl_account WHERE store_ID = ? AND delet_flage != '1' ORDER BY id ASC",
      [String(order[0].store_id)]
    );

    let defaultTypeSetting = "Cash";
    const storeSettings = await mySqlQury(
      "SELECT default_payment_type FROM tbl_store WHERE id = ? LIMIT 1",
      [order[0].store_id]
    );
    if (storeSettings && storeSettings[0] && storeSettings[0].default_payment_type && String(storeSettings[0].default_payment_type).trim()) {
      defaultTypeSetting = String(storeSettings[0].default_payment_type).trim();
    } else {
      const masterSettings = await mySqlQury(
        "SELECT default_payment_type FROM tbl_master_shop WHERE id = 1 LIMIT 1"
      );
      if (masterSettings && masterSettings[0] && masterSettings[0].default_payment_type && String(masterSettings[0].default_payment_type).trim()) {
        defaultTypeSetting = String(masterSettings[0].default_payment_type).trim();
      }
    }

    let defaultAccountId = "";
    if (account && account.length > 0) {
      const matched = account.find(
        (a) =>
          String(a.id) === String(defaultTypeSetting) ||
          String(a.ac_name || "").toLowerCase() === defaultTypeSetting.toLowerCase()
      );
      defaultAccountId = matched ? String(matched.id) : String(account[0].id);
    }

    const payment_history = await getOrderPaymentHistory(order[0].id, { includeVoided: false });
    const payment_status = computeOrderPaymentStatus(
      order[0].gross_total,
      order[0].paid_amount,
      order[0].balance_amount
    );

    return res.status(200).json({
      order: order[0],
      customer: (customer && customer[0]) || { name: "Unknown Customer" },
      account: account || [],
      default_payment_type: defaultAccountId,
      payment_history,
      payment_status,
    });
  } catch (error) {
    console.error("Error in GET /order/paymodel/:id:", error);
    return res.status(500).json({ status: "error", message: "Failed to load payment modal data." });
  }
});

router.get("/barcode/:id", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);

    const order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.params.id}'`,
    );
    if (!order_date || order_date.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    const rawServiceList = order_date[0].service_list || "";
    const service_list = rawServiceList
      ? rawServiceList.split(",").map(s => s.trim()).filter(s => s && s !== "0")
      : [];

    let service_list_data = [];
    if (service_list.length > 0) {
      service_list_data = await DataFind(
        `SELECT * FROM tbl_cart_servicelist WHERE find_in_set(id, '${service_list.join(",")}')`,
      );
    }
    return res.json({ service_list, service_list_data, order_date, accessdata });
  } catch (error) {
    console.error("Error in /barcode/:id:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

const renderOrderPrint = async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);

    var orderid =
      (req.body && req.body.orderid) || req.query.orderid || req.params.id;
    var { deliverydate, extradiscount, paid_amount, note } = req.body || {};

    paid_amount = paid_amount ? Number(paid_amount) : 0;
    extradiscount = extradiscount ? Number(extradiscount) : 0;

    if (!orderid) {
      req.flash("errors", "Order ID is required");
      return res.redirect("/order/list");
    }

    const orderdata = await DataFind(`
      SELECT 
        o.*, 
        s.status AS order_status_name
      FROM 
        tbl_order o
      LEFT JOIN 
        tbl_orderstatus s 
      ON 
        o.order_status = s.id
      WHERE 
        o.order_id = '${orderid}' OR o.id = '${orderid}'
    `);

    if (!orderdata || orderdata.length === 0) {
      req.flash("errors", "Order not found");
      return res.redirect("/order/list");
    }

    if (loginas == 0 && orderdata[0].customer_id != id) {
      req.flash("errors", "You are not authorized to view this order");
      return res.redirect("/order/list");
    }

    const { isStaff, staffStoreId } = await getStaffScope(id, loginas);
    if (isStaff && staffStoreId && orderdata[0].store_id != staffStoreId) {
      req.flash(
        "errors",
        "You are not authorized to view orders from other stores",
      );
      return res.redirect("/order/list");
    }

    var shope = await DataFind(
      "SELECT * FROM tbl_store WHERE id=" + orderdata[0].store_id + "",
    );

    let addonslist = [];
    if (orderdata[0].addon_data) {
      const addon = orderdata[0].addon_data.toString().split(",");
      if (addon[0] && addon[0] != "0") {
        addonslist = await Promise.all(
          addon.filter(Boolean).map(async (data) => {
            var addondata = await DataFind(
              "SELECT * FROM tbl_addons WHERE id=" + data + "",
            );
            return addondata && addondata.length > 0
              ? {
                  id: addondata[0].id,
                  name: addondata[0].addon,
                  price: addondata[0].price,
                }
              : null;
          }),
        );
        addonslist = addonslist.filter(Boolean);
      }
    }

    let orderServiceList = [];
    if (orderdata[0].service_list) {
      orderServiceList = await DataFind(
        "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
          orderdata[0].service_list +
          "')",
      );
    }

    const customer = await DataFind(
      "SELECT * FROM tbl_customer WHERE id=" + orderdata[0].customer_id + "",
    );

    let oate = new Date(orderdata[0].order_date).toLocaleDateString("en-CA");
    let ddate = new Date(orderdata[0].delivery_date).toLocaleDateString(
      "en-CA",
    );
    let pdate = orderdata[0].pickup_date
      ? new Date(orderdata[0].pickup_date).toLocaleDateString("en-CA")
      : ddate;
    let rdate = orderdata[0].ready_date
      ? new Date(orderdata[0].ready_date).toLocaleDateString("en-CA")
      : ddate;

    const paymentHistory = await getOrderPaymentHistory(orderdata[0].id, { includeVoided: false });

    await trackOrderInvoicePrint({
      order: orderdata[0],
      req,
      accessdata,
      source: "orderprint",
    }).catch(() => {});

    res.render("orderprint", {
      cartservice: orderServiceList,
      shope: shope && shope.length > 0 ? shope[0] : {},
      order: orderdata[0],
      addonslist,
      paymentHistory,
      customer:
        customer && customer.length > 0
          ? customer
          : [{ name: "Unknown Customer" }],
      master: accessdata.masterstore,
      oate,
      ddate,
      pdate,
      rdate,
      accessdata,
    });

  } catch (error) {
    console.error("Error in renderOrderPrint:", error);
    res.redirect("/order/list");
  }
};

router.post("/orderprint", auth, renderOrderPrint);
router.get("/orderprint", auth, renderOrderPrint);
router.get("/orderprint/:id", auth, renderOrderPrint);
router.get("/pos_invoice/:id", auth, renderOrderPrint);
router.get("/pos_invoice", auth, renderOrderPrint);

const handleListStatus = async (req, res) => {
  try {
    const accessdata = await access(req.user);
    const status = req.params.status || req.query.status || "";
    const search = req.query.search || "";
    const built = await buildOrderListQuery(req.user, status, search, 10, 0);
    if (!built.authorized) {
      return res.status(403).send({ error: "Unauthorized", orderlist: [] });
    }

    const orderlist = await DataFind(built.query);
    res.send({
      orderlist,
      accessdata,
      language: req.language_data,
      language_name: req.language_name,
      login: built.login,
      isStaff: built.isStaff,
    });
  } catch (error) {
    console.error("/order/liststattus error:", error);
    res.status(500).send({ error: error.message, orderlist: [] });
  }
};

router.get("/liststattus/:status", auth, handleListStatus);
router.get("/liststattus", auth, handleListStatus);

// ==========================================
// REAL-TIME ROUTE PICK-UP & DELIVERY CALENDAR
// ==========================================

const jwt = require("jsonwebtoken");

const optionalAuth = async (req, res, next) => {
  try {
    const token = req.cookies && req.cookies.webtoken;
    if (token) {
      const decode = await jwt.verify(token, process.env.TOKEN_KEY);
      if (decode) {
        req.user = decode;
      }
    }
  } catch (err) {
    req.user = null;
  }
  next();
};

// 1. Real-Time SSE Stream Endpoint (Accessible with or without login)
router.get("/calendar/stream", optionalAuth, (req, res) => {
  addClient(req, res);
});

// 1b. Lightweight DB Poll Fallback for Admin/Staff Live Notifications & Sidebar Counters
// Ensures real-time pickup & delivery alerts work reliably even behind LiteSpeed/cPanel multi-worker proxies.
router.get("/live-alerts/poll", auth, async (req, res) => {
  try {
    if (Number(req.user?.loginas) === 0) {
      return res.status(403).json({ success: false, message: "Not authorized" });
    }
    await ensureDeliveryRequestsSchema();
    const accessdata = await access(req.user, { lightweight: true });
    if (!accessdata || accessdata.logas === "custmor" || !accessdata.topbardata) {
      return res.status(403).json({ success: false, message: "Not authorized" });
    }

    const sinceId = Math.max(0, parseInt(req.query.since_notif_id, 10) || 0);
    const initialized = String(req.query.initialized || "") === "1";

    // Dedicated personal live alerts & counters for logged-in Route Drivers
    if (accessdata.isDriver && accessdata.driverProfile) {
      const drvId = Number(accessdata.driverProfile.id);
      const drvStoreId = Number(accessdata.driverProfile.store_id || accessdata.topbardata.store_ID || 0);
      const drvAdminId = String(accessdata.topbardata.id);

      const [drvCountRows, drvNotifRows] = await Promise.all([
        mySqlQury(
          `SELECT
             SUM(CASE WHEN pickup_man_id = ? AND COALESCE(is_picked_up, '0') != '1' AND COALESCE(order_status, 1) NOT IN (4, 5, 6, 8, 9) THEN 1 ELSE 0 END) AS pending_pickups,
             SUM(CASE WHEN delivery_man_id = ? AND COALESCE(is_delivered, '0') != '1' AND COALESCE(order_status, 1) NOT IN (4, 5, 6, 8, 9) THEN 1 ELSE 0 END) AS pending_deliveries
           FROM tbl_order
           WHERE store_id = ? AND (pickup_man_id = ? OR delivery_man_id = ?)`,
          [drvId, drvId, drvStoreId, drvId, drvId]
        ).catch(() => [{ pending_pickups: 0, pending_deliveries: 0 }]),
        mySqlQury(
          `SELECT n.id, n.invoice, n.date, n.sender, n.received, n.notification, o.id AS order_primary_id
           FROM tbl_notification n
           LEFT JOIN tbl_order o ON n.invoice = o.order_id
           WHERE n.received = ?
           ORDER BY n.id DESC
           LIMIT 10`,
          [drvAdminId]
        ).catch(() => []),
      ]);

      const driverPendingPickups = drvCountRows && drvCountRows[0] ? Number(drvCountRows[0].pending_pickups || 0) : 0;
      const driverPendingDeliveries = drvCountRows && drvCountRows[0] ? Number(drvCountRows[0].pending_deliveries || 0) : 0;
      const latestNotifId =
        drvNotifRows && drvNotifRows.length > 0 ? Number(drvNotifRows[0].id || 0) : sinceId;

      const newNotifications =
        sinceId > 0 || initialized
          ? (drvNotifRows || [])
              .filter((r) => Number(r.id) > sinceId)
              .map((row) => {
                const msg = String(row.notification || "");
                const lower = msg.toLowerCase();
                let kind = "driver_order";
                if (lower.includes("pick-up assigned") || lower.includes("pick-up auto-assigned")) {
                  kind = "driver_pickup_assigned";
                } else if (lower.includes("delivery assigned") || lower.includes("delivery auto-assigned")) {
                  kind = "driver_delivery_assigned";
                }
                return {
                  id: Number(row.id),
                  invoice: row.invoice || "",
                  date: row.date || "",
                  notification: msg,
                  order_id: row.order_primary_id ? Number(row.order_primary_id) : null,
                  kind,
                  target_url: row.order_primary_id ? `/order/view/${row.order_primary_id}` : "/driver/orders",
                };
              })
              .reverse()
          : [];

      return res.status(200).json({
        success: true,
        isDriver: true,
        driverPendingPickups,
        driverPendingDeliveries,
        submittedPickupCount: 0,
        submittedDeliveryCount: 0,
        latestNotifId,
        newNotifications,
      });
    }

    const isMaster = accessdata.logas === "master";
    const isMultiBranch = Boolean(isMaster && accessdata.mutibranch);
    const rawStoreId = isMaster
      ? (isMultiBranch ? "" : String(accessdata.masterstore?.fromStore || accessdata.topbardata.store_ID || "").trim())
      : String(accessdata.topbardata.store_ID || "").trim();
    const isGlobalMaster = isMaster && (isMultiBranch || !rawStoreId || rawStoreId === "0");

    const pickupCountSql = isGlobalMaster
      ? `SELECT COUNT(*) AS cnt FROM tbl_order WHERE order_status = ${ORDER_STATUS_SUBMITTED}`
      : `SELECT COUNT(*) AS cnt FROM tbl_order WHERE order_status = ${ORDER_STATUS_SUBMITTED} AND store_id = ?`;
    const pickupCountParams = isGlobalMaster ? [] : [rawStoreId];

    const deliveryCountSql = isGlobalMaster
      ? `SELECT COUNT(*) AS cnt FROM tbl_delivery_requests WHERE status = 'submitted'`
      : `SELECT COUNT(*) AS cnt FROM tbl_delivery_requests WHERE status = 'submitted' AND store_id = ?`;
    const deliveryCountParams = isGlobalMaster ? [] : [rawStoreId];

    const notifSql = isGlobalMaster
      ? `SELECT n.id, n.invoice, n.date, n.sender, n.received, n.notification, o.id AS order_primary_id
         FROM tbl_notification n
         LEFT JOIN tbl_order o ON n.invoice = o.order_id
         WHERE COALESCE(n.notification, '') NOT LIKE 'Your %'
         ORDER BY n.id DESC
         LIMIT 10`
      : `SELECT n.id, n.invoice, n.date, n.sender, n.received, n.notification, o.id AS order_primary_id
         FROM tbl_notification n
         LEFT JOIN tbl_order o ON n.invoice = o.order_id
         WHERE n.received = ?
         ORDER BY n.id DESC
         LIMIT 10`;
    const notifParams = isGlobalMaster ? [] : [rawStoreId];

    const [pickupCntRows, delivCntRows, notifRows] = await Promise.all([
      mySqlQury(pickupCountSql, pickupCountParams).catch(() => [{ cnt: 0 }]),
      mySqlQury(deliveryCountSql, deliveryCountParams).catch(() => [{ cnt: 0 }]),
      mySqlQury(notifSql, notifParams).catch(() => []),
    ]);

    const submittedPickupCount = pickupCntRows && pickupCntRows[0] ? Number(pickupCntRows[0].cnt || 0) : 0;
    const submittedDeliveryCount = delivCntRows && delivCntRows[0] ? Number(delivCntRows[0].cnt || 0) : 0;
    const latestNotifId =
      notifRows && notifRows.length > 0 ? Number(notifRows[0].id || 0) : sinceId;

    const classifyNotif = (row) => {
      const msg = String(row.notification || "");
      const lower = msg.toLowerCase();
      let kind = "order";
      let targetUrl = row.order_primary_id ? `/order/view/${row.order_primary_id}` : "/admin/notification";
      if (lower.includes("new pick-up request") || lower.includes("pick-up request") && lower.includes("submitted")) {
        kind = "pickup_request";
        targetUrl = "/order/pickup-requests";
      } else if (lower.includes("new delivery request") || lower.includes("delivery request") && (lower.includes("submitted") || lower.includes("updated"))) {
        kind = "delivery_request";
        targetUrl = "/order/delivery-requests";
      }
      return {
        id: Number(row.id),
        invoice: row.invoice || "",
        date: row.date || "",
        notification: msg,
        order_id: row.order_primary_id ? Number(row.order_primary_id) : null,
        kind,
        target_url: targetUrl,
      };
    };

    const newNotifications =
      sinceId > 0 || initialized
        ? (notifRows || [])
            .filter((r) => Number(r.id) > sinceId)
            .map(classifyNotif)
            .reverse()
        : [];

    return res.status(200).json({
      success: true,
      submittedPickupCount,
      submittedDeliveryCount,
      latestNotifId,
      newNotifications,
    });
  } catch (error) {
    console.error("GET /order/live-alerts/poll error:", error);
    return res.status(500).json({ success: false, message: "Poll failed" });
  }
});

// 2. FullCalendar Events JSON Feed (Accessible with or without login)
router.get("/calendar/events", optionalAuth, async (req, res) => {
  try {
    const {
      search,
      event_type = "all", // 'all' | 'pickup' | 'delivery'
      status_filter = "all", // 'all' | 'pending' | 'completed'
      store_id,
    } = req.query;

    let storeCondition = "";
    let isDriverCalView = false;
    let calDriverId = 0;

    if (!req.user) {
      // Guest mode: require a specific store_id selected from the dropdown / URL
      const cleanGuestStore = store_id ? String(store_id).trim() : "";
      if (!cleanGuestStore || cleanGuestStore === "all") {
        return res.json([]);
      }
      storeCondition = `AND o.store_id = '${cleanGuestStore.replace(/'/g, "\\'")}'`;
    } else {
      const { id, store, loginas } = req.user;
      const { isStaff, staffStoreId } = await getStaffScope(id, loginas);
      const accessdata = await access(req.user);
      const isMasterRole = accessdata?.logas === "master" || accessdata?.roll?.rollType === "master";
      isDriverCalView = Boolean(accessdata && accessdata.isDriver && accessdata.driverProfile);
      calDriverId = isDriverCalView ? Number(accessdata.driverProfile.id) : 0;

      if (
        accessdata?.logas === "custmor" ||
        (!isMasterRole && !isDriverCalView && (!accessdata?.roll?.route_calendar || !accessdata.roll.route_calendar.includes("read")))
      ) {
        return res.status(403).json([]);
      }

      if (isDriverCalView && calDriverId > 0) {
        const drvStoreId = Number(accessdata.driverProfile.store_id || staffStoreId || store || 0);
        storeCondition = `AND o.store_id = '${drvStoreId}' AND (o.pickup_man_id = ${calDriverId} OR o.delivery_man_id = ${calDriverId})`;
      } else if (isStaff && staffStoreId) {
        storeCondition = `AND o.store_id = '${staffStoreId}'`;
        const canViewAll = Boolean(
          accessdata.roll?.all_staff_records && accessdata.roll.all_staff_records.includes("read")
        );
        if (!canViewAll) {
          storeCondition += ` AND (o.created_by = '1,${id}' OR o.created_by = '${id}' OR o.created_by LIKE '0,%')`;
        }
      } else if (accessdata.logas === "store") {
        storeCondition = `AND o.store_id = '${store}'`;
      } else if (store_id && store_id !== "all" && store_id !== "") {
        storeCondition = `AND o.store_id = '${String(store_id).replace(/'/g, "\\'")}'`;
      }
    }

    let searchCondition = "";
    if (search && search.trim().length > 0) {
      const q = String(search).trim().replace(/'/g, "\\'");
      searchCondition = `AND (
        o.order_id LIKE '%${q}%' OR
        c.first_name LIKE '%${q}%' OR
        c.last_name LIKE '%${q}%' OR
        c.name LIKE '%${q}%' OR
        c.number LIKE '%${q}%'
      )`;
    }

    function toLocalISOString(date) {
      if (!date) return null;
      const d = new Date(date);
      if (isNaN(d.getTime())) return null;
      const pad = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }

    await ensurePickupAddressSchema();
    await ensureDeliveryRequestsSchema();
    await ensureDeliveryAssignmentSchema();

    // Exclude Counter & Counter per Rule 1: "Counter & Counter: don't show any event on calendar"
    const query = `
      SELECT 
        o.id,
        o.order_id,
        o.order_type,
        o.order_date,
        o.created_by,
        o.pickup_date,
        o.pickup_address,
        o.pickup_setting_id,
        o.pickup_time_window,
        o.pickup_man_id,
        o.pickup_assignment_mode,
        o.ready_date,
        o.delivery_date,
        o.delivery_address,
        o.delivery_setting_id,
        o.delivery_time_window,
        o.delivery_man_id,
        o.delivery_assignment_mode,
        EXISTS (
          SELECT 1
          FROM tbl_delivery_requests dr_acc
          WHERE dr_acc.order_id = o.id
            AND dr_acc.status = 'accepted'
        ) AS has_accepted_delivery_request,
        o.order_status,
        o.is_picked_up,
        o.picked_up_at,
        o.is_delivered,
        o.delivered_at,
        o.gross_total,
        o.paid_amount,
        o.balance_amount,
        o.service_list,
        o.note,
        o.store_id,
        s.name AS store_name,
        c.id AS customer_id,
        c.first_name,
        c.last_name,
        c.name AS legacy_customer_name,
        c.number AS mobile_no,
        c.address,
        c.city,
        c.state,
        c.zipcode AS zip_code,
        COALESCE(pm.full_name, '') AS pickup_man_name,
        COALESCE(pm.mobile_number, '') AS pickup_man_phone,
        COALESCE(pm.vehicle_type, '') AS pickup_man_vehicle_type,
        COALESCE(pm.vehicle_number, '') AS pickup_man_vehicle_number,
        COALESCE(dm.full_name, '') AS delivery_man_name,
        COALESCE(dm.mobile_number, '') AS delivery_man_phone,
        COALESCE(dm.vehicle_type, '') AS delivery_man_vehicle_type,
        COALESCE(dm.vehicle_number, '') AS delivery_man_vehicle_number
      FROM tbl_order o
      LEFT JOIN tbl_customer c ON o.customer_id = c.id
      LEFT JOIN tbl_store s ON o.store_id = s.id
      LEFT JOIN tbl_delivery_men pm ON o.pickup_man_id = pm.id AND pm.delet_flage = 0
      LEFT JOIN tbl_delivery_men dm ON o.delivery_man_id = dm.id AND dm.delet_flage = 0
      WHERE o.order_type NOT IN ('Counter • Counter', 'Counter & Counter', 'Customer drop-off & Store collection')
        AND COALESCE(o.order_status, 1) NOT IN (5, 6, 8, ${ORDER_STATUS_SUBMITTED})
        ${storeCondition}
        ${searchCondition}
      ORDER BY o.order_date DESC
    `;

    const orders = await DataFind(query);
    const events = [];

    orders.forEach((ord) => {
      const type = ord.order_type || "";
      const isRouteRoute = OrderTypes.isRouteRoute(type);
      const isRouteCounter = OrderTypes.hasPickup(type) && !OrderTypes.hasDelivery(type);
      const isCounterRoute = !OrderTypes.hasPickup(type) && OrderTypes.hasDelivery(type);

      const customerName =
        ord.last_name || ord.first_name
          ? `${ord.last_name || ""}, ${ord.first_name || ""}`
              .trim()
              .replace(/^,\s*|,\s*$/g, "")
          : ord.legacy_customer_name || "Customer";
      const customerPhone = ord.mobile_no || "";
      const customerAddress =
        ord.pickup_address && String(ord.pickup_address).trim() !== ""
          ? String(ord.pickup_address).trim()
          : [ord.address, ord.city, ord.state, ord.zip_code]
              .filter(Boolean)
              .join(", ");

      const isDeliveryDone = String(ord.is_delivered) === "1";
      const isDeliveryConfirmed = Boolean(
        isDeliveryDone ||
        Number(ord.has_accepted_delivery_request || 0) === 1 ||
        (ord.delivery_setting_id !== null && ord.delivery_setting_id !== undefined && Number(ord.delivery_setting_id) > 0) ||
        (ord.delivery_time_window && String(ord.delivery_time_window).trim() !== "")
      );

      const commonDetails = {
        orderId: ord.id,
        orderCode: ord.order_id,
        orderType: ord.order_type,
        storeName: ord.store_name || "",
        customerName,
        customerPhone,
        customerAddress,
        orderNote: ord.note || "",
        grossTotal: parseFloat(ord.gross_total || 0).toFixed(2),
        paidAmount: parseFloat(ord.paid_amount || 0).toFixed(2),
        balanceAmount: parseFloat(ord.balance_amount || 0).toFixed(2),
        isZeroItem:
          !ord.service_list ||
          ord.service_list.trim() === "" ||
          ord.service_list === "0",
        isPickedUp: String(ord.is_picked_up) === "1",
        pickedUpAt: ord.picked_up_at
          ? new Date(ord.picked_up_at).toLocaleString()
          : null,
        isDelivered: isDeliveryDone,
        isDeliveryConfirmed,
        deliveredAt: ord.delivered_at
          ? new Date(ord.delivered_at).toLocaleString()
          : null,
        formattedPickupDate: ord.pickup_date
          ? (ord.pickup_time_window
              ? formatPickupDateWithWindow(ord.pickup_date, ord.pickup_time_window)
              : new Date(ord.pickup_date).toLocaleString())
          : "Not Scheduled",
        formattedReadyDate: ord.ready_date
          ? new Date(ord.ready_date).toLocaleString()
          : "Not Scheduled",
        formattedDeliveryDate: isDeliveryConfirmed && ord.delivery_date
          ? (ord.delivery_time_window
              ? formatDeliveryDateWithWindow(ord.delivery_date, ord.delivery_time_window)
              : new Date(ord.delivery_date).toLocaleString())
          : "Pending Confirmation",
        pickupTimeWindow: ord.pickup_time_window || "",
        deliveryTimeWindow: ord.delivery_time_window || "",
        deliveryAddress:
          (ord.delivery_address && String(ord.delivery_address).trim() !== "")
            ? String(ord.delivery_address).trim()
            : customerAddress,
        pickupMapsUrl: customerAddress ? buildGoogleMapsDirectionsUrl(customerAddress) : "",
        deliveryMapsUrl: buildGoogleMapsDirectionsUrl(
          (ord.delivery_address && String(ord.delivery_address).trim() !== "")
            ? String(ord.delivery_address).trim()
            : customerAddress
        ),
        isDriverView: isDriverCalView,
        canTogglePickup: !isDriverCalView || Number(ord.pickup_man_id || 0) === calDriverId,
        canToggleDelivery: !isDriverCalView || Number(ord.delivery_man_id || 0) === calDriverId,
        pickupManId: ord.pickup_man_id ? Number(ord.pickup_man_id) : null,
        pickupManName: ord.pickup_man_name || "",
        pickupManPhone: ord.pickup_man_phone || "",
        pickupManVehicle: [ord.pickup_man_vehicle_type, ord.pickup_man_vehicle_number].filter(Boolean).join(" • "),
        pickupAssignmentMode: ord.pickup_assignment_mode || "",
        deliveryManId: ord.delivery_man_id ? Number(ord.delivery_man_id) : null,
        deliveryManName: ord.delivery_man_name || "",
        deliveryManPhone: ord.delivery_man_phone || "",
        deliveryManVehicle: [ord.delivery_man_vehicle_type, ord.delivery_man_vehicle_number].filter(Boolean).join(" • "),
        deliveryAssignmentMode: ord.delivery_assignment_mode || "",
      };

      // 1. Confirmed Pick-up Event (for Route & Route and Route & Counter)
      // Unconfirmed customer pickup requests (order_status = 9), Draft (8), Returned (5), and Cancelled (6) are already excluded.
      if ((isRouteRoute || isRouteCounter) && (!isDriverCalView || Number(ord.pickup_man_id || 0) === calDriverId)) {
        if (event_type === "all" || event_type === "pickup") {
          const isDone = String(ord.is_picked_up) === "1";
          let includeStatus = true;
          if (status_filter === "pending" && isDone) includeStatus = false;
          if (status_filter === "completed" && !isDone) includeStatus = false;

          const pickupStart = toLocalISOString(ord.pickup_date);
          if (includeStatus && pickupStart) {
            const pickupTs = new Date(ord.pickup_date).getTime() || 0;
            const pickupWindowSuffix = ord.pickup_time_window ? ` (${ord.pickup_time_window})` : "";
            const pickupDriverSuffix = ord.pickup_man_name ? ` · ${ord.pickup_man_name}` : "";
            events.push({
              id: `pickup_${ord.id}`,
              title: `📦 Pick-up: #${ord.order_id} - ${customerName}${pickupWindowSuffix}${pickupDriverSuffix}`,
              start: pickupStart,
              startTimestamp: pickupTs,
              eventTypeOrder: 1,
              color: isDone ? "#16a34a" : "#ea580c",
              textColor: "#ffffff",
              className: `fc-event-pickup status-${isDone ? "completed" : "pending"}`,
              ...commonDetails,
              eventType: "pickup",
              eventCategoryLabel: "Pick-up Schedule",
              statusLabel: isDone ? "Picked Up" : "Pending Pick-up",
              extendedProps: {
                ...commonDetails,
                startTimestamp: pickupTs,
                eventTypeOrder: 1,
                eventType: "pickup",
                eventCategoryLabel: "Pick-up Schedule",
                statusLabel: isDone ? "Picked Up" : "Pending Pick-up",
              },
            });
          }
        }
      }

      // 2. Confirmed Delivery Event (for Route & Route and Counter & Route)
      // Show ONLY deliveries confirmed by Admin/Staff (accepted delivery request / confirmed delivery slot) or already delivered.
      if ((isRouteRoute || isCounterRoute) && isDeliveryConfirmed && (!isDriverCalView || Number(ord.delivery_man_id || 0) === calDriverId)) {
        if (event_type === "all" || event_type === "delivery") {
          const isDone = isDeliveryDone;
          let includeStatus = true;
          if (status_filter === "pending" && isDone) includeStatus = false;
          if (status_filter === "completed" && !isDone) includeStatus = false;

          const deliveryStart = toLocalISOString(ord.delivery_date);
          if (includeStatus && deliveryStart) {
            const deliveryTs = new Date(ord.delivery_date).getTime() || 0;
            const deliveryWindowSuffix = ord.delivery_time_window ? ` (${ord.delivery_time_window})` : "";
            const deliveryDriverSuffix = ord.delivery_man_name ? ` · ${ord.delivery_man_name}` : "";
            const deliveryDetails = {
              ...commonDetails,
              customerAddress: commonDetails.deliveryAddress || commonDetails.customerAddress,
            };
            events.push({
              id: `delivery_${ord.id}`,
              title: `🚚 Delivery: #${ord.order_id} - ${customerName}${deliveryWindowSuffix}${deliveryDriverSuffix}`,
              start: deliveryStart,
              startTimestamp: deliveryTs,
              eventTypeOrder: 2,
              color: isDone ? "#16a34a" : "#2563eb",
              textColor: "#ffffff",
              className: `fc-event-delivery status-${isDone ? "completed" : "pending"}`,
              ...deliveryDetails,
              eventType: "delivery",
              eventCategoryLabel: "Delivery Schedule",
              statusLabel: isDone ? "Delivered" : "Pending Delivery",
              extendedProps: {
                ...deliveryDetails,
                startTimestamp: deliveryTs,
                eventTypeOrder: 2,
                eventType: "delivery",
                eventCategoryLabel: "Delivery Schedule",
                statusLabel: isDone ? "Delivered" : "Pending Delivery",
              },
            });
          }
        }
      }
    });

    // Sort events chronologically by start time ascending (same-date events sorted by time, then pickup before delivery, then orderId)
    events.sort((a, b) => {
      if (a.startTimestamp !== b.startTimestamp) {
        return a.startTimestamp - b.startTimestamp;
      }
      if (a.eventTypeOrder !== b.eventTypeOrder) {
        return a.eventTypeOrder - b.eventTypeOrder;
      }
      return (Number(a.orderId) || 0) - (Number(b.orderId) || 0);
    });

    res.json(events);
  } catch (error) {
    console.error("Error in /order/calendar/events:", error);
    res.status(500).json({ error: error.message, events: [] });
  }
});

// 4. Toggle Pick-up or Delivery Status
router.post("/calendar/toggle-status", auth, async (req, res) => {
  try {
    const accessdata = await access(req.user);
    const isMasterRole = accessdata?.logas === "master" || accessdata?.roll?.rollType === "master";
    const isDriverActor = Boolean(accessdata && accessdata.isDriver && accessdata.driverProfile);
    const canToggleCalendar = Boolean(
      accessdata?.logas !== "custmor" &&
      (isMasterRole || isDriverActor || Boolean(accessdata?.roll?.route_calendar?.includes("edit")))
    );
    if (!canToggleCalendar) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to update route pick-up or delivery status.",
      });
    }
    const { order_id, field, status } = req.body;
    if (!order_id || !field) {
      return res
        .status(400)
        .json({ success: false, message: "Order ID and field are required." });
    }

    const scope = await resolveUserStoreScope(req.user, accessdata);
    const cleanOrderId = parseInt(order_id, 10) || 0;
    const orderRows = cleanOrderId
      ? await mySqlQury("SELECT * FROM tbl_order WHERE id = ? LIMIT 1", [cleanOrderId])
      : [];
    if (!orderRows || orderRows.length === 0) {
      return res
        .status(404)
        .json({ success: false, message: "Order not found." });
    }

    const order = orderRows[0];
    const assignedDriverMatchesOrder =
      isDriverActor &&
      ((field === "pickup" && Number(order.pickup_man_id || 0) === Number(accessdata.driverProfile.id)) ||
        (field === "delivery" && Number(order.delivery_man_id || 0) === Number(accessdata.driverProfile.id)));
    if (!assignedDriverMatchesOrder && !assertOrderStoreAccess(order, scope)) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to update orders from another store.",
      });
    }

    const currentOrderStatus = Number(order.order_status) || 0;
    if ([6, 8, 9].includes(currentOrderStatus)) {
      return res.status(400).json({
        success: false,
        message: "Cannot update pick-up or delivery status on a Voided, Draft, or unaccepted Submitted order.",
      });
    }

    const isRouteRoute = OrderTypes.isRouteRoute(order.order_type);
    const targetStatus =
      status === "1" || status === 1 || status === true || status === "true"
        ? "1"
        : "0";

    // Strict Driver Ownership & One-Way Completion Guard (Option A)
    if (isDriverActor) {
      const drvId = Number(accessdata.driverProfile.id);
      if (field === "pickup" && Number(order.pickup_man_id || 0) !== drvId) {
        return res.status(403).json({
          success: false,
          message: "You are not assigned as the pick-up driver for this order.",
        });
      }
      if (field === "delivery" && Number(order.delivery_man_id || 0) !== drvId) {
        return res.status(403).json({
          success: false,
          message: "You are not assigned as the delivery driver for this order.",
        });
      }
      if (targetStatus === "0") {
        return res.status(403).json({
          success: false,
          message: "Only a store administrator can revert a completed pick-up or delivery.",
        });
      }
    }

    // Business Logic Gating:
    if (field === "delivery") {
      if (targetStatus === "1" && isRouteRoute) {
        if (String(order.is_picked_up) !== "1") {
          return res.status(400).json({
            success: false,
            message:
              "Garments must be confirmed as Picked-up before marking as Delivered.",
          });
        }
      }
      const orderBal = roundMoney(order.balance_amount);
      if (targetStatus === "1" && orderBal > 0.009 && !scope.isMaster && !scope.isStoreOwner) {
        return res.status(400).json({
          success: false,
          message: `Cannot mark order #${order.order_id} as Delivered while balance of ${orderBal.toFixed(2)} is still unpaid. Collect payment first or ask a Store Admin.`,
        });
      }

      const setDeliveredAt =
        targetStatus === "1" ? "CURRENT_TIMESTAMP" : "NULL";
      const setDeliveredBy =
        targetStatus === "1" ? `'${req.user.id}'` : "NULL";
      const clearRacksClause = targetStatus === "1" ? ", rack_ids = NULL" : "";
      // Keep order_status synchronized with is_delivered
      const statusSyncClause =
        targetStatus === "1"
          ? ", order_status = 4, stutus_change_date = CURRENT_TIMESTAMP"
          : currentOrderStatus === 4
          ? ", order_status = 3, stutus_change_date = CURRENT_TIMESTAMP"
          : "";

      await DataUpdate(
        "tbl_order",
        `is_delivered = '${targetStatus}', delivered_at = ${setDeliveredAt}, delivered_by = ${setDeliveredBy}${clearRacksClause}${statusSyncClause}`,
        `id = '${order.id}'`,
        req.hostname,
        req.protocol
      );
      if (targetStatus === "1") {
        await closeOrderRackHistory({
          orderId: order.id,
          reason: "delivered",
          actor: `${req.user.loginas},${req.user.id}`,
        });
        if (orderBal > 0.009) {
          logSecurityAuditEvent({
            storeId: Number(order.store_id) || 0,
            orderId: Number(order.id),
            orderCode: order.order_id,
            eventType: "unpaid_delivery_override",
            severity: "warning",
            req,
            accessdata,
            amountBefore: roundMoney(order.gross_total),
            amountAfter: roundMoney(order.paid_amount),
            reason: `Admin marked route delivery completed with unpaid balance of ${orderBal.toFixed(2)}`,
            metadata: { source: "calendar_toggle", balance_amount: orderBal },
          }).catch(() => {});
        }
      }
    } else if (field === "pickup") {
      await ensureDeliveryAssignmentSchema();
      const setPickedUpAt = targetStatus === "1" ? "CURRENT_TIMESTAMP" : "NULL";
      const setPickedUpBy = targetStatus === "1" ? `'${req.user.id}'` : "NULL";
      const parsedBagCount =
        req.body.bag_count !== undefined && req.body.bag_count !== null && String(req.body.bag_count).trim() !== ""
          ? Math.max(0, Math.min(999, parseInt(req.body.bag_count, 10) || 0))
          : null;
      const bagCountClause =
        targetStatus === "1" && parsedBagCount !== null
          ? `, pickup_bag_count = ${parsedBagCount}`
          : "";
      const taskStatusClause =
        targetStatus === "1"
          ? `, pickup_task_status = 'completed', pickup_issue_reason = NULL, pickup_issue_note = NULL`
          : `, pickup_task_status = ${order.pickup_man_id ? "'assigned'" : "NULL"}`;

      // If unchecking pickup on Route & Route where is_delivered is 1, also reset is_delivered to 0
      let cascadeResetDelivery = "";
      if (
        targetStatus === "0" &&
        isRouteRoute &&
        String(order.is_delivered) === "1"
      ) {
        cascadeResetDelivery = `, is_delivered = '0', delivered_at = NULL, delivered_by = NULL`;
      }

      await DataUpdate(
        "tbl_order",
        `is_picked_up = '${targetStatus}', picked_up_at = ${setPickedUpAt}, picked_up_by = ${setPickedUpBy}${bagCountClause}${taskStatusClause} ${cascadeResetDelivery}`,
        `id = '${order.id}'`,
        req.hostname,
        req.protocol
      );

      if (targetStatus === "1") {
        const actorName = isDriverActor
          ? (accessdata.driverProfile.full_name || accessdata.topbardata?.name || "Driver")
          : (accessdata.topbardata?.name || "Staff");
        const completionNote = String(req.body.note || "").trim().slice(0, 400);
        await recordPickupDispatchComm({
          orderId: order.id,
          storeId: order.store_id,
          driverId: isDriverActor ? accessdata.driverProfile.id : (order.pickup_man_id || null),
          senderRole: isDriverActor ? "driver" : "dispatcher",
          senderAdminId: req.user.id,
          senderName: actorName,
          eventType: "completed",
          message:
            (parsedBagCount !== null ? `Collected ${parsedBagCount} ${parsedBagCount === 1 ? "bag" : "bags"}. ` : "") +
            (completionNote || "Pick-up job confirmed completed."),
        }).catch(() => {});
      }
    } else {
      return res
        .status(400)
        .json({ success: false, message: "Invalid field specified." });
    }

    // Fetch updated order record
    const updatedRows = await DataFind(
      `SELECT is_picked_up, picked_up_at, is_delivered, delivered_at FROM tbl_order WHERE id = '${order.id}'`
    );
    const updated = updatedRows[0];

    // Broadcast instant real-time sync via SSE
    broadcastCalendarChange({
      action: "status_changed",
      order_id: order.id,
      order_code: order.order_id,
      store_id: order.store_id,
      field,
      status: targetStatus,
      is_picked_up: updated.is_picked_up,
      is_delivered: updated.is_delivered,
    });

    if (isDriverActor && targetStatus === "1") {
      const driverName = accessdata.driverProfile.full_name || accessdata.topbardata?.name || "Driver";
      const todayDateStr = extractLocalDateIso(new Date());
      await recordPortalNotification(
        order.order_id,
        todayDateStr,
        req.user.id,
        order.store_id,
        `Order #${order.order_id} marked ${field === "pickup" ? "Picked Up" : "Delivered"} by Driver ${driverName}.`
      ).catch(() => {});
    }

    if (field === "delivery" && targetStatus === "1") {
      dispatchCustomerNotification({
        eventKey: "order_delivered",
        storeId: order.store_id,
        customerId: order.customer_id,
        orderId: order.id,
      }).catch((e) => console.error("Calendar delivery notification error:", e.message));
    }

    return res.status(200).json({
      success: true,
      order_id: order.id,
      field,
      is_picked_up: updated.is_picked_up,
      picked_up_at: updated.picked_up_at
        ? new Date(updated.picked_up_at).toLocaleString()
        : null,
      is_delivered: updated.is_delivered,
      delivered_at: updated.delivered_at
        ? new Date(updated.delivered_at).toLocaleString()
        : null,
      message: `${
        field === "pickup" ? "Pick-up" : "Delivery"
      } status updated successfully.`,
    });
  } catch (error) {
    console.error("Error in /order/calendar/toggle-status:", error);
    return res
      .status(500)
      .json({ success: false, message: "Server error updating status." });
  }
});

// 5. View Route: Render Calendar Page (With or Without Login, optional :storeId)
router.get(["/calendar", "/calendar/:storeId"], optionalAuth, async (req, res) => {
  try {
    const urlStoreId = req.params.storeId ? String(req.params.storeId).trim() : "";
    const storeList = await DataFind(
      "SELECT id, name FROM tbl_store WHERE status=1 AND delete_flage=0"
    );

    if (!req.user) {
      const masterRows = await DataFind("SELECT * FROM tbl_master_shop WHERE id=1");
      const masterstore = (masterRows && masterRows[0]) ? masterRows[0] : { app_name: "Green Process", app_logo: "", app_favicon: "" };
      const accessdata = {
        masterstore,
        login: "guest",
        logas: "guest",
        roll: {},
        topbardata: {},
      };

      return res.render("order_calendar", {
        titel: req.language_data?.Route_Calendar || "Route Calendar",
        accessdata,
        storeList: storeList || [],
        isGuest: true,
        isStaff: false,
        staffStoreId: null,
        currentStoreId: urlStoreId,
        selectedStoreId: urlStoreId,
        language: req.language_data || res.locals.language || {},
        language_name: req.language_name || res.locals.language_name || "en",
      });
    }

    const accessdata = await access(req.user);
    const isMasterRole = accessdata?.logas === "master" || accessdata?.roll?.rollType === "master";
    const isDriverView = Boolean(accessdata && accessdata.isDriver && accessdata.driverProfile);
    if (
      accessdata?.logas === "custmor" ||
      (!isMasterRole && !isDriverView && (!accessdata?.roll?.route_calendar || !accessdata.roll.route_calendar.includes("read")))
    ) {
      req.flash("error", "You Are Not Authorized For this");
      return res.redirect("/");
    }

    const canEditCalendar = Boolean(
      isMasterRole || isDriverView || Boolean(accessdata?.roll?.route_calendar?.includes("edit"))
    );

    const { id, store, loginas } = req.user;
    const { isStaff, staffStoreId } = await getStaffScope(id, loginas);
    const effectiveStoreId = isDriverView
      ? Number(accessdata.driverProfile.store_id || staffStoreId || store || 0)
      : (isStaff ? staffStoreId : store);
    const selectedStoreId = isMasterRole
      ? (urlStoreId || "all")
      : String(effectiveStoreId || "");

    return res.render("order_calendar", {
      titel: isDriverView ? "My Pick-up & Delivery Calendar" : (req.language_data?.Route_Calendar || "Route Calendar"),
      accessdata,
      storeList: storeList || [],
      isGuest: false,
      isStaff,
      isDriverView,
      driverProfile: isDriverView ? accessdata.driverProfile : null,
      canEditCalendar,
      staffStoreId,
      currentStoreId: effectiveStoreId,
      selectedStoreId,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("Error in /order/calendar:", error);
    req.flash("error", "Error loading route calendar");
    return res.redirect("/");
  }
});

// ==========================================
// RACKS MANAGEMENT & ORDER RACK ASSIGNMENT
// ==========================================

// 1. Render Racks Management Page
router.get("/racks", auth, async (req, res) => {
  try {
    await ensureRacksSchema();
    const { id, store, loginas } = req.user;
    if (loginas == 0) {
      req.flash("error", "You Are Not Authorized For this");
      return res.redirect("/");
    }

    const accessdata = await access(req.user);
    const isMasterRole = accessdata?.logas === "master" || accessdata?.roll?.rollType === "master";
    if (
      accessdata?.logas === "custmor" ||
      (!isMasterRole && (!accessdata?.roll?.racks || !accessdata.roll.racks.includes("read")))
    ) {
      req.flash("error", "You Are Not Authorized For this");
      return res.redirect("/");
    }

    const { isStaff, staffStoreId } = await getStaffScope(id, loginas);
    const multiy = await DataFind("SELECT type FROM tbl_master_shop");
    const ismulty =
      !isStaff &&
      accessdata.logas === "master" &&
      multiy &&
      multiy.length > 0 &&
      multiy[0].type == 1;

    const storeList = await DataFind(
      "SELECT id, name FROM tbl_store WHERE status=1 AND delete_flage=0 ORDER BY name ASC"
    );

    const effectiveStoreId = isStaff ? staffStoreId : store;

    return res.render("racks", {
      titel: req.language_data?.Racks || "Garment Racks",
      accessdata,
      ismulty,
      storeList: storeList || [],
      effectiveStoreId: effectiveStoreId || "",
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("Error in GET /order/racks:", error);
    req.flash("error", "Error loading racks page");
    return res.redirect("/");
  }
});

// 2. Server-Side DataTables Endpoint for Racks
router.get("/racks/data", auth, async (req, res) => {
  try {
    await ensureRacksSchema();
    const { id, store, loginas } = req.user;
    if (loginas == 0) {
      return res.status(403).json({ error: "Unauthorized", data: [] });
    }

    const accessdata = await access(req.user);
    const isMasterRole = accessdata?.logas === "master" || accessdata?.roll?.rollType === "master";
    if (!isMasterRole && (!accessdata?.roll?.racks || !accessdata.roll.racks.includes("read"))) {
      return res.status(403).json({ error: "Unauthorized", data: [] });
    }
    const { isStaff, staffStoreId } = await getStaffScope(id, loginas);
    const multiy = await DataFind("SELECT type FROM tbl_master_shop");
    const ismulty =
      !isStaff &&
      accessdata.logas === "master" &&
      multiy &&
      multiy.length > 0 &&
      multiy[0].type == 1;

    const baseWhere = [`tbl_racks.delet_flage = '0'`];
    if (isStaff && staffStoreId) {
      baseWhere.push(`tbl_racks.store_id = '${staffStoreId}'`);
    } else if (!ismulty) {
      const adminData = await DataFind(`SELECT store_ID FROM tbl_admin WHERE id = ${id}`);
      const sId = (adminData && adminData.length > 0 && adminData[0].store_ID) ? adminData[0].store_ID : store;
      if (sId) {
        baseWhere.push(`tbl_racks.store_id = '${sId}'`);
      }
    }

    const filterWhere = [];
    const storeParam = req.query.store_id || req.query.store_filter;
    if (ismulty && storeParam && !["all", "ALL", "", "0"].includes(String(storeParam).trim())) {
      const cleanStore = String(storeParam).trim().replace(/'/g, "\\'");
      filterWhere.push(`tbl_racks.store_id = '${cleanStore}'`);
    }

    const isMaster = isMasterRole;
    const canEdit = Boolean(
      isMaster ||
        (accessdata?.roll?.racks && accessdata.roll.racks.includes("edit"))
    );
    const canDelete = Boolean(
      isMaster ||
        (accessdata?.roll?.racks && accessdata.roll.racks.includes("delete"))
    );

    const usageMap = await computeRackUsageMap();

    const result = await paginateDataTable(req, {
      select: `tbl_racks.*, COALESCE(tbl_store.name, 'Default Store') AS store_name`,
      from: `tbl_racks LEFT JOIN tbl_store ON tbl_racks.store_id = tbl_store.id`,
      searchColumns: ["tbl_racks.rack_name", "tbl_store.name"],
      baseWhere,
      filterWhere,
      defaultOrder: "tbl_racks.rack_name ASC, tbl_racks.id DESC",
      columnMap: {
        0: "tbl_racks.id",
        1: "tbl_racks.rack_name",
        2: "tbl_racks.id",
        3: "tbl_store.name",
      },
      postProcess: async (rows) => {
        return rows.map((row) => {
          const u = usageMap[String(row.id)] || { itemCount: 0, orderCount: 0, orders: [] };
          return {
            ...row,
            itemCount: u.itemCount,
            orderCount: u.orderCount,
            activeOrders: u.orders,
            inUse: u.orderCount > 0,
            canEdit,
            canDelete,
          };
        });
      },
    });

    return res.json(result);
  } catch (error) {
    console.error("Error in GET /order/racks/data:", error);
    return res.status(500).json({ error: error.message, data: [] });
  }
});

// 3. Add New Rack (supports both standard form submit and AJAX quick-add)
router.post("/racks/add", auth, async (req, res) => {
  try {
    const isAjax =
      req.xhr ||
      req.body.ajax === "1" ||
      req.body.ajax === true ||
      (req.headers.accept && req.headers.accept.includes("application/json"));

    if (process.env.DISABLE_DB_WRITE === "true") {
      const msg = "For demo purpose CRUD operations are disabled!";
      if (isAjax) return res.status(403).json({ success: false, message: msg });
      req.flash("error", msg);
      return res.redirect("/order/racks");
    }

    await ensureRacksSchema();
    const { id, store, loginas } = req.user;
    if (loginas == 0) {
      if (isAjax) return res.status(403).json({ success: false, message: "Unauthorized" });
      req.flash("error", "You Are Not Authorized For this");
      return res.redirect("/");
    }

    const accessdata = await access(req.user);
    const isMasterRole = accessdata?.logas === "master" || accessdata?.roll?.rollType === "master";
    const canAddRack = Boolean(
      isMasterRole ||
      accessdata?.roll?.racks?.includes("write") ||
      (isAjax && accessdata?.roll?.racks?.includes("edit"))
    );
    if (!canAddRack) {
      const msg = "You do not have permission to add storage racks.";
      if (isAjax) return res.status(403).json({ success: false, message: msg });
      req.flash("error", msg);
      return res.redirect("/order/racks");
    }

    const { isStaff, staffStoreId } = await getStaffScope(id, loginas);
    const rawName = String(req.body.rack_name || "").trim();
    if (!rawName) {
      if (isAjax) return res.status(400).json({ success: false, message: "Rack name is required." });
      req.flash("error", "Rack name is required.");
      return res.redirect("/order/racks");
    }

    let targetStoreId = req.body.store_id || req.body.storeid;
    if (isStaff && staffStoreId) {
      targetStoreId = staffStoreId;
    } else if (!targetStoreId) {
      const adminData = await DataFind(`SELECT store_ID FROM tbl_admin WHERE id = ${id}`);
      targetStoreId = (adminData && adminData.length > 0 && adminData[0].store_ID) ? adminData[0].store_ID : store;
    }
    if (!targetStoreId || targetStoreId === "0") {
      const firstStore = await DataFind("SELECT id FROM tbl_store WHERE status=1 AND delete_flage=0 ORDER BY id ASC LIMIT 1");
      targetStoreId = firstStore && firstStore.length > 0 ? firstStore[0].id : 1;
    }

    const safeName = rawName.replace(/'/g, "\\'");
    const cleanStoreId = parseInt(targetStoreId, 10) || 1;

    // Prevent duplicate active rack name in the same store
    const dup = await DataFind(
      `SELECT id FROM tbl_racks WHERE store_id = '${cleanStoreId}' AND LOWER(rack_name) = LOWER('${safeName}') AND delet_flage = '0' LIMIT 1`
    );
    if (dup && dup.length > 0) {
      const msg = `Rack "${rawName}" already exists in this store.`;
      if (isAjax) return res.status(400).json({ success: false, message: msg });
      req.flash("error", msg);
      return res.redirect("/order/racks");
    }

    const inserted = await DataInsert(
      "tbl_racks",
      "rack_name, store_id, delet_flage",
      `'${safeName}', '${cleanStoreId}', '0'`,
      req.hostname,
      req.protocol
    );

    if (inserted == -1) {
      const msg = "Failed to add rack, please try again.";
      if (isAjax) return res.status(500).json({ success: false, message: msg });
      req.flash("error", msg);
      return res.redirect("/order/racks");
    }

    if (isAjax) {
      return res.status(200).json({
        success: true,
        message: `Rack "${rawName}" added successfully.`,
        rack: {
          id: inserted.insertId,
          rack_name: rawName,
          store_id: cleanStoreId,
          itemCount: 0,
          orderCount: 0,
        },
      });
    }

    req.flash("success", `Rack "${rawName}" added successfully.`);
    return res.redirect("/order/racks");
  } catch (error) {
    console.error("Error in POST /order/racks/add:", error);
    req.flash("error", "Error adding rack: " + error.message);
    return res.redirect("/order/racks");
  }
});

// 4. Update Rack
router.post("/racks/update/:id", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "For demo purpose CRUD operations are disabled!");
      return res.redirect("/order/racks");
    }

    await ensureRacksSchema();
    const accessdata = await access(req.user);
    const isMasterRole = accessdata?.logas === "master" || accessdata?.roll?.rollType === "master";
    if (
      req.user.loginas == 0 ||
      (!isMasterRole && (!accessdata?.roll?.racks || !accessdata.roll.racks.includes("edit")))
    ) {
      req.flash("error", "You do not have permission to edit storage racks.");
      return res.redirect("/order/racks");
    }
    const rackId = parseInt(req.params.id, 10);
    const rawName = String(req.body.rack_name_update || req.body.rack_name || "").trim();
    if (!rackId || !rawName) {
      req.flash("error", "Rack name is required.");
      return res.redirect("/order/racks");
    }

    const existing = await DataFind(`SELECT * FROM tbl_racks WHERE id = '${rackId}' AND delet_flage = '0' LIMIT 1`);
    if (!existing || existing.length === 0) {
      req.flash("error", "Rack not found.");
      return res.redirect("/order/racks");
    }

    const targetStoreId = req.body.store_id_update
      ? parseInt(req.body.store_id_update, 10)
      : existing[0].store_id;
    const safeName = rawName.replace(/'/g, "\\'");

    const dup = await DataFind(
      `SELECT id FROM tbl_racks WHERE store_id = '${targetStoreId}' AND LOWER(rack_name) = LOWER('${safeName}') AND delet_flage = '0' AND id != '${rackId}' LIMIT 1`
    );
    if (dup && dup.length > 0) {
      req.flash("error", `Another rack named "${rawName}" already exists in this store.`);
      return res.redirect("/order/racks");
    }

    const updated = await DataUpdate(
      "tbl_racks",
      `rack_name = '${safeName}', store_id = '${targetStoreId}'`,
      `id = '${rackId}'`,
      req.hostname,
      req.protocol
    );

    if (updated == -1) {
      req.flash("error", "Failed to update rack.");
      return res.redirect("/order/racks");
    }

    req.flash("success", `Rack "${rawName}" updated successfully.`);
    return res.redirect("/order/racks");
  } catch (error) {
    console.error("Error in POST /order/racks/update/:id:", error);
    req.flash("error", "Error updating rack");
    return res.redirect("/order/racks");
  }
});

// 5. Delete Rack (Blocked if currently used in any active order)
router.get("/racks/delete/:id", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "For demo purpose CRUD operations are disabled!");
      return res.redirect("/order/racks");
    }

    await ensureRacksSchema();
    const accessdata = await access(req.user);
    const isMasterRole = accessdata?.logas === "master" || accessdata?.roll?.rollType === "master";
    if (
      req.user.loginas == 0 ||
      (!isMasterRole && (!accessdata?.roll?.racks || !accessdata.roll.racks.includes("delete")))
    ) {
      req.flash("error", "You do not have permission to delete storage racks.");
      return res.redirect("/order/racks");
    }
    const rackId = parseInt(req.params.id, 10);
    if (!rackId) {
      req.flash("error", "Invalid rack ID.");
      return res.redirect("/order/racks");
    }

    const existing = await DataFind(`SELECT * FROM tbl_racks WHERE id = '${rackId}' AND delet_flage = '0' LIMIT 1`);
    if (!existing || existing.length === 0) {
      req.flash("error", "Rack not found.");
      return res.redirect("/order/racks");
    }

    const usageMap = await computeRackUsageMap(existing[0].store_id);
    const rackUsage = usageMap[String(rackId)];
    if (rackUsage && rackUsage.orderCount > 0) {
      const orderCodes = rackUsage.orders.map((o) => `#${o.order_id}`).join(", ");
      req.flash(
        "error",
        `Cannot delete rack "${existing[0].rack_name}" because it is currently used by ${rackUsage.orderCount} active order(s) (${rackUsage.itemCount} item(s)): ${orderCodes}.`
      );
      return res.redirect("/order/racks");
    }

    const del = await DataUpdate(
      "tbl_racks",
      `delet_flage = '1'`,
      `id = '${rackId}'`,
      req.hostname,
      req.protocol
    );

    if (del == -1) {
      req.flash("error", "Failed to delete rack.");
      return res.redirect("/order/racks");
    }

    req.flash("success", `Rack "${existing[0].rack_name}" deleted successfully.`);
    return res.redirect("/order/racks");
  } catch (error) {
    console.error("Error in GET /order/racks/delete/:id:", error);
    req.flash("error", "Error deleting rack");
    return res.redirect("/order/racks");
  }
});

// 6. Fetch Racks for a Specific Order (used by the Order Details Rack Modal)
router.get("/racks/for-order/:orderId", auth, async (req, res) => {
  try {
    await ensureRacksSchema();
    const orderId = parseInt(req.params.orderId, 10);
    if (!orderId) {
      return res.status(400).json({ success: false, message: "Invalid Order ID." });
    }

    const ordRows = await DataFind(`SELECT * FROM tbl_order WHERE id = '${orderId}' LIMIT 1`);
    if (!ordRows || ordRows.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found." });
    }

    const order = ordRows[0];
    const racks = await DataFind(
      `SELECT id, rack_name, store_id FROM tbl_racks WHERE store_id = '${order.store_id}' AND delet_flage = '0' ORDER BY rack_name ASC`
    );
    const usageMap = await computeRackUsageMap(order.store_id);
    const selectedRackIds = order.rack_ids
      ? String(order.rack_ids)
          .split(",")
          .map((r) => String(r).trim())
          .filter(Boolean)
      : [];

    const enrichedRacks = (racks || []).map((r) => {
      const u = usageMap[String(r.id)] || { itemCount: 0, orderCount: 0, orders: [] };
      return {
        id: r.id,
        rack_name: r.rack_name,
        store_id: r.store_id,
        itemCount: u.itemCount,
        orderCount: u.orderCount,
        active_orders_count: u.orderCount,
        selected: selectedRackIds.includes(String(r.id)),
      };
    });

    return res.status(200).json({
      success: true,
      orderId: order.id,
      orderCode: order.order_id,
      storeId: order.store_id,
      currentRackIds: selectedRackIds,
      selectedRackIds,
      racks: enrichedRacks,
    });
  } catch (error) {
    console.error("Error in GET /order/racks/for-order/:orderId:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// 6b. Get Order Racks (compatible with query param ?order_id=... for POS modal and quick lookups)
router.get("/get-order-racks", auth, async (req, res) => {
  try {
    await ensureRacksSchema();
    const orderId = parseInt(req.query.order_id, 10);
    const accessdata = await access(req.user);
    let storeId = accessdata?.topbardata?.store_ID || req.user.store || null;

    let selectedRackIds = [];
    let order = null;

    if (orderId && orderId > 0) {
      const ordRows = await DataFind(`SELECT * FROM tbl_order WHERE id = '${orderId}' LIMIT 1`);
      if (ordRows && ordRows.length > 0) {
        order = ordRows[0];
        storeId = order.store_id || storeId;
        selectedRackIds = order.rack_ids
          ? String(order.rack_ids)
              .split(",")
              .map((r) => String(r).trim())
              .filter(Boolean)
          : [];
      }
    }

    if (!storeId && req.query.store_id && req.query.store_id !== '0') {
      storeId = req.query.store_id;
    }

    const storeFilter = storeId ? `WHERE store_id = '${storeId}' AND delet_flage = '0'` : `WHERE delet_flage = '0'`;
    const racks = await DataFind(
      `SELECT id, rack_name, store_id FROM tbl_racks ${storeFilter} ORDER BY rack_name ASC`
    );

    const usageMap = storeId ? await computeRackUsageMap(storeId) : await computeRackUsageMap();

    const enrichedRacks = (racks || []).map((r) => {
      const u = usageMap[String(r.id)] || { itemCount: 0, orderCount: 0, orders: [] };
      return {
        id: r.id,
        rack_name: r.rack_name,
        store_id: r.store_id,
        itemCount: u.itemCount,
        orderCount: u.orderCount,
        active_orders_count: u.orderCount,
        selected: selectedRackIds.includes(String(r.id)),
      };
    });

    return res.status(200).json({
      success: true,
      orderId: order ? order.id : (orderId || null),
      orderCode: order ? order.order_id : null,
      storeId,
      currentRackIds: selectedRackIds,
      selectedRackIds,
      racks: enrichedRacks,
    });
  } catch (error) {
    console.error("Error in GET /order/get-order-racks:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// 7. Assign Multiple Racks to an Order & Optionally Update Status to 'Ready To deliver'
router.post("/assign-racks", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({
        status: "error",
        message: "For demo purpose CRUD operations are disabled!",
      });
    }

    await ensureRacksSchema();
    const { id, roll, loginas } = req.user;
    if (loginas == 0) {
      return res.status(403).json({
        status: "error",
        message: "You are not authorized for this operation.",
      });
    }

    const accessdata = await access(req.user);
    const isMasterRole = accessdata?.logas === "master" || accessdata?.roll?.rollType === "master";
    const canAssignRack = Boolean(
      isMasterRole ||
      accessdata?.roll?.racks?.includes("edit") ||
      accessdata?.roll?.orders?.includes("edit")
    );
    if (!canAssignRack) {
      return res.status(403).json({
        status: "error",
        message: "You are not authorized to assign storage racks.",
      });
    }

    const orderId = parseInt(req.body.order_id, 10);
    const statusId = req.body.status_id ? parseInt(req.body.status_id, 10) : null;
    let rawRackIds = req.body.rack_ids || req.body["rack_ids[]"] || [];
    if (!Array.isArray(rawRackIds)) {
      rawRackIds = String(rawRackIds)
        .split(",")
        .map((r) => r.trim())
        .filter(Boolean);
    }

    const cleanRackIds = Array.from(
      new Set(
        rawRackIds
          .map((r) => parseInt(r, 10))
          .filter((n) => !isNaN(n) && n > 0)
      )
    );

    if (!orderId) {
      return res.status(400).json({
        status: "error",
        message: "Order ID is required.",
      });
    }

    if (cleanRackIds.length === 0) {
      return res.status(400).json({
        status: "error",
        message: "Please select at least one rack for this order.",
      });
    }

    const orderRows = await mySqlQury("SELECT * FROM tbl_order WHERE id = ? LIMIT 1", [orderId]);
    if (!orderRows || orderRows.length === 0) {
      return res.status(404).json({
        status: "error",
        message: "Order not found.",
      });
    }

    const order = orderRows[0];
    const scope = await resolveUserStoreScope(req.user, accessdata);
    if (!assertOrderStoreAccess(order, scope)) {
      return res.status(403).json({
        status: "error",
        message: "You are not authorized to assign storage racks for another store's order.",
      });
    }

    if ([4, 5, 6].includes(Number(order.order_status))) {
      return res.status(400).json({
        status: "error",
        message: "Cannot assign storage racks to a Delivered, Returned, or Cancelled order.",
      });
    }

    // Validate all submitted rack IDs belong to this order's store and are active
    const rackPlaceholders = cleanRackIds.map(() => "?").join(",");
    const validRackRows = await mySqlQury(
      `SELECT id, rack_name FROM tbl_racks WHERE id IN (${rackPlaceholders}) AND store_id = ? AND delet_flage = '0' ORDER BY rack_name ASC`,
      [...cleanRackIds, Number(order.store_id)]
    );
    if (!validRackRows || validRackRows.length !== cleanRackIds.length) {
      return res.status(400).json({
        status: "error",
        message: "One or more selected racks are invalid, deleted, or belong to another store.",
      });
    }

    if (statusId) {
      const targetStatusRows = await mySqlQury("SELECT id, status FROM tbl_orderstatus WHERE id = ? LIMIT 1", [statusId]);
      if (!targetStatusRows || targetStatusRows.length === 0) {
        return res.status(400).json({
          status: "error",
          message: "Selected order status does not exist.",
        });
      }
      const depositInfo = Number(statusId) === 6 ? await hasOrderEverReceivedDeposit(order) : null;
      const transitionCheck = validateStatusTransition({
        order,
        targetStatusId: statusId,
        scope,
        depositInfo,
      });
      if (!transitionCheck.allowed) {
        return res.status(transitionCheck.code || 400).json({
          status: "error",
          message: transitionCheck.message,
        });
      }
    }

    // Check for duplicate rack collision across other active/undelivered orders
    const forceConfirm = req.body.force_confirm === "1" || req.body.force_confirm === true || req.body.force_confirm === "true";
    const occupiedRacks = [];
    if (!forceConfirm && cleanRackIds.length > 0) {
      const activeOrders = await DataFind(`
        SELECT o.id, o.order_id, o.rack_ids, o.customer_id, c.name AS customer_name, c.first_name, c.last_name
        FROM tbl_order o
        LEFT JOIN tbl_customer c ON o.customer_id = c.id
        WHERE o.id != '${orderId}'
          AND o.order_status NOT IN (4, 5, 6)
          AND LENGTH(COALESCE(o.rack_ids, '')) > 0
          AND o.store_id = '${order.store_id}'
      `);

      if (activeOrders && activeOrders.length > 0) {
        for (const rackId of cleanRackIds) {
          const matching = activeOrders.filter((ao) => {
            const list = String(ao.rack_ids).split(",").map((s) => s.trim());
            return list.includes(String(rackId));
          });
          if (matching.length > 0) {
            const rackInfo = validRackRows.find((vr) => Number(vr.id) === Number(rackId));
            const rName = rackInfo ? rackInfo.rack_name : `Rack #${rackId}`;
            const ordersDesc = matching.map((m) => {
              const cust = (m.last_name && m.first_name) ? `${m.last_name}, ${m.first_name}` : (m.customer_name || 'Customer');
              return `#${m.order_id} (${cust})`;
            }).join(", ");
            occupiedRacks.push({ rackId, rackName: rName, orders: ordersDesc });
          }
        }
      }
    }

    if (occupiedRacks.length > 0 && !forceConfirm) {
      const rackDetails = occupiedRacks.map((or) => `${or.rackName} currently holds order(s): ${or.orders}`).join("; ");
      return res.status(200).json({
        status: "warning",
        requires_confirmation: true,
        message: `Rack collision detected: ${rackDetails}. Do you wish to share this rack position?`,
        collisions: occupiedRacks,
      });
    }

    const rackIdsCsv = cleanRackIds.join(",");

    let updateSet = `rack_ids = '${rackIdsCsv}'`;
    const isStatusTransition = statusId && Number(statusId) !== Number(order.order_status);
    if (statusId) {
      updateSet += `, order_status = ${statusId}, commission_status = ${statusId == 6 ? "0" : "1"}, stutus_change_date = CURRENT_TIMESTAMP`;
    }

    const upd = await DataUpdate(
      "tbl_order",
      updateSet,
      `id = ${orderId}`,
      req.hostname,
      req.protocol
    );

    if (upd == -1) {
      return res.status(500).json({
        status: "error",
        message: "Failed to save rack assignment for this order.",
      });
    }

    await syncOrderRackHistory({
      orderId: order.id,
      storeId: order.store_id,
      orderCode: order.order_id,
      customerId: order.customer_id,
      newRackIds: cleanRackIds,
      actor: `${loginas},${id}`,
      releaseReason: "reassigned",
    });

    const assignedRacksRows = validRackRows;
    const assignedNames = (assignedRacksRows || []).map((r) => r.rack_name);
    let resolvedStatusName = "Ready To deliver";

    // If transitioning status (e.g., to Ready To deliver = 3), log notification and dispatch customer Email/SMS
    if (isStatusTransition) {
      const storedata = await DataFind(`
        SELECT tbl_order.order_id, tbl_order.store_id, tbl_orderstatus.status, tbl_store.name
        FROM tbl_order
        JOIN tbl_orderstatus ON tbl_order.order_status = tbl_orderstatus.id
        JOIN tbl_store ON tbl_order.store_id = tbl_store.id
        WHERE tbl_order.id = ${orderId}
      `);

      const now = new Date();
      const day = String(now.getDate()).padStart(2, "0");
      const month = String(now.getMonth() + 1).padStart(2, "0");
      const fullDate = `${now.getFullYear()}-${month}-${day}`;

      if (storedata && storedata.length > 0) {
        resolvedStatusName = storedata[0].status || resolvedStatusName;
        const safeStatusName = String(resolvedStatusName).replace(/'/g, "\\'");
        const safeRackNames = assignedNames.join(", ").replace(/'/g, "\\'");
        await DataInsert(
          "tbl_notification",
          "invoice, date, sender, received, notification",
          `'${storedata[0].order_id}', '${fullDate}', '${accessdata.topbardata.id}', '${storedata[0].store_id}', 'Order ${storedata[0].order_id} is ${safeStatusName} on Rack(s): ${safeRackNames}.'`,
          req.hostname,
          req.protocol
        );

        await DataInsert(
          "tbl_notification",
          "invoice, date, sender, received, notification",
          `'${storedata[0].order_id}', '${fullDate}', '${accessdata.topbardata.id}', '${order.customer_id}', 'Your order ${storedata[0].order_id} status has been updated to ${safeStatusName}.'`,
          req.hostname,
          req.protocol
        );
      }

      broadcastCalendarChange({
        action: "order_updated",
        order_id: order.id,
        order_code: order.order_id,
        store_id: order.store_id,
      });

      const statusEventKey = resolveStatusNotificationEventKey(
        statusId,
        resolvedStatusName,
        isRouteDeliveryOrderType(order.order_type)
      );

      dispatchCustomerNotification({
        eventKey: statusEventKey,
        storeId: order.store_id,
        customerId: order.customer_id,
        orderId: order.id,
        accessdata,
      }).catch((e) => console.error("Order ready notification error:", e.message));
    }

    return res.status(200).json({
      status: "success",
      message: statusId
        ? `Order marked ${resolvedStatusName} and assigned to rack(s): ${assignedNames.join(", ")}`
        : `Order racks updated: ${assignedNames.join(", ")}`,
      racks: assignedRacksRows || [],
    });
  } catch (error) {
    console.error("Error in POST /order/assign-racks:", error);
    return res.status(500).json({
      status: "error",
      message: "Server error assigning racks: " + error.message,
    });
  }
});

// <<<<<<<<<<<< POS & Search: Get Active Customer Orders with Racks >>>>>>>>>>>>>
router.get("/customer-active-orders/:customerId", auth, async (req, res) => {
  try {
    const customerId = req.params.customerId;
    const { store, loginas } = req.user;
    if (!customerId || customerId == "0") {
      return res.status(400).json({ success: false, message: "Valid Customer ID is required." });
    }

    const accessdata = await access(req.user);
    let storeCondition = "";
    if (loginas != 1 && accessdata?.topbardata?.store_ID) {
      storeCondition = `AND o.store_id = '${accessdata.topbardata.store_ID}'`;
    }

    const orders = await DataFind(`
      SELECT o.id, o.order_id, o.store_id, o.order_type, o.order_date, o.ready_date, o.delivery_date,
             o.gross_total, o.paid_amount, o.balance_amount, o.order_status, o.rack_ids, o.service_list,
             s.status AS status_name
      FROM tbl_order o
      LEFT JOIN tbl_orderstatus s ON o.order_status = s.id
      WHERE o.customer_id = '${customerId}'
        AND o.order_status NOT IN (4, 5, 6)
        ${storeCondition}
      ORDER BY o.id DESC
    `);

    // Resolve rack names for each order
    const allRacks = await DataFind(`SELECT id, rack_name FROM tbl_racks WHERE delet_flage = '0'`);
    const racksMap = {};
    (allRacks || []).forEach((r) => {
      racksMap[String(r.id)] = r.rack_name;
    });

    const formattedOrders = (orders || []).map((ord) => {
      let rackNames = [];
      if (ord.rack_ids && String(ord.rack_ids).trim() !== "") {
        const ids = String(ord.rack_ids).split(",").map((s) => s.trim());
        rackNames = ids.map((id) => racksMap[id] || `Rack #${id}`);
      }

      const isReady = Number(ord.order_status) === 3;
      return {
        id: ord.id,
        order_id: ord.order_id,
        order_type: ord.order_type,
        order_date: ord.order_date,
        ready_date: ord.ready_date,
        gross_total: parseFloat(ord.gross_total || 0).toFixed(2),
        paid_amount: parseFloat(ord.paid_amount || 0).toFixed(2),
        balance_amount: parseFloat(ord.balance_amount || 0).toFixed(2),
        order_status: ord.order_status,
        status_name: ord.status_name || (isReady ? "Ready To deliver" : "In Process"),
        is_ready: isReady,
        rack_ids: ord.rack_ids || "",
        rack_names: rackNames.join(", "),
        rack_count: rackNames.length,
      };
    });

    return res.status(200).json({
      success: true,
      orders: formattedOrders,
    });
  } catch (error) {
    console.error("Error fetching customer active orders:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// <<<<<<<<<<<< Two-Way Racks Search: Search Invoice or Rack Location >>>>>>>>>>>>>
router.get("/racks/search-invoice", auth, async (req, res) => {
  try {
    const invoiceQuery = String(req.query.q || "").trim();
    if (!invoiceQuery) {
      return res.status(400).json({ success: false, message: "Please provide an invoice or order number to search." });
    }

    const { loginas } = req.user;
    const accessdata = await access(req.user);
    const isMasterRole = accessdata?.logas === "master" || accessdata?.roll?.rollType === "master";
    if (
      loginas == 0 ||
      (!isMasterRole && (!accessdata?.roll?.racks || !accessdata.roll.racks.includes("read")))
    ) {
      return res.status(403).json({ success: false, message: "You do not have permission to search storage racks." });
    }
    let storeCondition = "";
    if (!isMasterRole && accessdata?.topbardata?.store_ID) {
      storeCondition = `AND o.store_id = '${accessdata.topbardata.store_ID}'`;
    }

    const safeQ = invoiceQuery.replace(/'/g, "\\'");
    const matchingOrders = await DataFind(`
      SELECT o.id, o.order_id, o.gross_total, o.balance_amount, o.order_status, o.ready_date, o.rack_ids,
             s.status AS status_name, st.name AS store_name,
             c.name AS customer_name, c.first_name, c.last_name, c.number AS customer_phone
      FROM tbl_order o
      LEFT JOIN tbl_orderstatus s ON o.order_status = s.id
      LEFT JOIN tbl_store st ON o.store_id = st.id
      LEFT JOIN tbl_customer c ON o.customer_id = c.id
      WHERE (o.order_id LIKE '%${safeQ}%' OR o.id = '${safeQ}')
        ${storeCondition}
      ORDER BY o.id DESC
      LIMIT 10
    `);

    if (!matchingOrders || matchingOrders.length === 0) {
      return res.status(200).json({
        success: true,
        found: false,
        message: `No active order found matching invoice "${invoiceQuery}".`,
        results: [],
      });
    }

    const allRacks = await DataFind(`SELECT id, rack_name FROM tbl_racks WHERE delet_flage = '0'`);
    const racksMap = {};
    (allRacks || []).forEach((r) => {
      racksMap[String(r.id)] = r.rack_name;
    });

    const results = matchingOrders.map((ord) => {
      let rackNames = [];
      if (ord.rack_ids && String(ord.rack_ids).trim() !== "") {
        const ids = String(ord.rack_ids).split(",").map((s) => s.trim());
        rackNames = ids.map((id) => racksMap[id] || `Rack #${id}`);
      }
      const custDisplay = (ord.last_name && ord.first_name) ? `${ord.last_name}, ${ord.first_name}` : (ord.customer_name || "Customer");
      return {
        id: ord.id,
        order_id: ord.order_id,
        customer_name: custDisplay,
        customer_phone: ord.customer_phone || "",
        order_status: ord.order_status,
        status_name: ord.status_name,
        gross_total: parseFloat(ord.gross_total || 0).toFixed(2),
        balance_amount: parseFloat(ord.balance_amount || 0).toFixed(2),
        ready_date: ord.ready_date,
        rack_ids: ord.rack_ids || "",
        rack_names: rackNames.join(", "),
        has_racks: rackNames.length > 0,
        store_name: ord.store_name,
      };
    });

    return res.status(200).json({
      success: true,
      found: true,
      results,
    });
  } catch (error) {
    console.error("Error searching invoice in racks:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// <<<<<<<<<<<< Rack Drilldown: Get all orders currently assigned to a specific rack >>>>>>>>>>>>>
router.get("/racks/orders-by-rack/:rackId", auth, async (req, res) => {
  try {
    const accessdata = await access(req.user);
    const isMasterRole = accessdata?.logas === "master" || accessdata?.roll?.rollType === "master";
    if (
      req.user.loginas == 0 ||
      (!isMasterRole && (!accessdata?.roll?.racks || !accessdata.roll.racks.includes("read")))
    ) {
      return res.status(403).json({ success: false, message: "You do not have permission to view storage racks." });
    }
    const rackId = req.params.rackId;
    if (!rackId) {
      return res.status(400).json({ success: false, message: "Rack ID is required." });
    }

    const rackRows = await DataFind(`SELECT * FROM tbl_racks WHERE id = '${rackId}' AND delet_flage = '0' LIMIT 1`);
    if (!rackRows || rackRows.length === 0) {
      return res.status(404).json({ success: false, message: "Rack not found." });
    }
    const rack = rackRows[0];

    const activeOrders = await DataFind(`
      SELECT o.id, o.order_id, o.order_date, o.ready_date, o.gross_total, o.paid_amount, o.balance_amount,
             o.order_status, o.rack_ids, o.service_list,
             s.status AS status_name,
             c.name AS customer_name, c.first_name, c.last_name, c.number AS customer_phone
      FROM tbl_order o
      LEFT JOIN tbl_orderstatus s ON o.order_status = s.id
      LEFT JOIN tbl_customer c ON o.customer_id = c.id
      WHERE FIND_IN_SET('${rackId}', o.rack_ids)
        AND o.order_status NOT IN (4, 5, 6)
      ORDER BY o.id DESC
    `);

    const formatted = (activeOrders || []).map((ord) => {
      const custDisplay = (ord.last_name && ord.first_name) ? `${ord.last_name}, ${ord.first_name}` : (ord.customer_name || "Customer");
      return {
        id: ord.id,
        order_id: ord.order_id,
        customer_name: custDisplay,
        customer_phone: ord.customer_phone || "",
        ready_date: ord.ready_date,
        order_status: ord.order_status,
        status_name: ord.status_name,
        gross_total: parseFloat(ord.gross_total || 0).toFixed(2),
        balance_amount: parseFloat(ord.balance_amount || 0).toFixed(2),
      };
    });

    return res.status(200).json({
      success: true,
      rack: {
        id: rack.id,
        rack_name: rack.rack_name,
        store_id: rack.store_id,
      },
      orders: formatted,
      order_count: formatted.length,
    });
  } catch (error) {
    console.error("Error fetching orders by rack:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// <<<<<<<<<<<< Rack History Search (Reverse Search & Neighbor ±1 Lookup) >>>>>>>>>>>>>
router.get("/racks/history", auth, (req, res) => {
  const rackParam = req.query.rack ? `&rack=${encodeURIComponent(req.query.rack)}` : "";
  return res.redirect(`/order/racks?tab=history${rackParam}`);
});

router.get("/racks/history/data", auth, async (req, res) => {
  try {
    await ensureRackHistorySchema();
    const { id, store, loginas } = req.user;
    const accessdata = await access(req.user);
    const isMasterRole = accessdata?.logas === "master" || accessdata?.roll?.rollType === "master";
    const canViewHistory = Boolean(
      isMasterRole ||
      accessdata?.roll?.racks?.includes("read") ||
      accessdata?.roll?.orders?.includes("read")
    );
    if (loginas == 0 || !canViewHistory) {
      return res.status(403).json({
        draw: parseInt(req.query.draw, 10) || 1,
        recordsTotal: 0,
        recordsFiltered: 0,
        data: [],
        error: "You do not have permission to view rack history.",
      });
    }

    const { isStaff, staffStoreId } = await getStaffScope(id, loginas);
    const draw = parseInt(req.query.draw, 10) || 1;
    const start = Math.max(0, parseInt(req.query.start, 10) || 0);
    const length = Math.min(200, Math.max(1, parseInt(req.query.length, 10) || 100));

    const baseWhere = ["1 = 1"];
    const baseParams = [];

    if (isStaff && staffStoreId) {
      baseWhere.push("h.store_id = ?");
      baseParams.push(parseInt(staffStoreId, 10) || 0);
    } else if (!isMasterRole) {
      const sId = accessdata?.topbardata?.store_ID || store || 0;
      if (sId && String(sId) !== "0") {
        baseWhere.push("h.store_id = ?");
        baseParams.push(parseInt(sId, 10) || 0);
      }
    }

    const filterWhere = [...baseWhere];
    const filterParams = [...baseParams];

    // Store dropdown filter (master only)
    const storeFilter = String(req.query.store_id || "").trim();
    if (isMasterRole && storeFilter && storeFilter !== "all" && storeFilter !== "0") {
      const cleanStore = parseInt(storeFilter, 10);
      if (!isNaN(cleanStore) && cleanStore > 0) {
        filterWhere.push("h.store_id = ?");
        filterParams.push(cleanStore);
      }
    }

    // Rack # search (single, comma list, range, and optional ±1 neighbor expansion)
    const rackQuery = String(req.query.rack_query || "").trim();
    const includeNeighbors =
      req.query.include_neighbors === "1" ||
      req.query.include_neighbors === "true" ||
      req.query.include_neighbors === true;

    const expanded = expandRackQueryTokens(rackQuery, includeNeighbors);
    if (expanded.allTokens.length > 0) {
      const tokenClauses = [];
      for (const tok of expanded.allTokens) {
        const built = buildSingleRackTokenSql("h.rack_name", tok);
        if (built) {
          tokenClauses.push(`(${built.sql})`);
          filterParams.push(...built.params);
        }
      }
      if (tokenClauses.length > 0) {
        filterWhere.push(`(${tokenClauses.join(" OR ")})`);
      }
    }

    // Interval-overlap date range filtering:
    // Matches any order whose [assigned_at, COALESCE(released_at, NOW())] overlaps [date_from, date_to]
    const dateFrom = String(req.query.date_from || "").trim();
    const dateTo = String(req.query.date_to || "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) {
      filterWhere.push("(h.released_at IS NULL OR h.released_at >= ?)");
      filterParams.push(`${dateFrom} 00:00:00`);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
      filterWhere.push("h.assigned_at <= ?");
      filterParams.push(`${dateTo} 23:59:59`);
    }

    // Occupancy state filter (all | active | released)
    const occState = String(req.query.occupancy_state || "all").trim().toLowerCase();
    if (occState === "active") {
      filterWhere.push("h.released_at IS NULL");
    } else if (occState === "released") {
      filterWhere.push("h.released_at IS NOT NULL");
    }

    // Order ID / Customer search filter
    const orderQuery = String(
      req.query.order_query || (req.query.search && req.query.search.value) || ""
    ).trim();
    if (orderQuery) {
      const likeVal = `%${orderQuery}%`;
      filterWhere.push(
        `(h.order_code LIKE ? OR h.rack_name LIKE ? OR COALESCE(c.name, '') LIKE ? OR COALESCE(c.first_name, '') LIKE ? OR COALESCE(c.last_name, '') LIKE ? OR COALESCE(c.number, '') LIKE ? OR COALESCE(h.release_reason, '') LIKE ?)`
      );
      filterParams.push(likeVal, likeVal, likeVal, likeVal, likeVal, likeVal, likeVal);
    }

    const fromClause = `
      FROM tbl_rack_history h
      LEFT JOIN tbl_order o ON h.order_primary_id = o.id
      LEFT JOIN tbl_orderstatus os ON o.order_status = os.id
      LEFT JOIN tbl_customer c ON COALESCE(o.customer_id, h.customer_id) = c.id
      LEFT JOIN tbl_store st ON h.store_id = st.id
    `;

    const orderColIdx = parseInt(req.query.order?.[0]?.column, 10);
    const orderDir = String(req.query.order?.[0]?.dir || "desc").toLowerCase() === "asc" ? "ASC" : "DESC";
    const columnMap = {
      0: "h.rack_name",
      1: "h.order_code",
      2: "c.last_name",
      3: "h.assigned_at",
      4: "h.released_at",
      5: "h.release_reason",
    };
    const orderBySql = columnMap[orderColIdx]
      ? `${columnMap[orderColIdx]} ${orderDir}, h.id DESC`
      : "h.assigned_at DESC, h.id DESC";

    const [totalRows, filteredRows, dataRows] = await Promise.all([
      mySqlQury(`SELECT COUNT(*) AS cnt FROM tbl_rack_history h WHERE ${baseWhere.join(" AND ")}`, baseParams),
      mySqlQury(`SELECT COUNT(*) AS cnt ${fromClause} WHERE ${filterWhere.join(" AND ")}`, filterParams),
      mySqlQury(
        `SELECT
           h.id, h.store_id, h.rack_id, h.rack_name, h.order_primary_id, h.order_code,
           h.customer_id, h.assigned_at, h.released_at, h.release_reason, h.assigned_by, h.released_by,
           o.id AS existing_order_id, o.order_status, o.gross_total, o.balance_amount,
           COALESCE(os.status, '') AS current_order_status,
           COALESCE(st.name, '') AS store_name,
           c.name AS customer_name, c.first_name, c.last_name, c.number AS customer_phone
         ${fromClause}
         WHERE ${filterWhere.join(" AND ")}
         ORDER BY ${orderBySql}
         LIMIT ? OFFSET ?`,
        [...filterParams, length, start]
      ),
    ]);

    const recordsTotal = totalRows && totalRows[0] ? Number(totalRows[0].cnt) : 0;
    const recordsFiltered = filteredRows && filteredRows[0] ? Number(filteredRows[0].cnt) : 0;

    const formatted = (dataRows || []).map((row) => {
      const custDisplay =
        row.last_name && row.first_name
          ? `${row.last_name}, ${row.first_name}`
          : row.customer_name || "Unknown Customer";

      let matchType = "exact";
      if (expanded.neighborTokens.length > 0) {
        const isExact = expanded.exactTokens.some((t) => matchesRackNameToToken(row.rack_name, t));
        if (!isExact) {
          matchType = "neighbor";
        }
      }

      return {
        id: row.id,
        rack_id: row.rack_id,
        rack_name: row.rack_name,
        store_name: row.store_name || "",
        order_primary_id: row.order_primary_id,
        order_code: row.order_code,
        order_exists: Boolean(row.existing_order_id),
        customer_name: custDisplay,
        customer_phone: row.customer_phone || "",
        assigned_at: row.assigned_at,
        released_at: row.released_at,
        is_active: row.released_at === null,
        duration: formatOccupancyDuration(row.assigned_at, row.released_at),
        release_reason: row.release_reason || (row.released_at === null ? "active" : "released"),
        current_order_status: row.current_order_status || (row.existing_order_id ? "" : "Deleted"),
        match_type: matchType,
      };
    });

    return res.status(200).json({
      draw,
      recordsTotal,
      recordsFiltered,
      searched_racks: {
        exact: expanded.exactTokens,
        neighbors: expanded.neighborTokens,
        all: expanded.allTokens,
      },
      data: formatted,
    });
  } catch (error) {
    console.error("Error in GET /order/racks/history/data:", error);
    return res.status(500).json({
      draw: parseInt(req.query.draw, 10) || 1,
      recordsTotal: 0,
      recordsFiltered: 0,
      data: [],
      error: "Failed to load rack history.",
    });
  }
});

// <<<<<<<<<<<< Manual Invoice Dispatch: Email, SMS & WhatsApp (Open-WA + wa.me fallback) >>>>>>>>>>>>
router.post("/send-manual-invoice", auth, async (req, res) => {
  try {
    const { order_id, channel, recipient, update_customer, message, mode } = req.body;
    if (!order_id) {
      return res.status(400).json({ success: false, message: "Order ID is required." });
    }
    if (!channel || (channel !== "email" && channel !== "sms" && channel !== "whatsapp")) {
      return res.status(400).json({ success: false, message: "Valid channel ('email', 'sms', or 'whatsapp') is required." });
    }

    const cleanRecipient = String(recipient || "").trim();
    if (!cleanRecipient) {
      return res.status(400).json({
        success: false,
        message: channel === "email" ? "Recipient email address is required." : "Recipient phone number is required."
      });
    }

    const ordRows = await DataFind(`SELECT * FROM tbl_order WHERE id = '${order_id}' LIMIT 1`);
    if (!ordRows || ordRows.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found." });
    }
    const order = ordRows[0];

    const accessdata = await access(req.user);
    const isMaster = req.user.loginas == 0 || req.user.loginas == 1;
    if (!isMaster && accessdata?.topbardata?.store_ID && String(order.store_id) !== String(accessdata.topbardata.store_ID)) {
      return res.status(403).json({ success: false, message: "Unauthorized to dispatch invoices for other stores." });
    }

    // Optionally update customer's missing email or phone
    if (update_customer && order.customer_id && String(order.customer_id) !== "0") {
      const safeRecipient = cleanRecipient.replace(/'/g, "\\'");
      if (channel === "email") {
        await DataUpdate(
          "tbl_customer",
          `email = '${safeRecipient}'`,
          `id = '${order.customer_id}' AND (email IS NULL OR email = '' OR email = '0')`,
          req.hostname,
          req.protocol
        );
      } else if (channel === "sms" || channel === "whatsapp") {
        await DataUpdate(
          "tbl_customer",
          `number = '${safeRecipient}'`,
          `id = '${order.customer_id}' AND (number IS NULL OR number = '' OR number = '0')`,
          req.hostname,
          req.protocol
        );
      }
    }

    let extraResult = {};

    if (channel === "email" || channel === "sms") {
      const dispatchResult = await dispatchCustomerNotification({
        eventKey: "order_placed",
        storeId: order.store_id,
        customerId: order.customer_id,
        orderId: order.id,
        accessdata,
        forceEmail: channel === "email",
        forceSms: channel === "sms",
        overrideRecipient: cleanRecipient
      });

      if (dispatchResult && dispatchResult.error) {
        return res.status(400).json({ success: false, message: dispatchResult.error });
      }
    } else if (channel === "whatsapp") {
      let waText = (message !== undefined && message !== null && String(message).trim() !== "")
        ? String(message).trim()
        : "";

      if (!waText) {
        const [custRows, items, storeRows, masterRows] = await Promise.all([
          (order.customer_id && String(order.customer_id) !== "0")
            ? DataFind(`SELECT * FROM tbl_customer WHERE id = '${order.customer_id}' LIMIT 1`)
            : Promise.resolve([]),
          (order.service_list && String(order.service_list).trim() !== "0" && String(order.service_list).trim() !== "")
            ? DataFind(`SELECT * FROM tbl_cart_servicelist WHERE FIND_IN_SET(id, '${order.service_list}')`)
            : Promise.resolve([]),
          order.store_id
            ? DataFind(`SELECT * FROM tbl_store WHERE id = '${order.store_id}' LIMIT 1`)
            : Promise.resolve([]),
          DataFind(`SELECT * FROM tbl_master_shop LIMIT 1`)
        ]);
        waText = formatWhatsAppInvoiceMessage({
          order,
          items,
          customer: (custRows && custRows[0]) || null,
          store: (storeRows && storeRows[0]) || null,
          master: (masterRows && masterRows[0]) || null,
          rackNames: ""
        });
      }

      const openwaCfg = await resolveOpenWaConfig(order.store_id);
      const waNumber = formatWhatsAppNumber(cleanRecipient, openwaCfg.defaultCountryCode);
      const fallbackWaUrl = buildWhatsAppSendUrl(waNumber, waText);

      if (mode !== "wa_me_log") {
        const waRes = await sendOpenWaTextMessage({
          storeId: order.store_id,
          recipientPhone: cleanRecipient,
          text: waText
        });

        if (!waRes || !waRes.success) {
          const pref = await resolveCustomerCommunicationPreference(order.customer_id).catch(() => null);
          await recordCommunicationLog({
            storeId: order.store_id,
            orderId: order.id,
            orderCode: order.order_id,
            customerId: order.customer_id,
            customerName: order.customer_name || null,
            preferenceId: pref?.preferenceId || null,
            preferenceCode: pref?.preferenceCode || null,
            eventKey: "invoice_sent",
            channel: "whatsapp",
            dispatchMode: "manual",
            recipient: cleanRecipient,
            subject: `Invoice #${order.order_id}`,
            messagePreview: waText.slice(0, 500),
            status: "failed",
            provider: "open_wa",
            errorMessage: (waRes && waRes.message) || "Failed to send WhatsApp invoice via Open-WA.",
            triggeredBy: req.user ? (req.user.username || req.user.name || "pos_cashier") : "pos_cashier",
            sourcePage: "manual_modal",
          }).catch(() => null);

          return res.status(400).json({
            success: false,
            fallbackWaUrl,
            sessionNotReady: Boolean(waRes?.sessionNotReady),
            notConfigured: Boolean(waRes?.notConfigured),
            message: (waRes && waRes.message) || "Failed to send WhatsApp invoice via Open-WA."
          });
        }

        extraResult = {
          viaOpenWa: true,
          chatId: waRes.chatId,
          messageId: waRes.messageId || null,
          sessionName: waRes.sessionName || null
        };
      } else {
        extraResult = { viaOpenWa: false, fallbackWaUrl };
      }

      const pref = await resolveCustomerCommunicationPreference(order.customer_id).catch(() => null);
      await recordCommunicationLog({
        storeId: order.store_id,
        orderId: order.id,
        orderCode: order.order_id,
        customerId: order.customer_id,
        customerName: order.customer_name || null,
        preferenceId: pref?.preferenceId || null,
        preferenceCode: pref?.preferenceCode || null,
        eventKey: "invoice_sent",
        channel: "whatsapp",
        dispatchMode: "manual",
        recipient: cleanRecipient,
        subject: `Invoice #${order.order_id}`,
        messagePreview: waText.slice(0, 500),
        status: "sent",
        provider: extraResult.viaOpenWa ? "open_wa" : "wa_me",
        providerMessageId: extraResult.messageId || null,
        triggeredBy: req.user ? (req.user.username || req.user.name || "pos_cashier") : "pos_cashier",
        sourcePage: "manual_modal",
      }).catch(() => null);
    }

    // Log in notification table
    const now = new Date();
    const day = String(now.getDate()).padStart(2, "0");
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const fullDate = `${now.getFullYear()}-${month}-${day}`;
    const viaSuffix = channel === "whatsapp" ? (extraResult.viaOpenWa ? " (via Open-WA API)" : " (via wa.me link)") : "";

    await DataInsert(
      "tbl_notification",
      "invoice, date, sender, received, notification",
      `'${order.order_id}', '${fullDate}', '${accessdata?.topbardata?.id || req.user.id}', '${order.customer_id}', 'Invoice ${channel.toUpperCase()}${viaSuffix} manually dispatched to ${cleanRecipient.replace(/'/g, "\\'")}.'`,
      req.hostname,
      req.protocol
    );

    return res.status(200).json({
      success: true,
      ...extraResult,
      message: channel === "whatsapp"
        ? (extraResult.viaOpenWa
            ? `WhatsApp invoice sent via Open-WA to ${cleanRecipient}!`
            : `Invoice WhatsApp ready for ${cleanRecipient}!`)
        : `Invoice ${channel.toUpperCase()} sent successfully to ${cleanRecipient}!`
    });
  } catch (error) {
    console.error("Error in /order/send-manual-invoice:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Communication status & logs for a specific order
router.get("/communication-status/:orderId", auth, async (req, res) => {
  try {
    const orderId = req.params.orderId;
    if (!orderId) {
      return res.status(400).json({ success: false, message: "Order ID is required." });
    }

    const ordRows = await DataFind(`SELECT id, order_id, customer_id, store_id FROM tbl_order WHERE id = '${orderId}' OR order_id = '${orderId}' LIMIT 1`);
    if (!ordRows || ordRows.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found." });
    }
    const order = ordRows[0];

    const [preference, logs] = await Promise.all([
      resolveCustomerCommunicationPreference(order.customer_id).catch(() => null),
      getOrderCommunicationLogs(order.id).catch(() => []),
    ]);

    const sentChannels = {
      email: logs.some((l) => l.channel === "email" && l.status === "sent"),
      sms: logs.some((l) => l.channel === "sms" && l.status === "sent"),
      whatsapp: logs.some((l) => l.channel === "whatsapp" && l.status === "sent"),
    };

    return res.status(200).json({
      success: true,
      preference,
      logs,
      sentChannels,
    });
  } catch (error) {
    console.error("Error fetching order communication status:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// <<<<<<<<<<<< WhatsApp Invoice Payload Generator >>>>>>>>>>>>
router.get("/whatsapp-invoice-payload/:orderId", auth, async (req, res) => {
  try {
    const orderId = req.params.orderId;
    if (!orderId) {
      return res.status(400).json({ success: false, message: "Order ID is required." });
    }

    const ordRows = await DataFind(`SELECT * FROM tbl_order WHERE id = '${orderId}' LIMIT 1`);
    if (!ordRows || ordRows.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found." });
    }
    const order = ordRows[0];

    let customer = null;
    if (order.customer_id && String(order.customer_id) !== "0") {
      const custRows = await DataFind(`SELECT * FROM tbl_customer WHERE id = '${order.customer_id}' LIMIT 1`);
      if (custRows && custRows.length > 0) customer = custRows[0];
    }

    let items = [];
    if (order.service_list && String(order.service_list).trim() !== "0" && String(order.service_list).trim() !== "") {
      items = await DataFind(
        `SELECT * FROM tbl_cart_servicelist WHERE FIND_IN_SET(id, '${order.service_list}')`
      );
    }

    const storeRows = order.store_id
      ? await DataFind(`SELECT * FROM tbl_store WHERE id = '${order.store_id}' LIMIT 1`)
      : [];
    const store = storeRows && storeRows.length > 0 ? storeRows[0] : null;

    const masterRows = await DataFind(`SELECT * FROM tbl_master_shop LIMIT 1`);
    const master = masterRows && masterRows.length > 0 ? masterRows[0] : null;

    let rackNames = "";
    if (order.rack_ids && String(order.rack_ids).trim() !== "") {
      const cleanRacks = String(order.rack_ids)
        .split(",")
        .map((r) => parseInt(r.trim(), 10))
        .filter((n) => !isNaN(n) && n > 0);
      if (cleanRacks.length > 0) {
        const rackRows = await DataFind(
          `SELECT rack_name FROM tbl_racks WHERE id IN (${cleanRacks.join(",")}) AND delet_flage = 0`
        );
        if (rackRows && rackRows.length > 0) {
          rackNames = rackRows.map((r) => r.rack_name).join(", ");
        }
      }
    }

    const openwaCfg = await resolveOpenWaConfig(order.store_id, master);
    const waMessage = formatWhatsAppInvoiceMessage({ order, items, customer, store, master, rackNames });
    const rawPhone = customer?.number || "";
    const waNumber = formatWhatsAppNumber(rawPhone, openwaCfg.defaultCountryCode);
    const waUrl = buildWhatsAppSendUrl(waNumber, waMessage);

    return res.status(200).json({
      success: true,
      orderId: order.id,
      orderCode: order.order_id,
      customerName: customer ? formatCustomerName(customer) : "Unknown Customer",
      customerEmail: customer?.email || "",
      phone: rawPhone,
      waNumber,
      openWaConfigured: Boolean(openwaCfg && openwaCfg.isConfigured),
      message: waMessage,
      waUrl
    });
  } catch (error) {
    console.error("Error generating WhatsApp invoice payload:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// ==========================================
// CUSTOMER SELF-SERVICE PICK-UP REQUEST API
// ==========================================

async function loadModifiableCustomerPickupOrder(orderId, customerId) {
  await ensurePickupAddressSchema();
  const rows = await DataFind(
    `SELECT o.*, st.name AS store_name, st.mobile_number AS store_phone
     FROM tbl_order o
     LEFT JOIN tbl_store st ON o.store_id = st.id
     WHERE o.id = ?
     LIMIT 1`,
    [orderId]
  );

  if (!rows || rows.length === 0) {
    return { errorStatus: 404, errorMessage: "Pick-up request not found." };
  }

  const order = rows[0];
  if (String(order.customer_id) !== String(customerId)) {
    return { errorStatus: 403, errorMessage: "You are not authorized to modify this request." };
  }

  if (!OrderTypes.hasPickup(order.order_type)) {
    return {
      errorStatus: 400,
      errorMessage: "Only route pick-up requests can be edited or cancelled from the customer portal.",
    };
  }

  if (Number(order.order_status) !== ORDER_STATUS_SUBMITTED || String(order.is_picked_up || "0") === "1") {
    const storeContact = order.store_phone
      ? ` Please contact ${order.store_name || "the store"} at ${order.store_phone}.`
      : " Please contact the store for assistance.";
    const isAlreadyAccepted = Number(order.order_status) === ORDER_STATUS_ACCEPTED;
    return {
      errorStatus: 400,
      errorMessage:
        (isAlreadyAccepted
          ? "This pick-up request has already been accepted by the store and its date/time can no longer be changed online."
          : "This pick-up request can no longer be changed or cancelled because it is already accepted, picked up, or in processing.") +
        storeContact,
    };
  }

  return { order };
}

async function resolveAdminPickupRequestsScope(req) {
  const { id, roll, store, loginas } = req.user;
  if (Number(loginas) === 0) {
    return { authorized: false, status: 403, message: "Only Admin or Staff can manage pickup requests." };
  }
  const accessdata = await access(req.user);
  const { isStaff, staffStoreId } = await getStaffScope(id, loginas);

  const isMasterRole = accessdata?.logas === "master" || accessdata?.roll?.rollType === "master";
  const canReadPickupRequests = Boolean(
    isMasterRole ||
    (accessdata?.roll?.pickup_requests &&
      (accessdata.roll.pickup_requests.includes("read") || accessdata.roll.pickup_requests.includes("edit")))
  );
  const canAcceptPickupRequests = Boolean(
    isMasterRole ||
    (accessdata?.roll?.pickup_requests && accessdata.roll.pickup_requests.includes("edit"))
  );
  if (!canReadPickupRequests) {
    return { authorized: false, status: 403, message: "You are not authorized to access Pickup Requests." };
  }

  let login = "store";
  let scopedStoreId = null;

  if (isStaff && staffStoreId) {
    login = "store";
    scopedStoreId = String(staffStoreId);
  } else if (accessdata?.logas === "master") {
    const multiy = await DataFind("SELECT type FROM tbl_master_shop");
    if (multiy && multiy.length > 0 && multiy[0].type == 1) {
      login = "master";
    } else {
      login = "store";
      scopedStoreId = String(accessdata?.topbardata?.store_ID || store || "");
    }
  } else {
    login = "store";
    scopedStoreId = String(accessdata?.topbardata?.store_ID || store || "");
  }

  return {
    authorized: true,
    canAccept: canAcceptPickupRequests,
    accessdata,
    login,
    isStaff,
    staffStoreId,
    scopedStoreId,
    userId: id,
    roll,
  };
}

function parseAdminScheduleDateTime(dateStr, timeStr) {
  const cleanDate = String(dateStr || "").trim();
  const cleanTime = String(timeStr || "").trim();
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(cleanDate);
  const tm = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(cleanTime);
  if (!dm || !tm) return { valid: false, message: "Invalid pick-up date or time format." };

  const y = parseInt(dm[1], 10);
  const m = parseInt(dm[2], 10);
  const d = parseInt(dm[3], 10);
  const hh = parseInt(tm[1], 10);
  const min = parseInt(tm[2], 10);
  if (m < 1 || m > 12 || d < 1 || d > 31 || hh > 23 || min > 59) {
    return { valid: false, message: "Invalid pick-up date or time values." };
  }
  const dateObj = new Date(y, m - 1, d, hh, min, 0, 0);
  if (
    isNaN(dateObj.getTime()) ||
    dateObj.getFullYear() !== y ||
    dateObj.getMonth() !== m - 1 ||
    dateObj.getDate() !== d
  ) {
    return { valid: false, message: "Please provide a valid calendar date." };
  }
  const hhPad = String(hh).padStart(2, "0");
  const minPad = String(min).padStart(2, "0");
  return {
    valid: true,
    mysqlDateTime: `${cleanDate} ${hhPad}:${minPad}:00`,
    dateObj,
  };
}

async function recordPortalNotification(invoice, dateStr, senderId, receiverId, message) {
  try {
    await FullDataInsert(
      `INSERT INTO tbl_notification (invoice, date, sender, received, notification) VALUES (?, ?, ?, ?, ?)`,
      [
        truncateText(invoice, 45),
        truncateText(dateStr, 45),
        truncateText(senderId, 45),
        truncateText(receiverId, 45),
        truncateText(message, 250),
      ]
    );
  } catch (err) {
    console.warn("Non-fatal portal notification insert warning:", err.message);
  }
}

router.post("/customer/pickup-request", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
    }
    if (Number(req.user.loginas) !== 0) {
      return res.status(403).json({ success: false, message: "Only logged-in customers can submit pick-up requests." });
    }

    await ensurePickupAddressSchema();
    const { customer, store } = await resolveCustomerStoreContext(req.user.id, req.user.store);
    if (!customer || !store) {
      return res.status(404).json({ success: false, message: "Customer or assigned store record not found." });
    }

    const parsedDT = parseCustomerPickupDateTime(req.body.pickup_date, req.body.pickup_time);
    if (!parsedDT.valid) {
      return res.status(400).json({ success: false, message: parsedDT.message });
    }

    const orderType = normalizeCustomerOrderType(req.body.order_type);
    const rawAddress = truncateText(req.body.pickup_address, 255);
    const pickupAddress = rawAddress || truncateText(formatCustomerProfileAddress(customer), 255);
    if (!pickupAddress) {
      return res.status(400).json({ success: false, message: "Please provide a pick-up address." });
    }

    const note = truncateText(req.body.note, 255);
    const orderCode = await idfororder(store.id);
    const readySchedule = await getEffectiveReadySchedule(store.id);
    const readyResult = calculateReadyDateTime(parsedDT.dateObj, readySchedule);
    const readyTimestamp = readyResult.combinedTimestamp;
    const taxRate = parseFloat(store.tax_percent || 0) || 0;
    const todayDateStr = extractLocalDateIso(new Date());

    if (!customer || !(Number(customer.id) > 0)) {
      return res.status(400).json({ success: false, message: "A valid registered customer is required to create an order." });
    }

    const insertResult = await FullDataInsert(
      `INSERT INTO tbl_order (
        order_id, order_type, order_date, ready_date, delivery_date, pickup_date, pickup_address,
        order_status, service_list, customer_id, store_id, created_by,
        addon_data, addon_price, sub_total, tax, coupon_id, coupon_discount, extra_discount,
        gross_total, paid_amount, balance_amount, payment_data, tax_amount, note,
        master_comission, commission_status, reference_number, is_picked_up, is_delivered
      ) VALUES (?, ?, NOW(), ?, ?, ?, ?, ?, '', ?, ?, ?, '0', 0, 0, ?, '0', 0, 0, 0, 0, 0, '0', 0, ?, 0, '1', '', '0', '0')`,
      [
        orderCode,
        orderType,
        readyTimestamp,
        readyTimestamp,
        parsedDT.mysqlDateTime,
        pickupAddress,
        ORDER_STATUS_SUBMITTED,
        String(customer.id),
        String(store.id),
        `0,${customer.id}`,
        taxRate,
        note,
      ]
    );

    if (insertResult === -1 || !insertResult || !insertResult.insertId) {
      return res.status(500).json({ success: false, message: "Failed to save pick-up request. Please try again." });
    }

    const insertedOrderId = insertResult.insertId;
    const custName = formatCustomerName(customer);
    const humanPickup = formatHumanDateTime(parsedDT.dateObj);
    const storeNotifMsg = `New Pick-up Request #${orderCode} (${orderType}) submitted by ${custName} — Pick-up: ${humanPickup}`;
    const custNotifMsg = `Your pick-up request #${orderCode} for ${humanPickup} has been submitted and is awaiting store acceptance.`;

    await recordPortalNotification(orderCode, todayDateStr, customer.id, store.id, storeNotifMsg);
    await recordPortalNotification(orderCode, todayDateStr, store.id, customer.id, custNotifMsg);

    broadcastCalendarChange({
      action: "order_created",
      order_id: insertedOrderId,
      order_code: orderCode,
      store_id: store.id,
      is_route_order_alert: true,
      is_pickup_request_submitted: true,
      target_url: "/order/pickup-requests",
      order_type: orderType,
      placed_by_role: "Customer",
      placed_by_name: custName,
      customer_name: custName,
      schedule_summary: `Pick-up: ${humanPickup} (Submitted)`,
      notification_text: storeNotifMsg,
      date: todayDateStr,
    });

    dispatchCustomerNotification({
      eventKey: "route_pickup_scheduled",
      storeId: store.id,
      customerId: customer.id,
      orderId: insertedOrderId,
    }).catch((e) => console.error("Customer portal pickup notification error:", e.message));

    notifyStoreOfNewPickupRequest({
      storeId: store.id,
      storeObj: store,
      customer,
      orderId: insertedOrderId,
      orderCode,
      orderType,
      pickupDate: parsedDT.dateObj,
      readyDate: readyTimestamp,
      pickupAddress,
      note,
    }).catch((e) => console.error("Store pickup request alert dispatch error:", e.message));

    return res.status(200).json({
      success: true,
      message: `Pick-up request #${orderCode} submitted for ${humanPickup}.`,
      orderId: insertedOrderId,
      orderCode,
    });
  } catch (error) {
    console.error("Error in POST /order/customer/pickup-request:", error);
    return res.status(500).json({ success: false, message: "Server error submitting pick-up request." });
  }
});

router.post("/customer/pickup-request/:id/update", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
    }
    if (Number(req.user.loginas) !== 0) {
      return res.status(403).json({ success: false, message: "Only logged-in customers can update pick-up requests." });
    }

    const orderId = parseInt(req.params.id, 10);
    if (!orderId) {
      return res.status(400).json({ success: false, message: "Invalid request ID." });
    }

    const check = await loadModifiableCustomerPickupOrder(orderId, req.user.id);
    if (check.errorStatus) {
      return res.status(check.errorStatus).json({ success: false, message: check.errorMessage });
    }
    const existing = check.order;

    const parsedDT = parseCustomerPickupDateTime(req.body.pickup_date, req.body.pickup_time);
    if (!parsedDT.valid) {
      return res.status(400).json({ success: false, message: parsedDT.message });
    }

    const orderType = normalizeCustomerOrderType(req.body.order_type || existing.order_type);
    const { customer } = await resolveCustomerStoreContext(req.user.id, existing.store_id);
    const rawAddress = truncateText(req.body.pickup_address, 255);
    const pickupAddress =
      rawAddress ||
      truncateText(existing.pickup_address, 255) ||
      truncateText(formatCustomerProfileAddress(customer), 255);
    if (!pickupAddress) {
      return res.status(400).json({ success: false, message: "Please provide a pick-up address." });
    }

    const note = req.body.note !== undefined ? truncateText(req.body.note, 255) : truncateText(existing.note, 255);
    const readySchedule = await getEffectiveReadySchedule(existing.store_id);
    const readyResult = calculateReadyDateTime(parsedDT.dateObj, readySchedule);
    const readyTimestamp = readyResult.combinedTimestamp;

    const updateRes = await FullDataInsert(
      `UPDATE tbl_order
       SET order_type = ?, pickup_date = ?, pickup_address = ?, ready_date = ?, delivery_date = ?, note = ?
       WHERE id = ? AND customer_id = ?`,
      [
        orderType,
        parsedDT.mysqlDateTime,
        pickupAddress,
        readyTimestamp,
        readyTimestamp,
        note,
        orderId,
        String(req.user.id),
      ]
    );

    if (updateRes === -1) {
      return res.status(500).json({ success: false, message: "Failed to update pick-up request." });
    }

    const todayDateStr = extractLocalDateIso(new Date());
    const humanPickup = formatHumanDateTime(parsedDT.dateObj);
    const custName = formatCustomerName(customer);
    const storeNotifMsg = `Customer (${custName}) updated Pick-up Request #${existing.order_id} to ${humanPickup}`;

    await recordPortalNotification(existing.order_id, todayDateStr, req.user.id, existing.store_id, storeNotifMsg);
    await recordPortalNotification(
      existing.order_id,
      todayDateStr,
      existing.store_id,
      req.user.id,
      `Your pick-up request #${existing.order_id} was rescheduled to ${humanPickup}.`
    );

    broadcastCalendarChange({
      action: "order_updated",
      order_id: existing.id,
      order_code: existing.order_id,
      store_id: existing.store_id,
    });

    dispatchCustomerNotification({
      eventKey: "schedule_rescheduled",
      storeId: existing.store_id,
      customerId: existing.customer_id,
      orderId: existing.id,
    }).catch((e) => console.error("Customer portal reschedule notification error:", e.message));

    return res.status(200).json({
      success: true,
      message: `Pick-up request #${existing.order_id} updated to ${humanPickup}.`,
    });
  } catch (error) {
    console.error("Error in POST /order/customer/pickup-request/:id/update:", error);
    return res.status(500).json({ success: false, message: "Server error updating pick-up request." });
  }
});

router.post("/customer/pickup-request/:id/cancel", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
    }
    if (Number(req.user.loginas) !== 0) {
      return res.status(403).json({ success: false, message: "Only logged-in customers can cancel pick-up requests." });
    }

    const orderId = parseInt(req.params.id, 10);
    if (!orderId) {
      return res.status(400).json({ success: false, message: "Invalid request ID." });
    }

    const check = await loadModifiableCustomerPickupOrder(orderId, req.user.id);
    if (check.errorStatus) {
      return res.status(check.errorStatus).json({ success: false, message: check.errorMessage });
    }
    const existing = check.order;

    const cancelReason = truncateText(req.body.reason || "Cancelled by customer", 200) || "Cancelled by customer";
    const auditTag = `[CANCELLED BY CUSTOMER: ${cancelReason}]`;
    const combinedNote = truncateText(
      existing.note ? `${existing.note} | ${auditTag}` : auditTag,
      255
    );

    const cancelRes = await FullDataInsert(
      `UPDATE tbl_order
       SET order_status = 6,
           commission_status = '0',
           void_reason = ?,
           voided_by = ?,
           note = ?,
           stutus_change_date = CURRENT_TIMESTAMP
       WHERE id = ? AND customer_id = ?`,
      [cancelReason, `customer,${req.user.id}`, combinedNote, orderId, String(req.user.id)]
    );

    if (cancelRes === -1) {
      return res.status(500).json({ success: false, message: "Failed to cancel pick-up request." });
    }

    const todayDateStr = extractLocalDateIso(new Date());
    const { customer } = await resolveCustomerStoreContext(req.user.id, existing.store_id);
    const custName = formatCustomerName(customer);
    const storeNotifMsg = `Pick-up Request #${existing.order_id} cancelled by customer (${custName}). Reason: ${cancelReason}`;

    await recordPortalNotification(existing.order_id, todayDateStr, req.user.id, existing.store_id, storeNotifMsg);
    await recordPortalNotification(
      existing.order_id,
      todayDateStr,
      existing.store_id,
      req.user.id,
      `Your pick-up request #${existing.order_id} has been cancelled.`
    );

    broadcastCalendarChange({
      action: "order_updated",
      order_id: existing.id,
      order_code: existing.order_id,
      store_id: existing.store_id,
    });

    dispatchCustomerNotification({
      eventKey: "order_cancelled",
      storeId: existing.store_id,
      customerId: existing.customer_id,
      orderId: existing.id,
      extraData: { cancelReason },
    }).catch((e) => console.error("Customer portal cancel notification error:", e.message));

    return res.status(200).json({
      success: true,
      message: `Pick-up request #${existing.order_id} has been cancelled.`,
    });
  } catch (error) {
    console.error("Error in POST /order/customer/pickup-request/:id/cancel:", error);
    return res.status(500).json({ success: false, message: "Server error cancelling pick-up request." });
  }
});

// ==========================================
// ADMIN / STAFF PICKUP REQUESTS MANAGEMENT
// ==========================================

router.get("/pickup-requests", auth, async (req, res) => {
  try {
    await ensurePickupAddressSchema();
    const scope = await resolveAdminPickupRequestsScope(req);
    if (!scope.authorized) {
      req.flash("error", scope.message || "You Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }

    const storeList = await DataFind(
      "SELECT id, name FROM tbl_store WHERE status=1 AND delete_flage=0 ORDER BY name ASC"
    );

    const storeFilterSql =
      scope.login !== "master" && scope.scopedStoreId
        ? ` AND store_id = '${String(scope.scopedStoreId).replace(/'/g, "\\'")}'`
        : "";
    const cntRows = await DataFind(
      `SELECT COUNT(*) AS cnt FROM tbl_order WHERE order_status = ${ORDER_STATUS_SUBMITTED}${storeFilterSql}`
    );
    const pendingCount = cntRows && cntRows[0] ? Number(cntRows[0].cnt || 0) : 0;

    return res.render("pickup_requests", {
      login: scope.login,
      isStaff: scope.isStaff,
      staffStoreId: scope.staffStoreId,
      scopedStoreId: scope.scopedStoreId,
      storeList: storeList || [],
      pendingCount,
      accessdata: scope.accessdata,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("GET /order/pickup-requests error:", error);
    req.flash("error", "Error loading Pickup Requests");
    return res.redirect(req.get("Referrer") || "/");
  }
});

router.get("/pickup-requests/data", auth, async (req, res) => {
  try {
    await ensurePickupAddressSchema();
    const scope = await resolveAdminPickupRequestsScope(req);
    if (!scope.authorized) {
      return res.status(403).json({ draw: parseInt(req.query.draw, 10) || 1, recordsTotal: 0, recordsFiltered: 0, data: [], error: scope.message });
    }

    const baseWhere = [`tbl_order.order_status = ${ORDER_STATUS_SUBMITTED}`];
    if (scope.login !== "master" && scope.scopedStoreId) {
      const cleanStore = String(scope.scopedStoreId).replace(/'/g, "\\'");
      baseWhere.push(`tbl_order.store_id = '${cleanStore}'`);
    }

    const filterWhere = [];
    const storeParam = req.query.store_filter || req.query.store_id;
    if (
      storeParam &&
      scope.login === "master" &&
      !["all", "ALL", "", "0"].includes(String(storeParam).trim())
    ) {
      const cleanStoreParam = String(storeParam).trim().replace(/'/g, "\\'");
      filterWhere.push(`tbl_order.store_id = '${cleanStoreParam}'`);
    }

    const orderTypeParam = req.query.order_type;
    if (orderTypeParam && !["all", "ALL", "", "0"].includes(String(orderTypeParam).trim())) {
      const cleanOrderType = String(orderTypeParam).trim().replace(/'/g, "\\'");
      filterWhere.push(`tbl_order.order_type = '${cleanOrderType}'`);
    }

    if (req.query.start_date) {
      const cleanStart = String(req.query.start_date).trim().replace(/'/g, "\\'");
      filterWhere.push(`DATE(tbl_order.pickup_date) >= '${cleanStart}'`);
    }
    if (req.query.end_date) {
      const cleanEnd = String(req.query.end_date).trim().replace(/'/g, "\\'");
      filterWhere.push(`DATE(tbl_order.pickup_date) <= '${cleanEnd}'`);
    }

    const result = await paginateDataTable(req, {
      select: `
        tbl_order.id,
        tbl_order.order_id,
        tbl_order.order_type,
        tbl_order.order_date,
        tbl_order.pickup_date,
        tbl_order.pickup_address,
        tbl_order.ready_date,
        tbl_order.delivery_date,
        tbl_order.note,
        tbl_order.store_id,
        tbl_order.customer_id,
        tbl_order.order_status,
        COALESCE(tbl_customer.name, '') AS customer_name,
        COALESCE(tbl_customer.first_name, '') AS first_name,
        COALESCE(tbl_customer.last_name, '') AS last_name,
        COALESCE(tbl_customer.number, '') AS customer_number,
        COALESCE(tbl_customer.email, '') AS customer_email,
        COALESCE(tbl_customer.address, '') AS customer_address,
        COALESCE(tbl_customer.city, '') AS customer_city,
        COALESCE(tbl_customer.state, '') AS customer_state,
        COALESCE(tbl_customer.zipcode, '') AS customer_zipcode,
        COALESCE(tbl_store.name, '') AS storeName,
        COALESCE(tbl_orderstatus.status, 'Submitted') AS orderStatusName
      `,
      from: `
        tbl_order
        LEFT JOIN tbl_orderstatus ON tbl_order.order_status = tbl_orderstatus.id
        LEFT JOIN tbl_customer ON tbl_order.customer_id = tbl_customer.id
        LEFT JOIN tbl_store ON tbl_order.store_id = tbl_store.id
      `,
      searchColumns: [
        "tbl_order.order_id",
        "tbl_customer.name",
        "tbl_customer.first_name",
        "tbl_customer.last_name",
        "tbl_customer.number",
        "tbl_customer.email",
        "tbl_order.pickup_address",
        "tbl_store.name",
        "tbl_order.note",
      ],
      baseWhere,
      filterWhere,
      defaultOrder: "tbl_order.id DESC",
      columnMap: {
        0: "tbl_order.id",
        1: "tbl_customer.last_name",
        2: "tbl_order.order_type",
        3: "tbl_order.pickup_date",
        4: "tbl_order.pickup_address",
        5: "tbl_store.name",
      },
      postProcess: async (rows) => {
        return (rows || []).map((r) => {
          const customerDisplayName = formatCustomerName({
            first_name: r.first_name,
            last_name: r.last_name,
            name: r.customer_name,
          });
          const profileAddr = formatCustomerProfileAddress({
            address: r.customer_address,
            city: r.customer_city,
            state: r.customer_state,
            zipcode: r.customer_zipcode,
          });
          const effectiveAddress =
            (r.pickup_address && String(r.pickup_address).trim()) || profileAddr || "No address provided";
          const formattedOrderDate = formatHumanDateTime(r.order_date);
          const formattedPickupDateTime = formatHumanDateTime(r.pickup_date);
          const formattedReadyDateTime = formatHumanDateTime(r.ready_date || r.delivery_date);

          return {
            ...r,
            customerDisplayName,
            effectiveAddress,
            orderTypeDisplay: OrderTypes.formatDisplay(r.order_type || OrderTypes.CANONICAL.PICKUP_DELIVERY),
            pickupDateIso: extractLocalDateIso(r.pickup_date),
            pickupTimeIso: extractLocalTimeIso(r.pickup_date) || "10:00",
            formattedOrderDate,
            formattedPickupDateTime,
            formattedReadyDateTime,
            isMaster: scope.login === "master",
            canAccept: Boolean(scope.canAccept),
          };
        });
      },
    });

    return res.status(200).json(result);
  } catch (error) {
    console.error("GET /order/pickup-requests/data error:", error);
    return res.status(500).json({ error: error.message, data: [] });
  }
});

router.get("/pickup-requests/store-schedules/:storeId", auth, async (req, res) => {
  try {
    const scope = await resolveAdminPickupRequestsScope(req);
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({
        success: false,
        message: scope.message || "You are not authorized to view pick-up schedules.",
      });
    }

    const storeId = parseInt(req.params.storeId, 10) || 0;
    if (storeId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid store ID." });
    }

    if (
      scope.login !== "master" &&
      scope.scopedStoreId &&
      Number(storeId) !== Number(scope.scopedStoreId)
    ) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to view schedules for another store.",
      });
    }

    const [activeSlots, readySchedule] = await Promise.all([
      getStorePickupSettings(storeId, false),
      getEffectiveReadySchedule(storeId),
    ]);

    const now = new Date();
    const enrichedSchedules = (activeSlots || [])
      .map((slot) => {
        const upcoming = calculateNextPickupOccurrence(slot, now, 0);
        const nextWeek = calculateNextPickupOccurrence(slot, now, 1);
        if (!upcoming || !nextWeek) return null;

        const upcomingReady = calculateReadyDateTime(upcoming.dateObj, readySchedule);
        const nextWeekReady = calculateReadyDateTime(nextWeek.dateObj, readySchedule);

        return {
          id: Number(slot.id),
          store_id: Number(slot.store_id),
          day_of_week: Number(slot.day_of_week),
          day_name: slot.day_name,
          start_time: slot.start_time,
          end_time: slot.end_time,
          start_time_label: slot.start_time_label,
          end_time_label: slot.end_time_label,
          window_label: slot.window_label,
          upcoming: {
            isoDate: upcoming.isoDate,
            dayName: upcoming.dayName,
            humanDate: upcoming.humanDate,
            fullDateLabel: upcoming.fullDateLabel,
            shortDateBadge: upcoming.shortDateBadge,
            startTime: upcoming.startTime,
            endTime: upcoming.endTime,
            windowLabel: upcoming.windowLabel,
            displayWithWindow: upcoming.displayWithWindow,
            isToday: upcoming.isToday,
            daysAhead: upcoming.daysAhead,
            readyDateFormatted: upcomingReady.formatted,
            readyDateIso: upcomingReady.readyDate,
          },
          nextWeek: {
            isoDate: nextWeek.isoDate,
            dayName: nextWeek.dayName,
            humanDate: nextWeek.humanDate,
            fullDateLabel: nextWeek.fullDateLabel,
            shortDateBadge: nextWeek.shortDateBadge,
            startTime: nextWeek.startTime,
            endTime: nextWeek.endTime,
            windowLabel: nextWeek.windowLabel,
            displayWithWindow: nextWeek.displayWithWindow,
            isToday: false,
            daysAhead: nextWeek.daysAhead,
            readyDateFormatted: nextWeekReady.formatted,
            readyDateIso: nextWeekReady.readyDate,
          },
        };
      })
      .filter(Boolean)
      .sort(
        (a, b) =>
          a.upcoming.daysAhead - b.upcoming.daysAhead ||
          String(a.start_time).localeCompare(String(b.start_time)) ||
          String(a.end_time).localeCompare(String(b.end_time))
      );

    const canManagePickupSettings = Boolean(
      scope.login === "master" ||
        (scope.accessdata &&
          scope.accessdata.roll &&
          scope.accessdata.roll.pickup_settings &&
          String(scope.accessdata.roll.pickup_settings).includes("read"))
    );

    const dayGroupMap = new Map();
    for (const item of enrichedSchedules) {
      const dow = Number(item.day_of_week);
      if (!dayGroupMap.has(dow)) {
        dayGroupMap.set(dow, {
          day_of_week: dow,
          day_sort: dow === 0 ? 7 : dow,
          day_name: item.day_name,
          earliest_days_ahead: item.upcoming.daysAhead,
          upcoming_badge: item.upcoming.shortDateBadge,
          upcoming_iso_date: item.upcoming.isoDate,
          is_today: Boolean(item.upcoming.isToday),
          slot_count: 0,
          slots: [],
        });
      }
      const grp = dayGroupMap.get(dow);
      grp.slots.push(item);
      grp.slot_count += 1;
      if (item.upcoming.daysAhead < grp.earliest_days_ahead) {
        grp.earliest_days_ahead = item.upcoming.daysAhead;
        grp.upcoming_badge = item.upcoming.shortDateBadge;
        grp.upcoming_iso_date = item.upcoming.isoDate;
        grp.is_today = Boolean(item.upcoming.isToday);
      }
    }

    const scheduleDays = Array.from(dayGroupMap.values())
      .map((grp) => {
        grp.slots.sort(
          (a, b) =>
            String(a.start_time).localeCompare(String(b.start_time)) ||
            String(a.end_time).localeCompare(String(b.end_time)) ||
            Number(a.id) - Number(b.id)
        );
        return grp;
      })
      .sort(
        (a, b) =>
          a.earliest_days_ahead - b.earliest_days_ahead ||
          a.day_sort - b.day_sort
      );

    return res.status(200).json({
      success: true,
      storeId,
      schedules: enrichedSchedules,
      scheduleDays,
      readySchedule,
      canManagePickupSettings,
    });
  } catch (error) {
    console.error("GET /order/pickup-requests/store-schedules/:storeId error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load store pick-up schedules.",
      schedules: [],
    });
  }
});

// Admin / Staff: Live Zip-Code Driver Auto-Match Preview for Accept Pick-up Request modal
router.get("/pickup-requests/:id/driver-preview", auth, async (req, res) => {
  try {
    await ensurePickupAddressSchema();
    await ensureDeliveryAssignmentSchema();
    const scope = await resolveAdminPickupRequestsScope(req);
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({
        success: false,
        message: scope.message || "You are not authorized to preview pick-up drivers.",
      });
    }

    const orderId = parseInt(req.params.id, 10) || 0;
    if (orderId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid pickup request ID." });
    }

    const rows = await mySqlQury(
      `SELECT o.id, o.order_id, o.store_id, o.customer_id, o.pickup_date, o.pickup_address, o.pickup_man_id,
              COALESCE(c.zipcode, '') AS customer_zipcode,
              COALESCE(c.address, '') AS customer_address,
              COALESCE(c.city, '') AS customer_city,
              COALESCE(c.state, '') AS customer_state
       FROM tbl_order o
       LEFT JOIN tbl_customer c ON o.customer_id = c.id
       WHERE o.id = ?
       LIMIT 1`,
      [orderId]
    );
    if (!rows || rows.length === 0) {
      return res.status(404).json({ success: false, message: "Pickup request not found." });
    }
    const r = rows[0];
    if (scope.login !== "master" && scope.scopedStoreId && String(r.store_id) !== String(scope.scopedStoreId)) {
      return res.status(403).json({ success: false, message: "Access denied for another store." });
    }

    const overrideAddress =
      req.query.address !== undefined && String(req.query.address).trim() !== ""
        ? String(req.query.address).trim()
        : String(r.pickup_address || "").trim();
    const resolvedZip = extractZipCodeFromAddress(overrideAddress, r.customer_zipcode || "");
    const targetDateIso =
      req.query.pickup_date && /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.pickup_date).trim())
        ? String(req.query.pickup_date).trim()
        : extractLocalDateIso(r.pickup_date);

    const isMasterCrossStore = scope.login === "master";
    const [autoMatch, driverGroups, otherStoreDrivers, storeZipRows] = await Promise.all([
      findBestDriverByZip({
        storeId: Number(r.store_id),
        zipcode: resolvedZip,
        targetDateIso,
        leg: "pickup",
      }),
      getStoreDriversWithMatchMeta({
        storeId: Number(r.store_id),
        customerZip: resolvedZip,
        targetDateIso,
      }),
      isMasterCrossStore
        ? loadActiveOtherStoreDriversWithLoad({
            excludeStoreId: Number(r.store_id),
            customerZip: resolvedZip,
            targetDateIso,
          })
        : Promise.resolve([]),
      mySqlQury(
        "SELECT id, name, zipcode, service_zipcodes FROM tbl_store WHERE id = ? LIMIT 1",
        [Number(r.store_id)]
      ),
    ]);

    const storeZipRow = (storeZipRows && storeZipRows[0]) || null;
    const storeZipCoverage = evaluateStoreServiceZip(storeZipRow, resolvedZip);

    const canAddDriver = Boolean(
      scope.login === "master" ||
        scope.accessdata?.logas === "master" ||
        (scope.accessdata?.roll?.delivery_men && scope.accessdata.roll.delivery_men.includes("write"))
    );
    const totalAvailableDrivers =
      (driverGroups.zipMatches ? driverGroups.zipMatches.length : 0) +
      (driverGroups.otherDrivers ? driverGroups.otherDrivers.length : 0) +
      (otherStoreDrivers ? otherStoreDrivers.length : 0);

    return res.status(200).json({
      success: true,
      resolvedZip,
      storeZipCoverage,
      currentAssignedDriverId: r.pickup_man_id ? Number(r.pickup_man_id) : null,
      canAddDriver,
      totalAvailableDrivers,
      autoMatch: {
        matched: Boolean(autoMatch.matched),
        matchType: autoMatch.matchType || null,
        matchedZipcode: autoMatch.matchedZipcode || resolvedZip || null,
        reason: autoMatch.reason || null,
        driver: autoMatch.driver
          ? {
              id: autoMatch.driver.id,
              full_name: autoMatch.driver.full_name,
              mobile_number: autoMatch.driver.mobile_number,
              vehicle_type: autoMatch.driver.vehicle_type,
              vehicle_number: autoMatch.driver.vehicle_number,
              zipcode: autoMatch.driver.zipcode,
              availability_status: autoMatch.driver.availability_status,
              availabilityMeta: autoMatch.driver.availabilityMeta,
              openPickupCount: autoMatch.driver.openPickupCount,
              datePickupCount: autoMatch.driver.datePickupCount,
              openDeliveryCount: autoMatch.driver.openDeliveryCount,
              openTotalCount: autoMatch.driver.openTotalCount,
            }
          : null,
      },
      zipMatches: driverGroups.zipMatches,
      otherDrivers: driverGroups.otherDrivers,
      otherStoreDrivers: otherStoreDrivers || [],
    });
  } catch (error) {
    console.error("GET /order/pickup-requests/:id/driver-preview error:", error);
    return res.status(500).json({ success: false, message: "Failed to preview pick-up driver match." });
  }
});

router.post("/pickup-requests/:id/accept", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
    }
    await ensurePickupAddressSchema();
    await ensureDeliveryAssignmentSchema();
    const scope = await resolveAdminPickupRequestsScope(req);
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }
    if (!scope.canAccept) {
      return res.status(403).json({ success: false, message: "You do not have permission to accept pickup requests." });
    }

    const orderId = parseInt(req.params.id, 10);
    if (!orderId) {
      return res.status(400).json({ success: false, message: "Invalid pickup request ID." });
    }

    const ordRows = await DataFind("SELECT * FROM tbl_order WHERE id = ? LIMIT 1", [orderId]);
    if (!ordRows || ordRows.length === 0) {
      return res.status(404).json({ success: false, message: "Pickup request not found." });
    }
    const order = ordRows[0];

    if (scope.login !== "master" && scope.scopedStoreId && String(order.store_id) !== String(scope.scopedStoreId)) {
      return res.status(403).json({ success: false, message: "You are not authorized to accept requests for another store." });
    }

    if (Number(order.order_status) !== ORDER_STATUS_SUBMITTED) {
      const msg = Number(order.order_status) === ORDER_STATUS_ACCEPTED
        ? `Pickup request #${order.order_id} has already been accepted.`
        : `Pickup request #${order.order_id} cannot be accepted in its current status.`;
      return res.status(400).json({ success: false, message: msg });
    }

    let finalPickupDateTime = order.pickup_date;
    let finalPickupSettingId = null;
    let finalPickupTimeWindow = null;
    let finalReadyDateTime = order.ready_date || order.delivery_date;
    let finalDeliveryDateTime = order.delivery_date || order.ready_date;
    let humanPickupStr = formatPickupDateWithWindow(order.pickup_date, order.pickup_time_window);

    const rawSettingId = req.body.pickup_setting_id;
    if (Array.isArray(rawSettingId)) {
      return res.status(400).json({
        success: false,
        message: "Please select only one pick-up day and time slot.",
      });
    }
    const rawSettingStr =
      rawSettingId !== undefined && rawSettingId !== null ? String(rawSettingId).trim() : "";
    if (rawSettingStr.includes(",")) {
      return res.status(400).json({
        success: false,
        message: "Please select only one pick-up day and time slot.",
      });
    }
    const hasSettingId = rawSettingStr !== "";
    const reqDate = req.body.pickup_date !== undefined ? String(req.body.pickup_date).trim() : "";
    const reqTime = req.body.pickup_time !== undefined ? String(req.body.pickup_time).trim() : "";

    if (hasSettingId) {
      const parsedSettingId = parseInt(rawSettingStr, 10);
      if (isNaN(parsedSettingId) || parsedSettingId <= 0 || String(parsedSettingId) !== rawSettingStr) {
        return res.status(400).json({ success: false, message: "Invalid pick-up schedule selected." });
      }

      const slotRows = await mySqlQury(
        "SELECT * FROM tbl_pickup_settings WHERE id = ? AND store_id = ? AND status = 1 LIMIT 1",
        [parsedSettingId, Number(order.store_id)]
      );
      if (!slotRows || slotRows.length === 0) {
        return res.status(400).json({
          success: false,
          message: "Selected pick-up schedule is inactive or does not belong to this store.",
        });
      }

      const slot = slotRows[0];
      finalPickupSettingId = Number(slot.id);
      finalPickupTimeWindow = `${formatTime12h(slot.start_time)} – ${formatTime12h(slot.end_time)}`;

      let confirmedDateObj = null;
      if (reqDate) {
        const parsed = parseAdminScheduleDateTime(reqDate, slot.start_time);
        if (!parsed.valid) {
          return res.status(400).json({ success: false, message: parsed.message });
        }
        if (parsed.dateObj.getDay() !== Number(slot.day_of_week)) {
          return res.status(400).json({
            success: false,
            message: `Selected date (${reqDate}) does not match the ${slot.day_name} pick-up schedule.`,
          });
        }
        const todayIso = extractLocalDateIso(new Date());
        if (reqDate < todayIso) {
          return res.status(400).json({
            success: false,
            message: "Confirmed pick-up date cannot be in the past.",
          });
        }
        finalPickupDateTime = parsed.mysqlDateTime;
        confirmedDateObj = parsed.dateObj;
      } else {
        const weekOffset = Math.max(0, Math.min(4, parseInt(req.body.week_offset, 10) || 0));
        const calc = calculateNextPickupOccurrence(slot, new Date(), weekOffset);
        if (!calc) {
          return res.status(400).json({
            success: false,
            message: "Unable to calculate date for the selected pick-up schedule.",
          });
        }
        finalPickupDateTime = calc.mysqlDateTime;
        confirmedDateObj = calc.dateObj;
      }

      humanPickupStr = formatPickupDateWithWindow(confirmedDateObj, finalPickupTimeWindow);

      const readySchedule = await getEffectiveReadySchedule(order.store_id);
      const readyResult = calculateReadyDateTime(confirmedDateObj, readySchedule);
      finalReadyDateTime = readyResult.combinedTimestamp;
      finalDeliveryDateTime = readyResult.combinedTimestamp;
    } else if (reqDate && reqTime) {
      const parsed = parseAdminScheduleDateTime(reqDate, reqTime);
      if (!parsed.valid) {
        return res.status(400).json({ success: false, message: parsed.message });
      }
      finalPickupDateTime = parsed.mysqlDateTime;
      finalPickupTimeWindow = formatTime12h(reqTime.slice(0, 5));
      humanPickupStr = formatHumanDateTime(parsed.dateObj);

      const readySchedule = await getEffectiveReadySchedule(order.store_id);
      const readyResult = calculateReadyDateTime(parsed.dateObj, readySchedule);
      finalReadyDateTime = readyResult.combinedTimestamp;
      finalDeliveryDateTime = readyResult.combinedTimestamp;
    }

    const updatedNote =
      req.body.note !== undefined ? truncateText(req.body.note, 255) : truncateText(order.note, 255);
    const staffName = scope.accessdata?.topbardata?.name || "Staff";
    const senderActorId = scope.accessdata?.topbardata?.id || scope.userId;

    // Pre-fetch customer so we have customer.zipcode ready for zip-code auto-matching inside transaction
    const preCustRows =
      order.customer_id && String(order.customer_id) !== "0"
        ? await DataFind("SELECT * FROM tbl_customer WHERE id = ? LIMIT 1", [order.customer_id])
        : [];
    const preCustomer = (preCustRows && preCustRows[0]) || null;
    const effectivePickupAddress =
      (order.pickup_address && String(order.pickup_address).trim()) ||
      formatCustomerProfileAddress(preCustomer) ||
      "";
    const resolvedCustomerZip = extractZipCodeFromAddress(effectivePickupAddress, preCustomer?.zipcode || "");
    const finalPickupDateIso = extractLocalDateIso(finalPickupDateTime);

    // Step 1: Verify Service Zip Code against Store Coverage Area (warn / require explicit override if outside)
    const preStoreZipRows = order.store_id
      ? await mySqlQury("SELECT id, name, zipcode, service_zipcodes FROM tbl_store WHERE id = ? LIMIT 1", [Number(order.store_id)])
      : [];
    const storeZipCoverage = evaluateStoreServiceZip((preStoreZipRows && preStoreZipRows[0]) || null, resolvedCustomerZip);
    const confirmOutOfArea =
      req.body.confirm_out_of_area === true ||
      req.body.confirm_out_of_area === "true" ||
      req.body.confirm_out_of_area === 1 ||
      req.body.confirm_out_of_area === "1";
    if (storeZipCoverage.configured && !storeZipCoverage.covered && !confirmOutOfArea) {
      return res.status(400).json({
        success: false,
        code: "ZIP_OUT_OF_SERVICE_AREA",
        message: `${storeZipCoverage.message} Please confirm the out-of-area override checkbox to approve this pick-up.`,
        storeZipCoverage,
      });
    }

    const rawOverrideDriver =
      req.body.pickup_man_id !== undefined && req.body.pickup_man_id !== null
        ? String(req.body.pickup_man_id).trim()
        : "auto";
    const isExplicitManualDriver =
      rawOverrideDriver !== "" &&
      rawOverrideDriver.toLowerCase() !== "auto" &&
      rawOverrideDriver !== "0";
    const isExplicitUnassigned = rawOverrideDriver === "0";

    let assignedDriver = null;
    let assignmentMode = "unassigned";
    let assignmentReason = null;
    let assignmentMatchType = null;

    // Atomic transaction: accept pickup request into Active Orders + auto/manual pick-up driver assignment
    const txConn = await conn.promise().getConnection();
    try {
      await txConn.beginTransaction();
      const [updateRes] = await txConn.query(
        `UPDATE tbl_order
         SET order_status = ?,
             pickup_date = ?,
             pickup_setting_id = ?,
             pickup_time_window = ?,
             ready_date = ?,
             delivery_date = ?,
             note = ?,
             commission_status = '1',
             stutus_change_date = CURRENT_TIMESTAMP
         WHERE id = ? AND order_status = ?`,
        [
          ORDER_STATUS_ACCEPTED,
          finalPickupDateTime,
          finalPickupSettingId,
          finalPickupTimeWindow,
          finalReadyDateTime,
          finalDeliveryDateTime,
          updatedNote,
          orderId,
          ORDER_STATUS_SUBMITTED,
        ]
      );

      if (!updateRes || updateRes.affectedRows === 0) {
        await txConn.rollback();
        return res.status(409).json({
          success: false,
          message: "This pickup request could not be accepted because its status changed concurrently.",
        });
      }

      if (isExplicitManualDriver) {
        const manualDriverId = parseInt(rawOverrideDriver, 10) || 0;
        const manualSql =
          scope.login === "master"
            ? `SELECT * FROM tbl_delivery_men
               WHERE id = ? AND delet_flage = 0 AND status = 1
               LIMIT 1`
            : `SELECT * FROM tbl_delivery_men
               WHERE id = ? AND store_id = ? AND delet_flage = 0 AND status = 1
               LIMIT 1`;
        const manualParams =
          scope.login === "master" ? [manualDriverId] : [manualDriverId, Number(order.store_id)];
        const [manualRows] = await txConn.query(manualSql, manualParams);
        if (!manualRows || manualRows.length === 0) {
          await txConn.rollback();
          return res.status(400).json({
            success: false,
            message:
              scope.login === "master"
                ? "Selected driver is inactive or not found."
                : "Selected driver is inactive or does not belong to this store.",
          });
        }
        assignedDriver = manualRows[0];
        assignmentMode = "manual";
        await assignPickupDriverToOrder({
          orderId,
          driverId: assignedDriver.id,
          mode: "manual",
          assignedById: senderActorId,
          txConn,
        });
      } else if (isExplicitUnassigned) {
        assignmentMode = "unassigned";
        assignmentReason = "Left unassigned by admin.";
        await assignPickupDriverToOrder({
          orderId,
          driverId: null,
          mode: "manual",
          assignedById: senderActorId,
          txConn,
        });
      } else {
        // Default: Auto-assign Pick-up Driver by matching Customer Zip Code
        const autoMatch = await findBestDriverByZip({
          storeId: Number(order.store_id),
          zipcode: resolvedCustomerZip,
          targetDateIso: finalPickupDateIso,
          leg: "pickup",
          txConn,
        });
        if (autoMatch.matched && autoMatch.driver) {
          assignedDriver = autoMatch.driver;
          assignmentMode = "auto_zip";
          assignmentMatchType = autoMatch.matchType;
          await assignPickupDriverToOrder({
            orderId,
            driverId: assignedDriver.id,
            mode: "auto_zip",
            assignedById: senderActorId,
            txConn,
          });
        } else {
          assignmentMode = "unassigned";
          assignmentReason = autoMatch.reason || "No active driver matched the customer's zip code.";
        }
      }

      await txConn.commit();
    } catch (txErr) {
      await txConn.rollback().catch(() => {});
      throw txErr;
    } finally {
      txConn.release();
    }

    const [updatedRows, storeRows, masterRows] = await Promise.all([
      DataFind("SELECT * FROM tbl_order WHERE id = ? LIMIT 1", [orderId]),
      order.store_id
        ? DataFind("SELECT * FROM tbl_store WHERE id = ? LIMIT 1", [order.store_id])
        : Promise.resolve([]),
      DataFind("SELECT * FROM tbl_master_shop WHERE id = 1 LIMIT 1"),
    ]);

    const acceptedOrder = (updatedRows && updatedRows[0]) || {
      ...order,
      order_status: ORDER_STATUS_ACCEPTED,
      pickup_date: finalPickupDateTime,
      ready_date: finalReadyDateTime,
      delivery_date: finalDeliveryDateTime,
      note: updatedNote,
      pickup_man_id: assignedDriver ? assignedDriver.id : null,
      pickup_assignment_mode: assignedDriver ? assignmentMode : null,
    };
    const customer = preCustomer;
    const storeObj = (storeRows && storeRows[0]) || null;
    const masterObj = (masterRows && masterRows[0]) || (scope.accessdata?.masterstore || {});

    const todayDateStr = extractLocalDateIso(new Date());

    await recordPortalNotification(
      acceptedOrder.order_id,
      todayDateStr,
      senderActorId,
      acceptedOrder.customer_id,
      `Your pick-up request #${acceptedOrder.order_id} has been ACCEPTED! Confirmed pick-up: ${humanPickupStr}.`
    );
    await recordPortalNotification(
      acceptedOrder.order_id,
      todayDateStr,
      senderActorId,
      acceptedOrder.store_id,
      `Pick-up Request #${acceptedOrder.order_id} accepted into Orders by ${staffName}${assignedDriver ? ` — Pick-up Driver: ${assignedDriver.full_name}` : " — Pick-up Unassigned"}.`
    );
    const pickupDriverAlertText = assignedDriver
      ? `Pick-up Assigned: Order #${acceptedOrder.order_id} (${humanPickupStr}) — ${effectivePickupAddress || "See order details"}.`
      : "";
    if (assignedDriver && assignedDriver.admin_id) {
      await recordPortalNotification(
        acceptedOrder.order_id,
        todayDateStr,
        senderActorId,
        assignedDriver.admin_id,
        pickupDriverAlertText
      );
    }

    broadcastCalendarChange({
      action: "order_updated",
      order_id: acceptedOrder.id,
      order_code: acceptedOrder.order_id,
      store_id: acceptedOrder.store_id,
      pickup_man_id: assignedDriver ? assignedDriver.id : null,
      is_pickup_request_accepted: true,
      ...(assignedDriver && assignedDriver.admin_id
        ? {
            is_driver_assignment_alert: true,
            driver_admin_id: Number(assignedDriver.admin_id),
            driver_id: Number(assignedDriver.id),
            assignment_leg: "pickup",
            notification_text: pickupDriverAlertText,
            target_url: `/order/view/${acceptedOrder.id}`,
            date: todayDateStr,
          }
        : {}),
    });

    const openwaCfg = await resolveOpenWaConfig(storeObj || acceptedOrder.store_id, masterObj);
    const waMessage = formatWhatsAppPickupAcceptedMessage({
      order: acceptedOrder,
      customer,
      store: storeObj,
      master: masterObj,
    });
    const rawPhone = customer?.number ? String(customer.number).trim() : "";
    const waNumber = formatWhatsAppNumber(rawPhone, openwaCfg.defaultCountryCode);
    const waUrl = buildWhatsAppSendUrl(waNumber, waMessage);

    let notifResult = {
      sentEmail: false,
      sentSms: false,
      sentWhatsapp: false,
      sentPush: false,
      emailError: null,
      smsError: null,
      whatsappError: null,
    };
    let driverNotifResult = null;
    try {
      const [custRes, drvRes] = await Promise.all([
        dispatchCustomerNotification({
          eventKey: "pickup_request_accepted",
          storeId: acceptedOrder.store_id,
          customerId: acceptedOrder.customer_id,
          orderId: acceptedOrder.id,
          accessdata: scope.accessdata,
          triggeredBy: staffName,
          sourcePage: "pickup_requests",
          sendAllChannels: true,
          extraData: { whatsappText: waMessage },
        }),
        assignedDriver
          ? notifyAssignedPickupDriver({
              storeId: acceptedOrder.store_id,
              storeObj,
              masterObj,
              order: acceptedOrder,
              driver: assignedDriver,
              customer,
              pickupAddress: effectivePickupAddress,
              pickupDateDisplay: humanPickupStr,
              mode: assignmentMode,
              matchedZipcode: resolvedCustomerZip,
              triggeredBy: staffName,
              sourcePage: "pickup_requests",
            }).catch((e) => ({
              whatsappSent: false,
              emailSent: false,
              whatsappError: e.message,
              emailError: e.message,
            }))
          : Promise.resolve(null),
      ]);
      notifResult = custRes || notifResult;
      driverNotifResult = drvRes;
    } catch (notifErr) {
      console.error("Pickup acceptance notification dispatch error:", notifErr.message);
      notifResult = {
        sentEmail: false,
        sentSms: false,
        sentWhatsapp: false,
        sentPush: false,
        emailError: notifErr.message,
        smsError: notifErr.message,
        whatsappError: notifErr.message,
        error: notifErr.message,
      };
    }

    const whatsappSent = Boolean(notifResult?.sentWhatsapp);
    const whatsappError = notifResult?.whatsappError || null;

    return res.status(200).json({
      success: true,
      message: assignedDriver
        ? `Pick-up request #${acceptedOrder.order_id} accepted and assigned to ${assignedDriver.full_name}.`
        : `Pick-up request #${acceptedOrder.order_id} accepted and moved to active Orders (no driver auto-matched for ZIP ${resolvedCustomerZip || "N/A"}).`,
      orderId: acceptedOrder.id,
      orderCode: acceptedOrder.order_id,
      orderStatus: ORDER_STATUS_ACCEPTED,
      confirmedPickupDisplay: humanPickupStr,
      estimatedReadyDisplay: formatHumanDateTime(finalReadyDateTime),
      pickupTimeWindow: finalPickupTimeWindow,
      pickupSettingId: finalPickupSettingId,
      driverAssignment: {
        assigned: Boolean(assignedDriver),
        mode: assignmentMode,
        matchType: assignmentMatchType,
        matchedZipcode: resolvedCustomerZip || null,
        reason: assignmentReason,
        driver: assignedDriver
          ? {
              id: Number(assignedDriver.id),
              full_name: assignedDriver.full_name,
              mobile_number: assignedDriver.mobile_number,
              whatsapp_number: assignedDriver.whatsapp_number || "",
              email: assignedDriver.email || "",
              vehicle_type: assignedDriver.vehicle_type || "",
              vehicle_number: assignedDriver.vehicle_number || "",
              zipcode: assignedDriver.zipcode || "",
            }
          : null,
        notifications: driverNotifResult,
      },
      notifications: {
        emailSent: Boolean(notifResult?.sentEmail),
        emailError: notifResult?.emailError || null,
        smsSent: Boolean(notifResult?.sentSms),
        smsError: notifResult?.smsError || null,
        whatsappSent,
        whatsappVia: whatsappSent ? "openwa" : (waUrl ? "wa_fallback" : "none"),
        whatsappFallbackRequired: Boolean(!whatsappSent && waUrl),
        whatsappError,
        pushSent: Boolean(notifResult?.sentPush),
        skipped: Boolean(notifResult?.skipped),
        error: notifResult?.error || null,
      },
      whatsapp: {
        customerName: formatCustomerName(customer),
        customerEmail: customer?.email || "",
        phone: rawPhone,
        waNumber,
        waUrl,
        message: waMessage,
      },
    });
  } catch (error) {
    console.error("POST /order/pickup-requests/:id/accept error:", error);
    return res.status(500).json({ success: false, message: "Server error accepting pickup request." });
  }
});

router.post("/pickup-requests/:id/reject", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
    }
    await ensurePickupAddressSchema();
    const scope = await resolveAdminPickupRequestsScope(req);
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }
    if (!scope.canAccept) {
      return res.status(403).json({ success: false, message: "You do not have permission to decline pickup requests." });
    }

    const orderId = parseInt(req.params.id, 10);
    if (!orderId) {
      return res.status(400).json({ success: false, message: "Invalid pickup request ID." });
    }

    const ordRows = await DataFind("SELECT * FROM tbl_order WHERE id = ? LIMIT 1", [orderId]);
    if (!ordRows || ordRows.length === 0) {
      return res.status(404).json({ success: false, message: "Pickup request not found." });
    }
    const order = ordRows[0];

    if (scope.login !== "master" && scope.scopedStoreId && String(order.store_id) !== String(scope.scopedStoreId)) {
      return res.status(403).json({ success: false, message: "You are not authorized to reject requests for another store." });
    }

    if (Number(order.order_status) !== ORDER_STATUS_SUBMITTED) {
      return res.status(400).json({
        success: false,
        message: `Pickup request #${order.order_id} is no longer in Submitted state.`,
      });
    }

    const rejectReason = truncateText(req.body.reason || "Declined by store", 200) || "Declined by store";
    const auditTag = `[REJECTED BY STORE: ${rejectReason}]`;
    const combinedNote = truncateText(
      order.note ? `${order.note} | ${auditTag}` : auditTag,
      255
    );

    const updateRes = await FullDataInsert(
      `UPDATE tbl_order
       SET order_status = 6,
           commission_status = '0',
           void_reason = ?,
           voided_by = ?,
           note = ?,
           stutus_change_date = CURRENT_TIMESTAMP
       WHERE id = ? AND order_status = ?`,
      [rejectReason, `staff,${scope.userId}`, combinedNote, orderId, ORDER_STATUS_SUBMITTED]
    );

    if (updateRes === -1 || !updateRes || updateRes.affectedRows === 0) {
      return res.status(409).json({
        success: false,
        message: "Could not decline request because its status changed concurrently.",
      });
    }

    const todayDateStr = extractLocalDateIso(new Date());
    const senderActorId = scope.accessdata?.topbardata?.id || scope.userId;
    await recordPortalNotification(
      order.order_id,
      todayDateStr,
      senderActorId,
      order.customer_id,
      `Your pick-up request #${order.order_id} was declined. Reason: ${rejectReason}`
    );
    await recordPortalNotification(
      order.order_id,
      todayDateStr,
      senderActorId,
      order.store_id,
      `Pick-up Request #${order.order_id} declined by ${scope.accessdata?.topbardata?.name || "Staff"}. Reason: ${rejectReason}`
    );

    broadcastCalendarChange({
      action: "order_updated",
      order_id: order.id,
      order_code: order.order_id,
      store_id: order.store_id,
      is_pickup_request_rejected: true,
    });

    dispatchCustomerNotification({
      eventKey: "order_cancelled",
      storeId: order.store_id,
      customerId: order.customer_id,
      orderId: order.id,
      extraData: { cancelReason: rejectReason },
      accessdata: scope.accessdata,
    }).catch((e) => console.error("Pickup reject notification error:", e.message));

    return res.status(200).json({
      success: true,
      message: `Pick-up request #${order.order_id} has been declined and cancelled.`,
    });
  } catch (error) {
    console.error("POST /order/pickup-requests/:id/reject error:", error);
    return res.status(500).json({ success: false, message: "Server error declining pickup request." });
  }
});

// ==========================================
// CUSTOMER DELIVERY REQUESTS & ADMIN APPROVAL
// ==========================================

async function resolveAdminDeliveryRequestsScope(req) {
  const { id, roll, store, loginas } = req.user;
  if (Number(loginas) === 0) {
    return { authorized: false, status: 403, message: "Only Admin or Staff can manage delivery requests." };
  }
  const accessdata = await access(req.user);
  const { isStaff, staffStoreId } = await getStaffScope(id, loginas);

  const isMasterRole = accessdata?.logas === "master" || accessdata?.roll?.rollType === "master";
  const canReadDeliveryRequests = Boolean(
    isMasterRole ||
      (accessdata?.roll?.delivery_requests &&
        (accessdata.roll.delivery_requests.includes("read") ||
          accessdata.roll.delivery_requests.includes("edit")))
  );
  const canAcceptDeliveryRequests = Boolean(
    isMasterRole ||
      (accessdata?.roll?.delivery_requests && accessdata.roll.delivery_requests.includes("edit"))
  );
  if (!canReadDeliveryRequests) {
    return { authorized: false, status: 403, message: "You are not authorized to access Delivery Requests." };
  }

  let login = "store";
  let scopedStoreId = null;

  if (isStaff && staffStoreId) {
    login = "store";
    scopedStoreId = String(staffStoreId);
  } else if (accessdata?.logas === "master") {
    const multiy = await DataFind("SELECT type FROM tbl_master_shop");
    if (multiy && multiy.length > 0 && multiy[0].type == 1) {
      login = "master";
    } else {
      login = "store";
      scopedStoreId = String(accessdata?.topbardata?.store_ID || store || "");
    }
  } else {
    login = "store";
    scopedStoreId = String(accessdata?.topbardata?.store_ID || store || "");
  }

  return {
    authorized: true,
    canAccept: canAcceptDeliveryRequests,
    accessdata,
    login,
    isStaff,
    staffStoreId,
    scopedStoreId,
    userId: id,
    roll,
  };
}

// 1. Customer: Fetch available delivery dates & slots for an eligible Ready To deliver order
router.get("/customer/delivery-schedules/:orderId", auth, async (req, res) => {
  try {
    if (Number(req.user.loginas) !== 0) {
      return res.status(403).json({
        success: false,
        message: "Only logged-in customers can view customer delivery schedules.",
      });
    }
    await ensureDeliveryRequestsSchema();

    const orderId = parseInt(req.params.orderId, 10) || 0;
    if (orderId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid order ID." });
    }

    const ordRows = await DataFind(
      `SELECT o.*, COALESCE(st.name, '') AS store_name, COALESCE(st.mobile_number, '') AS store_phone
       FROM tbl_order o
       LEFT JOIN tbl_store st ON o.store_id = st.id
       WHERE o.id = ?
       LIMIT 1`,
      [orderId]
    );
    if (!ordRows || ordRows.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found." });
    }
    const order = ordRows[0];

    if (String(order.customer_id) !== String(req.user.id)) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to request delivery for this order.",
      });
    }

    const eligibility = isOrderEligibleForDeliveryRequest(order);
    if (!eligibility.eligible) {
      return res.status(400).json({
        success: false,
        message: eligibility.reason,
      });
    }

    const [{ customer }, activeSlots, reqMap, masterRows] = await Promise.all([
      resolveCustomerStoreContext(req.user.id, order.store_id),
      getStoreDeliverySettings(order.store_id, false),
      loadLatestDeliveryRequestsByOrderIds([order.id]),
      DataFind("SELECT currency_symbol FROM tbl_master_shop WHERE id = 1 LIMIT 1"),
    ]);

    const sym = (masterRows && masterRows[0] && masterRows[0].currency_symbol) || "$";
    const latestReq = reqMap[String(order.id)] || null;
    const upcomingDates = buildSelectableDeliveryDates(activeSlots, {
      horizonDays: 28,
      now: new Date(),
    });
    const defaultAddress =
      (latestReq && latestReq.delivery_address && String(latestReq.delivery_address).trim()) ||
      (order.delivery_address && String(order.delivery_address).trim()) ||
      (order.pickup_address && String(order.pickup_address).trim()) ||
      formatCustomerProfileAddress(customer);

    return res.status(200).json({
      success: true,
      order: {
        id: Number(order.id),
        order_id: order.order_id,
        order_type: order.order_type,
        order_type_display: OrderTypes.formatDisplay(order.order_type),
        order_status: Number(order.order_status),
        store_id: Number(order.store_id),
        store_name: order.store_name || "",
        store_phone: order.store_phone || "",
        gross_total: Number(parseFloat(order.gross_total || 0).toFixed(2)),
        paid_amount: Number(parseFloat(order.paid_amount || 0).toFixed(2)),
        balance_amount: Number(parseFloat(order.balance_amount || 0).toFixed(2)),
        currency_symbol: sym,
        ready_date_formatted: formatHumanDateTime(order.ready_date || order.delivery_date),
      },
      defaultAddress: defaultAddress || "",
      minDeliveryDate: toLocalIsoDate(new Date()),
      hasConfiguredSchedules: activeSlots.length > 0,
      upcomingDates,
      activeRequest: latestReq && latestReq.status === "submitted" ? latestReq : null,
      latestRequest: latestReq || null,
    });
  } catch (error) {
    console.error("GET /order/customer/delivery-schedules/:orderId error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load delivery schedules for this order.",
    });
  }
});

// 2. Customer: Submit a new delivery request for a Ready To deliver order
router.post("/customer/delivery-request", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
    }
    if (Number(req.user.loginas) !== 0) {
      return res.status(403).json({ success: false, message: "Only logged-in customers can submit delivery requests." });
    }

    await ensureDeliveryRequestsSchema();

    const orderId = parseInt(req.body.order_id, 10) || 0;
    if (orderId <= 0) {
      return res.status(400).json({ success: false, message: "Please select a valid order." });
    }

    const ordRows = await DataFind("SELECT * FROM tbl_order WHERE id = ? LIMIT 1", [orderId]);
    if (!ordRows || ordRows.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found." });
    }
    const order = ordRows[0];

    if (String(order.customer_id) !== String(req.user.id)) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to submit a delivery request for this order.",
      });
    }

    const eligibility = isOrderEligibleForDeliveryRequest(order);
    if (!eligibility.eligible) {
      return res.status(400).json({ success: false, message: eligibility.reason });
    }

    // Prevent duplicate active or already-accepted delivery requests on the same order
    const existingActive = await mySqlQury(
      "SELECT id, status FROM tbl_delivery_requests WHERE order_id = ? AND status IN ('submitted', 'accepted') ORDER BY id DESC LIMIT 1",
      [order.id]
    );
    if (existingActive && existingActive.length > 0) {
      const existingStatus = String(existingActive[0].status || "");
      const conflictMsg =
        existingStatus === "accepted"
          ? `Order #${order.order_id} already has a confirmed delivery schedule.`
          : `Order #${order.order_id} already has a pending delivery request. Please edit or cancel it instead.`;
      return res.status(409).json({ success: false, message: conflictMsg });
    }

    const selection = await validateCustomerDeliverySelection({
      storeId: order.store_id,
      requestedDateIso: req.body.requested_date,
      deliverySettingId: req.body.delivery_setting_id,
      manualTime: req.body.requested_time,
    });
    if (!selection.valid) {
      return res.status(selection.status || 400).json({ success: false, message: selection.message });
    }

    const { customer, store } = await resolveCustomerStoreContext(req.user.id, order.store_id);
    if (!customer) {
      return res.status(404).json({ success: false, message: "Customer profile not found." });
    }
    const storeRows =
      store && Number(store.id) === Number(order.store_id)
        ? [store]
        : await DataFind("SELECT * FROM tbl_store WHERE id = ? LIMIT 1", [order.store_id]);
    const storeObj = (storeRows && storeRows[0]) || store || null;
    const masterRows = await DataFind("SELECT * FROM tbl_master_shop WHERE id = 1 LIMIT 1");
    const masterObj = (masterRows && masterRows[0]) || {};
    const sym = masterObj.currency_symbol || "$";

    const rawAddress = truncateText(req.body.delivery_address, 255);
    const deliveryAddress =
      rawAddress ||
      truncateText(order.delivery_address, 255) ||
      truncateText(order.pickup_address, 255) ||
      truncateText(formatCustomerProfileAddress(customer), 255);
    if (!deliveryAddress) {
      return res.status(400).json({ success: false, message: "Please provide a delivery address." });
    }
    const customerNote = truncateText(req.body.note, 255);

    const insertRes = await FullDataInsert(
      `INSERT INTO tbl_delivery_requests
        (order_id, order_code, store_id, customer_id, delivery_setting_id,
         requested_date, requested_start_time, requested_end_time, requested_time_window,
         delivery_address, customer_note, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'submitted')`,
      [
        Number(order.id),
        String(order.order_id || order.id),
        Number(order.store_id),
        Number(customer.id),
        selection.deliverySettingId,
        selection.isoDate,
        selection.startTime,
        selection.endTime,
        selection.windowLabel,
        deliveryAddress,
        customerNote || null,
      ]
    );

    if (insertRes === -1 || !insertRes || !insertRes.insertId) {
      return res.status(500).json({ success: false, message: "Failed to save delivery request." });
    }

    const deliveryRequestId = insertRes.insertId;
    const todayDateStr = extractLocalDateIso(new Date());
    const custName = formatCustomerName(customer);
    const balanceDueStr = `${sym}${parseFloat(order.balance_amount || 0).toFixed(2)}`;

    await recordPortalNotification(
      order.order_id,
      todayDateStr,
      customer.id,
      order.store_id,
      `New Delivery Request for #${order.order_id} (${custName}) — ${selection.displayWithWindow}`
    );
    await recordPortalNotification(
      order.order_id,
      todayDateStr,
      order.store_id,
      customer.id,
      `Your delivery request for Order #${order.order_id} (${selection.displayWithWindow}) has been submitted and is awaiting store confirmation.`
    );

    broadcastCalendarChange({
      action: "order_created",
      is_route_order_alert: true,
      is_delivery_request_submitted: true,
      order_id: order.id,
      order_code: order.order_id,
      store_id: order.store_id,
      delivery_request_id: deliveryRequestId,
      order_type: order.order_type || OrderTypes.CANONICAL.PICKUP_DELIVERY,
      placed_by_role: "Customer",
      placed_by_name: custName,
      customer_name: custName,
      schedule_summary: `Delivery: ${selection.displayWithWindow} (Submitted)`,
      target_url: "/order/delivery-requests",
      notification_text: `New Delivery Request #${order.order_id} from ${custName} (${selection.displayWithWindow})`,
      date: todayDateStr,
    });

    const [custNotifSettled, storeAlertSettled] = await Promise.allSettled([
      dispatchCustomerNotification({
        eventKey: "delivery_request_submitted",
        storeId: order.store_id,
        customerId: customer.id,
        orderId: order.id,
        triggeredBy: "Customer Portal",
        sourcePage: "customer_portal",
        sendAllChannels: true,
        extraData: {
          deliveryDateDisplay: selection.displayWithWindow,
          deliveryAddress,
        },
      }),
      notifyStoreOfNewDeliveryRequest({
        storeId: order.store_id,
        storeObj,
        masterObj,
        customer,
        orderId: order.id,
        orderCode: order.order_id,
        orderType: order.order_type || OrderTypes.CANONICAL.PICKUP_DELIVERY,
        deliveryDisplay: selection.displayWithWindow,
        deliveryAddress,
        balanceDue: balanceDueStr,
        note: customerNote,
        isUpdate: false,
      }),
    ]);

    const custNotif = custNotifSettled.status === "fulfilled" ? custNotifSettled.value : {};
    const storeAlert = storeAlertSettled.status === "fulfilled" ? storeAlertSettled.value : {};

    return res.status(200).json({
      success: true,
      message: `Delivery request for Order #${order.order_id} submitted (${selection.displayWithWindow})! The store will confirm shortly.`,
      deliveryRequestId,
      orderId: order.id,
      orderCode: order.order_id,
      requestedDeliveryDisplay: selection.displayWithWindow,
      notifications: {
        emailSent: Boolean(custNotif?.sentEmail),
        smsSent: Boolean(custNotif?.sentSms),
        whatsappSent: Boolean(custNotif?.sentWhatsapp),
      },
      storeAlert: {
        whatsappSent: Boolean(storeAlert?.whatsappSent),
        emailSent: Boolean(storeAlert?.emailSent),
      },
    });
  } catch (error) {
    console.error("POST /order/customer/delivery-request error:", error);
    return res.status(500).json({ success: false, message: "Server error submitting delivery request." });
  }
});

// 3. Customer: Update a pending ('submitted') delivery request
router.post("/customer/delivery-request/:id/update", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
    }
    if (Number(req.user.loginas) !== 0) {
      return res.status(403).json({ success: false, message: "Only logged-in customers can update delivery requests." });
    }

    await ensureDeliveryRequestsSchema();

    const reqId = parseInt(req.params.id, 10) || 0;
    if (reqId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid delivery request ID." });
    }

    const reqRows = await DataFind("SELECT * FROM tbl_delivery_requests WHERE id = ? LIMIT 1", [reqId]);
    if (!reqRows || reqRows.length === 0) {
      return res.status(404).json({ success: false, message: "Delivery request not found." });
    }
    const delivReq = reqRows[0];

    if (String(delivReq.customer_id) !== String(req.user.id)) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to modify this delivery request.",
      });
    }

    if (String(delivReq.status) !== "submitted") {
      return res.status(400).json({
        success: false,
        message:
          String(delivReq.status) === "accepted"
            ? "This delivery request has already been confirmed by the store. Please call the store to reschedule."
            : "This delivery request can no longer be edited.",
      });
    }

    const ordRows = await DataFind("SELECT * FROM tbl_order WHERE id = ? LIMIT 1", [delivReq.order_id]);
    if (!ordRows || ordRows.length === 0) {
      return res.status(404).json({ success: false, message: "Associated order not found." });
    }
    const order = ordRows[0];
    const eligibility = isOrderEligibleForDeliveryRequest(order);
    if (!eligibility.eligible) {
      return res.status(400).json({ success: false, message: eligibility.reason });
    }

    const selection = await validateCustomerDeliverySelection({
      storeId: order.store_id,
      requestedDateIso: req.body.requested_date,
      deliverySettingId: req.body.delivery_setting_id,
      manualTime: req.body.requested_time,
    });
    if (!selection.valid) {
      return res.status(selection.status || 400).json({ success: false, message: selection.message });
    }

    const { customer, store } = await resolveCustomerStoreContext(req.user.id, order.store_id);
    const deliveryAddress =
      truncateText(req.body.delivery_address, 255) ||
      truncateText(delivReq.delivery_address, 255) ||
      truncateText(formatCustomerProfileAddress(customer), 255);
    if (!deliveryAddress) {
      return res.status(400).json({ success: false, message: "Please provide a delivery address." });
    }
    const customerNote =
      req.body.note !== undefined
        ? truncateText(req.body.note, 255)
        : truncateText(delivReq.customer_note, 255);

    const updRes = await FullDataInsert(
      `UPDATE tbl_delivery_requests
       SET delivery_setting_id = ?,
           requested_date = ?,
           requested_start_time = ?,
           requested_end_time = ?,
           requested_time_window = ?,
           delivery_address = ?,
           customer_note = ?
       WHERE id = ? AND status = 'submitted'`,
      [
        selection.deliverySettingId,
        selection.isoDate,
        selection.startTime,
        selection.endTime,
        selection.windowLabel,
        deliveryAddress,
        customerNote || null,
        reqId,
      ]
    );

    if (updRes === -1 || !updRes || updRes.affectedRows === 0) {
      return res.status(409).json({
        success: false,
        message: "This delivery request could not be updated because its status changed concurrently.",
      });
    }

    const todayDateStr = extractLocalDateIso(new Date());
    const custName = formatCustomerName(customer);
    const storeRows =
      store && Number(store.id) === Number(order.store_id)
        ? [store]
        : await DataFind("SELECT * FROM tbl_store WHERE id = ? LIMIT 1", [order.store_id]);
    const storeObj = (storeRows && storeRows[0]) || store || null;
    const masterRows = await DataFind("SELECT * FROM tbl_master_shop WHERE id = 1 LIMIT 1");
    const masterObj = (masterRows && masterRows[0]) || {};
    const sym = masterObj.currency_symbol || "$";
    const balanceDueStr = `${sym}${parseFloat(order.balance_amount || 0).toFixed(2)}`;

    await recordPortalNotification(
      order.order_id,
      todayDateStr,
      customer ? customer.id : req.user.id,
      order.store_id,
      `Customer ${custName} updated Delivery Request for #${order.order_id} to ${selection.displayWithWindow}.`
    );

    broadcastCalendarChange({
      action: "order_updated",
      is_delivery_request_updated: true,
      order_id: order.id,
      order_code: order.order_id,
      store_id: order.store_id,
      delivery_request_id: reqId,
    });

    await Promise.allSettled([
      dispatchCustomerNotification({
        eventKey: "delivery_request_submitted",
        storeId: order.store_id,
        customerId: order.customer_id,
        orderId: order.id,
        triggeredBy: "Customer Portal",
        sourcePage: "customer_portal",
        sendAllChannels: true,
        extraData: {
          deliveryDateDisplay: selection.displayWithWindow,
          deliveryAddress,
        },
      }),
      notifyStoreOfNewDeliveryRequest({
        storeId: order.store_id,
        storeObj,
        masterObj,
        customer,
        orderId: order.id,
        orderCode: order.order_id,
        orderType: order.order_type || OrderTypes.CANONICAL.PICKUP_DELIVERY,
        deliveryDisplay: selection.displayWithWindow,
        deliveryAddress,
        balanceDue: balanceDueStr,
        note: customerNote,
        isUpdate: true,
      }),
    ]);

    return res.status(200).json({
      success: true,
      message: `Delivery request for Order #${order.order_id} updated to ${selection.displayWithWindow}.`,
      deliveryRequestId: reqId,
      requestedDeliveryDisplay: selection.displayWithWindow,
    });
  } catch (error) {
    console.error("POST /order/customer/delivery-request/:id/update error:", error);
    return res.status(500).json({ success: false, message: "Server error updating delivery request." });
  }
});

// 4. Customer: Cancel a pending ('submitted') delivery request (order itself stays untouched)
router.post("/customer/delivery-request/:id/cancel", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
    }
    if (Number(req.user.loginas) !== 0) {
      return res.status(403).json({ success: false, message: "Only logged-in customers can cancel delivery requests." });
    }

    await ensureDeliveryRequestsSchema();

    const reqId = parseInt(req.params.id, 10) || 0;
    if (reqId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid delivery request ID." });
    }

    const reqRows = await DataFind("SELECT * FROM tbl_delivery_requests WHERE id = ? LIMIT 1", [reqId]);
    if (!reqRows || reqRows.length === 0) {
      return res.status(404).json({ success: false, message: "Delivery request not found." });
    }
    const delivReq = reqRows[0];

    if (String(delivReq.customer_id) !== String(req.user.id)) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to cancel this delivery request.",
      });
    }

    if (String(delivReq.status) !== "submitted") {
      return res.status(400).json({
        success: false,
        message: "Only pending delivery requests can be cancelled.",
      });
    }

    const cancelReason = truncateText(req.body.reason || "Cancelled by customer", 200) || "Cancelled by customer";
    const updRes = await FullDataInsert(
      `UPDATE tbl_delivery_requests
       SET status = 'cancelled',
           decline_reason = ?,
           decided_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status = 'submitted'`,
      [cancelReason, reqId]
    );

    if (updRes === -1 || !updRes || updRes.affectedRows === 0) {
      return res.status(409).json({
        success: false,
        message: "Could not cancel delivery request because its status changed concurrently.",
      });
    }

    const todayDateStr = extractLocalDateIso(new Date());
    await recordPortalNotification(
      delivReq.order_code,
      todayDateStr,
      req.user.id,
      delivReq.store_id,
      `Customer cancelled pending delivery request for Order #${delivReq.order_code}. Reason: ${cancelReason}`
    );

    broadcastCalendarChange({
      action: "order_updated",
      is_delivery_request_cancelled: true,
      order_id: delivReq.order_id,
      order_code: delivReq.order_code,
      store_id: delivReq.store_id,
      delivery_request_id: reqId,
    });

    return res.status(200).json({
      success: true,
      message: `Delivery request for Order #${delivReq.order_code} has been cancelled. You can request another delivery slot anytime.`,
    });
  } catch (error) {
    console.error("POST /order/customer/delivery-request/:id/cancel error:", error);
    return res.status(500).json({ success: false, message: "Server error cancelling delivery request." });
  }
});

// 5. Admin / Staff: Delivery Requests Page
router.get("/delivery-requests", auth, async (req, res) => {
  try {
    await ensureDeliveryRequestsSchema();
    const scope = await resolveAdminDeliveryRequestsScope(req);
    if (!scope.authorized) {
      req.flash("error", scope.message || "You Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }

    const storeList = await DataFind(
      "SELECT id, name FROM tbl_store WHERE status=1 AND delete_flage=0 ORDER BY name ASC"
    );

    const storeFilterSql =
      scope.login !== "master" && scope.scopedStoreId
        ? ` AND store_id = '${String(scope.scopedStoreId).replace(/'/g, "\\'")}'`
        : "";
    const cntRows = await DataFind(
      `SELECT COUNT(*) AS cnt FROM tbl_delivery_requests WHERE status = 'submitted'${storeFilterSql}`
    );
    const pendingCount = cntRows && cntRows[0] ? Number(cntRows[0].cnt || 0) : 0;

    return res.render("delivery_requests", {
      login: scope.login,
      isStaff: scope.isStaff,
      staffStoreId: scope.staffStoreId,
      scopedStoreId: scope.scopedStoreId,
      storeList: storeList || [],
      pendingCount,
      canAccept: Boolean(scope.canAccept),
      accessdata: scope.accessdata,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("GET /order/delivery-requests error:", error);
    req.flash("error", "Error loading Delivery Requests");
    return res.redirect(req.get("Referrer") || "/");
  }
});

// 6. Admin / Staff: Server-side DataTable endpoint for Delivery Requests
router.get("/delivery-requests/data", auth, async (req, res) => {
  try {
    await ensureDeliveryRequestsSchema();
    await ensureDeliveryAssignmentSchema();
    const scope = await resolveAdminDeliveryRequestsScope(req);
    if (!scope.authorized) {
      return res.status(403).json({
        draw: parseInt(req.query.draw, 10) || 1,
        recordsTotal: 0,
        recordsFiltered: 0,
        data: [],
        error: scope.message,
      });
    }

    const baseWhere = ["1=1"];
    if (scope.login !== "master" && scope.scopedStoreId) {
      const cleanStore = String(scope.scopedStoreId).replace(/'/g, "\\'");
      baseWhere.push(`dr.store_id = '${cleanStore}'`);
    }

    const filterWhere = [];
    const statusParam = String(req.query.status_filter || "submitted").trim().toLowerCase();
    if (["submitted", "accepted", "declined", "cancelled"].includes(statusParam)) {
      filterWhere.push(`dr.status = '${statusParam}'`);
    }

    const storeParam = req.query.store_filter || req.query.store_id;
    if (
      storeParam &&
      scope.login === "master" &&
      !["all", "ALL", "", "0"].includes(String(storeParam).trim())
    ) {
      const cleanStoreParam = String(storeParam).trim().replace(/'/g, "\\'");
      filterWhere.push(`dr.store_id = '${cleanStoreParam}'`);
    }

    const orderTypeParam = req.query.order_type;
    if (orderTypeParam && !["all", "ALL", "", "0"].includes(String(orderTypeParam).trim())) {
      const cleanOrderType = String(orderTypeParam).trim().replace(/'/g, "\\'");
      filterWhere.push(`tbl_order.order_type = '${cleanOrderType}'`);
    }

    if (req.query.start_date) {
      const cleanStart = String(req.query.start_date).trim().replace(/'/g, "\\'");
      filterWhere.push(`dr.requested_date >= '${cleanStart}'`);
    }
    if (req.query.end_date) {
      const cleanEnd = String(req.query.end_date).trim().replace(/'/g, "\\'");
      filterWhere.push(`dr.requested_date <= '${cleanEnd}'`);
    }

    const sym = (scope.accessdata && scope.accessdata.symbol) || "$";

    const result = await paginateDataTable(req, {
      select: `
        dr.id,
        dr.order_id,
        dr.order_code,
        dr.store_id,
        dr.customer_id,
        dr.delivery_setting_id,
        dr.requested_date,
        dr.requested_start_time,
        dr.requested_end_time,
        dr.requested_time_window,
        dr.confirmed_delivery_setting_id,
        dr.confirmed_date,
        dr.confirmed_time_window,
        dr.delivery_address,
        dr.customer_note,
        dr.admin_note,
        dr.decline_reason,
        dr.status AS request_status,
        dr.decided_by_name,
        dr.decided_at,
        dr.created_at,
        COALESCE(tbl_order.delivery_man_id, dr.assigned_delivery_man_id) AS assigned_delivery_man_id,
        COALESCE(tbl_order.delivery_assignment_mode, dr.assignment_mode) AS assignment_mode,
        dr.matched_zipcode,
        COALESCE(dm.full_name, '') AS assigned_driver_name,
        COALESCE(dm.mobile_number, '') AS assigned_driver_phone,
        COALESCE(dm.vehicle_type, '') AS assigned_driver_vehicle_type,
        COALESCE(dm.vehicle_number, '') AS assigned_driver_vehicle_number,
        COALESCE(tbl_order.order_type, 'Route • Route') AS order_type,
        COALESCE(tbl_order.order_status, 3) AS order_status,
        COALESCE(tbl_order.gross_total, 0) AS gross_total,
        COALESCE(tbl_order.paid_amount, 0) AS paid_amount,
        COALESCE(tbl_order.balance_amount, 0) AS balance_amount,
        COALESCE(tbl_orderstatus.status, 'Ready To deliver') AS orderStatusName,
        COALESCE(tbl_customer.name, '') AS customer_name,
        COALESCE(tbl_customer.first_name, '') AS first_name,
        COALESCE(tbl_customer.last_name, '') AS last_name,
        COALESCE(tbl_customer.number, '') AS customer_number,
        COALESCE(tbl_customer.email, '') AS customer_email,
        COALESCE(tbl_customer.address, '') AS customer_address,
        COALESCE(tbl_customer.city, '') AS customer_city,
        COALESCE(tbl_customer.state, '') AS customer_state,
        COALESCE(tbl_customer.zipcode, '') AS customer_zipcode,
        COALESCE(tbl_store.name, '') AS storeName
      `,
      from: `
        tbl_delivery_requests dr
        LEFT JOIN tbl_order ON dr.order_id = tbl_order.id
        LEFT JOIN tbl_orderstatus ON tbl_order.order_status = tbl_orderstatus.id
        LEFT JOIN tbl_customer ON dr.customer_id = tbl_customer.id
        LEFT JOIN tbl_store ON dr.store_id = tbl_store.id
        LEFT JOIN tbl_delivery_men dm ON COALESCE(tbl_order.delivery_man_id, dr.assigned_delivery_man_id) = dm.id AND dm.delet_flage = 0
      `,
      searchColumns: [
        "dr.order_code",
        "tbl_customer.name",
        "tbl_customer.first_name",
        "tbl_customer.last_name",
        "tbl_customer.number",
        "tbl_customer.email",
        "dr.delivery_address",
        "tbl_store.name",
        "dr.customer_note",
        "dm.full_name",
      ],
      baseWhere,
      filterWhere,
      defaultOrder: "dr.id DESC",
      columnMap: {
        0: "dr.id",
        1: "tbl_customer.last_name",
        2: "tbl_order.order_type",
        3: "dr.requested_date",
        4: "dr.delivery_address",
        5: "tbl_order.balance_amount",
        6: "dr.status",
      },
      postProcess: async (rows) => {
        return (rows || []).map((r) => {
          const customerDisplayName = formatCustomerName({
            first_name: r.first_name,
            last_name: r.last_name,
            name: r.customer_name,
          });
          const profileAddr = formatCustomerProfileAddress({
            address: r.customer_address,
            city: r.customer_city,
            state: r.customer_state,
            zipcode: r.customer_zipcode,
          });
          const effectiveAddress =
            (r.delivery_address && String(r.delivery_address).trim()) || profileAddr || "No address provided";
          const customerZipResolved = extractZipCodeFromAddress(
            effectiveAddress === "No address provided" ? "" : effectiveAddress,
            r.customer_zipcode || ""
          );
          const reqIso = toLocalIsoDate(r.requested_date);
          const reqDt = reqIso
            ? `${reqIso} ${String(r.requested_start_time || "09:00").slice(0, 5)}:00`
            : null;
          const reqDateObj = reqIso ? new Date(`${reqIso}T12:00:00`) : null;
          const requestedDayOfWeek =
            reqDateObj && !isNaN(reqDateObj.getTime()) ? reqDateObj.getDay() : null;

          return {
            ...r,
            customerDisplayName,
            effectiveAddress,
            customerZipResolved,
            assignedDriverVehicle: [r.assigned_driver_vehicle_type, r.assigned_driver_vehicle_number].filter(Boolean).join(" • "),
            orderTypeDisplay: OrderTypes.formatDisplay(r.order_type || OrderTypes.CANONICAL.PICKUP_DELIVERY),
            requestedDateIso: reqIso,
            requestedStartTime: String(r.requested_start_time || "09:00").slice(0, 5),
            requestedDayOfWeek,
            formattedCreatedAt: formatHumanDateTime(r.created_at),
            formattedRequestedWindow: formatDeliveryDateWithWindow(reqDt || reqIso, r.requested_time_window),
            formattedConfirmedWindow: r.confirmed_date
              ? formatDeliveryDateWithWindow(r.confirmed_date, r.confirmed_time_window)
              : "",
            grossTotalFormatted: `${sym}${parseFloat(r.gross_total || 0).toFixed(2)}`,
            paidAmountFormatted: `${sym}${parseFloat(r.paid_amount || 0).toFixed(2)}`,
            balanceAmountFormatted: `${sym}${parseFloat(r.balance_amount || 0).toFixed(2)}`,
            balanceAmountNum: Number(parseFloat(r.balance_amount || 0).toFixed(2)),
            isMaster: scope.login === "master",
            canAccept: Boolean(scope.canAccept),
          };
        });
      },
    });

    return res.status(200).json(result);
  } catch (error) {
    console.error("GET /order/delivery-requests/data error:", error);
    return res.status(500).json({ error: error.message, data: [] });
  }
});

// 7. Admin / Staff: Store Delivery Schedules grouped by weekday (for Accept Delivery Request modal)
router.get("/delivery-requests/store-schedules/:storeId", auth, async (req, res) => {
  try {
    const scope = await resolveAdminDeliveryRequestsScope(req);
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({
        success: false,
        message: scope.message || "You are not authorized to view delivery schedules.",
      });
    }

    const storeId = parseInt(req.params.storeId, 10) || 0;
    if (storeId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid store ID." });
    }

    if (
      scope.login !== "master" &&
      scope.scopedStoreId &&
      Number(storeId) !== Number(scope.scopedStoreId)
    ) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to view delivery schedules for another store.",
      });
    }

    const activeSlots = await getStoreDeliverySettings(storeId, false);
    const now = new Date();
    const enrichedSchedules = (activeSlots || [])
      .map((slot) => {
        const upcoming = calculateNextDeliveryOccurrence(slot, now, 0);
        const nextWeek = calculateNextDeliveryOccurrence(slot, now, 1);
        if (!upcoming || !nextWeek) return null;

        return {
          id: Number(slot.id),
          store_id: Number(slot.store_id),
          day_of_week: Number(slot.day_of_week),
          day_name: slot.day_name,
          start_time: slot.start_time,
          end_time: slot.end_time,
          start_time_label: slot.start_time_label,
          end_time_label: slot.end_time_label,
          window_label: slot.window_label,
          upcoming: {
            isoDate: upcoming.isoDate,
            dayName: upcoming.dayName,
            humanDate: upcoming.humanDate,
            fullDateLabel: upcoming.fullDateLabel,
            shortDateBadge: upcoming.shortDateBadge,
            startTime: upcoming.startTime,
            endTime: upcoming.endTime,
            windowLabel: upcoming.windowLabel,
            displayWithWindow: upcoming.displayWithWindow,
            isToday: upcoming.isToday,
            daysAhead: upcoming.daysAhead,
          },
          nextWeek: {
            isoDate: nextWeek.isoDate,
            dayName: nextWeek.dayName,
            humanDate: nextWeek.humanDate,
            fullDateLabel: nextWeek.fullDateLabel,
            shortDateBadge: nextWeek.shortDateBadge,
            startTime: nextWeek.startTime,
            endTime: nextWeek.endTime,
            windowLabel: nextWeek.windowLabel,
            displayWithWindow: nextWeek.displayWithWindow,
            isToday: false,
            daysAhead: nextWeek.daysAhead,
          },
        };
      })
      .filter(Boolean)
      .sort(
        (a, b) =>
          a.upcoming.daysAhead - b.upcoming.daysAhead ||
          String(a.start_time).localeCompare(String(b.start_time)) ||
          String(a.end_time).localeCompare(String(b.end_time))
      );

    const canManageDeliverySettings = Boolean(
      scope.login === "master" ||
        (scope.accessdata &&
          scope.accessdata.roll &&
          scope.accessdata.roll.delivery_settings &&
          String(scope.accessdata.roll.delivery_settings).includes("read"))
    );

    const dayGroupMap = new Map();
    for (const item of enrichedSchedules) {
      const dow = Number(item.day_of_week);
      if (!dayGroupMap.has(dow)) {
        dayGroupMap.set(dow, {
          day_of_week: dow,
          day_sort: dow === 0 ? 7 : dow,
          day_name: item.day_name,
          earliest_days_ahead: item.upcoming.daysAhead,
          upcoming_badge: item.upcoming.shortDateBadge,
          upcoming_iso_date: item.upcoming.isoDate,
          is_today: Boolean(item.upcoming.isToday),
          slot_count: 0,
          slots: [],
        });
      }
      const grp = dayGroupMap.get(dow);
      grp.slots.push(item);
      grp.slot_count += 1;
      if (item.upcoming.daysAhead < grp.earliest_days_ahead) {
        grp.earliest_days_ahead = item.upcoming.daysAhead;
        grp.upcoming_badge = item.upcoming.shortDateBadge;
        grp.upcoming_iso_date = item.upcoming.isoDate;
        grp.is_today = Boolean(item.upcoming.isToday);
      }
    }

    const scheduleDays = Array.from(dayGroupMap.values())
      .map((grp) => {
        grp.slots.sort(
          (a, b) =>
            String(a.start_time).localeCompare(String(b.start_time)) ||
            String(a.end_time).localeCompare(String(b.end_time)) ||
            Number(a.id) - Number(b.id)
        );
        return grp;
      })
      .sort((a, b) => a.earliest_days_ahead - b.earliest_days_ahead || a.day_sort - b.day_sort);

    return res.status(200).json({
      success: true,
      storeId,
      schedules: enrichedSchedules,
      scheduleDays,
      canManageDeliverySettings,
    });
  } catch (error) {
    console.error("GET /order/delivery-requests/store-schedules/:storeId error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load store delivery schedules.",
      schedules: [],
      scheduleDays: [],
    });
  }
});

// 7b. Admin / Staff: Live Zip-Code Driver Auto-Match Preview for Accept Delivery Request modal
router.get("/delivery-requests/:id/driver-preview", auth, async (req, res) => {
  try {
    await ensureDeliveryRequestsSchema();
    await ensureDeliveryAssignmentSchema();
    const scope = await resolveAdminDeliveryRequestsScope(req);
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({
        success: false,
        message: scope.message || "You are not authorized to preview delivery drivers.",
      });
    }

    const reqId = parseInt(req.params.id, 10) || 0;
    if (reqId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid delivery request ID." });
    }

    const rows = await mySqlQury(
      `SELECT dr.id, dr.order_id, dr.store_id, dr.customer_id, dr.requested_date, dr.delivery_address,
              COALESCE(c.zipcode, '') AS customer_zipcode,
              COALESCE(c.address, '') AS customer_address,
              COALESCE(c.city, '') AS customer_city,
              COALESCE(c.state, '') AS customer_state,
              o.delivery_man_id
       FROM tbl_delivery_requests dr
       LEFT JOIN tbl_order o ON dr.order_id = o.id
       LEFT JOIN tbl_customer c ON dr.customer_id = c.id
       WHERE dr.id = ?
       LIMIT 1`,
      [reqId]
    );
    if (!rows || rows.length === 0) {
      return res.status(404).json({ success: false, message: "Delivery request not found." });
    }
    const r = rows[0];
    if (scope.login !== "master" && scope.scopedStoreId && String(r.store_id) !== String(scope.scopedStoreId)) {
      return res.status(403).json({ success: false, message: "Access denied for another store." });
    }

    const overrideAddress =
      req.query.address !== undefined && String(req.query.address).trim() !== ""
        ? String(req.query.address).trim()
        : String(r.delivery_address || "").trim();
    const resolvedZip = extractZipCodeFromAddress(overrideAddress, r.customer_zipcode || "");
    const targetDateIso =
      req.query.delivery_date && /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.delivery_date).trim())
        ? String(req.query.delivery_date).trim()
        : toLocalIsoDate(r.requested_date);

    const [autoMatch, driverGroups] = await Promise.all([
      findBestDeliveryManByZip({
        storeId: Number(r.store_id),
        zipcode: resolvedZip,
        deliveryDateIso: targetDateIso,
      }),
      getStoreDriversWithMatchMeta({
        storeId: Number(r.store_id),
        customerZip: resolvedZip,
        deliveryDateIso: targetDateIso,
      }),
    ]);

    return res.status(200).json({
      success: true,
      resolvedZip,
      currentAssignedDriverId: r.delivery_man_id ? Number(r.delivery_man_id) : null,
      autoMatch: {
        matched: Boolean(autoMatch.matched),
        matchType: autoMatch.matchType || null,
        matchedZipcode: autoMatch.matchedZipcode || resolvedZip || null,
        reason: autoMatch.reason || null,
        driver: autoMatch.driver
          ? {
              id: autoMatch.driver.id,
              full_name: autoMatch.driver.full_name,
              mobile_number: autoMatch.driver.mobile_number,
              vehicle_type: autoMatch.driver.vehicle_type,
              vehicle_number: autoMatch.driver.vehicle_number,
              zipcode: autoMatch.driver.zipcode,
              availability_status: autoMatch.driver.availability_status,
              availabilityMeta: autoMatch.driver.availabilityMeta,
              openDeliveryCount: autoMatch.driver.openDeliveryCount,
              dateDeliveryCount: autoMatch.driver.dateDeliveryCount,
            }
          : null,
      },
      zipMatches: driverGroups.zipMatches,
      otherDrivers: driverGroups.otherDrivers,
    });
  } catch (error) {
    console.error("GET /order/delivery-requests/:id/driver-preview error:", error);
    return res.status(500).json({ success: false, message: "Failed to preview delivery man match." });
  }
});

// 8. Admin / Staff: Accept a pending Delivery Request, update tbl_order, auto-assign Delivery Man by ZIP, and notify
router.post("/delivery-requests/:id/accept", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
    }
    await ensureDeliveryRequestsSchema();
    await ensureDeliveryAssignmentSchema();
    const scope = await resolveAdminDeliveryRequestsScope(req);
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }
    if (!scope.canAccept) {
      return res.status(403).json({ success: false, message: "You do not have permission to accept delivery requests." });
    }

    const reqId = parseInt(req.params.id, 10) || 0;
    if (reqId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid delivery request ID." });
    }

    const reqRows = await DataFind("SELECT * FROM tbl_delivery_requests WHERE id = ? LIMIT 1", [reqId]);
    if (!reqRows || reqRows.length === 0) {
      return res.status(404).json({ success: false, message: "Delivery request not found." });
    }
    const delivReq = reqRows[0];

    if (scope.login !== "master" && scope.scopedStoreId && String(delivReq.store_id) !== String(scope.scopedStoreId)) {
      return res.status(403).json({ success: false, message: "You are not authorized to accept requests for another store." });
    }

    if (String(delivReq.status) !== "submitted") {
      const msg =
        String(delivReq.status) === "accepted"
          ? `Delivery request for Order #${delivReq.order_code} has already been accepted.`
          : `Delivery request for Order #${delivReq.order_code} cannot be accepted in its current status (${delivReq.status}).`;
      return res.status(400).json({ success: false, message: msg });
    }

    const ordRows = await DataFind("SELECT * FROM tbl_order WHERE id = ? LIMIT 1", [delivReq.order_id]);
    if (!ordRows || ordRows.length === 0) {
      return res.status(404).json({ success: false, message: "Associated order not found." });
    }
    const order = ordRows[0];

    const ordStatusNum = Number(order.order_status);
    if (ordStatusNum === 4 || ordStatusNum === 5 || ordStatusNum === 6 || String(order.is_delivered || "0") === "1") {
      return res.status(400).json({
        success: false,
        message: `Order #${order.order_id} is already delivered, returned, or cancelled.`,
      });
    }

    const rawSettingId = req.body.delivery_setting_id;
    if (Array.isArray(rawSettingId)) {
      return res.status(400).json({
        success: false,
        message: "Please select only one delivery day and time slot.",
      });
    }
    const rawSettingStr =
      rawSettingId !== undefined && rawSettingId !== null ? String(rawSettingId).trim() : "";
    if (rawSettingStr.includes(",") || rawSettingStr.includes(";")) {
      return res.status(400).json({
        success: false,
        message: "Please select only one delivery day and time slot.",
      });
    }

    const hasSettingId = rawSettingStr !== "";
    const reqDate = req.body.delivery_date !== undefined ? String(req.body.delivery_date).trim() : "";
    const reqTime = req.body.delivery_time !== undefined ? String(req.body.delivery_time).trim() : "";

    let finalDeliveryDateTime = null;
    let finalDeliverySettingId = delivReq.delivery_setting_id ? Number(delivReq.delivery_setting_id) : null;
    let finalDeliveryTimeWindow = delivReq.requested_time_window || null;
    let humanDeliveryStr = "";

    if (hasSettingId) {
      const parsedSettingId = parseInt(rawSettingStr, 10);
      if (isNaN(parsedSettingId) || parsedSettingId <= 0 || String(parsedSettingId) !== rawSettingStr) {
        return res.status(400).json({ success: false, message: "Invalid delivery schedule selected." });
      }

      const slotRows = await mySqlQury(
        "SELECT * FROM tbl_delivery_settings WHERE id = ? AND store_id = ? AND status = 1 LIMIT 1",
        [parsedSettingId, Number(order.store_id)]
      );
      if (!slotRows || slotRows.length === 0) {
        return res.status(400).json({
          success: false,
          message: "Selected delivery schedule is inactive or does not belong to this store.",
        });
      }

      const slot = slotRows[0];
      finalDeliverySettingId = Number(slot.id);
      finalDeliveryTimeWindow = `${formatTime12h(slot.start_time)} – ${formatTime12h(slot.end_time)}`;

      if (reqDate) {
        const parsed = parseAdminScheduleDateTime(reqDate, slot.start_time);
        if (!parsed.valid) {
          return res.status(400).json({ success: false, message: parsed.message.replace("pick-up", "delivery") });
        }
        if (parsed.dateObj.getDay() !== Number(slot.day_of_week)) {
          return res.status(400).json({
            success: false,
            message: `Selected date (${reqDate}) does not match the ${slot.day_name} delivery schedule.`,
          });
        }
        const todayIso = extractLocalDateIso(new Date());
        if (reqDate < todayIso) {
          return res.status(400).json({
            success: false,
            message: "Confirmed delivery date cannot be in the past.",
          });
        }
        finalDeliveryDateTime = parsed.mysqlDateTime;
        humanDeliveryStr = formatDeliveryDateWithWindow(parsed.dateObj, finalDeliveryTimeWindow);
      } else {
        const weekOffset = Math.max(0, Math.min(4, parseInt(req.body.week_offset, 10) || 0));
        const calc = calculateNextDeliveryOccurrence(slot, new Date(), weekOffset);
        if (!calc) {
          return res.status(400).json({
            success: false,
            message: "Unable to calculate date for the selected delivery schedule.",
          });
        }
        finalDeliveryDateTime = calc.mysqlDateTime;
        humanDeliveryStr = formatDeliveryDateWithWindow(calc.dateObj, finalDeliveryTimeWindow);
      }
    } else if (reqDate && reqTime) {
      const parsed = parseAdminScheduleDateTime(reqDate, reqTime);
      if (!parsed.valid) {
        return res.status(400).json({ success: false, message: parsed.message.replace("pick-up", "delivery") });
      }
      const todayIso = extractLocalDateIso(new Date());
      if (reqDate < todayIso) {
        return res.status(400).json({
          success: false,
          message: "Confirmed delivery date cannot be in the past.",
        });
      }
      finalDeliverySettingId = null;
      finalDeliveryDateTime = parsed.mysqlDateTime;
      finalDeliveryTimeWindow = formatTime12h(reqTime.slice(0, 5));
      humanDeliveryStr = formatHumanDateTime(parsed.dateObj);
    } else {
      // Fall back to customer's originally requested schedule
      const fallbackDateIso = toLocalIsoDate(delivReq.requested_date);
      const fallbackStart = String(delivReq.requested_start_time || "09:00").slice(0, 5);
      finalDeliveryDateTime = `${fallbackDateIso} ${fallbackStart}:00`;
      humanDeliveryStr = formatDeliveryDateWithWindow(finalDeliveryDateTime, finalDeliveryTimeWindow);
    }

    const finalAddress =
      req.body.delivery_address !== undefined && String(req.body.delivery_address).trim() !== ""
        ? truncateText(req.body.delivery_address, 255)
        : truncateText(delivReq.delivery_address || order.delivery_address || "", 255);
    const adminNote = req.body.note !== undefined ? truncateText(req.body.note, 255) : "";
    const staffName = scope.accessdata?.topbardata?.name || "Staff";
    const senderActorId = scope.accessdata?.topbardata?.id || scope.userId;

    // Pre-fetch customer so we have customer.zipcode ready for zip-code auto-matching inside transaction
    const preCustRows =
      order.customer_id && String(order.customer_id) !== "0"
        ? await DataFind("SELECT * FROM tbl_customer WHERE id = ? LIMIT 1", [order.customer_id])
        : [];
    const preCustomer = (preCustRows && preCustRows[0]) || null;
    const resolvedCustomerZip = extractZipCodeFromAddress(finalAddress, preCustomer?.zipcode || "");
    const finalDeliveryDateIso = toLocalIsoDate(finalDeliveryDateTime);

    const rawOverrideDriver =
      req.body.delivery_man_id !== undefined && req.body.delivery_man_id !== null
        ? String(req.body.delivery_man_id).trim()
        : "auto";
    const isExplicitManualDriver =
      rawOverrideDriver !== "" &&
      rawOverrideDriver.toLowerCase() !== "auto" &&
      rawOverrideDriver !== "0";
    const isExplicitUnassigned = rawOverrideDriver === "0";

    let assignedDriver = null;
    let assignmentMode = "unassigned";
    let assignmentReason = null;
    let assignmentMatchType = null;

    // Atomic transaction: accept delivery request + update tbl_order delivery schedule + auto/manual driver assignment
    const txConn = await conn.promise().getConnection();
    try {
      await txConn.beginTransaction();
      const [reqUpd] = await txConn.query(
        `UPDATE tbl_delivery_requests
         SET status = 'accepted',
             confirmed_delivery_setting_id = ?,
             confirmed_date = ?,
             confirmed_time_window = ?,
             delivery_address = ?,
             admin_note = ?,
             decided_by = ?,
             decided_by_name = ?,
             decided_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = 'submitted'`,
        [
          finalDeliverySettingId,
          finalDeliveryDateTime,
          finalDeliveryTimeWindow,
          finalAddress || null,
          adminNote || null,
          Number(senderActorId) || null,
          truncateText(staffName, 100),
          reqId,
        ]
      );
      if (!reqUpd || reqUpd.affectedRows === 0) {
        await txConn.rollback();
        return res.status(409).json({
          success: false,
          message: "This delivery request could not be accepted because its status changed concurrently.",
        });
      }

      await txConn.query(
        `UPDATE tbl_order
         SET delivery_date = ?,
             delivery_setting_id = ?,
             delivery_time_window = ?,
             delivery_address = ?
         WHERE id = ?`,
        [
          finalDeliveryDateTime,
          finalDeliverySettingId,
          finalDeliveryTimeWindow,
          finalAddress || order.delivery_address || null,
          order.id,
        ]
      );

      if (isExplicitManualDriver) {
        const manualDriverId = parseInt(rawOverrideDriver, 10) || 0;
        const [manualRows] = await txConn.query(
          `SELECT * FROM tbl_delivery_men
           WHERE id = ? AND store_id = ? AND delet_flage = 0 AND status = 1
           LIMIT 1`,
          [manualDriverId, Number(order.store_id)]
        );
        if (!manualRows || manualRows.length === 0) {
          await txConn.rollback();
          return res.status(400).json({
            success: false,
            message: "Selected delivery man is inactive or does not belong to this store.",
          });
        }
        assignedDriver = manualRows[0];
        assignmentMode = "manual";
        await assignDeliveryManToOrder({
          orderId: order.id,
          deliveryManId: assignedDriver.id,
          mode: "manual",
          assignedById: senderActorId,
          matchedZipcode: resolvedCustomerZip || null,
          deliveryRequestId: reqId,
          txConn,
        });
      } else if (isExplicitUnassigned) {
        assignmentMode = "unassigned";
        assignmentReason = "Left unassigned by admin.";
        await assignDeliveryManToOrder({
          orderId: order.id,
          deliveryManId: null,
          mode: "manual",
          assignedById: senderActorId,
          matchedZipcode: resolvedCustomerZip || null,
          deliveryRequestId: reqId,
          txConn,
        });
      } else {
        // Default: Auto-assign Delivery Man by matching Customer Zip Code
        const autoMatch = await findBestDeliveryManByZip({
          storeId: Number(order.store_id),
          zipcode: resolvedCustomerZip,
          deliveryDateIso: finalDeliveryDateIso,
          txConn,
        });
        if (autoMatch.matched && autoMatch.driver) {
          assignedDriver = autoMatch.driver;
          assignmentMode = "auto_zip";
          assignmentMatchType = autoMatch.matchType;
          await assignDeliveryManToOrder({
            orderId: order.id,
            deliveryManId: assignedDriver.id,
            mode: "auto_zip",
            assignedById: senderActorId,
            matchedZipcode: autoMatch.matchedZipcode || resolvedCustomerZip || null,
            deliveryRequestId: reqId,
            txConn,
          });
        } else {
          assignmentMode = "unassigned";
          assignmentReason = autoMatch.reason || "No active delivery man matched the customer's zip code.";
          await txConn.query(
            `UPDATE tbl_delivery_requests
             SET assigned_delivery_man_id = NULL,
                 assignment_mode = 'unassigned',
                 matched_zipcode = ?
             WHERE id = ?`,
            [resolvedCustomerZip || null, reqId]
          );
        }
      }

      await txConn.commit();
    } catch (txErr) {
      await txConn.rollback().catch(() => {});
      throw txErr;
    } finally {
      txConn.release();
    }

    const [updatedOrderRows, updatedReqRows, storeRows, masterRows] = await Promise.all([
      DataFind("SELECT * FROM tbl_order WHERE id = ? LIMIT 1", [order.id]),
      DataFind("SELECT * FROM tbl_delivery_requests WHERE id = ? LIMIT 1", [reqId]),
      order.store_id
        ? DataFind("SELECT * FROM tbl_store WHERE id = ? LIMIT 1", [order.store_id])
        : Promise.resolve([]),
      DataFind("SELECT * FROM tbl_master_shop WHERE id = 1 LIMIT 1"),
    ]);

    const acceptedOrder = (updatedOrderRows && updatedOrderRows[0]) || {
      ...order,
      delivery_date: finalDeliveryDateTime,
      delivery_setting_id: finalDeliverySettingId,
      delivery_time_window: finalDeliveryTimeWindow,
      delivery_address: finalAddress,
      delivery_man_id: assignedDriver ? assignedDriver.id : null,
      delivery_assignment_mode: assignedDriver ? assignmentMode : null,
    };
    const acceptedReq = (updatedReqRows && updatedReqRows[0]) || {
      ...delivReq,
      status: "accepted",
      confirmed_date: finalDeliveryDateTime,
      confirmed_time_window: finalDeliveryTimeWindow,
      delivery_address: finalAddress,
      admin_note: adminNote,
      assigned_delivery_man_id: assignedDriver ? assignedDriver.id : null,
      assignment_mode: assignmentMode,
      matched_zipcode: resolvedCustomerZip || null,
    };
    const customer = preCustomer;
    const storeObj = (storeRows && storeRows[0]) || null;
    const masterObj = (masterRows && masterRows[0]) || (scope.accessdata?.masterstore || {});

    const todayDateStr = extractLocalDateIso(new Date());
    await recordPortalNotification(
      acceptedOrder.order_id,
      todayDateStr,
      senderActorId,
      acceptedOrder.customer_id,
      `Your delivery request for Order #${acceptedOrder.order_id} has been CONFIRMED! Delivery: ${humanDeliveryStr}.`
    );
    await recordPortalNotification(
      acceptedOrder.order_id,
      todayDateStr,
      senderActorId,
      acceptedOrder.store_id,
      `Delivery Request for #${acceptedOrder.order_id} accepted by ${staffName} (${humanDeliveryStr})${assignedDriver ? ` — Assigned to ${assignedDriver.full_name}` : " — Unassigned"}.`
    );
    const delivDriverAlertText = assignedDriver
      ? `Delivery Assigned: Order #${acceptedOrder.order_id} (${humanDeliveryStr}) — ${finalAddress || "See order details"}.`
      : "";
    if (assignedDriver && assignedDriver.admin_id) {
      await recordPortalNotification(
        acceptedOrder.order_id,
        todayDateStr,
        senderActorId,
        assignedDriver.admin_id,
        delivDriverAlertText
      );
    }

    broadcastCalendarChange({
      action: "order_updated",
      order_id: acceptedOrder.id,
      order_code: acceptedOrder.order_id,
      store_id: acceptedOrder.store_id,
      delivery_request_id: reqId,
      delivery_man_id: assignedDriver ? assignedDriver.id : null,
      is_delivery_request_accepted: true,
      ...(assignedDriver && assignedDriver.admin_id
        ? {
            is_driver_assignment_alert: true,
            driver_admin_id: Number(assignedDriver.admin_id),
            driver_id: Number(assignedDriver.id),
            assignment_leg: "delivery",
            notification_text: delivDriverAlertText,
            target_url: `/order/view/${acceptedOrder.id}`,
            date: todayDateStr,
          }
        : {}),
    });

    const openwaCfg = await resolveOpenWaConfig(storeObj || acceptedOrder.store_id, masterObj);
    const waMessage = formatWhatsAppDeliveryAcceptedMessage({
      order: acceptedOrder,
      deliveryRequest: acceptedReq,
      customer,
      store: storeObj,
      master: masterObj,
    });
    const rawPhone = customer?.number ? String(customer.number).trim() : "";
    const waNumber = formatWhatsAppNumber(rawPhone, openwaCfg.defaultCountryCode);
    const waUrl = buildWhatsAppSendUrl(waNumber, waMessage);

    let notifResult = {
      sentEmail: false,
      sentSms: false,
      sentWhatsapp: false,
      sentPush: false,
      emailError: null,
      smsError: null,
      whatsappError: null,
    };
    let driverNotifResult = null;
    try {
      const [custRes, drvRes] = await Promise.all([
        dispatchCustomerNotification({
          eventKey: "delivery_request_accepted",
          storeId: acceptedOrder.store_id,
          customerId: acceptedOrder.customer_id,
          orderId: acceptedOrder.id,
          accessdata: scope.accessdata,
          triggeredBy: staffName,
          sourcePage: "delivery_requests",
          sendAllChannels: true,
          extraData: {
            whatsappText: waMessage,
            deliveryDateDisplay: humanDeliveryStr,
            deliveryAddress: finalAddress,
          },
        }),
        assignedDriver
          ? notifyAssignedDeliveryMan({
              storeId: acceptedOrder.store_id,
              storeObj,
              masterObj,
              order: acceptedOrder,
              driver: assignedDriver,
              customer,
              deliveryAddress: finalAddress,
              deliveryDateDisplay: humanDeliveryStr,
              mode: assignmentMode,
              matchedZipcode: resolvedCustomerZip,
              triggeredBy: staffName,
              sourcePage: "delivery_requests",
            }).catch((e) => ({
              whatsappSent: false,
              emailSent: false,
              whatsappError: e.message,
              emailError: e.message,
            }))
          : Promise.resolve(null),
      ]);
      notifResult = custRes || notifResult;
      driverNotifResult = drvRes;
    } catch (notifErr) {
      console.error("Delivery acceptance notification dispatch error:", notifErr.message);
      notifResult = {
        sentEmail: false,
        sentSms: false,
        sentWhatsapp: false,
        sentPush: false,
        emailError: notifErr.message,
        smsError: notifErr.message,
        whatsappError: notifErr.message,
        error: notifErr.message,
      };
    }

    const whatsappSent = Boolean(notifResult?.sentWhatsapp);
    const whatsappError = notifResult?.whatsappError || null;

    return res.status(200).json({
      success: true,
      message: assignedDriver
        ? `Delivery request for Order #${acceptedOrder.order_id} confirmed for ${humanDeliveryStr} and assigned to ${assignedDriver.full_name}.`
        : `Delivery request for Order #${acceptedOrder.order_id} confirmed for ${humanDeliveryStr} (no driver auto-matched for ZIP ${resolvedCustomerZip || "N/A"}).`,
      deliveryRequestId: reqId,
      orderId: acceptedOrder.id,
      orderCode: acceptedOrder.order_id,
      confirmedDeliveryDisplay: humanDeliveryStr,
      deliveryTimeWindow: finalDeliveryTimeWindow,
      deliverySettingId: finalDeliverySettingId,
      driverAssignment: {
        assigned: Boolean(assignedDriver),
        mode: assignmentMode,
        matchType: assignmentMatchType,
        matchedZipcode: resolvedCustomerZip || null,
        reason: assignmentReason,
        driver: assignedDriver
          ? {
              id: Number(assignedDriver.id),
              full_name: assignedDriver.full_name,
              mobile_number: assignedDriver.mobile_number,
              whatsapp_number: assignedDriver.whatsapp_number || "",
              email: assignedDriver.email || "",
              vehicle_type: assignedDriver.vehicle_type || "",
              vehicle_number: assignedDriver.vehicle_number || "",
              zipcode: assignedDriver.zipcode || "",
            }
          : null,
        notifications: driverNotifResult,
      },
      notifications: {
        emailSent: Boolean(notifResult?.sentEmail),
        emailError: notifResult?.emailError || null,
        smsSent: Boolean(notifResult?.sentSms),
        smsError: notifResult?.smsError || null,
        whatsappSent,
        whatsappVia: whatsappSent ? "openwa" : (waUrl ? "wa_fallback" : "none"),
        whatsappFallbackRequired: Boolean(!whatsappSent && waUrl),
        whatsappError,
        pushSent: Boolean(notifResult?.sentPush),
        skipped: Boolean(notifResult?.skipped),
        error: notifResult?.error || null,
      },
      whatsapp: {
        customerName: formatCustomerName(customer),
        customerEmail: customer?.email || "",
        phone: rawPhone,
        waNumber,
        waUrl,
        message: waMessage,
      },
    });
  } catch (error) {
    console.error("POST /order/delivery-requests/:id/accept error:", error);
    return res.status(500).json({ success: false, message: "Server error accepting delivery request." });
  }
});

// 9. Admin / Staff: Decline a pending Delivery Request (order stays Ready To deliver so customer can re-request)
router.post("/delivery-requests/:id/reject", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "Database writes are disabled in demo mode." });
    }
    await ensureDeliveryRequestsSchema();
    const scope = await resolveAdminDeliveryRequestsScope(req);
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }
    if (!scope.canAccept) {
      return res.status(403).json({ success: false, message: "You do not have permission to decline delivery requests." });
    }

    const reqId = parseInt(req.params.id, 10) || 0;
    if (reqId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid delivery request ID." });
    }

    const reqRows = await DataFind("SELECT * FROM tbl_delivery_requests WHERE id = ? LIMIT 1", [reqId]);
    if (!reqRows || reqRows.length === 0) {
      return res.status(404).json({ success: false, message: "Delivery request not found." });
    }
    const delivReq = reqRows[0];

    if (scope.login !== "master" && scope.scopedStoreId && String(delivReq.store_id) !== String(scope.scopedStoreId)) {
      return res.status(403).json({ success: false, message: "You are not authorized to decline requests for another store." });
    }

    if (String(delivReq.status) !== "submitted") {
      return res.status(400).json({
        success: false,
        message: `Delivery request for Order #${delivReq.order_code} is no longer in Submitted state.`,
      });
    }

    const rejectReason = truncateText(req.body.reason || "Requested slot unavailable", 200) || "Requested slot unavailable";
    const staffName = scope.accessdata?.topbardata?.name || "Staff";
    const senderActorId = scope.accessdata?.topbardata?.id || scope.userId;

    const updateRes = await FullDataInsert(
      `UPDATE tbl_delivery_requests
       SET status = 'declined',
           decline_reason = ?,
           decided_by = ?,
           decided_by_name = ?,
           decided_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status = 'submitted'`,
      [rejectReason, Number(senderActorId) || null, truncateText(staffName, 100), reqId]
    );

    if (updateRes === -1 || !updateRes || updateRes.affectedRows === 0) {
      return res.status(409).json({
        success: false,
        message: "Could not decline request because its status changed concurrently.",
      });
    }

    const reqIso = toLocalIsoDate(delivReq.requested_date);
    const requestedDisplay = formatDeliveryDateWithWindow(
      reqIso ? `${reqIso} ${String(delivReq.requested_start_time || "09:00").slice(0, 5)}:00` : null,
      delivReq.requested_time_window
    );

    const todayDateStr = extractLocalDateIso(new Date());
    await recordPortalNotification(
      delivReq.order_code,
      todayDateStr,
      senderActorId,
      delivReq.customer_id,
      `Your delivery request for Order #${delivReq.order_code} (${requestedDisplay}) was declined. Reason: ${rejectReason}. Please select another slot.`
    );
    await recordPortalNotification(
      delivReq.order_code,
      todayDateStr,
      senderActorId,
      delivReq.store_id,
      `Delivery Request for #${delivReq.order_code} declined by ${staffName}. Reason: ${rejectReason}`
    );

    broadcastCalendarChange({
      action: "order_updated",
      order_id: delivReq.order_id,
      order_code: delivReq.order_code,
      store_id: delivReq.store_id,
      delivery_request_id: reqId,
      is_delivery_request_rejected: true,
    });

    let notifResult = { sentEmail: false, sentSms: false, sentWhatsapp: false };
    try {
      notifResult = await dispatchCustomerNotification({
        eventKey: "delivery_request_declined",
        storeId: delivReq.store_id,
        customerId: delivReq.customer_id,
        orderId: delivReq.order_id,
        accessdata: scope.accessdata,
        triggeredBy: staffName,
        sourcePage: "delivery_requests",
        sendAllChannels: true,
        extraData: {
          cancelReason: rejectReason,
          deliveryDateDisplay: requestedDisplay,
          deliveryAddress: delivReq.delivery_address || "",
        },
      });
    } catch (notifErr) {
      console.error("Delivery reject notification error:", notifErr.message);
    }

    return res.status(200).json({
      success: true,
      message: `Delivery request for Order #${delivReq.order_code} has been declined. Customer has been notified to pick another slot.`,
      notifications: {
        emailSent: Boolean(notifResult?.sentEmail),
        smsSent: Boolean(notifResult?.sentSms),
        whatsappSent: Boolean(notifResult?.sentWhatsapp),
      },
    });
  } catch (error) {
    console.error("POST /order/delivery-requests/:id/reject error:", error);
    return res.status(500).json({ success: false, message: "Server error declining delivery request." });
  }
});

router.buildOrderListQuery = buildOrderListQuery;
module.exports = router;
