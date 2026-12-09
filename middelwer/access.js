const express = require("express");
const jwt = require("jsonwebtoken");
const { mySqlQury } = require("../middelwer/db");
const bcrypt = require('bcrypt')
const access = async (user) => {
  try {
    const { id, roll, store, loginas } = user;

let staff_roll = await mySqlQury(`
  SELECT sr.*, r.rollType, r.roll AS roll_name
  FROM tbl_staff_roll sr
  JOIN tbl_roll r ON sr.main_roll_id = r.id
  WHERE sr.id = ${roll}
`);
let rolldetail = {}
if(staff_roll.length>0){

let main_roll = await mySqlQury(`SELECT * FROM tbl_roll WHERE id = '${staff_roll[0].main_roll_id}'`);

const verifyData = [
  "orders", "expense", "service", "reports", "tools", "mail", "master",
  "sms", "staff", "pos", "customer", "customers", "master_setting", "branch_n_store",
  "Pay_Out", "account", "coupon", "rollaccess",
  "notification_setting", "notification_templates", "store_setting", "printer_setting",
  "all_staff_records", "customer_credentials",
  "pickup_requests", "racks", "route_calendar", "pos_price_discount_override",
  "order_payment_collect", "financial_reports"
];

  
const dataroll = staff_roll[0];

 rolldetail = {
  
  id: staff_roll[0].id,
  main_roll_id: staff_roll[0].main_roll_id,
  staff_id: staff_roll[0].staff_id,
  is_staff: staff_roll[0].is_staff,
  rollType: staff_roll[0].rollType,
  roll: staff_roll[0].roll_name || staff_roll[0].rollType || '',
 
 
};

verifyData.forEach((key) => {
  
  const keyInMain = main_roll[0].hasOwnProperty(key)
    ? key
    : key === "customers" && main_roll[0].hasOwnProperty("customer")
    ? "customer"
    : key === "customer" && main_roll[0].hasOwnProperty("customers")
    ? "customers"
    : key;  

  const userPermissions = (dataroll[key] || "").split(",").map(p => p.trim()).filter(Boolean);
  const masterPermissions = (main_roll[0][keyInMain] || "").split(",").map(p => p.trim()).filter(Boolean);
  const finalPermissions = userPermissions.filter(p => masterPermissions.includes(p));

  rolldetail[key] = finalPermissions.join(",");
});
 
}

    if (loginas == 0) {
      var logas = "custmor";
      var mutibranch = false;

      var topbardata = await mySqlQury(`
        SELECT 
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
        WHERE tbl_customer.id = "${id}"
`);
      
      let staff_roll = await mySqlQury(`SELECT * FROM  tbl_roll  WHERE id = ${topbardata[0].main_roll_id} AND roll_status = 'active'`);
        rolldetail = staff_roll[0]
        
      // var topbardata = await mySqlQury("select * from tbl_customer where id = "+id+"")
      // console.log(topbardata);

      var isstore = false;
    } else {
      var topbardata = await mySqlQury(
        `SELECT tbl_admin.id,tbl_admin.name,tbl_admin.number,tbl_admin.email,tbl_admin.username,tbl_admin.password,tbl_admin.store_ID,tbl_admin.roll_id,tbl_admin.approved,tbl_admin.delet_flage,tbl_admin.img,tbl_admin.is_staff, IFNULL(tbl_store.name, '') AS store_name, IFNULL(tbl_store.logo, '') AS store_logo FROM tbl_admin LEFT JOIN tbl_store ON tbl_admin.store_ID = tbl_store.id WHERE tbl_admin.id = "${id}"`
      );

      // console.log(topbardata);
      // var topbardata = await mySqlQury("select * from tbl_admin where id = "+id+"")
      // console.log(topbardata);

      if (topbardata[0].is_staff == 0) {
        var isstore = true;

        // var abc = await mySqlQury(`SELECT tbl_admin.id,tbl_admin.name,tbl_admin.number,tbl_admin.email,tbl_admin.username,tbl_admin.password,tbl_admin.store_ID,tbl_admin.roll_id,tbl_admin.approved,tbl_admin.delet_flage,tbl_admin.img,tbl_admin.is_staff,tbl_store.name as store FROM tbl_admin join tbl_store on tbl_admin.store_ID=tbl_store.id AND tbl_admin.id = "${topbardata[0].store_ID}"`)
        // console.log(abc);

        // var topbardata = await mySqlQury(
        //   "select * from tbl_store where id = " + topbardata[0].store_ID + ""
        // );
        // console.log(topbardata);
        
      } else {
        var isstore = false;
      }
      if (rolldetail.rollType === "master") {
        const multiy = await mySqlQury("SELECT type FROM tbl_master_shop");
        // console.log("multiy" , multiy);
        if (multiy[0].type == 1) {
          var logas = "master";
          var mutibranch = true;
        } else {
          var logas = "master";
          var mutibranch = false;
        }
      } else {
        var logas = "store";
        var mutibranch = false;
      }
    }

    const masterstore = await mySqlQury(
      "SELECT * FROM tbl_master_shop where id=1"
    );
    const symbol =  masterstore[0].currency_symbol;
    const plac = masterstore[0].currency_placement;
    const thousands_separator = masterstore[0].thousands_separator;

    let notification_data = [];
    if (logas === "master") {
      notification_data = await mySqlQury(
        `SELECT tbl_notification.*, tbl_order.id AS order_primary_id
         FROM tbl_notification
         LEFT JOIN tbl_order ON tbl_notification.invoice = tbl_order.order_id
         ORDER BY tbl_notification.id DESC LIMIT 5`
      );
    } else if (logas === "store") {
      notification_data = await mySqlQury(
        `SELECT tbl_notification.*, tbl_order.id AS order_primary_id
         FROM tbl_notification
         LEFT JOIN tbl_order ON tbl_notification.invoice = tbl_order.order_id
         WHERE tbl_notification.received = '${topbardata[0].store_ID}'
         ORDER BY tbl_notification.id DESC LIMIT 5`
      );
    } else {
      notification_data = await mySqlQury(
        `SELECT tbl_notification.*, tbl_order.id AS order_primary_id
         FROM tbl_notification
         LEFT JOIN tbl_order ON tbl_notification.invoice = tbl_order.order_id
         WHERE tbl_notification.received = '${topbardata[0].id}'
         ORDER BY tbl_notification.id DESC LIMIT 5`
      );
    }
// console.log("topbardata[0].id",topbardata[0].id);

    let submitted_pickup_count = 0;
    let pending_customer_count = 0;
    if (logas === "master" && (mutibranch || !topbardata[0]?.store_ID || topbardata[0].store_ID === "0")) {
      const [cntRows, custCntRows] = await Promise.all([
        mySqlQury(`SELECT COUNT(*) AS cnt FROM tbl_order WHERE order_status = 9`),
        mySqlQury(
          `SELECT COUNT(*) AS cnt
           FROM tbl_customer
           WHERE delet_flage = 0
             AND approved = 0
             AND name != 'Walk in customer'
             AND (username != '' OR number != '' OR email != '')`
        ),
      ]);
      submitted_pickup_count = cntRows && cntRows[0] ? Number(cntRows[0].cnt || 0) : 0;
      pending_customer_count = custCntRows && custCntRows[0] ? Number(custCntRows[0].cnt || 0) : 0;
    } else if (logas !== "custmor" && topbardata[0]?.store_ID) {
      const safeStoreId = String(topbardata[0].store_ID).trim();
      const [cntRows, custCntRows] = await Promise.all([
        mySqlQury(`SELECT COUNT(*) AS cnt FROM tbl_order WHERE order_status = 9 AND store_id = ?`, [safeStoreId]),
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
      submitted_pickup_count = cntRows && cntRows[0] ? Number(cntRows[0].cnt || 0) : 0;
      pending_customer_count = custCntRows && custCntRows[0] ? Number(custCntRows[0].cnt || 0) : 0;
    }

    return {
      logas,
      mutibranch,
      roll: rolldetail,
      topbardata: topbardata[0],
      isstore,
      symbol,
      plac,
      thousands_separator,
      masterstore: masterstore[0],
      notification_data,
      submitted_pickup_count,
      pending_customer_count,
    };
  }catch(error){
    console.log(error);
  }
};

module.exports = access;
