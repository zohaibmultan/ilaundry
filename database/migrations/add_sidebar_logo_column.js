const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../../config.env") });
const { mySqlQury } = require("../../middelwer/db");

async function migrate() {
  console.log("=== Running Migration: add_sidebar_logo_column ===");

  const cols = await mySqlQury(
    "SHOW COLUMNS FROM tbl_master_shop WHERE Field = 'sidebar_logo'"
  );

  if (cols.length === 0) {
    console.log("Adding sidebar_logo to tbl_master_shop...");
    await mySqlQury(
      "ALTER TABLE tbl_master_shop ADD COLUMN sidebar_logo VARCHAR(255) NULL DEFAULT NULL AFTER app_logo"
    );
    console.log("sidebar_logo added to tbl_master_shop.");
  } else {
    console.log("sidebar_logo already exists on tbl_master_shop.");
  }

  const rows = await mySqlQury(
    "SELECT id, app_name, app_logo, sidebar_logo, app_favicon FROM tbl_master_shop LIMIT 1"
  );
  console.log("Current tbl_master_shop branding row:", rows);

  console.log("=== Migration completed successfully ===");
  process.exit(0);
}

migrate().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
