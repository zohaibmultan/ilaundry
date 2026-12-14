/**
 * Non-destructive, idempotent MySQL Performance Index Migration.
 * Covers all core transactional, auth, role, payment, catalog, and notification tables.
 * Inspects SHOW INDEX and SHOW COLUMNS before adding indexes (auto-applying
 * prefix lengths on TEXT/BLOB columns if encountered in legacy schemas).
 *
 * Run: node database/migrations/add_performance_indexes.js
 */
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../../config.env") });
const mysql = require("mysql2/promise");

const INDEX_SPECS = [
  // tbl_order — store filtering, barcode/order_id lookup, customer history, staff dashboard, date reports
  { table: "tbl_order", name: "idx_order_store_status_id", cols: ["store_id", "order_status", "id"] },
  { table: "tbl_order", name: "idx_order_order_id", cols: ["order_id"] },
  { table: "tbl_order", name: "idx_order_customer_id", cols: ["customer_id"] },
  { table: "tbl_order", name: "idx_order_created_by", cols: ["created_by"] },
  { table: "tbl_order", name: "idx_order_order_date", cols: ["order_date"] },

  // tbl_cart — active WebPOS cart lookup & validation
  { table: "tbl_cart", name: "idx_cart_created_by", cols: ["created_by"] },
  { table: "tbl_cart", name: "idx_cart_store_id", cols: ["store_id"] },
  { table: "tbl_cart", name: "idx_cart_customer_id", cols: ["customer_id"] },

  // tbl_cart_servicelist — service lookup & cascade checks
  { table: "tbl_cart_servicelist", name: "idx_cart_svclist_service_id", cols: ["service_id"] },

  // tbl_customer — store filtering, phone lookup, name search
  { table: "tbl_customer", name: "idx_customer_store_approved_delet", cols: ["store_ID", "approved", "delet_flage"] },
  { table: "tbl_customer", name: "idx_customer_number", cols: ["number"] },
  { table: "tbl_customer", name: "idx_customer_name", cols: ["first_name", "last_name"] },

  // tbl_notification — topbar notifications & unread queries
  { table: "tbl_notification", name: "idx_notification_received_id", cols: ["received", "id"] },

  // tbl_services & tbl_services_type — catalog lookup & sequence sorting
  { table: "tbl_services", name: "idx_services_store_status_seq", cols: ["store_ID", "status", "sequence_no"] },
  { table: "tbl_services_type", name: "idx_services_type_store_status_seq", cols: ["store_ID", "status", "sequence_no"] },

  // tbl_admin — login, staff list, role lookup
  { table: "tbl_admin", name: "idx_admin_username", cols: ["username"] },
  { table: "tbl_admin", name: "idx_admin_store_staff_delet", cols: ["store_ID", "is_staff", "delet_flage"] },
  { table: "tbl_admin", name: "idx_admin_roll_id", cols: ["roll_id"] },

  // tbl_staff_roll — permission lookups by staff_id & main_roll_id
  { table: "tbl_staff_roll", name: "idx_staff_roll_staff_id", cols: ["staff_id"] },
  { table: "tbl_staff_roll", name: "idx_staff_roll_main_roll_id", cols: ["main_roll_id"] },

  // tbl_order_payment — Cash Audit, partial payment history, daily reports
  { table: "tbl_order_payment", name: "idx_order_payment_order_void", cols: ["order_id", "is_voided"] },
  { table: "tbl_order_payment", name: "idx_order_payment_date_void", cols: ["payment_date", "is_voided"] },
  { table: "tbl_order_payment", name: "idx_order_payment_collector_date", cols: ["received_by", "payment_date"] },
];

async function run() {
  const conn = await mysql.createConnection({
    host: (process.env.DB_HOST || "127.0.0.1").replace(/['"]/g, "").trim(),
    port: Number(String(process.env.DB_PORT || "3306").replace(/['"]/g, "").trim()) || 3306,
    user: (process.env.DB_USER || "root").replace(/['"]/g, "").trim(),
    password: process.env.DB_PASSWORD !== undefined ? String(process.env.DB_PASSWORD).replace(/^["']|["']$/g, "") : "",
    database: (process.env.DB_NAME || "iclezgkg_icleaners").replace(/['"]/g, "").trim(),
    connectTimeout: 8000,
  });

  console.log("=== Running Performance Index Migration ===");
  let added = 0;
  let skipped = 0;

  for (const spec of INDEX_SPECS) {
    try {
      const [existingIdx] = await conn.query(`SHOW INDEX FROM \`${spec.table}\` WHERE Key_name = ?`, [spec.name]);
      if (existingIdx && existingIdx.length > 0) {
        console.log(`  [SKIP] ${spec.table}.${spec.name} already exists`);
        skipped++;
        continue;
      }

      const [colRows] = await conn.query(`SHOW COLUMNS FROM \`${spec.table}\``);
      const colTypes = {};
      colRows.forEach((c) => {
        colTypes[c.Field] = String(c.Type || "").toLowerCase();
      });

      const missingCols = spec.cols.filter((c) => !colTypes[c]);
      if (missingCols.length > 0) {
        console.log(`  [SKIP] ${spec.table}.${spec.name} — missing columns: ${missingCols.join(", ")}`);
        skipped++;
        continue;
      }

      const colExprs = spec.cols.map((c) => {
        const t = colTypes[c];
        if (t.includes("text") || t.includes("blob")) {
          return `\`${c}\`(100)`;
        }
        const m = t.match(/varchar\((\d+)\)/);
        if (m && Number(m[1]) > 191) {
          return `\`${c}\`(100)`;
        }
        return `\`${c}\``;
      });

      const sql = `ALTER TABLE \`${spec.table}\` ADD INDEX \`${spec.name}\` (${colExprs.join(", ")})`;
      await conn.query(sql);
      console.log(`  [ADDED] ${spec.table}.${spec.name} (${colExprs.join(", ")})`);
      added++;
    } catch (err) {
      console.error(`  [ERROR] ${spec.table}.${spec.name}:`, err.message);
    }
  }

  console.log(`=== Done: ${added} added, ${skipped} skipped ===`);
  await conn.end();
}

run().catch((err) => {
  console.error("Migration failed:", err.message);
  process.exit(1);
});
