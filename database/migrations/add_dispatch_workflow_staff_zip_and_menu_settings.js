/**
 * Idempotent non-destructive migration:
 * 1. Ensures tbl_admin.zipcode exists (required Staff Zip Code field).
 * 2. Ensures tbl_order pickup dispatch workflow columns + tbl_pickup_dispatch_comms exist.
 * 3. Ensures tbl_store_menu_settings exists (per-store customizable sidebar menu).
 */
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../../config.env") });

const { mySqlQury } = require("../../middelwer/db");
const { ensureDeliveryAssignmentSchema } = require("../../middelwer/deliveryAssignmentHelper");
const { ensureStoreMenuSettingsTable } = require("../../middelwer/menuSettingsHelper");

async function ensureAdminZipcode() {
  const cols = await mySqlQury("SHOW COLUMNS FROM tbl_admin LIKE 'zipcode'");
  if (!cols || cols.length === 0) {
    await mySqlQury("ALTER TABLE tbl_admin ADD COLUMN zipcode VARCHAR(20) NULL DEFAULT NULL AFTER email");
    console.log("[MIGRATION] Added tbl_admin.zipcode");
  } else {
    console.log("[MIGRATION] tbl_admin.zipcode already exists");
  }
}

(async () => {
  try {
    await ensureAdminZipcode();
    await ensureDeliveryAssignmentSchema();
    console.log("[MIGRATION] Delivery assignment & 5-step pickup workflow schema verified");
    await ensureStoreMenuSettingsTable();
    console.log("[MIGRATION] tbl_store_menu_settings verified");

    const orderCols = await mySqlQury(
      "SHOW COLUMNS FROM tbl_order WHERE Field IN ('pickup_task_status','pickup_accepted_at','pickup_arrived_at','pickup_bag_count','pickup_issue_reason','dispatcher_direction')"
    );
    const commsTable = await mySqlQury("SHOW TABLES LIKE 'tbl_pickup_dispatch_comms'");
    const menuTable = await mySqlQury("SHOW TABLES LIKE 'tbl_store_menu_settings'");
    const adminZip = await mySqlQury("SHOW COLUMNS FROM tbl_admin LIKE 'zipcode'");

    console.log(
      JSON.stringify({
        ok: true,
        admin_zipcode: adminZip.length === 1,
        pickup_workflow_cols_sample: orderCols.length,
        tbl_pickup_dispatch_comms: commsTable.length === 1,
        tbl_store_menu_settings: menuTable.length === 1,
      })
    );
    process.exit(0);
  } catch (err) {
    console.error("[MIGRATION] Failed:", err);
    process.exit(1);
  }
})();
