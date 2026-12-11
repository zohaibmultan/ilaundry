const { conn, mySqlQury } = require("./db");
const { logSecurityAuditEvent } = require("./auditLogHelper");

let schemaEnsured = false;

function roundMoney(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

function computeOrderPaymentStatus(grossTotal, paidAmount, balanceAmount) {
  const gross = roundMoney(grossTotal);
  const paid = roundMoney(paidAmount);
  const bal = balanceAmount !== undefined && balanceAmount !== null
    ? roundMoney(balanceAmount)
    : roundMoney(Math.max(0, gross - paid));

  if (gross <= 0 || bal <= 0.009) {
    return {
      code: "paid",
      label: "Paid",
      badgeClass: "bg-success-subtle text-success border border-success-subtle",
    };
  }
  if (paid > 0.009) {
    return {
      code: "partial",
      label: "Partially Paid",
      badgeClass: "bg-warning-subtle text-warning border border-warning-subtle",
    };
  }
  return {
    code: "unpaid",
    label: "Unpaid",
    badgeClass: "bg-danger-subtle text-danger border border-danger-subtle",
  };
}

async function ensureOrderPaymentSchema() {
  if (schemaEnsured) return;
  try {
    const existingCols = await mySqlQury("SHOW COLUMNS FROM tbl_order_payment");
    const colNames = new Set((existingCols || []).map((c) => c.Field));
    const columnsToAdd = [
      { name: "payment_method", def: "VARCHAR(100) NULL DEFAULT NULL AFTER payment_account" },
      { name: "balance_before", def: "DECIMAL(12,2) NULL DEFAULT NULL AFTER payment_amount" },
      { name: "balance_after", def: "DECIMAL(12,2) NULL DEFAULT NULL AFTER balance_before" },
      { name: "note", def: "VARCHAR(255) NULL DEFAULT NULL AFTER reference_number" },
      { name: "received_by", def: "VARCHAR(100) NULL DEFAULT NULL AFTER note" },
      { name: "received_by_name", def: "VARCHAR(150) NULL DEFAULT NULL AFTER received_by" },
      { name: "source", def: "VARCHAR(40) NULL DEFAULT 'pos' AFTER received_by_name" },
      { name: "is_voided", def: "TINYINT(1) NOT NULL DEFAULT 0 AFTER source" },
      { name: "voided_at", def: "DATETIME NULL DEFAULT NULL AFTER is_voided" },
      { name: "voided_by", def: "VARCHAR(100) NULL DEFAULT NULL AFTER voided_at" },
      { name: "void_reason", def: "VARCHAR(255) NULL DEFAULT NULL AFTER voided_by" },
    ];
    for (const col of columnsToAdd) {
      if (!colNames.has(col.name)) {
        await mySqlQury(`ALTER TABLE tbl_order_payment ADD COLUMN ${col.name} ${col.def}`);
      }
    }
    schemaEnsured = true;
  } catch (err) {
    console.error("ensureOrderPaymentSchema error:", err.message);
  }
}

async function resolveStorePaymentAccount(storeId, paymentAccountOrName, queryFn) {
  const exec = queryFn || (async (sql, params) => [await mySqlQury(sql, params)]);
  const raw = String(paymentAccountOrName || "").trim();
  const sId = Number(storeId) || 0;

  if (raw && /^\d+$/.test(raw) && Number(raw) > 0) {
    const acctQuery =
      sId > 0
        ? "SELECT id, ac_name, store_ID, balance FROM tbl_account WHERE id = ? AND delet_flage != '1' AND (store_ID = ? OR store_ID = '' OR store_ID IS NULL) LIMIT 1"
        : "SELECT id, ac_name, store_ID, balance FROM tbl_account WHERE id = ? AND delet_flage != '1' LIMIT 1";
    const acctParams = sId > 0 ? [Number(raw), String(sId)] : [Number(raw)];
    const [rows] = await exec(acctQuery, acctParams);
    if (rows && rows.length > 0) {
      return {
        accountId: Number(rows[0].id),
        accountName: String(rows[0].ac_name || "Payment").trim(),
        accountStoreId: Number(rows[0].store_ID) || sId,
        currentBalance: roundMoney(rows[0].balance),
      };
    }
  }

  // Match by name inside store (e.g., 'cash' -> 'Cash', 'card' -> 'Card', 'cheque' -> 'Check')
  if (raw && raw !== "0") {
    const lower = raw.toLowerCase();
    const aliases = [lower];
    if (lower === "cheque") aliases.push("check");
    if (lower === "check") aliases.push("cheque");
    if (lower === "bank_transfer") aliases.push("bank transfer", "bank");

    const [storeAccts] = await exec(
      "SELECT id, ac_name, store_ID, balance FROM tbl_account WHERE store_ID = ? AND delet_flage != '1' ORDER BY id ASC",
      [String(sId)]
    );
    if (storeAccts && storeAccts.length > 0) {
      const matched = storeAccts.find((a) =>
        aliases.includes(String(a.ac_name || "").trim().toLowerCase())
      );
      if (matched) {
        return {
          accountId: Number(matched.id),
          accountName: String(matched.ac_name || raw).trim(),
          accountStoreId: Number(matched.store_ID) || sId,
          currentBalance: roundMoney(matched.balance),
        };
      }
      // Fallback to first store account while preserving label
      const prettyName = raw
        .replace(/_/g, " ")
        .replace(/\b\w/g, (ch) => ch.toUpperCase());
      return {
        accountId: Number(storeAccts[0].id),
        accountName: prettyName,
        accountStoreId: Number(storeAccts[0].store_ID) || sId,
        currentBalance: roundMoney(storeAccts[0].balance),
      };
    }
  }

  return {
    accountId: 0,
    accountName: raw && raw !== "0" ? raw : "Payment",
    accountStoreId: sId,
    currentBalance: 0,
  };
}

function formatPaymentDateTime(val) {
  if (!val) return "";
  const d = new Date(val);
  if (isNaN(d.getTime())) return String(val);
  const yr = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const dy = String(d.getDate()).padStart(2, "0");
  let hr = d.getHours();
  const mn = String(d.getMinutes()).padStart(2, "0");
  const ampm = hr >= 12 ? "PM" : "AM";
  hr = hr % 12 || 12;
  return `${yr}-${mo}-${dy} ${String(hr).padStart(2, "0")}:${mn} ${ampm}`;
}

async function getOrderPaymentHistory(orderId, options = {}) {
  await ensureOrderPaymentSchema();
  const includeVoided = options.includeVoided !== false;
  const oid = parseInt(orderId, 10) || 0;
  if (!oid) return [];

  const orderRows = await mySqlQury(
    "SELECT id, gross_total FROM tbl_order WHERE id = ? LIMIT 1",
    [oid]
  );
  const grossTotal = orderRows && orderRows[0] ? roundMoney(orderRows[0].gross_total) : 0;

  const voidClause = includeVoided ? "" : "AND COALESCE(p.is_voided, 0) = 0";
  const rows = await mySqlQury(
    `SELECT p.id, p.order_id, p.payment_amount, p.balance_before, p.balance_after,
            p.payment_date, p.payment_account, p.payment_method,
            p.reference_number, p.note, p.received_by, p.received_by_name,
            p.source, COALESCE(p.is_voided, 0) AS is_voided,
            p.voided_at, p.voided_by, p.void_reason,
            a.ac_name AS account_name
     FROM tbl_order_payment p
     LEFT JOIN tbl_account a ON CAST(a.id AS CHAR) = TRIM(COALESCE(p.payment_account, ''))
     WHERE p.order_id = ?
       AND p.payment_amount > 0
       ${voidClause}
     ORDER BY p.id ASC`,
    [String(oid)]
  );

  let runningPaid = 0;
  return (rows || []).map((row) => {
    const amt = roundMoney(row.payment_amount);
    const isVoided = Number(row.is_voided) === 1;
    let balBefore = row.balance_before !== null && row.balance_before !== undefined ? roundMoney(row.balance_before) : null;
    let balAfter = row.balance_after !== null && row.balance_after !== undefined ? roundMoney(row.balance_after) : null;

    if (!isVoided) {
      if (balBefore === null) balBefore = roundMoney(Math.max(0, grossTotal - runningPaid));
      runningPaid = roundMoney(runningPaid + amt);
      if (balAfter === null) balAfter = roundMoney(Math.max(0, grossTotal - runningPaid));
    }

    const methodLabel =
      String(row.payment_method || "").trim() ||
      String(row.account_name || "").trim() ||
      (row.payment_account && String(row.payment_account) !== "0" ? String(row.payment_account) : "Payment");

    return {
      id: Number(row.id),
      order_id: Number(row.order_id) || oid,
      payment_amount: amt,
      balance_before: balBefore,
      balance_after: balAfter,
      payment_date: row.payment_date,
      payment_date_formatted: formatPaymentDateTime(row.payment_date),
      payment_account: String(row.payment_account || ""),
      ac_name: methodLabel,
      payment_method: methodLabel,
      reference_number: String(row.reference_number || ""),
      note: String(row.note || ""),
      received_by: String(row.received_by || ""),
      received_by_name: String(row.received_by_name || ""),
      source: String(row.source || "pos"),
      is_voided: isVoided,
      voided_at: row.voided_at || null,
      voided_at_formatted: row.voided_at ? formatPaymentDateTime(row.voided_at) : "",
      voided_by: String(row.voided_by || ""),
      void_reason: String(row.void_reason || ""),
    };
  });
}

async function recordOrderPayment({
  orderId,
  amount,
  paymentAccount,
  referenceNumber = "",
  note = "",
  source = "pos",
  actor = "",
  actorName = "",
}) {
  await ensureOrderPaymentSchema();
  const oid = parseInt(orderId, 10) || 0;
  const payAmt = roundMoney(amount);

  if (!oid) {
    const err = new Error("Invalid order ID.");
    err.statusCode = 400;
    throw err;
  }
  if (!Number.isFinite(payAmt) || payAmt <= 0) {
    const err = new Error("Payment amount must be greater than 0.");
    err.statusCode = 400;
    throw err;
  }
  if (!paymentAccount || String(paymentAccount).trim() === "" || String(paymentAccount).trim() === "0") {
    const err = new Error("Please select a payment method / account.");
    err.statusCode = 400;
    throw err;
  }

  const poolConn = await conn.promise().getConnection();
  try {
    await poolConn.beginTransaction();

    const [orderRows] = await poolConn.query(
      "SELECT id, order_id, store_id, customer_id, order_status, gross_total, paid_amount, balance_amount, payment_data FROM tbl_order WHERE id = ? FOR UPDATE",
      [oid]
    );
    if (!orderRows || orderRows.length === 0) {
      const err = new Error("Order not found.");
      err.statusCode = 404;
      throw err;
    }

    const order = orderRows[0];
    const orderStatus = Number(order.order_status) || 0;
    if (orderStatus === 6) {
      const err = new Error("Cannot collect payment on a voided/cancelled order.");
      err.statusCode = 400;
      throw err;
    }
    if (orderStatus === 8) {
      const err = new Error("Cannot collect payment on a Draft order. Please open and finalize the order in POS first.");
      err.statusCode = 400;
      throw err;
    }
    if (orderStatus === 9) {
      const err = new Error("Cannot collect payment on an unaccepted Submitted pickup request. Accept and price the order first.");
      err.statusCode = 400;
      throw err;
    }
    const grossTotal = roundMoney(order.gross_total);
    const prevPaid = roundMoney(order.paid_amount);
    const balanceBefore = roundMoney(Math.max(0, grossTotal - prevPaid));

    if (payAmt > balanceBefore + 0.009) {
      const err = new Error(
        `Payment amount (${payAmt.toFixed(2)}) exceeds remaining balance (${balanceBefore.toFixed(2)}).`
      );
      err.statusCode = 400;
      throw err;
    }

    const acct = await resolveStorePaymentAccount(
      order.store_id,
      paymentAccount,
      (sql, params) => poolConn.query(sql, params)
    );

    const newPaid = roundMoney(prevPaid + payAmt);
    const balanceAfter = roundMoney(Math.max(0, grossTotal - newPaid));
    const cleanRef = String(referenceNumber || "").trim().slice(0, 191);
    const cleanNote = String(note || "").trim().slice(0, 255);
    const cleanActor = String(actor || "").trim().slice(0, 100);
    const cleanActorName = String(actorName || "").trim().slice(0, 150);
    const cleanSource = String(source || "pos").trim().slice(0, 40);
    const accountKey = acct.accountId > 0 ? String(acct.accountId) : String(paymentAccount).trim();

    const [insertRes] = await poolConn.query(
      `INSERT INTO tbl_order_payment
        (payment_amount, balance_before, balance_after, payment_date, payment_account, payment_method, order_id, reference_number, note, received_by, received_by_name, source, is_voided)
       VALUES (?, ?, ?, NOW(), ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      [
        payAmt,
        balanceBefore,
        balanceAfter,
        accountKey,
        acct.accountName,
        String(oid),
        cleanRef,
        cleanNote,
        cleanActor,
        cleanActorName,
        cleanSource,
      ]
    );

    const newPaymentId = Number(insertRes.insertId);
    const existingIds = String(order.payment_data || "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s && s !== "0");
    if (!existingIds.includes(String(newPaymentId))) {
      existingIds.push(String(newPaymentId));
    }
    const updatedPaymentData = existingIds.join(",");

    await poolConn.query(
      `UPDATE tbl_order
       SET paid_amount = ?, balance_amount = ?, payment_data = ?
       WHERE id = ?`,
      [newPaid, balanceAfter, updatedPaymentData, oid]
    );

    if (acct.accountId > 0) {
      const [acctRows] = await poolConn.query(
        "SELECT id, store_ID, balance FROM tbl_account WHERE id = ? FOR UPDATE",
        [acct.accountId]
      );
      if (acctRows && acctRows.length > 0) {
        const newAcctBalance = roundMoney(roundMoney(acctRows[0].balance) + payAmt);
        await poolConn.query("UPDATE tbl_account SET balance = ? WHERE id = ?", [
          newAcctBalance,
          acct.accountId,
        ]);
        const detailText = cleanNote
          ? `Order Payment ${order.order_id} (${cleanNote})`.slice(0, 255)
          : `POS Income ${order.order_id}`.slice(0, 255);
        await poolConn.query(
          `INSERT INTO tbl_transections
            (account_id, store_ID, transec_detail, transec_type, debit_amount, credit_amount, balance_amount, date, customer_id)
           VALUES (?, ?, ?, 'INCOME', 0, ?, ?, NOW(), ?)`,
          [
            String(acct.accountId),
            String(acctRows[0].store_ID || order.store_id),
            detailText,
            payAmt,
            newAcctBalance,
            String(order.customer_id || ""),
          ]
        );
      }
    }

    await poolConn.commit();

    const actorParts = cleanActor.split(",");
    const parsedActorId = Number(actorParts.length > 1 ? actorParts[1] : actorParts[0]) || 0;
    const parsedActorRole = actorParts.length > 1 ? actorParts[0] : "staff";
    logSecurityAuditEvent({
      storeId: Number(order.store_id) || 0,
      orderId: oid,
      orderCode: String(order.order_id || ""),
      eventType: "payment_collected",
      severity: "info",
      actorId: parsedActorId,
      actorName: cleanActorName || cleanActor || "Staff",
      actorRole: parsedActorRole,
      amountBefore: prevPaid,
      amountAfter: newPaid,
      amountDelta: payAmt,
      reason: cleanNote || `${acct.accountName} payment (${cleanSource})`,
      metadata: {
        payment_id: newPaymentId,
        payment_method: acct.accountName,
        reference_number: cleanRef,
        source: cleanSource,
        balance_before: balanceBefore,
        balance_after: balanceAfter,
      },
    }).catch(() => {});

    const paymentStatus = computeOrderPaymentStatus(grossTotal, newPaid, balanceAfter);
    return {
      payment: {
        id: newPaymentId,
        order_id: oid,
        payment_amount: payAmt,
        balance_before: balanceBefore,
        balance_after: balanceAfter,
        payment_account: accountKey,
        payment_method: acct.accountName,
        ac_name: acct.accountName,
        reference_number: cleanRef,
        note: cleanNote,
        received_by: cleanActor,
        received_by_name: cleanActorName,
        source: cleanSource,
        is_voided: false,
      },
      order: {
        id: oid,
        order_id: String(order.order_id || ""),
        store_id: Number(order.store_id) || 0,
        customer_id: Number(order.customer_id) || 0,
        gross_total: grossTotal,
        paid_amount: newPaid,
        balance_amount: balanceAfter,
        payment_data: updatedPaymentData,
      },
      paymentStatus,
    };
  } catch (err) {
    try {
      await poolConn.rollback();
    } catch (_) {}
    throw err;
  } finally {
    poolConn.release();
  }
}

async function voidOrderPayment({
  paymentId,
  reason = "",
  actor = "",
  actorName = "",
  isMaster = false,
  allowedStoreId = 0,
}) {
  await ensureOrderPaymentSchema();
  const pid = parseInt(paymentId, 10) || 0;
  if (!pid) {
    const err = new Error("Invalid payment ID.");
    err.statusCode = 400;
    throw err;
  }

  const cleanReason = String(reason || "").trim().slice(0, 255) || "Payment voided by admin";
  const cleanActor = String(actorName || actor || "admin").trim().slice(0, 100);

  const poolConn = await conn.promise().getConnection();
  try {
    await poolConn.beginTransaction();

    const [payRows] = await poolConn.query(
      "SELECT * FROM tbl_order_payment WHERE id = ? FOR UPDATE",
      [pid]
    );
    if (!payRows || payRows.length === 0) {
      const err = new Error("Payment record not found.");
      err.statusCode = 404;
      throw err;
    }

    const pay = payRows[0];
    if (Number(pay.is_voided) === 1) {
      const err = new Error("This payment has already been voided.");
      err.statusCode = 400;
      throw err;
    }

    const oid = parseInt(pay.order_id, 10) || 0;
    const [orderRows] = await poolConn.query(
      "SELECT id, order_id, store_id, customer_id, gross_total, paid_amount, balance_amount, payment_data FROM tbl_order WHERE id = ? FOR UPDATE",
      [oid]
    );
    if (!orderRows || orderRows.length === 0) {
      const err = new Error("Parent order not found.");
      err.statusCode = 404;
      throw err;
    }

    const order = orderRows[0];
    if (!isMaster && Number(allowedStoreId) > 0 && Number(order.store_id) !== Number(allowedStoreId)) {
      const err = new Error("You are not authorized to void payments from another store.");
      err.statusCode = 403;
      throw err;
    }

    const voidAmount = roundMoney(pay.payment_amount);

    await poolConn.query(
      `UPDATE tbl_order_payment
       SET is_voided = 1, voided_at = NOW(), voided_by = ?, void_reason = ?
       WHERE id = ?`,
      [cleanActor, cleanReason, pid]
    );

    const [activePayRows] = await poolConn.query(
      `SELECT id, payment_amount
       FROM tbl_order_payment
       WHERE order_id = ? AND payment_amount > 0 AND COALESCE(is_voided, 0) = 0
       ORDER BY id ASC`,
      [String(oid)]
    );

    const grossTotal = roundMoney(order.gross_total);
    let recalcPaid = 0;
    const activeIds = [];
    for (const row of activePayRows || []) {
      const amt = roundMoney(row.payment_amount);
      const balBefore = roundMoney(Math.max(0, grossTotal - recalcPaid));
      recalcPaid = roundMoney(recalcPaid + amt);
      const balAfter = roundMoney(Math.max(0, grossTotal - recalcPaid));
      activeIds.push(String(row.id));
      await poolConn.query(
        "UPDATE tbl_order_payment SET balance_before = ?, balance_after = ? WHERE id = ?",
        [balBefore, balAfter, row.id]
      );
    }

    const recalcBalance = roundMoney(Math.max(0, grossTotal - recalcPaid));
    const updatedPaymentData = activeIds.join(",");

    await poolConn.query(
      "UPDATE tbl_order SET paid_amount = ?, balance_amount = ?, payment_data = ? WHERE id = ?",
      [recalcPaid, recalcBalance, updatedPaymentData, oid]
    );

    // Reverse account balance & log reversal transaction
    if (voidAmount > 0 && pay.payment_account) {
      const acct = await resolveStorePaymentAccount(
        order.store_id,
        pay.payment_account,
        (sql, params) => poolConn.query(sql, params)
      );
      if (acct.accountId > 0) {
        const [acctRows] = await poolConn.query(
          "SELECT id, store_ID, balance FROM tbl_account WHERE id = ? FOR UPDATE",
          [acct.accountId]
        );
        if (acctRows && acctRows.length > 0) {
          const newAcctBalance = roundMoney(roundMoney(acctRows[0].balance) - voidAmount);
          await poolConn.query("UPDATE tbl_account SET balance = ? WHERE id = ?", [
            newAcctBalance,
            acct.accountId,
          ]);
          const revDetail = `Payment Void ${order.order_id} (${cleanReason})`.slice(0, 255);
          await poolConn.query(
            `INSERT INTO tbl_transections
              (account_id, store_ID, transec_detail, transec_type, debit_amount, credit_amount, balance_amount, date, customer_id)
             VALUES (?, ?, ?, 'PAYMENT_VOID', ?, 0, ?, NOW(), ?)`,
            [
              String(acct.accountId),
              String(acctRows[0].store_ID || order.store_id),
              revDetail,
              voidAmount,
              newAcctBalance,
              String(order.customer_id || ""),
            ]
          );
        }
      }
    }

    await poolConn.commit();

    const voidActorParts = String(actor || "").split(",");
    const voidActorId = Number(voidActorParts.length > 1 ? voidActorParts[1] : voidActorParts[0]) || 0;
    logSecurityAuditEvent({
      storeId: Number(order.store_id) || 0,
      orderId: oid,
      orderCode: String(order.order_id || ""),
      eventType: "payment_voided",
      severity: "high",
      actorId: voidActorId,
      actorName: cleanActor,
      actorRole: isMaster ? "master" : "store_admin",
      amountBefore: roundMoney(order.paid_amount),
      amountAfter: recalcPaid,
      amountDelta: -voidAmount,
      reason: cleanReason,
      metadata: {
        payment_id: pid,
        voided_amount: voidAmount,
        payment_method: pay.payment_method || pay.payment_account || "",
        original_received_by: pay.received_by_name || pay.received_by || "",
      },
    }).catch(() => {});

    const paymentStatus = computeOrderPaymentStatus(grossTotal, recalcPaid, recalcBalance);
    const payments = await getOrderPaymentHistory(oid, { includeVoided: true });

    return {
      order: {
        id: oid,
        order_id: String(order.order_id || ""),
        gross_total: grossTotal,
        paid_amount: recalcPaid,
        balance_amount: recalcBalance,
      },
      paymentStatus,
      payments,
    };
  } catch (err) {
    try {
      await poolConn.rollback();
    } catch (_) {}
    throw err;
  } finally {
    poolConn.release();
  }
}

module.exports = {
  roundMoney,
  computeOrderPaymentStatus,
  ensureOrderPaymentSchema,
  resolveStorePaymentAccount,
  formatPaymentDateTime,
  getOrderPaymentHistory,
  recordOrderPayment,
  voidOrderPayment,
};
