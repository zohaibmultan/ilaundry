const jwt = require("jsonwebtoken");
const { mySqlQury } = require("./db");

const TOKEN_TTL = "1h";
const COOKIE_MAX_AGE_MS = 1000 * 60 * 60;

/**
 * Verifies in MySQL that `adminId` is an active, approved, non-deleted Super Admin
 * (rollType === 'master', is_staff == 0, no store_ID assigned).
 */
async function verifyActiveSuperAdminById(adminId) {
  const safeId = parseInt(adminId, 10) || 0;
  if (safeId <= 0) return null;

  const rows = await mySqlQury(
    `SELECT a.id, a.name, a.username, a.store_ID, a.roll_id, a.is_staff, a.approved, a.delet_flage,
            sr.id AS staff_roll_id, r.rollType
     FROM tbl_admin a
     INNER JOIN tbl_staff_roll sr ON sr.id = a.roll_id
     INNER JOIN tbl_roll r ON r.id = sr.main_roll_id
     WHERE a.id = ?
       AND a.delet_flage = 0
       AND a.approved = 1
       AND a.is_staff = 0
       AND r.rollType = 'master'
     LIMIT 1`,
    [safeId]
  );

  if (!rows || rows.length === 0) return null;
  const row = rows[0];
  const rawStoreId = String(row.store_ID || "").trim();
  if (rawStoreId !== "" && rawStoreId !== "0") {
    return null;
  }

  return {
    id: Number(row.id),
    roll: Number(row.roll_id),
    store: rawStoreId,
    loginas: 1,
    name: String(row.name || row.username || "Super Admin").trim(),
    username: String(row.username || "").trim(),
  };
}

/**
 * Resolves the verified Super Admin behind the current request:
 *  - Either logged in directly as Super Admin, OR
 *  - Currently impersonating a store via a signed JWT `impersonatedBy` claim
 *    (always re-verified in MySQL against active Super Admin status).
 * Returns null for Store Managers, Staff, Drivers, and Customers.
 */
async function resolveImpersonatingSuperAdmin(req) {
  const user = req && req.user;
  if (!user || Number(user.loginas) === 0) return null;

  if (user.impersonatedBy && Number(user.impersonatedBy.id) > 0) {
    return verifyActiveSuperAdminById(user.impersonatedBy.id);
  }

  return verifyActiveSuperAdminById(user.id);
}

/**
 * Resolves a non-deleted target store and its primary Store Manager tbl_admin account
 * (with valid store tbl_staff_roll / tbl_roll linkage).
 */
async function resolveTargetStoreAdmin(storeId) {
  const safeStoreId = parseInt(storeId, 10) || 0;
  if (safeStoreId <= 0) {
    return { ok: false, message: "Invalid store ID." };
  }

  const storeRows = await mySqlQury(
    `SELECT id, name, status, delete_flage, admin_id, roll_ID, logo
     FROM tbl_store
     WHERE id = ? AND delete_flage = 0
     LIMIT 1`,
    [safeStoreId]
  );

  if (!storeRows || storeRows.length === 0) {
    return { ok: false, message: "Store not found or has been deleted." };
  }

  const store = storeRows[0];
  let adminRow = null;

  // 1. Primary lookup via tbl_store.admin_id
  const primaryAdminId = parseInt(store.admin_id, 10) || 0;
  if (primaryAdminId > 0) {
    const primaryRows = await mySqlQury(
      `SELECT a.id, a.name, a.username, a.store_ID, a.roll_id, a.is_staff, a.approved, a.delet_flage,
              sr.id AS staff_roll_id, r.rollType
       FROM tbl_admin a
       INNER JOIN tbl_staff_roll sr ON sr.id = a.roll_id
       INNER JOIN tbl_roll r ON r.id = sr.main_roll_id
       WHERE a.id = ? AND a.delet_flage = 0 AND r.rollType = 'store'
       LIMIT 1`,
      [primaryAdminId]
    );
    if (primaryRows && primaryRows.length > 0) {
      adminRow = primaryRows[0];
    }
  }

  // 2. Fallback lookup: primary store owner admin linked by store_ID
  if (!adminRow) {
    const fallbackRows = await mySqlQury(
      `SELECT a.id, a.name, a.username, a.store_ID, a.roll_id, a.is_staff, a.approved, a.delet_flage,
              sr.id AS staff_roll_id, r.rollType
       FROM tbl_admin a
       INNER JOIN tbl_staff_roll sr ON sr.id = a.roll_id
       INNER JOIN tbl_roll r ON r.id = sr.main_roll_id
       WHERE a.store_ID = ? AND a.is_staff = 0 AND a.delet_flage = 0 AND r.rollType = 'store'
       ORDER BY a.id ASC
       LIMIT 1`,
      [String(safeStoreId)]
    );
    if (fallbackRows && fallbackRows.length > 0) {
      adminRow = fallbackRows[0];
    }
  }

  if (!adminRow) {
    return {
      ok: false,
      message: `Store "${store.name}" does not have a valid Store Manager login account configured.`,
    };
  }

  return {
    ok: true,
    store: {
      id: Number(store.id),
      name: String(store.name || "").trim(),
      status: Number(store.status) === 1 ? 1 : 0,
      logo: String(store.logo || "").trim(),
    },
    storeAdmin: {
      id: Number(adminRow.id),
      roll: Number(adminRow.roll_id),
      store: String(store.id),
      name: String(adminRow.name || store.name || "").trim(),
      username: String(adminRow.username || "").trim(),
    },
  };
}

/**
 * Signs and sets the httpOnly webtoken JWT cookie using the exact same security options as POST /login.
 */
function issueWebtokenCookie(req, res, payload) {
  const token = jwt.sign(payload, process.env.TOKEN_KEY, { expiresIn: TOKEN_TTL });
  const isHttps = Boolean(
    req &&
      (req.secure ||
        (req.headers && String(req.headers["x-forwarded-proto"] || "").toLowerCase() === "https"))
  );

  res.cookie("webtoken", token, {
    expires: new Date(Date.now() + COOKIE_MAX_AGE_MS),
    httpOnly: true,
    sameSite: "lax",
    secure: isHttps,
  });

  return token;
}

/**
 * Returns non-deleted stores eligible for Super Admin quick-switch dropdown.
 */
async function getSwitchableStores() {
  const rows = await mySqlQury(
    `SELECT s.id, s.name, s.status, s.city, s.state, s.logo,
            (CASE WHEN a.id IS NOT NULL THEN 1 ELSE 0 END) AS has_admin
     FROM tbl_store s
     LEFT JOIN tbl_admin a
       ON (a.id = s.admin_id OR (a.store_ID = s.id AND a.is_staff = 0))
       AND a.delet_flage = 0
     WHERE s.delete_flage = 0
     GROUP BY s.id, s.name, s.status, s.city, s.state, s.logo
     ORDER BY s.name ASC`
  );

  return (rows || []).map((r) => ({
    id: Number(r.id),
    name: String(r.name || "").trim(),
    status: Number(r.status) === 1 ? 1 : 0,
    city: String(r.city || "").trim(),
    state: String(r.state || "").trim(),
    logo: String(r.logo || "").trim(),
    hasAdmin: Number(r.has_admin) === 1,
  }));
}

module.exports = {
  verifyActiveSuperAdminById,
  resolveImpersonatingSuperAdmin,
  resolveTargetStoreAdmin,
  issueWebtokenCookie,
  getSwitchableStores,
};
