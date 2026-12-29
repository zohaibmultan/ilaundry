const { mySqlQury } = require("../middelwer/db");
const { getMasterShop } = require("./masterCache");
const { getEffectiveStoreMenuConfig } = require("./menuSettingsHelper");
const { getSwitchableStores } = require("./storeImpersonationHelper");

const VERIFY_PERM_KEYS = [
  "orders", "expense", "service", "reports", "tools", "mail", "master",
  "sms", "staff", "pos", "customer", "customers", "master_setting", "branch_n_store",
  "Pay_Out", "account", "coupon", "rollaccess",
  "notification_setting", "notification_templates", "store_setting", "printer_setting",
  "all_staff_records", "customer_credentials",
  "pickup_requests", "delivery_requests", "pickup_settings", "delivery_settings", "delivery_men", "racks", "route_calendar", "pos_price_discount_override",
  "order_payment_collect", "financial_reports"
];

const access = async (user, options = {}) => {
  try {
    const { id, roll, loginas } = user;
    const lightweight = Boolean(options && options.lightweight);

    let rolldetail = {};
    let topbardata = [];
    let logas = "store";
    let mutibranch = false;
    let isstore = false;
    let masterShop = null;

    if (loginas == 0) {
      logas = "custmor";
      mutibranch = false;
      isstore = false;

      const [custRows, cachedMaster] = await Promise.all([
        mySqlQury(
          `SELECT
            tbl_customer.id,
            tbl_customer.name,
            tbl_customer.number,
            tbl_customer.email,
            tbl_customer.address,
            tbl_customer.taxnumber,
            tbl_customer.username,
            tbl_customer.password,
            IFNULL(tbl_customer.img, '') AS img,
            tbl_customer.store_ID,
            tbl_customer.reffstore,
            tbl_customer.approved,
            tbl_customer.main_roll_id,
            tbl_customer.delet_flage,
            IFNULL(tbl_store.name, '') AS store,
            IFNULL(tbl_store.logo, '') AS store_logo
           FROM tbl_customer
           LEFT JOIN tbl_store ON tbl_customer.store_ID = tbl_store.id
           WHERE tbl_customer.id = ?`,
          [id]
        ),
        getMasterShop(),
      ]);

      topbardata = custRows;
      masterShop = cachedMaster;

      const custRow = topbardata[0];
      if (custRow && custRow.main_roll_id) {
        const [custRollRows, notifRows] = await Promise.all([
          mySqlQury(
            `SELECT * FROM tbl_roll WHERE id = ? AND roll_status = 'active'`,
            [custRow.main_roll_id]
          ),
          lightweight
            ? Promise.resolve([])
            : mySqlQury(
                `SELECT tbl_notification.*, tbl_order.id AS order_primary_id
                 FROM tbl_notification
                 LEFT JOIN tbl_order ON tbl_notification.invoice = tbl_order.order_id
                 WHERE tbl_notification.received = ?
                 ORDER BY tbl_notification.id DESC LIMIT 5`,
                [String(custRow.id)]
              ),
        ]);
        rolldetail = custRollRows[0] || {};

        return {
          logas,
          mutibranch,
          roll: rolldetail,
          topbardata: custRow,
          isstore,
          symbol: masterShop ? masterShop.currency_symbol : "$",
          plac: masterShop ? masterShop.currency_placement : 0,
          thousands_separator: masterShop ? masterShop.thousands_separator : ",",
          masterstore: masterShop,
          notification_data: notifRows,
          submitted_pickup_count: 0,
          submitted_delivery_count: 0,
          pending_customer_count: 0,
          isDriver: false,
          driverProfile: null,
          driver_pending_pickup_count: 0,
          driver_pending_delivery_count: 0,
          impersonation: null,
          switchable_stores: [],
        };
      }
    } else {
      // Wave 1: Fetch staff_roll, main_roll, admin+store profile, cached masterShop, and linked driver profile in parallel
      const [staffRollRows, mainRollRows, adminRows, cachedMaster, linkedDriverRows] = await Promise.all([
        mySqlQury(
          `SELECT sr.*, r.rollType, r.roll AS roll_name
           FROM tbl_staff_roll sr
           JOIN tbl_roll r ON sr.main_roll_id = r.id
           WHERE sr.id = ?`,
          [roll]
        ),
        mySqlQury(
          `SELECT r.*
           FROM tbl_roll r
           JOIN tbl_staff_roll sr ON sr.main_roll_id = r.id
           WHERE sr.id = ?
           LIMIT 1`,
          [roll]
        ),
        mySqlQury(
          `SELECT tbl_admin.id, tbl_admin.name, tbl_admin.number, tbl_admin.email,
                  tbl_admin.username, tbl_admin.password, tbl_admin.store_ID, tbl_admin.roll_id,
                  tbl_admin.approved, tbl_admin.delet_flage, tbl_admin.img, tbl_admin.is_staff,
                  IFNULL(tbl_store.name, '') AS store_name,
                  IFNULL(tbl_store.logo, '') AS store_logo
           FROM tbl_admin
           LEFT JOIN tbl_store ON tbl_admin.store_ID = tbl_store.id
           WHERE tbl_admin.id = ?`,
          [id]
        ),
        getMasterShop(),
        mySqlQury(
          `SELECT id, store_id, admin_id, full_name, mobile_number, whatsapp_number, email,
                  zipcode, service_zipcodes, vehicle_type, vehicle_number, vehicle_model,
                  availability_status, profile_photo, status
           FROM tbl_delivery_men
           WHERE admin_id = ? AND delet_flage = 0 AND status = 1
           LIMIT 1`,
          [id]
        ).catch(() => []),
      ]);

      topbardata = adminRows;
      masterShop = cachedMaster;

      if (staffRollRows.length > 0 && mainRollRows.length > 0) {
        const dataroll = staffRollRows[0];
        const mainRoll = mainRollRows[0];

        rolldetail = {
          id: dataroll.id,
          main_roll_id: dataroll.main_roll_id,
          staff_id: dataroll.staff_id,
          is_staff: dataroll.is_staff,
          rollType: dataroll.rollType,
          roll: dataroll.roll_name || dataroll.rollType || "",
        };

        VERIFY_PERM_KEYS.forEach((key) => {
          const keyInMain = Object.prototype.hasOwnProperty.call(mainRoll, key)
            ? key
            : key === "customers" && Object.prototype.hasOwnProperty.call(mainRoll, "customer")
            ? "customer"
            : key === "customer" && Object.prototype.hasOwnProperty.call(mainRoll, "customers")
            ? "customers"
            : key;

          const userPermissions = (dataroll[key] || "").split(",").map((p) => p.trim()).filter(Boolean);
          const masterPermissions = (mainRoll[keyInMain] || "").split(",").map((p) => p.trim()).filter(Boolean);
          rolldetail[key] = userPermissions.filter((p) => masterPermissions.includes(p)).join(",");
        });
      }

      isstore = Boolean(topbardata[0] && topbardata[0].is_staff == 0);
      if (rolldetail.rollType === "master") {
        logas = "master";
        mutibranch = Boolean(masterShop && masterShop.type == 1);
      } else {
        logas = "store";
        mutibranch = false;
      }

      const rawDriverRow = linkedDriverRows && linkedDriverRows[0] ? linkedDriverRows[0] : null;
      const dmPermStr = String(rolldetail.delivery_men || "");
      const hasManagerDispatchPerm = Boolean(
        logas === "master" || isstore || dmPermStr.includes("write") || dmPermStr.includes("edit")
      );
      var isDriver = Boolean(rawDriverRow && !hasManagerDispatchPerm);
      var driverProfile = isDriver ? rawDriverRow : null;
    }

    const symbol = masterShop ? masterShop.currency_symbol : "$";
    const plac = masterShop ? masterShop.currency_placement : 0;
    const thousands_separator = masterShop ? masterShop.thousands_separator : ",";

    let notification_data = [];
    let submitted_pickup_count = 0;
    let submitted_delivery_count = 0;
    let pending_customer_count = 0;
    let driver_pending_pickup_count = 0;
    let driver_pending_delivery_count = 0;
    let sidebar_menu_config = null;
    let switchable_stores = [];

    const impersonation =
      user && user.impersonatedBy && Number(user.impersonatedBy.id) > 0
        ? {
            active: true,
            superAdminId: Number(user.impersonatedBy.id),
            superAdminName: String(user.impersonatedBy.name || "Super Admin"),
            storeId: Number(user.impersonatedBy.storeId || user.store || 0),
            storeName: String(
              user.impersonatedBy.storeName ||
                (topbardata[0] && (topbardata[0].store_name || topbardata[0].name)) ||
                ""
            ),
            storeStatus:
              user.impersonatedBy.storeStatus !== undefined
                ? Number(user.impersonatedBy.storeStatus)
                : 1,
            startedAt: user.impersonatedBy.startedAt || null,
          }
        : null;

    const isSuperAdminAccount = Boolean(
      topbardata[0] &&
        logas === "master" &&
        Number(topbardata[0].is_staff || 0) === 0 &&
        (!topbardata[0].store_ID ||
          String(topbardata[0].store_ID).trim() === "" ||
          String(topbardata[0].store_ID).trim() === "0")
    );

    if (!lightweight && topbardata[0] && logas !== "custmor" && !isDriver) {
      const effectiveMenuStoreId =
        logas === "master" && (mutibranch || !topbardata[0].store_ID || String(topbardata[0].store_ID).trim() === "" || String(topbardata[0].store_ID) === "0")
          ? 0
          : parseInt(topbardata[0].store_ID, 10) || 0;
      const shouldLoadStores = Boolean((isSuperAdminAccount && mutibranch) || (impersonation && impersonation.active));
      const [menuMeta, loadedStores] = await Promise.all([
        getEffectiveStoreMenuConfig(effectiveMenuStoreId).catch(() => null),
        shouldLoadStores ? getSwitchableStores().catch(() => []) : Promise.resolve([]),
      ]);
      if (menuMeta && menuMeta.config) {
        sidebar_menu_config = menuMeta.config;
      }
      switchable_stores = loadedStores || [];
    }

    // Wave 2: Run notification list + sidebar badge counts in parallel (skipped in lightweight mode)
    if (!lightweight && topbardata[0]) {
      const notifPromise = isDriver
        ? mySqlQury(
            `SELECT tbl_notification.*, tbl_order.id AS order_primary_id
             FROM tbl_notification
             LEFT JOIN tbl_order ON tbl_notification.invoice = tbl_order.order_id
             WHERE tbl_notification.received = ?
             ORDER BY tbl_notification.id DESC LIMIT 5`,
            [String(topbardata[0].id)]
          )
        : logas === "master"
        ? mySqlQury(
            `SELECT tbl_notification.*, tbl_order.id AS order_primary_id
             FROM tbl_notification
             LEFT JOIN tbl_order ON tbl_notification.invoice = tbl_order.order_id
             WHERE COALESCE(tbl_notification.notification, '') NOT LIKE 'Your %'
             ORDER BY tbl_notification.id DESC LIMIT 5`
          )
        : logas === "store"
        ? mySqlQury(
            `SELECT tbl_notification.*, tbl_order.id AS order_primary_id
             FROM tbl_notification
             LEFT JOIN tbl_order ON tbl_notification.invoice = tbl_order.order_id
             WHERE tbl_notification.received = ?
             ORDER BY tbl_notification.id DESC LIMIT 5`,
            [String(topbardata[0].store_ID || "")]
          )
        : mySqlQury(
            `SELECT tbl_notification.*, tbl_order.id AS order_primary_id
             FROM tbl_notification
             LEFT JOIN tbl_order ON tbl_notification.invoice = tbl_order.order_id
             WHERE tbl_notification.received = ?
             ORDER BY tbl_notification.id DESC LIMIT 5`,
            [String(topbardata[0].id)]
          );

      if (isDriver && driverProfile) {
        const drvId = Number(driverProfile.id);
        const drvStoreId = Number(driverProfile.store_id || topbardata[0].store_ID || 0);
        const [notifRows, drvCounts] = await Promise.all([
          notifPromise,
          mySqlQury(
            `SELECT
               SUM(CASE WHEN pickup_man_id = ? AND COALESCE(is_picked_up, '0') != '1' AND COALESCE(order_status, 1) NOT IN (4, 5, 6, 8, 9) THEN 1 ELSE 0 END) AS pending_pickups,
               SUM(CASE WHEN delivery_man_id = ? AND COALESCE(is_delivered, '0') != '1' AND COALESCE(order_status, 1) NOT IN (4, 5, 6, 8, 9) THEN 1 ELSE 0 END) AS pending_deliveries
             FROM tbl_order
             WHERE store_id = ? AND (pickup_man_id = ? OR delivery_man_id = ?)`,
            [drvId, drvId, drvStoreId, drvId, drvId]
          ).catch(() => [{ pending_pickups: 0, pending_deliveries: 0 }]),
        ]);
        notification_data = notifRows;
        driver_pending_pickup_count = drvCounts && drvCounts[0] ? Number(drvCounts[0].pending_pickups || 0) : 0;
        driver_pending_delivery_count = drvCounts && drvCounts[0] ? Number(drvCounts[0].pending_deliveries || 0) : 0;
      } else {
        const isMasterGlobal =
          logas === "master" && (mutibranch || !topbardata[0].store_ID || String(topbardata[0].store_ID) === "0");

        if (isMasterGlobal) {
          const [notifRows, cntRows, delivCntRows, custCntRows] = await Promise.all([
            notifPromise,
            mySqlQury(`SELECT COUNT(*) AS cnt FROM tbl_order WHERE order_status = 9`),
            mySqlQury(`SELECT COUNT(*) AS cnt FROM tbl_delivery_requests WHERE status = 'submitted'`).catch(() => [{ cnt: 0 }]),
            mySqlQury(
              `SELECT COUNT(*) AS cnt
               FROM tbl_customer
               WHERE delet_flage = 0
                 AND approved = 0
                 AND name != 'Walk in customer'
                 AND (username != '' OR number != '' OR email != '')`
            ),
          ]);
          notification_data = notifRows;
          submitted_pickup_count = cntRows && cntRows[0] ? Number(cntRows[0].cnt || 0) : 0;
          submitted_delivery_count = delivCntRows && delivCntRows[0] ? Number(delivCntRows[0].cnt || 0) : 0;
          pending_customer_count = custCntRows && custCntRows[0] ? Number(custCntRows[0].cnt || 0) : 0;
        } else if (logas !== "custmor" && topbardata[0].store_ID) {
          const safeStoreId = String(topbardata[0].store_ID).trim();
          const [notifRows, cntRows, delivCntRows, custCntRows] = await Promise.all([
            notifPromise,
            mySqlQury(`SELECT COUNT(*) AS cnt FROM tbl_order WHERE order_status = 9 AND store_id = ?`, [safeStoreId]),
            mySqlQury(`SELECT COUNT(*) AS cnt FROM tbl_delivery_requests WHERE status = 'submitted' AND store_id = ?`, [safeStoreId]).catch(() => [{ cnt: 0 }]),
            mySqlQury(
              `SELECT COUNT(*) AS cnt
               FROM tbl_customer
               WHERE delet_flage = 0
                 AND approved = 0
                 AND (store_ID = ? OR store_ID IS NULL OR TRIM(store_ID) = '' OR TRIM(store_ID) = '0')
                 AND name != 'Walk in customer'
                 AND (username != '' OR number != '' OR email != '')`,
              [safeStoreId]
            ),
          ]);
          notification_data = notifRows;
          submitted_pickup_count = cntRows && cntRows[0] ? Number(cntRows[0].cnt || 0) : 0;
          submitted_delivery_count = delivCntRows && delivCntRows[0] ? Number(delivCntRows[0].cnt || 0) : 0;
          pending_customer_count = custCntRows && custCntRows[0] ? Number(custCntRows[0].cnt || 0) : 0;
        } else {
          notification_data = await notifPromise;
        }
      }
    }

    return {
      logas,
      mutibranch,
      roll: rolldetail,
      topbardata: topbardata[0],
      isstore,
      isDriver: Boolean(typeof isDriver !== "undefined" && isDriver),
      driverProfile: typeof driverProfile !== "undefined" ? driverProfile : null,
      symbol,
      plac,
      thousands_separator,
      masterstore: masterShop,
      notification_data,
      submitted_pickup_count,
      submitted_delivery_count,
      pending_customer_count,
      driver_pending_pickup_count,
      driver_pending_delivery_count,
      sidebar_menu_config,
      impersonation,
      switchable_stores,
    };
  } catch (error) {
    console.log(error);
  }
};

module.exports = access;
