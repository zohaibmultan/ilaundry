/**
 * In-memory TTL cache for tbl_master_shop (id = 1).
 * Eliminates redundant SELECT * FROM tbl_master_shop queries on every HTTP request,
 * while invalidating immediately whenever Master Settings are saved.
 */
const { mySqlQury } = require("./db");

const DEFAULT_TTL_MS = 30 * 1000; // 30 seconds
let cachedRow = null;
let cachedAt = 0;
let inflightPromise = null;

async function getMasterShop(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedRow && (now - cachedAt) < DEFAULT_TTL_MS) {
    return cachedRow;
  }

  if (inflightPromise) {
    return inflightPromise;
  }

  inflightPromise = mySqlQury("SELECT * FROM tbl_master_shop WHERE id = 1 LIMIT 1")
    .then((rows) => {
      const row = rows && rows.length > 0 ? rows[0] : null;
      if (row) {
        cachedRow = row;
        cachedAt = Date.now();
      }
      return cachedRow || row;
    })
    .catch((err) => {
      if (cachedRow) return cachedRow;
      throw err;
    })
    .finally(() => {
      inflightPromise = null;
    });

  return inflightPromise;
}

function invalidateMasterCache() {
  cachedRow = null;
  cachedAt = 0;
}

module.exports = {
  getMasterShop,
  invalidateMasterCache,
};
