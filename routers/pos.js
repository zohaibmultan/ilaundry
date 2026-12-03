const express = require("express");
const router = express.Router();
const fs = require("fs");
const path = require("path");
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
} = require("../middelwer/databaseQurey");
const { paginateDataTable } = require("../middelwer/dataTableHelper");
const {
  getEffectiveReadySchedule,
  calculateReadyDateTime,
} = require("../middelwer/readyScheduleHelper");
const {
  attachPosImageMeta,
  getEffectivePosImageSize,
  getEffectiveShowPosAddonTotal,
} = require("../middelwer/posImageHelper");
const {
  getActiveGenders,
  resolveActiveGender,
} = require("../middelwer/genderHelper");
const {
  parseItemAddons,
  calculateItemAddonLineTotal,
  recalcCartAddonAndTotals,
  recalcOrderAddonAndTotals,
} = require("../middelwer/itemAddonsHelper");
const {
  broadcastCalendarChange,
} = require("../middelwer/calendarBroadcaster");
const {
  dispatchCustomerNotification,
  isRoutePickupOrderType,
  getOrderCommunicationLogs,
  hasOrderChannelAlreadySent,
  recordCommunicationLog,
  resolveCustomerCommunicationPreference,
} = require("../services/notificationService");
const OrderTypes = require("../public/js/shared/orderTypes");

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

function formatMySQLDateTime(d, fallbackTime = "16:00:00") {
  if (!d) return null;
  if (typeof d === "string") {
    let trimmed = d.trim();
    if (trimmed.includes(" ") || trimmed.includes("T")) {
      let dt = new Date(trimmed);
      if (!isNaN(dt.getTime())) {
        let Y = dt.getFullYear();
        let M = String(dt.getMonth() + 1).padStart(2, "0");
        let D = String(dt.getDate()).padStart(2, "0");
        let H = String(dt.getHours()).padStart(2, "0");
        let m = String(dt.getMinutes()).padStart(2, "0");
        let s = String(dt.getSeconds()).padStart(2, "0");
        return `${Y}-${M}-${D} ${H}:${m}:${s}`;
      }
    } else {
      let t = fallbackTime.trim();
      if (t.length === 5) t += ":00";
      return `${trimmed} ${t}`;
    }
  } else if (d instanceof Date && !isNaN(d.getTime())) {
    let Y = d.getFullYear();
    let M = String(d.getMonth() + 1).padStart(2, "0");
    let D = String(d.getDate()).padStart(2, "0");
    let H = String(d.getHours()).padStart(2, "0");
    let m = String(d.getMinutes()).padStart(2, "0");
    let s = String(d.getSeconds()).padStart(2, "0");
    return `${Y}-${M}-${D} ${H}:${m}:${s}`;
  }
  return String(d);
}

const GARMENT_COLOR_HEX_MAP = {
  black: "#000000",
  white: "#FFFFFF",
  gray: "#808080",
  charcoal: "#36454F",
  navy: "#000080",
  blue: "#2563EB",
  "light blue": "#93C5FD",
  red: "#DC2626",
  burgundy: "#800020",
  pink: "#F472B6",
  purple: "#800080",
  lavender: "#E6E6FA",
  green: "#16A34A",
  olive: "#808000",
  yellow: "#EAB308",
  orange: "#F97316",
  brown: "#8B4513",
  beige: "#F5F5DC",
  cream: "#FFFDD0",
  khaki: "#C3B091",
  "multi-color": "#EF4444",
  other: "#94A3B8",
  unknown: "#64748B"
};

function resolveColorHex(colorName) {
  if (!colorName) return null;
  const lower = String(colorName).trim().toLowerCase();
  return GARMENT_COLOR_HEX_MAP[lower] || (colorName.startsWith("#") ? colorName : null);
}

const { generateOrderId } = require("../middelwer/orderIdHelper");

async function idfororder(storeId) {
  return await generateOrderId(storeId);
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

async function getOrCreateWalkInCustomer(storeId, req) {
  if (!storeId || storeId == "0" || storeId == "") return null;
  let walk = await DataFind(
    `SELECT * FROM tbl_customer WHERE store_ID = '${storeId}' AND approved = 1 AND delet_flage = 0 AND (username IS NULL OR username = '' OR name LIKE '%Walk%in%') ORDER BY id ASC LIMIT 1`,
  );
  if (walk && walk.length > 0) {
    return walk[0];
  }
  // Create walk-in customer for this store
  await DataInsert(
    `tbl_customer`,
    `name, store_ID, reffstore, approved, delet_flage`,
    `'Walk in customer', '${storeId}', '${storeId}', 1, 0`,
    req ? req.hostname : "",
    req ? req.protocol : "",
  );
  walk = await DataFind(
    `SELECT * FROM tbl_customer WHERE store_ID = '${storeId}' AND approved = 1 AND delet_flage = 0 AND (username IS NULL OR username = '' OR name LIKE '%Walk%in%') ORDER BY id ASC LIMIT 1`,
  );
  return walk && walk.length > 0 ? walk[0] : null;
}

async function getStoreScopedCustomers(storeId, includeWalkIn = true) {
  if (!storeId || storeId == "0" || storeId == "") return [];
  const walkInFilter = includeWalkIn
    ? ""
    : " AND (tbl_customer.username IS NOT NULL AND tbl_customer.username != '' AND (tbl_customer.name NOT LIKE '%Walk%in%' OR tbl_customer.name IS NULL)) ";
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
    FROM 
      tbl_customer
    LEFT JOIN 
      tbl_store ON tbl_customer.store_ID = tbl_store.id
    LEFT JOIN
      tbl_communication_preferences ON tbl_customer.communication_preference_id = tbl_communication_preferences.id
    LEFT JOIN (
      SELECT 
        customer_id,
        COUNT(id) AS total_orders,
        COALESCE(SUM(CASE WHEN balance_amount > 0 THEN 1 ELSE 0 END), 0) AS unpaid_orders,
        COALESCE(SUM(CASE WHEN balance_amount > 0 THEN balance_amount ELSE 0 END), 0) AS unpaid_amount
      FROM tbl_order
      GROUP BY customer_id
    ) ord_stats ON ord_stats.customer_id = tbl_customer.id
    WHERE 
      tbl_customer.approved = 1 
      AND tbl_customer.delet_flage = 0 
      AND tbl_customer.store_ID = '${storeId}'
      ${walkInFilter}
    ORDER BY (CASE WHEN tbl_customer.username IS NULL OR tbl_customer.username = '' OR tbl_customer.name LIKE '%Walk%in%' THEN 0 ELSE 1 END), tbl_customer.name ASC
  `);
}

router.get("/pos-2", auth, (req, res) => {
  return res.redirect("/pos-2");
});

router.get("/pos", auth, async (req, res) => {
  try {
    const customer = await DataFind(
      `SELECT COUNT(*) AS tot_cus FROM tbl_customer`,
    );
    if (customer[0].tot_cus == "0") {
      // const qury = `INSERT INTO tbl_customer (name,store_ID,reffstore,approved,delet_flage) VALUE ('Walk in customer','1', '1','1','0' )`;
      // await DataFind(qury);

      const customerInsert = await DataInsert(
        `tbl_customer`,
        `name, store_ID, reffstore, approved, delet_flage`,
        `'Walk in customer', '1', '1', '1', '0'`,
        req.hostname,
        req.protocol,
      );

      if (customerInsert == -1) {
        req.flash("error", process.env.dataerror || "Failed to initialize default customer");
        return res.redirect("/dashboard");
      }
    }

    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);

    var orderid = await idfororder();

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
      isMaster = false;

    if (
      accessdata.roll.rollType == "customer" &&
      accessdata.roll.pos.includes("read")
    ) {
      // customer login
      login = "customer";

      // 1. Fetch customer details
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
          : [{ id, name: "Customer", number: "", email: "", customer_type: "Counter & Counter" }];

      // 2. Resolve store: customer's store_ID -> reffstore -> token store -> fallback to first active store
      let resolvedStore =
        customerData.length > 0 &&
        customerData[0].store_ID &&
        String(customerData[0].store_ID) !== "0" &&
        String(customerData[0].store_ID).trim() !== ""
          ? String(customerData[0].store_ID)
          : customerData.length > 0 &&
              customerData[0].reffstore &&
              String(customerData[0].reffstore) !== "0" &&
              String(customerData[0].reffstore).trim() !== ""
            ? String(customerData[0].reffstore)
            : store && String(store) !== "0" && String(store).trim() !== ""
              ? String(store)
              : "";

      if (!resolvedStore) {
        const defaultStore = await DataFind(
          "SELECT id, name FROM tbl_store WHERE status=1 AND delete_flage=0 ORDER BY id ASC LIMIT 1",
        );
        resolvedStore =
          defaultStore.length > 0 ? String(defaultStore[0].id) : "1";
      }

      targetStoreId = resolvedStore;
      showStoreSelect = false;

      // 3. Fetch store details (name and tax)
      const storeDetails = await DataFind(
        `SELECT id, name, tax_percent FROM tbl_store WHERE id = '${targetStoreId}'`,
      );
      if (storeDetails.length > 0) {
        assignedStoreName = storeDetails[0].name;
      } else {
        assignedStoreName = "Main Store";
      }

      let taxValue =
        storeDetails.length > 0 ? storeDetails[0].tax_percent || 0 : 0;
      storeList = await DataFind(
        "SELECT id, name, override_rate_percent FROM tbl_store WHERE status=1 AND delete_flage=0",
      );

      // 4. Cart management and synchronization
      const cartdata = await DataFind(
        "SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
      );

      if (cartdata.length > 0 && cartdata[0].order_id && String(cartdata[0].store_id) === String(targetStoreId)) {
        orderid = cartdata[0].order_id;
      } else {
        orderid = await idfororder(targetStoreId);
      }

      if (cartdata.length > 0) {
        const currentCartStore = String(cartdata[0].store_id || "0");
        if (currentCartStore !== String(targetStoreId)) {
          // Store mismatch: clear items belonging to different/unassigned store
          if (
            cartdata[0].service_list_id &&
            cartdata[0].service_list_id !== "0"
          ) {
            const oldIds = cartdata[0].service_list_id
              .split(",")
              .filter((x) => x && x !== "0")
              .join(",");
            if (oldIds) {
              await DataDelete(
                "tbl_cart_servicelist",
                `id IN (${oldIds})`,
                req.hostname,
                req.protocol,
              );
            }
          }
          await DataUpdate(
            `tbl_cart`,
            `order_id='${orderid}', store_id='${targetStoreId}', customer_id='${id}', tax='${taxValue}', service_list_id='0', sub_total=0, addon_id=0, addon_price=0, extra_discount=0, coupon_id=0, coupon_discount=0, tax_amount=0, gross_total=0, paid_amount=0, balance=0`,
            `created_by='${loginas},${id}'`,
            req.hostname,
            req.protocol,
          );
        } else {
          // Same store: update order_id, tax, and customer_id
          await DataUpdate(
            `tbl_cart`,
            `order_id='${orderid}', tax='${taxValue}', store_id='${targetStoreId}', customer_id='${id}'`,
            `created_by='${loginas},${id}'`,
            req.hostname,
            req.protocol,
          );
        }
      } else {
        // Fresh cart insert
        await DataInsert(
          `tbl_cart`,
          `created_by, store_id, customer_id, order_id, tax`,
          `'${loginas},${id}', '${targetStoreId}', ${id}, '${orderid}', '${taxValue}'`,
          req.hostname,
          req.protocol,
        );
      }

      // Re-fetch updated cart
      cart = await DataFind(
        "SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
      );

      // 5. Load services & addons for customer's store
      service_list = await DataFind(
        "SELECT * FROM tbl_services WHERE status=0 AND store_ID=" +
          targetStoreId +
          " ORDER BY sequence_no ASC, id ASC",
      );
      addonlist = await DataFind(
        "SELECT * FROM tbl_addons WHERE status=0 AND store_ID=" + targetStoreId,
      );

      if (
        cart.length > 0 &&
        cart[0].service_list_id &&
        cart[0].service_list_id !== "0"
      ) {
        cartservice = await DataFind(
          "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
            cart[0].service_list_id +
            "')",
        );
      } else {
        cartservice = [];
      }
    } else {
      // admin, store user, or staff login
      const adminData = await DataFind(
        `SELECT store_ID, is_staff FROM tbl_admin WHERE id = ${id}`,
      );
      isStaff = adminData.length > 0 && adminData[0].is_staff != 0;
      const assignedStore =
        adminData.length > 0 &&
        adminData[0].store_ID &&
        String(adminData[0].store_ID) !== "0"
          ? String(adminData[0].store_ID)
          : store
            ? String(store)
            : "";
      const rolldetail = await DataFind(`
                                        SELECT
                                          sr.*, 
                                          r.roll_status, 
                                          r.rollType 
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
        rolldetail &&
        rolldetail.length > 0 &&
        rolldetail[0].rollType === "master" &&
        !isStaff &&
        (!adminData[0] ||
          !adminData[0].store_ID ||
          String(adminData[0].store_ID) === "0");

      const multiy = await DataFind(
        "SELECT type, customer_selection FROM tbl_master_shop",
      );
      ismulty = multiy[0].type == 1;
      storeList = await DataFind(
        "SELECT id, name, override_rate_percent FROM tbl_store WHERE status=1 AND delete_flage=0",
      );

      targetStoreId = 0;
      showStoreSelect = false;
      assignedStoreName = "";

      if (isMaster) {
        // Super Admin: Show store dropdown, start with unselected store ('0')
        showStoreSelect = true;
        login = "master";
        targetStoreId = 0;
        customerList = [];
        service_list = [];
        addonlist = [];
        cartservice = [];
      } else {
        // Store default user or Store Staff with POS permission: Lock to assignedStore!
        showStoreSelect = false;
        login = "store";
        targetStoreId = assignedStore;
        staffStoreId = assignedStore;

        if (assignedStore) {
          const sName = await DataFind(
            `SELECT name FROM tbl_store WHERE id = '${assignedStore}'`,
          );
          if (sName.length > 0) {
            assignedStoreName = sName[0].name;
            staffStoreName = sName[0].name;
          }
        }
      }

      let taxVal = 0;
      if (targetStoreId && targetStoreId != 0) {
        const taxData = await DataFind(
          "SELECT tax_percent FROM tbl_store WHERE id=" + targetStoreId,
        );
        taxVal = taxData.length > 0 ? taxData[0].tax_percent : 0;
      }

      const cartdata = await DataFind(
        "SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
      );
      if (cartdata.length > 0 && cartdata[0].order_id && String(cartdata[0].store_id) === String(targetStoreId)) {
        orderid = cartdata[0].order_id;
      } else if (targetStoreId && targetStoreId != 0) {
        orderid = await idfororder(targetStoreId);
      }
      if (cartdata.length > 0) {
        await DataUpdate(
          `tbl_cart`,
          `order_id='${orderid}', store_id='${targetStoreId}', tax=${taxVal}`,
          `created_by='${loginas},${id}'`,
          req.hostname,
          req.protocol,
        );
      } else {
        await DataInsert(
          `tbl_cart`,
          `created_by, order_id, store_id, tax, customer_id`,
          `'${loginas},${id}', '${orderid}', '${targetStoreId}', ${taxVal}, '0'`,
          req.hostname,
          req.protocol,
        );
      }

      cart = await DataFind(
        "SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
      );

      // Check if store has default walk-in customer enabled
      let isDefaultCustomerEnabled = true;
      if (targetStoreId && targetStoreId != 0) {
        const storeCheck = await DataFind(
          `SELECT default_customer_enabled FROM tbl_store WHERE id = '${targetStoreId}'`,
        );
        if (
          storeCheck.length > 0 &&
          (storeCheck[0].default_customer_enabled == 0 ||
            storeCheck[0].default_customer_enabled === "0")
        ) {
          isDefaultCustomerEnabled = false;
        }
      }

      // For store users & staff: auto-assign the Walk-in customer of targetStoreId ONLY if enabled
      if (!isMaster && targetStoreId && targetStoreId != 0) {
        if (isDefaultCustomerEnabled) {
          const walkinCustomer = await getOrCreateWalkInCustomer(
            targetStoreId,
            req,
          );
          if (walkinCustomer) {
            await DataUpdate(
              `tbl_cart`,
              `customer_id='${walkinCustomer.id}'`,
              `created_by='${loginas},${id}'`,
              req.hostname,
              req.protocol,
            );
            cart[0].customer_id = walkinCustomer.id;
          }
        } else {
          // Setting disabled: do NOT auto-assign walk-in customer. If current cart customer is a walk-in, clear it to 0.
          if (cart[0].customer_id && cart[0].customer_id != 0) {
            const currentCus = await DataFind(
              `SELECT id, username, name FROM tbl_customer WHERE id = '${cart[0].customer_id}'`,
            );
            if (
              currentCus.length > 0 &&
              (currentCus[0].username == null ||
                currentCus[0].username === "" ||
                (currentCus[0].name &&
                  currentCus[0].name.toLowerCase().includes("walk in")))
            ) {
              await DataUpdate(
                `tbl_cart`,
                `customer_id='0'`,
                `created_by='${loginas},${id}'`,
                req.hostname,
                req.protocol,
              );
              cart[0].customer_id = 0;
            }
          }
        }

        customerList = await getStoreScopedCustomers(
          targetStoreId,
          isDefaultCustomerEnabled,
        );
        service_list = await DataFind(
          "SELECT * FROM tbl_services WHERE status=0 AND store_ID=" +
            targetStoreId +
            " ORDER BY sequence_no ASC, id ASC",
        );
        addonlist = await DataFind(
          "SELECT * FROM tbl_addons WHERE status=0 AND store_ID=" +
            targetStoreId,
        );
        cartservice = await DataFind(
          "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
            cart[0].service_list_id +
            "')",
        );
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
    if (targetStoreId) {
      const spRows = await DataFind(
        `SELECT printing_server_url, invoice_printer_name, invoice_printer_format, tag_printer_name, tag_printer_format, silent_print_enabled, printer_auto_cut, printer_open_cash_drawer, printer_copies, override_rate_percent FROM tbl_store WHERE id = '${targetStoreId}' LIMIT 1`,
      );
      if (spRows.length > 0) {
        storePrinterConfig = spRows[0];
        if (spRows[0].override_rate_percent !== undefined && spRows[0].override_rate_percent !== null) {
          overrideRatePercent = parseFloat(spRows[0].override_rate_percent);
        }
      }
    }

    let categoryList = [];
    let subcategoryList = [];
    if (targetStoreId) {
      categoryList = await DataFind(`
        SELECT id, name, sequence_no 
        FROM tbl_service_category 
        WHERE store_ID = '${targetStoreId}' AND delete_flage = '0' AND status = '0' 
        ORDER BY sequence_no ASC, name ASC
      `);
      subcategoryList = await DataFind(`
        SELECT id, category_id, name, sequence_no 
        FROM tbl_service_subcategory 
        WHERE store_ID = '${targetStoreId}' AND delete_flage = '0' AND status = '0' 
        ORDER BY sequence_no ASC, name ASC
      `);
    }

    if (
      !cart[0].delivery_date ||
      String(cart[0].delivery_date).slice(0, 10) ===
        String(cart[0].order_date).slice(0, 10)
    ) {
      const autoReady = calculateReadyDateTime(
        cart[0].order_date || new Date(),
        readySchedule,
      );
      cart[0].delivery_date = autoReady.combinedTimestamp;
      await DataUpdate(
        `tbl_cart`,
        `delivery_date='${autoReady.combinedTimestamp}'`,
        `created_by='${loginas},${id}'`,
        req.hostname,
        req.protocol,
      );
    }

    const customer_types = await DataFind(
      "SELECT * FROM tbl_customer_type WHERE status = 1 ORDER BY id ASC",
    );
    const communication_preferences = await DataFind(
      "SELECT * FROM tbl_communication_preferences WHERE status = 1 ORDER BY sort_order ASC",
    ).catch(() => []);

    const posImageSize = await getEffectivePosImageSize(targetStoreId);
    const showPosAddonTotal = await getEffectiveShowPosAddonTotal(targetStoreId);
    await attachPosImageMeta(service_list, targetStoreId, posImageSize);
    const genderList = await getActiveGenders();

    res.render("pos", {
      posImageSize,
      showPosAddonTotal,
      genderList,
      storePrinterConfig,
      overrideRatePercent,
      canOverridePriceDiscount: canOverridePosPriceDiscount(accessdata),
      login,
      storeList,
      customer_types,
      communication_preferences: communication_preferences || [],
      service_list,
      categoryList,
      subcategoryList,
      ismulty,
      customerList,
      addonlist,
      cartservice,
      cart: cart[0],
      accessdata,
      readySchedule,
      isStaff: typeof isStaff !== "undefined" ? isStaff : false,
      staffStoreId: typeof staffStoreId !== "undefined" ? staffStoreId : null,
      staffStoreName:
        typeof staffStoreName !== "undefined" ? staffStoreName : "",
      showStoreSelect:
        typeof showStoreSelect !== "undefined" ? showStoreSelect : false,
      assignedStoreId: targetStoreId,
      assignedStoreName:
        typeof assignedStoreName !== "undefined" ? assignedStoreName : "",
      isMaster: typeof isMaster !== "undefined" ? isMaster : false,
      isDefaultCustomerEnabled:
        typeof isDefaultCustomerEnabled !== "undefined"
          ? isDefaultCustomerEnabled
          : true,
      language: req.language_data,
      language_name: req.language_name,
      splite_id,
    });
  } catch (error) {
    console.log(error);
    res.status(500).send("Internal Server Error");
  }
});

// Calculate Ready Schedule Endpoint
router.get("/calculate_ready_schedule", auth, async (req, res) => {
  try {
    const storeId = req.query.store_id || req.user.store || 0;
    const orderDate = req.query.order_date || new Date();
    const schedule = await getEffectiveReadySchedule(storeId);
    const result = calculateReadyDateTime(orderDate, schedule);
    return res.status(200).json({
      success: true,
      schedule,
      result,
    });
  } catch (error) {
    console.error("Error calculating ready schedule:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.get("/edit/:id", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);

    const order_date =
      await DataFind(`SELECT tbl_order.*, (select tbl_store.name from tbl_store where tbl_order.store_id = tbl_store.id) as store_name,
                                            (select tbl_customer.name from tbl_customer where tbl_order.customer_id = tbl_customer.id) as customer_name
                                            FROM tbl_order WHERE id = '${req.params.id}'`);
    if (!order_date || order_date.length === 0) {
      req.flash("error", "Order not found");
      return res.redirect("/order/list");
    }

    const { isStaff, staffStoreId } = await getStaffScope(id, loginas);
    if (isStaff && staffStoreId && order_date[0].store_id != staffStoreId) {
      req.flash(
        "error",
        "You are not authorized to edit orders from other stores",
      );
      return res.redirect("/order/list");
    }

    order_date[0].addon_data = order_date[0].addon_data || "";

    let service_list = await DataFind(
      `SELECT * FROM tbl_services WHERE (store_ID = '${order_date[0].store_id}' OR store_id = 0 OR store_id IS NULL) AND status=0 ORDER BY sequence_no ASC, id ASC`,
    );
    if (!service_list || service_list.length === 0) {
      service_list = await DataFind(
        `SELECT * FROM tbl_services WHERE status=0 ORDER BY sequence_no ASC, id ASC`,
      );
    }

    var cartservice = [];
    if (
      order_date[0].service_list &&
      order_date[0].service_list.trim().length > 0
    ) {
      cartservice = await DataFind(
        "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
          order_date[0].service_list +
          "')",
      );
    }

    var addonlist = await DataFind(
      `SELECT * FROM tbl_addons WHERE status = 0 AND (store_ID='${order_date[0].store_id}' OR store_id = 0 OR store_id IS NULL)`,
    );
    if (!addonlist || addonlist.length === 0) {
      addonlist = await DataFind(`SELECT * FROM tbl_addons WHERE status = 0`);
    }

    const targetStoreId = order_date[0].store_id;

    const readySchedule = await getEffectiveReadySchedule(targetStoreId);

    const customer_types = await DataFind(
      "SELECT * FROM tbl_customer_type WHERE status = 1 ORDER BY id ASC",
    );
    const communication_preferences = await DataFind(
      "SELECT * FROM tbl_communication_preferences WHERE status = 1 ORDER BY sort_order ASC",
    ).catch(() => []);

    let storePrinterConfig = null;
    let overrideRatePercent = 10;
    if (targetStoreId) {
      const spRows = await DataFind(
        `SELECT printing_server_url, invoice_printer_name, invoice_printer_format, tag_printer_name, tag_printer_format, silent_print_enabled, printer_auto_cut, printer_open_cash_drawer, printer_copies, override_rate_percent FROM tbl_store WHERE id = '${targetStoreId}' LIMIT 1`,
      );
      if (spRows.length > 0) {
        storePrinterConfig = spRows[0];
        if (spRows[0].override_rate_percent !== undefined && spRows[0].override_rate_percent !== null) {
          overrideRatePercent = parseFloat(spRows[0].override_rate_percent);
        }
      }
    }

    let categoryList = [];
    let subcategoryList = [];
    if (targetStoreId) {
      categoryList = await DataFind(`
        SELECT id, name, sequence_no 
        FROM tbl_service_category 
        WHERE (store_ID = '${targetStoreId}' OR store_id = 0 OR store_id IS NULL) AND delete_flage = '0' AND status = '0' 
        ORDER BY sequence_no ASC, name ASC
      `);
      subcategoryList = await DataFind(`
        SELECT id, category_id, name, sequence_no 
        FROM tbl_service_subcategory 
        WHERE (store_ID = '${targetStoreId}' OR store_id = 0 OR store_id IS NULL) AND delete_flage = '0' AND status = '0' 
        ORDER BY sequence_no ASC, name ASC
      `);
    }

    const customerList = await getStoreScopedCustomers(targetStoreId, true);
    const storeList = await DataFind(
      "SELECT id, name, override_rate_percent FROM tbl_store WHERE status=1 AND delete_flage=0",
    );

    const cart = {
      ...order_date[0],
      isEdit: true,
      balance: Number(order_date[0].balance_amount) || 0,
      addon_id: String(order_date[0].addon_data || ""),
      sub_total: Number(order_date[0].sub_total) || 0,
      addon_price: Number(order_date[0].addon_price) || 0,
      coupon_discount: Number(order_date[0].coupon_discount) || 0,
      tax_amount: Number(order_date[0].tax_amount) || 0,
      gross_total: Number(order_date[0].gross_total) || 0,
      paid_amount: Number(order_date[0].paid_amount) || 0,
      tax: order_date[0].tax || 0,
      order_item: cartservice || [],
    };

    const posImageSize = await getEffectivePosImageSize(targetStoreId);
    const showPosAddonTotal = await getEffectiveShowPosAddonTotal(targetStoreId);
    await attachPosImageMeta(service_list, targetStoreId, posImageSize);
    const genderList = await getActiveGenders();

    res.render("pos", {
      posImageSize,
      showPosAddonTotal,
      genderList,
      storePrinterConfig,
      overrideRatePercent,
      canOverridePriceDiscount: canOverridePosPriceDiscount(accessdata),
      login: loginas == 0 ? "master" : (loginas == "staff" ? "staff" : "store"),
      storeList,
      customer_types,
      communication_preferences: communication_preferences || [],
      service_list: service_list || [],
      categoryList: categoryList || [],
      subcategoryList: subcategoryList || [],
      ismulty: false,
      customerList: customerList || [],
      addonlist: addonlist || [],
      cartservice: cartservice || [],
      cart,
      accessdata,
      readySchedule,
      isStaff: isStaff || false,
      staffStoreId: staffStoreId || null,
      staffStoreName: order_date[0].store_name || "",
      showStoreSelect: false,
      assignedStoreId: targetStoreId,
      assignedStoreName: order_date[0].store_name || "Main Store",
      isMaster: loginas == 0,
      isDefaultCustomerEnabled: true,
      language: req.language_data,
      language_name: req.language_name,
      splite_id: [],
      isEdit: true,
      order_date,
    });
  } catch (error) {
    console.log("Error in /edit/:id:", error);
    res.redirect("/order/list");
  }
});

// when store change
// service list from store id
router.get("/servicelist/:id", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const adminData = await DataFind(
      `SELECT store_ID, is_staff FROM tbl_admin WHERE id = ${id}`,
    );
    const isStaff = adminData.length > 0 && adminData[0].is_staff != 0;
    const assignedStore =
      adminData.length > 0 &&
      adminData[0].store_ID &&
      String(adminData[0].store_ID) !== "0"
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
    const isMaster =
      rolldetail &&
      rolldetail.length > 0 &&
      rolldetail[0].rollType === "master" &&
      !isStaff &&
      (!adminData[0] ||
        !adminData[0].store_ID ||
        String(adminData[0].store_ID) === "0");

    let storeid = req.params.id;
    if (!isMaster && assignedStore) {
      storeid = assignedStore;
    }
    const safeStoreId = parseInt(storeid) || 0;
    var service_list = await DataFind(
      " SELECT * FROM tbl_services WHERE status=0 AND store_ID=" +
        safeStoreId +
        " ORDER BY sequence_no ASC, id ASC",
    );
    const categories = await DataFind(
      `SELECT id, name, sequence_no FROM tbl_service_category WHERE store_ID = '${safeStoreId}' AND delete_flage = '0' AND status = '0' ORDER BY sequence_no ASC, name ASC`,
    );
    const subcategories = await DataFind(
      `SELECT id, category_id, name, sequence_no FROM tbl_service_subcategory WHERE store_ID = '${safeStoreId}' AND delete_flage = '0' AND status = '0' ORDER BY sequence_no ASC, name ASC`,
    );
    const posImageSize = await getEffectivePosImageSize(safeStoreId);
    await attachPosImageMeta(service_list, safeStoreId, posImageSize);

    res.status(200).json({ service_list, categories, subcategories, pos_image_size: posImageSize });
  } catch (error) {
    console.log(error);
    res.status(500).json({ error: "Internal Server Error" });
  }
});

// get Addon on store change and store id in cart
router.get("/addonlist/:id", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const adminData = await DataFind(
      `SELECT store_ID, is_staff FROM tbl_admin WHERE id = ${id}`,
    );
    const isStaff = adminData.length > 0 && adminData[0].is_staff != 0;
    const assignedStore =
      adminData.length > 0 &&
      adminData[0].store_ID &&
      String(adminData[0].store_ID) !== "0"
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
    const isMaster =
      rolldetail &&
      rolldetail.length > 0 &&
      rolldetail[0].rollType === "master" &&
      !isStaff &&
      (!adminData[0] ||
        !adminData[0].store_ID ||
        String(adminData[0].store_ID) === "0");

    let storeid = req.params.id;
    if (!isMaster && assignedStore) {
      storeid = assignedStore;
    }
    const safeStoreId = parseInt(storeid) || 0;

    var addon_list = await DataFind(
      " SELECT * FROM tbl_addons WHERE status=0 AND store_ID=" +
        safeStoreId +
        "",
    );

    var tax = await DataFind(
      "SELECT tax_percent, override_rate_percent FROM tbl_store WHERE id=" + safeStoreId + "",
    );
    const taxVal = tax.length > 0 ? tax[0].tax_percent : 0;
    const overrideRatePercent =
      tax.length > 0 && tax[0].override_rate_percent !== undefined && tax[0].override_rate_percent !== null
        ? parseFloat(tax[0].override_rate_percent)
        : 10;

    let defaultCustSql = "";
    if (!isMaster) {
      const walkinCustomer = await getOrCreateWalkInCustomer(safeStoreId, req);
      defaultCustSql = walkinCustomer
        ? `, customer_id='${walkinCustomer.id}'`
        : "";
    } else {
      defaultCustSql = `, customer_id='0'`;
    }

    await DataUpdate(
      `tbl_cart`,
      `store_id=${safeStoreId}, tax=${taxVal}${defaultCustSql}`,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );

    const showPosAddonTotal = await getEffectiveShowPosAddonTotal(safeStoreId);
    res.status(200).json({ addon_list, cart: cart[0], override_rate_percent: overrideRatePercent, show_pos_addon_total: showPosAddonTotal });
  } catch (error) {
    console.log(error);
    res.status(500).json({ error: "Internal Server Error" });
  }
});

// customer list
router.get("/customerlist/:id", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const adminData = await DataFind(
      `SELECT store_ID, is_staff FROM tbl_admin WHERE id = ${id}`,
    );
    const isStaff = adminData.length > 0 && adminData[0].is_staff != 0;
    const assignedStore =
      adminData.length > 0 &&
      adminData[0].store_ID &&
      String(adminData[0].store_ID) !== "0"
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
    const isMaster =
      rolldetail &&
      rolldetail.length > 0 &&
      rolldetail[0].rollType === "master" &&
      !isStaff &&
      (!adminData[0] ||
        !adminData[0].store_ID ||
        String(adminData[0].store_ID) === "0");

    let storeid = req.params.id;
    if (!isMaster && assignedStore) {
      storeid = assignedStore;
    }
    if (!storeid || storeid === "null" || storeid === "0") {
      storeid = store;
    }
    const safeStoreId = parseInt(storeid) || 0;

    let isDefaultCustomerEnabled = true;
    if (safeStoreId && safeStoreId != 0) {
      const storeCheck = await DataFind(
        `SELECT default_customer_enabled FROM tbl_store WHERE id = '${safeStoreId}'`,
      );
      if (
        storeCheck.length > 0 &&
        (storeCheck[0].default_customer_enabled == 0 ||
          storeCheck[0].default_customer_enabled === "0")
      ) {
        isDefaultCustomerEnabled = false;
      }
    }

    const customerList = await getStoreScopedCustomers(
      safeStoreId,
      isDefaultCustomerEnabled,
    );
    let defaultCustomerId = 0;

    if (!isMaster && isDefaultCustomerEnabled) {
      const walkinCustomer = await getOrCreateWalkInCustomer(safeStoreId, req);
      defaultCustomerId = walkinCustomer
        ? walkinCustomer.id
        : customerList.length > 0
          ? customerList[0].id
          : 0;

      if (defaultCustomerId) {
        await DataUpdate(
          `tbl_cart`,
          `customer_id='${defaultCustomerId}', store_id='${safeStoreId}'`,
          `created_by='${loginas},${id}'`,
          req.hostname,
          req.protocol,
        );
      }
    } else {
      // Disabled OR Master Admin: DO NOT auto-select customer. Customer remains unselected (0).
      await DataUpdate(
        `tbl_cart`,
        `customer_id='0', store_id='${safeStoreId}'`,
        `created_by='${loginas},${id}'`,
        req.hostname,
        req.protocol,
      );
    }

    res.status(200).json({
      customerList,
      defaultCustomerId,
      isStaff,
      defaultCustomerEnabled: isDefaultCustomerEnabled,
    });
  } catch (error) {
    console.log(error);
    res.status(500).json({ error: "Internal Server Error" });
  }
});

// add service to cart
router.post("/addservicelist", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const serviceid = req.body.serviceid.split(",")[0];
    const rawServiceName = req.body.serviceid.split(",")[1] || "";
    const serviceimage = req.body.serviceid.split(",")[2] || "";
    let servicePieces = parseInt(req.body.serviceid.split(",")[3]);
    if (!servicePieces || isNaN(servicePieces) || servicePieces < 1) {
      const svc = await DataFind(
        `SELECT no_of_items FROM tbl_services WHERE id = ${parseInt(serviceid) || 0}`,
      );
      servicePieces =
        svc && svc.length > 0 && svc[0].no_of_items
          ? parseInt(svc[0].no_of_items)
          : 1;
    }

    const servicetypeid = req.body.servicetype.split(",")[0];
    const servicetypeprice = req.body.servicetype.split(",")[1];
    const rawServiceTypeName = req.body.servicetype.split(",")[2] || "";

    const safeServiceName = rawServiceName.replace(/'/g, "''");
    const safeServiceTypeName = rawServiceTypeName.replace(/'/g, "''");

    const servicelist = await DataInsert(
      "tbl_cart_servicelist",
      "service_id, service_type_id, service_type_price, original_rate, item_value, service_quntity, service_color, service_name, service_type_name, service_img, no_of_items, garment_pattern",
      `${serviceid}, ${servicetypeid}, ${servicetypeprice}, ${servicetypeprice}, 0, 1, '#000000', '${safeServiceName}', '${safeServiceTypeName}', '${serviceimage}', ${servicePieces}, 'Solid'`,
      req.hostname,
      req.protocol,
    );

    if (servicelist === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    // const cartupdate = await DataFind(
    //   "UPDATE tbl_cart SET service_list_id=CONCAT(service_list_id,'," +
    //     servicelist.insertId +
    //     "'),sub_total= ROUND(sub_total + " +
    //     servicetypeprice +
    //     ",2), tax_amount =ROUND((sub_total + addon_price - coupon_discount - extra_discount) * (tax/ 100),2), gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance = ROUND(gross_total - paid_amount,2)  WHERE created_by='" +
    //     loginas +
    //     "," +
    //     id +
    //     "'"
    // );

    const cartupdate = await DataUpdate(
      `tbl_cart`,
      `
    service_list_id = CONCAT(service_list_id, ',${servicelist.insertId}'),
    sub_total = ROUND(sub_total + ${servicetypeprice}, 2),
    tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * (tax / 100), 2),
    gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
    balance = ROUND(gross_total - paid_amount, 2)
  `,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cartupdate == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        cart[0].service_list_id +
        "')",
    );

    res.status(200).json({ cart: cart[0], cartservice, loginas });
  } catch (error) {
    console.log(error);
    return res.status(500).json({ error: error.message });
  }
});

// edit service to cart
router.post("/editservicelist", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;

    const serviceid = req.body.serviceid.split(",")[0];
    const rawServiceName = req.body.serviceid.split(",")[1] || "";
    const serviceimage = req.body.serviceid.split(",")[2] || "";
    let servicePieces = parseInt(req.body.serviceid.split(",")[3]);
    if (!servicePieces || isNaN(servicePieces) || servicePieces < 1) {
      const svc = await DataFind(
        `SELECT no_of_items FROM tbl_services WHERE id = ${parseInt(serviceid) || 0}`,
      );
      servicePieces =
        svc && svc.length > 0 && svc[0].no_of_items
          ? parseInt(svc[0].no_of_items)
          : 1;
    }

    const servicetypeid = req.body.servicetype.split(",")[0];
    const servicetypeprice = req.body.servicetype.split(",")[1];
    const rawServiceTypeName = req.body.servicetype.split(",")[2] || "";

    const safeServiceName = rawServiceName.replace(/'/g, "''");
    const safeServiceTypeName = rawServiceTypeName.replace(/'/g, "''");

    const old_order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.body.order_id}'`,
    );

    const servicelist = await DataInsert(
      `tbl_cart_servicelist`,
      `service_id,service_type_id,service_type_price,original_rate,item_value,service_quntity,service_color,service_name,service_type_name,service_img,no_of_items,garment_pattern`,
      `${serviceid},${servicetypeid},${servicetypeprice},${servicetypeprice},0,1,'#000000','${safeServiceName}','${safeServiceTypeName}','${serviceimage}',${servicePieces},'Solid'`,
      req.hostname,
      req.protocol,
    );

    if (servicelist == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const store_data = await DataFind(
      `SELECT * FROM tbl_store WHERE id = '${old_order_date[0].store_id}'`,
    );
    // await DataFind(
    //   "UPDATE tbl_order SET service_list = CONCAT(service_list,'," +
    //     servicelist.insertId +
    //     "'),sub_total= ROUND(sub_total + " +
    //     servicetypeprice +
    //     ",2), tax_amount =ROUND((sub_total + addon_price - coupon_discount) * (tax/ 100),2), gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance_amount = ROUND(gross_total - paid_amount,2), master_comission = ROUND((gross_total * '" +
    //     store_data[0].shop_commission +
    //     "') / 100,2) WHERE id = '" +
    //     old_order_date[0].id +
    //     "'"
    // );

    let currentList = (old_order_date[0].service_list || "")
      .toString()
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    currentList.push(servicelist.insertId.toString());
    const updatedListStr = currentList.join(",");

    let updateOrder = await DataUpdate(
      `tbl_order`,
      `
    service_list = '${updatedListStr}',
    sub_total = ROUND(sub_total + ${servicetypeprice}, 2),
    tax_amount = ROUND((sub_total + addon_price - coupon_discount) * (tax / 100), 2),
    gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
    balance_amount = ROUND(gross_total - paid_amount, 2),
    master_comission = ROUND((gross_total * ${store_data[0].shop_commission}) / 100, 2)
  `,
      `id='${old_order_date[0].id}'`,
      req.hostname,
      req.protocol,
    );

    if (updateOrder == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    // const cartupdate = await DataFind("UPDATE tbl_cart SET service_list_id=CONCAT(service_list_id,',"+servicelist.insertId+"'),sub_total= ROUND(sub_total + "+servicetypeprice+",2), tax_amount =ROUND((sub_total + addon_price - coupon_discount - extra_discount) * (tax/ 100),2), gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance = ROUND(gross_total - paid_amount,2)  WHERE created_by='"+loginas+','+id+"'");

    const order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.body.order_id}'`,
    );
    // var cart = await DataFind(" SELECT * FROM tbl_cart WHERE created_by='"+loginas+','+id+"'");
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        order_date[0].service_list +
        "')",
    );

    res.status(200).json({ order_date: order_date[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// edit remove service to cart
router.post("/edit_removeservicelist", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;

    const service = await DataFind(
      `SELECT * FROM tbl_cart_servicelist WHERE ID=${req.body.service_id} `,
    );

    const old_order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.body.order_id}'`,
    );

    const store_data = await DataFind(
      `SELECT * FROM tbl_store WHERE id = '${old_order_date[0].store_id}'`,
    );

    const diff = parseFloat(
      (
        parseFloat(service[0].service_type_price) *
        parseFloat(service[0].service_quntity)
      ).toFixed(2),
    );

    const sub_total = (
      parseFloat(old_order_date[0].sub_total) - parseFloat(diff)
    ).toFixed(2);
    const tax_amount = (
      (parseFloat(sub_total) +
        parseFloat(old_order_date[0].addon_price) -
        parseFloat(old_order_date[0].coupon_discount)) *
      (parseFloat(old_order_date[0].tax) / 100)
    ).toFixed(2);
    const gross_total = (
      parseFloat(sub_total) +
      parseFloat(tax_amount) +
      parseFloat(old_order_date[0].addon_price) -
      parseFloat(old_order_date[0].coupon_discount) -
      parseFloat(old_order_date[0].extra_discount)
    ).toFixed(2);

    let currentList = (old_order_date[0].service_list || "")
      .toString()
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    currentList = currentList.filter(
      (sId) => sId != req.body.service_id.toString(),
    );
    const updatedListStr = currentList.join(",");

    const orderupdate = await DataUpdate(
      `tbl_order`,
      `
        coupon_id = '0',
        coupon_discount = '0',
        service_list = '${updatedListStr}',
        sub_total = ROUND(sub_total - ${diff}, 2),
        tax_amount = ROUND((sub_total + addon_price - coupon_discount) * tax / 100, 2),
        gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
        balance_amount = ROUND(gross_total - paid_amount, 2),
        master_comission = ROUND((gross_total * ${store_data[0].shop_commission}) / 100, 2)
      `,
      `id='${req.body.order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (orderupdate == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    // const cartupdate = await DataFind("UPDATE tbl_cart SET service_list_id=REPLACE(service_list_id,',"+serviceid+"',''),sub_total= ROUND(sub_total - "+ diff+",2), tax_amount =ROUND((sub_total + addon_price - coupon_discount - extra_discount)*tax / 100,2), gross_total =ROUND( sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance =ROUND( gross_total - paid_amount,2) WHERE created_by='"+loginas+','+id+"'");

    // const deletservice = await DataFind(
    //   "DELETE FROM tbl_cart_servicelist WHERE id=" + req.body.service_id + ""
    // );

    if (
      (await DataDelete(
        `tbl_cart_servicelist`,
        `id = '${req.body.service_id}'`,
        req.hostname,
        req.protocol,
      )) == -1
    ) {
      req.flash("error", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const removedItemAddons = parseItemAddons(service[0].addons_json);
    if (removedItemAddons.length > 0 || parseFloat(service[0].addon_price || 0) > 0) {
      await recalcOrderAddonAndTotals(req.body.order_id, req.hostname, req.protocol);
    }

    const order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.body.order_id}'`,
    );
    // var cart = await DataFind(" SELECT * FROM tbl_cart WHERE created_by='"+loginas+','+id+"'");
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        order_date[0].service_list +
        "')",
    );
    res.status(200).json({ order_date: order_date[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// remove service to cart
router.get("/removeservicelist/:id", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const serviceid = req.params.id;

    const service = await DataFind(
      `SELECT * FROM tbl_cart_servicelist WHERE ID=${serviceid} `,
    );

    const diff = parseFloat(
      (
        parseFloat(service[0].service_type_price) *
        parseFloat(service[0].service_quntity)
      ).toFixed(2),
    );

    // const cartupdate = await DataFind(
    //   "UPDATE tbl_cart SET coupon_id='0', coupon_discount='0', service_list_id=REPLACE(service_list_id,'," +
    //     serviceid +
    //     "',''),sub_total= ROUND(sub_total - " +
    //     diff +
    //     ",2), tax_amount =ROUND((sub_total + addon_price - coupon_discount - extra_discount)*tax / 100,2), gross_total =ROUND( sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance =ROUND( gross_total - paid_amount,2) WHERE created_by='" +
    //     loginas +
    //     "," +
    //     id +
    //     "'"
    // );

    const cartupdate = await DataUpdate(
      `tbl_cart`,
      `
    coupon_id = '0',
    coupon_discount = '0',
    service_list_id = REPLACE(service_list_id, ',${serviceid}', ''),
    sub_total = ROUND(sub_total - ${diff}, 2),
    tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * tax / 100, 2),
    gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
    balance = ROUND(gross_total - paid_amount, 2)
  `,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cartupdate == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    // const deletservice = await DataFind(
    //   "DELETE FROM tbl_cart_servicelist WHERE id=" + serviceid + ""
    // );

    if (
      (await DataDelete(
        `tbl_cart_servicelist`,
        `id = '${serviceid}'`,
        req.hostname,
        req.protocol,
      )) == -1
    ) {
      req.flash("error", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    await recalcCartAddonAndTotals(`${loginas},${id}`, req.hostname, req.protocol);

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        cart[0].service_list_id +
        "')",
    );

    res.status(200).json({ cart: cart[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// get service type id from service
router.get("/getservicetype/:id", auth, async (req, res) => {
  try {
    const accessdata = await access(req.user);
    const serviceId = parseInt(req.params.id);
    if (!serviceId) {
      return res.status(200).json({ data: [], serviceid: "", accessdata });
    }
    const ServiceType = await DataFind(
      "SELECT id, store_ID, services_type_id, services_type_price, services_type_sequence, services_type_items, services_type_ready_time, name, image, no_of_items FROM tbl_services WHERE id = " +
        serviceId,
    );
    if (!ServiceType || ServiceType.length === 0) {
      return res.status(200).json({ data: [], serviceid: "", accessdata });
    }

    const s = ServiceType[0];
    const prices = (s.services_type_price || "")
      .toString()
      .split(",")
      .map((p) => p.trim());
    const types = (s.services_type_id || "")
      .toString()
      .split(",")
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
    const sequences = (s.services_type_sequence || "")
      .toString()
      .split(",")
      .map((sq) => sq.trim());
    const itemsList = (s.services_type_items || "")
      .toString()
      .split(",")
      .map((it) => it.trim());
    const readyTimes = (s.services_type_ready_time || "")
      .toString()
      .split(",")
      .map((rt) => rt.trim());
    const service =
      s.id +
      "," +
      (s.name || "") +
      "," +
      (s.image || "default.png") +
      "," +
      (s.no_of_items || 1);

    const typlist = [];
    for (let i = 0; i < types.length; i++) {
      const typeId = types[i];
      if (!typeId) continue;
      let typeName = "";
      const jtResult = await DataFind(
        "SELECT name FROM tbl_job_types WHERE id = ? AND store_id = ? AND (parent_id IS NULL OR parent_id = 0) LIMIT 1",
        [parseInt(typeId, 10) || 0, parseInt(s.store_ID, 10) || 0],
      );
      if (jtResult && jtResult.length > 0) {
        typeName = jtResult[0].name;
      } else {
        const stResult = await DataFind(
          "SELECT services_type FROM tbl_services_type WHERE id = " + typeId,
        );
        if (stResult && stResult.length > 0) {
          typeName = stResult[0].services_type;
        }
      }
      if (typeName) {
        typlist.push({
          id: typeId,
          servicetype: typeName,
          price:
            prices[i] !== undefined && prices[i] !== "" ? prices[i] : "0.00",
          sequence: parseInt(sequences[i]) || i + 1,
          items: parseInt(itemsList[i]) || 1,
          ready_time: parseInt(readyTimes[i]) || 1440,
        });
      }
    }

    typlist.sort((a, b) => a.sequence - b.sequence);

    return res
      .status(200)
      .json({ data: typlist, serviceid: service, accessdata });
  } catch (error) {
    console.error("Error in /getservicetype/:id:", error);
    return res
      .status(500)
      .json({ error: error.message, data: [], serviceid: "" });
  }
});

// customer change save in cart & return customer intelligence stats
router.get("/newcustomerid/:id", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var customerid = req.params.id;
    const cleanCustomerId = String(customerid).trim().replace(/'/g, "\\'");

    let stats = {
      total_orders: 0,
      unpaid_orders: 0,
      unpaid_amount: 0,
      memo: "",
      communication_preference_id: null,
      communication_preference_code: "not_set",
      communication_preference_name: "Not Set",
      sms_opt_in: false,
    };

    let custType = "Counter • Counter";
    if (cleanCustomerId && cleanCustomerId !== "0" && cleanCustomerId !== "null" && cleanCustomerId !== "undefined") {
      const custData = await DataFind(`
        SELECT c.id, c.name, c.memo, c.customer_type, c.address, c.city, c.state, c.zipcode,
               c.communication_preference_id, c.sms_opt_in,
               cp.code AS communication_preference_code,
               cp.name AS communication_preference_name
        FROM tbl_customer c
        LEFT JOIN tbl_communication_preferences cp ON cp.id = c.communication_preference_id
        WHERE c.id='${cleanCustomerId}' LIMIT 1
      `);
      if (custData && custData.length > 0) {
        stats.memo = custData[0].memo || "";
        stats.communication_preference_id = custData[0].communication_preference_id || null;
        stats.communication_preference_code = custData[0].communication_preference_code || "not_set";
        stats.communication_preference_name = custData[0].communication_preference_name || "Not Set";
        stats.sms_opt_in = Number(custData[0].sms_opt_in) === 1;
        if (custData[0].customer_type) {
          custType = custData[0].customer_type;
        }
      }

      const orderStats = await DataFind(`
        SELECT 
          COUNT(id) as total_orders, 
          COALESCE(SUM(CASE WHEN balance_amount > 0 THEN 1 ELSE 0 END), 0) as unpaid_orders, 
          COALESCE(SUM(CASE WHEN balance_amount > 0 THEN balance_amount ELSE 0 END), 0) as unpaid_amount 
        FROM tbl_order 
        WHERE customer_id = '${cleanCustomerId}'
      `);

      if (orderStats && orderStats.length > 0) {
        stats.total_orders = parseInt(orderStats[0].total_orders) || 0;
        stats.unpaid_orders = parseInt(orderStats[0].unpaid_orders) || 0;
        stats.unpaid_amount = parseFloat(orderStats[0].unpaid_amount) || 0;
      }
    }

    const cleanCustType = String(custType).replace(/'/g, "\\'");
    let cart = await DataUpdate(
      `tbl_cart`,
      `customer_id=${customerid}, order_type='${cleanCustType}'`,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cart == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    return res.status(200).json({ status: 200, success: true, stats, customer_type: custType });
  } catch (error) {
    console.error("Error in /newcustomerid:", error);
    return res.status(500).json({ status: 500, success: false, message: error.message });
  }
});

// Standalone Customer Stats & Memo lookup for POS
router.get("/customer-stats/:id", auth, async (req, res) => {
  try {
    const customerid = req.params.id;
    const cleanCustomerId = String(customerid).trim().replace(/'/g, "\\'");
    let stats = {
      total_orders: 0,
      unpaid_orders: 0,
      unpaid_amount: 0,
      memo: "",
      communication_preference_id: null,
      communication_preference_code: "not_set",
      communication_preference_name: "Not Set",
      sms_opt_in: false,
    };

    if (cleanCustomerId && cleanCustomerId !== "0" && cleanCustomerId !== "null" && cleanCustomerId !== "undefined") {
      const custData = await DataFind(`
        SELECT c.id, c.name, c.memo,
               c.communication_preference_id, c.sms_opt_in,
               cp.code AS communication_preference_code,
               cp.name AS communication_preference_name
        FROM tbl_customer c
        LEFT JOIN tbl_communication_preferences cp ON cp.id = c.communication_preference_id
        WHERE c.id='${cleanCustomerId}' LIMIT 1
      `);
      if (custData && custData.length > 0) {
        stats.memo = custData[0].memo || "";
        stats.communication_preference_id = custData[0].communication_preference_id || null;
        stats.communication_preference_code = custData[0].communication_preference_code || "not_set";
        stats.communication_preference_name = custData[0].communication_preference_name || "Not Set";
        stats.sms_opt_in = Number(custData[0].sms_opt_in) === 1;
      }

      const orderStats = await DataFind(`
        SELECT 
          COUNT(id) as total_orders, 
          COALESCE(SUM(CASE WHEN balance_amount > 0 THEN 1 ELSE 0 END), 0) as unpaid_orders, 
          COALESCE(SUM(CASE WHEN balance_amount > 0 THEN balance_amount ELSE 0 END), 0) as unpaid_amount 
        FROM tbl_order 
        WHERE customer_id = '${cleanCustomerId}'
      `);

      if (orderStats && orderStats.length > 0) {
        stats.total_orders = parseInt(orderStats[0].total_orders) || 0;
        stats.unpaid_orders = parseInt(orderStats[0].unpaid_orders) || 0;
        stats.unpaid_amount = parseFloat(orderStats[0].unpaid_amount) || 0;
      }
    }

    return res.status(200).json({ success: true, stats });
  } catch (error) {
    console.error("Error fetching customer stats:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

//  POS Service Color change
router.post("/color", auth, async (req, res) => {
  try {
    var { id, color, primary_color, secondary_color, garment_pattern } = req.body;
    let updates = [];
    if (color) updates.push(`service_color='${color}'`);
    if (typeof primary_color !== "undefined") {
      const p = String(primary_color || "").replace(/'/g, "''");
      updates.push(`primary_color='${p}'`);
      const hex = resolveColorHex(p);
      if (hex) {
        updates.push(`service_color='${hex}'`);
      } else if (!p) {
        updates.push(`service_color='#000000'`);
      }
    }
    if (typeof secondary_color !== "undefined") {
      const s = String(secondary_color || "").replace(/'/g, "''");
      updates.push(`secondary_color='${s}'`);
    }
    if (typeof garment_pattern !== "undefined") {
      const pat = String(garment_pattern || "Solid").replace(/'/g, "''");
      updates.push(`garment_pattern='${pat}'`);
    }

    if (updates.length > 0) {
      let cart = await DataUpdate(
        `tbl_cart_servicelist`,
        updates.join(", "),
        `id=${id}`,
        req.hostname,
        req.protocol,
      );

      if (cart == -1) {
        req.flash("errors", process.env.dataerror);
        return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
      }
    }

    res.status(200).json({ status: 200, success: true });
  } catch (error) {
    console.error("Error in /admin/color:", error);
    res.status(500).json({ error: error.message });
  }
});

//  POS Date change
router.post("/date", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var { date, delivery_date, delivery_time } = req.body;

    let updateFields = `order_date='${date}'`;
    if (delivery_date) {
      let fullDelivery = formatMySQLDateTime(
        delivery_date,
        delivery_time || "16:00:00",
      );
      updateFields += `, delivery_date='${fullDelivery}'`;
    } else {
      const cartCheck = await DataFind(
        `SELECT delivery_date FROM tbl_cart WHERE created_by='${loginas},${id}'`,
      );
      if (cartCheck && cartCheck.length > 0 && cartCheck[0].delivery_date) {
        let currentDel = new Date(cartCheck[0].delivery_date)
          .toISOString()
          .slice(0, 10);
        if (currentDel < date) {
          updateFields += `, delivery_date='${date} 16:00:00'`;
        }
      } else {
        updateFields += `, delivery_date='${date} 16:00:00'`;
      }
    }

    let cart = await DataUpdate(
      `tbl_cart`,
      updateFields,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cart == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    res.status(200).json({ status: 200, date, delivery_date });
  } catch (error) {
    console.log(error);
    res.status(500).json({ error: error.message });
  }
});

//  POS Delivery Date change
router.post("/delivery_date", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var { delivery_date, delivery_time } = req.body;

    let fullDelivery = formatMySQLDateTime(
      delivery_date,
      delivery_time || "16:00:00",
    );

    let cart = await DataUpdate(
      `tbl_cart`,
      `delivery_date='${fullDelivery}'`,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cart == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    res.status(200).json({ status: 200, delivery_date: fullDelivery });
  } catch (error) {
    console.log(error);
    res.status(500).json({ error: error.message });
  }
});

// POS Order Type change
router.post("/pos_order_type", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const { order_type, pickup_date, pickup_time, delivery_date, delivery_time, ready_date, ready_time } = req.body;

    let updateParts = [];
    if (order_type) {
      updateParts.push(`order_type='${order_type.replace(/'/g, "\\'")}'`);
    }
    if (ready_date) {
      let fullReady = formatMySQLDateTime(ready_date, ready_time || "16:00:00");
      updateParts.push(`ready_date='${fullReady}'`);
    }
    if (pickup_date) {
      let fullPickup = formatMySQLDateTime(pickup_date, pickup_time || "10:00:00");
      updateParts.push(`pickup_date='${fullPickup}'`);
    }
    if (delivery_date && OrderTypes.hasDelivery(order_type)) {
      let fullDelivery = formatMySQLDateTime(delivery_date, delivery_time || "16:00:00");
      updateParts.push(`delivery_date='${fullDelivery}'`);
    } else if (order_type && !OrderTypes.hasDelivery(order_type) && ready_date) {
      let fullReady = formatMySQLDateTime(ready_date, ready_time || "16:00:00");
      updateParts.push(`delivery_date='${fullReady}'`);
    } else if (delivery_date) {
      let fullDelivery = formatMySQLDateTime(delivery_date, delivery_time || "16:00:00");
      updateParts.push(`delivery_date='${fullDelivery}'`);
    }

    if (updateParts.length > 0) {
      let cart = await DataUpdate(
        `tbl_cart`,
        updateParts.join(", "),
        `created_by='${loginas},${id}'`,
        req.hostname,
        req.protocol,
      );

      if (cart == -1) {
        req.flash("errors", process.env.dataerror);
        return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
      }
    }

    return res.status(200).json({ status: 200, success: true, order_type });
  } catch (error) {
    console.error("Error in /admin/pos_order_type:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// POS Pickup Date change
router.post("/pickup_date", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var { pickup_date, pickup_time } = req.body;

    let fullPickup = formatMySQLDateTime(
      pickup_date,
      pickup_time || "10:00:00",
    );

    let cart = await DataUpdate(
      `tbl_cart`,
      `pickup_date='${fullPickup}'`,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cart == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    return res.status(200).json({ status: 200, pickup_date: fullPickup });
  } catch (error) {
    console.error("Error in /admin/pickup_date:", error);
    return res.status(500).json({ error: error.message });
  }
});

// POS Ready Date change
router.post("/ready_date", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var { ready_date, ready_time } = req.body;

    let fullReady = formatMySQLDateTime(
      ready_date,
      ready_time || "16:00:00",
    );

    const cartCheck = await DataFind(`SELECT order_type FROM tbl_cart WHERE created_by='${loginas},${id}'`);
    let orderType = cartCheck && cartCheck.length > 0 ? cartCheck[0].order_type : 'Counter & Counter';
    let isDel = (orderType === 'Counter & Route' || orderType === 'Route & Route' || orderType === 'C & R' || orderType === 'R & R');

    let updateSql = `ready_date='${fullReady}'`;
    if (!isDel) {
      updateSql += `, delivery_date='${fullReady}'`;
    }

    let cart = await DataUpdate(
      `tbl_cart`,
      updateSql,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cart == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    return res.status(200).json({ status: 200, ready_date: fullReady });
  } catch (error) {
    console.error("Error in /admin/ready_date:", error);
    return res.status(500).json({ error: error.message });
  }
});

//  POS Edit Order Date change
router.post("/edit_date", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const { date, delivery_date, delivery_time, order_id } = req.body;

    let updateFields = `order_date='${date}'`;
    if (delivery_date) {
      let fullDelivery = formatMySQLDateTime(
        delivery_date,
        delivery_time || "16:00:00",
      );
      updateFields += `, delivery_date='${fullDelivery}'`;
    } else {
      const orderCheck = await DataFind(
        `SELECT delivery_date FROM tbl_order WHERE id='${order_id}'`,
      );
      if (orderCheck && orderCheck.length > 0 && orderCheck[0].delivery_date) {
        let currentDel = new Date(orderCheck[0].delivery_date)
          .toISOString()
          .slice(0, 10);
        if (currentDel < date) {
          updateFields += `, delivery_date='${date} 16:00:00'`;
        }
      }
    }

    let orderUpdate = await DataUpdate(
      `tbl_order`,
      updateFields,
      `id='${order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (orderUpdate == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    res.status(200).json({ status: 200, date, delivery_date });
  } catch (error) {
    console.log(error);
    res.status(500).json({ error: error.message });
  }
});

//  POS Edit Delivery Date change
router.post("/edit_delivery_date", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const { delivery_date, delivery_time, order_id } = req.body;

    let fullDelivery = formatMySQLDateTime(
      delivery_date,
      delivery_time || "16:00:00",
    );

    let orderUpdate = await DataUpdate(
      `tbl_order`,
      `delivery_date='${fullDelivery}'`,
      `id='${order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (orderUpdate == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    res.status(200).json({ status: 200, delivery_date: fullDelivery });
  } catch (error) {
    console.log(error);
    res.status(500).json({ error: error.message });
  }
});

// POS Edit Order Type change
router.post("/edit_pos_order_type", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const { order_id, order_type, pickup_date, pickup_time, delivery_date, delivery_time, ready_date, ready_time } = req.body;

    let updateParts = [];
    if (order_type) {
      updateParts.push(`order_type='${order_type.replace(/'/g, "\\'")}'`);
    }
    if (ready_date) {
      let fullReady = formatMySQLDateTime(ready_date, ready_time || "16:00:00");
      updateParts.push(`ready_date='${fullReady}'`);
    }
    if (pickup_date) {
      let fullPickup = formatMySQLDateTime(pickup_date, pickup_time || "10:00:00");
      updateParts.push(`pickup_date='${fullPickup}'`);
    }
    if (delivery_date && OrderTypes.hasDelivery(order_type)) {
      let fullDelivery = formatMySQLDateTime(delivery_date, delivery_time || "16:00:00");
      updateParts.push(`delivery_date='${fullDelivery}'`);
    } else if (order_type && !OrderTypes.hasDelivery(order_type) && ready_date) {
      let fullReady = formatMySQLDateTime(ready_date, ready_time || "16:00:00");
      updateParts.push(`delivery_date='${fullReady}'`);
    } else if (delivery_date) {
      let fullDelivery = formatMySQLDateTime(delivery_date, delivery_time || "16:00:00");
      updateParts.push(`delivery_date='${fullDelivery}'`);
    }

    if (updateParts.length > 0 && order_id) {
      let orderUpdate = await DataUpdate(
        `tbl_order`,
        updateParts.join(", "),
        `id='${order_id}'`,
        req.hostname,
        req.protocol,
      );

      if (orderUpdate == -1) {
        req.flash("errors", process.env.dataerror);
        return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
      }
    }

    return res.status(200).json({ status: 200, success: true, order_type });
  } catch (error) {
    console.error("Error in /admin/edit_pos_order_type:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// POS Edit Pickup Date change
router.post("/edit_pickup_date", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const { pickup_date, pickup_time, order_id } = req.body;

    let fullPickup = formatMySQLDateTime(
      pickup_date,
      pickup_time || "10:00:00",
    );

    let orderUpdate = await DataUpdate(
      `tbl_order`,
      `pickup_date='${fullPickup}'`,
      `id='${order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (orderUpdate == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    return res.status(200).json({ status: 200, pickup_date: fullPickup });
  } catch (error) {
    console.error("Error in /admin/edit_pickup_date:", error);
    return res.status(500).json({ error: error.message });
  }
});

// POS Edit Ready Date change
router.post("/edit_ready_date", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const { ready_date, ready_time, order_id } = req.body;

    let fullReady = formatMySQLDateTime(
      ready_date,
      ready_time || "16:00:00",
    );

    const orderCheck = await DataFind(`SELECT order_type FROM tbl_order WHERE id='${order_id}'`);
    let orderType = orderCheck && orderCheck.length > 0 ? orderCheck[0].order_type : 'Counter & Counter';
    let isDel = (orderType === 'Counter & Route' || orderType === 'Route & Route' || orderType === 'C & R' || orderType === 'R & R');

    let updateSql = `ready_date='${fullReady}'`;
    if (!isDel) {
      updateSql += `, delivery_date='${fullReady}'`;
    }

    let orderUpdate = await DataUpdate(
      `tbl_order`,
      updateSql,
      `id='${order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (orderUpdate == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    return res.status(200).json({ status: 200, ready_date: fullReady });
  } catch (error) {
    console.error("Error in /admin/edit_ready_date:", error);
    return res.status(500).json({ error: error.message });
  }
});

//  POS Clear cart
router.get("/clearcart", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;

    const cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    const storeId = (cart && cart.length > 0) ? cart[0].store_id : store;
    var orderid = await idfororder(storeId);

    var tax = await DataFind(
      "SELECT tax_percent FROM tbl_store WHERE id=" + cart[0].store_id + "",
    );
    if (cart.length > 0) {
      const servicelist = cart[0].service_list_id.split(",");
      await Promise.all(
        servicelist.map(async (data, i) => {
          if (
            (await DataDelete(
              `tbl_cart_servicelist`,
              `id = '${data}'`,
              req.hostname,
              req.protocol,
            )) == -1
          ) {
            req.flash("error", process.env.dataerror);
            return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
          }
        }),
      );

      let cartReset = await DataUpdate(
        `tbl_cart`,
        `
    order_date = CURRENT_TIMESTAMP,
    service_list_id = 0,
    order_id = '${orderid}',
    addon_id = 0,
    addon_price = 0,
    delivery_date = CURRENT_TIMESTAMP,
    pickup_date = CURRENT_TIMESTAMP,
    order_type = 'Counter • Counter',
    extra_discount = 0,
    coupon_id = 0,
    coupon_discount = 0,
    tax_amount = 0,
    sub_total = 0,
    gross_total = 0,
    paid_amount = 0,
    payment_type = 0,
    balance = 0,
    notes = '',
    job_type_id = NULL,
    tax = ${tax[0].tax_percent}
  `,
        `created_by='${loginas},${id}'`,
        req.hostname,
        req.protocol,
      );

      if (cartReset == -1) {
        req.flash("errors", process.env.dataerror);
        return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
      }

      var cartdata = await DataFind(
        " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
      );
      var cartservice = await DataFind(
        "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
          cart[0].service_list_id +
          "')",
      );

      res.status(200).json({ cart: cartdata[0], cartservice, loginas });
    } else {
      return res.status(200).json({ cart: null, cartservice: [], loginas });
    }
  } catch (error) {
    console.log(error);
    return res.status(500).json({ error: error.message });
  }
});

// Void current POS cart or existing order with full audit trail
router.post("/void_order", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const { order_id, reason, note, is_edit } = req.body;
    const safeReason = (reason || "Customer requested void").trim().replace(/'/g, "\\'");
    const safeNote = (note || "").trim().replace(/'/g, "\\'");
    const voidActor = `${loginas === 0 ? "master" : (loginas === "staff" ? "staff" : "store")},${id}`;

    // Case 1: Void an existing order (Edit mode or saved order)
    if (String(is_edit) === "1" || String(is_edit) === "true") {
      const existingOrder = await DataFind(
        `SELECT * FROM tbl_order WHERE id = '${order_id}' OR order_id = '${order_id}' LIMIT 1`
      );
      if (!existingOrder || existingOrder.length === 0) {
        return res.status(404).json({ success: false, message: "Order not found." });
      }

      const ord = existingOrder[0];
      const combinedNote = (ord.note ? (ord.note + " | ") : "") + `[VOID: ${safeReason}${safeNote ? (' - ' + safeNote) : ''}]`;
      const updateSql = `
        order_status = 6,
        commission_status = 0,
        void_reason = '${safeReason}',
        voided_by = '${voidActor}',
        note = '${combinedNote.replace(/'/g, "\\'")}',
        stutus_change_date = CURRENT_TIMESTAMP
      `;

      await DataUpdate("tbl_order", updateSql, `id = ${ord.id}`, req.hostname, req.protocol);

      // Create notification for void
      await DataInsert(
        "tbl_notification",
        "invoice, date, sender, received, notification",
        `'${ord.order_id}', CURRENT_TIMESTAMP, '${id}', '${ord.store_id}', 'Order #${ord.order_id} has been VOIDED. Reason: ${safeReason}'`,
        req.hostname,
        req.protocol
      );

      dispatchCustomerNotification({
        eventKey: "order_cancelled",
        storeId: ord.store_id,
        customerId: ord.customer_id,
        orderId: ord.id,
        extraData: { cancelReason: safeReason },
      }).catch((e) => console.error("Void notification error:", e.message));

      return res.status(200).json({
        success: true,
        message: `Order #${ord.order_id} has been voided successfully.`,
        order_id: ord.order_id,
        is_edit: true
      });
    }

    // Case 2: Void an active intake cart in tbl_cart
    const cart = await DataFind(
      `SELECT * FROM tbl_cart WHERE created_by = '${loginas},${id}' LIMIT 1`
    );

    if (!cart || cart.length === 0) {
      return res.status(400).json({ success: false, message: "No active cart found to void." });
    }

    const cartRow = cart[0];
    const targetStoreId = cartRow.store_id || store || "1";
    const currentOrderId = cartRow.order_id || (await idfororder(targetStoreId));

    // Gather existing service line items from cart
    let serviceListVal = cartRow.service_list_id || "0";
    let combinedNote = `[VOID: ${safeReason}${safeNote ? (' - ' + safeNote) : ''}]`;

    // Persist this active cart as a VOID record in tbl_order
    const voidJobTypeId = cartRow.job_type_id ? Number(cartRow.job_type_id) : null;
    await DataInsert(
      "tbl_order",
      "order_id, order_type, order_date, ready_date, delivery_date, pickup_date, order_status, service_list, customer_id, store_id, created_by, addon_data, addon_price, sub_total, tax, coupon_id, coupon_discount, extra_discount, gross_total, paid_amount, balance_amount, payment_data, tax_amount, note, void_reason, voided_by, commission_status, stutus_change_date, job_type_id",
      `'${currentOrderId}',
       '${(cartRow.order_type || "Counter & Counter").replace(/'/g, "\\'")}',
       CURRENT_TIMESTAMP,
       CURRENT_TIMESTAMP,
       CURRENT_TIMESTAMP,
       CURRENT_TIMESTAMP,
       6,
       '${serviceListVal}',
       ${cartRow.customer_id || 0},
       ${targetStoreId},
       '${cartRow.created_by}',
       '${cartRow.addon_id || "0"}',
       ${cartRow.addon_price || 0},
       ${cartRow.sub_total || 0},
       '${cartRow.tax || 0}',
       ${cartRow.coupon_id || 0},
       ${cartRow.coupon_discount || 0},
       ${cartRow.extra_discount || 0},
       0,
       0,
       0,
       '0',
       ${cartRow.tax_amount || 0},
       '${combinedNote.replace(/'/g, "\\'")}',
       '${safeReason}',
       '${voidActor}',
       0,
       CURRENT_TIMESTAMP,
       ${voidJobTypeId ? voidJobTypeId : "NULL"}`,
      req.hostname,
      req.protocol
    );

    // Record notification
    await DataInsert(
      "tbl_notification",
      "invoice, date, sender, received, notification",
      `'${currentOrderId}', CURRENT_TIMESTAMP, '${id}', '${targetStoreId}', 'Order #${currentOrderId} was VOIDED at intake. Reason: ${safeReason}'`,
      req.hostname,
      req.protocol
    );

    // Generate brand new next sequential order ID for this store
    const nextOrderId = await idfororder(targetStoreId);

    // Reset tbl_cart with the new order ID
    const taxData = await DataFind(`SELECT tax_percent FROM tbl_store WHERE id = '${targetStoreId}'`);
    const taxVal = taxData.length > 0 ? (taxData[0].tax_percent || 0) : 0;

    await DataUpdate(
      "tbl_cart",
      `order_id = '${nextOrderId}',
       order_date = CURRENT_TIMESTAMP,
       service_list_id = '0',
       addon_id = '0',
       addon_price = 0,
       sub_total = 0,
       tax = ${taxVal},
       tax_amount = 0,
       extra_discount = 0,
       coupon_id = 0,
       coupon_discount = 0,
       gross_total = 0,
       paid_amount = 0,
       balance = 0,
       payment_type = 0,
       notes = '',
       customer_id = 0,
       order_type = 'Counter • Counter',
       job_type_id = NULL`,
      `created_by = '${loginas},${id}'`,
      req.hostname,
      req.protocol
    );

    return res.status(200).json({
      success: true,
      message: `Order #${currentOrderId} has been recorded as VOID.`,
      voided_order_id: currentOrderId,
      new_order_id: nextOrderId
    });
  } catch (error) {
    console.error("Error in /admin/void_order:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Start a fresh new order session in POS
router.post("/new_order", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const cart = await DataFind(
      `SELECT * FROM tbl_cart WHERE created_by = '${loginas},${id}' LIMIT 1`
    );

    if (!cart || cart.length === 0) {
      return res.status(200).json({ success: true, redirect: "/admin/pos" });
    }

    const cartRow = cart[0];
    const targetStoreId = cartRow.store_id || store || "1";

    // Clean up any unlinked items in tbl_cart_servicelist
    if (cartRow.service_list_id && cartRow.service_list_id !== "0") {
      const oldIds = cartRow.service_list_id.split(",").filter((x) => x && x !== "0").join(",");
      if (oldIds) {
        await DataDelete("tbl_cart_servicelist", `id IN (${oldIds})`, req.hostname, req.protocol);
      }
    }

    // Generate new order ID
    const nextOrderId = await idfororder(targetStoreId);
    const taxData = await DataFind(`SELECT tax_percent FROM tbl_store WHERE id = '${targetStoreId}'`);
    const taxVal = taxData.length > 0 ? (taxData[0].tax_percent || 0) : 0;

    await DataUpdate(
      "tbl_cart",
      `order_id = '${nextOrderId}',
       order_date = CURRENT_TIMESTAMP,
       service_list_id = '0',
       addon_id = '0',
       addon_price = 0,
       sub_total = 0,
       tax = ${taxVal},
       tax_amount = 0,
       extra_discount = 0,
       coupon_id = 0,
       coupon_discount = 0,
       gross_total = 0,
       paid_amount = 0,
       balance = 0,
       payment_type = 0,
       notes = '',
       customer_id = 0,
       order_type = 'Counter • Counter',
       job_type_id = NULL`,
      `created_by = '${loginas},${id}'`,
      req.hostname,
      req.protocol
    );

    return res.status(200).json({
      success: true,
      message: "New order session started.",
      new_order_id: nextOrderId
    });
  } catch (error) {
    console.error("Error in /admin/new_order:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Save current POS cart as a Draft order (order_status = 8)
router.post("/save_draft_order", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);

    const cart = await DataFind(
      `SELECT * FROM tbl_cart WHERE created_by = '${loginas},${id}' LIMIT 1`
    );

    if (!cart || cart.length === 0) {
      return res.status(400).json({ success: false, message: "Cart not found." });
    }

    const cartRow = cart[0];
    const serviceListId = (cartRow.service_list_id && String(cartRow.service_list_id).trim() !== "0")
      ? cartRow.service_list_id
      : "";

    if (!serviceListId) {
      return res.status(400).json({ success: false, message: "Cart is empty. Please add services before saving draft." });
    }

    // Resolve customer ID
    let customerId = (req.body.customer_id && req.body.customer_id != "0")
      ? req.body.customer_id
      : (cartRow.customer_id && cartRow.customer_id != "0")
        ? cartRow.customer_id
        : "0";

    if (!customerId || customerId == "0") {
      const defaultCust = await DataFind(
        "SELECT id FROM tbl_customer WHERE name = 'Walk in customer' LIMIT 1"
      );
      customerId = (defaultCust && defaultCust.length > 0) ? String(defaultCust[0].id) : "1";
    }

    const targetStoreId = cartRow.store_id || store || "1";

    let orderid = (cartRow.order_id && cartRow.order_id.trim()) ? cartRow.order_id.trim() : null;
    const existingOrder = orderid ? await DataFind(`SELECT id FROM tbl_order WHERE order_id = '${orderid}' LIMIT 1`) : [];
    if (!orderid || existingOrder.length > 0) {
      orderid = await idfororder(targetStoreId);
    }

    let order_date = new Date(cartRow.order_date || Date.now());
    let order_day = (order_date.getDate() < 10 ? "0" : "") + order_date.getDate();
    let order_month = (order_date.getMonth() + 1 < 10 ? "0" : "") + (order_date.getMonth() + 1);
    let order_year = order_date.getFullYear();
    let order_fullDate = `${order_year}-${order_month}-${order_day}`;

    let order_type = req.body.order_type || cartRow.order_type || "Counter & Counter";

    let finalReadyDate = req.body.readydate || cartRow.ready_date;
    let finalDeliveryDate = req.body.deliverydate || cartRow.delivery_date;
    let finalPickupDate = req.body.pickupdate || cartRow.pickup_date || null;

    if (finalReadyDate && !(finalReadyDate instanceof Date)) {
      finalReadyDate = new Date(finalReadyDate);
    }
    if (finalReadyDate && !isNaN(finalReadyDate.getTime())) {
      let rDay = (finalReadyDate.getDate() < 10 ? "0" : "") + finalReadyDate.getDate();
      let rMonth = (finalReadyDate.getMonth() + 1 < 10 ? "0" : "") + (finalReadyDate.getMonth() + 1);
      let rYear = finalReadyDate.getFullYear();
      let rHours = (finalReadyDate.getHours() < 10 ? "0" : "") + finalReadyDate.getHours();
      let rMins = (finalReadyDate.getMinutes() < 10 ? "0" : "") + finalReadyDate.getMinutes();
      finalReadyDate = `${rYear}-${rMonth}-${rDay} ${rHours}:${rMins}:00`;
    } else {
      finalReadyDate = `${order_fullDate} 17:00:00`;
    }

    if (finalDeliveryDate && !(finalDeliveryDate instanceof Date)) {
      finalDeliveryDate = new Date(finalDeliveryDate);
    }
    if (finalDeliveryDate && !isNaN(finalDeliveryDate.getTime())) {
      let dDay = (finalDeliveryDate.getDate() < 10 ? "0" : "") + finalDeliveryDate.getDate();
      let dMonth = (finalDeliveryDate.getMonth() + 1 < 10 ? "0" : "") + (finalDeliveryDate.getMonth() + 1);
      let dYear = finalDeliveryDate.getFullYear();
      let dHours = (finalDeliveryDate.getHours() < 10 ? "0" : "") + finalDeliveryDate.getHours();
      let dMins = (finalDeliveryDate.getMinutes() < 10 ? "0" : "") + finalDeliveryDate.getMinutes();
      finalDeliveryDate = `${dYear}-${dMonth}-${dDay} ${dHours}:${dMins}:00`;
    } else {
      finalDeliveryDate = finalReadyDate;
    }

    if (finalPickupDate && !(finalPickupDate instanceof Date)) {
      finalPickupDate = new Date(finalPickupDate);
    }
    if (finalPickupDate && !isNaN(finalPickupDate.getTime())) {
      let pDay = (finalPickupDate.getDate() < 10 ? "0" : "") + finalPickupDate.getDate();
      let pMonth = (finalPickupDate.getMonth() + 1 < 10 ? "0" : "") + (finalPickupDate.getMonth() + 1);
      let pYear = finalPickupDate.getFullYear();
      let pHours = (finalPickupDate.getHours() < 10 ? "0" : "") + finalPickupDate.getHours();
      let pMins = (finalPickupDate.getMinutes() < 10 ? "0" : "") + finalPickupDate.getMinutes();
      finalPickupDate = `${pYear}-${pMonth}-${pDay} ${pHours}:${pMins}:00`;
    } else {
      finalPickupDate = null;
    }

    const cartGross = parseFloat(cartRow.gross_total) || 0;
    const cartSub = parseFloat(cartRow.sub_total) || 0;
    const cartAddon = parseFloat(cartRow.addon_price) || 0;
    const cartCoupon = parseFloat(cartRow.coupon_discount) || 0;
    const cartTaxAmt = parseFloat(cartRow.tax_amount) || 0;
    const extraDiscount = parseFloat(req.body.extradiscount || cartRow.extra_discount || 0) || 0;
    const gross = Math.max(0, cartGross - extraDiscount);
    const paid_amount = 0;
    const balance = gross;
    const note = req.body.note || cartRow.notes || "";
    const reference_number = req.body.reference_number || "";

    // Insert order with order_status = 8 (Draft)
    const draftJobTypeId = cartRow.job_type_id ? Number(cartRow.job_type_id) : null;
    const order = await DataInsert(
      `tbl_order`,
      `order_id,order_date,ready_date,delivery_date,pickup_date,order_type,order_status,service_list,customer_id,created_by,store_id,addon_data,addon_price,sub_total,tax,coupon_id,coupon_discount,extra_discount,gross_total,paid_amount,balance_amount,payment_data,tax_amount,note,master_comission,commission_status,reference_number,job_type_id`,
      `'${orderid}',
       '${order_fullDate}','${finalReadyDate}','${finalDeliveryDate}',${finalPickupDate ? `'${finalPickupDate}'` : 'NULL'},'${order_type.replace(/'/g, "\\'")}',8,'${serviceListId}','${customerId}','${cartRow.created_by}','${targetStoreId}','${cartRow.addon_id || '0'}',${cartAddon},${cartSub},'${cartRow.tax || 0}','${cartRow.coupon_id || 0}',${cartCoupon},${extraDiscount},${gross},${paid_amount},${balance},'0',${cartTaxAmt},'${note.replace(/'/g, "\\'")}',0,'1','${reference_number.replace(/'/g, "\\'")}',${draftJobTypeId ? draftJobTypeId : 'NULL'}`,
      req.hostname,
      req.protocol
    );

    if (order == -1) {
      return res.status(500).json({
        success: false,
        message: process.env.dataerror || "Database error creating draft order."
      });
    }

    // Reset cashier's cart and allocate brand new order ID for next order
    const nextOrderId = await idfororder(targetStoreId);
    const taxData = await DataFind(`SELECT tax_percent FROM tbl_store WHERE id = '${targetStoreId}'`);
    const taxVal = taxData.length > 0 ? (taxData[0].tax_percent || 0) : 0;

    await DataUpdate(
      "tbl_cart",
      `order_id = '${nextOrderId}',
       order_date = CURRENT_TIMESTAMP,
       service_list_id = '0',
       addon_id = '0',
       addon_price = 0,
       sub_total = 0,
       tax = ${taxVal},
       tax_amount = 0,
       extra_discount = 0,
       coupon_id = 0,
       coupon_discount = 0,
       gross_total = 0,
       paid_amount = 0,
       balance = 0,
       payment_type = 0,
       notes = '',
       customer_id = 0,
       order_type = 'Counter • Counter',
       job_type_id = NULL`,
      `created_by = '${loginas},${id}'`,
      req.hostname,
      req.protocol
    );

    return res.status(200).json({
      success: true,
      order_id: orderid,
      id: order.insertId,
      new_order_id: nextOrderId,
      message: `Draft order #${orderid} saved successfully.`
    });
  } catch (error) {
    console.error("Error in /admin/save_draft_order:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Helper to resolve the original catalog rate of a cart/order service line item
async function resolveOriginalServiceRate(serviceRow) {
  if (!serviceRow) return 0;
  const storedOrig = parseFloat(serviceRow.original_rate);
  if (!isNaN(storedOrig) && storedOrig > 0) {
    return storedOrig;
  }
  try {
    if (serviceRow.service_id) {
      const svcRows = await DataFind(
        `SELECT services_type_id, services_type_price FROM tbl_services WHERE id = '${serviceRow.service_id}' LIMIT 1`,
      );
      if (svcRows && svcRows.length > 0) {
        const types = String(svcRows[0].services_type_id || "")
          .split(",")
          .map((t) => t.trim());
        const prices = String(svcRows[0].services_type_price || "")
          .split(",")
          .map((p) => p.trim());
        const idx = types.indexOf(String(serviceRow.service_type_id || "").trim());
        if (idx !== -1 && prices[idx] !== undefined) {
          const catPrice = parseFloat(prices[idx]);
          if (!isNaN(catPrice) && catPrice >= 0) {
            return catPrice;
          }
        }
      }
    }
  } catch (e) {
    console.error("Error resolving original service rate:", e);
  }
  return parseFloat(serviceRow.service_type_price) || 0;
}

// change service value (overrides rate to store's override_rate_percent of value, or resets to original_rate)
router.post("/changevalue", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (!canOverridePosPriceDiscount(accessdata)) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to override item rates.",
      });
    }
    const { id: serviceid, item_value, reset } = req.body;

    const service = await DataFind(
      `SELECT * FROM tbl_cart_servicelist WHERE id=${serviceid}`,
    );
    if (!service || service.length === 0) {
      return res.status(404).json({ error: "Service item not found" });
    }

    const cartCheck = await DataFind(
      "SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    const storeId =
      cartCheck && cartCheck.length > 0 && cartCheck[0].store_id
        ? cartCheck[0].store_id
        : store;
    const storeRows = storeId
      ? await DataFind(
          `SELECT override_rate_percent FROM tbl_store WHERE id='${storeId}' LIMIT 1`,
        )
      : [];
    const overridePercent =
      storeRows &&
      storeRows.length > 0 &&
      storeRows[0].override_rate_percent !== undefined &&
      storeRows[0].override_rate_percent !== null
        ? parseFloat(storeRows[0].override_rate_percent)
        : 10;

    const origRate = await resolveOriginalServiceRate(service[0]);
    const isReset =
      reset === true ||
      reset === "true" ||
      reset === 1 ||
      reset === "1" ||
      item_value === "" ||
      item_value === null ||
      item_value === undefined ||
      isNaN(parseFloat(item_value)) ||
      parseFloat(item_value) <= 0;

    const finalItemValue = isReset
      ? 0
      : parseFloat(parseFloat(item_value).toFixed(2));
    const valueExtraCharge = isReset
      ? 0
      : parseFloat(((finalItemValue * overridePercent) / 100).toFixed(2));
    const finalPrice = isReset
      ? origRate
      : parseFloat((origRate + valueExtraCharge).toFixed(2));

    const amount_diff = parseFloat(
      (
        parseFloat(finalPrice) * parseFloat(service[0].service_quntity) -
        parseFloat(service[0].service_type_price) *
          parseFloat(service[0].service_quntity)
      ).toFixed(2),
    );

    const updateservice = await DataUpdate(
      `tbl_cart_servicelist`,
      `service_type_price=${finalPrice}, item_value=${finalItemValue}, original_rate=${origRate}, brand_id=0, brand_label='', brand_category='', brand_upcharge_percent=0, brand_price_multiplier=1`,
      `id=${serviceid}`,
      req.hostname,
      req.protocol,
    );

    if (updateservice == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const cartupdate = await DataUpdate(
      `tbl_cart`,
      `
        coupon_id='0',
        coupon_discount='0',
        sub_total = ROUND(sub_total + ${amount_diff}, 2),
        tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * tax / 100, 2),
        gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
        balance = ROUND(gross_total - paid_amount, 2)
      `,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cartupdate == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const cart = await DataFind(
      "SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    const cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        cart[0].service_list_id +
        "')",
    );

    return res.status(200).json({
      cart: cart[0],
      cartservice,
      loginas,
      override_rate_percent: overridePercent,
    });
  } catch (error) {
    console.log(error);
    return res.status(500).json({ error: error.message });
  }
});

// edit mode change service value (overrides rate to store's override_rate_percent of value, or resets to original_rate)
router.post("/edit_changevalue", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (!canOverridePosPriceDiscount(accessdata)) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to override item rates.",
      });
    }
    const { id: serviceid, item_value, reset, order_id } = req.body;

    const service = await DataFind(
      `SELECT * FROM tbl_cart_servicelist WHERE id=${serviceid}`,
    );
    if (!service || service.length === 0) {
      return res.status(404).json({ error: "Service item not found" });
    }

    const old_order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${order_id}'`,
    );
    if (!old_order_date || old_order_date.length === 0) {
      return res.status(404).json({ error: "Order not found" });
    }

    const store_data = await DataFind(
      `SELECT * FROM tbl_store WHERE id = '${old_order_date[0].store_id}'`,
    );
    const overridePercent =
      store_data &&
      store_data.length > 0 &&
      store_data[0].override_rate_percent !== undefined &&
      store_data[0].override_rate_percent !== null
        ? parseFloat(store_data[0].override_rate_percent)
        : 10;

    const origRate = await resolveOriginalServiceRate(service[0]);
    const isReset =
      reset === true ||
      reset === "true" ||
      reset === 1 ||
      reset === "1" ||
      item_value === "" ||
      item_value === null ||
      item_value === undefined ||
      isNaN(parseFloat(item_value)) ||
      parseFloat(item_value) <= 0;

    const finalItemValue = isReset
      ? 0
      : parseFloat(parseFloat(item_value).toFixed(2));
    const valueExtraCharge = isReset
      ? 0
      : parseFloat(((finalItemValue * overridePercent) / 100).toFixed(2));
    const finalPrice = isReset
      ? origRate
      : parseFloat((origRate + valueExtraCharge).toFixed(2));

    const amount_diff = parseFloat(
      (
        parseFloat(finalPrice) * parseFloat(service[0].service_quntity) -
        parseFloat(service[0].service_type_price) *
          parseFloat(service[0].service_quntity)
      ).toFixed(2),
    );

    const updateservice = await DataUpdate(
      `tbl_cart_servicelist`,
      `service_type_price = ${finalPrice}, item_value = ${finalItemValue}, original_rate = ${origRate}, brand_id = 0, brand_label = '', brand_category = '', brand_upcharge_percent = 0, brand_price_multiplier = 1`,
      `id = ${serviceid}`,
      req.hostname,
      req.protocol,
    );

    if (updateservice === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const shopCommission =
      store_data && store_data[0] ? store_data[0].shop_commission || 0 : 0;

    const updateOrder = await DataUpdate(
      `tbl_order`,
      ` coupon_id = '0',
        coupon_discount = '0',
        sub_total = ROUND(sub_total + ${amount_diff}, 2),
        tax_amount = ROUND((sub_total + addon_price - coupon_discount) * tax / 100, 2),
        gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
        balance_amount = ROUND(gross_total - paid_amount, 2),
        master_comission = ROUND((gross_total * ${shopCommission}) / 100, 2)
      `,
      `id = '${order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (updateOrder === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const order_date = await DataFind(
      "SELECT * FROM tbl_order WHERE id = '" + order_id + "'",
    );
    const cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        order_date[0].service_list +
        "')",
    );

    return res.status(200).json({
      order_date: order_date[0],
      cartservice,
      loginas,
      override_rate_percent: overridePercent,
    });
  } catch (error) {
    console.log(error);
    return res.status(500).json({ error: error.message });
  }
});

// search garment brands by pos_search_key (and brand_label)
router.get("/search_brands", auth, async (req, res) => {
  try {
    const rawQ = String(req.query.q || "").trim();
    const safeQ = rawQ.replace(/'/g, "''");
    const normKey = rawQ
      .toUpperCase()
      .replace(/[^A-Z0-9\s]/g, "")
      .trim()
      .replace(/'/g, "''");

    let sql = "";
    if (!rawQ) {
      sql = `SELECT id, brand_label, category, upcharge_percent, price_multiplier, garment_specialty_note, manager_approval, classification_status, pos_search_key 
             FROM tbl_garment_brands 
             ORDER BY brand_label ASC 
             LIMIT 100`;
    } else {
      const searchCond = normKey
        ? `(pos_search_key LIKE '%${normKey}%' OR pos_search_key LIKE '%${safeQ}%' OR brand_label LIKE '%${safeQ}%')`
        : `(pos_search_key LIKE '%${safeQ}%' OR brand_label LIKE '%${safeQ}%')`;
      const prefixKey = normKey || safeQ.toUpperCase();
      sql = `SELECT id, brand_label, category, upcharge_percent, price_multiplier, garment_specialty_note, manager_approval, classification_status, pos_search_key 
             FROM tbl_garment_brands 
             WHERE ${searchCond}
             ORDER BY (CASE WHEN pos_search_key = '${prefixKey}' THEN 0 WHEN pos_search_key LIKE '${prefixKey}%' THEN 1 ELSE 2 END), brand_label ASC 
             LIMIT 150`;
    }

    const brands = await DataFind(sql);
    return res.status(200).json({ success: true, brands: brands || [] });
  } catch (error) {
    console.error("Error in /admin/search_brands:", error);
    return res.status(500).json({ success: false, brands: [], error: error.message });
  }
});

// Check Garment Tag OCR Microservice health
router.get("/scan_ocr_health", auth, async (req, res) => {
  try {
    const { store } = req.user;
    let url = (req.query.url || "").trim();
    if (!url) {
      const targetStoreId = req.query.store_id || store || "";
      let ocrServerUrl = "http://127.0.0.1:5000/api/scan";
      if (targetStoreId) {
        const storeRows = await DataFind(`SELECT ocr_server_url FROM tbl_store WHERE id='${targetStoreId}' LIMIT 1`);
        if (storeRows && storeRows.length > 0 && storeRows[0].ocr_server_url) {
          ocrServerUrl = storeRows[0].ocr_server_url.trim();
        }
      }
      if (!ocrServerUrl || ocrServerUrl === "http://127.0.0.1:5000/api/scan") {
        const masterRows = await DataFind(`SELECT ocr_server_url FROM tbl_master_shop LIMIT 1`);
        if (masterRows && masterRows.length > 0 && masterRows[0].ocr_server_url) {
          ocrServerUrl = masterRows[0].ocr_server_url.trim();
        }
      }
      url = ocrServerUrl || "http://127.0.0.1:5000/api/scan";
    }

    let healthUrl = url;
    if (healthUrl.endsWith("/api/scan")) {
      healthUrl = healthUrl.replace(/\/api\/scan$/, "/health");
    } else {
      try {
        const u = new URL(healthUrl);
        healthUrl = `${u.origin}/health`;
      } catch (e) {
        healthUrl = url.replace(/\/+$/, "") + "/health";
      }
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4000);
    const healthRes = await fetch(healthUrl, { method: "GET", signal: controller.signal });
    clearTimeout(timeoutId);

    if (healthRes.ok) {
      const data = await healthRes.json();
      return res.status(200).json({ ok: true, url, healthUrl, data });
    } else {
      return res.status(healthRes.status).json({ ok: false, url, healthUrl, status: healthRes.status });
    }
  } catch (err) {
    return res.status(502).json({ ok: false, error: err.message });
  }
});

// Scan garment cloth details via OCR Microservice proxy
router.post("/scan_ocr", auth, upload.single("image"), async (req, res) => {
  try {
    const { store } = req.user;
    const targetStoreId = req.body.store_id || store || "";
    const threshold = req.body.threshold || "80";

    // Resolve OCR server endpoint
    let ocrServerUrl = "http://127.0.0.1:5000/api/scan";
    if (targetStoreId) {
      const storeRows = await DataFind(`SELECT ocr_server_url FROM tbl_store WHERE id='${targetStoreId}' LIMIT 1`);
      if (storeRows && storeRows.length > 0 && storeRows[0].ocr_server_url) {
        ocrServerUrl = storeRows[0].ocr_server_url.trim();
      }
    }
    if (!ocrServerUrl || ocrServerUrl === "http://127.0.0.1:5000/api/scan") {
      const masterRows = await DataFind(`SELECT ocr_server_url FROM tbl_master_shop LIMIT 1`);
      if (masterRows && masterRows.length > 0 && masterRows[0].ocr_server_url) {
        ocrServerUrl = masterRows[0].ocr_server_url.trim();
      }
    }
    if (!ocrServerUrl) {
      ocrServerUrl = process.env.OCR_SERVER_URL || "http://127.0.0.1:5000/api/scan";
    }

    let forwardFormData = new FormData();
    forwardFormData.append("threshold", String(threshold));

    if (req.file) {
      const fileBytes = fs.readFileSync(req.file.path);
      const blob = new Blob([fileBytes], { type: req.file.mimetype || "image/jpeg" });
      forwardFormData.append("image", blob, req.file.originalname || "capture.jpg");
      try { fs.unlinkSync(req.file.path); } catch (e) {}
    } else if (req.body.image_base64) {
      forwardFormData.append("image_base64", String(req.body.image_base64));
    } else {
      return res.status(400).json({ ok: false, error: "No image provided for OCR scan." });
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12000);

    let ocrResponse;
    try {
      ocrResponse = await fetch(ocrServerUrl, {
        method: "POST",
        body: forwardFormData,
        signal: controller.signal,
      });
    } catch (netErr) {
      clearTimeout(timeoutId);
      console.error("OCR Microservice connection error:", netErr.message);
      return res.status(502).json({
        ok: false,
        error: `OCR Microservice unreachable at ${ocrServerUrl}. Please verify the Python service is running. (${netErr.message})`,
      });
    }
    clearTimeout(timeoutId);

    if (!ocrResponse.ok) {
      const errText = await ocrResponse.text();
      return res.status(ocrResponse.status).json({
        ok: false,
        error: `OCR service responded with status ${ocrResponse.status}: ${errText}`,
      });
    }

    const ocrData = await ocrResponse.json();
    return res.status(200).json(ocrData);
  } catch (err) {
    console.error("Error in /admin/scan_ocr:", err);
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// apply or clear garment brand on POS cart item
router.post("/changebrand", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const { id: serviceid, brand_id, primary_color, secondary_color, garment_pattern, gender } = req.body;

    const service = await DataFind(
      `SELECT * FROM tbl_cart_servicelist WHERE id=${serviceid}`,
    );
    if (!service || service.length === 0) {
      return res.status(404).json({ error: "Service item not found" });
    }

    const origRate = await resolveOriginalServiceRate(service[0]);
    let finalPrice = origRate;
    let bId = 0;
    let bLabel = "";
    let bCategory = "";
    let bUpcharge = 0;
    let bMultiplier = 1;

    if (brand_id && parseInt(brand_id) > 0) {
      const brandRows = await DataFind(
        `SELECT * FROM tbl_garment_brands WHERE id = ${parseInt(brand_id)} LIMIT 1`,
      );
      if (brandRows && brandRows.length > 0) {
        const b = brandRows[0];
        bId = parseInt(b.id) || 0;
        bLabel = String(b.brand_label || "").replace(/'/g, "''");
        bCategory = String(b.category || "").replace(/'/g, "''");
        bUpcharge = parseFloat(b.upcharge_percent) || 0;
        bMultiplier = parseFloat(b.price_multiplier) || 1;
        finalPrice = parseFloat((origRate * bMultiplier).toFixed(2));
      }
    }

    const amount_diff =
      parseFloat(finalPrice) * parseFloat(service[0].service_quntity) -
      parseFloat(service[0].service_type_price) *
        parseFloat(service[0].service_quntity);

    let extraFields = [];
    if (typeof primary_color !== "undefined") {
      const p = String(primary_color || "").replace(/'/g, "''");
      extraFields.push(`primary_color='${p}'`);
      const hex = resolveColorHex(p);
      if (hex) {
        extraFields.push(`service_color='${hex}'`);
      } else if (!p) {
        extraFields.push(`service_color='#000000'`);
      }
    }
    if (typeof secondary_color !== "undefined") {
      const s = String(secondary_color || "").replace(/'/g, "''");
      extraFields.push(`secondary_color='${s}'`);
    }
    if (typeof garment_pattern !== "undefined") {
      const pat = String(garment_pattern || "Solid").replace(/'/g, "''");
      extraFields.push(`garment_pattern='${pat}'`);
    }
    if (typeof gender !== "undefined") {
      const resolvedGender = await resolveActiveGender(gender);
      const safeGender = String(resolvedGender.fullname || "None").replace(/'/g, "''");
      extraFields.push(`gender='${safeGender}'`);
    }
    const extraSql = extraFields.length > 0 ? `, ${extraFields.join(", ")}` : "";

    const updateservice = await DataUpdate(
      `tbl_cart_servicelist`,
      `service_type_price=${finalPrice}, original_rate=${origRate}, brand_id=${bId}, brand_label='${bLabel}', brand_category='${bCategory}', brand_upcharge_percent=${bUpcharge}, brand_price_multiplier=${bMultiplier}${extraSql}`,
      `id=${serviceid}`,
      req.hostname,
      req.protocol,
    );

    if (updateservice == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const cartupdate = await DataUpdate(
      `tbl_cart`,
      `
        coupon_id='0',
        coupon_discount='0',
        sub_total = ROUND(sub_total + ${amount_diff}, 2),
        tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * tax / 100, 2),
        gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
        balance = ROUND(gross_total - paid_amount, 2)
      `,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cartupdate == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const cart = await DataFind(
      "SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    const cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        cart[0].service_list_id +
        "')",
    );

    return res.status(200).json({
      cart: cart[0],
      cartservice,
      loginas,
    });
  } catch (error) {
    console.error("Error in /admin/changebrand:", error);
    return res.status(500).json({ error: error.message });
  }
});

// apply or clear garment brand on Edit Order cart item
router.post("/edit_changebrand", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const { id: serviceid, brand_id, order_id, primary_color, secondary_color, garment_pattern, gender } = req.body;

    const service = await DataFind(
      `SELECT * FROM tbl_cart_servicelist WHERE id=${serviceid}`,
    );
    if (!service || service.length === 0) {
      return res.status(404).json({ error: "Service item not found" });
    }

    const old_order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${order_id}'`,
    );
    if (!old_order_date || old_order_date.length === 0) {
      return res.status(404).json({ error: "Order not found" });
    }

    const origRate = await resolveOriginalServiceRate(service[0]);
    let finalPrice = origRate;
    let bId = 0;
    let bLabel = "";
    let bCategory = "";
    let bUpcharge = 0;
    let bMultiplier = 1;

    if (brand_id && parseInt(brand_id) > 0) {
      const brandRows = await DataFind(
        `SELECT * FROM tbl_garment_brands WHERE id = ${parseInt(brand_id)} LIMIT 1`,
      );
      if (brandRows && brandRows.length > 0) {
        const b = brandRows[0];
        bId = parseInt(b.id) || 0;
        bLabel = String(b.brand_label || "").replace(/'/g, "''");
        bCategory = String(b.category || "").replace(/'/g, "''");
        bUpcharge = parseFloat(b.upcharge_percent) || 0;
        bMultiplier = parseFloat(b.price_multiplier) || 1;
        finalPrice = parseFloat((origRate * bMultiplier).toFixed(2));
      }
    }

    const amount_diff =
      parseFloat(finalPrice) * parseFloat(service[0].service_quntity) -
      parseFloat(service[0].service_type_price) *
        parseFloat(service[0].service_quntity);

    let extraFields = [];
    if (typeof primary_color !== "undefined") {
      const p = String(primary_color || "").replace(/'/g, "''");
      extraFields.push(`primary_color='${p}'`);
      const hex = resolveColorHex(p);
      if (hex) {
        extraFields.push(`service_color='${hex}'`);
      } else if (!p) {
        extraFields.push(`service_color='#000000'`);
      }
    }
    if (typeof secondary_color !== "undefined") {
      const s = String(secondary_color || "").replace(/'/g, "''");
      extraFields.push(`secondary_color='${s}'`);
    }
    if (typeof garment_pattern !== "undefined") {
      const pat = String(garment_pattern || "Solid").replace(/'/g, "''");
      extraFields.push(`garment_pattern='${pat}'`);
    }
    if (typeof gender !== "undefined") {
      const resolvedGender = await resolveActiveGender(gender);
      const safeGender = String(resolvedGender.fullname || "None").replace(/'/g, "''");
      extraFields.push(`gender='${safeGender}'`);
    }
    const extraSql = extraFields.length > 0 ? `, ${extraFields.join(", ")}` : "";

    const updateservice = await DataUpdate(
      `tbl_cart_servicelist`,
      `service_type_price = ${finalPrice}, original_rate = ${origRate}, brand_id = ${bId}, brand_label = '${bLabel}', brand_category = '${bCategory}', brand_upcharge_percent = ${bUpcharge}, brand_price_multiplier = ${bMultiplier}${extraSql}`,
      `id = ${serviceid}`,
      req.hostname,
      req.protocol,
    );

    if (updateservice === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const store_data = await DataFind(
      `SELECT * FROM tbl_store WHERE id = '${old_order_date[0].store_id}'`,
    );
    const shopCommission =
      store_data && store_data[0] ? store_data[0].shop_commission || 0 : 0;

    const updateOrder = await DataUpdate(
      `tbl_order`,
      ` coupon_id = '0',
        coupon_discount = '0',
        sub_total = ROUND(sub_total + ${amount_diff}, 2),
        tax_amount = ROUND((sub_total + addon_price - coupon_discount) * tax / 100, 2),
        gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
        balance_amount = ROUND(gross_total - paid_amount, 2),
        master_comission = ROUND((gross_total * ${shopCommission}) / 100, 2)
      `,
      `id = '${order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (updateOrder === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const order_date = await DataFind(
      "SELECT * FROM tbl_order WHERE id = '" + order_id + "'",
    );
    const cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        order_date[0].service_list +
        "')",
    );

    return res.status(200).json({
      order_date: order_date[0],
      cartservice,
      loginas,
    });
  } catch (error) {
    console.error("Error in /admin/edit_changebrand:", error);
    return res.status(500).json({ error: error.message });
  }
});

// change garment gender on POS / POS-2 cart item
router.post("/changegender", auth, async (req, res) => {
  try {
    const serviceId = parseInt(req.body.id, 10);
    if (!Number.isInteger(serviceId) || serviceId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid cart item ID" });
    }
    const resolvedGender = await resolveActiveGender(req.body.gender);
    const safeGender = String(resolvedGender.fullname || "None").replace(/'/g, "''");
    const existing = await DataFind(
      `SELECT id FROM tbl_cart_servicelist WHERE id=${serviceId} LIMIT 1`,
    );
    if (!existing || existing.length === 0) {
      return res.status(404).json({ success: false, message: "Service item not found" });
    }

    const updated = await DataUpdate(
      `tbl_cart_servicelist`,
      `gender='${safeGender}'`,
      `id=${serviceId}`,
      req.hostname,
      req.protocol,
    );
    if (updated === -1) {
      return res.status(500).json({
        success: false,
        message: process.env.dataerror || "Database operation failed",
      });
    }

    return res.status(200).json({
      success: true,
      id: serviceId,
      gender: resolvedGender.fullname,
      code: resolvedGender.code,
    });
  } catch (error) {
    console.error("Error in /admin/changegender:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// change garment gender on Edit Order cart item
router.post("/edit_changegender", auth, async (req, res) => {
  try {
    const serviceId = parseInt(req.body.id, 10);
    const orderId = parseInt(req.body.order_id, 10);
    if (!Number.isInteger(serviceId) || serviceId <= 0 || !Number.isInteger(orderId) || orderId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid order or item ID" });
    }
    const resolvedGender = await resolveActiveGender(req.body.gender);
    const safeGender = String(resolvedGender.fullname || "None").replace(/'/g, "''");
    const ordRows = await DataFind(
      `SELECT id, service_list FROM tbl_order WHERE id=${orderId} LIMIT 1`,
    );
    if (!ordRows || ordRows.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }
    const itemIds = String(ordRows[0].service_list || "")
      .split(",")
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => !isNaN(n) && n > 0);
    if (!itemIds.includes(serviceId)) {
      return res.status(404).json({ success: false, message: "Item does not belong to this order" });
    }

    const updated = await DataUpdate(
      `tbl_cart_servicelist`,
      `gender='${safeGender}'`,
      `id=${serviceId}`,
      req.hostname,
      req.protocol,
    );
    if (updated === -1) {
      return res.status(500).json({
        success: false,
        message: process.env.dataerror || "Database operation failed",
      });
    }

    return res.status(200).json({
      success: true,
      id: serviceId,
      order_id: orderId,
      gender: resolvedGender.fullname,
      code: resolvedGender.code,
    });
  } catch (error) {
    console.error("Error in /admin/edit_changegender:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// change service amount
router.post("/changeamount", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (!canOverridePosPriceDiscount(accessdata)) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to override item rates.",
      });
    }

    const { id: serviceid, price } = req.body;

    const service = await DataFind(
      `SELECT * FROM tbl_cart_servicelist WHERE id=${serviceid}`,
    );

    const amount_diff =
      parseFloat(price) * parseFloat(service[0].service_quntity) -
      parseFloat(service[0].service_type_price) *
        parseFloat(service[0].service_quntity);
    // const updateservice = await DataFind(
    //   "UPDATE tbl_cart_servicelist SET service_type_price=" +
    //     price +
    //     " WHERE id=" +
    //     serviceid +
    //     ""
    // );
    // const cartupdate = await DataFind(
    //   "UPDATE tbl_cart SET  coupon_id='0', coupon_discount='0', sub_total= ROUND(sub_total + " +
    //     amount_diff +
    //     ",2) , tax_amount =ROUND((sub_total + addon_price - coupon_discount - extra_discount)*tax / 100,2), gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance = ROUND(gross_total - paid_amount,2)  WHERE created_by='" +
    //     loginas +
    //     "," +
    //     id +
    //     "'"
    // );

    let updateservice = await DataUpdate(
      `tbl_cart_servicelist`,
      `service_type_price=${price}`,
      `id=${serviceid}`,
      req.hostname,
      req.protocol,
    );

    if (updateservice == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    let cartupdate = await DataUpdate(
      `tbl_cart`,
      `
                         coupon_id='0',
                         coupon_discount='0',
                         sub_total = ROUND(sub_total + ${amount_diff}, 2),
                         tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * tax / 100, 2),
                         gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
                         balance = ROUND(gross_total - paid_amount, 2)
                       `,
      `created_by='${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cartupdate == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        cart[0].service_list_id +
        "')",
    );

    res.status(200).json({ cart: cart[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// change service amount
router.post("/edit_changeamount", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (!canOverridePosPriceDiscount(accessdata)) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to override item rates.",
      });
    }

    const { id: serviceid, price, order_id } = req.body;

    const service = await DataFind(
      `SELECT * FROM tbl_cart_servicelist WHERE id=${serviceid}`,
    );

    const amount_diff =
      parseFloat(price) * parseFloat(service[0].service_quntity) -
      parseFloat(service[0].service_type_price) *
        parseFloat(service[0].service_quntity);

    const old_order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.body.order_id}'`,
    );

    const sub_total = (
      parseFloat(old_order_date[0].sub_total) + parseFloat(amount_diff)
    ).toFixed(2);
    const tax_amount = (
      (parseFloat(sub_total) +
        parseFloat(old_order_date[0].addon_price) -
        parseFloat(old_order_date[0].coupon_discount)) *
      (parseFloat(old_order_date[0].tax) / 100)
    ).toFixed(2);
    const gross_total = (
      parseFloat(sub_total) +
      parseFloat(tax_amount) +
      parseFloat(old_order_date[0].addon_price) -
      parseFloat(old_order_date[0].coupon_discount) -
      parseFloat(old_order_date[0].extra_discount)
    ).toFixed(2);
    // allow price modification freely

    // const updateservice = await DataFind(
    //   "UPDATE tbl_cart_servicelist SET service_type_price=" +
    //     price +
    //     " WHERE id=" +
    //     serviceid +
    //     ""
    // );

    const updateservice = await DataUpdate(
      `tbl_cart_servicelist`,
      `service_type_price = ${price}`,
      `id = ${serviceid}`,
      req.hostname,
      req.protocol,
    );

    if (updateservice === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const store_data = await DataFind(
      `SELECT * FROM tbl_store WHERE id = '${old_order_date[0].store_id}'`,
    );
    // await DataFind(
    //   "UPDATE tbl_order  SET coupon_id='0', coupon_discount='0', sub_total= ROUND(sub_total + " +
    //     amount_diff +
    //     ",2) , tax_amount =ROUND((sub_total + addon_price - coupon_discount)*tax / 100,2), gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance_amount = ROUND(gross_total - paid_amount,2), master_comission = ROUND((gross_total * '" +
    //     store_data[0].shop_commission +
    //     "') / 100,2)  WHERE id = '" +
    //     order_id +
    //     "'"
    // );

    const updateOrder = await DataUpdate(
      `tbl_order`,
      ` coupon_id = '0',
            coupon_discount = '0',
            sub_total = ROUND(sub_total + ${amount_diff}, 2),
            tax_amount = ROUND((sub_total + addon_price - coupon_discount) * tax / 100, 2),
            gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
            balance_amount = ROUND(gross_total - paid_amount, 2),
            master_comission = ROUND((gross_total * ${store_data[0].shop_commission}) / 100, 2)
          `,
      `id = '${order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (updateOrder === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    // const cartupdate = await DataFind("UPDATE tbl_cart SET sub_total= ROUND(sub_total + "+amount_diff+",2) , tax_amount =ROUND((sub_total + addon_price - coupon_discount - extra_discount)*tax / 100,2), gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance = ROUND(gross_total - paid_amount,2)  WHERE created_by='"+loginas+','+id+"'");

    const order_date = await DataFind(
      " SELECT * FROM tbl_order WHERE id = '" + order_id + "'",
    );
    const cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        order_date[0].service_list +
        "')",
    );

    res.status(200).json({ order_date: order_date[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// change service Quntity
router.post("/edit_changequntity", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;

    const { id: serviceid, qty, order_id } = req.body;

    const service = await DataFind(
      `SELECT * FROM tbl_cart_servicelist WHERE id=${serviceid}`,
    );
    const amount_diff =
      parseFloat(service[0].service_type_price) * parseFloat(qty) -
      parseFloat(service[0].service_type_price) *
        parseFloat(service[0].service_quntity);

    const old_order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.body.order_id}'`,
    );

    const sub_total = (
      parseFloat(old_order_date[0].sub_total) + parseFloat(amount_diff)
    ).toFixed(2);
    const tax_amount = (
      (parseFloat(sub_total) +
        parseFloat(old_order_date[0].addon_price) -
        parseFloat(old_order_date[0].coupon_discount)) *
      (parseFloat(old_order_date[0].tax) / 100)
    ).toFixed(2);
    const gross_total = (
      parseFloat(sub_total) +
      parseFloat(tax_amount) +
      parseFloat(old_order_date[0].addon_price) -
      parseFloat(old_order_date[0].coupon_discount) -
      parseFloat(old_order_date[0].extra_discount)
    ).toFixed(2);
    // allow quantity modification freely

    // const updateservice = await DataFind(
    //   "UPDATE tbl_cart_servicelist SET service_quntity=" +
    //     qty +
    //     " WHERE id=" +
    //     serviceid +
    //     ""
    // );

    const existingItemAddons = parseItemAddons(service[0].addons_json);
    const { lineTotal: updatedItemAddonTotal } = calculateItemAddonLineTotal(existingItemAddons, qty);

    const updateServiceQty = await DataUpdate(
      `tbl_cart_servicelist`,
      `service_quntity = ${qty}, addon_price = ${updatedItemAddonTotal}`,
      `id = ${serviceid}`,
      req.hostname,
      req.protocol,
    );

    if (updateServiceQty === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const store_data = await DataFind(
      `SELECT * FROM tbl_store WHERE id = '${old_order_date[0].store_id}'`,
    );

    const updateOrder = await DataUpdate(
      `tbl_order`,
      `
    coupon_id = '0',
    coupon_discount = '0',
    sub_total = ROUND(sub_total + ${amount_diff}, 2),
    tax_amount = ROUND((sub_total + addon_price - coupon_discount) * (tax / 100), 2),
    gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
    balance_amount = ROUND(gross_total - paid_amount, 2),
    master_comission = ROUND((gross_total * ${store_data[0].shop_commission}) / 100, 2)
  `,
      `id = '${order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (updateOrder === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    if (existingItemAddons.length > 0 || parseFloat(service[0].addon_price || 0) > 0) {
      await recalcOrderAddonAndTotals(order_id, req.hostname, req.protocol);
    }

    const order_date = await DataFind(
      " SELECT * FROM tbl_order WHERE id = '" + order_id + "'",
    );
    const cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        order_date[0].service_list +
        "')",
    );

    res.status(200).json({ order_date: order_date[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// change service Quntity
router.post("/changequntity", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;

    const { id: serviceid, qty } = req.body;

    const service = await DataFind(
      `SELECT * FROM tbl_cart_servicelist WHERE id=${serviceid}`,
    );
    const amount_diff =
      parseFloat(service[0].service_type_price) * parseFloat(qty) -
      parseFloat(service[0].service_type_price) *
        parseFloat(service[0].service_quntity);

    // const updateservice = await DataFind(
    //   "UPDATE tbl_cart_servicelist SET service_quntity=" +
    //     qty +
    //     " WHERE id=" +
    //     serviceid +
    //     ""
    // );

    const existingCartItemAddons = parseItemAddons(service[0].addons_json);
    const { lineTotal: updatedCartItemAddonTotal } = calculateItemAddonLineTotal(existingCartItemAddons, qty);

    const updateservice = await DataUpdate(
      "tbl_cart_servicelist",
      `service_quntity = ${qty}, addon_price = ${updatedCartItemAddonTotal}`,
      `id = ${serviceid}`,
      req.hostname,
      req.protocol,
    );

    if (updateservice === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const cartupdate = await DataUpdate(
      "tbl_cart",
      `coupon_id = '0', 
        coupon_discount = '0',
        sub_total = ROUND(sub_total + ${amount_diff}, 2),
        tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * (tax / 100), 2),
        gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
        balance = ROUND(gross_total - paid_amount, 2)`,
      `created_by = '${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cartupdate === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    await recalcCartAddonAndTotals(`${loginas},${id}`, req.hostname, req.protocol);

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        cart[0].service_list_id +
        "')",
    );

    res.status(200).json({ cart: cart[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// Per-Item Addons on POS / POS-2 active cart
router.post("/item_addons", auth, async (req, res) => {
  try {
    const { id, loginas } = req.user;
    const serviceListId = parseInt(req.body.service_list_id, 10);
    if (!Number.isInteger(serviceListId) || serviceListId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid cart item ID." });
    }

    const createdByKey = `${loginas},${id}`;
    const cartRows = await DataFind(`SELECT * FROM tbl_cart WHERE created_by='${createdByKey}' LIMIT 1`);
    if (!cartRows || cartRows.length === 0) {
      return res.status(404).json({ success: false, message: "Active cart not found." });
    }

    const itemRows = await DataFind(`SELECT * FROM tbl_cart_servicelist WHERE id=${serviceListId} LIMIT 1`);
    if (!itemRows || itemRows.length === 0) {
      return res.status(404).json({ success: false, message: "Cart item not found." });
    }
    const itemRow = itemRows[0];
    const itemQty = Math.max(1, parseFloat(itemRow.service_quntity) || 1);

    const isClear = String(req.body.clear_addons || "") === "1";
    const rawAddon = req.body.addon;
    const addonIds = isClear
      ? []
      : (Array.isArray(rawAddon) ? rawAddon : String(rawAddon || "").split(","))
          .map((v) => parseInt(String(v).trim(), 10))
          .filter((n) => Number.isInteger(n) && n > 0);

    const selectedAddons = [];
    for (const addonId of addonIds) {
      const aRows = await DataFind(`SELECT id, addon, price FROM tbl_addons WHERE id=${addonId} LIMIT 1`);
      if (aRows && aRows.length > 0) {
        const customRaw = req.body["addon_price_" + addonId];
        const unitPrice =
          customRaw !== undefined && String(customRaw).trim() !== ""
            ? Math.max(0, parseFloat(customRaw) || 0)
            : Math.max(0, parseFloat(aRows[0].price) || 0);
        selectedAddons.push({
          id: Number(aRows[0].id),
          name: String(aRows[0].addon || "").trim(),
          price: Number(unitPrice.toFixed(2)),
          default_price: Number((parseFloat(aRows[0].price) || 0).toFixed(2)),
        });
      }
    }

    const { lineTotal } = calculateItemAddonLineTotal(selectedAddons, itemQty);
    const serializedJson = selectedAddons.length > 0 ? JSON.stringify(selectedAddons).replace(/'/g, "''") : "";
    const jsonSql = serializedJson ? `'${serializedJson}'` : "NULL";

    const upd = await DataUpdate(
      "tbl_cart_servicelist",
      `addons_json = ${jsonSql}, addon_price = ${lineTotal}`,
      `id = ${serviceListId}`,
      req.hostname,
      req.protocol,
    );
    if (upd === -1) {
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const updatedCart = await recalcCartAddonAndTotals(createdByKey, req.hostname, req.protocol);
    const cartservice = await DataFind(
      "SELECT * FROM tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        updatedCart.service_list_id +
        "')",
    );

    return res.status(200).json({
      success: true,
      cart: updatedCart,
      cartservice,
      itemId: serviceListId,
      itemAddons: selectedAddons,
      loginas,
    });
  } catch (error) {
    console.error("Error in POST /admin/item_addons:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Per-Item Addons on Edit Order mode
router.post("/edit_item_addons", auth, async (req, res) => {
  try {
    const { loginas } = req.user;
    const serviceListId = parseInt(req.body.service_list_id, 10);
    const orderId = parseInt(req.body.order_id, 10);
    if (!Number.isInteger(serviceListId) || serviceListId <= 0 || !Number.isInteger(orderId) || orderId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid order or item ID." });
    }

    const ordRows = await DataFind(`SELECT * FROM tbl_order WHERE id=${orderId} LIMIT 1`);
    if (!ordRows || ordRows.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found." });
    }

    const itemIds = String(ordRows[0].service_list || "")
      .split(",")
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => Number.isInteger(n) && n > 0);
    if (!itemIds.includes(serviceListId)) {
      return res.status(404).json({ success: false, message: "Item does not belong to this order." });
    }

    const itemRows = await DataFind(`SELECT * FROM tbl_cart_servicelist WHERE id=${serviceListId} LIMIT 1`);
    if (!itemRows || itemRows.length === 0) {
      return res.status(404).json({ success: false, message: "Order item not found." });
    }
    const itemRow = itemRows[0];
    const itemQty = Math.max(1, parseFloat(itemRow.service_quntity) || 1);

    const isClear = String(req.body.clear_addons || "") === "1";
    const rawAddon = req.body.addon;
    const addonIds = isClear
      ? []
      : (Array.isArray(rawAddon) ? rawAddon : String(rawAddon || "").split(","))
          .map((v) => parseInt(String(v).trim(), 10))
          .filter((n) => Number.isInteger(n) && n > 0);

    const selectedAddons = [];
    for (const addonId of addonIds) {
      const aRows = await DataFind(`SELECT id, addon, price FROM tbl_addons WHERE id=${addonId} LIMIT 1`);
      if (aRows && aRows.length > 0) {
        const customRaw = req.body["addon_price_" + addonId];
        const unitPrice =
          customRaw !== undefined && String(customRaw).trim() !== ""
            ? Math.max(0, parseFloat(customRaw) || 0)
            : Math.max(0, parseFloat(aRows[0].price) || 0);
        selectedAddons.push({
          id: Number(aRows[0].id),
          name: String(aRows[0].addon || "").trim(),
          price: Number(unitPrice.toFixed(2)),
          default_price: Number((parseFloat(aRows[0].price) || 0).toFixed(2)),
        });
      }
    }

    const { lineTotal } = calculateItemAddonLineTotal(selectedAddons, itemQty);
    const serializedJson = selectedAddons.length > 0 ? JSON.stringify(selectedAddons).replace(/'/g, "''") : "";
    const jsonSql = serializedJson ? `'${serializedJson}'` : "NULL";

    const upd = await DataUpdate(
      "tbl_cart_servicelist",
      `addons_json = ${jsonSql}, addon_price = ${lineTotal}`,
      `id = ${serviceListId}`,
      req.hostname,
      req.protocol,
    );
    if (upd === -1) {
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const updatedOrder = await recalcOrderAddonAndTotals(orderId, req.hostname, req.protocol);
    const cartservice = await DataFind(
      "SELECT * FROM tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        updatedOrder.service_list +
        "')",
    );

    return res.status(200).json({
      success: true,
      order_date: updatedOrder,
      cartservice,
      itemId: serviceListId,
      itemAddons: selectedAddons,
      loginas,
    });
  } catch (error) {
    console.error("Error in POST /admin/edit_item_addons:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Add Addons's to cart
router.post("/addonsadd", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var addon = req.body.addon;
    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );

    const isClear = String(req.body.clear_addons || "") === "1";
    const hasCustomTotal =
      !isClear &&
      req.body.custom_addon_price !== undefined &&
      req.body.custom_addon_price !== "";

    if (isClear) {
      addon = "0";
    } else if (addon !== undefined) {
      addon = Array.isArray(addon) ? addon.join(",") : String(addon || "0");
      if (!addon.trim()) addon = "0";
    } else if (hasCustomTotal && cart && cart.length > 0) {
      addon = String(cart[0].addon_id || "0");
    } else {
      addon = "0";
    }

    const newaddonarry = String(addon)
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s && s !== "0");

    var price = 0;
    const selected_addons = [];

    for (const addonId of newaddonarry) {
      const cleanId = parseInt(addonId, 10);
      if (!cleanId) continue;
      const x = await DataFind(
        "SELECT id, addon, price FROM tbl_addons WHERE id=" + cleanId,
      );
      if (x && x.length > 0) {
        const customItemRateRaw = req.body["addon_price_" + cleanId];
        const itemPrice =
          customItemRateRaw !== undefined && String(customItemRateRaw).trim() !== ""
            ? Math.max(0, parseFloat(customItemRateRaw) || 0)
            : Math.max(0, parseFloat(x[0].price) || 0);
        price += itemPrice;
        selected_addons.push({
          id: x[0].id,
          addon: x[0].addon,
          price: Number(itemPrice.toFixed(2)),
          default_price: Number((parseFloat(x[0].price) || 0).toFixed(2)),
        });
      }
    }

    if (hasCustomTotal) {
      price = Math.max(0, parseFloat(req.body.custom_addon_price) || 0);
    }
    price = Number(price.toFixed(2));
    const finalAddonStr = newaddonarry.length > 0 ? newaddonarry.join(",") : "0";

    const cartupdate = await DataUpdate(
      "tbl_cart",
      `addon_id = '${finalAddonStr}',
   addon_price = ${price},
   tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * tax / 100, 2),
   gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
   balance = ROUND(gross_total - paid_amount, 2)`,
      `created_by = '${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cartupdate === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        cart[0].service_list_id +
        "')",
    );

    return res.status(200).json({
      success: true,
      cart: cart[0],
      cartservice,
      selected_addons,
      loginas,
    });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// Add Addons's to cart (Edit Order Mode)
router.post("/edit_onsadd", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var addon = req.body.addon;

    const old_order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.body.order_id}'`,
    );
    if (!old_order_date || old_order_date.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    const isClear = String(req.body.clear_addons || "") === "1";
    const hasCustomTotal =
      !isClear &&
      req.body.custom_addon_price !== undefined &&
      req.body.custom_addon_price !== "";

    if (isClear) {
      addon = "0";
    } else if (addon !== undefined) {
      addon = Array.isArray(addon) ? addon.join(",") : String(addon || "0");
      if (!addon.trim()) addon = "0";
    } else if (hasCustomTotal) {
      addon = String(old_order_date[0].addon_data || "0");
    } else {
      addon = "0";
    }

    const newaddonarry = String(addon)
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s && s !== "0");

    var price = 0;
    const selected_addons = [];

    for (const addonId of newaddonarry) {
      const cleanId = parseInt(addonId, 10);
      if (!cleanId) continue;
      const x = await DataFind(
        "SELECT id, addon, price FROM tbl_addons WHERE id=" + cleanId,
      );
      if (x && x.length > 0) {
        const customItemRateRaw = req.body["addon_price_" + cleanId];
        const itemPrice =
          customItemRateRaw !== undefined && String(customItemRateRaw).trim() !== ""
            ? Math.max(0, parseFloat(customItemRateRaw) || 0)
            : Math.max(0, parseFloat(x[0].price) || 0);
        price += itemPrice;
        selected_addons.push({
          id: x[0].id,
          addon: x[0].addon,
          price: Number(itemPrice.toFixed(2)),
          default_price: Number((parseFloat(x[0].price) || 0).toFixed(2)),
        });
      }
    }

    if (hasCustomTotal) {
      price = Math.max(0, parseFloat(req.body.custom_addon_price) || 0);
    }
    price = Number(price.toFixed(2));
    const finalAddonStr = newaddonarry.length > 0 ? newaddonarry.join(",") : "0";

    const sub_total = parseFloat(old_order_date[0].sub_total) || 0;

    const tax_amount = (
      (parseFloat(sub_total) +
        parseFloat(price) -
        (parseFloat(old_order_date[0].coupon_discount) || 0)) *
      ((parseFloat(old_order_date[0].tax) || 0) / 100)
    ).toFixed(2);

    const gross_total = (
      parseFloat(sub_total) +
      parseFloat(tax_amount) +
      parseFloat(price) -
      (parseFloat(old_order_date[0].coupon_discount) || 0) -
      (parseFloat(old_order_date[0].extra_discount) || 0)
    ).toFixed(2);

    if (parseFloat(gross_total) < (parseFloat(old_order_date[0].paid_amount) || 0)) {
      req.flash("error", "gross_total Less-than paid_amount");
      return res.json(400);
    }

    const store_data = await DataFind(
      `SELECT * FROM tbl_store WHERE id = '${old_order_date[0].store_id}'`,
    );
    const shopCommission =
      store_data && store_data.length > 0 ? store_data[0].shop_commission : 0;

    const updateOrder = await DataUpdate(
      "tbl_order",
      `addon_data = '${finalAddonStr}',
   addon_price = ${price},
   tax_amount = ROUND((sub_total + addon_price - coupon_discount) * tax / 100, 2),
   gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
   balance_amount = ROUND(gross_total - paid_amount, 2),
   master_comission = ROUND((gross_total * '${shopCommission}') / 100, 2)`,
      `id = '${req.body.order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (updateOrder === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    var order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.body.order_id}'`,
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        order_date[0].service_list +
        "')",
    );

    return res.status(200).json({
      success: true,
      order_date: order_date[0],
      cartservice,
      selected_addons,
      loginas,
    });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// coupon list on ajax call
router.get("/couponlist/:id", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);

    const couid = req.params.id;
    const customer = await DataFind(
      "SELECT store_ID From tbl_customer WHERE id=" + couid + "",
    );
    var customer_order = await DataFind(
      "SELECT * From tbl_order WHERE customer_id=" + couid + "",
    );

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );

    if (customer_order.length > 0) {
      if (
        customer[0].store_ID == "" ||
        accessdata.masterstore.customer_selection == "1"
      ) {
        var coupons = await DataFind(
          "select * from tbl_coupon where start_date <= date(now()) AND end_date >= date(now()) AND status = 0 AND find_in_set('" +
            cart[0].store_id +
            "',store_list_id) AND coupon_type = 1",
        );
      } else {
        var coupons = await DataFind(
          "select * from tbl_coupon where start_date <= date(now()) AND end_date >= date(now()) AND status = 0 AND find_in_set('" +
            customer[0].store_ID +
            "',store_list_id) AND coupon_type = 1",
        );
      }

      var usedcoupon = customer_order.map((data) => data.coupon_id);
      var couponlist = coupons.filter((data, i) => {
        if (
          data.limit_forsame_user >
          usedcoupon.filter((i) => i == data.id).length
        ) {
          return true;
        }
      });
    } else {
      if (
        customer[0].store_ID == "" ||
        accessdata.masterstore.customer_selection == "1"
      ) {
        var couponlist = await DataFind(
          "select * from tbl_coupon where start_date <=date(now()) AND end_date >=date(now()) AND status=0 AND find_in_set('" +
            cart[0].store_id +
            "',store_list_id)",
        );
      } else {
        var couponlist = await DataFind(
          "select * from tbl_coupon where start_date <=date(now()) AND end_date >=date(now()) AND status=0 AND find_in_set('" +
            customer[0].store_ID +
            "',store_list_id)",
        );
      }

      // var couponlist = await DataFind(
      //   "select * from tbl_coupon where start_date <=date(now()) AND end_date >=date(now()) AND status=0 AND find_in_set('" +
      //     customer[0].store_ID +
      //     "',store_list_id)"
      // );
    }

    console.log("cart", cart);
    res.status(200).json({ cart: cart[0], couponlist });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// coupon list on ajax call
router.post("/edit_couponlist", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const couid = req.body.customer;

    const accessdata = await access(req.user);

    const customer = await DataFind(
      "SELECT store_ID From tbl_customer WHERE id=" + couid + "",
    );
    var customer_order = await DataFind(
      "SELECT * From tbl_order WHERE customer_id=" + couid + "",
    );

    const order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.body.order_id}'`,
    );
    if (customer_order.length > 0) {
      if (
        customer[0].store_ID == "" ||
        accessdata.masterstore.customer_selection == "1"
      ) {
        var couponlist = await DataFind(
          "select * from tbl_coupon where start_date <=date(now()) AND end_date >=date(now()) AND status=0 AND find_in_set('" +
            order_date[0].store_id +
            "',store_list_id) AND coupon_type=1",
        );
      } else {
        var couponlist = await DataFind(
          "select * from tbl_coupon where start_date <=date(now()) AND end_date >=date(now()) AND status=0 AND find_in_set('" +
            customer[0].store_ID +
            "',store_list_id) AND coupon_type=1",
        );
      }

      var usedcoupon = customer_order.map((data) => data.coupon_id);
    } else {
      if (
        customer[0].store_ID == "" ||
        accessdata.masterstore.customer_selection == "1"
      ) {
        var couponlist = await DataFind(
          "select * from tbl_coupon where start_date <=date(now()) AND end_date >=date(now()) AND status=0 AND find_in_set('" +
            order_date[0].store_id +
            "',store_list_id)",
        );
      } else {
        var couponlist = await DataFind(
          "select * from tbl_coupon where start_date <=date(now()) AND end_date >=date(now()) AND status=0 AND find_in_set('" +
            customer[0].store_ID +
            "',store_list_id)",
        );
      }
    }
    res.status(200).json({ order_date: order_date[0], couponlist });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// Add coupons to cart
router.get("/couponadd/:id", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var couponid = req.params.id;

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    var coupon = await DataFind(
      "select * from tbl_coupon where id=" + couponid + "",
    );

    // const cartupdate = await DataFind(
    //   "UPDATE tbl_cart SET coupon_id='" +
    //     couponid +
    //     "', coupon_discount=" +
    //     coupon[0].discount +
    //     ", tax_amount =ROUND((sub_total + addon_price - coupon_discount - extra_discount)*tax / 100,2), gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance = ROUND(gross_total - paid_amount ,2) WHERE created_by='" +
    //     loginas +
    //     "," +
    //     id +
    //     "'"
    // );

    const updateCart = await DataUpdate(
      "tbl_cart",
      `coupon_id = '${couponid}',
   coupon_discount = ${coupon[0].discount},
   tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * tax / 100, 2),
   gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
   balance = ROUND(gross_total - paid_amount, 2)`,
      `created_by = '${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (updateCart === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        cart[0].service_list_id +
        "')",
    );

    res.status(200).json({ cart: cart[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.get("/removecoupon/:id", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var couponid = req.params.id;

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    // var coupon = await DataFind(
    //   "select * from tbl_coupon where id=" + couponid + ""
    // );

    //     const cartupdate = await DataFind(`
    //   UPDATE tbl_cart
    //   SET
    //     coupon_id = '${"0"}',
    //     coupon_discount = ${"0"},
    //     tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * tax / 100, 2),
    //     gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
    //     balance = ROUND(gross_total - paid_amount, 2)
    //   WHERE
    //     created_by = '${loginas},${id}'
    // `);

    const cartupdate = await DataUpdate(
      "tbl_cart",
      `coupon_id = '0',
   coupon_discount = 0,
   tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * tax / 100, 2),
   gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
   balance = ROUND(gross_total - paid_amount, 2)`,
      `created_by = '${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cartupdate === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    var cart = await DataFind(
      "SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        cart[0].service_list_id +
        "')",
    );

    res.status(200).json({ cart: cart[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// Add coupons to cart
router.post("/edit_couponadd", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var couponid = req.body.couponid;

    // var cart = await DataFind(" SELECT * FROM tbl_cart WHERE created_by='"+loginas+','+id+"'");

    var coupon = await DataFind(
      "select * from tbl_coupon where id=" + couponid + "",
    );

    const old_order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.body.order_id}'`,
    );

    const sub_total = parseFloat(old_order_date[0].sub_total);
    const tax_amount = (
      (parseFloat(sub_total) +
        parseFloat(old_order_date[0].addon_price) -
        parseFloat(coupon[0].discount)) *
      (parseFloat(old_order_date[0].tax) / 100)
    ).toFixed(2);
    const gross_total = (
      parseFloat(sub_total) +
      parseFloat(tax_amount) +
      parseFloat(old_order_date[0].addon_price) -
      parseFloat(coupon[0].discount) -
      parseFloat(old_order_date[0].extra_discount)
    ).toFixed(2);

    if (gross_total < old_order_date[0].paid_amount) {
      req.flash("error", "gross_total Less-than paid_amount");
      return res.json(400);
    }

    const store_data = await DataFind(
      `SELECT * FROM tbl_store WHERE id = '${old_order_date[0].store_id}'`,
    );

    // await DataFind(
    //   "UPDATE tbl_order SET coupon_id='" +
    //     couponid +
    //     "', coupon_discount=" +
    //     coupon[0].discount +
    //     ", tax_amount =ROUND((sub_total + addon_price - coupon_discount)*tax / 100,2), gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance_amount = ROUND(gross_total - paid_amount ,2), master_comission = ROUND((gross_total * '" +
    //     store_data[0].shop_commission +
    //     "') / 100,2) WHERE id='" +
    //     req.body.order_id +
    //     "'"
    // );

    const orderUpdate = await DataUpdate(
      "tbl_order",
      `coupon_id = '${couponid}',
     coupon_discount = ${coupon[0].discount},
     tax_amount = ROUND((sub_total + addon_price - coupon_discount) * tax / 100, 2),
     gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
     balance_amount = ROUND(gross_total - paid_amount, 2),
     master_comission = ROUND((gross_total * ${store_data[0].shop_commission}) / 100, 2)`,
      `id = '${req.body.order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (orderUpdate === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    // const cartupdate = await DataFind("UPDATE tbl_cart SET coupon_id='"+couponid+"', coupon_discount="+coupon[0].discount+", tax_amount =ROUND((sub_total + addon_price - coupon_discount - extra_discount)*tax / 100,2), gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance = ROUND(gross_total - paid_amount ,2) WHERE created_by='"+loginas+','+id+"'");

    // var cart = await DataFind(" SELECT * FROM tbl_cart WHERE created_by='"+loginas+','+id+"'");
    const order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.body.order_id}'`,
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        order_date[0].service_list +
        "')",
    );

    res.status(200).json({ order_date: order_date[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

router.post("/edit_couponremove/", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var couponid = req.body.couponid;

    // var cart = await DataFind(" SELECT * FROM tbl_cart WHERE created_by='"+loginas+','+id+"'");

    var coupon = await DataFind(
      "select * from tbl_coupon where id=" + couponid + "",
    );

    const old_order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.body.order_id}'`,
    );

    const sub_total = parseFloat(old_order_date[0].sub_total);
    const tax_amount = (
      (parseFloat(sub_total) +
        parseFloat(old_order_date[0].addon_price) -
        parseFloat(coupon[0].discount)) *
      (parseFloat(old_order_date[0].tax) / 100)
    ).toFixed(2);
    const gross_total = (
      parseFloat(sub_total) +
      parseFloat(tax_amount) +
      parseFloat(old_order_date[0].addon_price) -
      parseFloat(coupon[0].discount) -
      parseFloat(old_order_date[0].extra_discount)
    ).toFixed(2);

    if (gross_total < old_order_date[0].paid_amount) {
      req.flash("error", "gross_total Less-than paid_amount");
      return res.json(400);
    }

    const store_data = await DataFind(
      `SELECT * FROM tbl_store WHERE id = '${old_order_date[0].store_id}'`,
    );

    // await DataFind(
    //   "UPDATE tbl_order SET coupon_id='0', coupon_discount='0', tax_amount =ROUND((sub_total + addon_price - coupon_discount)*tax / 100,2), gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance_amount = ROUND(gross_total - paid_amount ,2), master_comission = ROUND((gross_total * '" +
    //     store_data[0].shop_commission +
    //     "') / 100,2) WHERE id='" +
    //     req.body.order_id +
    //     "'"
    // );

    const orderUpdate = await DataUpdate(
      "tbl_order",
      `coupon_id = '0',
   coupon_discount = 0,
   tax_amount = ROUND((sub_total + addon_price - coupon_discount) * tax / 100, 2),
   gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
   balance_amount = ROUND(gross_total - paid_amount, 2),
   master_comission = ROUND((gross_total * ${store_data[0].shop_commission}) / 100, 2)`,
      `id = '${req.body.order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (orderUpdate === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    // const cartupdate = await DataFind("UPDATE tbl_cart SET coupon_id='"+couponid+"', coupon_discount="+coupon[0].discount+", tax_amount =ROUND((sub_total + addon_price - coupon_discount - extra_discount)*tax / 100,2), gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance = ROUND(gross_total - paid_amount ,2) WHERE created_by='"+loginas+','+id+"'");

    // var cart = await DataFind(" SELECT * FROM tbl_cart WHERE created_by='"+loginas+','+id+"'");
    const order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.body.order_id}'`,
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        order_date[0].service_list +
        "')",
    );

    res.status(200).json({ order_date: order_date[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// Add manual coupons to cart
router.get("/manualcoupon/:id", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var couponcode = req.params.id.toUpperCase();

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    var coupon = await DataFind(
      "select * from tbl_coupon where code='" + couponcode + "'",
    );

    if (coupon.length <= 0) {
      return res.status(200).json({
        cart: cart[0],
        status: "error",
        message: "Invalid coupon code",
      });
    } else {
      var customer_order = await DataFind(
        "SELECT * From tbl_order WHERE customer_id=" + cart[0].customer_id + "",
      );

      if (coupon[0].coupon_type == 2 && customer_order.length > 0) {
        return res.status(200).json({
          cart: cart[0],
          status: "error",
          message: "This Coupon Valied Only For first Order",
        });
      }
      var usedcoupon = customer_order.map((data) => data.coupon_id);
      if (
        coupon[0].limit_forsame_user <=
        usedcoupon.filter((i) => i == coupon[0].id).length
      ) {
        return res.status(200).json({
          cart: cart[0],
          status: "error",
          message: "You reached This coupon use Limit",
        });
      }

      if (coupon[0].min_purchase > cart[0].sub_total + cart[0].addon_price) {
        return res.status(200).json({
          cart: cart[0],
          status: "error",
          message:
            "min order amount for this coupon is " + coupon[0].min_purchase,
        });
      }
    }

    // const cartupdate = await DataFind(
    //   "UPDATE tbl_cart SET coupon_id='" +
    //     coupon[0].id +
    //     "', coupon_discount=" +
    //     coupon[0].discount +
    //     ", tax_amount =ROUND((sub_total + addon_price - coupon_discount - extra_discount)*tax / 100,2), gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance = ROUND(gross_total - paid_amount,2)  WHERE created_by='" +
    //     loginas +
    //     "," +
    //     id +
    //     "'"
    // );

    const cartupdate = await DataUpdate(
      "tbl_cart",
      `coupon_id = '${coupon[0].id}',
   coupon_discount = ${coupon[0].discount},
   tax_amount = ROUND((sub_total + addon_price - coupon_discount - extra_discount) * tax / 100, 2),
   gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
   balance = ROUND(gross_total - paid_amount, 2)`,
      `created_by = '${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (cartupdate === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        cart[0].service_list_id +
        "')",
    );

    res.status(200).json({ cart: cart[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// edit manual coupons to cart
router.post("/edit_manualcoupon", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    var couponcode = req.body.code.toUpperCase();

    //  var cart = await DataFind(" SELECT * FROM tbl_cart WHERE created_by='"+loginas+','+id+"'");
    const old_order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.body.order_id}'`,
    );

    var coupon = await DataFind(
      "select * from tbl_coupon where code='" + couponcode + "'",
    );

    const sub_total = parseFloat(old_order_date[0].sub_total);
    const tax_amount = (
      (parseFloat(sub_total) +
        parseFloat(old_order_date[0].addon_price) -
        parseFloat(coupon[0].discount)) *
      (parseFloat(old_order_date[0].tax) / 100)
    ).toFixed(2);
    const gross_total = (
      parseFloat(sub_total) +
      parseFloat(tax_amount) +
      parseFloat(old_order_date[0].addon_price) -
      parseFloat(coupon[0].discount) -
      parseFloat(old_order_date[0].extra_discount)
    ).toFixed(2);

    if (gross_total < old_order_date[0].paid_amount) {
      req.flash("error", "gross_total Less-than paid_amount");
      return res.json(400);
    }

    if (coupon.length <= 0) {
      return res.status(200).json({
        old_order_date: old_order_date[0],
        status: "error",
        message: "Invalid coupon code",
      });
    } else {
      var customer_order = await DataFind(
        "SELECT * From tbl_order WHERE customer_id=" +
          old_order_date[0].customer_id +
          "",
      );

      if (coupon[0].coupon_type == 2 && customer_order.length > 0) {
        return res.status(200).json({
          old_order_date: old_order_date[0],
          status: "error",
          message: "This Coupon Valied Only For first Order",
        });
      }
      var usedcoupon = customer_order.map((data) => data.coupon_id);
      if (
        coupon[0].limit_forsame_user <=
        usedcoupon.filter((i) => i == coupon[0].id).length
      ) {
        return res.status(200).json({
          old_order_date: old_order_date[0],
          status: "error",
          message: "You reached This coupon use Limit",
        });
      }

      if (
        coupon[0].min_purchase >
        old_order_date[0].sub_total + old_order_date[0].addon_price
      ) {
        return res.status(200).json({
          old_order_date: old_order_date[0],
          status: "error",
          message:
            "min order amount for this coupon is " + coupon[0].min_purchase,
        });
      }
    }

    const store_data = await DataFind(
      `SELECT * FROM tbl_store WHERE id = '${old_order_date[0].store_id}'`,
    );

    // await DataFind(
    //   "UPDATE tbl_order SET coupon_id='" +
    //     coupon[0].id +
    //     "', coupon_discount=" +
    //     coupon[0].discount +
    //     ", tax_amount =ROUND((sub_total + addon_price - coupon_discount)*tax / 100,2), gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance_amount = ROUND(gross_total - paid_amount,2), master_comission = ROUND((gross_total * '" +
    //     store_data[0].shop_commission +
    //     "') / 100,2) WHERE id='" +
    //     req.body.order_id +
    //     "'"
    // );

    const orderUpdate = await DataUpdate(
      "tbl_order",
      `coupon_id = '${coupon[0].id}',
         coupon_discount = ${coupon[0].discount},
         tax_amount = ROUND((sub_total + addon_price - coupon_discount) * tax / 100, 2),
         gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount, 2),
         balance_amount = ROUND(gross_total - paid_amount, 2),
         master_comission = ROUND((gross_total * ${store_data[0].shop_commission}) / 100, 2)`,
      `id = '${req.body.order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (orderUpdate === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    // const cartupdate = await DataFind("UPDATE tbl_cart SET coupon_id='"+coupon[0].id+"', coupon_discount="+coupon[0].discount+", tax_amount =ROUND((sub_total + addon_price - coupon_discount - extra_discount)*tax / 100,2), gross_total = ROUND(sub_total + tax_amount + addon_price - coupon_discount - extra_discount,2), balance = ROUND(gross_total - paid_amount,2)  WHERE created_by='"+loginas+','+id+"'");

    const order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id='${req.body.order_id}'`,
    );
    // var cart = await DataFind(" SELECT * FROM tbl_cart WHERE created_by='"+loginas+','+id+"'");
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        order_date[0].service_list +
        "')",
    );

    res.status(200).json({ order_date: order_date[0], cartservice, loginas });
  } catch (error) {
    console.error("Route error:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// payment model require data
router.get("/paymentdata", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;

    var cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    if (!cart || cart.length === 0) {
      return res.status(404).json({ success: false, message: "Cart not found" });
    }

    const storeId = cart[0].store_id || store || 1;
    var payment = await DataFind(
      "SELECT id, ac_name From tbl_account WHERE store_ID=" +
        storeId +
        " AND delet_flage != '1'  ",
    );

    let defaultTypeSetting = "Cash";
    const storeSettings = await DataFind(
      `SELECT default_payment_type FROM tbl_store WHERE id = '${storeId}' LIMIT 1`
    );
    if (storeSettings.length > 0 && storeSettings[0].default_payment_type && String(storeSettings[0].default_payment_type).trim()) {
      defaultTypeSetting = String(storeSettings[0].default_payment_type).trim();
    } else {
      const masterSettings = await DataFind(
        `SELECT default_payment_type FROM tbl_master_shop WHERE id = 1 LIMIT 1`
      );
      if (masterSettings.length > 0 && masterSettings[0].default_payment_type && String(masterSettings[0].default_payment_type).trim()) {
        defaultTypeSetting = String(masterSettings[0].default_payment_type).trim();
      }
    }

    let defaultAccountId = "";
    if (payment && payment.length > 0) {
      const matched = payment.find(
        (p) => String(p.id) === String(defaultTypeSetting) || String(p.ac_name).toLowerCase() === defaultTypeSetting.toLowerCase()
      );
      defaultAccountId = matched ? String(matched.id) : String(payment[0].id);
    }

    return res.status(200).json({ cart: cart[0], payment: payment || [], default_payment_type: defaultAccountId });
  } catch (error) {
    console.error("Error in /paymentdata:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// edit payment model require data
router.post("/edit_paymentdata", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;

    const order_date = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${req.body.order_id}'`,
    );
    if (!order_date || order_date.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    const storeId = order_date[0].store_id || store || 1;
    var payment = await DataFind(
      "SELECT id, ac_name From tbl_account WHERE store_ID=" +
        storeId +
        " AND delet_flage != '1'  ",
    );

    let defaultTypeSetting = "Cash";
    const storeSettings = await DataFind(
      `SELECT default_payment_type FROM tbl_store WHERE id = '${storeId}' LIMIT 1`
    );
    if (storeSettings.length > 0 && storeSettings[0].default_payment_type && String(storeSettings[0].default_payment_type).trim()) {
      defaultTypeSetting = String(storeSettings[0].default_payment_type).trim();
    } else {
      const masterSettings = await DataFind(
        `SELECT default_payment_type FROM tbl_master_shop WHERE id = 1 LIMIT 1`
      );
      if (masterSettings.length > 0 && masterSettings[0].default_payment_type && String(masterSettings[0].default_payment_type).trim()) {
        defaultTypeSetting = String(masterSettings[0].default_payment_type).trim();
      }
    }

    let defaultAccountId = "";
    if (payment && payment.length > 0) {
      const matched = payment.find(
        (p) => String(p.id) === String(defaultTypeSetting) || String(p.ac_name).toLowerCase() === defaultTypeSetting.toLowerCase()
      );
      defaultAccountId = matched ? String(matched.id) : String(payment[0].id);
    }

    return res.status(200).json({ order_date: order_date[0], payment: payment || [], default_payment_type: defaultAccountId });
  } catch (error) {
    console.error("Error in /edit_paymentdata:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Edit order save from modal
router.post("/edit_order", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);

    var {
      order_id,
      deliverydate,
      extradiscount,
      paid_amount,
      payment_type,
      note,
      reference_number,
    } = req.body;
    paid_amount = parseFloat(paid_amount) || 0;
    extradiscount = parseFloat(extradiscount) || 0;

    const old_order = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${order_id}'`,
    );
    if (!old_order || old_order.length === 0) {
      return res
        .status(404)
        .json({ success: false, message: "Order not found" });
    }

    const order = old_order[0];
    if (!canOverridePosPriceDiscount(accessdata)) {
      extradiscount = parseFloat(order.extra_discount) || 0;
    }
    const sub_total = parseFloat(order.sub_total) || 0;
    const addon_price = parseFloat(order.addon_price) || 0;
    const coupon_discount = parseFloat(order.coupon_discount) || 0;
    const tax_rate = parseFloat(order.tax) || 0;

    const tax_amount = parseFloat(
      ((sub_total + addon_price - coupon_discount) * (tax_rate / 100)).toFixed(
        2,
      ),
    );
    const gross_total = parseFloat(
      (
        sub_total +
        tax_amount +
        addon_price -
        coupon_discount -
        extradiscount
      ).toFixed(2),
    );

    const previous_paid = parseFloat(order.paid_amount) || 0;
    const total_paid = parseFloat((previous_paid + paid_amount).toFixed(2));
    const balance_amount = parseFloat((gross_total - total_paid).toFixed(2));

    const store_data = await DataFind(
      `SELECT * FROM tbl_store WHERE id = '${order.store_id}'`,
    );
    const shop_commission =
      store_data && store_data[0]
        ? parseFloat(store_data[0].shop_commission)
        : 0;
    const master_comission = parseFloat(
      ((gross_total * shop_commission) / 100).toFixed(2),
    );

    let delDate = deliverydate || order.delivery_date;
    if (delDate) {
      delDate = formatMySQLDateTime(
        delDate,
        req.body.deliverytime || "16:00:00",
      );
    }

    let pickDate = req.body.pickupdate || order.pickup_date || delDate;
    if (pickDate) {
      pickDate = formatMySQLDateTime(
        pickDate,
        req.body.pickuptime || "16:00:00",
      );
    }

    let editOrderType = req.body.order_type || order.order_type || "Counter & Counter";

    const orderNotes = note !== undefined ? note : order.note;
    const refNum =
      reference_number !== undefined
        ? reference_number
        : order.reference_number || "";

    await DataUpdate(
      `tbl_order`,
      `
        order_type = '${editOrderType.replace(/'/g, "\\'")}',
        pickup_date = '${pickDate}',
        delivery_date = '${delDate}',
        extra_discount = ${extradiscount},
        sub_total = ${sub_total},
        tax_amount = ${tax_amount},
        gross_total = ${gross_total},
        paid_amount = ${total_paid},
        balance_amount = ${balance_amount},
        master_comission = ${master_comission},
        note = '${orderNotes || ""}',
        reference_number = '${refNum}'
      `,
      `id = '${order_id}'`,
      req.hostname,
      req.protocol,
    );

    if (paid_amount > 0 && payment_type) {
      const pay_date = new Date().toISOString().slice(0, 10);
      await DataInsert(
        `tbl_order_payment`,
        `payment_amount, payment_date, payment_account, order_id, reference_number`,
        `${paid_amount}, '${pay_date}', '${payment_type}', '${order_id}', '${refNum}'`,
        req.hostname,
        req.protocol,
      );

      const account = await DataFind(
        `SELECT id, store_ID FROM tbl_account WHERE store_ID = '${order.store_id}' AND delet_flage != '1' LIMIT 1`,
      );
      const account_id = account && account[0] ? account[0].id : 1;
      await DataInsert(
        `tbl_transections`,
        `account_id, store_ID, transec_detail, transec_type, debit_amount, credit_amount, balance_amount, date, customer_id`,
        `'${account_id}', '${order.store_id}', 'POS Order Update Payment ${order.order_id}', 'INCOME', 0, ${paid_amount}, ${paid_amount}, '${pay_date}', '${order.customer_id}'`,
        req.hostname,
        req.protocol,
      );
    }

    const updated_order = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${order_id}'`,
    );
    const customer_data = await DataFind(
      `SELECT * FROM tbl_customer WHERE id = '${order.customer_id}'`,
    );
    const cartservice = await DataFind(
      `SELECT * FROM tbl_cart_servicelist WHERE find_in_set(id, '${order.service_list}')`,
    );
    let addonslist = [];
    if (order.addon_data && order.addon_data.length > 0) {
      addonslist = await DataFind(
        `SELECT id, addon as name, price FROM tbl_addons WHERE find_in_set(id, '${order.addon_data}')`,
      );
    }

    if (updated_order && updated_order.length > 0) {
      broadcastCalendarChange({
        action: "order_updated",
        order_id: updated_order[0].id,
        order_code: updated_order[0].order_id,
        store_id: updated_order[0].store_id,
      });

      const oldDelStr = order.delivery_date ? new Date(order.delivery_date).toISOString().slice(0, 16) : "";
      const newDelStr = updated_order[0].delivery_date ? new Date(updated_order[0].delivery_date).toISOString().slice(0, 16) : "";
      const scheduleChanged = Boolean(oldDelStr && newDelStr && oldDelStr !== newDelStr);
      const isRouteIntake = isRoutePickupOrderType(updated_order[0].order_type) && cartservice && cartservice.length > 0;

      let editEventKey = "order_modified";
      if (isRouteIntake && Number(order.extra_discount || 0) === 0 && Number(order.paid_amount || 0) === 0 && !req.body._already_priced) {
        editEventKey = "route_intake_priced";
      } else if (scheduleChanged) {
        editEventKey = "schedule_rescheduled";
      }

      dispatchCustomerNotification({
        eventKey: editEventKey,
        storeId: updated_order[0].store_id,
        customerId: updated_order[0].customer_id,
        orderId: updated_order[0].id,
        dispatchMode: "auto",
        sourcePage: "pos_edit",
        triggeredBy: req.user ? (req.user.username || req.user.name || "pos_cashier") : "pos_cashier",
        accessdata,
      }).catch((e) => console.error("Edit order notification error:", e.message));

      if (paid_amount > 0) {
        dispatchCustomerNotification({
          eventKey: "payment_received",
          storeId: updated_order[0].store_id,
          customerId: updated_order[0].customer_id,
          orderId: updated_order[0].id,
          dispatchMode: "auto",
          sourcePage: "pos_edit",
          triggeredBy: req.user ? (req.user.username || req.user.name || "pos_cashier") : "pos_cashier",
          extraData: {
            paidNow: paid_amount,
            paymentMethod: payment_type || "Payment",
            referenceNumber: refNum,
          },
          accessdata,
        }).catch((e) => console.error("Edit order payment notification error:", e.message));
      }
    }

    return res.json({
      success: true,
      order: updated_order[0],
      shope: store_data[0] || {},
      customer: customer_data[0] || {},
      cartservice: cartservice || [],
      addonslist: addonslist || [],
      paymenttype: payment_type || "cash",
    });
  } catch (error) {
    console.error("Error in /admin/edit_order:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// Edit order direct quick save
router.post("/edit_order_direct", auth, async (req, res) => {
  try {
    const { order_id, delivery_date } = req.body;
    const old_order = await DataFind(
      `SELECT * FROM tbl_order WHERE id = '${order_id}'`,
    );
    if (!old_order || old_order.length === 0) {
      return res
        .status(404)
        .json({ success: false, message: "Order not found" });
    }

    const order = old_order[0];
    let cartservice = [];
    if (order.service_list && order.service_list.trim().length > 0) {
      cartservice = await DataFind(
        `SELECT * FROM tbl_cart_servicelist WHERE find_in_set(id, '${order.service_list}')`,
      );
    }

    let sub_total = 0;
    cartservice.forEach((item) => {
      sub_total +=
        (parseFloat(item.service_type_price) || 0) *
        (parseFloat(item.service_quntity) || 1);
    });
    sub_total = parseFloat(sub_total.toFixed(2));

    const addon_price = parseFloat(order.addon_price) || 0;
    const coupon_discount = parseFloat(order.coupon_discount) || 0;
    const extra_discount = parseFloat(order.extra_discount) || 0;
    const tax_rate = parseFloat(order.tax) || 0;

    const tax_amount = parseFloat(
      ((sub_total + addon_price - coupon_discount) * (tax_rate / 100)).toFixed(
        2,
      ),
    );
    const gross_total = parseFloat(
      (
        sub_total +
        tax_amount +
        addon_price -
        coupon_discount -
        extra_discount
      ).toFixed(2),
    );
    const paid_amount = parseFloat(order.paid_amount) || 0;
    const balance_amount = parseFloat((gross_total - paid_amount).toFixed(2));

    const store_data = await DataFind(
      `SELECT * FROM tbl_store WHERE id = '${order.store_id}'`,
    );
    const shop_commission =
      store_data && store_data[0]
        ? parseFloat(store_data[0].shop_commission)
        : 0;
    const master_comission = parseFloat(
      ((gross_total * shop_commission) / 100).toFixed(2),
    );

    let deliveryUpdate = "";
    if (delivery_date) {
      let fullDelivery = formatMySQLDateTime(
        delivery_date,
        req.body.delivery_time || "16:00:00",
      );
      deliveryUpdate += `delivery_date = '${fullDelivery}',`;
    }
    if (req.body.pickup_date) {
      let fullPickup = formatMySQLDateTime(
        req.body.pickup_date,
        req.body.pickup_time || "16:00:00",
      );
      deliveryUpdate += `pickup_date = '${fullPickup}',`;
    }
    if (req.body.order_type) {
      deliveryUpdate += `order_type = '${req.body.order_type.replace(/'/g, "\\'")}',`;
    }

    await DataUpdate(
      `tbl_order`,
      `
        ${deliveryUpdate}
        sub_total = ${sub_total},
        tax_amount = ${tax_amount},
        gross_total = ${gross_total},
        balance_amount = ${balance_amount},
        master_comission = ${master_comission}
      `,
      `id = '${order_id}'`,
      req.hostname,
      req.protocol,
    );

    broadcastCalendarChange({
      action: "order_updated",
      order_id: order.id,
      order_code: order.order_id,
      store_id: order.store_id,
    });

    const oldDelDirect = order.delivery_date ? new Date(order.delivery_date).toISOString().slice(0, 16) : "";
    const newDelDirect = delivery_date ? formatMySQLDateTime(delivery_date, req.body.delivery_time || "16:00:00").slice(0, 16).replace(" ", "T") : oldDelDirect;
    const directScheduleChanged = Boolean(oldDelDirect && newDelDirect && oldDelDirect !== newDelDirect);
    const directEventKey = (isRoutePickupOrderType(req.body.order_type || order.order_type) && cartservice.length > 0 && Number(order.paid_amount || 0) === 0)
      ? "route_intake_priced"
      : (directScheduleChanged ? "schedule_rescheduled" : "order_modified");

    dispatchCustomerNotification({
      eventKey: directEventKey,
      storeId: order.store_id,
      customerId: order.customer_id,
      orderId: order.id,
    }).catch((e) => console.error("Direct edit notification error:", e.message));

    return res.json({ success: true, order_id });
  } catch (error) {
    console.error("Error in /admin/edit_order_direct:", error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

async function buildRouteOrderNotificationPayload({
  orderPrimaryId,
  orderCode,
  orderType,
  orderFullDate,
  pickupDate,
  deliveryDate,
  customerId,
  storeId,
  user,
  accessdata,
}) {
  const isRouteOrder =
    Boolean(orderType) &&
    orderType !== "Counter & Counter" &&
    orderType !== "Customer drop-off & Store collection";
  const isCustomerCreator =
    String(user?.loginas) === "0" || accessdata?.logas === "custmor";
  const isStaffCreator =
    !isCustomerCreator && String(accessdata?.topbardata?.is_staff) !== "0";
  const shouldAlertAdmin =
    isRouteOrder && (isCustomerCreator || isStaffCreator);

  const custRows = customerId
    ? await DataFind(
        `SELECT first_name, last_name, name FROM tbl_customer WHERE id = '${customerId}' LIMIT 1`,
      )
    : [];
  const custObj = custRows && custRows[0] ? custRows[0] : {};
  const customerName =
    custObj.last_name || custObj.first_name
      ? `${custObj.last_name || ""}, ${custObj.first_name || ""}`
          .trim()
          .replace(/^,\s*|,\s*$/g, "")
      : custObj.name || "Customer";

  const creatorRole = isCustomerCreator
    ? "Customer"
    : isStaffCreator
      ? "Staff"
      : "Admin";
  const creatorName = accessdata?.topbardata?.name || creatorRole;

  const hasPickup =
    orderType === "Route & Route" ||
    orderType === "Route & Counter" ||
    orderType === "R & R" ||
    orderType === "R & C" ||
    orderType === "Pick-up & Delivery" ||
    orderType === "Pick-up & Counter" ||
    orderType === "Store collection & Store delivery";
  const hasDelivery =
    orderType === "Route & Route" ||
    orderType === "Counter & Route" ||
    orderType === "R & R" ||
    orderType === "C & R" ||
    orderType === "Pick-up & Delivery" ||
    orderType === "Counter & Delivery" ||
    orderType === "Customer drop-off & Store delivery" ||
    orderType === "Store collection & Store delivery";

  const fmtDT = (dt) => {
    if (!dt) return "";
    const d = new Date(dt);
    if (isNaN(d.getTime())) return String(dt);
    return d.toLocaleString("en-US", {
      month: "short",
      day: "2-digit",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    });
  };

  const scheduleParts = [];
  if (hasPickup && pickupDate) {
    scheduleParts.push(`Pick-up: ${fmtDT(pickupDate)}`);
  }
  if (hasDelivery && deliveryDate) {
    scheduleParts.push(`Delivery: ${fmtDT(deliveryDate)}`);
  }
  const scheduleSummary = scheduleParts.join(" | ");

  const rawNotificationMsg = isRouteOrder
    ? `Route Order #${orderCode} (${orderType}) placed by ${creatorRole} (${creatorName}) for ${customerName}${scheduleSummary ? " — " + scheduleSummary : ""}`
    : `There is a new order registered, please check it orderid ${orderCode}.`;

  return {
    isRouteOrder,
    shouldAlertAdmin,
    creatorRole,
    creatorName,
    customerName,
    scheduleSummary,
    notificationMsg: rawNotificationMsg.replace(/'/g, "\\'"),
    rawNotificationMsg,
    broadcastPayload: {
      action: "order_created",
      order_id: orderPrimaryId,
      order_code: orderCode,
      store_id: storeId,
      is_route_order_alert: shouldAlertAdmin,
      order_type: orderType,
      placed_by_role: creatorRole,
      placed_by_name: creatorName,
      customer_name: customerName,
      schedule_summary: scheduleSummary,
      notification_text: rawNotificationMsg,
      date: orderFullDate,
    },
  };
}

//save order
router.post("/order", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);

    var {
      deliverydate,
      deliverytime,
      extradiscount,
      paid_amount,
      note,
      reference_number,
    } = req.body;

    paid_amount ? (paid_amount = paid_amount) : (paid_amount = 0);
    extradiscount ? (extradiscount = extradiscount) : (extradiscount = 0);
    if (!canOverridePosPriceDiscount(accessdata) && parseFloat(extradiscount) > 0) {
      return res.status(403).json({
        status: "error",
        success: false,
        message: "You do not have permission to apply manual discounts.",
      });
    }
    var payment_type = req.body.payment_type;
    payment_type ? payment_type : (payment_type = 0);
    const cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );

    const storeId = (cart && cart.length > 0) ? cart[0].store_id : store;
    let orderid = (cart && cart.length > 0 && cart[0].order_id && cart[0].order_id.trim()) ? cart[0].order_id.trim() : null;
    const existingOrder = orderid ? await DataFind(`SELECT id FROM tbl_order WHERE order_id = '${orderid}' LIMIT 1`) : [];
    if (!orderid || existingOrder.length > 0) {
      orderid = await idfororder(storeId);
    }

    const gross = parseFloat(cart[0].gross_total) - parseFloat(extradiscount);
    const balance =
      parseFloat(cart[0].gross_total) -
      parseFloat(extradiscount) -
      parseFloat(paid_amount);
    const comiss = await DataFind(
      "SELECT shop_commission From tbl_store WHERE id=" + cart[0].store_id + "",
    );
    const comi_amount =
      (parseFloat(gross) * parseFloat(comiss[0].shop_commission)) /
      parseFloat(100);

    let order_date = new Date(cart[0].order_date);
    let order_day =
      (order_date.getDate() < 10 ? "0" : "") + order_date.getDate();
    let order_month =
      (order_date.getMonth() + 1 < 10 ? "0" : "") + (order_date.getMonth() + 1);
    let order_year = order_date.getFullYear();
    let order_fullDate = `${order_year}-${order_month}-${order_day}`;
    let order_type = req.body.order_type || cart[0].order_type || "Counter & Counter";
    let isRoutePickup = OrderTypes.hasPickup(order_type);
    let isRouteDelivery = OrderTypes.hasDelivery(order_type);

    let finalReadyDate = req.body.readydate
      ? formatMySQLDateTime(req.body.readydate, req.body.readytime || "16:00:00")
      : cart[0].ready_date
        ? formatMySQLDateTime(cart[0].ready_date)
        : deliverydate
          ? formatMySQLDateTime(deliverydate, deliverytime || "16:00:00")
          : `${order_fullDate} 16:00:00`;

    let finalDeliveryDate = deliverydate
      ? formatMySQLDateTime(deliverydate, deliverytime || "16:00:00")
      : cart[0].delivery_date
        ? formatMySQLDateTime(cart[0].delivery_date)
        : finalReadyDate;

    let finalPickupDate = req.body.pickupdate
      ? formatMySQLDateTime(req.body.pickupdate, req.body.pickuptime || "10:00:00")
      : cart[0].pickup_date
        ? formatMySQLDateTime(cart[0].pickup_date)
        : (isRoutePickup ? `${order_fullDate} 10:00:00` : null);

    const serviceListVal = (cart[0].service_list_id && String(cart[0].service_list_id).trim() !== '0') ? cart[0].service_list_id : '';

    const orderJobTypeId = cart[0].job_type_id ? Number(cart[0].job_type_id) : null;
    const order = await DataInsert(
      `tbl_order`,
      `order_id,order_date,ready_date,delivery_date,pickup_date,order_type,order_status,service_list,customer_id,created_by,store_id,addon_data,
        addon_price,sub_total,tax,coupon_id,coupon_discount,extra_discount,gross_total,paid_amount,balance_amount,payment_data,tax_amount,note,master_comission, commission_status,reference_number,job_type_id`,
      `'${orderid}',
        '${order_fullDate}','${finalReadyDate}','${finalDeliveryDate}',${finalPickupDate ? `'${finalPickupDate}'` : 'NULL'},'${order_type.replace(/'/g, "\\'")}',${1},'${
          serviceListVal
        }','${cart[0].customer_id}','${cart[0].created_by}','${
          cart[0].store_id
        }','${cart[0].addon_id || '0'}',
        ${cart[0].addon_price || 0},${cart[0].sub_total || 0},'${cart[0].tax || 0}','${
          cart[0].coupon_id || 0
        }',${
          cart[0].coupon_discount || 0
        },${extradiscount},${gross},${paid_amount},${balance},
        '${0}',${cart[0].tax_amount || 0},'${note}',${comi_amount},'1','${reference_number || ""}',${orderJobTypeId ? orderJobTypeId : 'NULL'}`,
      req.hostname,
      req.protocol,
    );

    if (order == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const notifMeta = await buildRouteOrderNotificationPayload({
      orderPrimaryId: order.insertId,
      orderCode: orderid,
      orderType: order_type,
      orderFullDate: order_fullDate,
      pickupDate: finalPickupDate,
      deliveryDate: finalDeliveryDate,
      customerId: cart[0].customer_id,
      storeId: cart[0].store_id,
      user: req.user,
      accessdata,
    });

    const custnofication = await DataInsert(
      `tbl_notification`,
      `invoice, date, sender, received, notification`,
      `'${orderid}', '${order_fullDate}', '${accessdata.topbardata.id}', '${cart[0].customer_id}', 'There is a new order registered, please check it orderid ${orderid}. '`,
      req.hostname,
      req.protocol,
    );

    if (custnofication == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const storenotification = await DataInsert(
      `tbl_notification`,
      `invoice, date, sender, received, notification`,
      `'${orderid}', '${order_fullDate}', '${accessdata.topbardata.id}', '${cart[0].store_id}', '${notifMeta.notificationMsg}'`,
      req.hostname,
      req.protocol,
    );

    if (storenotification == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    // await DataFind(
    //   `INSERT INTO tbl_notification (invoice, date, sender, received, notification) VALUE ('${orderid}', '${order_fullDate}', '${accessdata.topbardata.id}', '1', 'There is a new order registered, please check it.')`
    // );

    // const paymentdata =
    //   await DataFind(`INSERT INTO tbl_order_payment (payment_amount,payment_date,payment_account,order_id) VALUE (${paid_amount},'${order_fullDate}',
    //     '${payment_type}','${order.insertId}')`);

    const paymentdata = await DataInsert(
      `tbl_order_payment`,
      `payment_amount,payment_date,payment_account,order_id,reference_number`,
      `${paid_amount},'${order_fullDate}',
        '${payment_type}','${order.insertId}','${reference_number || ""}'`,
      req.hostname,
      req.protocol,
    );

    if (paymentdata == -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    // const updateorder = await DataFind(
    //   `UPDATE tbl_order SET payment_data='${paymentdata.insertId}' WHERE id='${order.insertId}'`
    // );

    const updateorder = await DataUpdate(
      "tbl_order",
      `payment_data = '${paymentdata.insertId}'`,
      `id = '${order.insertId}'`,
      req.hostname,
      req.protocol,
    );

    if (updateorder === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    const customer_data = await DataFind(
      `SELECT * FROM tbl_customer WHERE id = '${cart[0].customer_id}'`,
    );

    if (
      payment_type &&
      payment_type != 0 &&
      payment_type != "0" &&
      parseFloat(paid_amount) > 0
    ) {
      const account = await DataFind(
        "SELECT * FROM tbl_account WHERE id='" + payment_type + "'",
      );

      if (account && account.length > 0) {
        const balance =
          parseFloat(account[0].balance || 0) + parseFloat(paid_amount);

        const updateAccount = await DataUpdate(
          "tbl_account",
          `balance = '${balance}'`,
          `id = '${payment_type}'`,
          req.hostname,
          req.protocol,
        );

        if (updateAccount === -1) {
          req.flash("errors", process.env.dataerror);
          return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
        }

        var abc = await DataInsert(
          `tbl_transections`,
          `account_id,store_ID,transec_detail,transec_type,debit_amount,
                  credit_amount,balance_amount,date, customer_id`,
          `'${payment_type}','${account[0].store_ID}','POS Income ${orderid}','INCOME',
                  0,${paid_amount},${balance},'${order_fullDate}','${cart[0].customer_id}'`,
          req.hostname,
          req.protocol,
        );

        if (abc == -1) {
          req.flash("errors", process.env.dataerror);
          return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
        }
      }
    }

    // clear cart
    orderid = await idfororder(cart[0].store_id);
    var tax = await DataFind(
      "SELECT tax_percent FROM tbl_store WHERE id=" + cart[0].store_id + "",
    );

    // await DataFind(`UPDATE tbl_cart SET order_date=CURRENT_TIMESTAMP,service_list_id=0,addon_id=0,addon_price=0,delivery_date=CURRENT_TIMESTAMP,extra_discount=0,
    //     coupon_id=0,coupon_discount=0,tax_amount=0,sub_total=0,gross_total=0,paid_amount=0,payment_type=0, order_id='${orderid}',customer_id='0',
    //     balance=0,notes='', tax=${tax[0].tax_percent} WHERE created_by='${loginas},${id}'`);

    const updateCart = await DataUpdate(
      "tbl_cart",
      `order_date = CURRENT_TIMESTAMP,
   ready_date = CURRENT_TIMESTAMP,
   service_list_id = 0,
   addon_id = 0,
   addon_price = 0,
   delivery_date = CURRENT_TIMESTAMP,
   pickup_date = CURRENT_TIMESTAMP,
   order_type = 'Counter • Counter',
   extra_discount = 0,
   coupon_id = 0,
   coupon_discount = 0,
   tax_amount = 0,
   sub_total = 0,
   gross_total = 0,
   paid_amount = 0,
   payment_type = 0,
   order_id = '${orderid}',
   customer_id = '0',
   balance = 0,
   notes = '',
   job_type_id = NULL,
   tax = ${tax[0].tax_percent}`,
      `created_by = '${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    if (updateCart === -1) {
      req.flash("errors", process.env.dataerror);
      return res.status(500).json({ success: false, message: process.env.dataerror || "Database operation failed" });
    }

    // data for invoice
    var cartservice = await DataFind(
      "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
        cart[0].service_list_id +
        "')",
    );
    var shope = await DataFind(
      "SELECT * FROM tbl_store WHERE id=" + cart[0].store_id + "",
    );
    var orderdata = await DataFind(
      "SELECT * FROM tbl_order WHERE id=" + order.insertId + "",
    );

    const addon =
      orderdata && orderdata.length > 0 && orderdata[0].addon_data
        ? orderdata[0].addon_data.split(",")
        : ["0"];
    if (addon[0] != 0) {
      var addonslist = await Promise.all(
        addon.map(async (data, i) => {
          var addondata = await DataFind(
            "SELECT * FROM tbl_addons WHERE id=" + data + "",
          );

          return {
            id: addondata[0].id,
            name: addondata[0].addon,
            price: addondata[0].price,
          };
        }),
      );
    } else {
      var addonslist = [];
    }

    if (payment_type == 0) {
      var paymenttype = "No Amount Paid";
    } else {
      const payment = await DataFind(
        "SELECT ac_name From tbl_account WHERE id=" + payment_type + "",
      );
      var paymenttype = payment[0].ac_name;
    }

    var coust = await DataFind(
      "SELECT * From tbl_customer WHERE id=" + orderdata[0].customer_id + "",
    );

    const hasServicesInOrder = Boolean(
      orderdata[0].service_list &&
      String(orderdata[0].service_list).trim() !== "" &&
      String(orderdata[0].service_list).trim() !== "0"
    );
    const createdEventKey =
      isRoutePickupOrderType(orderdata[0].order_type) && !hasServicesInOrder
        ? "route_pickup_scheduled"
        : "order_placed";

    const autoSendNotification = req.body.auto_send_notification !== "0" && req.body.auto_send_notification !== false;
    let notificationResult = null;
    if (autoSendNotification) {
      try {
        notificationResult = await Promise.race([
          dispatchCustomerNotification({
            eventKey: createdEventKey,
            storeId: cart[0].store_id,
            customerId: orderdata[0].customer_id,
            orderId: orderdata[0].id,
            dispatchMode: "auto",
            sourcePage: "pos",
            triggeredBy: req.user ? (req.user.username || req.user.name || "pos_cashier") : "pos_cashier",
            accessdata,
          }),
          new Promise((_, reject) => setTimeout(() => reject(new Error("Notification dispatch timeout")), 4000)),
        ]);
      } catch (e) {
        console.error("Order notification error:", e.message);
        notificationResult = { sent: false, skipped: false, error: e.message };
      }
    } else {
      notificationResult = { sent: false, skipped: true, reason: "auto_send_disabled_at_checkout" };
    }

    if (orderdata && orderdata.length > 0) {
      broadcastCalendarChange(notifMeta.broadcastPayload);
    }

    res.status(200).json({
      status: "success",
      cartservice,
      shope: shope[0],
      order: orderdata[0],
      addonslist,
      paymenttype,
      customer: coust[0],
      notificationResult,
    });
  } catch (error) {
    console.error("Error in POST /order:", error);
    return res.status(500).json({ status: "error", message: error.message });
  }
});

router.post("/save_order", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);

    var {
      deliverydate,
      deliverytime,
      extradiscount,
      paid_amount,
      note,
      reference_number,
    } = req.body;

    paid_amount = paid_amount ? parseFloat(paid_amount) || 0 : 0;
    extradiscount = extradiscount ? parseFloat(extradiscount) || 0 : 0;
    if (!canOverridePosPriceDiscount(accessdata) && extradiscount > 0) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to apply manual discounts.",
      });
    }
    var payment_type = req.body.payment_type;
    payment_type = payment_type ? payment_type : 0;

    const cart = await DataFind(
      " SELECT * FROM tbl_cart WHERE created_by='" + loginas + "," + id + "'",
    );
    if (!cart || cart.length === 0) {
      return res
        .status(400)
        .json({ success: false, message: "Cart not found." });
    }

    const customerId = (req.body.customer_id && req.body.customer_id != "0")
      ? req.body.customer_id
      : (cart[0].customer_id && cart[0].customer_id != "0")
        ? cart[0].customer_id
        : (req.body.customer || 0);

    if (!customerId || customerId == "0") {
      return res
        .status(400)
        .json({ success: false, message: "Please select a customer." });
    }

    const storeId = (req.body.store_id && req.body.store_id != "0")
      ? req.body.store_id
      : (cart[0].store_id || store);

    let orderid = (cart[0].order_id && cart[0].order_id.trim()) ? cart[0].order_id.trim() : null;
    const existingOrder = orderid ? await DataFind(`SELECT id FROM tbl_order WHERE order_id = '${orderid}' LIMIT 1`) : [];
    if (!orderid || existingOrder.length > 0) {
      orderid = await idfororder(storeId);
    }

    const serviceListId = (cart[0].service_list_id && String(cart[0].service_list_id).trim() !== "0")
      ? cart[0].service_list_id
      : "";

    const cartGross = parseFloat(cart[0].gross_total) || 0;
    const cartSub = parseFloat(cart[0].sub_total) || 0;
    const cartAddon = parseFloat(cart[0].addon_price) || 0;
    const cartCoupon = parseFloat(cart[0].coupon_discount) || 0;
    const cartTaxAmt = parseFloat(cart[0].tax_amount) || 0;
    const gross = Math.max(0, cartGross - parseFloat(extradiscount));
    const balance = gross - parseFloat(paid_amount);

    const comiss = await DataFind(
      "SELECT shop_commission From tbl_store WHERE id=" + storeId + "",
    );

    const comi_amount =
      (parseFloat(gross) *
        parseFloat(
          (comiss && comiss.length > 0 && comiss[0].shop_commission) || 0,
        )) /
      parseFloat(100);

    let order_date = new Date(cart[0].order_date);
    let order_day =
      (order_date.getDate() < 10 ? "0" : "") + order_date.getDate();
    let order_month =
      (order_date.getMonth() + 1 < 10 ? "0" : "") + (order_date.getMonth() + 1);
    let order_year = order_date.getFullYear();
    let order_fullDate = `${order_year}-${order_month}-${order_day}`;
    let order_type = req.body.order_type || cart[0].order_type || "Counter & Counter";
    let isDelivery = OrderTypes.hasDelivery(order_type);
    let isRoutePickup = OrderTypes.hasPickup(order_type);

    let finalReadyDate = req.body.readydate
      ? formatMySQLDateTime(req.body.readydate, req.body.readytime || "16:00:00")
      : cart[0].ready_date
        ? formatMySQLDateTime(cart[0].ready_date)
        : deliverydate
          ? formatMySQLDateTime(deliverydate, deliverytime || "16:00:00")
          : `${order_fullDate} 16:00:00`;

    let finalDeliveryDate = deliverydate
      ? formatMySQLDateTime(deliverydate, deliverytime || "16:00:00")
      : cart[0].delivery_date
        ? formatMySQLDateTime(cart[0].delivery_date)
        : finalReadyDate;

    let finalPickupDate = req.body.pickupdate
      ? formatMySQLDateTime(req.body.pickupdate, req.body.pickuptime || "10:00:00")
      : cart[0].pickup_date
        ? formatMySQLDateTime(cart[0].pickup_date)
        : (isRoutePickup ? `${order_fullDate} 10:00:00` : null);

    const saveOrderJobTypeId = cart[0].job_type_id ? Number(cart[0].job_type_id) : null;
    const order = await DataInsert(
      `tbl_order`,
      `order_id,order_date,ready_date,delivery_date,pickup_date,order_type,order_status,service_list,customer_id,created_by,store_id,addon_data,
        addon_price,sub_total,tax,coupon_id,coupon_discount,extra_discount,gross_total,paid_amount,balance_amount,payment_data,tax_amount,note,master_comission,commission_status,reference_number,job_type_id`,
      `'${orderid}',
        '${order_fullDate}','${finalReadyDate}','${finalDeliveryDate}',${finalPickupDate ? `'${finalPickupDate}'` : 'NULL'},'${order_type.replace(/'/g, "\\'")}',${1},'${
          serviceListId
        }','${customerId}','${cart[0].created_by}','${
          storeId
        }','${cart[0].addon_id || '0'}',
        ${cartAddon},${cartSub},'${cart[0].tax || 0}','${
          cart[0].coupon_id || 0
        }',${
          cartCoupon
        },${extradiscount},${gross},${paid_amount},${balance},
        '${0}',${cartTaxAmt},'${(note || "").replace(/'/g, "\\'")}',${comi_amount},'1','${(reference_number || "").replace(/'/g, "\\'")}',${saveOrderJobTypeId ? saveOrderJobTypeId : 'NULL'}`,
      req.hostname,
      req.protocol,
    );

    if (order == -1) {
      return res.status(500).json({
        success: false,
        message: process.env.dataerror || "Database error creating order.",
      });
    }

    const notifMeta = await buildRouteOrderNotificationPayload({
      orderPrimaryId: order.insertId,
      orderCode: orderid,
      orderType: order_type,
      orderFullDate: order_fullDate,
      pickupDate: finalPickupDate,
      deliveryDate: finalDeliveryDate,
      customerId,
      storeId,
      user: req.user,
      accessdata,
    });

    const custnotifiction = await DataInsert(
      `tbl_notification`,
      `invoice, date, sender, received, notification`,
      `'${orderid}', '${order_fullDate}', '${accessdata.topbardata.id}', '${customerId}', 'There is a new order registered, please check it orderid ${orderid}.'`,
      req.hostname,
      req.protocol,
    );

    const storenotifiction = await DataInsert(
      `tbl_notification`,
      `invoice, date, sender, received, notification`,
      `'${orderid}', '${order_fullDate}', '${accessdata.topbardata.id}', '${storeId}', '${notifMeta.notificationMsg}'`,
      req.hostname,
      req.protocol,
    );

    const paymentdata = await DataInsert(
      `tbl_order_payment`,
      `payment_amount,payment_date,payment_account,order_id,reference_number`,
      `${paid_amount},'${order_fullDate}',
            '${payment_type}','${order.insertId}','${reference_number || ""}'`,
      req.hostname,
      req.protocol,
    );

    if (paymentdata != -1) {
      await DataUpdate(
        "tbl_order",
        `payment_data = '${paymentdata.insertId}'`,
        `id = '${order.insertId}'`,
        req.hostname,
        req.protocol,
      );
    }

    const customer_data = await DataFind(
      `SELECT * FROM tbl_customer WHERE id = '${customerId}'`,
    );

    if (
      payment_type &&
      payment_type != 0 &&
      payment_type != "0" &&
      parseFloat(paid_amount) > 0
    ) {
      const account = await DataFind(
        "SELECT * FROM tbl_account WHERE id='" + payment_type + "'",
      );

      if (account && account.length > 0) {
        const balance =
          parseFloat(account[0].balance || 0) + parseFloat(paid_amount);

        await DataUpdate(
          "tbl_account",
          `balance = ${balance}`,
          `id = ${payment_type}`,
          req.hostname,
          req.protocol,
        );

        await DataInsert(
          `tbl_transections`,
          `account_id,store_ID,transec_detail,transec_type,debit_amount,credit_amount,balance_amount,date, customer_id`,
          `'${payment_type}','${account[0].store_ID}','POS Income ${orderid}','INCOME',0,${paid_amount},${balance},'${order_fullDate}', '${customerId}'`,
          req.hostname,
          req.protocol,
        );
      }
    }

    // clear cart
    var neworderid = await idfororder(storeId);
    var tax = await DataFind(
      "SELECT tax_percent FROM tbl_store WHERE id=" + storeId + "",
    );

    await DataUpdate(
      "tbl_cart",
      `order_date = CURRENT_TIMESTAMP,
   service_list_id = 0,
   addon_id = 0,
   addon_price = 0,
   delivery_date = CURRENT_TIMESTAMP,
   pickup_date = CURRENT_TIMESTAMP,
   ready_date = CURRENT_TIMESTAMP,
   order_type = 'Counter • Counter',
   extra_discount = 0,
   coupon_id = 0,
   coupon_discount = 0,
   tax_amount = 0,
   sub_total = 0,
   gross_total = 0,
   paid_amount = 0,
   payment_type = 0,
   order_id = '${neworderid}',
   customer_id = '0',
   balance = 0,
   notes = '',
   job_type_id = NULL,
   tax = ${(tax && tax.length > 0 && tax[0].tax_percent) ? tax[0].tax_percent : 0}`,
      `created_by = '${loginas},${id}'`,
      req.hostname,
      req.protocol,
    );

    const saveOrderEventKey =
      isRoutePickup && (!serviceListId || serviceListId === "0")
        ? "route_pickup_scheduled"
        : "order_placed";

    const autoSendNotification = req.body.auto_send_notification !== "0" && req.body.auto_send_notification !== false;
    let notificationResult = null;
    if (autoSendNotification) {
      try {
        notificationResult = await Promise.race([
          dispatchCustomerNotification({
            eventKey: saveOrderEventKey,
            storeId: storeId,
            customerId: customerId,
            orderId: order.insertId,
            dispatchMode: "auto",
            sourcePage: "pos",
            triggeredBy: req.user ? (req.user.username || req.user.name || "pos_cashier") : "pos_cashier",
            accessdata,
          }),
          new Promise((_, reject) => setTimeout(() => reject(new Error("Notification dispatch timeout")), 4000)),
        ]);
      } catch (e) {
        console.error("Save order notification error:", e.message);
        notificationResult = { sent: false, skipped: false, error: e.message };
      }
    } else {
      notificationResult = { sent: false, skipped: true, reason: "auto_send_disabled_at_checkout" };
    }

    broadcastCalendarChange(notifMeta.broadcastPayload);

    return res.status(200).json({
      success: true,
      message: "Order placed successfully!",
      order_id: orderid,
      id: order.insertId,
      notificationResult,
    });
  } catch (error) {
    console.error("Error saving order:", error);
    return res.status(500).json({
      success: false,
      message: "An unexpected error occurred while placing the order.",
    });
  }
});

// GET /posprint - renders invoice & wash tags by order ID
const renderPosPrint = async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);

    var orderid =
      req.query.id ||
      req.query.orderid ||
      req.params.id ||
      (req.body && (req.body.id || req.body.orderid));

    if (!orderid) {
      req.flash("errors", "Order ID is required");
      return res.redirect("/admin/pos");
    }

    var orderdata = await DataFind(`
      SELECT ord.*, COALESCE(tbl_orderstatus.status, "") as order_status_name  
      FROM tbl_order as ord
      LEFT JOIN tbl_orderstatus on ord.order_status = tbl_orderstatus.id
      WHERE ord.id = '${orderid}' OR ord.order_id = '${orderid}'
      LIMIT 1
    `);

    if (!orderdata || orderdata.length === 0) {
      req.flash("errors", "Order not found");
      return res.redirect("/admin/pos");
    }

    const { isStaff, staffStoreId } = await getStaffScope(id, loginas);
    if (isStaff && staffStoreId && orderdata[0].store_id != staffStoreId) {
      req.flash(
        "errors",
        "You are not authorized to view orders from other stores",
      );
      return res.redirect("/admin/pos");
    }

    var shope = await DataFind(
      "SELECT * FROM tbl_store WHERE id=" + orderdata[0].store_id + "",
    );

    let cartservice = [];
    const rawServiceList = (orderdata[0].service_list || "").trim();
    if (rawServiceList && rawServiceList !== "0") {
      cartservice = await DataFind(
        "SELECT * from tbl_cart_servicelist WHERE find_in_set(tbl_cart_servicelist.id,'" +
          rawServiceList +
          "')",
      );
    }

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

    var paymenttype = "No Amount Paid";
    if (orderdata[0].payment_data && orderdata[0].payment_data != "0") {
      const pRows = await DataFind(
        "SELECT * FROM tbl_order_payment WHERE id='" +
          orderdata[0].payment_data +
          "'",
      );
      if (pRows && pRows.length > 0 && pRows[0].payment_account) {
        const accRows = await DataFind(
          "SELECT ac_name FROM tbl_account WHERE id='" +
            pRows[0].payment_account +
            "'",
        );
        if (accRows && accRows.length > 0) {
          paymenttype = accRows[0].ac_name;
        } else if (pRows[0].payment_account != "0") {
          paymenttype = pRows[0].payment_account;
        }
      }
    }

    var coust = await DataFind(
      "SELECT * From tbl_customer WHERE id=" + orderdata[0].customer_id + "",
    );

    let oate = new Date(orderdata[0].order_date).toLocaleDateString("en-US", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    let oate2 = new Date(orderdata[0].order_date)
      .toLocaleString("en-US", {
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
      })
      .replace(",", "");
    let delDateObj = new Date(orderdata[0].delivery_date);
    let ddate = "";

    if (!isNaN(delDateObj.getTime())) {
      ddate = delDateObj
        .toLocaleString("en-US", {
          weekday: "short",
          month: "2-digit",
          day: "2-digit",
          year: "numeric",
          hour: "numeric",
          minute: "2-digit",
          hour12: true,
        })
        .replace(",", ""); // Removes the comma after the day name
    }

    let pickDateObj = new Date(orderdata[0].pickup_date || orderdata[0].delivery_date);
    let pdate = "";
    if (!isNaN(pickDateObj.getTime())) {
      pdate = pickDateObj
        .toLocaleString("en-US", {
          weekday: "short",
          month: "2-digit",
          day: "2-digit",
          year: "numeric",
          hour: "numeric",
          minute: "2-digit",
          hour12: true,
        })
        .replace(",", "");
    }

    let readyDateObj = new Date(orderdata[0].ready_date || orderdata[0].delivery_date);
    let rdate = "";
    if (!isNaN(readyDateObj.getTime())) {
      rdate = readyDateObj
        .toLocaleString("en-US", {
          weekday: "short",
          month: "2-digit",
          day: "2-digit",
          year: "numeric",
          hour: "numeric",
          minute: "2-digit",
          hour12: true,
        })
        .replace(",", "");
    }

    let logoFileName = "";
    if (
      shope &&
      shope.length > 0 &&
      shope[0].logo &&
      shope[0].logo.trim() !== ""
    ) {
      logoFileName = shope[0].logo.trim();
    } else if (
      accessdata &&
      accessdata.masterstore &&
      accessdata.masterstore.app_logo
    ) {
      logoFileName = accessdata.masterstore.app_logo;
    } else if (
      accessdata &&
      accessdata.masterstore &&
      accessdata.masterstore.app_favicon
    ) {
      logoFileName = accessdata.masterstore.app_favicon;
    }

    let invoice_logo_base64 = "";
    if (logoFileName) {
      try {
        const logoPath = path.join(
          __dirname,
          "../public/uploads",
          logoFileName,
        );
        if (fs.existsSync(logoPath)) {
          const ext = path.extname(logoFileName).toLowerCase().replace(".", "");
          const mimeType =
            ext === "jpg" || ext === "jpeg"
              ? "image/jpeg"
              : ext === "svg"
                ? "image/svg+xml"
                : ext === "webp"
                  ? "image/webp"
                  : "image/png";
          const fileBuf = fs.readFileSync(logoPath);
          invoice_logo_base64 = `data:${mimeType};base64,${fileBuf.toString("base64")}`;
        }
      } catch (logoErr) {
        console.warn(
          "Could not encode invoice logo to base64:",
          logoErr.message,
        );
      }
    }

    const customerPreference = await resolveCustomerCommunicationPreference(orderdata[0].customer_id).catch(() => null);
    const communicationLogs = await getOrderCommunicationLogs(orderdata[0].id).catch(() => []);

    const rawReturnTo = req.query.return_to ? String(req.query.return_to).trim() : "";
    const returnPosUrl = rawReturnTo === "/pos-2" ? "/pos-2" : "/admin/pos";

    res.render("posprint", {
      cartservice,
      shope: shope && shope.length > 0 ? shope[0] : {},
      order: orderdata[0],
      orderdata: orderdata,
      addonslist,
      paymenttype,
      customer:
        coust && coust.length > 0 ? coust[0] : { name: "Walk in customer" },
      customerPreference,
      communicationLogs,
      master: accessdata.masterstore,
      oate,
      ddate,
      pdate,
      rdate,
      oate2,
      accessdata,
      invoice_logo_base64,
      returnPosUrl,
    });

  } catch (error) {
    console.error("Error in renderPosPrint:", error);
    res.redirect("/admin/pos");
  }
};

router.get("/posprint", auth, renderPosPrint);
router.get("/posprint/:id", auth, renderPosPrint);
router.post("/posprint", auth, renderPosPrint);

router.get("/notification", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);

    const hasOrderRead = Boolean(
      accessdata.logas === "master" ||
      (accessdata.roll?.orders && accessdata.roll.orders.includes("read"))
    );

    if (!hasOrderRead) {
      req.flash("error", "You do not have permission to access notifications.");
      return res.redirect(accessdata.topbardata?.is_staff ? "/staff/dashboard" : "/");
    }

    res.render("notification", {
      accessdata,
      notification_data: [],
      order_date: [],
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("Error loading notification page:", error);
    req.flash("error", "Failed to load notifications page");
    return res.redirect("/dashboard");
  }
});

router.get("/notification/data", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    if (loginas == 0) {
      return res.status(403).json({
        draw: parseInt(req.query.draw) || 1,
        recordsTotal: 0,
        recordsFiltered: 0,
        data: [],
      });
    }

    const accessdata = await access(req.user);
    const hasOrderRead = Boolean(
      accessdata.logas === "master" ||
      (accessdata.roll?.orders && accessdata.roll.orders.includes("read"))
    );

    if (!hasOrderRead) {
      return res.status(403).json({
        draw: parseInt(req.query.draw) || 1,
        recordsTotal: 0,
        recordsFiltered: 0,
        data: [],
      });
    }

    let scopeConditions = [];
    if (accessdata.logas == "master") {
      // master admin sees all store notifications
    } else if (accessdata.logas == "store") {
      scopeConditions.push(
        `tbl_notification.received = '${accessdata.topbardata.store_ID}'`,
      );
    } else {
      scopeConditions.push(
        `tbl_notification.received = '${accessdata.topbardata.id}'`,
      );
    }

    const filterConditions = [];
    const dateParam = req.query.date_filter;
    if (dateParam && dateParam.trim() !== "") {
      const cleanDate = String(dateParam).trim().replace(/'/g, "\\'");
      filterConditions.push(`DATE(tbl_notification.date) = '${cleanDate}'`);
    }

    const result = await paginateDataTable(req, {
      select: `tbl_notification.id, tbl_notification.invoice, tbl_notification.date, tbl_notification.sender, tbl_notification.received, tbl_notification.notification, tbl_order.id as order_primary_id`,
      from: `tbl_notification LEFT JOIN tbl_order ON tbl_notification.invoice = tbl_order.order_id`,
      searchColumns: [
        "tbl_notification.invoice",
        "tbl_notification.notification",
        "tbl_notification.date",
      ],
      baseWhere: scopeConditions,
      filterWhere: filterConditions,
      defaultOrder: "tbl_notification.id DESC",
      columnMap: {
        0: "tbl_notification.invoice",
        1: "tbl_notification.date",
        2: "tbl_notification.notification",
      },
      postProcess: async (rows) => {
        return rows.map((n) => ({
          id: n.id,
          invoice: n.invoice || "",
          date: n.date || "",
          notification: n.notification || "",
          order_id: n.order_primary_id || null,
        }));
      },
    });

    return res.json(result);
  } catch (error) {
    console.error("Notification list data error:", error);
    return res.status(500).json({ error: error.message, data: [] });
  }
});

// ==========================================
// Communication Logs & Preference Endpoints
// ==========================================

// Server-side DataTable endpoint for communication logs
router.get("/notification/communication-logs/data", auth, async (req, res) => {
  try {
    const accessdata = await access(req.user);
    const hasOrderRead = Boolean(
      accessdata.logas === "master" ||
      (accessdata.roll?.orders && accessdata.roll.orders.includes("read"))
    );
    if (!hasOrderRead) {
      return res.status(403).json({
        draw: parseInt(req.query.draw) || 1,
        recordsTotal: 0,
        recordsFiltered: 0,
        data: [],
      });
    }

    let scopeConditions = [];
    if (accessdata.logas == "master") {
      // master admin sees all
    } else if (accessdata.logas == "store") {
      scopeConditions.push(`tbl_communication_logs.store_id = '${accessdata.topbardata.store_ID || accessdata.topbardata.id}'`);
    } else {
      const storeId = accessdata.topbardata?.store_ID || accessdata.topbardata?.store_id;
      if (storeId) {
        scopeConditions.push(`tbl_communication_logs.store_id = '${storeId}'`);
      }
    }

    const filterConditions = [];
    if (req.query.date_filter && req.query.date_filter.trim() !== "") {
      const cleanDate = String(req.query.date_filter).trim().replace(/'/g, "\\'");
      filterConditions.push(`DATE(tbl_communication_logs.created_at) = '${cleanDate}'`);
    }
    if (req.query.channel && req.query.channel.trim() !== "" && req.query.channel !== "all") {
      const cleanChannel = String(req.query.channel).trim().replace(/'/g, "\\'");
      filterConditions.push(`tbl_communication_logs.channel = '${cleanChannel}'`);
    }
    if (req.query.status && req.query.status.trim() !== "" && req.query.status !== "all") {
      const cleanStatus = String(req.query.status).trim().replace(/'/g, "\\'");
      filterConditions.push(`tbl_communication_logs.status = '${cleanStatus}'`);
    }
    if (req.query.order_id && req.query.order_id.trim() !== "") {
      const cleanOrderId = String(req.query.order_id).trim().replace(/'/g, "\\'");
      filterConditions.push(`(tbl_communication_logs.order_id = '${cleanOrderId}' OR tbl_communication_logs.order_code = '${cleanOrderId}')`);
    }
    if (req.query.customer_id && req.query.customer_id.trim() !== "") {
      const cleanCustId = String(req.query.customer_id).trim().replace(/'/g, "\\'");
      filterConditions.push(`tbl_communication_logs.customer_id = '${cleanCustId}'`);
    }

    const result = await paginateDataTable(req, {
      select: `tbl_communication_logs.*, COALESCE(tbl_store.name, '') as store_name`,
      from: `tbl_communication_logs LEFT JOIN tbl_store ON tbl_communication_logs.store_id = tbl_store.id`,
      searchColumns: [
        "tbl_communication_logs.order_code",
        "tbl_communication_logs.customer_name",
        "tbl_communication_logs.recipient",
        "tbl_communication_logs.channel",
        "tbl_communication_logs.status",
        "tbl_communication_logs.subject",
        "tbl_communication_logs.message_preview",
        "tbl_communication_logs.error_message",
      ],
      baseWhere: scopeConditions,
      filterWhere: filterConditions,
      defaultOrder: "tbl_communication_logs.id DESC",
      columnMap: {
        0: "tbl_communication_logs.id",
        1: "tbl_communication_logs.created_at",
        2: "tbl_communication_logs.order_code",
        3: "tbl_communication_logs.customer_name",
        4: "tbl_communication_logs.preference_code",
        5: "tbl_communication_logs.channel",
        6: "tbl_communication_logs.dispatch_mode",
        7: "tbl_communication_logs.recipient",
        8: "tbl_communication_logs.status",
      },
      postProcess: async (rows) => {
        return rows.map((r) => ({
          id: r.id,
          created_at: r.created_at,
          order_id: r.order_id,
          order_code: r.order_code || "",
          customer_id: r.customer_id,
          customer_name: r.customer_name || "",
          preference_code: r.preference_code || "not_set",
          channel: r.channel,
          dispatch_mode: r.dispatch_mode || "auto",
          recipient: r.recipient || "",
          subject: r.subject || "",
          message_preview: r.message_preview || "",
          status: r.status,
          provider: r.provider || "",
          provider_message_id: r.provider_message_id || "",
          error_message: r.error_message || "",
          triggered_by: r.triggered_by || "",
          source_page: r.source_page || "",
          store_name: r.store_name || "",
        }));
      },
    });

    return res.json(result);
  } catch (error) {
    console.error("Communication logs data error:", error);
    return res.status(500).json({ error: error.message, data: [] });
  }
});

// Retry failed/skipped communication log
router.post("/notification/communication-logs/retry", auth, async (req, res) => {
  try {
    const { log_id, id } = req.body;
    const targetId = log_id || id;
    if (!targetId) {
      return res.status(400).json({ success: false, message: "Log ID is required." });
    }

    const logRows = await DataFind(`SELECT * FROM tbl_communication_logs WHERE id = '${targetId}' LIMIT 1`);
    if (!logRows || logRows.length === 0) {
      return res.status(404).json({ success: false, message: "Communication log entry not found." });
    }
    const log = logRows[0];
    const accessdata = await access(req.user);

    const forceEmail = log.channel === "email";
    const forceSms = log.channel === "sms";
    const forceWhatsapp = log.channel === "whatsapp";

    const result = await dispatchCustomerNotification({
      eventKey: log.event_key || "invoice_sent",
      storeId: log.store_id,
      customerId: log.customer_id,
      orderId: log.order_id,
      dispatchMode: "manual",
      forceEmail,
      forceSms,
      forceWhatsapp,
      overrideRecipient: log.recipient,
      sourcePage: "notification_retry",
      triggeredBy: req.user ? (req.user.username || req.user.name || "admin") : "admin",
      accessdata,
    });

    return res.status(200).json({
      success: Boolean(result && !result.error),
      result,
      message: result && !result.error ? "Retry dispatched successfully!" : (result?.error || "Retry failed"),
    });
  } catch (error) {
    console.error("Error retrying communication log:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// POS interactive dispatch by customer preference or channel
router.post("/pos/send-by-preference", auth, async (req, res) => {
  try {
    const { order_id, channel, force } = req.body;
    if (!order_id) {
      return res.status(400).json({ success: false, message: "Order ID is required." });
    }

    const ordRows = await DataFind(`SELECT * FROM tbl_order WHERE id = '${order_id}' OR order_id = '${order_id}' LIMIT 1`);
    if (!ordRows || ordRows.length === 0) {
      return res.status(404).json({ success: false, message: "Order not found." });
    }
    const order = ordRows[0];
    const accessdata = await access(req.user);

    let targetChannel = channel;
    const pref = await resolveCustomerCommunicationPreference(order.customer_id).catch(() => null);

    if (!targetChannel || targetChannel === "auto") {
      targetChannel = pref?.preferenceCode;
      if (!targetChannel || targetChannel === "print" || targetChannel === "not_set") {
        return res.status(400).json({
          success: false,
          preference: pref,
          message: `Customer preference is '${pref?.preferenceName || 'Print / Not Set'}'. Electronic auto-send is not available; please print invoice or pick a specific channel.`,
        });
      }
      if (targetChannel === "chat") targetChannel = "whatsapp";
    }

    const normalizedChannel = targetChannel === "chat" ? "whatsapp" : targetChannel;

    // Check if already sent
    const alreadySent = await hasOrderChannelAlreadySent(order.id, normalizedChannel).catch(() => false);
    if (alreadySent && !force) {
      return res.status(200).json({
        success: false,
        alreadySent: true,
        channel: normalizedChannel,
        message: `This invoice has already been sent to this customer via ${normalizedChannel.toUpperCase()}. Are you sure you want to send it again?`,
      });
    }

    const result = await dispatchCustomerNotification({
      eventKey: "invoice_sent",
      storeId: order.store_id,
      customerId: order.customer_id,
      orderId: order.id,
      dispatchMode: "manual",
      forceEmail: normalizedChannel === "email",
      forceSms: normalizedChannel === "sms",
      forceWhatsapp: normalizedChannel === "whatsapp",
      sourcePage: "pos_invoice_modal",
      triggeredBy: req.user ? (req.user.username || req.user.name || "pos_cashier") : "pos_cashier",
      accessdata,
    });

    return res.status(200).json({
      success: Boolean(result && !result.error),
      alreadySent: false,
      channel: normalizedChannel,
      result,
      message: result && !result.error ? `Invoice sent via ${normalizedChannel.toUpperCase()} successfully!` : (result?.error || "Send failed"),
    });
  } catch (error) {
    console.error("Error in /pos/send-by-preference:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;
