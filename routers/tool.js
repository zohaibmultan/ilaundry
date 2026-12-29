const express = require("express");
const router = express.Router();
const auth = require("../middelwer/auth");
const { upload } = require("../middelwer/multer");
var timezones = require("timezones-list");
const access = require("../middelwer/access");
const bcrypt = require("bcrypt");
const XLSX = require("xlsx");
var {
  DataDelete,
  DataUpdate,
  DataInsert,
  DataFind,
} = require("../middelwer/databaseQurey");

const { paginateDataTable } = require("../middelwer/dataTableHelper");
const { conn, mySqlQury } = require("../middelwer/db");
const { invalidateMultiLanguageCache } = require("../middelwer/language");
const {
  PICKUP_DAYS,
  TIME_SLOTS,
  formatTime12h,
  validatePickupWindow,
  validatePickupSlotsBatch,
  ensurePickupSettingsSchema,
  findConflictingPickupSlot,
} = require("../middelwer/pickupSettingsHelper");
const {
  DELIVERY_DAYS,
  validateDeliveryWindow,
  validateDeliverySlotsBatch,
  ensureDeliverySettingsSchema,
  findConflictingDeliverySlot,
} = require("../middelwer/deliverySettingsHelper");
const {
  getStoreCloneSummary,
  cloneStoreSetupData,
  formatCloneSummaryMessage,
} = require("../middelwer/storeCloneHelper");
const { copyDefaultServicesToStore } = require("../middelwer/defaultServicesHelper");
const {
  verifyActiveSuperAdminById,
  resolveImpersonatingSuperAdmin,
  resolveTargetStoreAdmin,
  issueWebtokenCookie,
} = require("../middelwer/storeImpersonationHelper");
const { logSecurityAuditEvent } = require("../middelwer/auditLogHelper");
const { ensureStoreWhatsappColumn } = require("../middelwer/customerPortalHelper");

let _sidebarLogoColumnEnsured = false;
async function ensureMasterSidebarLogoColumn() {
  if (_sidebarLogoColumnEnsured) return;
  try {
    const cols = await mySqlQury(
      "SHOW COLUMNS FROM tbl_master_shop WHERE Field = 'sidebar_logo'"
    );
    if (!cols || cols.length === 0) {
      await mySqlQury(
        "ALTER TABLE tbl_master_shop ADD COLUMN sidebar_logo VARCHAR(255) NULL DEFAULT NULL AFTER app_logo"
      );
    }
    _sidebarLogoColumnEnsured = true;
  } catch (err) {
    console.error("ensureMasterSidebarLogoColumn warning:", err.message || err);
  }
}
const {
  CURATED_MENU_ICONS,
  buildDefaultMenuConfig,
  getEffectiveStoreMenuConfig,
  saveStoreMenuConfig,
  resetStoreMenuConfig,
} = require("../middelwer/menuSettingsHelper");
const {
  NORMALIZED_PHONE_SQL,
  normalizePhoneDigits,
} = require("../middelwer/customerPhoneHelper");
const {
  NOTIFICATION_EVENTS,
  TEMPLATE_VARIABLES,
  getEffectiveNotificationSettings,
  saveNotificationSettings,
  saveNotificationTemplates,
  resetNotificationTemplates,
  saveEmailAndTwilioGateways,
  resetStoreNotificationSettings,
  sendTestNotification,
  resolveSmtpConfig,
  resolveTwilioConfig,
  resolveOpenWaConfig,
  getOpenWaSessionStatusAndQr,
  controlOpenWaSession,
  connectOwnWhatsAppSender,
  pollAndActivateOpenWaSender,
  requestOpenWaPairingCode,
  disconnectOwnWhatsAppSender,
} = require("../services/notificationService");

function normalizePermValue(val) {
  if (!val) return "";
  return Array.isArray(val) ? val.filter(Boolean).join(",") : String(val);
}

function normalizeServiceZipcodes(rawServiceZips, fallbackZip) {
  const source = (rawServiceZips !== undefined && rawServiceZips !== null && String(rawServiceZips).trim() !== "")
    ? String(rawServiceZips)
    : String(fallbackZip || "");
  const seen = new Set();
  const tokens = [];
  source.split(/[,;\n]+/).forEach((part) => {
    const clean = part.trim();
    if (clean && !seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      tokens.push(clean);
    }
  });
  return tokens.join(", ");
}

function buildRoleCopyFields(roleRow, fallbacks = {}) {
  const r = roleRow || {};
  return {
    customers: r.customers || r.customer || fallbacks.customers || "",
    orders: r.orders || fallbacks.orders || "",
    expense: r.expense || fallbacks.expense || "",
    service: r.service || fallbacks.service || "",
    reports: r.reports || fallbacks.reports || "",
    tools: r.tools || fallbacks.tools || "",
    mail: r.mail || fallbacks.mail || "",
    master: r.master || fallbacks.master || "",
    sms: r.sms || fallbacks.sms || "",
    staff: r.staff || fallbacks.staff || "",
    pos: r.pos || fallbacks.pos || "",
    rollaccess: r.rollaccess || fallbacks.rollaccess || "",
    account: r.account || fallbacks.account || "",
    coupon: r.coupon || fallbacks.coupon || "",
    branch_n_store: r.branch_n_store || fallbacks.branch_n_store || "",
    master_setting: r.master_setting || fallbacks.master_setting || "",
    Pay_Out: r.Pay_Out || fallbacks.Pay_Out || "",
    notification_setting: r.notification_setting || fallbacks.notification_setting || "",
    notification_templates: r.notification_templates || fallbacks.notification_templates || "",
    store_setting: r.store_setting || fallbacks.store_setting || "",
    printer_setting: r.printer_setting || fallbacks.printer_setting || "",
    all_staff_records: r.all_staff_records || fallbacks.all_staff_records || "",
    customer_credentials: r.customer_credentials || fallbacks.customer_credentials || "",
    pickup_requests: r.pickup_requests || fallbacks.pickup_requests || "",
    delivery_requests: r.delivery_requests || fallbacks.delivery_requests || "",
    pickup_settings: r.pickup_settings || fallbacks.pickup_settings || "",
    delivery_settings: r.delivery_settings || fallbacks.delivery_settings || "",
    delivery_men: r.delivery_men || fallbacks.delivery_men || "",
    racks: r.racks || fallbacks.racks || "",
    route_calendar: r.route_calendar || fallbacks.route_calendar || "",
    pos_price_discount_override: r.pos_price_discount_override || fallbacks.pos_price_discount_override || "",
    order_payment_collect: r.order_payment_collect || fallbacks.order_payment_collect || "",
    financial_reports: r.financial_reports || fallbacks.financial_reports || "",
  };
}

// <<<<<<<<<<roll >>>>>>>>>>>>>>>>>

router.get("/roll", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);

    console.log("accessdata", accessdata);
    if (loginas == 0) {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }
    const multiy = await DataFind("SELECT type FROM tbl_master_shop");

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
      rolldetail[0].rollType === "master" &&
      rolldetail[0].rollaccess.includes("read")
    ) {
      if (multiy[0].type == 1) {
        var ismulty = true;
        const storeList = await DataFind(
          "SELECT id,name FROM tbl_store WHERE status=1 AND delete_flage=0",
        );

        res.render("roll", {
          rollList: [],
          ismulty,
          storeList,
          accessdata,
          language: req.language_data,
          language_name: req.language_name,
        });
      } else {
        res.render("roll", {
          rollList: [],
          ismulty: false,
          storeList: [],
          accessdata,
          language: req.language_data,
          language_name: req.language_name,
        });
      }
    } else if (
      rolldetail[0].rollType === "store" &&
      rolldetail[0].rollaccess.includes("read")
    ) {
      res.render("roll", {
        rollList: [],
        ismulty: false,
        storeList: [],
        accessdata,
        language: req.language_data,
        language_name: req.language_name,
      });
    } else {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }
  } catch (error) {
    console.log(error);
  }
});

router.get("/roll/data", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0) {
      return res.status(403).json({
        draw: parseInt(req.query.draw) || 1,
        recordsTotal: 0,
        recordsFiltered: 0,
        data: [],
      });
    }

    const filterConditions = [];
    const statusParam = req.query.status_filter || req.query.roll_status;
    if (
      statusParam &&
      !["all", "ALL", ""].includes(String(statusParam).trim())
    ) {
      const cleanStatus = String(statusParam).trim().toLowerCase();
      if (cleanStatus === "active" || cleanStatus === "deactive") {
        filterConditions.push(`tbl_roll.roll_status = '${cleanStatus}'`);
      }
    }

    const rollTypeParam = req.query.roll_type_filter || req.query.roll_type;
    if (
      rollTypeParam &&
      !["all", "ALL", ""].includes(String(rollTypeParam).trim())
    ) {
      const cleanType = String(rollTypeParam).trim().toLowerCase();
      if (["master", "store", "customer"].includes(cleanType)) {
        filterConditions.push(`tbl_roll.rollType = '${cleanType}'`);
      }
    }

    const canEdit = Boolean(
      accessdata &&
      (accessdata.logas === "master" ||
        (accessdata.roll &&
          accessdata.roll.rollaccess &&
          accessdata.roll.rollaccess.includes("edit"))),
    );
    const canDelete = Boolean(
      accessdata &&
      (accessdata.logas === "master" ||
        (accessdata.roll &&
          accessdata.roll.rollaccess &&
          accessdata.roll.rollaccess.includes("delete"))),
    );

    const result = await paginateDataTable(req, {
      select: `tbl_roll.id, tbl_roll.roll, tbl_roll.rollType, tbl_roll.roll_status, tbl_roll.delet_flage`,
      from: `tbl_roll`,
      searchColumns: [
        "tbl_roll.roll",
        "tbl_roll.rollType",
        "tbl_roll.roll_status",
      ],
      baseWhere: ["tbl_roll.delet_flage = 0"],
      filterWhere: filterConditions,
      defaultOrder: "tbl_roll.id ASC",
      columnMap: {
        0: "tbl_roll.id",
        1: "tbl_roll.roll",
        2: "tbl_roll.rollType",
        3: "tbl_roll.roll_status",
      },
      postProcess: async (rows) => {
        return rows.map((r) => ({
          id: r.id,
          roll: r.roll,
          rollType: r.rollType,
          roll_status: r.roll_status,
          canEdit,
        }));
      },
    });

    return res.json(result);
  } catch (error) {
    console.error("Roll data error:", error);
    return res.status(500).json({ error: error.message, data: [] });
  }
});

router.post("/addroll", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "For demo purpose we disabled crud operations!!");
      return res.redirect(req.get("Referrer") || "/");
    }
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0) {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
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
    if (rolldetail[0].rollaccess.includes("write") || accessdata.logas === "master") {
      var {
        name,
        rollType,
        orders,
        expense,
        service,
        reports,
        tools,
        mail,
        master,
        sms,
        staff,
        Pay_Out,
        customers,
        branch_n_store,
        pos,
        rollname,
        master_setting,
        couponname,
        accountname,
        notification_setting,
        notification_templates,
        store_setting,
        printer_setting,
        all_staff_records,
        customer_credentials,
        pickup_requests,
        delivery_requests,
        pickup_settings,
        delivery_settings,
        delivery_men,
        racks,
        route_calendar,
        pos_price_discount_override,
        order_payment_collect,
        financial_reports,
      } = req.body;
      var storeid = req.body.storeid;
      storeid ? storeid : (storeid = store);

      const safeRollType = rollType === "master" ? "master" : "store";
      orders = normalizePermValue(orders);
      branch_n_store = normalizePermValue(branch_n_store);
      Pay_Out = normalizePermValue(Pay_Out);
      master_setting = normalizePermValue(master_setting);
      expense = normalizePermValue(expense);
      service = normalizePermValue(service);
      customers = normalizePermValue(customers);
      reports = normalizePermValue(reports);
      tools = normalizePermValue(tools);
      mail = normalizePermValue(mail);
      master = normalizePermValue(master);
      sms = normalizePermValue(sms);
      staff = normalizePermValue(staff);
      pos = normalizePermValue(pos);
      rollname = normalizePermValue(rollname);
      couponname = normalizePermValue(couponname);
      accountname = normalizePermValue(accountname);
      notification_setting = normalizePermValue(notification_setting);
      notification_templates = normalizePermValue(notification_templates);
      store_setting = normalizePermValue(store_setting);
      printer_setting = normalizePermValue(printer_setting);
      all_staff_records = normalizePermValue(all_staff_records);
      customer_credentials = normalizePermValue(customer_credentials);
      pickup_requests = normalizePermValue(pickup_requests);
      delivery_requests = normalizePermValue(delivery_requests);
      pickup_settings = normalizePermValue(pickup_settings);
      delivery_settings = normalizePermValue(delivery_settings);
      delivery_men = normalizePermValue(delivery_men);
      racks = normalizePermValue(racks);
      route_calendar = normalizePermValue(route_calendar);
      pos_price_discount_override = normalizePermValue(pos_price_discount_override);
      order_payment_collect = normalizePermValue(order_payment_collect);
      financial_reports = normalizePermValue(financial_reports);
      if (store_setting && !master) {
        master = store_setting;
      } else if (master && !store_setting) {
        store_setting = master;
      }

      const newroll = await DataInsert(
        `tbl_roll`,
        `roll, rollType, customers,orders,  expense, service, reports, tools,  mail, master, sms, staff, pos, rollaccess, account, coupon, branch_n_store, master_setting, Pay_Out, notification_setting, notification_templates, store_setting, printer_setting, all_staff_records, customer_credentials, pickup_requests, delivery_requests, pickup_settings, delivery_settings, delivery_men, racks, route_calendar, pos_price_discount_override, order_payment_collect, financial_reports, roll_status, delet_flage`,
        `'${String(name || "").replace(/'/g, "\\'")}','${safeRollType}','${customers}','${orders}','${expense}','${service}','${reports}','${tools}','${mail}','${master}','${sms}','${staff}','${pos}','${rollname}','${accountname}','${couponname}','${branch_n_store}','${master_setting}','${Pay_Out}', '${notification_setting}', '${notification_templates}', '${store_setting}', '${printer_setting}', '${all_staff_records}', '${customer_credentials}', '${pickup_requests}', '${delivery_requests}', '${pickup_settings}', '${delivery_settings}', '${delivery_men}', '${racks}', '${route_calendar}', '${pos_price_discount_override}', '${order_payment_collect}', '${financial_reports}', 'active', 0`,
        req.hostname,
        req.protocol,
      );

      if (newroll == -1) {
        req.flash("error", "Action failed, please check input and try again");
        return res.redirect("back");
      }

      req.flash("success", "New Roll Added !");
      res.redirect("back");
    } else {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }
  } catch (error) {
    console.log(error);
  }
});

router.get("/deletroll/:id", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "For demo purpose we disabled crud operations!!");
      return res.redirect(req.get("Referrer") || "/");
    }
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0) {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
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

    if (rolldetail[0].rollaccess.includes("delete")) {
      var rollid = req.params.id;

      // const newroll = await DataFind(
      //   "DELETE FROM tbl_roll  WHERE id=" + rollid + " "
      // );

      if (
        (await DataDelete(
          `tbl_roll`,
          `id = '${rollid}'`,
          req.hostname,
          req.protocol,
        )) == -1
      ) {
        req.flash("error", "Action failed, please check input and try again");
        return res.redirect("back");
      }

      req.flash("success", "Roll Deleted  !!!");
      res.redirect("back");
    } else {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }
  } catch (error) {
    console.log(error);
  }
});

router.get("/rolldetails/:id", auth, async (req, res) => {
  try {
    const id = req.params.id;
    const newroll = await DataFind(
      "SELECT * FROM tbl_roll WHERE id=" + id + " ",
    );
    res.status(200).json({ rolldata: newroll[0] });
  } catch (error) {
    console.log(error);
  }
});

router.post("/updateroll/:id", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "For demo purpose we disabled crud operations!!");
      return res.redirect(req.get("Referrer") || "/");
    }
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0) {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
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
    if (rolldetail[0].rollaccess.includes("edit") || accessdata.logas === "master") {
      const rollid = req.params.id;
      var {
        name_update,
        orders,
        expense,
        service,
        reports,
        tools,
        rollType,
        mail,
        master,
        customers,
        master_setting,
        sms,
        Pay_Out,
        branch_n_store,
        staff,
        pos,
        rollname,
        active,
        couponname,
        accountname,
        notification_setting,
        notification_templates,
        store_setting,
        printer_setting,
        all_staff_records,
        customer_credentials,
        pickup_requests,
        delivery_requests,
        pickup_settings,
        delivery_settings,
        delivery_men,
        racks,
        route_calendar,
        pos_price_discount_override,
        order_payment_collect,
        financial_reports,
      } = req.body;

      orders = normalizePermValue(orders);
      Pay_Out = normalizePermValue(Pay_Out);
      branch_n_store = normalizePermValue(branch_n_store);
      master_setting = normalizePermValue(master_setting);
      customers = normalizePermValue(customers);
      expense = normalizePermValue(expense);
      service = normalizePermValue(service);
      reports = normalizePermValue(reports);
      tools = normalizePermValue(tools);
      mail = normalizePermValue(mail);
      master = normalizePermValue(master);
      sms = normalizePermValue(sms);
      staff = normalizePermValue(staff);
      pos = normalizePermValue(pos);
      rollname = normalizePermValue(rollname);
      couponname = normalizePermValue(couponname);
      accountname = normalizePermValue(accountname);
      notification_setting = normalizePermValue(notification_setting);
      notification_templates = normalizePermValue(notification_templates);
      store_setting = normalizePermValue(store_setting);
      printer_setting = normalizePermValue(printer_setting);
      all_staff_records = normalizePermValue(all_staff_records);
      customer_credentials = normalizePermValue(customer_credentials);
      pickup_requests = normalizePermValue(pickup_requests);
      delivery_requests = normalizePermValue(delivery_requests);
      pickup_settings = normalizePermValue(pickup_settings);
      delivery_settings = normalizePermValue(delivery_settings);
      delivery_men = normalizePermValue(delivery_men);
      racks = normalizePermValue(racks);
      route_calendar = normalizePermValue(route_calendar);
      pos_price_discount_override = normalizePermValue(pos_price_discount_override);
      order_payment_collect = normalizePermValue(order_payment_collect);
      financial_reports = normalizePermValue(financial_reports);
      if (store_setting && !master) {
        master = store_setting;
      } else if (master && !store_setting) {
        store_setting = master;
      }

      const rollTypeClause = rollType ? `rollType='${String(rollType).replace(/'/g, "\\'")}',` : "";
      const newroll = await DataUpdate(
        "tbl_roll",
        `roll='${String(name_update || "").replace(/'/g, "\\'")}',
   orders='${orders}',
   expense='${expense}',
   customers='${customers}',
   service='${service}',
   master_setting='${master_setting}',
   reports='${reports}',
   tools='${tools}',
   mail='${mail}',
   master='${master}',
   sms='${sms}',
   staff='${staff}',
   pos='${pos}',
   Pay_Out='${Pay_Out}',
   ${rollTypeClause}
   rollaccess='${rollname}',
   account='${accountname}',
   coupon='${couponname}',
   branch_n_store='${branch_n_store}',
    notification_setting='${notification_setting}',
    notification_templates='${notification_templates}',
    store_setting='${store_setting}',
    printer_setting='${printer_setting}',
     all_staff_records='${all_staff_records}',
     customer_credentials='${customer_credentials}',
     pickup_requests='${pickup_requests}',
     delivery_requests='${delivery_requests}',
     pickup_settings='${pickup_settings}',
     delivery_settings='${delivery_settings}',
     delivery_men='${delivery_men}',
     racks='${racks}',
     route_calendar='${route_calendar}',
     pos_price_discount_override='${pos_price_discount_override}',
     order_payment_collect='${order_payment_collect}',
     financial_reports='${financial_reports}'`,
        `id=${rollid}`,
        req.hostname,
        req.protocol,
      );

      if (newroll === -1) {
        req.flash("error", "Action failed, please check input and try again");
        return res.redirect("back");
      }

      req.flash("success", "Roll Updated!");
      res.redirect("back");
    } else {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }
  } catch (error) {
    console.log(error);
  }
});

router.get("/storesetting", auth, async (req, res) => {
  try {
    await ensureStoreWhatsappColumn();
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0) {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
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

    let targetStoreId = store;
    if (!targetStoreId || targetStoreId === " " || targetStoreId === "") {
      const adminData = await DataFind(
        `SELECT store_ID, is_staff FROM tbl_admin WHERE id = ${id}`,
      );
      if (adminData.length > 0 && adminData[0].store_ID) {
        targetStoreId = adminData[0].store_ID;
      }
    }

    const isMaster = rolldetail.length > 0 && rolldetail[0].rollType === "master";
    const hasReadPermission =
      (isMaster && accessdata.mutibranch === false) ||
      (accessdata.roll?.store_setting?.includes("read")) ||
      (rolldetail.length > 0 && rolldetail[0].store_setting && rolldetail[0].store_setting.includes("read")) ||
      (!isMaster && rolldetail.length > 0 && rolldetail[0].master && rolldetail[0].master.includes("read"));

    if (!hasReadPermission && !isMaster) {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }

    let storedata = [];
    let update = false;

    if (targetStoreId && targetStoreId !== " " && targetStoreId != 0) {
      storedata = await DataFind(`
        SELECT tbl_store.*
        FROM tbl_store
        WHERE tbl_store.id = ${targetStoreId} AND tbl_store.status = 1 LIMIT 1
      `);

      const hasEditPermission =
        isMaster ||
        (accessdata.roll?.store_setting?.includes("edit")) ||
        (rolldetail.length > 0 && rolldetail[0].store_setting && rolldetail[0].store_setting.includes("edit")) ||
        (!isMaster && rolldetail.length > 0 && rolldetail[0].master && rolldetail[0].master.includes("edit"));
      update =
        (rolldetail.length > 0 &&
          rolldetail[0].rollType === "master" &&
          accessdata.mutibranch === false) ||
        hasEditPermission;
    } else if (rolldetail.length > 0 && rolldetail[0].rollType === "master") {
      const multiy = await DataFind("SELECT type FROM tbl_master_shop");
      if (multiy[0].type == 1) {
        req.flash("error", "You Can Access This Data From Store List");
        return res.redirect(req.get("Referrer") || "/");
      } else {
        var storeID = await DataFind(
          `SELECT * FROM tbl_admin WHERE  id= ${id}`,
        );

        storedata = await DataFind(
          "SELECT * FROM tbl_store WHERE id=" + storeID[0].store_ID + " ",
        );
        update = true;
        console.log("storedata1", storedata);
      }
    } else {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }

    let paymentAccounts = [];
    if (storedata && storedata.length > 0 && storedata[0].id) {
      paymentAccounts = await DataFind(`SELECT id, ac_name FROM tbl_account WHERE store_ID = ${storedata[0].id} AND delet_flage != '1'`);
    }

    const masterShop = await DataFind("SELECT pos_image_size, show_pos_addon_total FROM tbl_master_shop LIMIT 1");
    const masterPosImageSize = (masterShop && masterShop.length > 0 && masterShop[0].pos_image_size) ? masterShop[0].pos_image_size : 'medium';
    const masterShowPosAddonTotal = (masterShop && masterShop.length > 0 && Number(masterShop[0].show_pos_addon_total) === 1) ? 1 : 0;

    res.render("storeSetting", {
      storedata,
      update,
      accessdata,
      paymentAccounts,
      masterPosImageSize,
      masterShowPosAddonTotal,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("GET /tool/storesetting error:", error);
    req.flash("error", "Unable to load store settings.");
    return res.redirect("/index");
  }
});

// branch update by store admin
router.post(
  "/updatesetting/:id",
  auth,
  upload.single("logo"),
  async (req, res) => {
    try {
      await ensureStoreWhatsappColumn();
      if (process.env.DISABLE_DB_WRITE === "true") {
        req.flash("error", "For demo purpose we disabled crud operations!!");
        return res.redirect(req.get("Referrer") || "/");
      }

      const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
      if (loginas == 0) {
        req.flash("error", "Your Are Not Authorized For this");
        return res.redirect(req.get("Referrer") || "/");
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

      let userStore = store;
      if (!userStore || userStore === " " || userStore === "") {
        const adminData = await DataFind(
          `SELECT store_ID FROM tbl_admin WHERE id = ${id}`,
        );

        if (adminData.length > 0) userStore = adminData[0].store_ID;
      }

      const isMaster =
        rolldetail.length > 0 && rolldetail[0].rollType === "master";
      const hasEdit =
        isMaster ||
        (accessdata.roll?.store_setting?.includes("edit")) ||
        (rolldetail.length > 0 && rolldetail[0].store_setting && rolldetail[0].store_setting.includes("edit")) ||
        (!isMaster && rolldetail.length > 0 && rolldetail[0].master && rolldetail[0].master.includes("edit"));
      const isStoreAuthorized =
        isMaster || (userStore == req.params.id && hasEdit);

      if (isStoreAuthorized) {
        const dataid = req.params.id;
        if (req.file) {
          const logo = req.file.filename;
          // const logoupdate = await DataFind(
          //   `UPDATE tbl_store SET logo='${logo}' WHERE id=${dataid}`
          // );

          const logoUpdate = await DataUpdate(
            "tbl_store",
            `logo='${logo}'`,
            `id=${dataid}`,
            req.hostname,
            req.protocol,
          );

          if (logoUpdate === -1) {
            req.flash(
              "error",
              "Action failed, please check input and try again",
            );
            return res.redirect("back");
          }
        }

        const {
          name,
          adminid,
          number,
          store_email,
          state,
          city,
          username,
          password,
          commission,
          taxpercent,
          country,
          district,
          zip_code,
          address,
          contact_first_name,
          contact_last_name,
          contact_phone,
          contact_email,
        } = req.body;

        const OldDadta = await DataFind(
          `SELECT * FROM tbl_store WHERE id=${dataid}`,
        );
        let haspass = "";

        if (password.length > 0) {
          const salt = bcrypt.genSaltSync(10);
          haspass = bcrypt.hashSync(password, salt);
        } else {
          haspass = OldDadta[0].password;
        }

        // const dataupdate =
        //   await DataFind(`UPDATE tbl_store SET name='${name}', mobile_number='${number}', username='${username}', password='${haspass}', shop_commission=${commission},tax_percent=${taxpercent},country='${country}',state='${state}',
        //      city='${city}',district='${district}',zipcode='${zip_code}',store_email='${store_email}',store_tax_number='${tax_number}',address='${address}'
        //     WHERE id=${dataid}`);

        const hasOverride = req.body.override_ready_schedule == "1" || req.body.override_ready_schedule === "on" || req.body.override_ready_schedule === 1;
        let leadDaysSQL = "NULL";
        let cutoffSQL = "NULL";
        let readyTimeSQL = "NULL";
        let wDaysSQL = "NULL";

        if (hasOverride) {
          let leadDays = parseInt(req.body.ready_lead_days);
          leadDaysSQL = (!isNaN(leadDays) && leadDays >= 0) ? leadDays : 2;
          cutoffSQL = `'${(req.body.ready_cutoff_time || "13:00").trim().replace(/'/g, "\\'")}'`;
          readyTimeSQL = `'${(req.body.ready_time || "16:00").trim().replace(/'/g, "\\'")}'`;
          let wDays = req.body.ready_working_days;
          let workingDaysStr = Array.isArray(wDays) ? wDays.join(",") : (wDays ? String(wDays).trim() : "1,2,3,4,5,6");
          wDaysSQL = `'${workingDaysStr.replace(/'/g, "\\'")}'`;
        }

        const safeContactFName = (contact_first_name || "").trim().replace(/'/g, "\\'");
        const safeContactLName = (contact_last_name || "").trim().replace(/'/g, "\\'");
        const safeContactPhone = (contact_phone || "").trim().replace(/'/g, "\\'");
        const safeContactEmail = (contact_email || "").trim().replace(/'/g, "\\'");
        const cleanWhatsappNumber = (req.body.whatsapp_number || "").trim().slice(0, 50);
        const storeWhatsappSQL = cleanWhatsappNumber ? `'${cleanWhatsappNumber.replace(/'/g, "\\'")}'` : "NULL";
        const safeCountry1 = ((country || "").trim() || "United State").slice(0, 45).replace(/'/g, "\\'");
        const safeDistrict = (district || "").trim().replace(/'/g, "\\'");
        const safeServiceZipcodes1 = normalizeServiceZipcodes(req.body.service_zipcodes, zip_code).replace(/'/g, "\\'");
        const safeOrderPrefix = (req.body.order_prefix || "A").trim().toUpperCase().slice(0, 4).replace(/'/g, "\\'") || "A";

        const rawOverrideRate1 = parseFloat(req.body.override_rate_percent);
        const safeOverrideRate1 = (!isNaN(rawOverrideRate1) && rawOverrideRate1 >= 0) ? rawOverrideRate1 : 10;
        const defaultPaymentType = req.body.default_payment_type ? req.body.default_payment_type.trim().replace(/'/g, "\\'") : 'Cash';

        let storePosImageSizeSQL = "NULL";
        if (req.body.pos_image_size && ["small", "medium", "large"].includes(String(req.body.pos_image_size).trim().toLowerCase())) {
          storePosImageSizeSQL = `'${String(req.body.pos_image_size).trim().toLowerCase()}'`;
        }
        let storeShowAddonTotalSQL = "NULL";
        if (req.body.show_pos_addon_total === "1" || req.body.show_pos_addon_total === 1) {
          storeShowAddonTotalSQL = "1";
        } else if (req.body.show_pos_addon_total === "0" || req.body.show_pos_addon_total === 0) {
          storeShowAddonTotalSQL = "0";
        }

        const storeUpdate = await DataUpdate(
          "tbl_store",
          `name='${name}', default_payment_type='${defaultPaymentType}', order_prefix='${safeOrderPrefix}', mobile_number='${number}', whatsapp_number=${storeWhatsappSQL}, username='${username}', password='${haspass}', shop_commission=${commission}, tax_percent=${taxpercent}, override_rate_percent=${safeOverrideRate1}, pos_image_size=${storePosImageSizeSQL}, show_pos_addon_total=${storeShowAddonTotalSQL}, country='${safeCountry1}', state='${state}', city='${city}', district='${safeDistrict}', zipcode='${zip_code}', service_zipcodes='${safeServiceZipcodes1}', store_email='${store_email}', address='${address}', ready_lead_days=${leadDaysSQL}, ready_cutoff_time=${cutoffSQL}, ready_time=${readyTimeSQL}, ready_working_days=${wDaysSQL}, default_customer_enabled=0, contact_first_name='${safeContactFName}', contact_last_name='${safeContactLName}', contact_phone='${safeContactPhone}', contact_email='${safeContactEmail}'`,
          `id=${dataid}`,
          req.hostname,
          req.protocol,
        );

        if (storeUpdate === -1) {
          req.flash("error", "Action failed, please check input and try again");
          return res.redirect("back");
        }

        // const adminUpdate = await DataUpdate(
        //   "tbl_admin",
        //   `name='${name}', number='${number}', username='${username}', password='${haspass}', email='${store_email}'`,
        //   `id=${adminid}`,
        //   req.hostname,
        //   req.protocol,
        // );

        // if (adminUpdate === -1) {
        //   req.flash("error", "Action failed, please check input and try again");
        //   return res.redirect("back");
        // }

        req.flash("success", "Store Details Updated!");
        res.redirect("back");
      } else {
        req.flash("error", "Your Are Not Authorized For this");
        return res.redirect(req.get("Referrer") || "/");
      }
    } catch (error) {
      console.error("POST /tool/updatesetting/:id error:", error);
      req.flash("error", "Unable to save store settings. Please try again.");
      return res.redirect(req.get("Referrer") || "/tool/storesetting");
    }
  },
);

// <<<< Branch shope list master only>>>>>>>
router.get("/storelist", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0) {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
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

    if (rolldetail[0].rollType === "master") {
      const multiy = await DataFind("SELECT type FROM tbl_master_shop");
      if (multiy[0].type == 1) {
        res.render("storelist", {
          storeList: [],
          accessdata,
          language: req.language_data,
          language_name: req.language_name,
        });
      } else {
        req.flash("error", "Branch Store Note Availabal");
        return res.redirect(req.get("Referrer") || "/");
      }
    } else {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }
  } catch (error) {}
});

router.get("/storelist/data", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0) {
      return res.status(403).json({
        draw: parseInt(req.query.draw) || 1,
        recordsTotal: 0,
        recordsFiltered: 0,
        data: [],
      });
    }

    const filterConditions = [];
    const statusParam = req.query.status_filter || req.query.status;
    if (
      statusParam !== undefined &&
      statusParam !== null &&
      !["all", "ALL", ""].includes(String(statusParam).trim())
    ) {
      const cleanStatus = String(statusParam).trim() === "1" ? "1" : "0";
      filterConditions.push(`tbl_store.status = '${cleanStatus}'`);
    }

    const result = await paginateDataTable(req, {
      select: `tbl_store.*,
        EXISTS(
          SELECT 1 FROM tbl_admin a
          INNER JOIN tbl_staff_roll sr ON sr.id = a.roll_id
          INNER JOIN tbl_roll r ON r.id = sr.main_roll_id
          WHERE (a.id = tbl_store.admin_id OR (a.store_ID = tbl_store.id AND a.is_staff = 0))
            AND a.delet_flage = 0
            AND r.rollType = 'store'
        ) AS has_admin`,
      from: `tbl_store`,
      searchColumns: [
        "tbl_store.name",
        "tbl_store.id",
        "tbl_store.mobile_number",
        "tbl_store.store_email",
        "tbl_store.address",
        "tbl_store.contact_first_name",
        "tbl_store.contact_last_name",
        "tbl_store.contact_phone",
      ],
      baseWhere: ["tbl_store.delete_flage = 0"],
      filterWhere: filterConditions,
      defaultOrder: "tbl_store.id DESC",
      columnMap: {
        0: "tbl_store.id",
        1: "tbl_store.name",
        2: "tbl_store.contact_last_name",
        3: "tbl_store.status",
      },
      postProcess: async (rows) => {
        return rows.map((s) => ({
          id: s.id,
          name: s.name || "",
          city: s.city || "",
          state: s.state || "",
          status: parseInt(s.status) || 0,
          contact_first_name: s.contact_first_name || "",
          contact_last_name: s.contact_last_name || "",
          contact_phone: s.contact_phone || "",
          contact_email: s.contact_email || "",
          has_admin: Number(s.has_admin) === 1,
        }));
      },
    });

    return res.json(result);
  } catch (error) {
    console.error("Storelist data error:", error);
    return res.status(500).json({ error: error.message, data: [] });
  }
});

// Super Admin: Login directly into any store (signed JWT impersonation)
router.post("/login-as-store/:storeId", auth, async (req, res) => {
  const wantsJson = Boolean(req.xhr || (req.headers.accept && req.headers.accept.includes("application/json")));
  try {
    const superAdmin = await resolveImpersonatingSuperAdmin(req);
    if (!superAdmin) {
      if (wantsJson) {
        return res.status(403).json({ success: false, message: "Forbidden: Super Admin access required." });
      }
      req.flash("error", "You are not authorized to switch into stores.");
      return res.redirect("/index");
    }

    const resolved = await resolveTargetStoreAdmin(req.params.storeId);
    if (!resolved.ok) {
      if (wantsJson) {
        return res.status(404).json({ success: false, message: resolved.message });
      }
      req.flash("error", resolved.message);
      return res.redirect(req.get("Referrer") || "/tool/storelist");
    }

    const { store, storeAdmin } = resolved;
    const impersonatedPayload = {
      id: storeAdmin.id,
      roll: storeAdmin.roll,
      store: storeAdmin.store,
      loginas: 1,
      impersonatedBy: {
        id: superAdmin.id,
        roll: superAdmin.roll,
        store: superAdmin.store,
        loginas: 1,
        name: superAdmin.name,
        storeId: store.id,
        storeName: store.name,
        storeStatus: store.status,
        startedAt: new Date().toISOString(),
      },
    };

    issueWebtokenCookie(req, res, impersonatedPayload);

    await logSecurityAuditEvent({
      storeId: store.id,
      eventType: "super_admin_store_login",
      severity: "info",
      req,
      actorId: superAdmin.id,
      actorName: superAdmin.name,
      actorRole: "master",
      reason: `Super Admin "${superAdmin.name}" logged into store "${store.name}" (#${store.id})`,
      metadata: {
        target_store_id: store.id,
        target_store_name: store.name,
        target_store_status: store.status,
        target_admin_id: storeAdmin.id,
        target_admin_username: storeAdmin.username,
      },
    });

    if (wantsJson) {
      return res.status(200).json({
        success: true,
        redirect: "/index",
        store: { id: store.id, name: store.name, status: store.status },
      });
    }

    const inactiveNote = store.status !== 1 ? " (Store is currently Inactive)" : "";
    req.flash("success", `Logged into store "${store.name}" as Super Admin.${inactiveNote}`);
    return res.redirect("/index");
  } catch (error) {
    console.error("Error in POST /tool/login-as-store/:storeId:", error);
    if (wantsJson) {
      return res.status(500).json({ success: false, message: "Failed to log into store." });
    }
    req.flash("error", "An error occurred while switching to the selected store.");
    return res.redirect("/tool/storelist");
  }
});

// Super Admin: Return from Store Impersonation back to Super Admin panel
router.post("/exit-store-login", auth, async (req, res) => {
  const wantsJson = Boolean(req.xhr || (req.headers.accept && req.headers.accept.includes("application/json")));
  try {
    const imp = req.user && req.user.impersonatedBy;
    if (!imp || !Number(imp.id)) {
      if (wantsJson) {
        return res.status(403).json({ success: false, message: "No active Super Admin store session to exit." });
      }
      req.flash("error", "No active Super Admin store session found.");
      return res.redirect("/index");
    }

    // Re-verify in MySQL that the original user is STILL an active Super Admin
    const superAdmin = await verifyActiveSuperAdminById(imp.id);
    if (!superAdmin) {
      res.clearCookie("webtoken");
      if (wantsJson) {
        return res.status(403).json({ success: false, message: "Original Super Admin account is no longer active." });
      }
      req.flash("error", "Original Super Admin session is no longer valid. Please log in again.");
      return res.redirect("/");
    }

    issueWebtokenCookie(req, res, {
      id: superAdmin.id,
      roll: superAdmin.roll,
      store: superAdmin.store,
      loginas: 1,
    });

    await logSecurityAuditEvent({
      storeId: Number(imp.storeId || req.user.store || 0),
      eventType: "super_admin_store_logout",
      severity: "info",
      req,
      actorId: superAdmin.id,
      actorName: superAdmin.name,
      actorRole: "master",
      reason: `Super Admin "${superAdmin.name}" exited store "${imp.storeName || ""}" (#${imp.storeId || req.user.store || 0})`,
      metadata: {
        exited_store_id: Number(imp.storeId || req.user.store || 0),
        exited_store_name: String(imp.storeName || ""),
        started_at: imp.startedAt || null,
      },
    });

    const rawReturn = String((req.body && req.body.return_to) || "/tool/storelist").trim();
    const safeRedirect = /^\/[a-zA-Z0-9/_-]*$/.test(rawReturn) && !rawReturn.startsWith("//")
      ? rawReturn
      : "/tool/storelist";

    if (wantsJson) {
      return res.status(200).json({ success: true, redirect: safeRedirect });
    }

    req.flash("success", "Returned to Super Admin panel.");
    return res.redirect(safeRedirect);
  } catch (error) {
    console.error("Error in POST /tool/exit-store-login:", error);
    if (wantsJson) {
      return res.status(500).json({ success: false, message: "Failed to return to Super Admin panel." });
    }
    req.flash("error", "Failed to return to Super Admin panel.");
    return res.redirect("/index");
  }
});

// Delete store and cascade delete all related store data (master only)
router.get("/deletestore/:id", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "For demo purpose we disabled crud operations!!");
      return res.redirect(req.get("Referrer") || "/tool/storelist");
    }

    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0) {
      req.flash("error", "You are not authorized for this action");
      return res.redirect(req.get("Referrer") || "/tool/storelist");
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

    if (
      !rolldetail ||
      rolldetail.length === 0 ||
      rolldetail[0].rollType !== "master"
    ) {
      req.flash("error", "You are not authorized for this action");
      return res.redirect(req.get("Referrer") || "/tool/storelist");
    }

    const storeId = parseInt(req.params.id);
    if (!storeId || isNaN(storeId)) {
      req.flash("error", "Invalid Store ID");
      return res.redirect("/tool/storelist");
    }

    const existingStore = await DataFind(
      `SELECT * FROM tbl_store WHERE id = ${storeId}`,
    );
    if (!existingStore || existingStore.length === 0) {
      req.flash("error", "Store not found or already deleted");
      return res.redirect("/tool/storelist");
    }

    // 1. Permanent Order Records Guard: NEVER allow deleting a store that has existing orders
    const storeOrders = await DataFind(
      `SELECT id FROM tbl_order WHERE store_id = '${storeId}' OR transferred_from_store_id = '${storeId}'`,
    );
    if (storeOrders && storeOrders.length > 0) {
      req.flash(
        "error",
        `Cannot delete this store because it has ${storeOrders.length} permanent order record(s). Order records cannot be deleted; please deactivate the store instead.`,
      );
      return res.redirect("/tool/storelist");
    }

    // 2. Find carts belonging to this store
    const storeCarts = await DataFind(
      `SELECT id, service_list_id FROM tbl_cart WHERE store_id = '${storeId}'`,
    );
    if (storeCarts && storeCarts.length > 0) {
      let cartServiceListIds = [];
      storeCarts.forEach((c) => {
        if (c.service_list_id && typeof c.service_list_id === "string") {
          c.service_list_id.split(",").forEach((sid) => {
            const trimmed = sid.trim();
            if (trimmed && !isNaN(trimmed)) {
              cartServiceListIds.push(trimmed);
            }
          });
        }
      });
      if (cartServiceListIds.length > 0) {
        const uniqueCartServiceListIds = [...new Set(cartServiceListIds)]
          .map((id) => `'${id}'`)
          .join(",");
        await DataDelete(
          "tbl_cart_servicelist",
          `id IN (${uniqueCartServiceListIds})`,
          req.hostname,
          req.protocol,
        );
      }
      await DataDelete(
        "tbl_cart",
        `store_id = '${storeId}'`,
        req.hostname,
        req.protocol,
      );
    }

    // 3. Delete services and service types for this store
    await DataDelete(
      "tbl_services",
      `store_ID = '${storeId}'`,
      req.hostname,
      req.protocol,
    );
    await DataDelete(
      "tbl_services_type",
      `store_ID = '${storeId}'`,
      req.hostname,
      req.protocol,
    );
    await DataDelete(
      "tbl_job_item_prices",
      `store_id = '${storeId}'`,
      req.hostname,
      req.protocol,
    ).catch(() => {});
    await DataDelete(
      "tbl_job_types",
      `store_id = '${storeId}'`,
      req.hostname,
      req.protocol,
    ).catch(() => {});

    // 4. Delete addons and coupons
    await DataDelete(
      "tbl_addons",
      `store_ID = '${storeId}'`,
      req.hostname,
      req.protocol,
    );
    await DataDelete(
      "tbl_coupon",
      `store_list_id = '${storeId}'`,
      req.hostname,
      req.protocol,
    );

    // 5. Delete expenses and expense categories
    await DataDelete(
      "tbl_expense",
      `store_ID = '${storeId}'`,
      req.hostname,
      req.protocol,
    );
    await DataDelete(
      "tbl_exp_cat_type",
      `store_ID = '${storeId}'`,
      req.hostname,
      req.protocol,
    );
    await DataDelete(
      "tbl_exp_cat",
      `store_ID = '${storeId}'`,
      req.hostname,
      req.protocol,
    );

    // 6. Delete transactions, accounts, commissions, emails
    await DataDelete(
      "tbl_transections",
      `store_ID = '${storeId}'`,
      req.hostname,
      req.protocol,
    );
    await DataDelete(
      "tbl_account",
      `store_ID = '${storeId}'`,
      req.hostname,
      req.protocol,
    );
    await DataDelete(
      "tbl_commision",
      `store_id = '${storeId}'`,
      req.hostname,
      req.protocol,
    );
    await DataDelete(
      "tbl_email",
      `store_id = '${storeId}'`,
      req.hostname,
      req.protocol,
    );

    // 7. Delete customers associated with this store
    await DataDelete(
      "tbl_customer",
      `store_ID = '${storeId}' OR reffstore = '${storeId}'`,
      req.hostname,
      req.protocol,
    );

    // 8. Delete admin/staff users assigned to this store
    await DataDelete(
      "tbl_admin",
      `store_ID = '${storeId}'`,
      req.hostname,
      req.protocol,
    );

    // 9. Delete the store record itself
    await DataDelete(
      "tbl_store",
      `id = '${storeId}'`,
      req.hostname,
      req.protocol,
    );

    req.flash("success", "Store and all related data deleted successfully");
    return res.redirect("/tool/storelist");
  } catch (error) {
    console.error("Delete store error:", error);
    req.flash("error", "Error deleting store: " + error.message);
    return res.redirect("/tool/storelist");
  }
});

//  branch store data render page master only
router.get("/approvedshop/:id", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);

    if (loginas == 0) {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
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
    if (rolldetail[0].rollType === "master") {
      const targetStoreId = parseInt(req.params.id, 10);
      if (!targetStoreId || isNaN(targetStoreId)) {
        req.flash("error", "Invalid store ID.");
        return res.redirect("/tool/storelist");
      }

      var storedata = await DataFind(
        `SELECT tbl_store.*
         FROM tbl_store
         WHERE tbl_store.id = ${targetStoreId} LIMIT 1`,
      );

      if (!storedata || storedata.length === 0) {
        req.flash("error", "Store not found.");
        return res.redirect("/tool/storelist");
      }

      const rolldata = await DataFind(
        "select * from tbl_roll where delet_flage = 0 ",
      );

      return res.render("shop_add_admin", {
        isEdit: true,
        storeData: storedata[0],
        rolldata,
        existingStores: [],
        accessdata,
        language: req.language_data,
        language_name: req.language_name,
      });
    } else {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }
  } catch (error) {
    console.log(error);
    req.flash("error", "Unable to load store details.");
    return res.redirect("/tool/storelist");
  }
});

// branch store setting data master only
router.post(
  "/branchdata/:id",
  auth,
  upload.single("logo"),
  async (req, res) => {
    try {
      await ensureStoreWhatsappColumn();
      if (process.env.DISABLE_DB_WRITE === "true") {
        req.flash("error", "For demo purpose we disabled crud operations!!");
        return res.redirect(req.get("Referrer") || "/");
      }
      const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
      if (loginas == 0) {
        req.flash("error", "Your Are Not Authorized For this");
        return res.redirect(req.get("Referrer") || "/");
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
      if (rolldetail[0].rollType === "master") {
        const dataid = parseInt(req.params.id, 10);
        if (!dataid || isNaN(dataid)) {
          req.flash("error", "Invalid store ID.");
          return res.redirect("/tool/storelist");
        }

        const {
          name,
          number,
          store_email,
          state,
          city,
          username,
          password,
          commission,
          taxpercent,
          country,
          district,
          zip_code,
          address,
          status,
          roll,
          contact_first_name,
          contact_last_name,
          contact_phone,
          contact_email,
        } = req.body;

        const storefind = await DataFind(
          `SELECT * FROM tbl_store WHERE id=${dataid} LIMIT 1`,
        );
        if (!storefind || storefind.length === 0) {
          req.flash("error", "Store not found.");
          return res.redirect("/tool/storelist");
        }
        const existingStore = storefind[0];

        const safeName = (name || "").trim().slice(0, 45).replace(/'/g, "\\'");
        const safeNumber = (number || "").trim().slice(0, 45).replace(/'/g, "\\'");
        const safeStoreEmail = (store_email || "").trim().slice(0, 45).replace(/'/g, "\\'");
        const safeUsername = (username || "").trim().slice(0, 45).replace(/'/g, "\\'");
        const safeCountry = ((country || "").trim() || "United State").slice(0, 45).replace(/'/g, "\\'");
        const safeState = (state || "").trim().slice(0, 45).replace(/'/g, "\\'");
        const safeCity = (city || "").trim().slice(0, 45).replace(/'/g, "\\'");
        const safeZip = (zip_code || "").trim().slice(0, 45).replace(/'/g, "\\'");
        const safeAddress = (address || "").trim().slice(0, 255).replace(/'/g, "\\'");
        const safeDistrict = (district !== undefined ? district : existingStore.district || "").trim().slice(0, 45).replace(/'/g, "\\'");
        const safeCommission = !isNaN(parseFloat(commission)) ? parseFloat(commission) : (parseFloat(existingStore.shop_commission) || 0);
        const safeTaxPercent = !isNaN(parseFloat(taxpercent)) ? parseFloat(taxpercent) : (parseFloat(existingStore.tax_percent) || 0);
        const rawOverrideRate2 = parseFloat(req.body.override_rate_percent);
        const safeOverrideRate2 = (!isNaN(rawOverrideRate2) && rawOverrideRate2 >= 0) ? rawOverrideRate2 : (parseFloat(existingStore.override_rate_percent) || 10);
        const safeStatus = String(status) === "1" ? 1 : (String(status) === "2" ? 2 : 0);
        const safeRollId = parseInt(roll, 10) || parseInt(existingStore.roll_ID, 10) || 13;

        // Uniqueness guards excluding current store
        const dupName = await DataFind(`SELECT id FROM tbl_store WHERE name='${safeName}' AND id != ${dataid} AND (delete_flage = 0 OR delete_flage IS NULL) LIMIT 1`);
        if (dupName.length > 0) {
          req.flash("error", "This Store Name is already registered.");
          return res.redirect(req.get("Referrer") || `/tool/approvedshop/${dataid}`);
        }
        const dupNumber = await DataFind(`SELECT id FROM tbl_store WHERE mobile_number='${safeNumber}' AND id != ${dataid} AND (delete_flage = 0 OR delete_flage IS NULL) LIMIT 1`);
        if (dupNumber.length > 0) {
          req.flash("error", "This Phone Number is already registered.");
          return res.redirect(req.get("Referrer") || `/tool/approvedshop/${dataid}`);
        }
        const dupUsername = await DataFind(`SELECT id FROM tbl_store WHERE username='${safeUsername}' AND id != ${dataid} AND (delete_flage = 0 OR delete_flage IS NULL) LIMIT 1`);
        if (dupUsername.length > 0) {
          req.flash("error", "This Manager Username is already registered.");
          return res.redirect(req.get("Referrer") || `/tool/approvedshop/${dataid}`);
        }
        const dupEmail = await DataFind(`SELECT id FROM tbl_store WHERE store_email='${safeStoreEmail}' AND id != ${dataid} AND (delete_flage = 0 OR delete_flage IS NULL) LIMIT 1`);
        if (dupEmail.length > 0) {
          req.flash("error", "This Store Email is already registered.");
          return res.redirect(req.get("Referrer") || `/tool/approvedshop/${dataid}`);
        }

        let imgFiled = existingStore.logo || "";
        if (req.file && req.file.filename) {
          imgFiled = req.file.filename;
        }

        let haspass = existingStore.password || "";
        if (password && String(password).length > 0) {
          const salt = bcrypt.genSaltSync(10);
          haspass = bcrypt.hashSync(password, salt);
        }

        const safeContactFName = (contact_first_name || "").trim().replace(/'/g, "\\'");
        const safeContactLName = (contact_last_name || "").trim().replace(/'/g, "\\'");
        const safeContactPhone = (contact_phone || "").trim().replace(/'/g, "\\'");
        const safeContactEmail = (contact_email || "").trim().replace(/'/g, "\\'");
        const cleanWhatsappNumber = (req.body.whatsapp_number || "").trim().slice(0, 50);
        const storeWhatsappSQL = cleanWhatsappNumber ? `'${cleanWhatsappNumber.replace(/'/g, "\\'")}'` : "NULL";
        const safeServiceZipcodes2 = normalizeServiceZipcodes(req.body.service_zipcodes, safeZip).replace(/'/g, "\\'");

        // Update only fields managed by the unified form; preserve order_prefix, ready_*, pos_*, and gateway configs intact
        const storeUpdate = await DataUpdate(
          "tbl_store",
          `name='${safeName}', mobile_number='${safeNumber}', username='${safeUsername}', password='${haspass}', shop_commission=${safeCommission}, tax_percent=${safeTaxPercent}, override_rate_percent=${safeOverrideRate2}, country='${safeCountry}', state='${safeState}', city='${safeCity}', district='${safeDistrict}', zipcode='${safeZip}', service_zipcodes='${safeServiceZipcodes2}', store_email='${safeStoreEmail}', address='${safeAddress}', status=${safeStatus}, roll_ID=${safeRollId}, logo='${imgFiled}', default_customer_enabled=0, contact_first_name='${safeContactFName}', contact_last_name='${safeContactLName}', contact_phone='${safeContactPhone}', contact_email='${safeContactEmail}'`,
          `id=${dataid}`,
          req.hostname,
          req.protocol,
        );
        if (storeUpdate === -1) {
          req.flash("error", "Action failed, please check input and try again");
          return res.redirect("back");
        }

        const adminid = await DataFind(
          "SELECT admin_id FROM tbl_store WHERE id=" + dataid + "",
        );

        if (adminid && adminid.length > 0 && adminid[0].admin_id) {
          const adminUpdate = await DataUpdate(
            "tbl_admin",
            `name='${safeName}', number='${safeNumber}', username='${safeUsername}', password='${haspass}', email='${safeStoreEmail}', img='${imgFiled}'`,
            `id=${adminid[0].admin_id}`,
            req.hostname,
            req.protocol,
          );

          if (adminUpdate === -1) {
            req.flash("error", "Action failed, please check input and try again");
            return res.redirect("back");
          }
        }

        if (safeStatus == 1) {
          let finalRollId = safeRollId;
          const existingStaffRoll = await DataFind(
            `SELECT id FROM tbl_staff_roll WHERE staff_id = '${adminid[0].admin_id}'`,
          );
          if (existingStaffRoll.length > 0) {
            finalRollId = existingStaffRoll[0].id;
          } else {
            const RollFind = await DataFind(
              `SELECT * FROM tbl_roll WHERE id='${safeRollId}'`,
            );
            if (RollFind.length > 0) {
              const rc = buildRoleCopyFields(RollFind[0], {
                customers: "read,write,edit,delete",
                orders: "read,write,edit,delete",
                expense: "read,write,edit,delete",
                service: "read,write,edit,delete",
                reports: "read",
                tools: "read",
                mail: "read,edit",
                master: "read,edit",
                sms: "read,write,edit,delete",
                staff: "read,write,edit,delete",
                pos: "read,write,edit",
                account: "read,write,edit,delete",
                coupon: "read,write,edit,delete",
                customer_credentials: "edit",
                pickup_requests: "read,edit",
                delivery_requests: "read,edit",
                pickup_settings: "read,write,edit,delete",
                delivery_settings: "read,write,edit,delete",
                delivery_men: "read,write,edit,delete",
                racks: "read,write,edit,delete",
                route_calendar: "read,edit",
                pos_price_discount_override: "edit",
                order_payment_collect: "write",
                financial_reports: "read",
              });
              const RollAdd = await DataInsert(
                `tbl_staff_roll`,
                `customers, orders, expense, service, reports, tools, mail, master, sms, staff, pos, rollaccess, account, coupon, branch_n_store, master_setting, Pay_Out, notification_setting, notification_templates, store_setting, printer_setting, all_staff_records, customer_credentials, pickup_requests, delivery_requests, pickup_settings, delivery_settings, delivery_men, racks, route_calendar, pos_price_discount_override, order_payment_collect, financial_reports, main_roll_id, staff_id, is_staff`,
                `'${rc.customers}', '${rc.orders}', '${rc.expense}', '${rc.service}', '${rc.reports}', '${rc.tools}', '${rc.mail}', '${rc.master}', '${rc.sms}', '${rc.staff}', '${rc.pos}', '', '${rc.account}', '${rc.coupon}', '', '', '', '${rc.notification_setting}', '${rc.notification_templates}', '${rc.store_setting}', '${rc.printer_setting}', '${rc.all_staff_records}', '${rc.customer_credentials}', '${rc.pickup_requests}', '${rc.delivery_requests}', '${rc.pickup_settings}', '${rc.delivery_settings}', '${rc.delivery_men}', '${rc.racks}', '${rc.route_calendar}', '${rc.pos_price_discount_override}', '${rc.order_payment_collect}', '${rc.financial_reports}', '${RollFind[0].id}', '${adminid[0].admin_id}', '0'`,
                req.hostname,
                req.protocol,
              );
              if (RollAdd && RollAdd != -1) {
                finalRollId = RollAdd.insertId;
              }
            }
          }

          const adminDataUpdate1 = await DataUpdate(
            "tbl_admin",
            `store_ID=${dataid}, roll_id=${finalRollId}, approved=1`,
            `id=${adminid[0].admin_id}`,
            req.hostname,
            req.protocol,
          );

          if (adminDataUpdate1 === -1) {
            req.flash(
              "error",
              "Action failed, please check input and try again",
            );
            return res.redirect("back");
          }
        } else {
          const adminDataUpdate2 = await DataUpdate(
            "tbl_admin",
            `store_ID=${dataid}, approved=${safeStatus}`,
            `id=${adminid[0].admin_id} OR store_ID=${dataid}`,
            req.hostname,
            req.protocol,
          );

          if (adminDataUpdate2 === -1) {
            req.flash(
              "error",
              "Action failed, please check input and try again",
            );
            return res.redirect("back");
          }
        }

        req.flash("success", "Store Details Updated!");
        return res.redirect("/tool/storelist");
      } else {
        req.flash("error", "Your Are Not Authorized For this");
        return res.redirect(req.get("Referrer") || "/");
      }
    } catch (error) {
      console.log(error);
      req.flash("error", "An error occurred while updating store details.");
      return res.redirect("/tool/storelist");
    }
  },
);

//add new shope by admin get master only
router.get("/addshop", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0) {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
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
    if (rolldetail[0].branch_n_store.includes("write")) {
      const rolldata = await DataFind(
        "select * from tbl_roll where delet_flage =0 ",
      );
      const existingStores = await DataFind(
        "SELECT id, name FROM tbl_store WHERE delete_flage = 0 ORDER BY name ASC",
      );
      return res.render("shop_add_admin", {
        isEdit: false,
        storeData: {},
        rolldata,
        existingStores: existingStores || [],
        accessdata,
        language: req.language_data,
        language_name: req.language_name,
      });
    } else {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }
  } catch (error) {
    console.error("Error in GET /tool/addshop:", error);
    req.flash("error", "Failed to load Add Store form.");
    return res.redirect("/tool/storelist");
  }
});

// Live preview counts of catalog/setup data available to import from an existing store
router.get("/store-clone-summary/:storeId", auth, async (req, res) => {
  try {
    const { roll, loginas } = req.user;
    if (loginas == 0) {
      return res.status(403).json({ success: false, message: "Unauthorized" });
    }
    const rolldetail = await DataFind(`
      SELECT sr.*, r.roll_status, r.rollType
      FROM tbl_staff_roll sr
      JOIN tbl_roll r ON sr.main_roll_id = r.id
      WHERE sr.id = ${roll}
    `);
    if (!rolldetail || !rolldetail.length || !String(rolldetail[0].branch_n_store || "").includes("write")) {
      return res.status(403).json({ success: false, message: "Unauthorized" });
    }

    const result = await getStoreCloneSummary(req.params.storeId);
    if (!result) {
      return res.status(404).json({ success: false, message: "Source store not found." });
    }
    return res.status(200).json({
      success: true,
      store: result.store,
      summary: result.summary,
    });
  } catch (error) {
    console.error("Error in GET /tool/store-clone-summary/:storeId:", error);
    return res.status(500).json({ success: false, message: "Failed to load source store summary." });
  }
});

// add new shop by admin post router master only
router.post("/shopregister", auth, upload.single("logo"), async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0) {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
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
    if (rolldetail[0].branch_n_store.includes("write")) {
      const {
        name,
        number,
        store_email,
        state,
        city,
        username,
        password,
        commission,
        taxpercent,
        country,
        district,
        zip_code,
        address,
        roll: rollid,
        status,
        contact_first_name,
        contact_last_name,
        contact_phone,
        contact_email,
      } = req.body;

      const checkname = await DataFind(
        "SELECT * FROM tbl_store WHERE name='" + name + "'",
      );
      if (checkname.length > 0) {
        req.flash("error", "This Store Name Alredy Register!!!!");
        return res.redirect(req.get("Referrer") || "/");
      }

      const checknumber = await DataFind(
        "SELECT * FROM tbl_store WHERE mobile_number='" + number + "'",
      );
      if (checknumber.length > 0) {
        req.flash("error", "This Number Alredy Register!!!!");
        return res.redirect(req.get("Referrer") || "/");
      }

      const checkusername = await DataFind(
        "SELECT * FROM tbl_store WHERE username='" + username + "'",
      );
      if (checkusername.length > 0) {
        req.flash("error", "This Username Alredy Register!!!!");
        return res.redirect(req.get("Referrer") || "/");
      }

      const checkstore_email = await DataFind(
        "SELECT * FROM tbl_store WHERE store_email='" + store_email + "'",
      );
      if (checkstore_email.length > 0) {
        req.flash("error", "This Email Alredy Register!!!!");
        return res.redirect(req.get("Referrer") || "/");
      }

      var logo = req.file.filename;
      const salt = bcrypt.genSaltSync(10);
      const hashpass = bcrypt.hashSync(password, salt);

      // const admindata = await DataFind(
      //   "INSERT INTO tbl_admin (name,number,email,username,password,img) VALUE ('" +
      //     name +
      //     "','" +
      //     number +
      //     "','" +
      //     store_email +
      //     "','" +
      //     username +
      //     "','" +
      //     hashpass +
      //     "','" +
      //     logo +
      //     "')"
      // );

      const safeName = (name || "").trim().slice(0, 45).replace(/'/g, "\\'");
      const safeNumber = (number || "").trim().slice(0, 45).replace(/'/g, "\\'");
      const safeStoreEmail = (store_email || "").trim().slice(0, 45).replace(/'/g, "\\'");
      const safeUsername = (username || "").trim().slice(0, 45).replace(/'/g, "\\'");
      const safeCountry = ((country || "").trim() || "United State").slice(0, 45).replace(/'/g, "\\'");
      const safeState = (state || "").trim().slice(0, 45).replace(/'/g, "\\'");
      const safeCity = (city || "").trim().slice(0, 45).replace(/'/g, "\\'");
      const safeZip = (zip_code || "").trim().slice(0, 45).replace(/'/g, "\\'");
      const safeAddress = (address || "").trim().slice(0, 255).replace(/'/g, "\\'");
      const safeCommission = !isNaN(parseFloat(commission)) ? parseFloat(commission) : 0;
      const safeTaxPercent = !isNaN(parseFloat(taxpercent)) ? parseFloat(taxpercent) : 0;
      const safeStatus = parseInt(status, 10) || 1;
      const safeRollId = parseInt(rollid, 10) || 13;

      const admindata = await DataInsert(
        `tbl_admin`,
        `name,number,email,username,password,img`,
        `'${safeName}','${safeNumber}','${safeStoreEmail}','${safeUsername}','${hashpass}','${logo}'`,
        req.hostname,
        req.protocol,
      );

      if (admindata == -1) {
        req.flash("error", "Action failed, please check input and try again");
        return res.redirect("back");
      }

      var newid = admindata.insertId;

      const safeContactFName = (contact_first_name || "").trim().replace(/'/g, "\\'");
      const safeContactLName = (contact_last_name || "").trim().replace(/'/g, "\\'");
      const safeContactPhone = (contact_phone || "").trim().replace(/'/g, "\\'");
      const safeContactEmail = (contact_email || "").trim().replace(/'/g, "\\'");
      const safeDistrict = (district || "").trim().slice(0, 45).replace(/'/g, "\\'");

      let safeOrderPrefix = (req.body.order_prefix || "").trim().toUpperCase().slice(0, 4).replace(/'/g, "\\'");
      if (!safeOrderPrefix) {
        const storePrefixes = await DataFind("SELECT order_prefix FROM tbl_store WHERE order_prefix IS NOT NULL AND order_prefix != ''");
        const used = new Set(storePrefixes.map(p => p.order_prefix.toUpperCase()));
        const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
        for (let ch of letters) {
          if (!used.has(ch)) {
            safeOrderPrefix = ch;
            break;
          }
        }
        if (!safeOrderPrefix) safeOrderPrefix = (name && name.charAt(0).toUpperCase()) || "A";
      }

      const rawOverrideRate3 = parseFloat(req.body.override_rate_percent);
      const safeOverrideRate3 = (!isNaN(rawOverrideRate3) && rawOverrideRate3 >= 0) ? rawOverrideRate3 : 10;
      const safeServiceZipcodes3 = normalizeServiceZipcodes(req.body.service_zipcodes, zip_code).replace(/'/g, "\\'");

      const newstore = await DataInsert(
        `tbl_store`,
        `name,order_prefix,logo,mobile_number,username,password,shop_commission,tax_percent,override_rate_percent,country,state,city,district,zipcode,service_zipcodes,store_email,address,admin_id,status,roll_ID,contact_first_name,contact_last_name,contact_phone,contact_email`,
        `'${safeName}','${safeOrderPrefix}','${logo}','${safeNumber}','${safeUsername}','${hashpass}',${safeCommission},${safeTaxPercent},${safeOverrideRate3},'${safeCountry}','${safeState}','${safeCity}','${safeDistrict}','${safeZip}','${safeServiceZipcodes3}','${safeStoreEmail}',
        '${safeAddress}',${newid},${safeStatus},${safeRollId},'${safeContactFName}','${safeContactLName}','${safeContactPhone}','${safeContactEmail}'`,
        req.hostname,
        req.protocol,
      );

      if (newstore == -1) {
        await DataDelete("tbl_admin", `id=${newid}`, req.hostname, req.protocol);
        req.flash("error", "Action failed, please check input and try again");
        return res.redirect("back");
      }

      const RollFind = await DataFind(
        `SELECT * FROM tbl_roll WHERE id='${rollid}'`,
      );

      const rcShop = buildRoleCopyFields(RollFind[0], {
        customers: "read,write,edit,delete",
        coupon: "read,write,edit,delete",
        customer_credentials: "edit",
        pickup_requests: "read,edit",
        delivery_requests: "read,edit",
        pickup_settings: "read,write,edit,delete",
        delivery_settings: "read,write,edit,delete",
        delivery_men: "read,write,edit,delete",
        racks: "read,write,edit,delete",
        route_calendar: "read,edit",
        pos_price_discount_override: "edit",
        order_payment_collect: "write",
        financial_reports: "read",
      });

      const RollAdd = await DataInsert(
        `tbl_staff_roll`,
        `customers, orders, expense, service, reports, tools, mail,master, sms, staff, pos, rollaccess, account, coupon,
                                         branch_n_store, master_setting, Pay_Out, notification_setting, notification_templates, store_setting, printer_setting, all_staff_records, customer_credentials, pickup_requests, delivery_requests, pickup_settings, delivery_settings, delivery_men, racks, route_calendar, pos_price_discount_override, order_payment_collect, financial_reports, main_roll_id, staff_id,is_staff`,
        `'${rcShop.customers}', '${rcShop.orders}', '${rcShop.expense}', '${rcShop.service}', '${rcShop.reports}', '${rcShop.tools}', '${rcShop.mail}','${rcShop.master}', '${rcShop.sms}', '${rcShop.staff}', '${rcShop.pos}', '${rcShop.rollaccess}', '${rcShop.account}', '${rcShop.coupon}','${rcShop.branch_n_store}', '${rcShop.master_setting}', '${rcShop.Pay_Out}','${rcShop.notification_setting}','${rcShop.notification_templates}','${rcShop.store_setting}','${rcShop.printer_setting}','${rcShop.all_staff_records}','${rcShop.customer_credentials}','${rcShop.pickup_requests}','${rcShop.delivery_requests}','${rcShop.pickup_settings}','${rcShop.delivery_settings}','${rcShop.delivery_men}','${rcShop.racks}','${rcShop.route_calendar}','${rcShop.pos_price_discount_override}','${rcShop.order_payment_collect}','${rcShop.financial_reports}','${RollFind[0].id}','${newid}','0'`,
        req.hostname,
        req.protocol,
      );

      if (RollAdd == -1) {
        req.flash("error", "Action failed, please check input and try again");
        return res.redirect("back");
      }

      if (status == 1) {
        // const admndata = await DataFind("UPDATE tbl_admin SET store_ID=" +
        //     newstore.insertId +
        //     ",roll_id=" +
        //     RollAdd.insertId +
        //     ",approved= 1 WHERE id=" +
        //     newid +
        //     "");

        const adminUpdate1 = await DataUpdate(
          "tbl_admin",
          `store_ID=${newstore.insertId}, roll_id=${RollAdd.insertId}, approved=1`,
          `id=${newid}`,
          req.hostname,
          req.protocol,
        );

        if (adminUpdate1 === -1) {
          req.flash("error", "Action failed, please check input and try again");
          return res.redirect("back");
        }
      } else if (status == 2) {
        // const admndata = await DataFind(
        //   "UPDATE tbl_admin SET store_ID=" +
        //     newstore.insertId +
        //     " , approved= 2 WHERE id=" +
        //     newid +
        //     " OR store_ID=" +
        //     newstore.insertId +
        //     " "
        // );

        const adminUpdate2 = await DataUpdate(
          "tbl_admin",
          `store_ID=${newstore.insertId}, approved=2`,
          `id=${newid} OR store_ID=${newstore.insertId}`,
          req.hostname,
          req.protocol,
        );

        if (adminUpdate2 === -1) {
          req.flash("error", "Action failed, please check input and try again");
          return res.redirect("back");
        }
      }

      const isCheckedFlag = (v) => v === "1" || v === "on" || v === true || v === 1 || v === "true";
      const importFromStoreId = parseInt(req.body.import_from_store_id, 10) || 0;
      let cloneSuccessSuffix = "";

      // Always copy active Default Service Items (without job mapping or pricing) to every newly created store
      const defaultSvcResult = await copyDefaultServicesToStore(Number(newstore.insertId));
      let defaultSvcSuffix = "";
      if (defaultSvcResult && defaultSvcResult.success && defaultSvcResult.copiedCount > 0) {
        defaultSvcSuffix = ` Copied ${defaultSvcResult.copiedCount} default service item${defaultSvcResult.copiedCount === 1 ? "" : "s"}.`;
      }

      if (importFromStoreId > 0 && importFromStoreId !== Number(newstore.insertId)) {
        const srcStoreRows = await DataFind(
          `SELECT id, name FROM tbl_store WHERE id = ${importFromStoreId} AND delete_flage = 0 LIMIT 1`,
        );
        if (srcStoreRows && srcStoreRows.length > 0) {
          const cloneResult = await cloneStoreSetupData({
            sourceStoreId: importFromStoreId,
            targetStoreId: Number(newstore.insertId),
            targetStoreName: name,
            options: {
              importJobTypes: isCheckedFlag(req.body.import_job_types),
              importServices: false,
              importJobPrices: false,
              importAddons: isCheckedFlag(req.body.import_addons),
              importAccounts: isCheckedFlag(req.body.import_accounts),
              importRacks: isCheckedFlag(req.body.import_racks),
              importExpenseCategories: isCheckedFlag(req.body.import_expense_categories),
              importStoreSettings: isCheckedFlag(req.body.import_store_settings),
            },
          });

          if (cloneResult && cloneResult.success) {
            cloneSuccessSuffix = formatCloneSummaryMessage(srcStoreRows[0].name, cloneResult.counts);
          } else {
            req.flash(
              "error",
              `Store created, but importing setup data failed: ${(cloneResult && cloneResult.message) || "Unknown error"}`,
            );
          }
        }
      }

      req.flash("success", `New Store created successfully!${defaultSvcSuffix}${cloneSuccessSuffix}`);
      return res.redirect("/tool/storelist");
    } else {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }
  } catch (error) {
    console.error("Error in POST /tool/shopregister:", error);
    req.flash("error", "An unexpected error occurred while creating the store.");
    return res.redirect("/tool/storelist");
  }
});

//<<<<<<<<<<<< Staff Router >>>>>>>>>>>>>>>>>
router.get("/staff", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    console.log(accessdata);
    if (loginas == 0) {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }

    const rolldetail = await DataFind(`
  SELECT
  sr.*,
  r.roll_status,
  r.rollType
  FROM tbl_staff_roll sr
  JOIN tbl_roll r ON sr.main_roll_id = r.id
  WHERE sr.id = ${roll}`);
    console.log(roll);
    console.log(loginas);

    //  console.log(rolldetail);

    let storeList = [];
    if (
      rolldetail[0].rollType === "master" &&
      rolldetail[0].staff.includes("read")
    ) {
      var ismulty = true;
      storeList = await DataFind(
        "SELECT id, name FROM tbl_store WHERE status = 1 AND delete_flage = 0 ORDER BY name ASC",
      );
      var staffdata = await DataFind(`
        SELECT tbl_admin.*, tbl_store.name as store, tbl_roll.roll, tbl_roll.rollType, tbl_staff_roll.main_roll_id
        FROM tbl_admin
        LEFT JOIN tbl_store ON tbl_admin.store_ID = tbl_store.id
        LEFT JOIN tbl_staff_roll ON tbl_admin.roll_id = tbl_staff_roll.id
        LEFT JOIN tbl_roll ON tbl_staff_roll.main_roll_id = tbl_roll.id
        WHERE tbl_admin.is_staff != '0' AND tbl_admin.delet_flage = 0
        ORDER BY tbl_admin.id DESC
      `);

      var rolldata = await DataFind(
        "SELECT tbl_roll.* FROM tbl_roll WHERE delet_flage=0 AND roll_status ='active' AND LOWER(TRIM(roll)) NOT IN ('route dispatcher', 'route driver')",
      );
    } else if (
      rolldetail[0].rollType === "store" &&
      rolldetail[0].staff.includes("read")
    ) {
      var ismulty = false;
      storeList = await DataFind(
        `SELECT id, name FROM tbl_store WHERE id = '${store}' AND status = 1 AND delete_flage = 0`,
      );

      var rolldata = await DataFind(
        "SELECT * FROM tbl_roll WHERE delet_flage=0 AND roll_status ='active' AND rollType ='store' AND LOWER(TRIM(roll)) NOT IN ('route dispatcher', 'route driver')",
      );
    } else {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }

    res.render("staff", {
      rolldata,
      staffdata: [],
      storeList,
      ismulty,
      accessdata,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.log(error);
  }
});

let adminZipcodeColumnVerified = false;
async function ensureAdminZipcodeColumn() {
  if (adminZipcodeColumnVerified) return;
  try {
    const cols = await mySqlQury("SHOW COLUMNS FROM tbl_admin LIKE 'zipcode'");
    if (!cols || cols.length === 0) {
      await mySqlQury("ALTER TABLE tbl_admin ADD COLUMN zipcode VARCHAR(20) NULL DEFAULT NULL AFTER email");
    }
    adminZipcodeColumnVerified = true;
  } catch (err) {
    console.warn("Warning: ensureAdminZipcodeColumn failed:", err.message);
  }
}

router.get("/staff/data", auth, async (req, res) => {
  try {
    await ensureAdminZipcodeColumn();
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0) {
      return res.status(403).json({
        draw: parseInt(req.query.draw) || 1,
        recordsTotal: 0,
        recordsFiltered: 0,
        data: [],
      });
    }

    const rolldetail = await DataFind(`
      SELECT sr.*, r.roll_status, r.rollType
      FROM tbl_staff_roll sr
      JOIN tbl_roll r ON sr.main_roll_id = r.id
      WHERE sr.id = ${roll}
    `);

    let scopeConditions = [
      "tbl_admin.is_staff != '0'",
      "tbl_admin.delet_flage = 0",
    ];

    let isMaster = false;
    if (
      rolldetail &&
      rolldetail.length > 0 &&
      rolldetail[0].rollType === "master" &&
      rolldetail[0].staff &&
      rolldetail[0].staff.includes("read")
    ) {
      isMaster = true;
    } else if (
      rolldetail &&
      rolldetail.length > 0 &&
      rolldetail[0].rollType === "store" &&
      rolldetail[0].staff &&
      rolldetail[0].staff.includes("read")
    ) {
      scopeConditions.push(`tbl_admin.store_ID = '${store}'`);
    } else {
      return res.status(403).json({
        draw: parseInt(req.query.draw) || 1,
        recordsTotal: 0,
        recordsFiltered: 0,
        data: [],
      });
    }

    const filterConditions = [];
    const statusParam = req.query.status_filter || req.query.approved;
    if (
      statusParam !== undefined &&
      statusParam !== null &&
      !["all", "ALL", ""].includes(String(statusParam).trim())
    ) {
      const cleanApproved = String(statusParam).trim() === "1" ? "1" : "0";
      filterConditions.push(`tbl_admin.approved = ${cleanApproved}`);
    }

    const storeParam = req.query.store_filter || req.query.store_id;
    if (
      storeParam &&
      isMaster &&
      !["all", "ALL", "", "0"].includes(String(storeParam).trim())
    ) {
      const cleanStore = String(storeParam).trim().replace(/'/g, "\\'");
      filterConditions.push(`tbl_admin.store_ID = '${cleanStore}'`);
    }

    const canEdit = Boolean(
      accessdata &&
      accessdata.roll &&
      accessdata.roll.staff &&
      accessdata.roll.staff.includes("edit"),
    );
    const canDelete = Boolean(
      accessdata &&
      accessdata.roll &&
      accessdata.roll.staff &&
      accessdata.roll.staff.includes("delete"),
    );

    const result = await paginateDataTable(req, {
      select: `tbl_admin.*,
               COALESCE(tbl_store.name, 'Not Assigned') as store,
               COALESCE(tbl_roll.roll, '') as roll,
               COALESCE(tbl_roll.rollType, 'store') as rollType,
               tbl_staff_roll.main_roll_id`,
      from: `tbl_admin
             LEFT JOIN tbl_store ON tbl_admin.store_ID = tbl_store.id
             LEFT JOIN tbl_staff_roll ON tbl_admin.roll_id = tbl_staff_roll.id
             LEFT JOIN tbl_roll ON tbl_staff_roll.main_roll_id = tbl_roll.id`,
      searchColumns: [
        "tbl_admin.name",
        "tbl_admin.number",
        "tbl_admin.email",
        "tbl_admin.zipcode",
        "tbl_admin.username",
        "tbl_store.name",
        "tbl_roll.roll",
      ],
      baseWhere: scopeConditions,
      filterWhere: filterConditions,
      defaultOrder: "tbl_admin.id DESC",
      columnMap: {
        0: "tbl_admin.id",
        1: "tbl_admin.name",
        2: "tbl_admin.number",
        3: "tbl_store.name",
        4: "tbl_admin.approved",
      },
      postProcess: async (rows) => {
        return rows.map((s) => ({
          id: s.id,
          name: s.name || "",
          number: s.number || "",
          email: s.email || "",
          zipcode: s.zipcode || "",
          username: s.username || "",
          password: s.password || "",
          store_ID: s.store_ID || "",
          store: s.store || "Not Assigned",
          roll: s.roll || "",
          rollType: s.rollType || "store",
          roll_id: s.roll_id || "",
          main_roll_id: s.main_roll_id || "",
          approved: s.approved === 1 || s.approved === '1' ? 1 : 0,
          canEdit,
          canDelete,
        }));
      },
    });

    return res.json(result);
  } catch (error) {
    console.error("Staff list data error:", error);
    return res.status(500).json({ error: error.message, data: [] });
  }
});

router.get("/deletstaff/:id", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "For demo purpose we disabled crud operations!!");
      return res.redirect(req.get("Referrer") || "/");
    }
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0) {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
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

    if (rolldetail[0].staff.includes("delete")) {
      var dataid = req.params.id;

      // const newroll = await DataFind(
      //   "UPDATE tbl_admin SET delet_flage=1, approved=0 WHERE id=" +
      //     dataid +
      //     " "
      // );

      const newroll = await DataUpdate(
        "tbl_admin",
        "delet_flage = 1, approved = 0",
        `id = ${dataid}`,
        req.hostname,
        req.protocol,
      );

      if (newroll === -1) {
        req.flash("error", "Action failed, please check input and try again");
        return res.redirect("back");
      }

      // Keep linked Driver Setup record (tbl_delivery_men) synchronized on soft-delete
      await mySqlQury(
        "UPDATE tbl_delivery_men SET delet_flage = 1, status = 0 WHERE admin_id = ?",
        [parseInt(dataid, 10) || 0]
      ).catch((dmSyncErr) => {
        console.warn("Warning: failed to sync tbl_delivery_men on staff delete:", dmSyncErr.message);
      });

      req.flash("success", "Staff Deleted  !!!");
      res.redirect("back");
    } else {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }
  } catch (error) {
    console.log(error);
  }
});

async function checkStaffPhoneConflict(rawPhone, excludeAdminId = null) {
  const trimmed = String(rawPhone === null || rawPhone === undefined ? "" : rawPhone).trim();
  const digits = normalizePhoneDigits(trimmed);

  if (!trimmed || !digits) {
    return {
      empty: true,
      invalid: false,
      duplicate: false,
      normalizedDigits: "",
      message: "Phone number is required.",
    };
  }

  if (digits.length < 7) {
    return {
      empty: false,
      invalid: true,
      duplicate: false,
      normalizedDigits: digits,
      message: "Please enter a valid phone number (at least 7 digits).",
    };
  }

  const cleanExcludeId =
    excludeAdminId !== null &&
    excludeAdminId !== undefined &&
    Number.isInteger(Number(excludeAdminId)) &&
    Number(excludeAdminId) > 0
      ? Number(excludeAdminId)
      : null;

  // Check whether any active staff or admin already exists in tbl_admin with this phone number (or username)
  const adminWhere = ["delet_flage = 0"];
  const adminParams = [];
  if (cleanExcludeId !== null) {
    adminWhere.push("id != ?");
    adminParams.push(cleanExcludeId);
  }
  adminWhere.push(
    `(TRIM(COALESCE(number, '')) = ? OR ${NORMALIZED_PHONE_SQL} = ? OR LOWER(TRIM(COALESCE(username, ''))) = LOWER(?))`
  );
  adminParams.push(trimmed, digits, digits);

  const dupAdmin = await mySqlQury(
    `SELECT id, name, username, number, is_staff FROM tbl_admin WHERE ${adminWhere.join(" AND ")} LIMIT 1`,
    adminParams
  );
  if (dupAdmin && dupAdmin.length > 0) {
    const label = String(dupAdmin[0].name || dupAdmin[0].username || `User #${dupAdmin[0].id}`).trim();
    const roleLabel = String(dupAdmin[0].is_staff) === "0" ? "Admin" : "Staff";
    return {
      empty: false,
      invalid: false,
      duplicate: true,
      normalizedDigits: digits,
      message: `${roleLabel} already exists with this phone number (${label}).`,
    };
  }

  return {
    empty: false,
    invalid: false,
    duplicate: false,
    normalizedDigits: digits,
    message: "",
  };
}

// Remote phone number uniqueness check for Add/Edit Staff modals (checks active staff & admin in tbl_admin)
router.get("/staff/check-phone", auth, async (req, res) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
  try {
    const { loginas } = req.user;
    if (Number(loginas) === 0) {
      return res.status(403).json({
        success: false,
        available: false,
        duplicate: false,
        message: "Not authorized.",
      });
    }

    const rawNumber = String(req.query.number || "").trim();
    const excludeRaw = req.query.exclude_id;
    const excludeId =
      excludeRaw !== undefined && excludeRaw !== null && String(excludeRaw).trim() !== ""
        ? parseInt(excludeRaw, 10)
        : null;

    const check = await checkStaffPhoneConflict(rawNumber, excludeId);

    if (check.empty || check.invalid) {
      return res.status(200).json({
        success: true,
        available: false,
        duplicate: false,
        empty: check.empty,
        invalid: check.invalid,
        normalizedDigits: check.normalizedDigits,
        message: check.message,
      });
    }

    return res.status(200).json({
      success: true,
      available: !check.duplicate,
      duplicate: check.duplicate,
      normalizedDigits: check.normalizedDigits,
      message: check.duplicate ? check.message : "Phone number is available.",
    });
  } catch (error) {
    console.error("Error in GET /tool/staff/check-phone:", error);
    return res.status(500).json({
      success: false,
      available: false,
      duplicate: false,
      message: "Unable to verify phone number right now. Please try again.",
    });
  }
});

router.post("/addstaff", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "For demo purpose we disabled crud operations!!");
      return res.redirect(req.get("Referrer") || "/");
    }
    let { id, roll, store, loginas } = req.user;
    if (loginas == 0) {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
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

    if (rolldetail && rolldetail[0] && rolldetail[0].staff && rolldetail[0].staff.includes("write")) {
      await ensureAdminZipcodeColumn();
      const cleanName = String(req.body.name || "").trim();
      const cleanNumber = String(req.body.number || "").trim();
      const cleanEmail = String(req.body.email || "").trim();
      const cleanZipcode = String(req.body.zipcode || "").trim().slice(0, 20);
      const rawPassword = req.body.password !== undefined && req.body.password !== null ? String(req.body.password) : "";
      const { roll_list, store_id } = req.body;
      const rawActive = req.body.active;
      const active =
        rawActive === "1" || rawActive === 1 || rawActive === true || rawActive === "on" || rawActive === "active"
          ? 1
          : 0;

      if (!cleanName) {
        req.flash("error", "Staff full name is required.");
        return res.redirect(req.get("Referrer") || "/tool/staff");
      }

      const phoneCheck = await checkStaffPhoneConflict(cleanNumber, null);
      if (phoneCheck.empty || phoneCheck.invalid || phoneCheck.duplicate) {
        req.flash("error", phoneCheck.message || "Invalid or duplicate phone number.");
        return res.redirect(req.get("Referrer") || "/tool/staff");
      }

      if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        req.flash("error", "Please enter a valid email address.");
        return res.redirect(req.get("Referrer") || "/tool/staff");
      }

      if (!cleanZipcode) {
        req.flash("error", "Zip code is required.");
        return res.redirect(req.get("Referrer") || "/tool/staff");
      }

      const assignedStore =
        store_id !== undefined && store_id !== null && String(store_id).trim() !== ""
          ? String(store_id).trim()
          : String(store || "").trim();
      if (!assignedStore) {
        req.flash("error", "Please select an assigned store.");
        return res.redirect(req.get("Referrer") || "/tool/staff");
      }

      // Username is strictly derived from the staff's phone number digits; password defaults to phone digits if blank
      const finalUsername = phoneCheck.normalizedDigits;
      const finalPassword = rawPassword.trim().length > 0 ? rawPassword : finalUsername;
      if (finalPassword.length < 6) {
        req.flash("error", "Login password must be at least 6 characters.");
        return res.redirect(req.get("Referrer") || "/tool/staff");
      }

      let roleTemplateId = parseInt(roll_list, 10) || 0;
      if (!roleTemplateId) {
        const defaultRoll = await mySqlQury(
          "SELECT id FROM tbl_roll WHERE delet_flage = 0 AND roll_status = 'active' AND LOWER(TRIM(roll)) NOT IN ('route dispatcher', 'route driver') ORDER BY id ASC LIMIT 1"
        );
        roleTemplateId = defaultRoll && defaultRoll[0] ? Number(defaultRoll[0].id) : 0;
      }

      const RollFind = await mySqlQury("SELECT * FROM tbl_roll WHERE id = ? LIMIT 1", [roleTemplateId]);
      if (!RollFind || RollFind.length === 0) {
        req.flash("error", "Selected role preset was not found.");
        return res.redirect(req.get("Referrer") || "/tool/staff");
      }
      if (["route dispatcher", "route driver"].includes(String(RollFind[0].roll || "").trim().toLowerCase())) {
        req.flash("error", "Route Dispatchers / Drivers must be added from the Driver Setup page.");
        return res.redirect(req.get("Referrer") || "/tool/staff");
      }

      const salt = bcrypt.genSaltSync(10);
      const hashpass = bcrypt.hashSync(finalPassword, salt);

      const newroll = await mySqlQury(
        `INSERT INTO tbl_admin (name, number, email, zipcode, username, password, store_ID, roll_id, approved, is_staff)
         VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, '1')`,
        [cleanName, cleanNumber, cleanEmail, cleanZipcode, finalUsername, hashpass, assignedStore, String(active)]
      );

      if (!newroll || !newroll.insertId) {
        req.flash("error", "Action failed, please check input and try again");
        return res.redirect(req.get("Referrer") || "/tool/staff");
      }

      const rcStaff = buildRoleCopyFields(RollFind[0]);
      const RollAdd = await DataInsert(
        `tbl_staff_roll`,
        `customers, orders, expense, service, reports, tools, mail,
           master, sms, staff, pos, rollaccess, account, coupon,
           branch_n_store, master_setting, Pay_Out, notification_setting, notification_templates, store_setting, printer_setting, all_staff_records, customer_credentials,
           pickup_requests, delivery_requests, pickup_settings, delivery_settings, delivery_men, racks, route_calendar, pos_price_discount_override, order_payment_collect, financial_reports, main_roll_id, staff_id,is_staff`,
        `'${rcStaff.customers}', '${rcStaff.orders}', '${rcStaff.expense}', '${rcStaff.service}', '${rcStaff.reports}', '${rcStaff.tools}', '${rcStaff.mail}',
           '${rcStaff.master}', '${rcStaff.sms}', '${rcStaff.staff}', '${rcStaff.pos}', '${rcStaff.rollaccess}', '${rcStaff.account}', '${rcStaff.coupon}','${rcStaff.branch_n_store}', '${rcStaff.master_setting}', '${rcStaff.Pay_Out}','${rcStaff.notification_setting}','${rcStaff.notification_templates}','${rcStaff.store_setting}','${rcStaff.printer_setting}','${rcStaff.all_staff_records}','${rcStaff.customer_credentials}',
           '${rcStaff.pickup_requests}','${rcStaff.delivery_requests}','${rcStaff.pickup_settings}','${rcStaff.delivery_settings}','${rcStaff.delivery_men}','${rcStaff.racks}','${rcStaff.route_calendar}','${rcStaff.pos_price_discount_override}','${rcStaff.order_payment_collect}','${rcStaff.financial_reports}','${RollFind[0].id}','${newroll.insertId}','1'`,
        req.hostname,
        req.protocol,
      );

      if (RollAdd == -1) {
        req.flash("error", "Action failed, please check input and try again");
        return res.redirect(req.get("Referrer") || "/tool/staff");
      }

      await mySqlQury("UPDATE tbl_admin SET roll_id = ? WHERE id = ?", [String(RollAdd.insertId), newroll.insertId]);

      req.flash("success", "New Staff Added !!!");
      return res.redirect(req.get("Referrer") || "/tool/staff");
    } else {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }
  } catch (error) {
    console.error("Error in POST /tool/addstaff:", error);
    req.flash("error", "Server error adding staff member. Please try again.");
    return res.redirect(req.get("Referrer") || "/tool/staff");
  }
});

router.post("/updatestaff/:id", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "For demo purpose we disabled crud operations!!");
      return res.redirect(req.get("Referrer") || "/");
    }
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0) {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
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

    if (rolldetail && rolldetail[0] && rolldetail[0].staff && rolldetail[0].staff.includes("edit")) {
      await ensureAdminZipcodeColumn();
      const dataid = parseInt(req.params.id, 10) || 0;
      if (dataid <= 0) {
        req.flash("error", "Invalid staff ID.");
        return res.redirect(req.get("Referrer") || "/tool/staff");
      }

      const OldData = await mySqlQury("SELECT * FROM tbl_admin WHERE id = ? AND delet_flage = 0 LIMIT 1", [dataid]);
      if (!OldData || OldData.length === 0) {
        req.flash("error", "Staff member not found.");
        return res.redirect(req.get("Referrer") || "/tool/staff");
      }

      const cleanName = String(req.body.name_update || "").trim();
      const cleanNumber = String(req.body.number_update || "").trim();
      const cleanEmail = String(req.body.email_update || "").trim();
      const cleanZipcode = String(req.body.zipcode_update || "").trim().slice(0, 20);
      const password_update =
        req.body.password_update !== undefined && req.body.password_update !== null
          ? String(req.body.password_update)
          : "";
      const { roll_list_update, store_update } = req.body;
      let active_update = req.body.active_update;

      active_update = (
        active_update === "1" ||
        active_update === 1 ||
        active_update === true ||
        active_update === "on" ||
        active_update === "active"
      ) ? 1 : 0;

      if (!cleanName) {
        req.flash("error", "Staff full name is required.");
        return res.redirect(req.get("Referrer") || "/tool/staff");
      }

      const phoneCheck = await checkStaffPhoneConflict(cleanNumber, dataid);
      if (phoneCheck.empty || phoneCheck.invalid || phoneCheck.duplicate) {
        req.flash("error", phoneCheck.message || "Invalid or duplicate phone number.");
        return res.redirect(req.get("Referrer") || "/tool/staff");
      }

      if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        req.flash("error", "Please enter a valid email address.");
        return res.redirect(req.get("Referrer") || "/tool/staff");
      }

      if (!cleanZipcode) {
        req.flash("error", "Zip code is required.");
        return res.redirect(req.get("Referrer") || "/tool/staff");
      }

      let haspass = OldData[0].password;
      if (password_update.length > 0) {
        if (password_update.length < 6) {
          req.flash("error", "New password must be at least 6 characters.");
          return res.redirect(req.get("Referrer") || "/tool/staff");
        }
        const salt = bcrypt.genSaltSync(10);
        haspass = bcrypt.hashSync(password_update, salt);
      }

      const assignedStore =
        store_update !== undefined &&
        store_update !== null &&
        String(store_update).trim() !== ""
          ? String(store_update).trim()
          : String(OldData[0].store_ID || "").trim();

      const rollIdVal =
        roll_list_update && String(roll_list_update).trim() !== ""
          ? String(roll_list_update).trim()
          : String(OldData[0].roll_id || "");

      // Username is strictly immutable on edit — never overwrite OldData[0].username
      await mySqlQury(
        `UPDATE tbl_admin
         SET name = ?, number = ?, email = ?, zipcode = ?, password = ?, roll_id = ?, store_ID = ?, approved = ?
         WHERE id = ? AND delet_flage = 0`,
        [cleanName, cleanNumber, cleanEmail, cleanZipcode, haspass, rollIdVal, assignedStore, String(active_update), dataid]
      );

      // Keep linked Driver Setup record (tbl_delivery_men) synchronized (preserving immutable username)
      try {
        const dmSets = [
          "full_name = ?",
          "mobile_number = ?",
          "email = ?",
          "zipcode = ?",
          "password = ?",
          "status = ?",
        ];
        const dmParams = [
          cleanName,
          cleanNumber,
          cleanEmail || null,
          cleanZipcode,
          haspass,
          Number(active_update) === 1 ? 1 : 0,
        ];
        const parsedStoreId = parseInt(assignedStore, 10);
        if (!isNaN(parsedStoreId) && parsedStoreId > 0) {
          dmSets.push("store_id = ?");
          dmParams.push(parsedStoreId);
        }
        dmParams.push(dataid);
        await mySqlQury(
          `UPDATE tbl_delivery_men SET ${dmSets.join(", ")} WHERE admin_id = ? AND delet_flage = 0`,
          dmParams
        );
      } catch (dmSyncErr) {
        console.warn("Warning: failed to sync tbl_delivery_men on staff update:", dmSyncErr.message);
      }
      const newPresetId = req.body.main_roll_id_update ? parseInt(req.body.main_roll_id_update, 10) : 0;
      if (newPresetId > 0) {
        const currentStaffRoll = await DataFind(
          `SELECT id, main_roll_id FROM tbl_staff_roll WHERE id='${rollIdVal}' OR staff_id='${dataid}' ORDER BY id DESC LIMIT 1`,
        );
        const existingMainRollId = currentStaffRoll && currentStaffRoll[0] ? Number(currentStaffRoll[0].main_roll_id) : 0;
        const applyPresetChecked = req.body.apply_role_preset === "1" || existingMainRollId !== newPresetId;
        if (applyPresetChecked) {
          const presetRows = await DataFind(`SELECT * FROM tbl_roll WHERE id='${newPresetId}' AND delet_flage=0 LIMIT 1`);
          if (presetRows && presetRows.length > 0 && !["route dispatcher", "route driver"].includes(String(presetRows[0].roll || "").trim().toLowerCase())) {
            const rc = buildRoleCopyFields(presetRows[0]);
            const updateSql = Object.keys(rc).map((k) => `${k}='${rc[k]}'`).join(", ") + `, main_roll_id='${presetRows[0].id}'`;
            if (currentStaffRoll && currentStaffRoll.length > 0) {
              await DataUpdate("tbl_staff_roll", updateSql, `id='${currentStaffRoll[0].id}'`, req.hostname, req.protocol);
            } else {
              const insertedSr = await DataInsert(
                "tbl_staff_roll",
                `${Object.keys(rc).join(", ")}, main_roll_id, staff_id, is_staff`,
                `${Object.keys(rc).map((k) => `'${rc[k]}'`).join(", ")}, '${presetRows[0].id}', '${dataid}', '1'`,
                req.hostname,
                req.protocol,
              );
              if (insertedSr && insertedSr.insertId) {
                await DataUpdate("tbl_admin", `roll_id='${insertedSr.insertId}'`, `id='${dataid}'`, req.hostname, req.protocol);
              }
            }
          }
        }
      }

      req.flash("success", "Staff Updated !!!");
      return res.redirect(req.get("Referrer") || "/tool/staff");
    } else {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }
  } catch (error) {
    console.error("Error in POST /tool/updatestaff/:id:", error);
    req.flash("error", "Server error updating staff member. Please try again.");
    return res.redirect(req.get("Referrer") || "/tool/staff");
  }
});

router.get("/rolllist/:id", auth, async (req, res) => {
  try {
    const staffid = req.params.id;
    const storeid = await DataFind(
      "SELECT roll_id FROM tbl_admin WHERE id=" + staffid + "",
    );

    console.log(storeid);

    const rolllist = await DataFind(
      `SELECT tbl_roll.id, tbl_roll.roll ,tbl_roll.rollType FROM tbl_roll  WHERE delet_flage=0 AND roll_status='active' AND roll_id=${storeid[0].roll_id}`,
    );

    res.status(200).json({ rolllist, storeid });
  } catch (error) {
    console.log(error);
  }
});

//<<<<<<<<<<<<<< master settings >>>>>>>>>>>>>>>>>>>>>
router.get("/setting", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0) {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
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
    if (rolldetail[0].rollType === "master") {
      const masterstore = await DataFind(
        "SELECT * FROM tbl_master_shop where id=1",
      );
      const roll = await DataFind(
        "SELECT id, roll,rollType FROM tbl_roll WHERE rollType='master'",
      );

      const storeList = await DataFind(
        "SELECT * FROM tbl_store WHERE delete_flage='0' AND  status='1'",
      );
      console.log(masterstore);

      res.render("master_settings", {
        timezones,
        masterstore: masterstore[0],
        roll,
        storeList,
        accessdata,
        language: req.language_data,
        language_name: req.language_name,
      });
    } else {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }
  } catch (error) {
    console.log(error);
  }
});

router.post(
  "/setting/upload-brand-image",
  auth,
  (req, res, next) => {
    upload.single("image")(req, res, (err) => {
      if (err) {
        const msg =
          err.code === "LIMIT_FILE_SIZE"
            ? "Cropped image exceeds the 2MB upload limit."
            : err.message || "Invalid image file format.";
        return res.status(400).json({ success: false, message: msg });
      }
      return next();
    });
  },
  async (req, res) => {
    try {
      if (process.env.DISABLE_DB_WRITE === "true") {
        return res.status(403).json({
          success: false,
          message: "For demo purpose we disabled crud operations!!",
        });
      }

      const { roll, loginas } = req.user || {};
      if (Number(loginas) === 0) {
        return res.status(403).json({
          success: false,
          message: "You are not authorized for this action.",
        });
      }

      const rolldetail = await DataFind(`
        SELECT sr.*, r.roll_status, r.rollType
        FROM tbl_staff_roll sr
        JOIN tbl_roll r ON sr.main_roll_id = r.id
        WHERE sr.id = ${Number(roll) || 0}
      `);

      if (!rolldetail || !rolldetail[0] || rolldetail[0].rollType !== "master") {
        return res.status(403).json({
          success: false,
          message: "Only Super Admin can update global brand logos.",
        });
      }

      const fieldKey = String(req.body.field || "").trim().toLowerCase();
      const fieldMap = {
        logo: { column: "app_logo", label: "Primary Logo" },
        sidebar_logo: { column: "sidebar_logo", label: "Sidebar Logo" },
        favicon: { column: "app_favicon", label: "Favicon" },
      };

      const targetMeta = fieldMap[fieldKey];
      if (!targetMeta) {
        return res.status(400).json({
          success: false,
          message: "Invalid logo field specified.",
        });
      }

      if (!req.file || !req.file.filename) {
        return res.status(400).json({
          success: false,
          message: "No cropped image received. Please select and crop an image first.",
        });
      }

      if (fieldKey === "sidebar_logo") {
        await ensureMasterSidebarLogoColumn();
      }

      const filename = String(req.file.filename).trim();
      await mySqlQury(
        `UPDATE tbl_master_shop SET ${targetMeta.column} = ?`,
        [filename],
      );

      invalidateMultiLanguageCache();

      return res.status(200).json({
        success: true,
        field: fieldKey,
        filename,
        imageUrl: `/uploads/${filename}`,
        message: `${targetMeta.label} updated successfully!`,
      });
    } catch (error) {
      console.error("Error in POST /tool/setting/upload-brand-image:", error);
      return res.status(500).json({
        success: false,
        message: "An unexpected error occurred while uploading the brand image.",
      });
    }
  },
);

router.post(
  "/setmasterdata",
  auth,
  upload.fields([
    { name: "logo", maxCount: 1 },
    { name: "sidebar_logo", maxCount: 1 },
    { name: "favicon", maxCount: 1 },
  ]),
  async (req, res) => {
    try {
      await ensureStoreWhatsappColumn();
      await ensureMasterSidebarLogoColumn();
      if (process.env.DISABLE_DB_WRITE === "true") {
        req.flash("error", "For demo purpose we disabled crud operations!!");
        return res.redirect(req.get("Referrer") || "/");
      }
      const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);

      if (loginas == 0) {
        req.flash("error", "Your Are Not Authorized For this");
        return res.redirect(req.get("Referrer") || "/");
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

      if (rolldetail[0].rollType === "master") {
        var {
          multy,
          custmor_selection,
          fromStore,
          store_approved,
          customer_approved,
          currency,
          Symbol_Placement,
          thousands_separator,
          timezone,
          storeroll,
          appname,
          onesignal_app_id,
          onesignal_api_key,
          twilio_sid,
          twilio_auth_token,
          twilio_phone_no,
          footer,
          invoice_printer_format,
          invoice_printer_name,
          tag_printer_format,
          tag_printer_name,
          printing_server_url,
          silent_print_enabled,
          printer_auto_cut,
          printer_open_cash_drawer,
          printer_copies,
          multi_language_enabled,
          ocr_server_url,
        } = req.body;

        console.log("req.body.fromStore", req.body.fromStore);

        multy ? (multy = multy) : (multy = 0);
        custmor_selection
          ? (custmor_selection = custmor_selection)
          : (custmor_selection = 0);
        store_approved
          ? (store_approved = store_approved)
          : (store_approved = 0);
        customer_approved
          ? (customer_approved = customer_approved)
          : (customer_approved = 0);
        Symbol_Placement
          ? (Symbol_Placement = Symbol_Placement)
          : (Symbol_Placement = 0);

        let invFormat =
          invoice_printer_format !== undefined
            ? parseInt(invoice_printer_format)
            : 1;
        let invName = (invoice_printer_name || "").trim().replace(/'/g, "\\'");
        let tagFormat =
          tag_printer_format !== undefined ? parseInt(tag_printer_format) : 0;
        let tagName = (tag_printer_name || "").trim().replace(/'/g, "\\'");

        let printServerUrl = (printing_server_url || "http://127.0.0.1:4321")
          .trim()
          .replace(/'/g, "\\'");
        let silentPrint =
          silent_print_enabled == "1" ||
          silent_print_enabled === 1 ||
          silent_print_enabled === "on"
            ? 1
            : 0;
        let autoCut =
          printer_auto_cut == "1" ||
          printer_auto_cut === 1 ||
          printer_auto_cut === "on"
            ? 1
            : 0;
        let cashDrawer =
          printer_open_cash_drawer == "1" ||
          printer_open_cash_drawer === 1 ||
          printer_open_cash_drawer === "on"
            ? 1
            : 0;
        let copiesCount =
          printer_copies !== undefined ? parseInt(printer_copies) || 1 : 1;
        let multiLangEnabled =
          multi_language_enabled == "1" ||
          multi_language_enabled === 1 ||
          multi_language_enabled === "on"
            ? 1
            : 0;
        let ocrServerUrl = (ocr_server_url || "http://127.0.0.1:5000/api/scan").trim().replace(/'/g, "\\'");

        if (req.files && req.files.favicon && req.files.favicon[0]) {
          console.log("favicon", req.files.favicon);

          const safeFavicon = String(req.files.favicon[0].filename || "").replace(/'/g, "\\'");
          const faviconUpdate = await DataUpdate(
            "tbl_master_shop",
            `app_favicon='${safeFavicon}'`,
            `1=1`,
            req.hostname,
            req.protocol,
          );

          if (faviconUpdate === -1) {
            req.flash(
              "error",
              "Action failed, please check input and try again",
            );
            return res.redirect("back");
          }
        }

        if (req.files && req.files.logo && req.files.logo[0]) {
          console.log("logo", req.files.logo);

          const safeLogo = String(req.files.logo[0].filename || "").replace(/'/g, "\\'");
          const logoUpdate = await DataUpdate(
            "tbl_master_shop",
            `app_logo='${safeLogo}'`,
            `1=1`,
            req.hostname,
            req.protocol,
          );

          if (logoUpdate === -1) {
            req.flash(
              "error",
              "Action failed, please check input and try again",
            );
            return res.redirect("back");
          }
        }

        if (req.files && req.files.sidebar_logo && req.files.sidebar_logo[0]) {
          console.log("sidebar_logo", req.files.sidebar_logo);

          const safeSidebarLogo = String(req.files.sidebar_logo[0].filename || "").replace(/'/g, "\\'");
          const sidebarLogoUpdate = await DataUpdate(
            "tbl_master_shop",
            `sidebar_logo='${safeSidebarLogo}'`,
            `1=1`,
            req.hostname,
            req.protocol,
          );

          if (sidebarLogoUpdate === -1) {
            req.flash(
              "error",
              "Action failed, please check input and try again",
            );
            return res.redirect("back");
          }
        } else if (String(req.body.remove_sidebar_logo || "") === "1") {
          const clearSidebarLogo = await DataUpdate(
            "tbl_master_shop",
            `sidebar_logo=NULL`,
            `1=1`,
            req.hostname,
            req.protocol,
          );

          if (clearSidebarLogo === -1) {
            req.flash(
              "error",
              "Action failed, please check input and try again",
            );
            return res.redirect("back");
          }
        }
        let isvalidmulty = await DataFind(`SELECT * FROM tbl_master_shop `);

        // await DataFind(`UPDATE tbl_master_shop SET type=${multy},customer_selection='${custmor_selection}',fromStore='${fromStore}',currency_symbol='${currency}', currency_placement=${Symbol_Placement},thousands_separator=${thousands_separator},
        // customer_autoapprove=${customer_approved},store_autoapprove=${store_approved},timezone='${timezone}',footer='${footer}',storeroll=${storeroll},app_name='${appname}',
        // onesignal_app_id='${onesignal_app_id}', onesignal_api_key='${onesignal_api_key}',twilio_sid='${twilio_sid}',twilio_auth_token='${twilio_auth_token}',twilio_phone_no='${twilio_phone_no}'`);

        let existingMaster = await DataFind(`SELECT * FROM tbl_master_shop LIMIT 1`);
        let curLeadDays = (existingMaster.length > 0 && existingMaster[0].ready_lead_days !== undefined) ? existingMaster[0].ready_lead_days : 2;
        let curCutoff = (existingMaster.length > 0 && existingMaster[0].ready_cutoff_time) ? existingMaster[0].ready_cutoff_time : '13:00';
        let curReadyTime = (existingMaster.length > 0 && existingMaster[0].ready_time) ? existingMaster[0].ready_time : '16:00';
        let curWorkingDays = (existingMaster.length > 0 && existingMaster[0].ready_working_days) ? existingMaster[0].ready_working_days : '1,2,3,4,5,6';
        let curOneSignalId = (existingMaster.length > 0 && existingMaster[0].onesignal_app_id) ? existingMaster[0].onesignal_app_id : '';
        let curOneSignalKey = (existingMaster.length > 0 && existingMaster[0].onesignal_api_key) ? existingMaster[0].onesignal_api_key : '';
        let curTwilioSid = (existingMaster.length > 0 && existingMaster[0].twilio_sid) ? existingMaster[0].twilio_sid : '';
        let curTwilioToken = (existingMaster.length > 0 && existingMaster[0].twilio_auth_token) ? existingMaster[0].twilio_auth_token : '';
        let curTwilioPhone = (existingMaster.length > 0 && existingMaster[0].twilio_phone_no) ? existingMaster[0].twilio_phone_no : '';
        let defaultPaymentType = (req.body.default_payment_type || "Cash").trim().replace(/'/g, "\\'");
        let masterPosImageSize = (req.body.pos_image_size && ["small", "medium", "large"].includes(String(req.body.pos_image_size).trim().toLowerCase()))
          ? String(req.body.pos_image_size).trim().toLowerCase()
          : "medium";
        let masterShowPosAddonTotal = (req.body.show_pos_addon_total == "1" || req.body.show_pos_addon_total === "on" || req.body.show_pos_addon_total === 1) ? 1 : 0;

        const settingsUpdate = await DataUpdate(
          "tbl_master_shop",
          `type=${multy},
   customer_selection='${custmor_selection}',
   fromStore='${fromStore}',
   currency_symbol='${currency}',
   currency_placement=${Symbol_Placement},
   thousands_separator=${thousands_separator},
   customer_autoapprove=${customer_approved},
   store_autoapprove=${store_approved},
   timezone='${timezone}',
   footer='${footer}',
   storeroll=${storeroll},
   app_name='${appname}',
   default_payment_type='${defaultPaymentType}',
   pos_image_size='${masterPosImageSize}',
   show_pos_addon_total=${masterShowPosAddonTotal},
   onesignal_app_id='${curOneSignalId}',
   onesignal_api_key='${curOneSignalKey}',
   twilio_sid='${curTwilioSid}',
   twilio_auth_token='${curTwilioToken}',
   twilio_phone_no='${curTwilioPhone}',
   ready_lead_days=${curLeadDays},
   ready_cutoff_time='${curCutoff}',
   ready_time='${curReadyTime}',
   ready_working_days='${curWorkingDays}',
   multi_language_enabled=${multiLangEnabled},
   ocr_server_url='${ocrServerUrl}'`,
          `1=1`,
          req.hostname,
          req.protocol,
        );

        if (settingsUpdate === -1) {
          req.flash("error", "Action failed, please check input and try again");
          return res.redirect("back");
        }

        console.log("isvalidmulty", isvalidmulty[0].type);
        console.log("isvalidmulty", isvalidmulty[0]);
        console.log("fromStore", fromStore);

        console.log("multy", multy);

        if (isvalidmulty[0].type != multy) {
          if (multy) {
            // var admintable = await DataFind(
            //   "UPDATE tbl_admin SET approved = 1 WHERE store_ID != '' AND approved=8"
            // );
            // var customertable = await DataFind(
            //   "UPDATE tbl_customer SET store_ID=reffstore, reffstore=''"
            // );
            // var admintable = await DataFind(
            //   "UPDATE tbl_admin SET is_staff=1 WHERE id=1"
            // );
            // var admintable = await DataFind(
            //   "UPDATE tbl_admin SET is_staff=0 WHERE id=2"
            // );
            // var admintable = await DataFind(
            //   `UPDATE tbl_admin SET store_ID='' WHERE id='${id}'`
            // );
            //  var admintable = await DataFind(
            //   `UPDATE tbl_admin SET store_ID='${fromStore}' WHERE store_ID=' ' AND is_staff='1'`
            // );

            const updateApprovedAdmins = await DataUpdate(
              "tbl_admin",
              "approved = 1",
              "store_ID != '' AND approved = 8",
              req.hostname,
              req.protocol,
            );

            if (updateApprovedAdmins === -1) {
              req.flash(
                "error",
                "Action failed, please check input and try again",
              );
              return res.redirect("back");
            }

            const updateApprovedAdminsstaff = await DataUpdate(
              "tbl_admin",
              "approved = 1",
              "store_ID = ' ' AND approved = 8",
              req.hostname,
              req.protocol,
            );

            if (updateApprovedAdminsstaff === -1) {
              req.flash(
                "error",
                "Action failed, please check input and try again",
              );
              return res.redirect("back");
            }

            const updateCustomerRef = await DataUpdate(
              "tbl_customer",
              "store_ID = reffstore, reffstore = ''",
              "1=1",
              req.hostname,
              req.protocol,
            );

            if (updateCustomerRef === -1) {
              req.flash(
                "error",
                "Action failed, please check input and try again",
              );
              return res.redirect("back");
            }

            const setAdminStaff1 = await DataUpdate(
              "tbl_admin",
              "is_staff = 1",
              "id = 1",
              req.hostname,
              req.protocol,
            );

            if (setAdminStaff1 === -1) {
              req.flash(
                "error",
                "Action failed, please check input and try again",
              );
              return res.redirect("back");
            }

            const setAdminStaff0 = await DataUpdate(
              "tbl_admin",
              "is_staff = 0",
              "id = 2",
              req.hostname,
              req.protocol,
            );

            if (setAdminStaff0 === -1) {
              req.flash(
                "error",
                "Action failed, please check input and try again",
              );
              return res.redirect("back");
            }

            const clearAdminStoreId = await DataUpdate(
              "tbl_admin",
              "store_ID = ''",
              `id = '${id}'`,
              req.hostname,
              req.protocol,
            );

            if (clearAdminStoreId === -1) {
              req.flash(
                "error",
                "Action failed, please check input and try again",
              );
              return res.redirect("back");
            }

            const assignStoreToAdmin = await DataUpdate(
              "tbl_admin",
              `store_ID = '${fromStore}'`,
              `store_ID = ' ' AND is_staff = '1'`,
              req.hostname,
              req.protocol,
            );

            if (assignStoreToAdmin === -1) {
              req.flash(
                "error",
                "Action failed, please check input and try again",
              );
              return res.redirect("back");
            }
          } else {
            // var admintable = await DataFind(
            //   "UPDATE tbl_admin SET approved = 8 WHERE store_ID = '' AND approved=1"
            // );
            // var customertable = await DataFind(
            //   `UPDATE tbl_customer SET reffstore=store_ID, store_ID='${fromStore}'`
            // );
            // var admintable = await DataFind(
            //   "UPDATE tbl_admin SET is_staff=0 WHERE id=1"
            // );
            // var admintable = await DataFind(
            //   "UPDATE tbl_admin SET is_staff=1 WHERE id=2"
            // );
            // var admintable = await DataFind(
            //   `UPDATE tbl_admin SET store_ID='${fromStore}' WHERE id='${id}'`
            // );

            const updateApprovedAdmins = await DataUpdate(
              "tbl_admin",
              "approved = 8",
              `store_ID = '' AND approved = 1`,
              req.hostname,
              req.protocol,
            );
            if (updateApprovedAdmins === -1) {
              req.flash(
                "error",
                "Action failed, please check input and try again",
              );
              return res.redirect("back");
            }

            const updateCustomerStore = await DataUpdate(
              "tbl_customer",
              `reffstore = store_ID, store_ID = '${fromStore}'`,
              "1=1",
              req.hostname,
              req.protocol,
            );
            if (updateCustomerStore === -1) {
              req.flash(
                "error",
                "Action failed, please check input and try again",
              );
              return res.redirect("back");
            }

            const setAdmin1Staff0 = await DataUpdate(
              "tbl_admin",
              "is_staff = 0",
              "id = 1",
              req.hostname,
              req.protocol,
            );
            if (setAdmin1Staff0 === -1) {
              req.flash(
                "error",
                "Action failed, please check input and try again",
              );
              return res.redirect("back");
            }

            const setAdmin2Staff1 = await DataUpdate(
              "tbl_admin",
              "is_staff = 1",
              "id = 2",
              req.hostname,
              req.protocol,
            );
            if (setAdmin2Staff1 === -1) {
              req.flash(
                "error",
                "Action failed, please check input and try again",
              );
              return res.redirect("back");
            }

            const setStoreIdForAdmin = await DataUpdate(
              "tbl_admin",
              `store_ID = '${fromStore}'`,
              `id = '${id}'`,
              req.hostname,
              req.protocol,
            );
            if (setStoreIdForAdmin === -1) {
              req.flash(
                "error",
                "Action failed, please check input and try again",
              );
              return res.redirect("back");
            }
          }
        } else if (
          isvalidmulty[0].type == "0" &&
          isvalidmulty[0].fromStore != fromStore
        ) {
          const updateCustomerStore = await DataUpdate(
            "tbl_customer",
            `store_ID = '${fromStore}'`,
            "1=1",
            req.hostname,
            req.protocol,
          );
          console.log("updateCustomerStore", updateCustomerStore);

          if (updateCustomerStore === -1) {
            req.flash(
              "error",
              "Action failed, please check input and try again",
            );
            return res.redirect("back");
          }

          const updateadminStore = await DataUpdate(
            "tbl_admin",
            `store_ID = '${fromStore}'`,
            `id = '${id}'`,
            req.hostname,
            req.protocol,
          );
          console.log("updateadminStore", updateadminStore);

          if (updateadminStore === -1) {
            req.flash(
              "error",
              "Action failed, please check input and try again",
            );
            return res.redirect("back");
          }
        }

        invalidateMultiLanguageCache();
        req.flash("success", "Master Setting Save Success Fully");
        res.redirect("back");
      } else {
        req.flash("error", "Your Are Not Authorized For this");
        return res.redirect(req.get("Referrer") || "/");
      }
    } catch (error) {
      console.log(error);
      req.flash("error", "An unexpected error occurred while saving settings.");
      return res.redirect("back");
    }
  },
);

// <<<<<<<<<<<<<<<<<<< Store POS Printer Settings >>>>>>>>>>>>>>>>>>
router.get("/printersetting", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0) {
      req.flash("error", "You Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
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

    const isMaster = rolldetail.length > 0 && rolldetail[0].rollType === "master";
    const hasReadPermission =
      isMaster ||
      (accessdata.roll?.printer_setting?.includes("read")) ||
      (rolldetail.length > 0 && rolldetail[0].printer_setting && rolldetail[0].printer_setting.includes("read")) ||
      (!isMaster && rolldetail.length > 0 && rolldetail[0].master && rolldetail[0].master.includes("read"));

    if (!hasReadPermission) {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }

    let targetStoreId = req.query.store_id || store;
    if (!targetStoreId || targetStoreId === " " || targetStoreId === "" || targetStoreId == 0) {
      const adminData = await DataFind(
        `SELECT store_ID FROM tbl_admin WHERE id = ${id}`
      );
      if (adminData.length > 0 && adminData[0].store_ID) {
        targetStoreId = adminData[0].store_ID;
      }
    }

    // If master and still no targetStoreId, fetch first active store
    const stores = await DataFind("SELECT id, name, city FROM tbl_store WHERE delete_flage=0 AND status=1 ORDER BY id ASC");
    if ((!targetStoreId || targetStoreId == 0) && stores.length > 0) {
      targetStoreId = stores[0].id;
    }

    // Fetch master store defaults as fallback
    const masterData = await DataFind("SELECT * FROM tbl_master_shop WHERE id=1");
    const ms = masterData[0] || {};

    let storeData = null;
    if (targetStoreId) {
      const sRows = await DataFind(`SELECT * FROM tbl_store WHERE id = ${targetStoreId} LIMIT 1`);
      if (sRows.length > 0) storeData = sRows[0];
    }

    // Consolidate effective printer settings with fallback to mastershop
    const printerSettings = {
      invoice_printer_format: (storeData && storeData.invoice_printer_format !== null && storeData.invoice_printer_format !== undefined)
        ? storeData.invoice_printer_format : (ms.invoice_printer_format !== undefined ? ms.invoice_printer_format : 1),
      invoice_printer_name: (storeData && storeData.invoice_printer_name !== null && storeData.invoice_printer_name !== undefined && storeData.invoice_printer_name !== '')
        ? storeData.invoice_printer_name : (ms.invoice_printer_name || ''),
      tag_printer_format: (storeData && storeData.tag_printer_format !== null && storeData.tag_printer_format !== undefined)
        ? storeData.tag_printer_format : (ms.tag_printer_format !== undefined ? ms.tag_printer_format : 1),
      tag_printer_name: (storeData && storeData.tag_printer_name !== null && storeData.tag_printer_name !== undefined && storeData.tag_printer_name !== '')
        ? storeData.tag_printer_name : (ms.tag_printer_name || ''),
      printing_server_url: (storeData && storeData.printing_server_url)
        ? storeData.printing_server_url : (ms.printing_server_url || 'http://127.0.0.1:4321'),
      silent_print_enabled: (storeData && storeData.silent_print_enabled !== null && storeData.silent_print_enabled !== undefined)
        ? storeData.silent_print_enabled : (ms.silent_print_enabled !== undefined ? ms.silent_print_enabled : 1),
      printer_auto_cut: (storeData && storeData.printer_auto_cut !== null && storeData.printer_auto_cut !== undefined)
        ? storeData.printer_auto_cut : (ms.printer_auto_cut !== undefined ? ms.printer_auto_cut : 1),
      printer_open_cash_drawer: (storeData && storeData.printer_open_cash_drawer !== null && storeData.printer_open_cash_drawer !== undefined)
        ? storeData.printer_open_cash_drawer : (ms.printer_open_cash_drawer !== undefined ? ms.printer_open_cash_drawer : 0),
      printer_copies: (storeData && storeData.printer_copies)
        ? storeData.printer_copies : (ms.printer_copies || 1),
      invoice_barcode_enabled: (storeData && storeData.invoice_barcode_enabled !== null && storeData.invoice_barcode_enabled !== undefined)
        ? storeData.invoice_barcode_enabled : (ms.invoice_barcode_enabled !== undefined ? ms.invoice_barcode_enabled : 1),
      tag_barcode_enabled: (storeData && storeData.tag_barcode_enabled !== null && storeData.tag_barcode_enabled !== undefined)
        ? storeData.tag_barcode_enabled : (ms.tag_barcode_enabled !== undefined ? ms.tag_barcode_enabled : 1),
      ocr_server_url: (storeData && storeData.ocr_server_url)
        ? storeData.ocr_server_url : (ms.ocr_server_url || 'http://127.0.0.1:5000/api/scan')
    };

    const hasEditPermission =
      isMaster ||
      (accessdata.roll?.printer_setting?.includes("edit")) ||
      (rolldetail.length > 0 && rolldetail[0].printer_setting && rolldetail[0].printer_setting.includes("edit")) ||
      (!isMaster && rolldetail.length > 0 && rolldetail[0].master && rolldetail[0].master.includes("edit"));
    const canEdit = isMaster || hasEditPermission;

    res.render("printer_setting", {
      targetStoreId,
      storeData,
      stores,
      isMaster,
      canEdit,
      printerSettings,
      accessdata,
      language: req.language_data,
      language_name: req.language_name
    });
  } catch (error) {
    console.error("Error loading printer settings:", error);
    req.flash("error", "Error loading printer settings");
    return res.redirect(req.get("Referrer") || "/");
  }
});

router.post("/printersetting/:id", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "For demo purpose we disabled crud operations!!");
      return res.redirect(req.get("Referrer") || "/");
    }

    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0) {
      req.flash("error", "You Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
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

    const isMaster = rolldetail.length > 0 && rolldetail[0].rollType === "master";
    const hasEditPermission =
      isMaster ||
      (accessdata.roll?.printer_setting?.includes("edit")) ||
      (rolldetail.length > 0 && rolldetail[0].printer_setting && rolldetail[0].printer_setting.includes("edit")) ||
      (!isMaster && rolldetail.length > 0 && rolldetail[0].master && rolldetail[0].master.includes("edit"));

    let userStore = store;
    if (!userStore || userStore === " " || userStore === "") {
      const adminData = await DataFind(`SELECT store_ID FROM tbl_admin WHERE id = ${id}`);
      if (adminData.length > 0) userStore = adminData[0].store_ID;
    }

    const targetStoreId = req.params.id;
    const isAuthorized = isMaster || (userStore == targetStoreId && hasEditPermission);

    if (!isAuthorized) {
      req.flash("error", "You Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }

    const {
      invoice_printer_format,
      invoice_printer_name,
      tag_printer_format,
      tag_printer_name,
      printing_server_url,
      silent_print_enabled,
      printer_auto_cut,
      printer_open_cash_drawer,
      printer_copies,
      invoice_barcode_enabled,
      tag_barcode_enabled,
      ocr_server_url
    } = req.body;

    const invFormat = parseInt(invoice_printer_format) || 1;
    const invName = (invoice_printer_name || "").trim().replace(/'/g, "\\'");
    const tagFormat = parseInt(tag_printer_format) || 1;
    const tagName = (tag_printer_name || "").trim().replace(/'/g, "\\'");
    const printServerUrl = (printing_server_url || "http://127.0.0.1:4321").trim().replace(/'/g, "\\'");
    const ocrUrl = (ocr_server_url || "").trim().replace(/'/g, "\\'");
    const silentPrint = (silent_print_enabled === "1" || silent_print_enabled === 1 || silent_print_enabled === "on") ? 1 : 0;
    const autoCut = (printer_auto_cut === "1" || printer_auto_cut === 1 || printer_auto_cut === "on") ? 1 : 0;
    const cashDrawer = (printer_open_cash_drawer === "1" || printer_open_cash_drawer === 1 || printer_open_cash_drawer === "on") ? 1 : 0;
    const copiesCount = parseInt(printer_copies) || 1;
    const invBarcode = (invoice_barcode_enabled === "1" || invoice_barcode_enabled === 1 || invoice_barcode_enabled === "on") ? 1 : 0;
    const tagBarcode = (tag_barcode_enabled === "1" || tag_barcode_enabled === 1 || tag_barcode_enabled === "on") ? 1 : 0;

    const updateQuery = `
      invoice_printer_format=${invFormat},
      invoice_printer_name='${invName}',
      tag_printer_format=${tagFormat},
      tag_printer_name='${tagName}',
      printing_server_url='${printServerUrl}',
      ocr_server_url=${ocrUrl ? `'${ocrUrl}'` : 'NULL'},
      silent_print_enabled=${silentPrint},
      printer_auto_cut=${autoCut},
      printer_open_cash_drawer=${cashDrawer},
      printer_copies=${copiesCount},
      invoice_barcode_enabled=${invBarcode},
      tag_barcode_enabled=${tagBarcode}
    `;

    const result = await DataUpdate("tbl_store", updateQuery, `id=${targetStoreId}`, req.hostname, req.protocol);
    if (result === -1) {
      req.flash("error", "Failed to update printer settings");
      return res.redirect("back");
    }

    req.flash("success", "Store Printer Settings Saved Successfully!");
    return res.redirect("back");
  } catch (error) {
    console.error("Error saving printer settings:", error);
    req.flash("error", "Error saving printer settings");
    return res.redirect("back");
  }
});

// <<<<<<<<<<<<<<<<<<< Test Print Endpoints >>>>>>>>>>>>>>>>>>
router.get("/test-print-invoice", auth, async (req, res) => {
  try {
    const masterstore = await DataFind(
      "SELECT * FROM tbl_master_shop WHERE id=1",
    );
    const ms = masterstore[0] || {};

    let storeObj = null;
    if (req.query.store_id) {
      const sRows = await DataFind(`SELECT * FROM tbl_store WHERE id = ${req.query.store_id} LIMIT 1`);
      if (sRows.length > 0) storeObj = sRows[0];
    }

    const format =
      req.query.format !== undefined
        ? parseInt(req.query.format)
        : (storeObj && storeObj.invoice_printer_format !== null) ? storeObj.invoice_printer_format : (ms.invoice_printer_format || 1);
    const printerName =
      req.query.printer || (storeObj && storeObj.invoice_printer_name) || ms.invoice_printer_name || "Default Printer";
    const symbol = ms.currency_symbol || "$";

    const formatName =
      format === 0
        ? "A4 Full Sheet"
        : format === 2
          ? "58mm Thermal POS"
          : "80mm Thermal POS";
    const widthStyle =
      format === 0
        ? "max-width: 780px; margin: 20px auto; padding: 30px; font-family: 'Segoe UI', Tahoma, sans-serif;"
        : format === 2
          ? "width: 54mm; margin: 0 auto; padding: 8px 4px; font-family: monospace; font-size: 11px;"
          : "width: 76mm; margin: 0 auto; padding: 12px 6px; font-family: monospace; font-size: 12px;";

    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Test Invoice Print - ${ms.app_name || ""}</title>
  <style>
    @page { margin: 2mm; size: ${format === 0 ? "A4" : "auto"}; }
    body { margin: 0; padding: 0; background: #f8fafc; color: #0f172a; }
    .no-print-bar { background: #0081ee; color: #fff; padding: 10px 15px; font-family: sans-serif; display: flex; justify-content: space-between; align-items: center; box-shadow: 0 2px 10px rgba(0,0,0,0.15); }
    .no-print-bar button { background: #fff; color: #0081ee; border: none; padding: 6px 16px; border-radius: 6px; font-weight: 600; cursor: pointer; }
    .print-sheet { background: #fff; border: 1px solid #e2e8f0; ${widthStyle} }
    .center { text-align: center; }
    .right { text-align: right; }
    .bold { font-weight: bold; }
    .border-b { border-bottom: 1px dashed #94a3b8; padding-bottom: 6px; margin-bottom: 6px; }
    .border-t { border-top: 1px dashed #94a3b8; padding-top: 6px; margin-top: 6px; }
    table { width: 100%; border-collapse: collapse; margin: 8px 0; }
    th { text-align: left; border-bottom: 1px solid #cbd5e1; padding: 4px 0; }
    td { padding: 4px 0; }
    @media print {
      .no-print-bar { display: none !important; }
      body { background: #fff !important; }
      .print-sheet { border: none !important; box-shadow: none !important; margin: 0 !important; width: 100% !important; padding: 0 !important; }
    }
  </style>
</head>
<body>
  <div class="no-print-bar">
    <div><strong>TEST PRINT PREVIEW:</strong> ${formatName} &bull; Target: <em>${printerName}</em></div>
    <div>
      <button onclick="window.print()">Print Now</button>
      <button onclick="window.close()" style="background: rgba(255,255,255,0.2); color: #fff; margin-left: 8px;">Close</button>
    </div>
  </div>

  <div class="print-sheet">
    <div class="center border-b">
      <h2 style="margin: 4px 0;">${ms.app_name || ""}</h2>
      <div style="font-size: 0.9em;">Premium Garment Care & Laundry</div>
      <div style="font-size: 0.85em; color: #64748b;">123 Main Commercial Ave &bull; Tel: (555) 019-2834</div>
    </div>

    <div style="margin: 8px 0; font-size: 0.9em;">
      <div><strong>Order:</strong> #TEST-INV001</div>
      <div><strong>Date:</strong> ${new Date().toLocaleDateString()} ${new Date().toLocaleTimeString()}</div>
      <div><strong>Customer:</strong> John Doe</div>
      <div><strong>Cashier:</strong> Admin Staff</div>
    </div>

    <table>
      <thead>
        <tr>
          <th>Item / Service</th>
          <th class="center">Qty</th>
          <th class="right">Total</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>Men Suit (Dry Clean)</td>
          <td class="center">1</td>
          <td class="right">${symbol}24.50</td>
        </tr>
        <tr>
          <td>Formal Shirts (Wash & Press)</td>
          <td class="center">3</td>
          <td class="right">${symbol}18.00</td>
        </tr>
        <tr>
          <td>Winter Blanket (Heavy Wash)</td>
          <td class="center">1</td>
          <td class="right">${symbol}15.00</td>
        </tr>
      </tbody>
    </table>

    <div class="border-t" style="font-size: 0.95em;">
      <div style="display: flex; justify-content: space-between;"><span>Subtotal:</span><span>${symbol}57.50</span></div>
      <div style="display: flex; justify-content: space-between;"><span>Tax (10%):</span><span>${symbol}5.75</span></div>
      <div style="display: flex; justify-content: space-between; font-weight: bold; font-size: 1.1em; margin-top: 4px; border-top: 1px solid #94a3b8; padding-top: 4px;">
        <span>GROSS TOTAL:</span><span>${symbol}63.25</span>
      </div>
      <div style="display: flex; justify-content: space-between; color: #16a34a; font-weight: 600; margin-top: 2px;">
        <span>Paid (Cash):</span><span>${symbol}63.25</span>
      </div>
    </div>

    <div class="center border-t" style="margin-top: 14px; font-size: 0.85em; color: #475569;">
      <div>*** SUCCESSFUL TEST RECEIPT ***</div>
      <div>Invoice Printer: ${formatName}</div>
      <div style="margin-top: 6px;">Thank you for choosing ${ms.app_name || ""}!</div>
    </div>
  </div>

  <script>
    setTimeout(function() {
      // Auto trigger print after render
      // window.print();
    }, 600);
  </script>
</body>
</html>`;

    res.send(html);
  } catch (err) {
    console.error(err);
    res.status(500).send("Error generating test invoice");
  }
});

router.get("/test-print-tag", auth, async (req, res) => {
  try {
    const masterstore = await DataFind(
      "SELECT * FROM tbl_master_shop WHERE id=1",
    );
    let storeObj = null;
    if (req.query.store_id) {
      const sRows = await DataFind(`SELECT * FROM tbl_store WHERE id = ${req.query.store_id} LIMIT 1`);
      if (sRows.length > 0) storeObj = sRows[0];
    }

    const format =
      req.query.format !== undefined
        ? parseInt(req.query.format)
        : (storeObj && storeObj.tag_printer_format !== null) ? storeObj.tag_printer_format : (ms.tag_printer_format !== undefined ? ms.tag_printer_format : 1);
    const printerName =
      req.query.printer || (storeObj && storeObj.tag_printer_name) || ms.tag_printer_name || "Default Tag Printer";

    const formatName =
      format === 0
        ? '2" × 1" (50×25mm) Barcode Label'
        : format === 1
          ? '3" × 2" (75×50mm) Garment Cloth Tag'
          : format === 2
            ? "80mm Continuous Tag Roll"
            : "A4 Sheet Multi-Stickers";

    const widthStyle =
      format === 0
        ? "width: 50mm; height: 25mm; padding: 2mm 3mm; font-size: 9px;"
        : format === 1
          ? "width: 75mm; height: 50mm; padding: 4mm 5mm; font-size: 11px;"
          : format === 2
            ? "width: 76mm; padding: 6mm 4mm; font-size: 11px;"
            : "width: 100%; max-width: 750px; padding: 20px; font-size: 12px;";

    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Test Tag Print - ${ms.app_name || ""}</title>
  <script src="https://cdn.jsdelivr.net/npm/jsbarcode@3.11.5/dist/JsBarcode.all.min.js"></script>
  <style>
    @page { margin: 1mm; size: ${format === 3 ? "A4" : "auto"}; }
    body { margin: 0; padding: 0; background: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, monospace; color: #000; }
    .no-print-bar { background: #0284c7; color: #fff; padding: 10px 15px; font-family: sans-serif; display: flex; justify-content: space-between; align-items: center; }
    .no-print-bar button { background: #fff; color: #0284c7; border: none; padding: 6px 16px; border-radius: 6px; font-weight: 600; cursor: pointer; }
    .tag-container { display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 20px 0; }
    .garment-tag { background: #fff; border: 1.5px dashed #334155; box-sizing: border-box; overflow: hidden; display: flex; flex-direction: column; justify-content: space-between; margin-bottom: 12px; ${widthStyle} }
    .tag-header { display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #000; padding-bottom: 2px; font-weight: bold; }
    .tag-body { margin-top: 2px; line-height: 1.25; }
    .barcode-wrap { text-align: center; margin: 2px 0; }
    .barcode-svg { width: 100% !important; max-height: ${format === 0 ? "16px" : "26px"}; }
    @media print {
      .no-print-bar { display: none !important; }
      body { background: #fff !important; }
      .tag-container { padding: 0 !important; }
      .garment-tag { border: 1px solid #000 !important; margin: 0 !important; page-break-inside: avoid; }
    }
  </style>
</head>
<body>
  <div class="no-print-bar">
    <div><strong>TEST TAG PREVIEW:</strong> ${formatName} &bull; Target: <em>${printerName}</em></div>
    <div>
      <button onclick="window.print()">Print Now</button>
      <button onclick="window.close()" style="background: rgba(255,255,255,0.2); color: #fff; margin-left: 8px;">Close</button>
    </div>
  </div>

  <div class="tag-container">
    <div class="garment-tag">
      <div class="tag-header">
        <span>${ms.app_name || ""}</span>
        <span>#ORD0392 [1/2]</span>
      </div>
      <div class="tag-body">
        <div><strong>Cust:</strong> Watson (17899888455)</div>
        <div><strong>Item:</strong> Men Silk Shirt &bull; <em>Dry Clean</em></div>
        ${format !== 0 ? "<div><strong>Deliv:</strong> " + new Date().toLocaleDateString() + " (Express)</div>" : ""}
      </div>
      <div class="barcode-wrap">
        <svg id="barcode1" class="barcode-svg"></svg>
      </div>
    </div>

    ${
      format === 2
        ? `
    <div class="garment-tag">
      <div class="tag-header">
        <span>${ms.app_name || ""}</span>
        <span>#ORD0392 [2/2]</span>
      </div>
      <div class="tag-body">
        <div><strong>Cust:</strong> Watson (17899888455)</div>
        <div><strong>Item:</strong> Wool Trousers &bull; <em>Steam Press</em></div>
      </div>
      <div class="barcode-wrap">
        <svg id="barcode2" class="barcode-svg"></svg>
      </div>
    </div>`
        : ""
    }
  </div>

  <script>
    try {
      JsBarcode("#barcode1", "ORD0392-01", {
        format: "CODE128",
        displayValue: true,
        fontSize: ${format === 0 ? 8 : 10},
        margin: 0,
        height: ${format === 0 ? 16 : 24}
      });
      if (document.getElementById("barcode2")) {
        JsBarcode("#barcode2", "ORD0392-02", {
          format: "CODE128",
          displayValue: true,
          fontSize: 10,
          margin: 0,
          height: 24
        });
      }
    } catch(e) { console.error(e); }
  </script>
</body>
</html>`;

    res.send(html);
  } catch (err) {
    console.error(err);
    res.status(500).send("Error generating test garment tag");
  }
});

router.post("/rollstatus/:id", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({
        success: false,
        message: "For demo purpose we disabled crud operations!!",
      });
    }

    const rollId = parseInt(req.params.id, 10);
    if (!rollId || rollId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid role ID." });
    }

    const raw = req.body.status;
    const status =
      raw === "active" || raw === "1" || raw === 1 || raw === true
        ? "active"
        : "deactive";

    const updateRollStatus = await DataUpdate(
      "tbl_roll",
      `roll_status='${status}'`,
      `id='${rollId}'`,
      req.hostname,
      req.protocol,
    );

    if (updateRollStatus === -1) {
      return res.status(400).json({
        success: false,
        message: "Action failed, please check input and try again.",
      });
    }

    return res.status(200).json({
      success: true,
      status,
      message: `Role status updated to ${status === "active" ? "Active" : "Deactive"}.`,
    });
  } catch (error) {
    console.error("Error updating roll status:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to update role status.",
    });
  }
});

router.post("/storestatus/:id", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({
        success: false,
        message: "For demo purpose we disabled crud operations!!",
      });
    }

    const storeId = parseInt(req.params.id, 10);
    if (!storeId || storeId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid store ID." });
    }

    const raw = req.body.status;
    const status =
      raw === "active" || raw === "1" || raw === 1 || raw === true ? "1" : "0";

    const updateAdmin = await DataUpdate(
      "tbl_admin",
      `approved='${status}'`,
      `store_ID='${storeId}'`,
      req.hostname,
      req.protocol,
    );

    if (updateAdmin === -1) {
      return res.status(400).json({
        success: false,
        message: "Action failed while updating store admin status.",
      });
    }

    const updateStore = await DataUpdate(
      "tbl_store",
      `status='${status}'`,
      `id='${storeId}'`,
      req.hostname,
      req.protocol,
    );

    if (updateStore === -1) {
      return res.status(400).json({
        success: false,
        message: "Action failed while updating store status.",
      });
    }

    return res.status(200).json({
      success: true,
      status,
      message: `Store status updated to ${status === "1" ? "Active" : "Deactive"}.`,
    });
  } catch (error) {
    console.error("Error updating store status:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to update store status.",
    });
  }
});

router.post("/rollUp/:id", async (req, res) => {
  try {
    console.log("body", req.body);
    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "For demo purpose we disabled crud operations!!");
      return res.redirect(req.get("Referrer") || "/");
    }
    var {
      rollType,
      main_roll_id,
      orders,
      expense,
      service,
      reports,
      tools,
      mail,
      master,
      sms,
      staff,
      Pay_Out,
      customers,
      branch_n_store,
      pos,
      rollaccess,
      master_setting,
      coupon,
      account,
      notification_setting,
      notification_templates,
      store_setting,
      printer_setting,
      all_staff_records,
      customer_credentials,
      pickup_requests,
      delivery_requests,
      pickup_settings,
      delivery_settings,
      delivery_men,
      racks,
      route_calendar,
      pos_price_discount_override,
      order_payment_collect,
      financial_reports,
    } = req.body;

    orders = normalizePermValue(orders);
    branch_n_store = normalizePermValue(branch_n_store);
    Pay_Out = normalizePermValue(Pay_Out);
    master_setting = normalizePermValue(master_setting);
    expense = normalizePermValue(expense);
    service = normalizePermValue(service);
    customers = normalizePermValue(customers);
    reports = normalizePermValue(reports);
    tools = normalizePermValue(tools);
    mail = normalizePermValue(mail);
    master = normalizePermValue(master);
    sms = normalizePermValue(sms);
    staff = normalizePermValue(staff);
    pos = normalizePermValue(pos);
    rollaccess = normalizePermValue(rollaccess);
    coupon = normalizePermValue(coupon);
    account = normalizePermValue(account);
    notification_setting = normalizePermValue(notification_setting);
    notification_templates = normalizePermValue(notification_templates);
    store_setting = normalizePermValue(store_setting);
    printer_setting = normalizePermValue(printer_setting);
    all_staff_records = normalizePermValue(all_staff_records);
    customer_credentials = normalizePermValue(customer_credentials);
    pickup_requests = normalizePermValue(pickup_requests);
    delivery_requests = normalizePermValue(delivery_requests);
    pickup_settings = normalizePermValue(pickup_settings);
    delivery_settings = normalizePermValue(delivery_settings);
    delivery_men = normalizePermValue(delivery_men);
    racks = normalizePermValue(racks);
    route_calendar = normalizePermValue(route_calendar);
    pos_price_discount_override = normalizePermValue(pos_price_discount_override);
    order_payment_collect = normalizePermValue(order_payment_collect);
    financial_reports = normalizePermValue(financial_reports);
    if (store_setting && !master) {
      master = store_setting;
    } else if (master && !store_setting) {
      store_setting = master;
    }

    const findroll = await DataFind(
      `SELECT * FROM tbl_staff_roll WHERE id='${req.params.id}' OR staff_id='${req.params.id}' ORDER BY id DESC LIMIT 1`,
    );

    const parsedMainRollId = main_roll_id ? parseInt(main_roll_id, 10) : 0;

    if (findroll.length > 0) {
      const mainRollClause = parsedMainRollId > 0 ? `,\n  main_roll_id = '${parsedMainRollId}'` : "";
      const rollUpdateFields = `
  customers = '${customers}',
  orders = '${orders}',
  expense = '${expense}',
  service = '${service}',
  reports = '${reports}',
  tools = '${tools}',
  mail = '${mail}',
  master = '${master}',
  sms = '${sms}',
  staff = '${staff}',
  pos = '${pos}',
  rollaccess = '${rollaccess}',
  account = '${account}',
  coupon = '${coupon}',
  branch_n_store = '${branch_n_store}',
  master_setting = '${master_setting}',
  Pay_Out = '${Pay_Out}',
  notification_setting = '${notification_setting}',
  notification_templates = '${notification_templates}',
  store_setting = '${store_setting}',
  printer_setting = '${printer_setting}',
  all_staff_records = '${all_staff_records}',
  customer_credentials = '${customer_credentials}',
  pickup_requests = '${pickup_requests}',
  delivery_requests = '${delivery_requests}',
  pickup_settings = '${pickup_settings}',
  delivery_settings = '${delivery_settings}',
  delivery_men = '${delivery_men}',
  racks = '${racks}',
  route_calendar = '${route_calendar}',
  pos_price_discount_override = '${pos_price_discount_override}',
  order_payment_collect = '${order_payment_collect}',
  financial_reports = '${financial_reports}'${mainRollClause}
`;

      const newroll = await DataUpdate(
        "tbl_staff_roll",
        rollUpdateFields,
        `id = '${findroll[0].id}'`,
        req.hostname,
        req.protocol,
      );

      // Ensure tbl_admin.roll_id is linked to this staff_roll record
      const targetStaffId = findroll[0].staff_id || req.params.id;
      if (targetStaffId) {
        await DataUpdate(
          "tbl_admin",
          `roll_id = '${findroll[0].id}'`,
          `id = '${targetStaffId}'`,
          req.hostname,
          req.protocol,
        );
      }

      if (newroll === -1) {
        req.flash("error", "Action failed, please check input and try again");
        return res.redirect("back");
      }

      req.flash("success", "Your Roll Updated !");
      res.redirect("back");
    } else {
      const findtype = await DataFind(
        parsedMainRollId > 0
          ? `SELECT * FROM tbl_roll WHERE id='${parsedMainRollId}'`
          : `SELECT * FROM tbl_roll WHERE rollType='${rollType || "store"}' ORDER BY id ASC LIMIT 1`,
      );
      const fallbackMainId = (findtype && findtype[0] && findtype[0].id) ? findtype[0].id : 2;

      const newroll = await DataInsert(
        `tbl_staff_roll`,
        `customers, orders, expense, service, reports, tools, mail,
         master, sms, staff, pos, rollaccess, account, coupon,
         branch_n_store, master_setting, Pay_Out, notification_setting, notification_templates, store_setting, printer_setting, all_staff_records, customer_credentials,
         pickup_requests, delivery_requests, pickup_settings, delivery_settings, delivery_men, racks, route_calendar, pos_price_discount_override, order_payment_collect, financial_reports, main_roll_id, staff_id,is_staff`,
        `'${customers}', '${orders}', '${expense}', '${service}', '${reports}', '${tools}', '${mail}',
         '${master}', '${sms}', '${staff}', '${pos}', '${rollaccess}', '${account}', '${coupon}',
         '${branch_n_store}', '${master_setting}', '${Pay_Out}', '${notification_setting}', '${notification_templates}', '${store_setting}', '${printer_setting}','${all_staff_records}','${customer_credentials}',
         '${pickup_requests}','${delivery_requests}','${pickup_settings}','${delivery_settings}','${delivery_men}','${racks}','${route_calendar}','${pos_price_discount_override}','${order_payment_collect}','${financial_reports}','${fallbackMainId}','${req.params.id}','1'`,
        req.hostname,
        req.protocol,
      );

      if (newroll == -1) {
        req.flash("error", "Action failed, please check input and try again");
        return res.redirect("back");
      }

      const updateRollId = await DataUpdate(
        "tbl_admin",
        `roll_id = '${newroll.insertId}'`,
        `id = '${req.params.id}'`,
        req.hostname,
        req.protocol,
      );

      if (updateRollId === -1) {
        req.flash("error", "Action failed, please check input and try again");
        return res.redirect("back");
      }

      req.flash("success", "New Roll Added !");
      res.redirect("back");
    }
  } catch (err) {
    console.log(err);
  }
});

router.get("/rolldetailstaff/:id", async (req, res) => {
  try {
    const id = req.params.id;
    console.log("req.params.id", req.params.id);

    const newroll = await DataFind(
      `SELECT sr.*, COALESCE(r.roll, '') AS roll, COALESCE(r.rollType, 'store') AS rollType,
              r.orders AS ceiling_orders, r.expense AS ceiling_expense, r.service AS ceiling_service,
              r.reports AS ceiling_reports, r.tools AS ceiling_tools, r.mail AS ceiling_mail,
              r.master AS ceiling_master, r.sms AS ceiling_sms, r.staff AS ceiling_staff,
              r.pos AS ceiling_pos, r.customers AS ceiling_customers, r.master_setting AS ceiling_master_setting,
              r.branch_n_store AS ceiling_branch_n_store, r.Pay_Out AS ceiling_Pay_Out, r.account AS ceiling_account,
              r.coupon AS ceiling_coupon, r.rollaccess AS ceiling_rollaccess,
              r.notification_setting AS ceiling_notification_setting, r.notification_templates AS ceiling_notification_templates,
              r.store_setting AS ceiling_store_setting, r.printer_setting AS ceiling_printer_setting,
              r.all_staff_records AS ceiling_all_staff_records, r.customer_credentials AS ceiling_customer_credentials,
              r.pickup_requests AS ceiling_pickup_requests, r.delivery_requests AS ceiling_delivery_requests, r.pickup_settings AS ceiling_pickup_settings, r.delivery_settings AS ceiling_delivery_settings, r.delivery_men AS ceiling_delivery_men, r.racks AS ceiling_racks,
              r.route_calendar AS ceiling_route_calendar, r.pos_price_discount_override AS ceiling_pos_price_discount_override,
              r.order_payment_collect AS ceiling_order_payment_collect, r.financial_reports AS ceiling_financial_reports
       FROM tbl_staff_roll sr
       LEFT JOIN tbl_roll r ON sr.main_roll_id = r.id
       WHERE sr.id = '${id}' OR sr.staff_id = '${id}'
       ORDER BY sr.id DESC LIMIT 1`,
    );
    console.log(newroll);

    res.status(200).json({ rolldata: newroll[0] });
  } catch (error) {
    console.log(error);
  }
});

router.get("/staffroll/:id", auth, async (req, res) => {
  try {
    const staffid = req.params.id;
    const storeid = await DataFind(
      "SELECT roll_id FROM tbl_admin WHERE id=" + staffid + "",
    );

    console.log(storeid);

    const rolllist = await DataFind(
      `SELECT tbl_roll.id, tbl_roll.roll ,tbl_roll.rollType FROM tbl_roll  WHERE delet_flage=0 AND roll_status='active' AND roll_id=${storeid[0].roll_id}`,
    );

    res.status(200).json({ rolllist, storeid });
  } catch (error) {
    console.log(error);
  }
});

router.post("/staffroll/:id", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "For demo purpose we disabled crud operations!!" });
    }

    const rawStatus = req.body.status;
    const status = (rawStatus === "active" || rawStatus === "1" || rawStatus === 1 || rawStatus === true) ? "1" : "0";

    const updateAdminStatus = await DataUpdate(
      "tbl_admin",
      `approved = '${status}'`,
      `id = '${req.params.id}'`,
      req.hostname,
      req.protocol,
    );

    if (updateAdminStatus === -1) {
      return res.status(400).json({ success: false, message: "Action failed, please check input and try again" });
    }

    // Keep linked Driver Setup record (tbl_delivery_men) status synchronized
    await mySqlQury(
      "UPDATE tbl_delivery_men SET status = ? WHERE admin_id = ? AND delet_flage = 0",
      [Number(status) === 1 ? 1 : 0, parseInt(req.params.id, 10) || 0]
    ).catch((dmSyncErr) => {
      console.warn("Warning: failed to sync tbl_delivery_men status on staff toggle:", dmSyncErr.message);
    });

    return res.status(200).json({ success: true, status });
  } catch (error) {
    console.error("Error updating staff status:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
  }
});

router.post("/download", auth, async (req, res) => {
  const { transectionList } = req.body;

  const filename = `Transaction_Report-${Date.now()}.xlsx`;
  const sheetname = "Transactions";

  const xlsxdata = [
    ["Date", "Account", "Type", "Description", "Debit", "Credit", "Balance"],
  ];

  transectionList.forEach((pdata) => {
    const formattedDate = pdata.date
      ?.split("T")[0]
      ?.split("-")
      .reverse()
      .join("-");
    xlsxdata.push([
      formattedDate,
      pdata.ac_name,
      pdata.transec_type,
      pdata.transec_detail,
      pdata.debit_amount,
      pdata.credit_amount,
      pdata.balance_amount,
    ]);
  });

  const workbook = XLSX.utils.book_new();
  console.log("workbook", workbook);

  const worksheet = XLSX.utils.aoa_to_sheet(xlsxdata);
  console.log("worksheet", worksheet);

  XLSX.utils.book_append_sheet(workbook, worksheet, sheetname);
  // console.log("XLSX.utils.book_append_sheet(workbook, worksheet, sheetname)",XLSX.utils.book_append_sheet(workbook, worksheet, sheetname));

  const buffer = XLSX.write(workbook, { bookType: "xlsx", type: "buffer" });
  console.log("buffer", buffer);
  console.log("filename", filename);

  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  res.send(buffer);
});

// <<<<<<<<<<<<<<<<<<< Customer Notification Settings >>>>>>>>>>>>>>>>>>
router.get("/notificationsetting", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0) {
      req.flash("error", "You Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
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

    const isMaster = rolldetail.length > 0 && rolldetail[0].rollType === "master";
    const hasReadAccess =
      isMaster ||
      accessdata.mutibranch === false ||
      (accessdata.roll?.notification_setting?.includes("read")) ||
      (rolldetail.length > 0 && rolldetail[0].notification_setting && rolldetail[0].notification_setting.includes("read")) ||
      (rolldetail.length > 0 &&
        ((rolldetail[0].mail && rolldetail[0].mail.includes("read")) ||
          (rolldetail[0].sms && rolldetail[0].sms.includes("read")) ||
          (rolldetail[0].master && rolldetail[0].master.includes("read")) ||
          (rolldetail[0].master_setting && rolldetail[0].master_setting.includes("read"))));

    if (!hasReadAccess) {
      req.flash("error", "You Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }

    const hasEditPermission =
      isMaster ||
      (accessdata.roll?.notification_setting?.includes("edit")) ||
      (rolldetail.length > 0 && rolldetail[0].notification_setting && rolldetail[0].notification_setting.includes("edit")) ||
      (rolldetail.length > 0 &&
        ((rolldetail[0].mail && rolldetail[0].mail.includes("edit")) ||
          (rolldetail[0].sms && rolldetail[0].sms.includes("edit")))) ||
      (accessdata.mutibranch === false &&
        (rolldetail.length > 0 &&
          ((rolldetail[0].master && rolldetail[0].master.includes("edit")) ||
            (rolldetail[0].master_setting && rolldetail[0].master_setting.includes("edit")))));

    const stores = await DataFind(
      "SELECT id, name, city FROM tbl_store WHERE delete_flage=0 AND status=1 ORDER BY id ASC"
    );

    let targetStoreId = 0;
    if (isMaster) {
      if (req.query.store_id !== undefined && req.query.store_id !== "") {
        targetStoreId = parseInt(req.query.store_id, 10) || 0;
      } else {
        targetStoreId = 0; // Default to Global Defaults for Master Admin
      }
    } else {
      let assignedStore = store;
      if (!assignedStore || assignedStore === " " || assignedStore === "" || assignedStore == 0) {
        const adminData = await DataFind(`SELECT store_ID FROM tbl_admin WHERE id = ${id}`);
        if (adminData.length > 0 && adminData[0].store_ID) {
          assignedStore = adminData[0].store_ID;
        }
      }
      targetStoreId = parseInt(assignedStore, 10) || (stores[0] ? stores[0].id : 0);
    }

    let storeData = null;
    if (targetStoreId > 0) {
      const sRows = await DataFind(`SELECT * FROM tbl_store WHERE id = ${targetStoreId} LIMIT 1`);
      if (sRows.length > 0) storeData = sRows[0];
    }

    const notifSettings = await getEffectiveNotificationSettings(targetStoreId);
    const smtpCfg = await resolveSmtpConfig(targetStoreId);
    const twilioCfg = await resolveTwilioConfig(targetStoreId);
    const openwaCfg = await resolveOpenWaConfig(targetStoreId);

    const smtpConfigured = Boolean(
      smtpCfg &&
      smtpCfg.host &&
      smtpCfg.username &&
      smtpCfg.password &&
      String(smtpCfg.status) !== "0"
    );
    const twilioConfigured = Boolean(
      twilioCfg &&
      twilioCfg.sid &&
      twilioCfg.token &&
      twilioCfg.phone &&
      String(twilioCfg.status) === "1"
    );
    const openwaConfigured = Boolean(openwaCfg && openwaCfg.isConfigured);
    const openwaServerReady = Boolean(openwaCfg && openwaCfg.serverConfigured);
    // Never leak Master's Open-WA API key or internal server URL to non-master store staff views
    const safeOpenWaConfig = isMaster
      ? (openwaCfg || {})
      : {
          ...(openwaCfg || {}),
          baseUrl: "",
          apiKey: "",
        };
    const pushConfigured = Boolean(
      accessdata &&
      accessdata.masterstore &&
      accessdata.masterstore.onesignal_app_id &&
      accessdata.masterstore.onesignal_api_key
    );

    return res.render("notification_setting", {
      targetStoreId,
      storeData,
      stores,
      isMaster,
      canEdit: hasEditPermission,
      notifSettings,
      notificationEvents: NOTIFICATION_EVENTS,
      smtpConfig: smtpCfg || {},
      twilioConfig: twilioCfg || {},
      openwaConfig: safeOpenWaConfig,
      openwaServerReady,
      smtpConfigured,
      twilioConfigured,
      openwaConfigured,
      pushConfigured,
      accessdata,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("Error loading notification settings:", error);
    req.flash("error", "Error loading notification settings");
    return res.redirect(req.get("Referrer") || "/");
  }
});

router.post("/notificationsetting", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "For demo purpose we disabled crud operations!!");
      return res.redirect(req.get("Referrer") || "/");
    }

    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0) {
      req.flash("error", "You Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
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

    const isMaster = rolldetail.length > 0 && rolldetail[0].rollType === "master";
    const hasEditPermission =
      isMaster ||
      (accessdata.roll?.notification_setting?.includes("edit")) ||
      (rolldetail.length > 0 && rolldetail[0].notification_setting && rolldetail[0].notification_setting.includes("edit")) ||
      (rolldetail.length > 0 &&
        ((rolldetail[0].mail && rolldetail[0].mail.includes("edit")) ||
          (rolldetail[0].sms && rolldetail[0].sms.includes("edit")))) ||
      (accessdata.mutibranch === false &&
        (rolldetail.length > 0 &&
          ((rolldetail[0].master && rolldetail[0].master.includes("edit")) ||
            (rolldetail[0].master_setting && rolldetail[0].master_setting.includes("edit")))));

    if (!hasEditPermission) {
      req.flash("error", "You Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }
    let targetStoreId = parseInt(req.body.target_store_id, 10) || 0;

    if (!isMaster) {
      let userStore = store;
      if (!userStore || userStore === " " || userStore === "") {
        const adminData = await DataFind(`SELECT store_ID FROM tbl_admin WHERE id = ${id}`);
        if (adminData.length > 0) userStore = adminData[0].store_ID;
      }
      targetStoreId = parseInt(userStore, 10) || 0;
    }

    // Single source of truth: sync each gateway's active status with its unified channel switch
    const isSwitchOn = (v) => v === "1" || v === 1 || v === "on" || v === true;
    const normalizedBody = {
      ...req.body,
      smtp_status: isSwitchOn(req.body.email_enabled) ? "1" : "0",
      twilio_status: isSwitchOn(req.body.sms_enabled) ? "1" : "0",
      openwa_status: isSwitchOn(req.body.whatsapp_enabled) ? "1" : "0",
    };

    // Non-master store users inherit Master's Open-WA server and manage their sender via QR pairing only
    if (!isMaster) {
      delete normalizedBody.openwa_base_url;
      delete normalizedBody.openwa_api_key;
      delete normalizedBody.openwa_session_id;
      delete normalizedBody.openwa_sender_phone;
      delete normalizedBody.openwa_sender_name;
    }

    await saveEmailAndTwilioGateways(targetStoreId, normalizedBody, req);
    const saved = await saveNotificationSettings(targetStoreId, normalizedBody, req);
    if (!saved) {
      req.flash("error", "Failed to save notification settings");
      return res.redirect(`/tool/notificationsetting?store_id=${targetStoreId}`);
    }

    req.flash("success", "Notification, Email, Twilio & Open-WA WhatsApp Settings Saved Successfully!");
    return res.redirect(`/tool/notificationsetting?store_id=${targetStoreId}`);
  } catch (error) {
    console.error("Error saving notification settings:", error);
    req.flash("error", "Error saving notification settings");
    return res.redirect("back");
  }
});

async function resolveOpenWaNotifScope(req, requestedStoreRaw) {
  const { id, roll, store, loginas } = req.user || {};
  if (!req.user || String(loginas) === "0") {
    return { authorized: false, status: 403, message: "Not authorized" };
  }
  const accessdata = await access(req.user);
  const rolldetail = await DataFind(`
    SELECT sr.*, r.rollType
    FROM tbl_staff_roll sr
    JOIN tbl_roll r ON sr.main_roll_id = r.id
    WHERE sr.id = ${parseInt(roll, 10) || 0}
  `);
  const isMaster =
    accessdata.logas === "master" ||
    (rolldetail.length > 0 && String(rolldetail[0].rollType || "").toLowerCase() === "master");

  const hasReadAccess =
    isMaster ||
    accessdata.mutibranch === false ||
    Boolean(accessdata.roll?.notification_setting?.includes("read")) ||
    Boolean(rolldetail.length > 0 && rolldetail[0].notification_setting && rolldetail[0].notification_setting.includes("read")) ||
    Boolean(
      rolldetail.length > 0 &&
        ((rolldetail[0].mail && rolldetail[0].mail.includes("read")) ||
          (rolldetail[0].sms && rolldetail[0].sms.includes("read")) ||
          (rolldetail[0].master && rolldetail[0].master.includes("read")) ||
          (rolldetail[0].master_setting && rolldetail[0].master_setting.includes("read")))
    );

  const hasEditAccess =
    isMaster ||
    Boolean(accessdata.roll?.notification_setting?.includes("edit")) ||
    Boolean(rolldetail.length > 0 && rolldetail[0].notification_setting && rolldetail[0].notification_setting.includes("edit")) ||
    Boolean(
      rolldetail.length > 0 &&
        ((rolldetail[0].mail && rolldetail[0].mail.includes("edit")) ||
          (rolldetail[0].sms && rolldetail[0].sms.includes("edit")))
    ) ||
    Boolean(
      accessdata.mutibranch === false &&
        rolldetail.length > 0 &&
        ((rolldetail[0].master && rolldetail[0].master.includes("edit")) ||
          (rolldetail[0].master_setting && rolldetail[0].master_setting.includes("edit")))
    );

  let assignedStoreId = parseInt(store, 10) || 0;
  if (!isMaster && assignedStoreId <= 0 && id) {
    const adminData = await DataFind(`SELECT store_ID FROM tbl_admin WHERE id = ${parseInt(id, 10) || 0}`);
    if (adminData.length > 0 && adminData[0].store_ID) {
      assignedStoreId = parseInt(adminData[0].store_ID, 10) || 0;
    }
  }

  let targetStoreId = 0;
  if (isMaster) {
    targetStoreId = parseInt(requestedStoreRaw, 10) || 0;
  } else {
    const reqNum = requestedStoreRaw !== undefined && requestedStoreRaw !== null && String(requestedStoreRaw).trim() !== ""
      ? parseInt(requestedStoreRaw, 10)
      : NaN;
    if (!isNaN(reqNum) && assignedStoreId > 0 && reqNum !== assignedStoreId) {
      return {
        authorized: false,
        status: 403,
        message: "You are not authorized to manage WhatsApp settings for another store.",
      };
    }
    targetStoreId = assignedStoreId;
  }

  return {
    authorized: true,
    isMaster,
    hasReadAccess,
    hasEditAccess,
    targetStoreId,
    assignedStoreId,
  };
}

router.get("/notificationsetting/openwa-session", auth, async (req, res) => {
  try {
    const scope = await resolveOpenWaNotifScope(req, req.query.store_id);
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }
    if (!scope.hasReadAccess) {
      return res.status(403).json({ success: false, message: "You are not authorized to inspect Open-WA sessions." });
    }

    const result = await getOpenWaSessionStatusAndQr({
      storeId: scope.targetStoreId,
      baseUrl: scope.isMaster ? req.query.base_url : undefined,
      apiKey: scope.isMaster ? req.query.api_key : undefined,
      sessionId: scope.isMaster ? req.query.session_id : undefined,
      autoStart: scope.isMaster && (req.query.auto_start === "1" || req.query.auto_start === "true"),
      createIfMissing: scope.isMaster && (req.query.create === "1" || req.query.create === "true"),
    });

    if (!scope.isMaster && result && result.sessions) {
      result.sessions = [];
    }

    return res.status(result.success ? 200 : 400).json(result);
  } catch (error) {
    console.error("Error inspecting Open-WA session:", error);
    return res.status(500).json({ success: false, message: error.message || "Failed to connect to Open-WA server." });
  }
});

router.post("/notificationsetting/openwa-session/action", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "For demo purpose we disabled crud operations!!" });
    }

    const scope = await resolveOpenWaNotifScope(req, req.body.store_id);
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }
    if (!scope.hasEditAccess) {
      return res.status(403).json({ success: false, message: "Administrative edit privileges are required to control Open-WA sessions." });
    }

    if (!scope.isMaster) {
      // Non-master users may only control their own store's session (never Master's inherited session)
      const currentCfg = await resolveOpenWaConfig(scope.targetStoreId);
      if (!currentCfg.ownSessionId) {
        return res.status(403).json({
          success: false,
          message: "Connect your own store WhatsApp number first before controlling its session.",
        });
      }
      const result = await controlOpenWaSession({
        storeId: scope.targetStoreId,
        action: req.body.action || "start",
        sessionId: currentCfg.ownSessionId,
      });
      if (result && result.sessions) result.sessions = [];
      return res.status(result.success ? 200 : 400).json(result);
    }

    const result = await controlOpenWaSession({
      storeId: scope.targetStoreId,
      action: req.body.action || "start",
      baseUrl: req.body.base_url,
      apiKey: req.body.api_key,
      sessionId: req.body.session_id,
    });

    return res.status(result.success ? 200 : 400).json(result);
  } catch (error) {
    console.error("Error controlling Open-WA session:", error);
    return res.status(500).json({ success: false, message: error.message || "Failed to execute Open-WA session action." });
  }
});

router.post("/notificationsetting/openwa-sender/connect", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "For demo purpose we disabled crud operations!!" });
    }

    const scope = await resolveOpenWaNotifScope(req, req.body.store_id);
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }
    if (!scope.hasEditAccess) {
      return res.status(403).json({ success: false, message: "You do not have permission to connect a WhatsApp sender number." });
    }

    const result = await connectOwnWhatsAppSender({
      storeId: scope.targetStoreId,
      senderPhone: req.body.sender_phone,
      countryCode: req.body.country_code,
      baseUrl: scope.isMaster ? req.body.base_url : undefined,
      apiKey: scope.isMaster ? req.body.api_key : undefined,
      isMaster: scope.isMaster,
    });

    return res.status(result.success ? 200 : 400).json(result);
  } catch (error) {
    console.error("Error connecting Open-WA sender number:", error);
    return res.status(500).json({ success: false, message: error.message || "Failed to start WhatsApp QR session." });
  }
});

router.get("/notificationsetting/openwa-sender/status", auth, async (req, res) => {
  try {
    const scope = await resolveOpenWaNotifScope(req, req.query.store_id);
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }
    if (!scope.hasReadAccess) {
      return res.status(403).json({ success: false, message: "You do not have permission to inspect WhatsApp sender status." });
    }

    const result = await pollAndActivateOpenWaSender({
      storeId: scope.targetStoreId,
      sessionId: req.query.session_id,
      expectedPhone: req.query.expected_phone,
      countryCode: req.query.country_code,
      baseUrl: scope.isMaster ? req.query.base_url : undefined,
      apiKey: scope.isMaster ? req.query.api_key : undefined,
      isMaster: scope.isMaster,
    });

    if (result && result.forbidden) {
      return res.status(403).json({ success: false, message: result.message });
    }
    return res.status(result.success ? 200 : 400).json(result);
  } catch (error) {
    console.error("Error polling Open-WA sender status:", error);
    return res.status(500).json({ success: false, message: error.message || "Failed to check WhatsApp connection status." });
  }
});

router.post("/notificationsetting/openwa-sender/pairing-code", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "For demo purpose we disabled crud operations!!" });
    }

    const scope = await resolveOpenWaNotifScope(req, req.body.store_id);
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }
    if (!scope.hasEditAccess) {
      return res.status(403).json({ success: false, message: "You do not have permission to generate a WhatsApp pairing code." });
    }

    const result = await requestOpenWaPairingCode({
      storeId: scope.targetStoreId,
      sessionId: req.body.session_id,
      senderPhone: req.body.sender_phone,
      countryCode: req.body.country_code,
      baseUrl: scope.isMaster ? req.body.base_url : undefined,
      apiKey: scope.isMaster ? req.body.api_key : undefined,
      isMaster: scope.isMaster,
    });

    if (result && result.forbidden) {
      return res.status(403).json({ success: false, message: result.message });
    }
    return res.status(result.success ? 200 : 400).json(result);
  } catch (error) {
    console.error("Error requesting Open-WA pairing code:", error);
    return res.status(500).json({ success: false, message: error.message || "Failed to generate WhatsApp pairing code." });
  }
});

router.post("/notificationsetting/openwa-sender/disconnect", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({ success: false, message: "For demo purpose we disabled crud operations!!" });
    }

    const scope = await resolveOpenWaNotifScope(req, req.body.store_id);
    if (!scope.authorized) {
      return res.status(scope.status || 403).json({ success: false, message: scope.message });
    }
    if (!scope.hasEditAccess) {
      return res.status(403).json({ success: false, message: "You do not have permission to disconnect a WhatsApp sender." });
    }

    const result = await disconnectOwnWhatsAppSender({
      storeId: scope.targetStoreId,
      deleteSession: req.body.delete_session !== false && req.body.delete_session !== "0",
      baseUrl: scope.isMaster ? req.body.base_url : undefined,
      apiKey: scope.isMaster ? req.body.api_key : undefined,
      isMaster: scope.isMaster,
    });

    return res.status(result.success ? 200 : 400).json(result);
  } catch (error) {
    console.error("Error disconnecting Open-WA sender:", error);
    return res.status(500).json({ success: false, message: error.message || "Failed to disconnect WhatsApp sender." });
  }
});

router.post("/notificationsetting/reset", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({
        success: false,
        message: "For demo purpose we disabled crud operations!!",
      });
    }

    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0) {
      return res.status(403).json({ success: false, message: "Not authorized" });
    }

    const rolldetail = await DataFind(`
      SELECT sr.*, r.rollType
      FROM tbl_staff_roll sr
      JOIN tbl_roll r ON sr.main_roll_id = r.id
      WHERE sr.id = ${roll}
    `);
    const isMaster = rolldetail.length > 0 && rolldetail[0].rollType === "master";

    let targetStoreId = parseInt(req.body.store_id, 10) || 0;
    if (!isMaster) {
      let userStore = store;
      if (!userStore || userStore === " " || userStore === "") {
        const adminData = await DataFind(`SELECT store_ID FROM tbl_admin WHERE id = ${id}`);
        if (adminData.length > 0) userStore = adminData[0].store_ID;
      }
      targetStoreId = parseInt(userStore, 10) || 0;
    }

    if (targetStoreId <= 0) {
      return res.status(400).json({
        success: false,
        message: "Global defaults cannot be deleted; use Enable All / Disable All instead.",
      });
    }

    await resetStoreNotificationSettings(targetStoreId);
    return res.status(200).json({
      success: true,
      message: "Store override removed. Now inheriting Global Default Notification Settings.",
    });
  } catch (error) {
    console.error("Error resetting notification settings:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

router.post("/notificationsetting/test", auth, async (req, res) => {
  try {
    const { loginas } = req.user;
    if (loginas == 0) {
      return res.status(403).json({ success: false, message: "Not authorized" });
    }

    const storeId = parseInt(req.body.store_id, 10) || 0;
    const channel = String(req.body.channel || "email").toLowerCase();
    const recipient = String(req.body.recipient || "").trim();

    const result = await sendTestNotification({ storeId, channel, recipient });
    return res.status(result.success ? 200 : 400).json(result);
  } catch (error) {
    console.error("Error sending test notification:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to send test notification",
    });
  }
});

// <<<<<<<<<<<<<<<<<<< Customer Notification Templates Editor >>>>>>>>>>>>>>>>>>
router.get("/notification-templates", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0) {
      req.flash("error", "You Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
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

    const isMaster = rolldetail.length > 0 && rolldetail[0].rollType === "master";
    const hasReadAccess =
      isMaster ||
      accessdata.mutibranch === false ||
      (accessdata.roll?.notification_templates?.includes("read")) ||
      (rolldetail.length > 0 && rolldetail[0].notification_templates && rolldetail[0].notification_templates.includes("read")) ||
      (rolldetail.length > 0 &&
        ((rolldetail[0].mail && rolldetail[0].mail.includes("read")) ||
          (rolldetail[0].sms && rolldetail[0].sms.includes("read")) ||
          (rolldetail[0].master && rolldetail[0].master.includes("read")) ||
          (rolldetail[0].master_setting && rolldetail[0].master_setting.includes("read"))));

    if (!hasReadAccess) {
      req.flash("error", "You Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }

    const hasEditPermission =
      isMaster ||
      (accessdata.roll?.notification_templates?.includes("edit")) ||
      (rolldetail.length > 0 && rolldetail[0].notification_templates && rolldetail[0].notification_templates.includes("edit")) ||
      (accessdata.mutibranch === false &&
        (rolldetail.length > 0 &&
          ((rolldetail[0].mail && rolldetail[0].mail.includes("edit")) ||
            (rolldetail[0].sms && rolldetail[0].sms.includes("edit")) ||
            (rolldetail[0].master && rolldetail[0].master.includes("edit")) ||
            (rolldetail[0].master_setting && rolldetail[0].master_setting.includes("edit")))));

    const stores = await DataFind(
      "SELECT id, name, city FROM tbl_store WHERE delete_flage=0 AND status=1 ORDER BY id ASC"
    );

    let targetStoreId = 0;
    if (isMaster) {
      if (req.query.store_id !== undefined && req.query.store_id !== "") {
        targetStoreId = parseInt(req.query.store_id, 10) || 0;
      } else {
        targetStoreId = 0;
      }
    } else {
      let assignedStore = store;
      if (!assignedStore || assignedStore === " " || assignedStore === "" || assignedStore == 0) {
        const adminData = await DataFind(`SELECT store_ID FROM tbl_admin WHERE id = ${id}`);
        if (adminData.length > 0 && adminData[0].store_ID) {
          assignedStore = adminData[0].store_ID;
        }
      }
      targetStoreId = parseInt(assignedStore, 10) || (stores[0] ? stores[0].id : 0);
    }

    let storeData = null;
    if (targetStoreId > 0) {
      const sRows = await DataFind(`SELECT * FROM tbl_store WHERE id = ${targetStoreId} LIMIT 1`);
      if (sRows.length > 0) storeData = sRows[0];
    }

    const notifSettings = await getEffectiveNotificationSettings(targetStoreId);

    return res.render("notification_templates", {
      targetStoreId,
      storeData,
      stores,
      isMaster,
      canEdit: hasEditPermission,
      notifSettings,
      notificationEvents: NOTIFICATION_EVENTS,
      templateVariables: TEMPLATE_VARIABLES,
      accessdata,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("Error loading notification templates:", error);
    req.flash("error", "Error loading notification templates");
    return res.redirect(req.get("Referrer") || "/");
  }
});

router.post("/notification-templates", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "For demo purpose we disabled crud operations!!");
      return res.redirect(req.get("Referrer") || "/");
    }

    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0) {
      req.flash("error", "You Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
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

    const isMaster = rolldetail.length > 0 && rolldetail[0].rollType === "master";
    const hasEditPermission =
      isMaster ||
      (accessdata.roll?.notification_templates?.includes("edit")) ||
      (rolldetail.length > 0 && rolldetail[0].notification_templates && rolldetail[0].notification_templates.includes("edit")) ||
      (accessdata.mutibranch === false &&
        (rolldetail.length > 0 &&
          ((rolldetail[0].mail && rolldetail[0].mail.includes("edit")) ||
            (rolldetail[0].sms && rolldetail[0].sms.includes("edit")) ||
            (rolldetail[0].master && rolldetail[0].master.includes("edit")) ||
            (rolldetail[0].master_setting && rolldetail[0].master_setting.includes("edit")))));

    if (!hasEditPermission) {
      req.flash("error", "You Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }
    let targetStoreId = parseInt(req.body.target_store_id, 10) || 0;

    if (!isMaster) {
      let userStore = store;
      if (!userStore || userStore === " " || userStore === "") {
        const adminData = await DataFind(`SELECT store_ID FROM tbl_admin WHERE id = ${id}`);
        if (adminData.length > 0) userStore = adminData[0].store_ID;
      }
      targetStoreId = parseInt(userStore, 10) || 0;
    }

    const saved = await saveNotificationTemplates(targetStoreId, req.body, req);
    if (!saved) {
      req.flash("error", "Failed to save notification templates");
      return res.redirect(`/tool/notification-templates?store_id=${targetStoreId}`);
    }

    req.flash("success", "WhatsApp, SMS & Email Notification Templates Saved Successfully!");
    return res.redirect(`/tool/notification-templates?store_id=${targetStoreId}`);
  } catch (error) {
    console.error("Error saving notification templates:", error);
    req.flash("error", "Error saving notification templates");
    return res.redirect("back");
  }
});

router.post("/notification-templates/reset", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({
        success: false,
        message: "For demo purpose we disabled crud operations!!",
      });
    }

    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);
    if (loginas == 0) {
      return res.status(403).json({ success: false, message: "Not authorized" });
    }

    const rolldetail = await DataFind(`
      SELECT sr.*, r.rollType
      FROM tbl_staff_roll sr
      JOIN tbl_roll r ON sr.main_roll_id = r.id
      WHERE sr.id = ${roll}
    `);
    const isMaster = rolldetail.length > 0 && rolldetail[0].rollType === "master";

    let targetStoreId = parseInt(req.body.store_id, 10) || 0;
    if (!isMaster) {
      let userStore = store;
      if (!userStore || userStore === " " || userStore === "") {
        const adminData = await DataFind(`SELECT store_ID FROM tbl_admin WHERE id = ${id}`);
        if (adminData.length > 0) userStore = adminData[0].store_ID;
      }
      targetStoreId = parseInt(userStore, 10) || 0;
    }

    const eventKey = req.body.event_key ? String(req.body.event_key).trim() : "all";
    await resetNotificationTemplates(targetStoreId, eventKey, req);

    return res.status(200).json({
      success: true,
      message: eventKey === "all"
        ? "All notification templates reset to default."
        : `Template for '${eventKey}' reset to default.`,
    });
  } catch (error) {
    console.error("Error resetting notification templates:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// <<<<<<<<<<<<<<<<<<< Pick-up Settings (Days & Time Windows) >>>>>>>>>>>>>>>>>>
async function resolvePickupSettingsScope(req) {
  const { id, store, loginas } = req.user || {};
  const accessdata = await access(req.user);

  if (!req.user || String(loginas) === "0" || accessdata.logas === "custmor") {
    return {
      authorized: false,
      accessdata,
      isMaster: false,
      ismulty: false,
      canRead: false,
      canWrite: false,
      canEdit: false,
      canDelete: false,
      assignedStoreId: 0,
    };
  }

  const isMaster =
    accessdata.logas === "master" ||
    String(accessdata.roll?.rollType || "").toLowerCase() === "master";

  const permTokens = String(accessdata.roll?.pickup_settings || "")
    .split(",")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);

  const canRead = isMaster || permTokens.includes("read");
  const canWrite = isMaster || permTokens.includes("write");
  const canEdit = isMaster || permTokens.includes("edit");
  const canDelete = isMaster || permTokens.includes("delete");

  let assignedStoreId = parseInt(store, 10) || 0;
  if (assignedStoreId <= 0 && accessdata.topbardata && accessdata.topbardata.store_ID) {
    assignedStoreId = parseInt(accessdata.topbardata.store_ID, 10) || 0;
  }
  if (!isMaster && assignedStoreId <= 0 && id) {
    const adminRows = await mySqlQury(
      "SELECT store_ID FROM tbl_admin WHERE id = ? LIMIT 1",
      [parseInt(id, 10) || 0]
    );
    if (adminRows.length > 0 && adminRows[0].store_ID) {
      assignedStoreId = parseInt(adminRows[0].store_ID, 10) || 0;
    }
  }

  const ismulty = Boolean(isMaster && accessdata.mutibranch);

  return {
    authorized: true,
    accessdata,
    isMaster,
    ismulty,
    canRead,
    canWrite,
    canEdit,
    canDelete,
    assignedStoreId,
  };
}

async function resolveTargetPickupStoreId(scope, requestedStoreId) {
  if (!scope.isMaster) {
    if (scope.assignedStoreId > 0) return scope.assignedStoreId;
    const firstStore = await mySqlQury(
      "SELECT id FROM tbl_store WHERE (delete_flage = 0 OR delete_flage IS NULL) AND status = 1 ORDER BY id ASC LIMIT 1"
    );
    return firstStore.length > 0 ? Number(firstStore[0].id) : 0;
  }

  const parsed = parseInt(requestedStoreId, 10);
  if (!isNaN(parsed) && parsed > 0) {
    return parsed;
  }
  if (scope.assignedStoreId > 0) return scope.assignedStoreId;
  const firstStore = await mySqlQury(
    "SELECT id FROM tbl_store WHERE (delete_flage = 0 OR delete_flage IS NULL) AND status = 1 ORDER BY id ASC LIMIT 1"
  );
  return firstStore.length > 0 ? Number(firstStore[0].id) : 0;
}

function normalizePickupStatusInput(raw) {
  if (raw === undefined || raw === null || raw === "") return 1;
  const s = String(raw).trim().toLowerCase();
  return s === "1" || s === "true" || s === "on" || s === "active" ? 1 : 0;
}

function parseSubmittedPickupSlots(body) {
  if (!body || typeof body !== "object") return [];
  if (Array.isArray(body.slots)) {
    return body.slots;
  }
  if (typeof body.slots === "string" && body.slots.trim() !== "") {
    try {
      const parsed = JSON.parse(body.slots);
      if (Array.isArray(parsed)) return parsed;
    } catch (_) {
      return [];
    }
  }
  if (body.start_time !== undefined || body.end_time !== undefined) {
    if (Array.isArray(body.start_time) || Array.isArray(body.end_time)) {
      const starts = Array.isArray(body.start_time) ? body.start_time : [body.start_time];
      const ends = Array.isArray(body.end_time) ? body.end_time : [body.end_time];
      const len = Math.max(starts.length, ends.length);
      const out = [];
      for (let i = 0; i < len; i++) {
        out.push({ start_time: starts[i], end_time: ends[i] });
      }
      return out;
    }
    return [{ start_time: body.start_time, end_time: body.end_time }];
  }
  return [];
}

router.get("/pickup-settings", auth, async (req, res) => {
  try {
    await ensurePickupSettingsSchema();
    const scope = await resolvePickupSettingsScope(req);

    if (!scope.authorized || !scope.canRead) {
      req.flash("error", "You Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }

    const stores = await mySqlQury(
      "SELECT id, name, city FROM tbl_store WHERE (delete_flage = 0 OR delete_flage IS NULL) AND status = 1 ORDER BY id ASC"
    );

    const defaultStoreId =
      scope.assignedStoreId > 0
        ? scope.assignedStoreId
        : (stores.length > 0 ? Number(stores[0].id) : 0);

    return res.render("pickup_settings", {
      accessdata: scope.accessdata,
      isMaster: scope.isMaster,
      ismulty: scope.ismulty,
      stores: stores || [],
      assignedStoreId: defaultStoreId,
      pickupDays: PICKUP_DAYS,
      timeSlots: TIME_SLOTS,
      canWrite: scope.canWrite,
      canEdit: scope.canEdit,
      canDelete: scope.canDelete,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("Error loading pickup settings:", error);
    req.flash("error", "Error loading pick-up settings");
    return res.redirect(req.get("Referrer") || "/");
  }
});

router.get("/pickup-settings/data", auth, async (req, res) => {
  try {
    await ensurePickupSettingsSchema();
    const scope = await resolvePickupSettingsScope(req);
    const draw = parseInt(req.query.draw, 10) || 1;
    const start = Math.max(0, parseInt(req.query.start, 10) || 0);
    const length = parseInt(req.query.length, 10) || 100;

    if (!scope.authorized || !scope.canRead) {
      return res.status(403).json({
        draw,
        recordsTotal: 0,
        recordsFiltered: 0,
        data: [],
        error: "You are not authorized to view pick-up settings.",
      });
    }

    const sqlParams = [];
    let whereSql = "";
    if (!scope.isMaster && scope.assignedStoreId > 0) {
      whereSql = "WHERE ps.store_id = ?";
      sqlParams.push(Number(scope.assignedStoreId));
    }

    const rawRows = await mySqlQury(
      `SELECT ps.id, ps.store_id, ps.day_of_week, ps.day_name, ps.start_time, ps.end_time, ps.status,
              ps.created_at, ps.updated_at, IFNULL(s.name, '') AS store_name
       FROM tbl_pickup_settings ps
       LEFT JOIN tbl_store s ON s.id = ps.store_id
       ${whereSql}
       ORDER BY CASE WHEN ps.day_of_week = 0 THEN 7 ELSE ps.day_of_week END ASC,
                ps.store_id ASC, ps.start_time ASC, ps.end_time ASC, ps.id ASC`,
      sqlParams
    );

    const groupMap = new Map();
    for (const row of rawRows || []) {
      const storeId = Number(row.store_id) || 0;
      const dayOfWeek = Number(row.day_of_week);
      const key = `${storeId}_${dayOfWeek}`;
      if (!groupMap.has(key)) {
        groupMap.set(key, {
          group_key: key,
          primary_id: Number(row.id),
          store_id: storeId,
          store_name:
            row.store_name ||
            (storeId === 0 ? "Global Default" : `Store #${storeId}`),
          day_of_week: dayOfWeek,
          day_sort: dayOfWeek === 0 ? 7 : dayOfWeek,
          day_name: row.day_name || "",
          slots: [],
          active_count: 0,
          slot_count: 0,
          status: 0,
          earliest_start: row.start_time || "",
          canEdit: scope.canEdit,
          canDelete: scope.canDelete,
        });
      }
      const grp = groupMap.get(key);
      const isActive = Number(row.status) === 1 ? 1 : 0;
      const startLabel = formatTime12h(row.start_time);
      const endLabel = formatTime12h(row.end_time);
      grp.slots.push({
        id: Number(row.id),
        start_time: row.start_time,
        end_time: row.end_time,
        start_time_label: startLabel,
        end_time_label: endLabel,
        window_label: `${startLabel} – ${endLabel}`,
        status: isActive,
      });
      grp.slot_count += 1;
      if (isActive === 1) grp.active_count += 1;
    }

    const allGroups = Array.from(groupMap.values()).map((grp) => {
      grp.status = grp.active_count > 0 ? 1 : 0;
      grp.earliest_start = grp.slots[0] ? grp.slots[0].start_time : "";
      return grp;
    });

    const recordsTotal = allGroups.length;

    const storeFilterRaw = req.query.store_filter;
    const dayFilterRaw = req.query.day_filter;
    const statusFilterRaw = req.query.status_filter;
    const searchValue = String(
      (req.query.search && req.query.search.value) ||
        req.query["search[value]"] ||
        ""
    )
      .trim()
      .toLowerCase();

    let filtered = allGroups.filter((grp) => {
      if (
        scope.isMaster &&
        storeFilterRaw !== undefined &&
        storeFilterRaw !== "" &&
        storeFilterRaw !== "all"
      ) {
        const sId = parseInt(storeFilterRaw, 10);
        if (!isNaN(sId) && sId > 0 && grp.store_id !== sId) return false;
      }

      if (
        dayFilterRaw !== undefined &&
        dayFilterRaw !== "" &&
        dayFilterRaw !== "all"
      ) {
        const dNum = parseInt(dayFilterRaw, 10);
        if (!isNaN(dNum) && dNum >= 0 && dNum <= 6 && grp.day_of_week !== dNum) {
          return false;
        }
      }

      if (statusFilterRaw === "1" || statusFilterRaw === "0") {
        if (grp.status !== Number(statusFilterRaw)) return false;
      }

      if (searchValue) {
        const haystack = [
          grp.day_name,
          grp.store_name,
          ...grp.slots.flatMap((s) => [
            s.start_time,
            s.end_time,
            s.start_time_label,
            s.end_time_label,
            s.window_label,
          ]),
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(searchValue)) return false;
      }

      return true;
    });

    const orderColRaw =
      req.query["order[0][column]"] !== undefined
        ? req.query["order[0][column]"]
        : req.query.order && req.query.order[0]
        ? req.query.order[0].column
        : undefined;
    const orderDir =
      String(
        req.query["order[0][dir]"] ||
          (req.query.order && req.query.order[0] ? req.query.order[0].dir : "asc")
      ).toLowerCase() === "desc"
        ? -1
        : 1;

    filtered.sort((a, b) => {
      if (orderColRaw === "1") {
        return (a.day_sort - b.day_sort) * orderDir || a.store_name.localeCompare(b.store_name);
      }
      if (orderColRaw === "2") {
        return (
          a.earliest_start.localeCompare(b.earliest_start) * orderDir ||
          a.day_sort - b.day_sort
        );
      }
      if (orderColRaw === "3") {
        return a.store_name.localeCompare(b.store_name) * orderDir || a.day_sort - b.day_sort;
      }
      if (orderColRaw === "4") {
        return (a.status - b.status) * orderDir || a.day_sort - b.day_sort;
      }
      return a.day_sort - b.day_sort || a.store_name.localeCompare(b.store_name);
    });

    const recordsFiltered = filtered.length;
    const pageRows = length > 0 ? filtered.slice(start, start + length) : filtered;

    return res.status(200).json({
      draw,
      recordsTotal,
      recordsFiltered,
      data: pageRows,
    });
  } catch (error) {
    console.error("Error fetching pickup settings data:", error);
    return res.status(500).json({
      draw: parseInt(req.query.draw, 10) || 1,
      recordsTotal: 0,
      recordsFiltered: 0,
      data: [],
      error: error.message || "Failed to load pick-up settings",
    });
  }
});

router.get("/pickup-settings/day", auth, async (req, res) => {
  try {
    await ensurePickupSettingsSchema();
    const scope = await resolvePickupSettingsScope(req);
    if (!scope.authorized || !scope.canRead) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to view pick-up schedules.",
      });
    }

    const dayNum = parseInt(req.query.day_of_week, 10);
    if (isNaN(dayNum) || dayNum < 0 || dayNum > 6) {
      return res.status(400).json({ success: false, message: "Invalid pick-up day." });
    }

    const targetStoreId = await resolveTargetPickupStoreId(scope, req.query.store_id);
    if (
      !scope.isMaster &&
      scope.assignedStoreId > 0 &&
      Number(targetStoreId) !== Number(scope.assignedStoreId)
    ) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to view another store's pick-up schedule.",
      });
    }

    const rows = await mySqlQury(
      `SELECT id, store_id, day_of_week, day_name, start_time, end_time, status
       FROM tbl_pickup_settings
       WHERE store_id = ? AND day_of_week = ?
       ORDER BY start_time ASC, end_time ASC, id ASC`,
      [targetStoreId, dayNum]
    );

    const slots = (rows || []).map((r) => ({
      id: Number(r.id),
      start_time: r.start_time,
      end_time: r.end_time,
      start_time_label: formatTime12h(r.start_time),
      end_time_label: formatTime12h(r.end_time),
      window_label: `${formatTime12h(r.start_time)} – ${formatTime12h(r.end_time)}`,
      status: Number(r.status) === 1 ? 1 : 0,
    }));

    const dayMeta = PICKUP_DAYS.find((d) => d.value === dayNum);
    const activeCount = slots.filter((s) => s.status === 1).length;

    return res.status(200).json({
      success: true,
      store_id: targetStoreId,
      day_of_week: dayNum,
      day_name: (rows[0] && rows[0].day_name) || (dayMeta ? dayMeta.name : ""),
      status: slots.length > 0 ? (activeCount > 0 ? 1 : 0) : 1,
      slots,
    });
  } catch (error) {
    console.error("Error fetching day pickup settings:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to load day pick-up schedule.",
    });
  }
});

router.post("/pickup-settings/create", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({
        success: false,
        message: "For demo purpose we disabled crud operations!!",
      });
    }

    await ensurePickupSettingsSchema();
    const scope = await resolvePickupSettingsScope(req);
    if (!scope.authorized || !scope.canWrite) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to add pick-up schedules.",
      });
    }

    const submittedSlots = parseSubmittedPickupSlots(req.body);
    const batchValidation = validatePickupSlotsBatch({
      day_of_week: req.body.day_of_week,
      slots: submittedSlots,
    });
    if (!batchValidation.valid) {
      return res.status(400).json({ success: false, message: batchValidation.message });
    }

    const targetStoreId = await resolveTargetPickupStoreId(scope, req.body.store_id);
    if (scope.ismulty && targetStoreId <= 0) {
      return res.status(400).json({
        success: false,
        message: "Please select a valid store.",
      });
    }

    for (const slot of batchValidation.slots) {
      const duplicate = await findConflictingPickupSlot({
        storeId: targetStoreId,
        dayOfWeek: batchValidation.day_of_week,
        startTime: slot.start_time,
        endTime: slot.end_time,
      });
      if (duplicate) {
        return res.status(409).json({
          success: false,
          message: `An identical ${duplicate.day_name} slot (${duplicate.windowLabel}) already exists for this store.`,
        });
      }
    }

    const statusVal = normalizePickupStatusInput(req.body.status);
    const insertedIds = [];
    const dbConn = await conn.promise().getConnection();
    try {
      await dbConn.beginTransaction();
      for (const slot of batchValidation.slots) {
        const [insertRes] = await dbConn.query(
          `INSERT INTO tbl_pickup_settings (store_id, day_of_week, day_name, start_time, end_time, status)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            targetStoreId,
            batchValidation.day_of_week,
            batchValidation.day_name,
            slot.start_time,
            slot.end_time,
            statusVal,
          ]
        );
        if (insertRes && insertRes.insertId) {
          insertedIds.push(insertRes.insertId);
        }
      }
      await dbConn.commit();
    } catch (txErr) {
      await dbConn.rollback();
      throw txErr;
    } finally {
      dbConn.release();
    }

    const count = batchValidation.slots.length;
    const msg =
      count === 1
        ? `Pick-up window (${batchValidation.day_name}, ${batchValidation.slots[0].windowLabel}) added successfully.`
        : `${count} pick-up time slots for ${batchValidation.day_name} added successfully.`;

    return res.status(200).json({
      success: true,
      id: insertedIds[0] || 0,
      ids: insertedIds,
      count,
      message: msg,
    });
  } catch (error) {
    console.error("Error creating pickup setting:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to add pick-up schedule.",
    });
  }
});

router.post("/pickup-settings/update/:id", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({
        success: false,
        message: "For demo purpose we disabled crud operations!!",
      });
    }

    await ensurePickupSettingsSchema();
    const scope = await resolvePickupSettingsScope(req);
    if (!scope.authorized || !scope.canEdit) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to edit pick-up schedules.",
      });
    }

    const slotId = parseInt(req.params.id, 10);
    if (isNaN(slotId) || slotId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid pick-up schedule ID." });
    }

    const existingRows = await mySqlQury(
      "SELECT * FROM tbl_pickup_settings WHERE id = ? LIMIT 1",
      [slotId]
    );
    if (!existingRows || existingRows.length === 0) {
      return res.status(404).json({ success: false, message: "Pick-up schedule not found." });
    }
    const existing = existingRows[0];

    if (
      !scope.isMaster &&
      scope.assignedStoreId > 0 &&
      Number(existing.store_id) !== Number(scope.assignedStoreId)
    ) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to modify another store's pick-up schedule.",
      });
    }

    const submittedSlots = parseSubmittedPickupSlots(req.body);
    const batchValidation = validatePickupSlotsBatch({
      day_of_week: req.body.day_of_week,
      slots: submittedSlots,
    });
    if (!batchValidation.valid) {
      return res.status(400).json({ success: false, message: batchValidation.message });
    }

    if (batchValidation.slots.length > 1 && !scope.canWrite) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to add additional pick-up slots.",
      });
    }

    const targetStoreId = scope.isMaster
      ? await resolveTargetPickupStoreId(scope, req.body.store_id || existing.store_id)
      : Number(existing.store_id);

    for (const slot of batchValidation.slots) {
      const duplicate = await findConflictingPickupSlot({
        storeId: targetStoreId,
        dayOfWeek: batchValidation.day_of_week,
        startTime: slot.start_time,
        endTime: slot.end_time,
        excludeId: slotId,
      });
      if (duplicate) {
        return res.status(409).json({
          success: false,
          message: `An identical ${duplicate.day_name} slot (${duplicate.windowLabel}) already exists for this store.`,
        });
      }
    }

    const statusVal = normalizePickupStatusInput(req.body.status);
    const primarySlot = batchValidation.slots[0];
    const extraSlots = batchValidation.slots.slice(1);
    const createdIds = [];

    const dbConn = await conn.promise().getConnection();
    try {
      await dbConn.beginTransaction();
      await dbConn.query(
        `UPDATE tbl_pickup_settings
         SET store_id = ?, day_of_week = ?, day_name = ?, start_time = ?, end_time = ?, status = ?
         WHERE id = ?`,
        [
          targetStoreId,
          batchValidation.day_of_week,
          batchValidation.day_name,
          primarySlot.start_time,
          primarySlot.end_time,
          statusVal,
          slotId,
        ]
      );

      for (const extra of extraSlots) {
        const [insRes] = await dbConn.query(
          `INSERT INTO tbl_pickup_settings (store_id, day_of_week, day_name, start_time, end_time, status)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            targetStoreId,
            batchValidation.day_of_week,
            batchValidation.day_name,
            extra.start_time,
            extra.end_time,
            statusVal,
          ]
        );
        if (insRes && insRes.insertId) {
          createdIds.push(insRes.insertId);
        }
      }
      await dbConn.commit();
    } catch (txErr) {
      await dbConn.rollback();
      throw txErr;
    } finally {
      dbConn.release();
    }

    const msg =
      extraSlots.length === 0
        ? `Pick-up window (${batchValidation.day_name}, ${primarySlot.windowLabel}) updated successfully.`
        : `Updated ${batchValidation.day_name} schedule and added ${extraSlots.length} new time ${extraSlots.length === 1 ? "slot" : "slots"}.`;

    return res.status(200).json({
      success: true,
      id: slotId,
      createdIds,
      count: batchValidation.slots.length,
      message: msg,
    });
  } catch (error) {
    console.error("Error updating pickup setting:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to update pick-up schedule.",
    });
  }
});

router.post("/pickup-settings/delete/:id", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({
        success: false,
        message: "For demo purpose we disabled crud operations!!",
      });
    }

    await ensurePickupSettingsSchema();
    const scope = await resolvePickupSettingsScope(req);
    if (!scope.authorized || !scope.canDelete) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to delete pick-up schedules.",
      });
    }

    const slotId = parseInt(req.params.id, 10);
    if (isNaN(slotId) || slotId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid pick-up schedule ID." });
    }

    const existingRows = await mySqlQury(
      "SELECT * FROM tbl_pickup_settings WHERE id = ? LIMIT 1",
      [slotId]
    );
    if (!existingRows || existingRows.length === 0) {
      return res.status(404).json({ success: false, message: "Pick-up schedule not found." });
    }
    const existing = existingRows[0];

    if (
      !scope.isMaster &&
      scope.assignedStoreId > 0 &&
      Number(existing.store_id) !== Number(scope.assignedStoreId)
    ) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to delete another store's pick-up schedule.",
      });
    }

    await mySqlQury("DELETE FROM tbl_pickup_settings WHERE id = ?", [slotId]);

    return res.status(200).json({
      success: true,
      id: slotId,
      message: `Pick-up window (${existing.day_name}, ${formatTime12h(existing.start_time)} – ${formatTime12h(existing.end_time)}) deleted successfully.`,
    });
  } catch (error) {
    console.error("Error deleting pickup setting:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to delete pick-up schedule.",
    });
  }
});

router.post("/pickup-settings/update-day", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({
        success: false,
        message: "For demo purpose we disabled crud operations!!",
      });
    }

    await ensurePickupSettingsSchema();
    const scope = await resolvePickupSettingsScope(req);
    if (!scope.authorized || !scope.canEdit) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to edit pick-up schedules.",
      });
    }

    const origDayRaw =
      req.body.orig_day_of_week !== undefined && req.body.orig_day_of_week !== ""
        ? req.body.orig_day_of_week
        : req.body.day_of_week;
    const origDay = parseInt(origDayRaw, 10);
    if (isNaN(origDay) || origDay < 0 || origDay > 6) {
      return res.status(400).json({ success: false, message: "Invalid original pick-up day." });
    }

    const origStoreId = scope.isMaster
      ? await resolveTargetPickupStoreId(scope, req.body.orig_store_id || req.body.store_id)
      : await resolveTargetPickupStoreId(scope, scope.assignedStoreId);

    const targetStoreId = scope.isMaster
      ? await resolveTargetPickupStoreId(scope, req.body.store_id || origStoreId)
      : origStoreId;

    if (
      !scope.isMaster &&
      scope.assignedStoreId > 0 &&
      (Number(origStoreId) !== Number(scope.assignedStoreId) ||
        Number(targetStoreId) !== Number(scope.assignedStoreId))
    ) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to modify another store's pick-up schedule.",
      });
    }

    const submittedSlots = parseSubmittedPickupSlots(req.body);
    const batchValidation = validatePickupSlotsBatch({
      day_of_week: req.body.day_of_week,
      slots: submittedSlots,
    });
    if (!batchValidation.valid) {
      return res.status(400).json({ success: false, message: batchValidation.message });
    }

    const existingOrigRows = await mySqlQury(
      "SELECT id, start_time, end_time FROM tbl_pickup_settings WHERE store_id = ? AND day_of_week = ?",
      [origStoreId, origDay]
    );
    const existingOrigIdSet = new Set((existingOrigRows || []).map((r) => Number(r.id)));

    const reconciledSlots = batchValidation.slots.map((slot, idx) => {
      const rawId = submittedSlots[idx] && submittedSlots[idx].id ? parseInt(submittedSlots[idx].id, 10) : null;
      const keepId = rawId && existingOrigIdSet.has(rawId) ? rawId : null;
      return { ...slot, keepId };
    });

    const keptIdSet = new Set(reconciledSlots.map((s) => s.keepId).filter(Boolean));
    const toDeleteIds = [...existingOrigIdSet].filter((id) => !keptIdSet.has(id));
    const toInsertSlots = reconciledSlots.filter((s) => !s.keepId);
    const toUpdateSlots = reconciledSlots.filter((s) => Boolean(s.keepId));

    if (toInsertSlots.length > 0 && !scope.canWrite) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to add new pick-up time slots.",
      });
    }
    if (toDeleteIds.length > 0 && !scope.canDelete) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to remove existing pick-up time slots.",
      });
    }

    // If moving to another day/store, ensure no exact duplicates already exist on the destination
    const movingGroup =
      Number(targetStoreId) !== Number(origStoreId) ||
      Number(batchValidation.day_of_week) !== Number(origDay);
    if (movingGroup) {
      const targetExisting = await mySqlQury(
        "SELECT id, start_time, end_time FROM tbl_pickup_settings WHERE store_id = ? AND day_of_week = ?",
        [targetStoreId, batchValidation.day_of_week]
      );
      const targetKeys = new Set(
        (targetExisting || []).map((r) => `${String(r.start_time).slice(0, 5)}-${String(r.end_time).slice(0, 5)}`)
      );
      for (const s of reconciledSlots) {
        if (targetKeys.has(`${s.start_time}-${s.end_time}`)) {
          return res.status(409).json({
            success: false,
            message: `An identical ${batchValidation.day_name} slot (${s.windowLabel}) already exists for this store.`,
          });
        }
      }
    }

    const statusVal = normalizePickupStatusInput(req.body.status);
    const createdIds = [];
    const dbConn = await conn.promise().getConnection();
    try {
      await dbConn.beginTransaction();

      if (toDeleteIds.length > 0) {
        await dbConn.query(
          `DELETE FROM tbl_pickup_settings WHERE store_id = ? AND id IN (${toDeleteIds.map(() => "?").join(",")})`,
          [origStoreId, ...toDeleteIds]
        );
      }

      for (const s of toUpdateSlots) {
        await dbConn.query(
          `UPDATE tbl_pickup_settings
           SET store_id = ?, day_of_week = ?, day_name = ?, start_time = ?, end_time = ?, status = ?
           WHERE id = ?`,
          [
            targetStoreId,
            batchValidation.day_of_week,
            batchValidation.day_name,
            s.start_time,
            s.end_time,
            statusVal,
            s.keepId,
          ]
        );
      }

      for (const s of toInsertSlots) {
        const [insRes] = await dbConn.query(
          `INSERT INTO tbl_pickup_settings (store_id, day_of_week, day_name, start_time, end_time, status)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            targetStoreId,
            batchValidation.day_of_week,
            batchValidation.day_name,
            s.start_time,
            s.end_time,
            statusVal,
          ]
        );
        if (insRes && insRes.insertId) {
          createdIds.push(insRes.insertId);
        }
      }

      await dbConn.commit();
    } catch (txErr) {
      await dbConn.rollback();
      throw txErr;
    } finally {
      dbConn.release();
    }

    return res.status(200).json({
      success: true,
      store_id: targetStoreId,
      day_of_week: batchValidation.day_of_week,
      updatedCount: toUpdateSlots.length,
      insertedCount: createdIds.length,
      deletedCount: toDeleteIds.length,
      createdIds,
      message: `${batchValidation.day_name} schedule updated (${reconciledSlots.length} time ${reconciledSlots.length === 1 ? "slot" : "slots"}).`,
    });
  } catch (error) {
    console.error("Error updating day pickup settings:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to update pick-up schedule.",
    });
  }
});

router.post("/pickup-settings/delete-day", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({
        success: false,
        message: "For demo purpose we disabled crud operations!!",
      });
    }

    await ensurePickupSettingsSchema();
    const scope = await resolvePickupSettingsScope(req);
    if (!scope.authorized || !scope.canDelete) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to delete pick-up schedules.",
      });
    }

    const dayNum = parseInt(req.body.day_of_week, 10);
    if (isNaN(dayNum) || dayNum < 0 || dayNum > 6) {
      return res.status(400).json({ success: false, message: "Invalid pick-up day." });
    }

    const targetStoreId = scope.isMaster
      ? await resolveTargetPickupStoreId(scope, req.body.store_id)
      : await resolveTargetPickupStoreId(scope, scope.assignedStoreId);

    if (
      !scope.isMaster &&
      scope.assignedStoreId > 0 &&
      Number(targetStoreId) !== Number(scope.assignedStoreId)
    ) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to delete another store's pick-up schedule.",
      });
    }

    const existingRows = await mySqlQury(
      "SELECT id, day_name FROM tbl_pickup_settings WHERE store_id = ? AND day_of_week = ?",
      [targetStoreId, dayNum]
    );
    if (!existingRows || existingRows.length === 0) {
      return res.status(404).json({ success: false, message: "No pick-up schedule found for this day." });
    }

    const dayName = existingRows[0].day_name || "Day";
    const delRes = await mySqlQury(
      "DELETE FROM tbl_pickup_settings WHERE store_id = ? AND day_of_week = ?",
      [targetStoreId, dayNum]
    );

    const deletedCount = delRes && delRes.affectedRows ? delRes.affectedRows : existingRows.length;
    return res.status(200).json({
      success: true,
      deletedCount,
      message: `Deleted ${dayName} schedule (${deletedCount} time ${deletedCount === 1 ? "slot" : "slots"}).`,
    });
  } catch (error) {
    console.error("Error deleting day pickup settings:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to delete pick-up schedule.",
    });
  }
});

// <<<<<<<<<< Delivery Settings (Weekly Delivery Days & Time Windows) >>>>>>>>>>

async function resolveDeliverySettingsScope(req) {
  const { id, store, loginas } = req.user || {};
  const accessdata = await access(req.user);

  if (!req.user || String(loginas) === "0" || accessdata.logas === "custmor") {
    return {
      authorized: false,
      accessdata,
      isMaster: false,
      ismulty: false,
      canRead: false,
      canWrite: false,
      canEdit: false,
      canDelete: false,
      assignedStoreId: 0,
    };
  }

  const isMaster =
    accessdata.logas === "master" ||
    String(accessdata.roll?.rollType || "").toLowerCase() === "master";

  const permTokens = String(accessdata.roll?.delivery_settings || "")
    .split(",")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);

  const canRead = isMaster || permTokens.includes("read");
  const canWrite = isMaster || permTokens.includes("write");
  const canEdit = isMaster || permTokens.includes("edit");
  const canDelete = isMaster || permTokens.includes("delete");

  let assignedStoreId = parseInt(store, 10) || 0;
  if (assignedStoreId <= 0 && accessdata.topbardata && accessdata.topbardata.store_ID) {
    assignedStoreId = parseInt(accessdata.topbardata.store_ID, 10) || 0;
  }
  if (!isMaster && assignedStoreId <= 0 && id) {
    const adminRows = await mySqlQury(
      "SELECT store_ID FROM tbl_admin WHERE id = ? LIMIT 1",
      [parseInt(id, 10) || 0]
    );
    if (adminRows.length > 0 && adminRows[0].store_ID) {
      assignedStoreId = parseInt(adminRows[0].store_ID, 10) || 0;
    }
  }

  const ismulty = Boolean(isMaster && accessdata.mutibranch);

  return {
    authorized: true,
    accessdata,
    isMaster,
    ismulty,
    canRead,
    canWrite,
    canEdit,
    canDelete,
    assignedStoreId,
  };
}

router.get("/delivery-settings", auth, async (req, res) => {
  try {
    await ensureDeliverySettingsSchema();
    const scope = await resolveDeliverySettingsScope(req);

    if (!scope.authorized || !scope.canRead) {
      req.flash("error", "You Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }

    const stores = await mySqlQury(
      "SELECT id, name, city FROM tbl_store WHERE (delete_flage = 0 OR delete_flage IS NULL) AND status = 1 ORDER BY id ASC"
    );

    const defaultStoreId =
      scope.assignedStoreId > 0
        ? scope.assignedStoreId
        : (stores.length > 0 ? Number(stores[0].id) : 0);

    return res.render("delivery_settings", {
      accessdata: scope.accessdata,
      isMaster: scope.isMaster,
      ismulty: scope.ismulty,
      stores: stores || [],
      assignedStoreId: defaultStoreId,
      deliveryDays: DELIVERY_DAYS,
      timeSlots: TIME_SLOTS,
      canWrite: scope.canWrite,
      canEdit: scope.canEdit,
      canDelete: scope.canDelete,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("Error loading delivery settings:", error);
    req.flash("error", "Error loading delivery settings");
    return res.redirect(req.get("Referrer") || "/");
  }
});

router.get("/delivery-settings/data", auth, async (req, res) => {
  try {
    await ensureDeliverySettingsSchema();
    const scope = await resolveDeliverySettingsScope(req);
    const draw = parseInt(req.query.draw, 10) || 1;
    const start = Math.max(0, parseInt(req.query.start, 10) || 0);
    const length = parseInt(req.query.length, 10) || 100;

    if (!scope.authorized || !scope.canRead) {
      return res.status(403).json({
        draw,
        recordsTotal: 0,
        recordsFiltered: 0,
        data: [],
        error: "You are not authorized to view delivery settings.",
      });
    }

    const sqlParams = [];
    let whereSql = "";
    if (!scope.isMaster && scope.assignedStoreId > 0) {
      whereSql = "WHERE ds.store_id = ?";
      sqlParams.push(Number(scope.assignedStoreId));
    }

    const rawRows = await mySqlQury(
      `SELECT ds.id, ds.store_id, ds.day_of_week, ds.day_name, ds.start_time, ds.end_time, ds.status,
              ds.created_at, ds.updated_at, IFNULL(s.name, '') AS store_name
       FROM tbl_delivery_settings ds
       LEFT JOIN tbl_store s ON s.id = ds.store_id
       ${whereSql}
       ORDER BY CASE WHEN ds.day_of_week = 0 THEN 7 ELSE ds.day_of_week END ASC,
                ds.store_id ASC, ds.start_time ASC, ds.end_time ASC, ds.id ASC`,
      sqlParams
    );

    const groupMap = new Map();
    for (const row of rawRows || []) {
      const storeId = Number(row.store_id) || 0;
      const dayOfWeek = Number(row.day_of_week);
      const key = `${storeId}_${dayOfWeek}`;
      if (!groupMap.has(key)) {
        groupMap.set(key, {
          group_key: key,
          primary_id: Number(row.id),
          store_id: storeId,
          store_name:
            row.store_name ||
            (storeId === 0 ? "Global Default" : `Store #${storeId}`),
          day_of_week: dayOfWeek,
          day_sort: dayOfWeek === 0 ? 7 : dayOfWeek,
          day_name: row.day_name || "",
          slots: [],
          active_count: 0,
          slot_count: 0,
          status: 0,
          earliest_start: row.start_time || "",
          canEdit: scope.canEdit,
          canDelete: scope.canDelete,
        });
      }
      const grp = groupMap.get(key);
      const isActive = Number(row.status) === 1 ? 1 : 0;
      const startLabel = formatTime12h(row.start_time);
      const endLabel = formatTime12h(row.end_time);
      grp.slots.push({
        id: Number(row.id),
        start_time: row.start_time,
        end_time: row.end_time,
        start_time_label: startLabel,
        end_time_label: endLabel,
        window_label: `${startLabel} – ${endLabel}`,
        status: isActive,
      });
      grp.slot_count += 1;
      if (isActive === 1) grp.active_count += 1;
    }

    const allGroups = Array.from(groupMap.values()).map((grp) => {
      grp.status = grp.active_count > 0 ? 1 : 0;
      grp.earliest_start = grp.slots[0] ? grp.slots[0].start_time : "";
      return grp;
    });

    const recordsTotal = allGroups.length;

    const storeFilterRaw = req.query.store_filter;
    const dayFilterRaw = req.query.day_filter;
    const statusFilterRaw = req.query.status_filter;
    const searchValue = String(
      (req.query.search && req.query.search.value) ||
        req.query["search[value]"] ||
        ""
    )
      .trim()
      .toLowerCase();

    let filtered = allGroups.filter((grp) => {
      if (
        scope.isMaster &&
        storeFilterRaw !== undefined &&
        storeFilterRaw !== "" &&
        storeFilterRaw !== "all"
      ) {
        const sId = parseInt(storeFilterRaw, 10);
        if (!isNaN(sId) && sId > 0 && grp.store_id !== sId) return false;
      }

      if (
        dayFilterRaw !== undefined &&
        dayFilterRaw !== "" &&
        dayFilterRaw !== "all"
      ) {
        const dNum = parseInt(dayFilterRaw, 10);
        if (!isNaN(dNum) && dNum >= 0 && dNum <= 6 && grp.day_of_week !== dNum) {
          return false;
        }
      }

      if (statusFilterRaw === "1" || statusFilterRaw === "0") {
        if (grp.status !== Number(statusFilterRaw)) return false;
      }

      if (searchValue) {
        const haystack = [
          grp.day_name,
          grp.store_name,
          ...grp.slots.flatMap((s) => [
            s.start_time,
            s.end_time,
            s.start_time_label,
            s.end_time_label,
            s.window_label,
          ]),
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(searchValue)) return false;
      }

      return true;
    });

    const orderColRaw =
      req.query["order[0][column]"] !== undefined
        ? req.query["order[0][column]"]
        : req.query.order && req.query.order[0]
        ? req.query.order[0].column
        : undefined;
    const orderDir =
      String(
        req.query["order[0][dir]"] ||
          (req.query.order && req.query.order[0] ? req.query.order[0].dir : "asc")
      ).toLowerCase() === "desc"
        ? -1
        : 1;

    filtered.sort((a, b) => {
      if (orderColRaw === "1") {
        return (a.day_sort - b.day_sort) * orderDir || a.store_name.localeCompare(b.store_name);
      }
      if (orderColRaw === "2") {
        return (
          a.earliest_start.localeCompare(b.earliest_start) * orderDir ||
          a.day_sort - b.day_sort
        );
      }
      if (orderColRaw === "3") {
        return a.store_name.localeCompare(b.store_name) * orderDir || a.day_sort - b.day_sort;
      }
      if (orderColRaw === "4") {
        return (a.status - b.status) * orderDir || a.day_sort - b.day_sort;
      }
      return a.day_sort - b.day_sort || a.store_name.localeCompare(b.store_name);
    });

    const recordsFiltered = filtered.length;
    const pageRows = length > 0 ? filtered.slice(start, start + length) : filtered;

    return res.status(200).json({
      draw,
      recordsTotal,
      recordsFiltered,
      data: pageRows,
    });
  } catch (error) {
    console.error("Error fetching delivery settings data:", error);
    return res.status(500).json({
      draw: parseInt(req.query.draw, 10) || 1,
      recordsTotal: 0,
      recordsFiltered: 0,
      data: [],
      error: error.message || "Failed to load delivery settings",
    });
  }
});

router.get("/delivery-settings/day", auth, async (req, res) => {
  try {
    await ensureDeliverySettingsSchema();
    const scope = await resolveDeliverySettingsScope(req);
    if (!scope.authorized || !scope.canRead) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to view delivery schedules.",
      });
    }

    const dayNum = parseInt(req.query.day_of_week, 10);
    if (isNaN(dayNum) || dayNum < 0 || dayNum > 6) {
      return res.status(400).json({ success: false, message: "Invalid delivery day." });
    }

    const targetStoreId = await resolveTargetPickupStoreId(scope, req.query.store_id);
    if (
      !scope.isMaster &&
      scope.assignedStoreId > 0 &&
      Number(targetStoreId) !== Number(scope.assignedStoreId)
    ) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to view another store's delivery schedule.",
      });
    }

    const rows = await mySqlQury(
      `SELECT id, store_id, day_of_week, day_name, start_time, end_time, status
       FROM tbl_delivery_settings
       WHERE store_id = ? AND day_of_week = ?
       ORDER BY start_time ASC, end_time ASC, id ASC`,
      [targetStoreId, dayNum]
    );

    const slots = (rows || []).map((r) => ({
      id: Number(r.id),
      start_time: r.start_time,
      end_time: r.end_time,
      start_time_label: formatTime12h(r.start_time),
      end_time_label: formatTime12h(r.end_time),
      window_label: `${formatTime12h(r.start_time)} – ${formatTime12h(r.end_time)}`,
      status: Number(r.status) === 1 ? 1 : 0,
    }));

    const dayMeta = DELIVERY_DAYS.find((d) => d.value === dayNum);
    const activeCount = slots.filter((s) => s.status === 1).length;

    return res.status(200).json({
      success: true,
      store_id: targetStoreId,
      day_of_week: dayNum,
      day_name: (rows[0] && rows[0].day_name) || (dayMeta ? dayMeta.name : ""),
      status: slots.length > 0 ? (activeCount > 0 ? 1 : 0) : 1,
      slots,
    });
  } catch (error) {
    console.error("Error fetching day delivery settings:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to load day delivery schedule.",
    });
  }
});

router.post("/delivery-settings/create", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({
        success: false,
        message: "For demo purpose we disabled crud operations!!",
      });
    }

    await ensureDeliverySettingsSchema();
    const scope = await resolveDeliverySettingsScope(req);
    if (!scope.authorized || !scope.canWrite) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to add delivery schedules.",
      });
    }

    const submittedSlots = parseSubmittedPickupSlots(req.body);
    const batchValidation = validateDeliverySlotsBatch({
      day_of_week: req.body.day_of_week,
      slots: submittedSlots,
    });
    if (!batchValidation.valid) {
      return res.status(400).json({ success: false, message: batchValidation.message });
    }

    const targetStoreId = await resolveTargetPickupStoreId(scope, req.body.store_id);
    if (scope.ismulty && targetStoreId <= 0) {
      return res.status(400).json({
        success: false,
        message: "Please select a valid store.",
      });
    }

    for (const slot of batchValidation.slots) {
      const duplicate = await findConflictingDeliverySlot({
        storeId: targetStoreId,
        dayOfWeek: batchValidation.day_of_week,
        startTime: slot.start_time,
        endTime: slot.end_time,
      });
      if (duplicate) {
        return res.status(409).json({
          success: false,
          message: `An identical ${duplicate.day_name} slot (${duplicate.windowLabel}) already exists for this store.`,
        });
      }
    }

    const statusVal = normalizePickupStatusInput(req.body.status);
    const insertedIds = [];
    const dbConn = await conn.promise().getConnection();
    try {
      await dbConn.beginTransaction();
      for (const slot of batchValidation.slots) {
        const [insertRes] = await dbConn.query(
          `INSERT INTO tbl_delivery_settings (store_id, day_of_week, day_name, start_time, end_time, status)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            targetStoreId,
            batchValidation.day_of_week,
            batchValidation.day_name,
            slot.start_time,
            slot.end_time,
            statusVal,
          ]
        );
        if (insertRes && insertRes.insertId) {
          insertedIds.push(insertRes.insertId);
        }
      }
      await dbConn.commit();
    } catch (txErr) {
      await dbConn.rollback();
      throw txErr;
    } finally {
      dbConn.release();
    }

    const count = batchValidation.slots.length;
    const msg =
      count === 1
        ? `Delivery window (${batchValidation.day_name}, ${batchValidation.slots[0].windowLabel}) added successfully.`
        : `${count} delivery time slots for ${batchValidation.day_name} added successfully.`;

    return res.status(200).json({
      success: true,
      id: insertedIds[0] || 0,
      ids: insertedIds,
      count,
      message: msg,
    });
  } catch (error) {
    console.error("Error creating delivery setting:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to add delivery schedule.",
    });
  }
});

router.post("/delivery-settings/update/:id", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({
        success: false,
        message: "For demo purpose we disabled crud operations!!",
      });
    }

    await ensureDeliverySettingsSchema();
    const scope = await resolveDeliverySettingsScope(req);
    if (!scope.authorized || !scope.canEdit) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to edit delivery schedules.",
      });
    }

    const slotId = parseInt(req.params.id, 10);
    if (isNaN(slotId) || slotId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid delivery schedule ID." });
    }

    const existingRows = await mySqlQury(
      "SELECT * FROM tbl_delivery_settings WHERE id = ? LIMIT 1",
      [slotId]
    );
    if (!existingRows || existingRows.length === 0) {
      return res.status(404).json({ success: false, message: "Delivery schedule not found." });
    }
    const existing = existingRows[0];

    if (
      !scope.isMaster &&
      scope.assignedStoreId > 0 &&
      Number(existing.store_id) !== Number(scope.assignedStoreId)
    ) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to modify another store's delivery schedule.",
      });
    }

    const submittedSlots = parseSubmittedPickupSlots(req.body);
    const batchValidation = validateDeliverySlotsBatch({
      day_of_week: req.body.day_of_week,
      slots: submittedSlots,
    });
    if (!batchValidation.valid) {
      return res.status(400).json({ success: false, message: batchValidation.message });
    }

    if (batchValidation.slots.length > 1 && !scope.canWrite) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to add additional delivery slots.",
      });
    }

    const targetStoreId = scope.isMaster
      ? await resolveTargetPickupStoreId(scope, req.body.store_id || existing.store_id)
      : Number(existing.store_id);

    for (const slot of batchValidation.slots) {
      const duplicate = await findConflictingDeliverySlot({
        storeId: targetStoreId,
        dayOfWeek: batchValidation.day_of_week,
        startTime: slot.start_time,
        endTime: slot.end_time,
        excludeId: slotId,
      });
      if (duplicate) {
        return res.status(409).json({
          success: false,
          message: `An identical ${duplicate.day_name} slot (${duplicate.windowLabel}) already exists for this store.`,
        });
      }
    }

    const statusVal = normalizePickupStatusInput(req.body.status);
    const primarySlot = batchValidation.slots[0];
    const extraSlots = batchValidation.slots.slice(1);
    const createdIds = [];

    const dbConn = await conn.promise().getConnection();
    try {
      await dbConn.beginTransaction();
      await dbConn.query(
        `UPDATE tbl_delivery_settings
         SET store_id = ?, day_of_week = ?, day_name = ?, start_time = ?, end_time = ?, status = ?
         WHERE id = ?`,
        [
          targetStoreId,
          batchValidation.day_of_week,
          batchValidation.day_name,
          primarySlot.start_time,
          primarySlot.end_time,
          statusVal,
          slotId,
        ]
      );

      for (const extra of extraSlots) {
        const [insRes] = await dbConn.query(
          `INSERT INTO tbl_delivery_settings (store_id, day_of_week, day_name, start_time, end_time, status)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            targetStoreId,
            batchValidation.day_of_week,
            batchValidation.day_name,
            extra.start_time,
            extra.end_time,
            statusVal,
          ]
        );
        if (insRes && insRes.insertId) {
          createdIds.push(insRes.insertId);
        }
      }
      await dbConn.commit();
    } catch (txErr) {
      await dbConn.rollback();
      throw txErr;
    } finally {
      dbConn.release();
    }

    const msg =
      extraSlots.length === 0
        ? `Delivery window (${batchValidation.day_name}, ${primarySlot.windowLabel}) updated successfully.`
        : `Updated ${batchValidation.day_name} schedule and added ${extraSlots.length} new time ${extraSlots.length === 1 ? "slot" : "slots"}.`;

    return res.status(200).json({
      success: true,
      id: slotId,
      createdIds,
      count: batchValidation.slots.length,
      message: msg,
    });
  } catch (error) {
    console.error("Error updating delivery setting:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to update delivery schedule.",
    });
  }
});

router.post("/delivery-settings/delete/:id", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({
        success: false,
        message: "For demo purpose we disabled crud operations!!",
      });
    }

    await ensureDeliverySettingsSchema();
    const scope = await resolveDeliverySettingsScope(req);
    if (!scope.authorized || !scope.canDelete) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to delete delivery schedules.",
      });
    }

    const slotId = parseInt(req.params.id, 10);
    if (isNaN(slotId) || slotId <= 0) {
      return res.status(400).json({ success: false, message: "Invalid delivery schedule ID." });
    }

    const existingRows = await mySqlQury(
      "SELECT * FROM tbl_delivery_settings WHERE id = ? LIMIT 1",
      [slotId]
    );
    if (!existingRows || existingRows.length === 0) {
      return res.status(404).json({ success: false, message: "Delivery schedule not found." });
    }
    const existing = existingRows[0];

    if (
      !scope.isMaster &&
      scope.assignedStoreId > 0 &&
      Number(existing.store_id) !== Number(scope.assignedStoreId)
    ) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to delete another store's delivery schedule.",
      });
    }

    await mySqlQury("DELETE FROM tbl_delivery_settings WHERE id = ?", [slotId]);

    return res.status(200).json({
      success: true,
      id: slotId,
      message: `Delivery window (${existing.day_name}, ${formatTime12h(existing.start_time)} – ${formatTime12h(existing.end_time)}) deleted successfully.`,
    });
  } catch (error) {
    console.error("Error deleting delivery setting:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to delete delivery schedule.",
    });
  }
});

router.post("/delivery-settings/update-day", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({
        success: false,
        message: "For demo purpose we disabled crud operations!!",
      });
    }

    await ensureDeliverySettingsSchema();
    const scope = await resolveDeliverySettingsScope(req);
    if (!scope.authorized || !scope.canEdit) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to edit delivery schedules.",
      });
    }

    const origDayRaw =
      req.body.orig_day_of_week !== undefined && req.body.orig_day_of_week !== ""
        ? req.body.orig_day_of_week
        : req.body.day_of_week;
    const origDay = parseInt(origDayRaw, 10);
    if (isNaN(origDay) || origDay < 0 || origDay > 6) {
      return res.status(400).json({ success: false, message: "Invalid original delivery day." });
    }

    const origStoreId = scope.isMaster
      ? await resolveTargetPickupStoreId(scope, req.body.orig_store_id || req.body.store_id)
      : await resolveTargetPickupStoreId(scope, scope.assignedStoreId);

    const targetStoreId = scope.isMaster
      ? await resolveTargetPickupStoreId(scope, req.body.store_id || origStoreId)
      : origStoreId;

    if (
      !scope.isMaster &&
      scope.assignedStoreId > 0 &&
      (Number(origStoreId) !== Number(scope.assignedStoreId) ||
        Number(targetStoreId) !== Number(scope.assignedStoreId))
    ) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to modify another store's delivery schedule.",
      });
    }

    const submittedSlots = parseSubmittedPickupSlots(req.body);
    const batchValidation = validateDeliverySlotsBatch({
      day_of_week: req.body.day_of_week,
      slots: submittedSlots,
    });
    if (!batchValidation.valid) {
      return res.status(400).json({ success: false, message: batchValidation.message });
    }

    const existingOrigRows = await mySqlQury(
      "SELECT id, start_time, end_time FROM tbl_delivery_settings WHERE store_id = ? AND day_of_week = ?",
      [origStoreId, origDay]
    );
    const existingOrigIdSet = new Set((existingOrigRows || []).map((r) => Number(r.id)));

    const reconciledSlots = batchValidation.slots.map((slot, idx) => {
      const rawId = submittedSlots[idx] && submittedSlots[idx].id ? parseInt(submittedSlots[idx].id, 10) : null;
      const keepId = rawId && existingOrigIdSet.has(rawId) ? rawId : null;
      return { ...slot, keepId };
    });

    const keptIdSet = new Set(reconciledSlots.map((s) => s.keepId).filter(Boolean));
    const toDeleteIds = [...existingOrigIdSet].filter((id) => !keptIdSet.has(id));
    const toInsertSlots = reconciledSlots.filter((s) => !s.keepId);
    const toUpdateSlots = reconciledSlots.filter((s) => Boolean(s.keepId));

    if (toInsertSlots.length > 0 && !scope.canWrite) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to add new delivery time slots.",
      });
    }
    if (toDeleteIds.length > 0 && !scope.canDelete) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to remove existing delivery time slots.",
      });
    }

    const movingGroup =
      Number(targetStoreId) !== Number(origStoreId) ||
      Number(batchValidation.day_of_week) !== Number(origDay);
    if (movingGroup) {
      const targetExisting = await mySqlQury(
        "SELECT id, start_time, end_time FROM tbl_delivery_settings WHERE store_id = ? AND day_of_week = ?",
        [targetStoreId, batchValidation.day_of_week]
      );
      const targetKeys = new Set(
        (targetExisting || []).map((r) => `${String(r.start_time).slice(0, 5)}-${String(r.end_time).slice(0, 5)}`)
      );
      for (const s of reconciledSlots) {
        if (targetKeys.has(`${s.start_time}-${s.end_time}`)) {
          return res.status(409).json({
            success: false,
            message: `An identical ${batchValidation.day_name} slot (${s.windowLabel}) already exists for this store.`,
          });
        }
      }
    }

    const statusVal = normalizePickupStatusInput(req.body.status);
    const createdIds = [];
    const dbConn = await conn.promise().getConnection();
    try {
      await dbConn.beginTransaction();

      if (toDeleteIds.length > 0) {
        await dbConn.query(
          `DELETE FROM tbl_delivery_settings WHERE store_id = ? AND id IN (${toDeleteIds.map(() => "?").join(",")})`,
          [origStoreId, ...toDeleteIds]
        );
      }

      for (const s of toUpdateSlots) {
        await dbConn.query(
          `UPDATE tbl_delivery_settings
           SET store_id = ?, day_of_week = ?, day_name = ?, start_time = ?, end_time = ?, status = ?
           WHERE id = ?`,
          [
            targetStoreId,
            batchValidation.day_of_week,
            batchValidation.day_name,
            s.start_time,
            s.end_time,
            statusVal,
            s.keepId,
          ]
        );
      }

      for (const s of toInsertSlots) {
        const [insRes] = await dbConn.query(
          `INSERT INTO tbl_delivery_settings (store_id, day_of_week, day_name, start_time, end_time, status)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            targetStoreId,
            batchValidation.day_of_week,
            batchValidation.day_name,
            s.start_time,
            s.end_time,
            statusVal,
          ]
        );
        if (insRes && insRes.insertId) {
          createdIds.push(insRes.insertId);
        }
      }

      await dbConn.commit();
    } catch (txErr) {
      await dbConn.rollback();
      throw txErr;
    } finally {
      dbConn.release();
    }

    return res.status(200).json({
      success: true,
      store_id: targetStoreId,
      day_of_week: batchValidation.day_of_week,
      updatedCount: toUpdateSlots.length,
      insertedCount: createdIds.length,
      deletedCount: toDeleteIds.length,
      createdIds,
      message: `${batchValidation.day_name} delivery schedule updated (${reconciledSlots.length} time ${reconciledSlots.length === 1 ? "slot" : "slots"}).`,
    });
  } catch (error) {
    console.error("Error updating day delivery settings:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to update delivery schedule.",
    });
  }
});

router.post("/delivery-settings/delete-day", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      return res.status(403).json({
        success: false,
        message: "For demo purpose we disabled crud operations!!",
      });
    }

    await ensureDeliverySettingsSchema();
    const scope = await resolveDeliverySettingsScope(req);
    if (!scope.authorized || !scope.canDelete) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to delete delivery schedules.",
      });
    }

    const dayNum = parseInt(req.body.day_of_week, 10);
    if (isNaN(dayNum) || dayNum < 0 || dayNum > 6) {
      return res.status(400).json({ success: false, message: "Invalid delivery day." });
    }

    const targetStoreId = scope.isMaster
      ? await resolveTargetPickupStoreId(scope, req.body.store_id)
      : await resolveTargetPickupStoreId(scope, scope.assignedStoreId);

    if (
      !scope.isMaster &&
      scope.assignedStoreId > 0 &&
      Number(targetStoreId) !== Number(scope.assignedStoreId)
    ) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to delete another store's delivery schedule.",
      });
    }

    const existingRows = await mySqlQury(
      "SELECT id, day_name FROM tbl_delivery_settings WHERE store_id = ? AND day_of_week = ?",
      [targetStoreId, dayNum]
    );
    if (!existingRows || existingRows.length === 0) {
      return res.status(404).json({ success: false, message: "No delivery schedule found for this day." });
    }

    const dayName = existingRows[0].day_name || "Day";
    const delRes = await mySqlQury(
      "DELETE FROM tbl_delivery_settings WHERE store_id = ? AND day_of_week = ?",
      [targetStoreId, dayNum]
    );

    const deletedCount = delRes && delRes.affectedRows ? delRes.affectedRows : existingRows.length;
    return res.status(200).json({
      success: true,
      deletedCount,
      message: `Deleted ${dayName} delivery schedule (${deletedCount} time ${deletedCount === 1 ? "slot" : "slots"}).`,
    });
  } catch (error) {
    console.error("Error deleting day delivery settings:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to delete delivery schedule.",
    });
  }
});

// <<<<<<<<<<<<<<<<<<< Per-Store Sidebar Menu Settings >>>>>>>>>>>>>>>>>>
async function resolveMenuSettingsAccess(req) {
  const { id, roll, store, loginas } = req.user;
  const accessdata = await access(req.user);

  if (loginas == 0 || accessdata?.logas === "custmor" || accessdata?.isDriver) {
    return { allowed: false, accessdata };
  }

  const isMaster = accessdata?.logas === "master";
  const hasRead = Boolean(
    isMaster ||
      accessdata?.mutibranch === false ||
      accessdata?.roll?.store_setting?.includes("read") ||
      (!isMaster && accessdata?.roll?.master?.includes("read"))
  );
  const hasEdit = Boolean(
    isMaster ||
      accessdata?.mutibranch === false ||
      accessdata?.roll?.store_setting?.includes("edit") ||
      (!isMaster && accessdata?.roll?.master?.includes("edit"))
  );

  let assignedStoreId = parseInt(store, 10) || 0;
  if (!assignedStoreId && !isMaster) {
    const adminRows = await mySqlQury("SELECT store_ID FROM tbl_admin WHERE id = ? LIMIT 1", [id]);
    if (adminRows && adminRows.length > 0 && adminRows[0].store_ID) {
      assignedStoreId = parseInt(adminRows[0].store_ID, 10) || 0;
    }
  }

  return {
    allowed: hasRead,
    canEdit: hasEdit,
    isMaster,
    assignedStoreId,
    accessdata,
  };
}

router.get("/menu-settings", auth, async (req, res) => {
  try {
    const ctx = await resolveMenuSettingsAccess(req);
    if (!ctx.allowed) {
      req.flash("error", "You are not authorized to access Menu Settings.");
      return res.redirect(req.get("Referrer") || "/index");
    }

    const stores = await mySqlQury(
      "SELECT id, name, city FROM tbl_store WHERE delete_flage = 0 AND status = 1 ORDER BY id ASC"
    );

    let targetStoreId = 0;
    if (ctx.isMaster) {
      if (req.query.store_id !== undefined && String(req.query.store_id).trim() !== "") {
        targetStoreId = Math.max(0, parseInt(req.query.store_id, 10) || 0);
      } else {
        targetStoreId = 0;
      }
    } else {
      targetStoreId = ctx.assignedStoreId || (stores[0] ? Number(stores[0].id) : 0);
    }

    let storeData = null;
    if (targetStoreId > 0) {
      const storeRows = await mySqlQury(
        "SELECT id, name, city FROM tbl_store WHERE id = ? AND delete_flage = 0 LIMIT 1",
        [targetStoreId]
      );
      if (storeRows && storeRows.length > 0) {
        storeData = storeRows[0];
      } else if (ctx.isMaster) {
        targetStoreId = 0;
      }
    }

    const effectiveMenu = await getEffectiveStoreMenuConfig(targetStoreId, true);

    return res.render("menu_settings", {
      accessdata: ctx.accessdata,
      language: req.language_data,
      language_name: req.language_name,
      menuConfig: effectiveMenu.config,
      defaultMenuConfig: buildDefaultMenuConfig(),
      hasStoreOverride: effectiveMenu.hasStoreOverride,
      hasGlobalOverride: effectiveMenu.hasGlobalOverride,
      menuSource: effectiveMenu.source,
      iconCatalog: CURATED_MENU_ICONS,
      stores: stores || [],
      targetStoreId,
      storeData,
      isMaster: ctx.isMaster,
      canEdit: ctx.canEdit,
    });
  } catch (error) {
    console.error("GET /tool/menu-settings error:", error);
    req.flash("error", "Unable to load Menu Settings.");
    return res.redirect("/index");
  }
});

router.post("/menu-settings/save", auth, async (req, res) => {
  try {
    const ctx = await resolveMenuSettingsAccess(req);
    if (!ctx.allowed || !ctx.canEdit) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to modify Menu Settings.",
      });
    }

    let targetStoreId = parseInt(req.body.store_id, 10);
    if (Number.isNaN(targetStoreId) || targetStoreId < 0) targetStoreId = 0;

    if (!ctx.isMaster) {
      if (!ctx.assignedStoreId || targetStoreId !== ctx.assignedStoreId) {
        return res.status(403).json({
          success: false,
          message: "You can only update Menu Settings for your own store.",
        });
      }
    } else if (targetStoreId > 0) {
      const storeCheck = await mySqlQury(
        "SELECT id FROM tbl_store WHERE id = ? AND delete_flage = 0 LIMIT 1",
        [targetStoreId]
      );
      if (!storeCheck || storeCheck.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Selected store was not found.",
        });
      }
    }

    let rawConfig = req.body.menu_config;
    if (typeof rawConfig === "string") {
      try {
        rawConfig = JSON.parse(rawConfig);
      } catch (parseErr) {
        return res.status(400).json({
          success: false,
          message: "Invalid menu configuration JSON payload.",
        });
      }
    }
    if (!rawConfig || !Array.isArray(rawConfig.sections)) {
      return res.status(400).json({
        success: false,
        message: "Menu configuration must include a sections array.",
      });
    }

    const saved = await saveStoreMenuConfig(targetStoreId, rawConfig, req.user.id);
    return res.status(200).json({
      success: true,
      message:
        targetStoreId === 0
          ? "Global default sidebar menu saved successfully."
          : "Store sidebar menu saved successfully.",
      menuConfig: saved.config,
      hasStoreOverride: saved.hasStoreOverride,
      hasGlobalOverride: saved.hasGlobalOverride,
      source: saved.source,
    });
  } catch (error) {
    console.error("POST /tool/menu-settings/save error:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to save Menu Settings.",
    });
  }
});

router.post("/menu-settings/reset", auth, async (req, res) => {
  try {
    const ctx = await resolveMenuSettingsAccess(req);
    if (!ctx.allowed || !ctx.canEdit) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to reset Menu Settings.",
      });
    }

    let targetStoreId = parseInt(req.body.store_id, 10);
    if (Number.isNaN(targetStoreId) || targetStoreId < 0) targetStoreId = 0;

    if (!ctx.isMaster) {
      if (!ctx.assignedStoreId || targetStoreId !== ctx.assignedStoreId) {
        return res.status(403).json({
          success: false,
          message: "You can only reset Menu Settings for your own store.",
        });
      }
    }

    const refreshed = await resetStoreMenuConfig(targetStoreId);
    return res.status(200).json({
      success: true,
      message:
        targetStoreId === 0
          ? "Global sidebar menu restored to built-in defaults."
          : "Store sidebar menu reset to inherit Global Defaults.",
      menuConfig: refreshed.config,
      hasStoreOverride: refreshed.hasStoreOverride,
      hasGlobalOverride: refreshed.hasGlobalOverride,
      source: refreshed.source,
    });
  } catch (error) {
    console.error("POST /tool/menu-settings/reset error:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to reset Menu Settings.",
    });
  }
});

module.exports = router;
