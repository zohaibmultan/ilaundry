const { mySqlQury } = require("./db");

/**
 * Strips all non-numeric characters from a phone number string.
 */
function normalizePhoneDigits(raw) {
  return String(raw === null || raw === undefined ? "" : raw).replace(/\D/g, "");
}

function formatCustomerDisplayName(cust) {
  if (!cust) return "";
  const fName = String(cust.first_name || "").trim();
  const lName = String(cust.last_name || "").trim();
  if (lName && fName) return `${lName}, ${fName}`;
  return String(cust.name || fName || lName || "").trim();
}

const NORMALIZED_PHONE_SQL =
  "REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(TRIM(COALESCE(number, '')), ' ', ''), '-', ''), '(', ''), ')', ''), '+', ''), '.', ''), '/', '')";

/**
 * Finds an active customer (delet_flage = 0) matching the given phone number
 * either verbatim (trimmed) or by normalized digits-only comparison.
 */
async function findActiveCustomerByPhone(rawPhone, excludeCustomerId = null) {
  const trimmed = String(rawPhone === null || rawPhone === undefined ? "" : rawPhone).trim();
  const digits = normalizePhoneDigits(trimmed);
  if (!trimmed && !digits) return null;

  const excludeId =
    excludeCustomerId !== null &&
    excludeCustomerId !== undefined &&
    Number.isInteger(Number(excludeCustomerId)) &&
    Number(excludeCustomerId) > 0
      ? Number(excludeCustomerId)
      : null;

  const whereClauses = ["delet_flage = 0"];
  const params = [];

  if (excludeId !== null) {
    whereClauses.push("id != ?");
    params.push(excludeId);
  }

  if (digits) {
    whereClauses.push(`(TRIM(COALESCE(number, '')) = ? OR ${NORMALIZED_PHONE_SQL} = ?)`);
    params.push(trimmed, digits);
  } else {
    whereClauses.push("TRIM(COALESCE(number, '')) = ?");
    params.push(trimmed);
  }

  const rows = await mySqlQury(
    `SELECT id, name, first_name, last_name, number, store_ID
     FROM tbl_customer
     WHERE ${whereClauses.join(" AND ")}
     LIMIT 1`,
    params
  );

  if (!rows || rows.length === 0) return null;
  const match = rows[0];
  return {
    id: Number(match.id),
    name: formatCustomerDisplayName(match) || `Customer #${match.id}`,
    number: String(match.number || "").trim(),
    store_ID: match.store_ID,
  };
}

/**
 * Checks whether an active admin/staff record already uses the same phone number
 * or username (digits-only phone) so customer login credentials never collide.
 */
async function findActiveAdminPhoneOrUsernameConflict(rawPhone) {
  const trimmed = String(rawPhone === null || rawPhone === undefined ? "" : rawPhone).trim();
  const digits = normalizePhoneDigits(trimmed);
  if (!trimmed && !digits) return null;

  const params = digits ? [trimmed, digits, digits] : [trimmed, trimmed];
  const sql = digits
    ? `SELECT id, name, username, number
       FROM tbl_admin
       WHERE delet_flage = 0
         AND (
           TRIM(COALESCE(number, '')) = ?
           OR ${NORMALIZED_PHONE_SQL} = ?
           OR TRIM(COALESCE(username, '')) = ?
         )
       LIMIT 1`
    : `SELECT id, name, username, number
       FROM tbl_admin
       WHERE delet_flage = 0
         AND (TRIM(COALESCE(number, '')) = ? OR TRIM(COALESCE(username, '')) = ?)
       LIMIT 1`;

  const rows = await mySqlQury(sql, params);
  if (!rows || rows.length === 0) return null;
  return rows[0];
}

module.exports = {
  NORMALIZED_PHONE_SQL,
  normalizePhoneDigits,
  findActiveCustomerByPhone,
  findActiveAdminPhoneOrUsernameConflict,
};
