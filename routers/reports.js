const express = require("express");
const router = express.Router();
const auth = require("../middelwer/auth");
const access = require("../middelwer/access");
var Excel = require("exceljs");
const { paginateDataTable } = require("../middelwer/dataTableHelper");
const { mySqlQury } = require("../middelwer/db");
const { ensureAuditSchema } = require("../middelwer/auditLogHelper");
const { resolveUserStoreScope } = require("../middelwer/posSecurityHelper");
var {
  DataDelete,
  DataUpdate,
  DataInsert,
  DataFind
} = require("../middelwer/databaseQurey");

async function hasReportPermission(user, permKey) {
  if (!user || Number(user.loginas) === 0) return false;
  const accessdata = await access(user);
  if (!accessdata || accessdata.logas === "custmor") return false;
  if (accessdata.logas === "master" || accessdata.roll?.rollType === "master") return true;
  const permVal = accessdata.roll?.[permKey] || "";
  return String(permVal).includes("read");
}
//>>>>>>>>>>Daily Reports<<<<<<<<<<<<<
router.get("/daily", auth, async (req, res) => {
  try {
    const { id, roll, store } = req.user;
    const accessdata = await access(req.user);

    const rolldetail = await DataFind(`
  SELECT 
    sr.*, 
    r.roll_status, 
    r.rollType 
  FROM tbl_staff_roll sr
  JOIN tbl_roll r ON sr.main_roll_id = r.id
  WHERE sr.id = ${roll}
`);

console.log(rolldetail[0]);


    if (rolldetail[0].rollType == 'master' && rolldetail[0].reports.includes("read")) {
      var storeList = await DataFind("SELECT * FROM tbl_store WHERE status=1");
      var orders = await DataFind(
        "SELECT COUNT(*) as status_count FROM `tbl_order` WHERE DATE(order_date) = CURDATE() "
      );
      var ordersdeliver = await DataFind(
        "SELECT COUNT(*) as status_count FROM `tbl_order` WHERE order_status=4 AND DATE(stutus_change_date) = CURDATE()"
      );
      var orderstotalseal = await DataFind(
        "SELECT SUM(`gross_total`) as totalsale FROM `tbl_order` WHERE  DATE(order_date) = CURDATE() "
      );
      var orderspayment = await DataFind(
        "SELECT SUM(`debit_amount`) as expence, SUM(`credit_amount`) as payment FROM `tbl_transections` WHERE  DATE(date) = CURDATE()"
      );

      console.log("orders", orders);
    } else if (rolldetail[0].rollType == 'store' && rolldetail[0].reports.includes("read")) {
      var storeList = await DataFind("SELECT * FROM tbl_store WHERE status=1");
      var orders = await DataFind(
        "SELECT COUNT(*) as status_count FROM `tbl_order` WHERE store_id=" +
          store +
          " AND DATE(order_date) = CURDATE() "
      );
      var ordersdeliver = await DataFind(
        "SELECT COUNT(*) as status_count FROM `tbl_order` WHERE store_id=" +
          store +
          " AND order_status=4 AND DATE(stutus_change_date) = CURDATE()"
      );
      var orderstotalseal = await DataFind(
        "SELECT SUM(`gross_total`) as totalsale FROM `tbl_order` WHERE store_id=" +
          store +
          " AND DATE(order_date) = CURDATE() "
      );
      var orderspayment = await DataFind(
        "SELECT SUM(`debit_amount`) as expence, SUM(`credit_amount`) as payment FROM `tbl_transections` WHERE store_id=" +
          store +
          " AND DATE(date) = CURDATE()"
      );
    } else {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }

    orders.length > 0 ? (orders = orders[0].status_count) : (orders = 0);
    ordersdeliver.length > 0
      ? (ordersdeliver = ordersdeliver[0].status_count)
      : (ordersdeliver = 0);

    orderstotalseal.length > 0
      ? orderstotalseal[0].totalsale === null
        ? (orderstotalseal = 0)
        : (orderstotalseal = orderstotalseal[0].totalsale)
      : (orderstotalseal = 0);
    orderspayment.length > 0
      ? orderspayment[0].payment === null
        ? (totalpay = 0)
        : (totalpay = orderspayment[0].payment)
      : (totalpay = 0);
    orderspayment.length > 0
      ? orderspayment[0].expence === null
        ? (expence = 0)
        : (expence = orderspayment[0].expence)
      : (expence = 0);

    res.render("daily_report", {
      accessdata,
      date: new Date(),
      storeList,
      store,
      orders,
      ordersdeliver,
      orderstotalseal,
      totalpay,
      expence,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.log(error);
  }
});

// store and date change
router.post("/report", auth, async (req, res) => {
  try {
    if (!(await hasReportPermission(req.user, "reports"))) {
      return res.status(403).json({ success: false, error: "Not authorized for operational reports" });
    }
    const { date, store } = req.body;

    // var orders = await DataFind(`SELECT COUNT(*) as status_count FROM tbl_order WHERE store_id=${store} AND DATE(order_date) = DATE(${date})`)
    var orders = await DataFind(
      `SELECT COUNT(*) as status_count FROM tbl_order WHERE store_id='${store}' AND DATE(order_date) = '${date}' `
    );
    // var ordersdeliver = await DataFind("SELECT COUNT(*) as status_count FROM tbl_order WHERE store_id="+store+" AND order_status=4 AND DATE(stutus_change_date) = "+date+" ")
    var ordersdeliver = await DataFind(
      `SELECT COUNT(*) as status_count FROM tbl_order WHERE store_id='${store}' AND order_status=4 AND DATE(stutus_change_date) = '${date}' `
    );

    var orderstotalseal = await DataFind(
      `SELECT SUM(gross_total) as totalsale FROM tbl_order WHERE store_id='${store}' AND DATE(order_date) = '${date}' `
    );
    // var orderspayment = await DataFind("SELECT SUM(`debit_amount`) as expence, SUM(`credit_amount`) as payment FROM `tbl_transections` WHERE store_id="+store+" AND DATE(date) = "+date+" ")
    var orderspayment = await DataFind(
      `SELECT SUM(debit_amount) as expence, SUM(credit_amount) as payment FROM tbl_transections WHERE store_id='${store}' AND DATE(date) = '${date}' `
    );

    orderstotalseal[0].totalsale === null
      ? (orderstotalseal = 0)
      : (orderstotalseal = orderstotalseal[0].totalsale);
    orderspayment[0].payment === null
      ? (totalpay = 0)
      : (totalpay = orderspayment[0].payment);
    orderspayment[0].expence === null
      ? (expence = 0)
      : (expence = orderspayment[0].expence);

    res.status(200).json({
      date,
      store,
      orders: orders[0].status_count,
      ordersdeliver: ordersdeliver[0].status_count,
      orderstotalseal,
      totalpay,
      expence,
    });
  } catch (error) {
    console.log(error);
  }
});

//>>>>>>>>>>Orders Reports<<<<<<<<<<<<<
router.get("/order", auth, async (req, res) => {
  try {
    const { id, roll, store } = req.user;
    const accessdata = await access(req.user);

    const rolldetail = await DataFind(`
  SELECT 
    sr.*, 
    r.roll_status, 
    r.rollType 
  FROM tbl_staff_roll sr
  JOIN tbl_roll r ON sr.main_roll_id = r.id
  WHERE sr.id = ${roll}
`);
    if (rolldetail[0].rollType == 'master' &&  rolldetail[0].reports.includes("read")) {
      const multiy = await DataFind("SELECT type FROM tbl_master_shop");
      if (multiy[0].type == 1) {
        var storeList = await DataFind(
          "SELECT * FROM tbl_store WHERE status=1"
        );
        var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_order.gross_total,tbl_customer.name as custoname,
                 tbl_orderstatus.status FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id join tbl_orderstatus on
                tbl_order.order_status=tbl_orderstatus.id  `;
      } else {
         var storeID = await DataFind(`SELECT * FROM tbl_admin WHERE  id= ${id}`)

        var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_order.gross_total,tbl_customer.name as custoname,
                tbl_orderstatus.status FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id join tbl_orderstatus on
               tbl_order.order_status=tbl_orderstatus.id where tbl_order.store_id=${storeID[0].store_ID}`;
      }
    } else if (rolldetail[0].rollType == 'store' &&  rolldetail[0].reports.includes("read")) {
      var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_order.gross_total,tbl_customer.name as custoname,
            tbl_orderstatus.status FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id join tbl_orderstatus on
            tbl_order.order_status=tbl_orderstatus.id where tbl_order.store_id=${store}`;
    } else {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }
    var storeList = await DataFind("SELECT * FROM tbl_store WHERE status=1");
    const orderdata = await DataFind(qury);

    const Ordersatus = await DataFind("SELECT * FROM tbl_orderstatus");

    res.render("order_report", {
      accessdata,
      storeList,
      store,
      Ordersatus,
      orderdata,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.log(error);
  }
});

router.get("/export-order/:id", auth, async (req, res) => {
  try {
    if (!(await hasReportPermission(req.user, "reports"))) {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }
    const startdate = req.params.id.split("+")[0];
    const store = req.params.id.split("+")[1];
    const enddate = req.params.id.split("+")[2];

    if (startdate && enddate) {
      var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_order.gross_total,tbl_customer.name as custoname,
        tbl_orderstatus.status FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id join tbl_orderstatus on
        tbl_order.order_status=tbl_orderstatus.id where tbl_order.store_id=${store} AND order_date >= '${startdate}' AND order_date <=  '${enddate}'`;
    } else if (enddate) {
      var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_order.gross_total,tbl_customer.name as custoname,
        tbl_orderstatus.status FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id join tbl_orderstatus on
        tbl_order.order_status=tbl_orderstatus.id where tbl_order.store_id=${store} AND order_date <=  '${enddate}'`;
    } else if (startdate) {
      var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_order.gross_total,tbl_customer.name as custoname,
        tbl_orderstatus.status FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id join tbl_orderstatus on
        tbl_order.order_status=tbl_orderstatus.id where tbl_order.store_id=${store} AND order_date >= '${startdate}'`;
    } else {
      var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_order.gross_total,tbl_customer.name as custoname,
        tbl_orderstatus.status FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id join tbl_orderstatus on
        tbl_order.order_status=tbl_orderstatus.id where tbl_order.store_id=${store}`;
    }

    const data = await DataFind(qury);

    console.log(222222222);

    let workbook = new Excel.Workbook();
    let worksheet = workbook.addWorksheet("orderreport");

    worksheet.columns = [
      { header: "Order Date", key: "order_date", width: 35 },
      { header: "Order ID", key: "order_id", width: 35 },
      { header: "Customer Name", key: "custoname", width: 40 },
      { header: "Order Amount", key: "gross_total", width: 35 },
      { header: "Status", key: "status", width: 30 },
    ];

    data.forEach(function (row) {
      worksheet.addRow(row);
    });

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader(
      "Content-Disposition",
      "attachment; filename=" + "orderreport.xlsx"
    );
    return workbook.xlsx.write(res).then(function () {
      res.status(200).end;
    });
  } catch (error) {
    console.log(error);
  }
});

router.post("/orderreports", auth, async (req, res) => {
  try {
    if (!(await hasReportPermission(req.user, "reports"))) {
      return res.status(403).json({ success: false, error: "Not authorized for operational reports" });
    }
    const { startdate, store, enddate, status } = req.body;

    const status_qury = `SELECT * FROM tbl_orderstatus where tbl_orderstatus.status='${status}'`;
    const status_id = await DataFind(status_qury);
    // console.log("status_id" , status_id[0].id);

    if (status == "0") {
      if (startdate && enddate) {
        var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_order.gross_total,tbl_customer.name as custoname,
                tbl_orderstatus.status FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id join tbl_orderstatus on
                tbl_order.order_status=tbl_orderstatus.id where tbl_order.store_id='${store}' AND order_date >= '${startdate}' AND order_date <=  '${enddate}'`;
      } else if (enddate) {
        var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_order.gross_total,tbl_customer.name as custoname,
                tbl_orderstatus.status FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id join tbl_orderstatus on
                tbl_order.order_status=tbl_orderstatus.id where tbl_order.store_id='${store}' AND order_date <=  '${enddate}'`;
      } else if (startdate) {
        var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_order.gross_total,tbl_customer.name as custoname,
                tbl_orderstatus.status FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id join tbl_orderstatus on
                tbl_order.order_status=tbl_orderstatus.id where tbl_order.store_id='${store}' AND order_date >= '${startdate}' `;
      } else if (status) {
        // AND order_status = '${status_id[0].id}'
        // var qury = `SELECT * FROM tbl_order where order_status = '${status_id[0].id}'`
        var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_order.gross_total,tbl_customer.name as custoname,
                tbl_orderstatus.status FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id join tbl_orderstatus on
                tbl_order.order_status=tbl_orderstatus.id where tbl_order.store_id='${store}'`;
      } else {
        var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_order.gross_total,tbl_customer.name as custoname,
                tbl_orderstatus.status FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id join tbl_orderstatus on
                tbl_order.order_status=tbl_orderstatus.id where tbl_order.store_id='${store}'`;
      }
    } else {
      if (startdate && enddate) {
        var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_order.gross_total,tbl_customer.name as custoname,
                tbl_orderstatus.status FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id join tbl_orderstatus on
                tbl_order.order_status=tbl_orderstatus.id where tbl_order.store_id='${store}' AND order_date >= '${startdate}' AND order_date <=  '${enddate}' AND order_status = '${status_id[0].id}'`;
      } else if (enddate) {
        var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_order.gross_total,tbl_customer.name as custoname,
                tbl_orderstatus.status FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id join tbl_orderstatus on
                tbl_order.order_status=tbl_orderstatus.id where tbl_order.store_id='${store}' AND order_date <=  '${enddate}' AND order_status = '${status_id[0].id}'`;
      } else if (startdate) {
        var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_order.gross_total,tbl_customer.name as custoname,
                tbl_orderstatus.status FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id join tbl_orderstatus on
                tbl_order.order_status=tbl_orderstatus.id where tbl_order.store_id='${store}' AND order_date >= '${startdate}' AND order_status = '${status_id[0].id}'`;
      } else if (status) {
        // AND order_status = '${status_id[0].id}'
        // var qury = `SELECT * FROM tbl_order where order_status = '${status_id[0].id}'`
        var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_order.gross_total,tbl_customer.name as custoname,
                tbl_orderstatus.status FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id join tbl_orderstatus on
                tbl_order.order_status=tbl_orderstatus.id where tbl_order.store_id='${store}' AND order_status = '${status_id[0].id}' AND order_status = '${status_id[0].id}'`;
      } else {
        var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_order.gross_total,tbl_customer.name as custoname,
                tbl_orderstatus.status FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id join tbl_orderstatus on
                tbl_order.order_status=tbl_orderstatus.id where tbl_order.store_id='${store}' AND order_status = '${status_id[0].id}'`;
      }
    }

    const orderdata = await DataFind(qury);

    res.status(200).json({ startdate, store, enddate, orderdata });
  } catch (error) {
    console.log(error);
  }
});

// >>>>>>> Sales Reports <<<<<<<
router.get("/sales", auth, async (req, res) => {
  try {
    const { id, roll, store } = req.user;
    const accessdata = await access(req.user);

    const rolldetail = await DataFind(`
  SELECT 
    sr.*, 
    r.roll_status, 
    r.rollType 
  FROM tbl_staff_roll sr
  JOIN tbl_roll r ON sr.main_roll_id = r.id
  WHERE sr.id = ${roll}
`);
    if (rolldetail[0].rollType == 'master' && (accessdata?.logas === 'master' || (rolldetail[0].financial_reports && rolldetail[0].financial_reports.includes("read")))) {
      const multiy = await DataFind("SELECT type FROM tbl_master_shop");
      if (multiy[0].type == 1) {
        var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_customer.name as custoname,sub_total,addon_price,extra_discount,coupon_discount,tax_amount,tbl_order.gross_total
                FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id`;
      } else {
         var storeID = await DataFind(`SELECT * FROM tbl_admin WHERE  id= ${id}`)

        var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_customer.name as custoname,sub_total,addon_price,extra_discount,coupon_discount,tax_amount,tbl_order.gross_total
                FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id where tbl_order.store_id=${storeID[0].store_ID}`;
      }
    } else if (rolldetail[0].rollType == 'store' && rolldetail[0].financial_reports && rolldetail[0].financial_reports.includes("read")) {
      var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_customer.name as custoname,sub_total,addon_price,extra_discount,coupon_discount,tax_amount,tbl_order.gross_total
            FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id where tbl_order.store_id=${store}`;
    } else {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }

    var storeList = await DataFind("SELECT * FROM tbl_store WHERE status=1");
    const salesdata = await DataFind(qury);
     
    const Ordersatus = await DataFind("SELECT * FROM tbl_orderstatus ");

    res.render("Sales_report", {
      accessdata,
      storeList,
      store,
      Ordersatus,
      salesdata,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.log(error);
  }
});

router.post("/salesreports", auth, async (req, res) => {
  try {
    if (!(await hasReportPermission(req.user, "financial_reports"))) {
      return res.status(403).json({ success: false, error: "Not authorized for financial reports" });
    }
    const { startdate, store, enddate } = req.body;
    if (startdate && enddate) {
      var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_customer.name as custoname,sub_total,addon_price,extra_discount,coupon_discount,tax_amount,tbl_order.gross_total
            FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id where tbl_order.store_id=${store} AND order_date >= '${startdate}' AND order_date <=  '${enddate}'`;
    } else if (enddate) {
      var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_customer.name as custoname,sub_total,addon_price,extra_discount,coupon_discount,tax_amount,tbl_order.gross_total
            FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id where tbl_order.store_id=${store} AND order_date <=  '${enddate}'`;
    } else if (startdate) {
      var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_customer.name as custoname,sub_total,addon_price,extra_discount,coupon_discount,tax_amount,tbl_order.gross_total
            FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id where tbl_order.store_id=${store} AND order_date >= '${startdate}'`;
    } else {
      var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_customer.name as custoname,sub_total,addon_price,extra_discount,coupon_discount,tax_amount,tbl_order.gross_total
            FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id where tbl_order.store_id=${store}`;
    }

    const salesdata = await DataFind(qury);

    res.status(200).json({ startdate, store, enddate, salesdata });
  } catch (error) {
    console.log(error);
  }
});

router.get("/export-sales/:id", auth, async (req, res) => {
  try {
    if (!(await hasReportPermission(req.user, "financial_reports"))) {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }
    const startdate = req.params.id.split("+")[0];
    const store = req.params.id.split("+")[1];
    const enddate = req.params.id.split("+")[2];

    if (startdate && enddate) {
      var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_customer.name as custoname,sub_total,addon_price,extra_discount,coupon_discount,tax_amount,tbl_order.gross_total
        FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id where tbl_order.store_id=${store} AND order_date >= '${startdate}' AND order_date <=  '${enddate}'`;
    } else if (enddate) {
      var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_customer.name as custoname,sub_total,addon_price,extra_discount,coupon_discount,tax_amount,tbl_order.gross_total
        FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id where tbl_order.store_id=${store} AND order_date <=  '${enddate}'`;
    } else if (startdate) {
      var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_customer.name as custoname,sub_total,addon_price,extra_discount,coupon_discount,tax_amount,tbl_order.gross_total
        FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id where tbl_order.store_id=${store} AND order_date >= '${startdate}'`;
    } else {
      var qury = `SELECT tbl_order.id,tbl_order.order_date,tbl_order.order_id,tbl_customer.name as custoname,sub_total,addon_price,extra_discount,coupon_discount,tax_amount,tbl_order.gross_total
        FROM tbl_order join tbl_customer on tbl_order.customer_id=tbl_customer.id where tbl_order.store_id=${store}`;
    }

    const data = await DataFind(qury);

    let workbook = new Excel.Workbook();
    let worksheet = workbook.addWorksheet("orderreport");

    worksheet.columns = [
      { header: "Order Date", key: "order_date", width: 35 },
      { header: "Order ID", key: "order_id", width: 35 },
      { header: "Customer Name", key: "custoname", width: 40 },
      { header: "Sub Total", key: "sub_total", width: 35 },
      { header: "Addon Total", key: "addon_price", width: 35 },
      { header: "Extra Discount", key: "extra_discount", width: 35 },
      { header: "Coupon Discount", key: "coupon_discount", width: 35 },
      { header: "Tax Amount", key: "tax_amount", width: 35 },
      { header: "Order Amount", key: "gross_total", width: 35 },
    ];

    data.forEach(function (row) {
      worksheet.addRow(row);
    });

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader(
      "Content-Disposition",
      "attachment; filename=" + "orderreport.xlsx"
    );
    return workbook.xlsx.write(res).then(function () {
      res.status(200).end;
    });
  } catch (error) {
    console.log(error);
  }
});

// >>>>>> Expence report >>>>>>>>>>>>>>
router.get("/expence", auth, async (req, res) => {
  try {
    const { id, roll, store } = req.user;
    const accessdata = await access(req.user);

    const rolldetail = await DataFind(`
  SELECT 
    sr.*, 
    r.roll_status, 
    r.rollType 
  FROM tbl_staff_roll sr
  JOIN tbl_roll r ON sr.main_roll_id = r.id
  WHERE sr.id = ${roll}
`);
    if ( rolldetail[0].rollType == 'master' && (accessdata?.logas === 'master' || (rolldetail[0].financial_reports && rolldetail[0].financial_reports.includes("read")))) {
      const multiy = await DataFind("SELECT type FROM tbl_master_shop");
      if (multiy[0].type == 1) {
        var qury = `SELECT tbl_expense.id,tbl_expense.date,tbl_exp_cat.cat_name,tbl_expense.amount,tbl_expense.taxpercent,((tbl_expense.amount * tbl_expense.taxpercent)/100) as taxamount ,tbl_account.ac_name FROM tbl_expense
                join tbl_exp_cat on tbl_expense.category=tbl_exp_cat.id join tbl_account on tbl_expense.payment_mode=tbl_account.id`;
      } else {
        
        var qury = `SELECT tbl_expense.id,tbl_expense.date,tbl_exp_cat.cat_name,tbl_expense.amount,tbl_expense.taxpercent,((tbl_expense.amount * tbl_expense.taxpercent)/100) as taxamount ,tbl_account.ac_name FROM tbl_expense
                join tbl_exp_cat on tbl_expense.category=tbl_exp_cat.id join tbl_account on tbl_expense.payment_mode=tbl_account.id where tbl_expense.store_ID=${store}`;
      }
    } else if ( rolldetail[0].rollType == 'store' && rolldetail[0].financial_reports && rolldetail[0].financial_reports.includes("read")) {
      var qury = `SELECT tbl_expense.id,tbl_expense.date,tbl_exp_cat.cat_name,tbl_expense.amount,tbl_expense.taxpercent,((tbl_expense.amount * tbl_expense.taxpercent)/100) as taxamount ,tbl_account.ac_name FROM tbl_expense
            join tbl_exp_cat on tbl_expense.category=tbl_exp_cat.id join tbl_account on tbl_expense.payment_mode=tbl_account.id where tbl_expense.store_ID=${store}`;
    } else {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }

    var storeList = await DataFind("SELECT * FROM tbl_store WHERE status=1");
    const Expencedata = await DataFind(qury);
    const Ordersatus = await DataFind("SELECT * FROM tbl_orderstatus ");

    res.render("Expence_report", {
      accessdata,
      storeList,
      store,
      Ordersatus,
      Expencedata,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.log(error);
  }
});

router.post("/expencereport", auth, async (req, res) => {
  try {
    if (!(await hasReportPermission(req.user, "financial_reports"))) {
      return res.status(403).json({ success: false, error: "Not authorized for financial reports" });
    }
    const { startdate, store, enddate } = req.body;
    if (startdate && enddate) {
      var qury = `SELECT tbl_expense.id,tbl_expense.date,tbl_exp_cat.cat_name,tbl_expense.amount,tbl_expense.taxpercent,((tbl_expense.amount * tbl_expense.taxpercent)/100) as taxamount ,tbl_account.ac_name FROM tbl_expense
            join tbl_exp_cat on tbl_expense.category=tbl_exp_cat.id join tbl_account on tbl_expense.payment_mode=tbl_account.id where tbl_expense.store_ID=${store} AND tbl_expense.date >= '${startdate}' AND tbl_expense.date <=  '${enddate}'`;
    } else if (enddate) {
      var qury = `SELECT tbl_expense.id,tbl_expense.date,tbl_exp_cat.cat_name,tbl_expense.amount,tbl_expense.taxpercent,((tbl_expense.amount * tbl_expense.taxpercent)/100) as taxamount ,tbl_account.ac_name FROM tbl_expense
            join tbl_exp_cat on tbl_expense.category=tbl_exp_cat.id join tbl_account on tbl_expense.payment_mode=tbl_account.id where tbl_expense.store_ID=${store} AND tbl_expense.date <=  '${enddate}'`;
    } else if (startdate) {
      var qury = `SELECT tbl_expense.id,tbl_expense.date,tbl_exp_cat.cat_name,tbl_expense.amount,tbl_expense.taxpercent,((tbl_expense.amount * tbl_expense.taxpercent)/100) as taxamount ,tbl_account.ac_name FROM tbl_expense
            join tbl_exp_cat on tbl_expense.category=tbl_exp_cat.id join tbl_account on tbl_expense.payment_mode=tbl_account.id where tbl_expense.store_ID=${store} AND tbl_expense.date >= '${startdate}'`;
    } else {
      var qury = `SELECT tbl_expense.id,tbl_expense.date,tbl_exp_cat.cat_name,tbl_expense.amount,tbl_expense.taxpercent,((tbl_expense.amount * tbl_expense.taxpercent)/100) as taxamount ,tbl_account.ac_name FROM tbl_expense
            join tbl_exp_cat on tbl_expense.category=tbl_exp_cat.id join tbl_account on tbl_expense.payment_mode=tbl_account.id where tbl_expense.store_ID=${store}`;
    }

    const expencedata = await DataFind(qury);

    res.status(200).json({ startdate, store, enddate, expencedata });
  } catch (error) {
    console.log(error);
  }
});

router.get("/export-expence/:id", auth, async (req, res) => {
  try {
    if (!(await hasReportPermission(req.user, "financial_reports"))) {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }
    const startdate = req.params.id.split("+")[0];
    const store = req.params.id.split("+")[1];
    const enddate = req.params.id.split("+")[2];
    if (startdate && enddate) {
      console.log(11111111);
      var qury = `SELECT tbl_expense.id,tbl_expense.date,tbl_exp_cat.cat_name,tbl_expense.amount,tbl_expense.taxpercent,((tbl_expense.amount * tbl_expense.taxpercent)/100) as taxamount ,tbl_account.ac_name FROM tbl_expense
        join tbl_exp_cat on tbl_expense.category=tbl_exp_cat.id join tbl_account on tbl_expense.payment_mode=tbl_account.id where tbl_expense.store_ID=${store} AND tbl_expense.date >= '${startdate}' AND tbl_expense.date <=  '${enddate}'`;
    } else if (enddate) {
      console.log(2222222);
      var qury = `SELECT tbl_expense.id,tbl_expense.date,tbl_exp_cat.cat_name,tbl_expense.amount,tbl_expense.taxpercent,((tbl_expense.amount * tbl_expense.taxpercent)/100) as taxamount ,tbl_account.ac_name FROM tbl_expense
        join tbl_exp_cat on tbl_expense.category=tbl_exp_cat.id join tbl_account on tbl_expense.payment_mode=tbl_account.id where tbl_expense.store_ID=${store} AND tbl_expense.date <=  '${enddate}'`;
    } else if (startdate) {
      console.log(33333);
      var qury = `SELECT tbl_expense.id,tbl_expense.date,tbl_exp_cat.cat_name,tbl_expense.amount,tbl_expense.taxpercent,((tbl_expense.amount * tbl_expense.taxpercent)/100) as taxamount ,tbl_account.ac_name FROM tbl_expense
        join tbl_exp_cat on tbl_expense.category=tbl_exp_cat.id join tbl_account on tbl_expense.payment_mode=tbl_account.id where tbl_expense.store_ID=${store} AND tbl_expense.date >= '${startdate}'`;
    } else {
      console.log(44444);
      var qury = `SELECT tbl_expense.id,tbl_expense.date,tbl_exp_cat.cat_name,tbl_expense.amount,tbl_expense.taxpercent,((tbl_expense.amount * tbl_expense.taxpercent)/100) as taxamount ,tbl_account.ac_name FROM tbl_expense
        join tbl_exp_cat on tbl_expense.category=tbl_exp_cat.id join tbl_account on tbl_expense.payment_mode=tbl_account.id where tbl_expense.store_ID=${store}`;
    }

    const data = await DataFind(qury);

    console.log(data);

    let workbook = new Excel.Workbook();
    let worksheet = workbook.addWorksheet("orderreport");

    worksheet.columns = [
      { header: "Expence Date", key: "date", width: 35 },
      { header: "Towards", key: "cat_name", width: 35 },
      { header: "Expence Amount", key: "amount", width: 40 },
      { header: "Tax %", key: "taxpercent", width: 35 },
      { header: "Tax Amount", key: "taxamount", width: 35 },
      { header: "Payment Mode", key: "ac_name", width: 35 },
    ];

    data.forEach(function (row) {
      worksheet.addRow(row);
    });

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader(
      "Content-Disposition",
      "attachment; filename=" + "orderreport.xlsx"
    );
    return workbook.xlsx.write(res).then(function () {
      res.status(200).end;
    });
  } catch (error) {
    console.log(error);
  }
});

//>>>>>>>>>> tax Reports<<<<<<<<<<<<<
router.get("/tax", auth, async (req, res) => {
  try {
    const { id, roll, store } = req.user;
    const accessdata = await access(req.user);

    const rolldetail = await DataFind(`
  SELECT 
    sr.*, 
    r.roll_status, 
    r.rollType 
  FROM tbl_staff_roll sr
  JOIN tbl_roll r ON sr.main_roll_id = r.id
  WHERE sr.id = ${roll}
`);
    if (rolldetail[0].rollType == 'master' && (accessdata?.logas === 'master' || (rolldetail[0].financial_reports && rolldetail[0].financial_reports.includes("read")))) {
      const multiy = await DataFind("SELECT type FROM tbl_master_shop");
      if (multiy[0].type == 1) {
        var qury = `SELECT tbl_expense.date,tbl_exp_cat.cat_name as particulars,tbl_expense.amount,((tbl_expense.amount * tbl_expense.taxpercent)/100) as taxamount , ((tbl_expense.amount-(tbl_expense.amount * tbl_expense.taxpercent)/100)) as befortax FROM tbl_expense
                join tbl_exp_cat on tbl_expense.category=tbl_exp_cat.id`;
      } else {
         var storeID = await DataFind(`SELECT * FROM tbl_admin WHERE  id= ${id}`)

        var qury = `SELECT tbl_expense.date,tbl_exp_cat.cat_name as particulars,tbl_expense.amount,((tbl_expense.amount * tbl_expense.taxpercent)/100) as taxamount , ((tbl_expense.amount-(tbl_expense.amount * tbl_expense.taxpercent)/100)) as befortax FROM tbl_expense
                join tbl_exp_cat on tbl_expense.category=tbl_exp_cat.id where tbl_expense.store_ID=${storeID[0].store_ID}`;
      }
    } else if (rolldetail[0].rollType == 'store' && rolldetail[0].financial_reports && rolldetail[0].financial_reports.includes("read")) {
      var qury = `SELECT tbl_expense.date,tbl_exp_cat.cat_name as particulars,tbl_expense.amount,((tbl_expense.amount * tbl_expense.taxpercent)/100) as taxamount , ((tbl_expense.amount-(tbl_expense.amount * tbl_expense.taxpercent)/100)) as befortax FROM tbl_expense
            join tbl_exp_cat on tbl_expense.category=tbl_exp_cat.id where tbl_expense.store_ID=${store}`;
    } else {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }
    var storeList = await DataFind("SELECT * FROM tbl_store WHERE status=1");
    const taxdata = await DataFind(qury);

    res.render("tax_report", {
      accessdata,
      storeList,
      store,
      taxdata,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.log(error);
  }
});

router.get("/export-tax/:id", auth, async (req, res) => {
  try {
    if (!(await hasReportPermission(req.user, "financial_reports"))) {
      req.flash("error", "Your Are Not Authorized For this");
      return res.redirect(req.get("Referrer") || "/");
    }
    const startdate = req.params.id.split("+")[0];
    const store = req.params.id.split("+")[1];
    const enddate = req.params.id.split("+")[2];
    const filter = req.params.id.split("+")[3];

    if (filter == 0) {
      if (startdate && enddate) {
        var qury = `SELECT tbl_expense.date,tbl_exp_cat.cat_name as particulars,tbl_expense.amount,((tbl_expense.amount * tbl_expense.taxpercent)/100) as taxamount , ((tbl_expense.amount-(tbl_expense.amount * tbl_expense.taxpercent)/100)) as befortax FROM tbl_expense
            join tbl_exp_cat on tbl_expense.category=tbl_exp_cat.id where tbl_expense.store_ID=${store} AND tbl_expense.date >= '${startdate}' AND tbl_expense.date <=  '${enddate}'`;
      } else if (enddate) {
        var qury = `SELECT tbl_expense.date,tbl_exp_cat.cat_name as particulars,tbl_expense.amount,((tbl_expense.amount * tbl_expense.taxpercent)/100) as taxamount , ((tbl_expense.amount-(tbl_expense.amount * tbl_expense.taxpercent)/100)) as befortax FROM tbl_expense
            join tbl_exp_cat on tbl_expense.category=tbl_exp_cat.id where tbl_expense.store_ID=${store} AND tbl_expense.date <=  '${enddate}'`;
      } else if (startdate) {
        var qury = `SELECT tbl_expense.date,tbl_exp_cat.cat_name as particulars,tbl_expense.amount,((tbl_expense.amount * tbl_expense.taxpercent)/100) as taxamount , ((tbl_expense.amount-(tbl_expense.amount * tbl_expense.taxpercent)/100)) as befortax FROM tbl_expense
            join tbl_exp_cat on tbl_expense.category=tbl_exp_cat.id where tbl_expense.store_ID=${store} AND tbl_expense.date >= '${startdate}'`;
      } else {
        var qury = `SELECT tbl_expense.date,tbl_exp_cat.cat_name as particulars,tbl_expense.amount,((tbl_expense.amount * tbl_expense.taxpercent)/100) as taxamount , ((tbl_expense.amount-(tbl_expense.amount * tbl_expense.taxpercent)/100)) as befortax FROM tbl_expense
            join tbl_exp_cat on tbl_expense.category=tbl_exp_cat.id where tbl_expense.store_ID=${store}`;
      }
    } else {
      if (startdate && enddate) {
        var qury = `SELECT tbl_order.order_date as date,tbl_order.order_id as particulars,tbl_order.gross_total as amount,
            tbl_order.tax_amount as taxamount, (tbl_order.gross_total - tbl_order.tax_amount) as befortax FROM tbl_order  where 
            tbl_order.store_id=${store} AND tbl_order.order_date >= '${startdate}' AND tbl_order.order_date <=  '${enddate}'`;
      } else if (enddate) {
        var qury = `SELECT tbl_order.order_date as date,tbl_order.order_id as particulars,tbl_order.gross_total as amount,
            tbl_order.tax_amount as taxamount, (tbl_order.gross_total - tbl_order.tax_amount) as befortax FROM tbl_order  where 
            tbl_order.store_id=${store} AND tbl_order.order_date <=  '${enddate}'`;
      } else if (startdate) {
        var qury = `SELECT tbl_order.order_date as date,tbl_order.order_id as particulars,tbl_order.gross_total as amount,
            tbl_order.tax_amount as taxamount, (tbl_order.gross_total - tbl_order.tax_amount) as befortax FROM tbl_order  where 
            tbl_order.store_id=${store} AND tbl_order.order_date >= '${startdate}'`;
      } else {
        var qury = `SELECT tbl_order.order_date as date,tbl_order.order_id as particulars,tbl_order.gross_total as amount,
            tbl_order.tax_amount as taxamount, (tbl_order.gross_total - tbl_order.tax_amount) as befortax FROM tbl_order  where 
            tbl_order.store_id=${store}`;
      }
    }

    const data = await DataFind(qury);

    let workbook = new Excel.Workbook();
    let worksheet = workbook.addWorksheet("orderreport");

    worksheet.columns = [
      { header: "Date", key: "date", width: 35 },
      { header: "Particulars", key: "particulars", width: 35 },
      { header: "Before Tax", key: "befortax", width: 40 },
      { header: "Tax Amount", key: "taxamount:", width: 35 },
      { header: "Total Amount", key: "amount", width: 30 },
    ];

    data.forEach(function (row) {
      worksheet.addRow(row);
    });

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader(
      "Content-Disposition",
      "attachment; filename=" + "orderreport.xlsx"
    );
    return workbook.xlsx.write(res).then(function () {
      res.status(200).end;
    });
  } catch (error) {
    console.log(error);
  }
});

router.post("/taxreport", auth, async (req, res) => {
  try {
    if (!(await hasReportPermission(req.user, "financial_reports"))) {
      return res.status(403).json({ success: false, error: "Not authorized for financial reports" });
    }
    const { store, startdate, enddate, filter } = req.body;
    if (filter == 0) {
      if (startdate && enddate) {
        var qury = `SELECT tbl_expense.date,tbl_exp_cat.cat_name as particulars,tbl_expense.amount,((tbl_expense.amount * tbl_expense.taxpercent)/100) as taxamount , ((tbl_expense.amount-(tbl_expense.amount * tbl_expense.taxpercent)/100)) as befortax FROM tbl_expense
                join tbl_exp_cat on tbl_expense.category=tbl_exp_cat.id where tbl_expense.store_ID=${store} AND tbl_expense.date >= '${startdate}' AND tbl_expense.date <=  '${enddate}'`;
      } else if (enddate) {
        var qury = `SELECT tbl_expense.date,tbl_exp_cat.cat_name as particulars,tbl_expense.amount,((tbl_expense.amount * tbl_expense.taxpercent)/100) as taxamount , ((tbl_expense.amount-(tbl_expense.amount * tbl_expense.taxpercent)/100)) as befortax FROM tbl_expense
                join tbl_exp_cat on tbl_expense.category=tbl_exp_cat.id where tbl_expense.store_ID=${store} AND tbl_expense.date <=  '${enddate}'`;
      } else if (startdate) {
        var qury = `SELECT tbl_expense.date,tbl_exp_cat.cat_name as particulars,tbl_expense.amount,((tbl_expense.amount * tbl_expense.taxpercent)/100) as taxamount , ((tbl_expense.amount-(tbl_expense.amount * tbl_expense.taxpercent)/100)) as befortax FROM tbl_expense
                join tbl_exp_cat on tbl_expense.category=tbl_exp_cat.id where tbl_expense.store_ID=${store} AND tbl_expense.date >= '${startdate}'`;
      } else {
        var qury = `SELECT tbl_expense.date,tbl_exp_cat.cat_name as particulars,tbl_expense.amount,((tbl_expense.amount * tbl_expense.taxpercent)/100) as taxamount , ((tbl_expense.amount-(tbl_expense.amount * tbl_expense.taxpercent)/100)) as befortax FROM tbl_expense
                join tbl_exp_cat on tbl_expense.category=tbl_exp_cat.id where tbl_expense.store_ID=${store}`;
      }
    } else {
      if (startdate && enddate) {
        var qury = `SELECT tbl_order.order_date as date,tbl_order.order_id as particulars,tbl_order.gross_total as amount,
                tbl_order.tax_amount as taxamount, (tbl_order.gross_total - tbl_order.tax_amount) as befortax FROM tbl_order  where 
                tbl_order.store_id=${store} AND tbl_order.order_date >= '${startdate}' AND tbl_order.order_date <=  '${enddate}'`;
      } else if (enddate) {
        var qury = `SELECT tbl_order.order_date as date,tbl_order.order_id as particulars,tbl_order.gross_total as amount,
                tbl_order.tax_amount as taxamount, (tbl_order.gross_total - tbl_order.tax_amount) as befortax FROM tbl_order  where 
                tbl_order.store_id=${store} AND tbl_order.order_date <=  '${enddate}'`;
      } else if (startdate) {
        var qury = `SELECT tbl_order.order_date as date,tbl_order.order_id as particulars,tbl_order.gross_total as amount,
                tbl_order.tax_amount as taxamount, (tbl_order.gross_total - tbl_order.tax_amount) as befortax FROM tbl_order  where 
                tbl_order.store_id=${store} AND tbl_order.order_date >= '${startdate}'`;
      } else {
        var qury = `SELECT tbl_order.order_date as date,tbl_order.order_id as particulars,tbl_order.gross_total as amount,
                tbl_order.tax_amount as taxamount, (tbl_order.gross_total - tbl_order.tax_amount) as befortax FROM tbl_order  where 
                tbl_order.store_id=${store}`;
      }
    }

    const taxdata = await DataFind(qury);

    res.status(200).json({ store, startdate, enddate, filter, taxdata });
  } catch (error) {
    console.log(error);
  }
});

// >>>>>>>>>> PROFIT AND LOSS REPORT <<<<<<<<<<
async function getProfitLossData({ store, startdate, enddate }) {
  let orderWhere = [];
  let expenseWhere = [];

  if (store && store != "0" && store != "all") {
    orderWhere.push(`tbl_order.store_id = ${Number(store)}`);
    expenseWhere.push(`tbl_expense.store_ID = ${Number(store)}`);
  }

  if (startdate) {
    orderWhere.push(`DATE(tbl_order.order_date) >= '${startdate}'`);
    expenseWhere.push(`DATE(tbl_expense.date) >= '${startdate}'`);
  }

  if (enddate) {
    orderWhere.push(`DATE(tbl_order.order_date) <= '${enddate}'`);
    expenseWhere.push(`DATE(tbl_expense.date) <= '${enddate}'`);
  }

  expenseWhere.push(`(tbl_expense.delet_flage = 0 OR tbl_expense.delet_flage IS NULL)`);

  const orderWhereSql = orderWhere.length > 0 ? `WHERE ${orderWhere.join(" AND ")}` : "";
  const expenseWhereSql = expenseWhere.length > 0 ? `WHERE ${expenseWhere.join(" AND ")}` : "";

  // 1. Revenue Aggregation
  const revSummaryQuery = `
    SELECT 
      COUNT(*) as order_count,
      COALESCE(SUM(sub_total), 0) as total_subtotal,
      COALESCE(SUM(addon_price), 0) as total_addon,
      COALESCE(SUM(extra_discount), 0) as total_extra_discount,
      COALESCE(SUM(coupon_discount), 0) as total_coupon_discount,
      COALESCE(SUM(tax_amount), 0) as total_tax_amount,
      COALESCE(SUM(gross_total), 0) as total_gross,
      COALESCE(SUM(paid_amount), 0) as total_paid
    FROM tbl_order
    ${orderWhereSql}
  `;
  const revSummaryRows = await DataFind(revSummaryQuery);
  const rev = revSummaryRows[0] || {};

  const totalSubtotal = parseFloat(rev.total_subtotal || 0);
  const totalAddon = parseFloat(rev.total_addon || 0);
  const totalExtraDisc = parseFloat(rev.total_extra_discount || 0);
  const totalCouponDisc = parseFloat(rev.total_coupon_discount || 0);
  const totalDiscounts = totalExtraDisc + totalCouponDisc;
  const grossSales = totalSubtotal + totalAddon;
  const netRevenue = grossSales - totalDiscounts;
  const totalSalesTax = parseFloat(rev.total_tax_amount || 0);
  const totalGross = parseFloat(rev.total_gross || 0);
  const totalPaid = parseFloat(rev.total_paid || 0);
  const orderCount = parseInt(rev.order_count || 0, 10);

  // 2. Expense Aggregation
  const expSummaryQuery = `
    SELECT 
      COUNT(*) as expense_count,
      COALESCE(SUM(amount), 0) as total_expense,
      COALESCE(SUM((amount * COALESCE(taxpercent, 0)) / 100), 0) as total_expense_tax
    FROM tbl_expense
    ${expenseWhereSql}
  `;
  const expSummaryRows = await DataFind(expSummaryQuery);
  const exp = expSummaryRows[0] || {};

  const totalExpense = parseFloat(exp.total_expense || 0);
  const totalExpenseTax = parseFloat(exp.total_expense_tax || 0);
  const expenseCount = parseInt(exp.expense_count || 0, 10);

  // 3. Category Breakdown for Expenses
  const expCatQuery = `
    SELECT 
      COALESCE(tbl_exp_cat.cat_name, 'Uncategorized / Other') as category_name,
      COUNT(*) as count,
      COALESCE(SUM(tbl_expense.amount), 0) as total_amount
    FROM tbl_expense
    LEFT JOIN tbl_exp_cat ON tbl_expense.category = tbl_exp_cat.id
    ${expenseWhereSql}
    GROUP BY tbl_expense.category, tbl_exp_cat.cat_name
    ORDER BY total_amount DESC
  `;
  const categoryBreakdown = await DataFind(expCatQuery);

  // 4. Detailed Orders (Limit 500)
  const ordersListQuery = `
    SELECT 
      tbl_order.id,
      tbl_order.order_id,
      DATE_FORMAT(tbl_order.order_date, '%Y-%m-%d') as order_date,
      COALESCE(tbl_customer.name, 'Unknown Customer') as customer_name,
      COALESCE(tbl_store.name, 'Store') as store_name,
      tbl_order.sub_total,
      tbl_order.addon_price,
      (tbl_order.extra_discount + tbl_order.coupon_discount) as total_discount,
      (tbl_order.sub_total + tbl_order.addon_price - (tbl_order.extra_discount + tbl_order.coupon_discount)) as net_amount,
      tbl_order.tax_amount,
      tbl_order.gross_total,
      tbl_order.paid_amount
    FROM tbl_order
    LEFT JOIN tbl_customer ON tbl_order.customer_id = tbl_customer.id
    LEFT JOIN tbl_store ON tbl_order.store_id = tbl_store.id
    ${orderWhereSql}
    ORDER BY tbl_order.order_date DESC, tbl_order.id DESC
    LIMIT 500
  `;
  const ordersList = await DataFind(ordersListQuery);

  // 5. Detailed Expenses (Limit 500)
  const expensesListQuery = `
    SELECT 
      tbl_expense.id,
      DATE_FORMAT(tbl_expense.date, '%Y-%m-%d') as expense_date,
      COALESCE(tbl_exp_cat.cat_name, 'Uncategorized') as category_name,
      COALESCE(tbl_expense.towards, '-') as towards,
      COALESCE(tbl_account.ac_name, 'Cash / Account') as account_name,
      COALESCE(tbl_store.name, 'Store') as store_name,
      tbl_expense.amount,
      tbl_expense.taxpercent,
      ((tbl_expense.amount * COALESCE(tbl_expense.taxpercent, 0)) / 100) as tax_amount
    FROM tbl_expense
    LEFT JOIN tbl_exp_cat ON tbl_expense.category = tbl_exp_cat.id
    LEFT JOIN tbl_account ON tbl_expense.payment_mode = tbl_account.id
    LEFT JOIN tbl_store ON tbl_expense.store_ID = tbl_store.id
    ${expenseWhereSql}
    ORDER BY tbl_expense.date DESC, tbl_expense.id DESC
    LIMIT 500
  `;
  const expensesList = await DataFind(expensesListQuery);

  // 6. Net Profit / Loss Calculations
  const netProfit = netRevenue - totalExpense;
  const profitMargin = netRevenue > 0 ? (netProfit / netRevenue) * 100 : 0;
  const netTax = totalSalesTax - totalExpenseTax;

  return {
    metrics: {
      grossSales: grossSales.toFixed(2),
      totalSubtotal: totalSubtotal.toFixed(2),
      totalAddon: totalAddon.toFixed(2),
      totalDiscounts: totalDiscounts.toFixed(2),
      netRevenue: netRevenue.toFixed(2),
      totalSalesTax: totalSalesTax.toFixed(2),
      totalGross: totalGross.toFixed(2),
      totalPaid: totalPaid.toFixed(2),
      orderCount,
      totalExpense: totalExpense.toFixed(2),
      totalExpenseTax: totalExpenseTax.toFixed(2),
      expenseCount,
      netProfit: netProfit.toFixed(2),
      profitMargin: profitMargin.toFixed(2),
      netTax: netTax.toFixed(2),
      isProfit: netProfit >= 0
    },
    categoryBreakdown,
    ordersList,
    expensesList
  };
}

// GET /report/profit-loss
router.get("/profit-loss", auth, async (req, res) => {
  try {
    const { id, roll, store } = req.user;
    const accessdata = await access(req.user);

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
      (!accessdata || accessdata.logas !== "master") &&
        (!rolldetail[0].financial_reports ||
          !rolldetail[0].financial_reports.includes("read"))
    ) {
      req.flash("error", "You are not authorized to view financial reports");
      return res.redirect(req.get("Referrer") || "/");
    }

    const isMaster = rolldetail[0].rollType === "master";
    var storeList = await DataFind("SELECT * FROM tbl_store WHERE status=1");

    // Default Date Range: Current Month
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    const startdate = `${year}-${month}-01`;
    const enddate = `${year}-${month}-${day}`;
    const selectedStore = isMaster ? req.query.store || "0" : store;

    const data = await getProfitLossData({
      store: selectedStore,
      startdate,
      enddate
    });

    res.render("profit_loss_report", {
      accessdata,
      storeList,
      store: selectedStore,
      isMaster,
      startdate,
      enddate,
      metrics: data.metrics,
      categoryBreakdown: data.categoryBreakdown,
      ordersList: data.ordersList,
      expensesList: data.expensesList,
      language: req.language_data,
      language_name: req.language_name
    });
  } catch (error) {
    console.error("Error in /report/profit-loss:", error);
    req.flash("error", "Error loading Profit and Loss report");
    res.redirect("/report/daily");
  }
});

// POST /report/profit-loss-data (AJAX)
router.post("/profit-loss-data", auth, async (req, res) => {
  try {
    if (!(await hasReportPermission(req.user, "financial_reports"))) {
      return res.status(403).json({ success: false, message: "You are not authorized to view financial reports" });
    }
    const { store, startdate, enddate } = req.body;
    const data = await getProfitLossData({ store, startdate, enddate });
    res.status(200).json({
      success: true,
      store,
      startdate,
      enddate,
      metrics: data.metrics,
      categoryBreakdown: data.categoryBreakdown,
      ordersList: data.ordersList,
      expensesList: data.expensesList
    });
  } catch (error) {
    console.error("Error in /report/profit-loss-data:", error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// GET /report/export-profit-loss/:id
router.get("/export-profit-loss/:id", auth, async (req, res) => {
  try {
    if (!(await hasReportPermission(req.user, "financial_reports"))) {
      req.flash("error", "You are not authorized to export financial reports");
      return res.redirect(req.get("Referrer") || "/");
    }
    const parts = req.params.id.split("+");
    const startdate = parts[0] || "";
    const store = parts[1] || "0";
    const enddate = parts[2] || "";

    const data = await getProfitLossData({ store, startdate, enddate });

    let workbook = new Excel.Workbook();
    workbook.creator = "Green Process";
    workbook.lastModifiedBy = "Green Process";
    workbook.created = new Date();

    // SHEET 1: Executive Summary
    let sheetSummary = workbook.addWorksheet("P&L Summary");
    sheetSummary.columns = [
      { header: "Financial Indicator", key: "indicator", width: 40 },
      { header: "Amount", key: "amount", width: 25 },
      { header: "Notes / Description", key: "notes", width: 45 }
    ];

    sheetSummary.addRow({
      indicator: "REPORT PERIOD",
      amount: `${startdate || "All Time"} to ${enddate || "Present"}`,
      notes: store && store !== "0" ? `Store ID: ${store}` : "All Stores"
    });
    sheetSummary.addRow({});

    sheetSummary.addRow({
      indicator: "1. OPERATING REVENUE",
      amount: "",
      notes: ""
    });
    sheetSummary.addRow({
      indicator: "   Service Subtotal",
      amount: parseFloat(data.metrics.totalSubtotal),
      notes: "Base service charges"
    });
    sheetSummary.addRow({
      indicator: "   Addon Charges",
      amount: parseFloat(data.metrics.totalAddon),
      notes: "Extra addons & customized care"
    });
    sheetSummary.addRow({
      indicator: "   Total Discounts (Coupons & Extra)",
      amount: -parseFloat(data.metrics.totalDiscounts),
      notes: "Reductions given to customers"
    });
    sheetSummary.addRow({
      indicator: "NET OPERATING REVENUE",
      amount: parseFloat(data.metrics.netRevenue),
      notes: "Subtotal + Addons - Discounts"
    });
    sheetSummary.addRow({});

    sheetSummary.addRow({
      indicator: "2. OPERATING EXPENSES",
      amount: "",
      notes: ""
    });
    data.categoryBreakdown.forEach((cat) => {
      sheetSummary.addRow({
        indicator: `   ${cat.category_name}`,
        amount: parseFloat(cat.total_amount),
        notes: `${cat.count} expense entries`
      });
    });
    sheetSummary.addRow({
      indicator: "TOTAL OPERATING EXPENSES",
      amount: parseFloat(data.metrics.totalExpense),
      notes: "Sum of all operating expenses"
    });
    sheetSummary.addRow({});

    sheetSummary.addRow({
      indicator: "3. BOTTOM LINE RESULTS",
      amount: "",
      notes: ""
    });
    sheetSummary.addRow({
      indicator: data.metrics.isProfit ? "NET PROFIT" : "NET LOSS",
      amount: parseFloat(data.metrics.netProfit),
      notes: `${data.metrics.profitMargin}% Profit Margin`
    });
    sheetSummary.addRow({});

    sheetSummary.addRow({
      indicator: "4. TAX OVERVIEW (Informational)",
      amount: "",
      notes: ""
    });
    sheetSummary.addRow({
      indicator: "   Sales Tax Collected (Output Tax)",
      amount: parseFloat(data.metrics.totalSalesTax),
      notes: "Collected from customer orders"
    });
    sheetSummary.addRow({
      indicator: "   Expense Tax Paid (Input Tax)",
      amount: parseFloat(data.metrics.totalExpenseTax),
      notes: "Paid on business expenses"
    });
    sheetSummary.addRow({
      indicator: "   Net Tax Position",
      amount: parseFloat(data.metrics.netTax),
      notes: "Output Tax - Input Tax"
    });

    // SHEET 2: Orders Detail
    let sheetOrders = workbook.addWorksheet("Orders Detail");
    sheetOrders.columns = [
      { header: "Order Date", key: "order_date", width: 16 },
      { header: "Order ID", key: "order_id", width: 18 },
      { header: "Customer Name", key: "customer_name", width: 25 },
      { header: "Store", key: "store_name", width: 20 },
      { header: "Subtotal", key: "sub_total", width: 15 },
      { header: "Addon", key: "addon_price", width: 15 },
      { header: "Discount", key: "total_discount", width: 15 },
      { header: "Net Amount", key: "net_amount", width: 16 },
      { header: "Tax", key: "tax_amount", width: 15 },
      { header: "Gross Total", key: "gross_total", width: 16 }
    ];
    data.ordersList.forEach((ord) => sheetOrders.addRow(ord));

    // SHEET 3: Expenses Detail
    let sheetExpenses = workbook.addWorksheet("Expenses Detail");
    sheetExpenses.columns = [
      { header: "Expense Date", key: "expense_date", width: 16 },
      { header: "Category", key: "category_name", width: 28 },
      { header: "Towards / Description", key: "towards", width: 30 },
      { header: "Payment Account", key: "account_name", width: 22 },
      { header: "Store", key: "store_name", width: 20 },
      { header: "Amount", key: "amount", width: 16 },
      { header: "Tax Amount", key: "tax_amount", width: 16 }
    ];
    data.expensesList.forEach((expRow) => sheetExpenses.addRow(expRow));

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="Profit_and_Loss_Report_${startdate}_to_${enddate}.xlsx"`
    );
    return workbook.xlsx.write(res).then(function () {
      res.status(200).end();
    });
  } catch (error) {
    console.error("Error exporting Profit and Loss:", error);
    res.status(500).send("Error generating Excel export");
  }
});

// ==========================================
// Communication Logs Report
// ==========================================

// GET /report/communication-logs
router.get("/communication-logs", auth, async (req, res) => {
  try {
    const { id, roll, store } = req.user;
    const accessdata = await access(req.user);

    const isAuthorized = await hasReportPermission(req.user, "reports");
    if (!isAuthorized) {
      req.flash("error", "You are not authorized to view reports");
      return res.redirect(req.get("Referrer") || "/");
    }

    const isMaster = accessdata.logas === "master";
    const storeList = await DataFind("SELECT id, name FROM tbl_store WHERE status = 1 AND delete_flage = 0 ORDER BY name ASC").catch(() => []);

    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    const startdate = `${year}-${month}-01`;
    const enddate = `${year}-${month}-${day}`;
    const selectedStore = isMaster ? (req.query.store || "0") : (store || "0");

    res.render("communication_logs_report", {
      accessdata,
      storeList,
      store: selectedStore,
      isMaster,
      startdate,
      enddate,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("Error in /report/communication-logs:", error);
    req.flash("error", "Error loading communication logs report");
    res.redirect("/report/daily");
  }
});

// GET /report/communication-logs/data (Server-Side DataTable)
router.get("/communication-logs/data", auth, async (req, res) => {
  try {
    const isAuthorized = await hasReportPermission(req.user, "reports");
    if (!isAuthorized) {
      return res.status(403).json({
        draw: parseInt(req.query.draw) || 1,
        recordsTotal: 0,
        recordsFiltered: 0,
        data: [],
      });
    }

    const accessdata = await access(req.user);
    const isMaster = accessdata.logas === "master";

    let scopeConditions = [];
    if (!isMaster) {
      const staffStoreId = accessdata.topbardata?.store_ID || accessdata.topbardata?.store_id || req.user.store;
      if (staffStoreId) {
        scopeConditions.push(`tbl_communication_logs.store_id = '${staffStoreId}'`);
      }
    } else if (req.query.store_id && req.query.store_id !== "0" && req.query.store_id !== "") {
      const cleanStore = String(req.query.store_id).replace(/'/g, "\\'");
      scopeConditions.push(`tbl_communication_logs.store_id = '${cleanStore}'`);
    }

    const filterConditions = [];
    if (req.query.start_date && req.query.start_date.trim() !== "") {
      const cleanStart = String(req.query.start_date).trim().replace(/'/g, "\\'");
      filterConditions.push(`DATE(tbl_communication_logs.created_at) >= '${cleanStart}'`);
    }
    if (req.query.end_date && req.query.end_date.trim() !== "") {
      const cleanEnd = String(req.query.end_date).trim().replace(/'/g, "\\'");
      filterConditions.push(`DATE(tbl_communication_logs.created_at) <= '${cleanEnd}'`);
    }
    if (req.query.channel && req.query.channel !== "all" && req.query.channel.trim() !== "") {
      const cleanChannel = String(req.query.channel).trim().replace(/'/g, "\\'");
      filterConditions.push(`tbl_communication_logs.channel = '${cleanChannel}'`);
    }
    if (req.query.status && req.query.status !== "all" && req.query.status.trim() !== "") {
      const cleanStatus = String(req.query.status).trim().replace(/'/g, "\\'");
      filterConditions.push(`tbl_communication_logs.status = '${cleanStatus}'`);
    }
    if (req.query.dispatch_mode && req.query.dispatch_mode !== "all" && req.query.dispatch_mode.trim() !== "") {
      const cleanMode = String(req.query.dispatch_mode).trim().replace(/'/g, "\\'");
      filterConditions.push(`tbl_communication_logs.dispatch_mode = '${cleanMode}'`);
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

    let whereSql = "1=1";
    const allConds = [...scopeConditions, ...filterConditions];
    if (allConds.length > 0) {
      whereSql = allConds.join(" AND ");
    }
    const kpiRows = await DataFind(`
      SELECT 
        COUNT(id) as total_dispatches,
        SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) as total_sent,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as total_failed,
        SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) as total_skipped
      FROM tbl_communication_logs
      WHERE ${whereSql}
    `).catch(() => []);

    result.kpi = {
      total_dispatches: (kpiRows && kpiRows[0]?.total_dispatches) || 0,
      total_sent: (kpiRows && kpiRows[0]?.total_sent) || 0,
      total_failed: (kpiRows && kpiRows[0]?.total_failed) || 0,
      total_skipped: (kpiRows && kpiRows[0]?.total_skipped) || 0,
    };

    return res.json(result);
  } catch (error) {
    console.error("Communication logs report data error:", error);
    return res.status(500).json({ error: error.message, data: [] });
  }
});

// =========================================================================
// Cashier Reconciliation & Anti-Theft Audit Report
// =========================================================================
router.get("/cash-audit", auth, async (req, res) => {
  try {
    const { store, loginas } = req.user;
    if (Number(loginas) === 0) {
      req.flash("error", "You are not authorized for this report.");
      return res.redirect("/");
    }

    const accessdata = await access(req.user);
    if (!accessdata || accessdata.logas === "custmor") {
      req.flash("error", "You are not authorized for this report.");
      return res.redirect("/");
    }

    const scope = await resolveUserStoreScope(req.user, accessdata);
    const hasAccess =
      scope.isMaster ||
      scope.isStoreOwner ||
      String(accessdata.roll?.financial_reports || "").includes("read");

    if (!hasAccess) {
      req.flash("error", "You do not have permission to view the Cashier Audit & Reconciliation report.");
      return res.redirect(req.get("Referrer") || "/");
    }

    await ensureAuditSchema();

    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const todayStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

    let storeList = [];
    if (scope.isGlobalMaster) {
      storeList = await mySqlQury(
        "SELECT id, name FROM tbl_store WHERE status = 1 AND delete_flage = 0 ORDER BY name ASC"
      );
    }

    return res.render("report_cash_audit", {
      accessdata,
      isMaster: scope.isGlobalMaster,
      store: scope.isGlobalMaster ? 0 : (scope.assignedStoreId || Number(store) || 0),
      storeList: storeList || [],
      startdate: todayStr,
      enddate: todayStr,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("Cash audit report page error:", error);
    req.flash("error", "Failed to load Cashier Audit report.");
    return res.redirect(req.get("Referrer") || "/");
  }
});

router.get("/cash-audit/data", auth, async (req, res) => {
  try {
    const { store, loginas } = req.user;
    if (Number(loginas) === 0) {
      return res.status(403).json({ draw: parseInt(req.query.draw, 10) || 1, recordsTotal: 0, recordsFiltered: 0, data: [] });
    }

    const accessdata = await access(req.user);
    if (!accessdata || accessdata.logas === "custmor") {
      return res.status(403).json({ draw: parseInt(req.query.draw, 10) || 1, recordsTotal: 0, recordsFiltered: 0, data: [] });
    }

    const scope = await resolveUserStoreScope(req.user, accessdata);
    const hasAccess =
      scope.isMaster ||
      scope.isStoreOwner ||
      String(accessdata.roll?.financial_reports || "").includes("read");

    if (!hasAccess) {
      return res.status(403).json({ draw: parseInt(req.query.draw, 10) || 1, recordsTotal: 0, recordsFiltered: 0, data: [] });
    }

    await ensureAuditSchema();

    const startDate = String(req.query.start_date || "").trim().replace(/[^0-9-]/g, "");
    const endDate = String(req.query.end_date || "").trim().replace(/[^0-9-]/g, "");
    const reqStore = parseInt(req.query.store_id, 10) || 0;
    const effectiveStoreId = scope.isGlobalMaster ? reqStore : (scope.assignedStoreId || Number(store) || 0);
    const eventType = String(req.query.event_type || "all").trim().replace(/[^a-zA-Z0-9_]/g, "");
    const severity = String(req.query.severity || "all").trim().replace(/[^a-zA-Z]/g, "");

    const scopeConditions = [];
    if (effectiveStoreId > 0) {
      scopeConditions.push(`tbl_order_audit_log.store_id = ${effectiveStoreId}`);
    }

    const filterConditions = [];
    if (startDate) {
      filterConditions.push(`DATE(tbl_order_audit_log.created_at) >= '${startDate}'`);
    }
    if (endDate) {
      filterConditions.push(`DATE(tbl_order_audit_log.created_at) <= '${endDate}'`);
    }
    if (eventType && eventType !== "all") {
      filterConditions.push(`tbl_order_audit_log.event_type = '${eventType}'`);
    }
    if (severity && severity !== "all") {
      filterConditions.push(`tbl_order_audit_log.severity = '${severity}'`);
    }

    const result = await paginateDataTable(req, {
      select: `tbl_order_audit_log.*, COALESCE(tbl_store.name, '') AS store_name`,
      from: `tbl_order_audit_log LEFT JOIN tbl_store ON tbl_order_audit_log.store_id = tbl_store.id`,
      searchColumns: [
        "tbl_order_audit_log.order_code",
        "tbl_order_audit_log.actor_name",
        "tbl_order_audit_log.event_type",
        "tbl_order_audit_log.reason",
        "tbl_store.name",
      ],
      baseWhere: scopeConditions,
      filterWhere: filterConditions,
      defaultOrder: "tbl_order_audit_log.id DESC",
      columnMap: {
        0: "tbl_order_audit_log.created_at",
        1: "tbl_store.name",
        2: "tbl_order_audit_log.order_code",
        3: "tbl_order_audit_log.event_type",
        4: "tbl_order_audit_log.severity",
        5: "tbl_order_audit_log.actor_name",
        6: "tbl_order_audit_log.amount_delta",
        7: "tbl_order_audit_log.reason",
      },
      postProcess: async (rows) =>
        rows.map((r) => ({
          id: r.id,
          created_at: r.created_at,
          store_id: r.store_id,
          store_name: r.store_name || "",
          order_id: r.order_id,
          order_code: r.order_code || "",
          event_type: r.event_type || "",
          severity: r.severity || "info",
          actor_id: r.actor_id,
          actor_name: r.actor_name || "",
          actor_role: r.actor_role || "",
          amount_before: r.amount_before !== null ? Number(r.amount_before) : null,
          amount_after: r.amount_after !== null ? Number(r.amount_after) : null,
          amount_delta: r.amount_delta !== null ? Number(r.amount_delta) : null,
          reason: r.reason || "",
          ip_address: r.ip_address || "",
        })),
    });

    // Cashier Shift / Daily Collection Breakdown from tbl_order_payment
    const payWhere = ["p.payment_amount > 0"];
    const payParams = [];
    if (effectiveStoreId > 0) {
      payWhere.push("o.store_id = ?");
      payParams.push(effectiveStoreId);
    }
    if (startDate) {
      payWhere.push("DATE(p.payment_date) >= ?");
      payParams.push(startDate);
    }
    if (endDate) {
      payWhere.push("DATE(p.payment_date) <= ?");
      payParams.push(endDate);
    }

    const cashierRows = await mySqlQury(
      `SELECT
         COALESCE(NULLIF(TRIM(p.received_by_name), ''), NULLIF(TRIM(p.received_by), ''), 'Unassigned') AS cashier_name,
         COALESCE(NULLIF(TRIM(p.payment_method), ''), NULLIF(TRIM(a.ac_name), ''), 'Other') AS method_name,
         COALESCE(s.name, '') AS store_name,
         COUNT(CASE WHEN COALESCE(p.is_voided, 0) = 0 THEN 1 END) AS tx_count,
         ROUND(COALESCE(SUM(CASE WHEN COALESCE(p.is_voided, 0) = 0 THEN p.payment_amount ELSE 0 END), 0), 2) AS collected_total,
         COUNT(CASE WHEN COALESCE(p.is_voided, 0) = 1 THEN 1 END) AS voided_count,
         ROUND(COALESCE(SUM(CASE WHEN COALESCE(p.is_voided, 0) = 1 THEN p.payment_amount ELSE 0 END), 0), 2) AS voided_total
       FROM tbl_order_payment p
       INNER JOIN tbl_order o ON CAST(o.id AS CHAR) = TRIM(COALESCE(p.order_id, ''))
       LEFT JOIN tbl_account a ON CAST(a.id AS CHAR) = TRIM(COALESCE(p.payment_account, ''))
       LEFT JOIN tbl_store s ON s.id = o.store_id
       WHERE ${payWhere.join(" AND ")}
       GROUP BY cashier_name, method_name, store_name
       ORDER BY collected_total DESC`,
      payParams
    ).catch(() => []);

    let cashCollected = 0;
    let nonCashCollected = 0;
    let voidedPaymentTotal = 0;
    for (const row of cashierRows || []) {
      const amt = Number(row.collected_total) || 0;
      const vAmt = Number(row.voided_total) || 0;
      voidedPaymentTotal += vAmt;
      if (String(row.method_name || "").toLowerCase().includes("cash")) {
        cashCollected += amt;
      } else {
        nonCashCollected += amt;
      }
    }

    // High-risk & warning audit event counts
    const auditWhereParts = [...scopeConditions];
    if (startDate) auditWhereParts.push(`DATE(created_at) >= '${startDate}'`);
    if (endDate) auditWhereParts.push(`DATE(created_at) <= '${endDate}'`);
    const auditWhereSql = auditWhereParts.length > 0 ? auditWhereParts.join(" AND ") : "1=1";

    const kpiAuditRows = await mySqlQury(`
      SELECT
        SUM(CASE WHEN severity = 'high' THEN 1 ELSE 0 END) AS high_risk_count,
        SUM(CASE WHEN severity = 'warning' THEN 1 ELSE 0 END) AS warning_count,
        SUM(CASE WHEN event_type IN ('order_void', 'status_cancelled') THEN 1 ELSE 0 END) AS void_order_count
      FROM tbl_order_audit_log
      WHERE ${auditWhereSql}
    `).catch(() => []);

    result.cashierSummary = (cashierRows || []).map((r) => ({
      cashier_name: r.cashier_name || "Unassigned",
      method_name: r.method_name || "Other",
      store_name: r.store_name || "",
      tx_count: Number(r.tx_count) || 0,
      collected_total: Number(r.collected_total) || 0,
      voided_count: Number(r.voided_count) || 0,
      voided_total: Number(r.voided_total) || 0,
    }));

    result.kpi = {
      cash_collected: Math.round((cashCollected + Number.EPSILON) * 100) / 100,
      non_cash_collected: Math.round((nonCashCollected + Number.EPSILON) * 100) / 100,
      voided_payment_total: Math.round((voidedPaymentTotal + Number.EPSILON) * 100) / 100,
      high_risk_count: Number(kpiAuditRows?.[0]?.high_risk_count || 0),
      warning_count: Number(kpiAuditRows?.[0]?.warning_count || 0),
      void_order_count: Number(kpiAuditRows?.[0]?.void_order_count || 0),
    };

    return res.json(result);
  } catch (error) {
    console.error("Cash audit report data error:", error);
    return res.status(500).json({ error: error.message, data: [], cashierSummary: [] });
  }
});

module.exports = router;

