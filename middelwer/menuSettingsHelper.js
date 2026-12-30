const { mySqlQury } = require("./db");

const CACHE_TTL_MS = 30 * 1000;
const storeMenuCache = new Map();
let schemaReadyPromise = null;

/**
 * Curated FontAwesome 5.15.4 icons guaranteed present in public/icons/font-awesome/css/all.min.css
 */
const CURATED_MENU_ICONS = [
  // Operations & POS
  { category: "Operations & POS", cls: "fa fa-th-large", name: "Dashboard Grid" },
  { category: "Operations & POS", cls: "fa fa-tachometer-alt", name: "Speedometer" },
  { category: "Operations & POS", cls: "fa fa-home", name: "Home" },
  { category: "Operations & POS", cls: "fa fa-bolt", name: "Quick Bolt" },
  { category: "Operations & POS", cls: "fa fa-cash-register", name: "Cash Register" },
  { category: "Operations & POS", cls: "fa fa-shopping-bag", name: "Shopping Bag" },
  { category: "Operations & POS", cls: "fa fa-shopping-basket", name: "Basket" },
  { category: "Operations & POS", cls: "fa fa-shopping-cart", name: "Cart" },
  { category: "Operations & POS", cls: "fa fa-barcode", name: "Barcode" },
  { category: "Operations & POS", cls: "fa fa-qrcode", name: "QR Code" },
  { category: "Operations & POS", cls: "fa fa-calculator", name: "Calculator" },
  { category: "Operations & POS", cls: "fa fa-desktop", name: "Counter Screen" },
  { category: "Operations & POS", cls: "fa fa-tablet-alt", name: "Tablet POS" },
  { category: "Operations & POS", cls: "fa fa-print", name: "Printer" },

  // Orders & Garments
  { category: "Orders & Garments", cls: "fa fa-receipt", name: "Receipt" },
  { category: "Orders & Garments", cls: "fa fa-file-invoice", name: "Invoice" },
  { category: "Orders & Garments", cls: "fa fa-file-invoice-dollar", name: "Invoice Dollar" },
  { category: "Orders & Garments", cls: "fa fa-clipboard-list", name: "Order List" },
  { category: "Orders & Garments", cls: "fa fa-clipboard-check", name: "Order Check" },
  { category: "Orders & Garments", cls: "fa fa-tasks", name: "Tasks" },
  { category: "Orders & Garments", cls: "fa fa-layer-group", name: "Racks / Layers" },
  { category: "Orders & Garments", cls: "fa fa-boxes", name: "Boxes" },
  { category: "Orders & Garments", cls: "fa fa-box-open", name: "Open Box" },
  { category: "Orders & Garments", cls: "fa fa-tshirt", name: "T-Shirt / Garment" },
  { category: "Orders & Garments", cls: "fa fa-socks", name: "Socks / Laundry" },
  { category: "Orders & Garments", cls: "fa fa-soap", name: "Soap / Cleaning" },
  { category: "Orders & Garments", cls: "fa fa-spray-can", name: "Care Spray" },
  { category: "Orders & Garments", cls: "fa fa-tags", name: "Garment Tags" },
  { category: "Orders & Garments", cls: "fa fa-tag", name: "Single Tag" },
  { category: "Orders & Garments", cls: "fa fa-sitemap", name: "Job Maps" },
  { category: "Orders & Garments", cls: "fa fa-ticket-alt", name: "Coupon Ticket" },
  { category: "Orders & Garments", cls: "fa fa-percent", name: "Discount" },
  { category: "Orders & Garments", cls: "fa fa-gift", name: "Promo Gift" },

  // Route & Delivery
  { category: "Route & Delivery", cls: "fa fa-calendar-alt", name: "Route Calendar" },
  { category: "Route & Delivery", cls: "fa fa-calendar-check", name: "Scheduled" },
  { category: "Route & Delivery", cls: "fa fa-calendar-day", name: "Day Schedule" },
  { category: "Route & Delivery", cls: "fa fa-truck-loading", name: "Pickup Truck" },
  { category: "Route & Delivery", cls: "fa fa-truck-pickup", name: "Pickup Van" },
  { category: "Route & Delivery", cls: "fa fa-shipping-fast", name: "Fast Delivery" },
  { category: "Route & Delivery", cls: "fa fa-truck", name: "Delivery Truck" },
  { category: "Route & Delivery", cls: "fa fa-shuttle-van", name: "Route Van" },
  { category: "Route & Delivery", cls: "fa fa-car", name: "Vehicle" },
  { category: "Route & Delivery", cls: "fa fa-route", name: "Route Path" },
  { category: "Route & Delivery", cls: "fa fa-map-marked-alt", name: "Map Route" },
  { category: "Route & Delivery", cls: "fa fa-map-marker-alt", name: "Location Pin" },
  { category: "Route & Delivery", cls: "fa fa-directions", name: "Directions" },
  { category: "Route & Delivery", cls: "fa fa-clock", name: "Time Slots" },
  { category: "Route & Delivery", cls: "fa fa-stopwatch", name: "Express Time" },
  { category: "Route & Delivery", cls: "fa fa-user-check", name: "Assign Driver" },

  // Finance & Reports
  { category: "Finance & Reports", cls: "fa fa-chart-line", name: "Line Chart" },
  { category: "Finance & Reports", cls: "fa fa-chart-bar", name: "Bar Chart" },
  { category: "Finance & Reports", cls: "fa fa-chart-pie", name: "Pie Chart" },
  { category: "Finance & Reports", cls: "fa fa-chart-area", name: "Area Chart" },
  { category: "Finance & Reports", cls: "fa fa-coins", name: "Coins / Cash" },
  { category: "Finance & Reports", cls: "fa fa-wallet", name: "Wallet / Expense" },
  { category: "Finance & Reports", cls: "fa fa-money-bill-wave", name: "Cash Bill" },
  { category: "Finance & Reports", cls: "fa fa-money-check-alt", name: "Payout Check" },
  { category: "Finance & Reports", cls: "fa fa-dollar-sign", name: "Dollar" },
  { category: "Finance & Reports", cls: "fa fa-credit-card", name: "Card Payment" },
  { category: "Finance & Reports", cls: "fa fa-university", name: "Bank Account" },
  { category: "Finance & Reports", cls: "fa fa-balance-scale", name: "Reconciliation" },
  { category: "Finance & Reports", cls: "fa fa-hand-holding-usd", name: "Revenue" },
  { category: "Finance & Reports", cls: "fa fa-piggy-bank", name: "Savings" },
  { category: "Finance & Reports", cls: "fa fa-exchange-alt", name: "Transactions" },

  // People & Stores
  { category: "People & Stores", cls: "fa fa-users", name: "Customers / Users" },
  { category: "People & Stores", cls: "fa fa-user-friends", name: "Clients" },
  { category: "People & Stores", cls: "fa fa-users-cog", name: "Team & Staff" },
  { category: "People & Stores", cls: "fa fa-user-tie", name: "Manager" },
  { category: "People & Stores", cls: "fa fa-user-shield", name: "Admin Role" },
  { category: "People & Stores", cls: "fa fa-user-circle", name: "Profile" },
  { category: "People & Stores", cls: "fa fa-id-card", name: "Driver ID" },
  { category: "People & Stores", cls: "fa fa-id-badge", name: "Staff Badge" },
  { category: "People & Stores", cls: "fa fa-store", name: "Storefront" },
  { category: "People & Stores", cls: "fa fa-store-alt", name: "Branch Store" },
  { category: "People & Stores", cls: "fa fa-building", name: "Headquarters" },
  { category: "People & Stores", cls: "fa fa-warehouse", name: "Plant / Facility" },

  // Settings & Alerts
  { category: "Settings & Alerts", cls: "fa fa-sliders-h", name: "System Sliders" },
  { category: "Settings & Alerts", cls: "fa fa-cog", name: "Settings Gear" },
  { category: "Settings & Alerts", cls: "fa fa-cogs", name: "Multiple Gears" },
  { category: "Settings & Alerts", cls: "fa fa-tools", name: "Tools" },
  { category: "Settings & Alerts", cls: "fa fa-wrench", name: "Wrench" },
  { category: "Settings & Alerts", cls: "fa fa-bars", name: "Menu Bars" },
  { category: "Settings & Alerts", cls: "fa fa-list-ul", name: "Menu List" },
  { category: "Settings & Alerts", cls: "fa fa-bell", name: "Notifications" },
  { category: "Settings & Alerts", cls: "fa fa-envelope", name: "Email" },
  { category: "Settings & Alerts", cls: "fa fa-envelope-open-text", name: "Templates" },
  { category: "Settings & Alerts", cls: "fa fa-sms", name: "SMS" },
  { category: "Settings & Alerts", cls: "fa fa-comments", name: "Messages" },
  { category: "Settings & Alerts", cls: "fa fa-bullhorn", name: "Alerts" },
  { category: "Settings & Alerts", cls: "fa fa-shield-alt", name: "Security" },
  { category: "Settings & Alerts", cls: "fa fa-key", name: "Access Keys" },
  { category: "Settings & Alerts", cls: "fa fa-lock", name: "Lock" },
  { category: "Settings & Alerts", cls: "fa fa-sign-out-alt", name: "Logout" },

  // General UI
  { category: "General UI", cls: "fa fa-star", name: "Star" },
  { category: "General UI", cls: "fa fa-bookmark", name: "Bookmark" },
  { category: "General UI", cls: "fa fa-flag", name: "Flag" },
  { category: "General UI", cls: "fa fa-folder", name: "Folder" },
  { category: "General UI", cls: "fa fa-folder-open", name: "Open Folder" },
  { category: "General UI", cls: "fa fa-book", name: "Book / Guide" },
  { category: "General UI", cls: "fa fa-book-open", name: "Open Book" },
  { category: "General UI", cls: "fa fa-history", name: "History" },
  { category: "General UI", cls: "fa fa-sync-alt", name: "Sync / Cycle" },
  { category: "General UI", cls: "fa fa-check-circle", name: "Approved" },
  { category: "General UI", cls: "fa fa-leaf", name: "Eco / Green" },
  { category: "General UI", cls: "fa fa-globe", name: "Global" },
  { category: "General UI", cls: "fa fa-database", name: "Database" },
  { category: "General UI", cls: "fa fa-plug", name: "Integration" },
];

/**
 * Canonical Admin / Store / Staff Sidebar Menu Registry.
 * Routes, permission keys, and live badge IDs ALWAYS resolve from this registry.
 */
const DEFAULT_SIDEBAR_SECTIONS = [
  {
    key: "sec_daily_counter",
    defaultLabel: "Daily Counter",
    items: [
      {
        key: "dashboard",
        type: "link",
        href: "/index",
        defaultLabel: "Dashboard",
        langKey: "Dashboard",
        defaultIcon: "fa fa-th-large",
        permKey: "always",
      },
      {
        key: "pos",
        type: "link",
        href: "/pos-2",
        defaultLabel: "POS",
        langKey: "POS",
        defaultIcon: "fa fa-bolt",
        permKey: "pos",
      },
      {
        key: "racks",
        type: "link",
        href: "/order/racks",
        defaultLabel: "Racks Management",
        langKey: null,
        defaultIcon: "fa fa-layer-group",
        permKey: "racks",
      },
    ],
  },
  {
    key: "sec_route_dispatch",
    defaultLabel: "Route & Dispatch",
    items: [
      {
        key: "route_calendar",
        type: "link",
        href: "/order/calendar",
        defaultLabel: "Route Calendar",
        langKey: "Route_Calendar",
        defaultIcon: "fa fa-calendar-alt",
        permKey: "route_calendar",
      },
      {
        key: "pickup_board",
        type: "link",
        href: "/order/pickup-requests",
        defaultLabel: "Pickup Board",
        langKey: null,
        defaultIcon: "fa fa-truck-loading",
        permKey: "pickup_board",
        badge: {
          id: "sidebar_pickup_requests_badge",
          bgClass: "bg-primary",
          countKey: "submitted_pickup_count",
        },
      },
      {
        key: "delivery_board",
        type: "link",
        href: "/order/delivery-requests",
        defaultLabel: "Delivery Board",
        langKey: null,
        defaultIcon: "fa fa-shipping-fast",
        permKey: "delivery_board",
        badge: {
          id: "sidebar_delivery_requests_badge",
          bgClass: "bg-success",
          countKey: "submitted_delivery_count",
        },
      },
      {
        key: "assign_driver",
        type: "link",
        href: "/delivery-men/assign",
        defaultLabel: "Assign Driver",
        langKey: null,
        defaultIcon: "fa fa-user-check",
        permKey: "assign_driver",
      },
    ],
  },
  {
    key: "sec_orders_customers",
    defaultLabel: "Orders & Customers",
    items: [
      {
        key: "order_management",
        type: "link",
        href: "/order/list",
        defaultLabel: "Order Management",
        langKey: null,
        defaultIcon: "fa fa-receipt",
        permKey: "order_management",
      },
      {
        key: "customers",
        type: "link",
        href: "/coustomer/list",
        defaultLabel: "Customers",
        langKey: "Customers",
        defaultIcon: "fa fa-users",
        permKey: "customers",
        badge: {
          id: "sidebar_pending_customers_badge",
          bgClass: "bg-primary",
          countKey: "pending_customer_count",
        },
      },
    ],
  },
  {
    key: "sec_finance_reports",
    defaultLabel: "Finance & Reports",
    items: [
      {
        key: "reports",
        type: "group",
        defaultLabel: "Reports",
        langKey: "Reports",
        defaultIcon: "fa fa-chart-line",
        permKey: "reports_group",
        children: [
          {
            key: "report_daily",
            href: "/report/daily",
            defaultLabel: "Daily Reports",
            langKey: "Daily_Reports",
            defaultIcon: "",
            permKey: "operational_reports",
          },
          {
            key: "report_order",
            href: "/report/order",
            defaultLabel: "Order Reports",
            langKey: "Order_Reports",
            defaultIcon: "",
            permKey: "operational_reports",
          },
          {
            key: "report_sales",
            href: "/report/sales",
            defaultLabel: "Sales Reports",
            langKey: "Sales_Reports",
            defaultIcon: "",
            permKey: "financial_reports",
          },
          {
            key: "report_cash_audit",
            href: "/report/cash-audit",
            defaultLabel: "Cashier Audit & Reconciliation",
            langKey: "Cashier_Audit_Report",
            defaultIcon: "",
            permKey: "financial_reports",
          },
          {
            key: "report_profit_loss",
            href: "/report/profit-loss",
            defaultLabel: "Profit & Loss",
            langKey: "Profit_Loss_Report",
            defaultIcon: "",
            permKey: "financial_reports",
          },
          {
            key: "report_expense",
            href: "/report/expence",
            defaultLabel: "Expense Reports",
            langKey: "Expence_Reports",
            defaultIcon: "",
            permKey: "financial_reports",
          },
          {
            key: "report_tax",
            href: "/report/tax",
            defaultLabel: "Tax Reports",
            langKey: "Tax_Reports",
            defaultIcon: "",
            permKey: "financial_reports",
          },
          {
            key: "report_comm_logs",
            href: "/report/communication-logs",
            defaultLabel: "Communication Logs",
            langKey: "Communication_Logs_Report",
            defaultIcon: "",
            permKey: "operational_reports",
          },
        ],
      },
      {
        key: "cash_accounts",
        type: "group",
        defaultLabel: "Cash & Accounts",
        langKey: "Cash_Management",
        defaultIcon: "fa fa-coins",
        permKey: "cash_accounts_group",
        children: [
          {
            key: "account_list",
            href: "/account/list",
            defaultLabel: "Account List",
            langKey: "Account_List",
            defaultIcon: "",
            permKey: "cash_account",
          },
          {
            key: "transaction_list",
            href: "/account/transection",
            defaultLabel: "Transaction List",
            langKey: "Transaction_List",
            defaultIcon: "",
            permKey: "cash_account",
          },
          {
            key: "payout",
            href: "/account/payout",
            defaultLabel: "Pay Out",
            langKey: "Pay_Out",
            defaultIcon: "",
            permKey: "payout",
          },
        ],
      },
      {
        key: "expenses",
        type: "group",
        defaultLabel: "Expenses",
        langKey: "Expence",
        defaultIcon: "fa fa-wallet",
        permKey: "expenses",
        children: [
          {
            key: "expense_list",
            href: "/expense/list",
            defaultLabel: "Expense List",
            langKey: "Expence_List",
            defaultIcon: "",
            permKey: "expenses",
          },
          {
            key: "expense_category",
            href: "/expense/categorylist",
            defaultLabel: "Expense Category",
            langKey: "Expence_Category",
            defaultIcon: "",
            permKey: "expenses",
          },
          {
            key: "expense_category_type",
            href: "/expense/categorytype",
            defaultLabel: "Expense Category Type",
            langKey: "Expence_Category_type",
            defaultIcon: "",
            permKey: "expenses",
          },
        ],
      },
    ],
  },
  {
    key: "sec_catalog_promos",
    defaultLabel: "Catalog & Promos",
    items: [
      {
        key: "services",
        type: "group",
        defaultLabel: "Services & Pricing",
        langKey: "Services",
        defaultIcon: "fa fa-tshirt",
        permKey: "services",
        children: [
          {
            key: "services_list",
            href: "/services/list",
            defaultLabel: "Services List",
            langKey: "Services_List",
            defaultIcon: "",
            permKey: "services",
          },
          {
            key: "job_maps",
            href: "/job-types",
            defaultLabel: "Job Maps",
            langKey: null,
            defaultIcon: "",
            permKey: "job_maps",
          },
          {
            key: "addons",
            href: "/services/addon",
            defaultLabel: "Addons",
            langKey: "Addons",
            defaultIcon: "",
            permKey: "services",
          },
          {
            key: "bulk_upload_services",
            href: "/services/csv_file",
            defaultLabel: "Bulk Upload Services",
            langKey: "Bulk_Upload_Services",
            defaultIcon: "",
            permKey: "bulk_upload_services",
          },
        ],
      },
      {
        key: "coupons",
        type: "link",
        href: "/coupon/list",
        defaultLabel: "Coupon",
        langKey: "Coupon",
        defaultIcon: "fa fa-ticket-alt",
        permKey: "coupons",
      },
    ],
  },
  {
    key: "sec_team_fleet",
    defaultLabel: "Team & Fleet",
    items: [
      {
        key: "team_drivers",
        type: "group",
        defaultLabel: "Team & Drivers",
        langKey: null,
        defaultIcon: "fa fa-users-cog",
        permKey: "team_group",
        children: [
          {
            key: "driver_setup",
            href: "/delivery-men",
            defaultLabel: "Driver Setup",
            langKey: null,
            defaultIcon: "",
            permKey: "driver_setup",
          },
          {
            key: "staff_roles",
            href: "/tool/staff",
            defaultLabel: "Staff & Roles",
            langKey: "Role_staff_management",
            defaultIcon: "",
            permKey: "staff",
          },
          {
            key: "stores",
            href: "/tool/storelist",
            defaultLabel: "Stores",
            langKey: null,
            defaultIcon: "",
            permKey: "stores",
          },
        ],
      },
    ],
  },
  {
    key: "sec_settings",
    defaultLabel: "Settings",
    items: [
      {
        key: "route_schedules",
        type: "group",
        defaultLabel: "Route Schedules",
        langKey: null,
        defaultIcon: "fa fa-clock",
        permKey: "route_schedules_group",
        children: [
          {
            key: "pickup_settings",
            href: "/tool/pickup-settings",
            defaultLabel: "Pick-up Settings",
            langKey: "Pickup_Settings",
            defaultIcon: "",
            permKey: "pickup_settings",
          },
          {
            key: "delivery_settings",
            href: "/tool/delivery-settings",
            defaultLabel: "Delivery Settings",
            langKey: "Delivery_Settings",
            defaultIcon: "",
            permKey: "delivery_settings",
          },
        ],
      },
      {
        key: "notifications",
        type: "group",
        defaultLabel: "Notifications",
        langKey: "Notifications",
        defaultIcon: "fa fa-bell",
        permKey: "notifications_group",
        children: [
          {
            key: "notification_settings",
            href: "/tool/notificationsetting",
            defaultLabel: "Notification Settings",
            langKey: "Notification_Settings",
            defaultIcon: "",
            permKey: "notification_settings",
          },
          {
            key: "notification_templates",
            href: "/tool/notification-templates",
            defaultLabel: "Notification Templates",
            langKey: "Notification_Templates",
            defaultIcon: "",
            permKey: "notification_templates",
          },
        ],
      },
      {
        key: "system_settings",
        type: "group",
        defaultLabel: "System Settings",
        langKey: null,
        defaultIcon: "fa fa-sliders-h",
        permKey: "system_settings_group",
        children: [
          {
            key: "store_settings",
            href: "/tool/storesetting",
            defaultLabel: "Store Settings",
            langKey: "Store_Settings",
            defaultIcon: "",
            permKey: "store_settings",
          },
          {
            key: "printer_settings",
            href: "/tool/printersetting",
            defaultLabel: "Printer Settings",
            langKey: "Printer_Settings",
            defaultIcon: "",
            permKey: "printer_settings",
          },
          {
            key: "menu_settings",
            href: "/tool/menu-settings",
            defaultLabel: "Menu Settings",
            langKey: "Menu_Settings",
            defaultIcon: "",
            permKey: "menu_settings",
          },
          {
            key: "master_settings",
            href: "/tool/setting",
            defaultLabel: "Master Settings",
            langKey: "Master_Settings",
            defaultIcon: "",
            permKey: "master_settings",
          },
          {
            key: "default_service_items",
            href: "/tool/default-services",
            defaultLabel: "Service Items",
            langKey: "Service_Items",
            defaultIcon: "",
            permKey: "default_service_items",
          },
          {
            key: "default_job_maps",
            href: "/tool/default-job-maps",
            defaultLabel: "Job Maps",
            langKey: null,
            defaultIcon: "",
            permKey: "default_job_maps",
          },
          {
            key: "default_addons",
            href: "/tool/default-addons",
            defaultLabel: "Add-ons",
            langKey: null,
            defaultIcon: "",
            permKey: "default_addons",
          },
          {
            key: "modules_roles",
            href: "/tool/roll",
            defaultLabel: "User Roles",
            langKey: "User_Roles",
            defaultIcon: "",
            permKey: "modules_roles",
          },
        ],
      },
    ],
  },
  {
    key: "sec_account",
    defaultLabel: "Account",
    items: [
      {
        key: "profile",
        type: "link",
        href: "/profile",
        defaultLabel: "Profile Management",
        langKey: null,
        defaultIcon: "fa fa-user-circle",
        permKey: "always",
      },
      {
        key: "logout",
        type: "link",
        href: "/logout",
        defaultLabel: "Logout",
        langKey: "Logout",
        defaultIcon: "fa fa-sign-out-alt",
        permKey: "always",
      },
    ],
  },
];

/**
 * Dedicated Super Admin Sidebar Registry (Multi-Branch Platform Mode).
 * Shows ONLY platform-level Super Admin tools (stores, global catalog defaults,
 * roles/modules, payouts, cross-store reports, global settings) and hides all
 * single-store counter/dispatch/catalog clutter (accessible via "Login to Store").
 */
const SUPER_ADMIN_SIDEBAR_SECTIONS = [
  {
    key: "sec_sa_overview",
    defaultLabel: "Overview",
    items: [
      {
        key: "dashboard",
        type: "link",
        href: "/index",
        defaultLabel: "Dashboard",
        langKey: "Dashboard",
        defaultIcon: "fa fa-th-large",
        permKey: "always",
      },
      {
        key: "master_settings",
        type: "link",
        href: "/tool/setting",
        defaultLabel: "Master Settings",
        langKey: "Master_Settings",
        defaultIcon: "fa fa-sliders-h",
        permKey: "master_settings",
      },
    ],
  },
  {
    key: "sec_sa_stores_setup",
    defaultLabel: "Stores Setup",
    items: [
      {
        key: "stores",
        type: "link",
        href: "/tool/storelist",
        defaultLabel: "Stores",
        langKey: null,
        defaultIcon: "fa fa-store",
        permKey: "stores",
      },
      {
        key: "default_service_items",
        type: "link",
        href: "/tool/default-services",
        defaultLabel: "Service Items",
        langKey: null,
        defaultIcon: "fa fa-tshirt",
        permKey: "default_service_items",
      },
      {
        key: "default_job_maps",
        type: "link",
        href: "/tool/default-job-maps",
        defaultLabel: "Job Maps",
        langKey: null,
        defaultIcon: "fa fa-sitemap",
        permKey: "default_job_maps",
      },
      {
        key: "default_addons",
        type: "link",
        href: "/tool/default-addons",
        defaultLabel: "Add-ons",
        langKey: null,
        defaultIcon: "fa fa-puzzle-piece",
        permKey: "default_addons",
      },
      {
        key: "modules_roles",
        type: "link",
        href: "/tool/roll",
        defaultLabel: "Store Roles",
        langKey: null,
        defaultIcon: "fa fa-user-shield",
        permKey: "modules_roles",
      },
      {
        key: "menu_settings",
        type: "link",
        href: "/tool/menu-settings",
        defaultLabel: "Menu Setup",
        langKey: null,
        defaultIcon: "fa fa-bars",
        permKey: "menu_settings",
      },
      {
        key: "notification_settings",
        type: "link",
        href: "/tool/notificationsetting",
        defaultLabel: "Notification Setup",
        langKey: null,
        defaultIcon: "fa fa-bell",
        permKey: "notification_settings",
      },
      {
        key: "notification_templates",
        type: "link",
        href: "/tool/notification-templates",
        defaultLabel: "Notification Templates",
        langKey: null,
        defaultIcon: "fa fa-file-signature",
        permKey: "notification_templates",
      },
    ],
  },
  {
    key: "sec_sa_finance",
    defaultLabel: "Finance & Reports",
    items: [
      {
        key: "payout",
        type: "link",
        href: "/account/payout",
        defaultLabel: "Payouts",
        langKey: null,
        defaultIcon: "fa fa-money-check-alt",
        permKey: "payout",
      },
      {
        key: "reports",
        type: "group",
        defaultLabel: "Reports",
        langKey: "Reports",
        defaultIcon: "fa fa-chart-line",
        permKey: "reports_group",
        children: [
          {
            key: "report_daily",
            href: "/report/daily",
            defaultLabel: "Daily Reports",
            langKey: "Daily_Reports",
            defaultIcon: "",
            permKey: "operational_reports",
          },
          {
            key: "report_order",
            href: "/report/order",
            defaultLabel: "Order Reports",
            langKey: "Order_Reports",
            defaultIcon: "",
            permKey: "operational_reports",
          },
          {
            key: "report_sales",
            href: "/report/sales",
            defaultLabel: "Sales Reports",
            langKey: "Sales_Reports",
            defaultIcon: "",
            permKey: "financial_reports",
          },
          {
            key: "report_cash_audit",
            href: "/report/cash-audit",
            defaultLabel: "Cashier Audit & Reconciliation",
            langKey: "Cashier_Audit_Report",
            defaultIcon: "",
            permKey: "financial_reports",
          },
          {
            key: "report_profit_loss",
            href: "/report/profit-loss",
            defaultLabel: "Profit & Loss",
            langKey: "Profit_Loss_Report",
            defaultIcon: "",
            permKey: "financial_reports",
          },
          {
            key: "report_expense",
            href: "/report/expence",
            defaultLabel: "Expense Reports",
            langKey: "Expence_Reports",
            defaultIcon: "",
            permKey: "financial_reports",
          },
          {
            key: "report_tax",
            href: "/report/tax",
            defaultLabel: "Tax Reports",
            langKey: "Tax_Reports",
            defaultIcon: "",
            permKey: "financial_reports",
          },
          {
            key: "report_comm_logs",
            href: "/report/communication-logs",
            defaultLabel: "Communication Logs",
            langKey: "Communication_Logs_Report",
            defaultIcon: "",
            permKey: "operational_reports",
          },
        ],
      },
    ],
  },
  {
    key: "sec_sa_account",
    defaultLabel: "Account",
    items: [
      {
        key: "profile",
        type: "link",
        href: "/profile",
        defaultLabel: "Update Profile",
        langKey: null,
        defaultIcon: "fa fa-user-circle",
        permKey: "always",
      },
      {
        key: "logout",
        type: "link",
        href: "/logout",
        defaultLabel: "Logout",
        langKey: "Logout",
        defaultIcon: "fa fa-sign-out-alt",
        permKey: "always",
      },
    ],
  },
];

// Build fast lookup maps once at startup
const CANONICAL_SECTION_MAP = new Map();
const CANONICAL_ITEM_MAP = new Map();
const CANONICAL_CHILD_MAP = new Map();

DEFAULT_SIDEBAR_SECTIONS.forEach((sec) => {
  CANONICAL_SECTION_MAP.set(sec.key, sec);
  sec.items.forEach((item) => {
    CANONICAL_ITEM_MAP.set(item.key, { ...item, defaultSectionKey: sec.key });
    if (Array.isArray(item.children)) {
      item.children.forEach((child) => {
        CANONICAL_CHILD_MAP.set(child.key, { ...child, defaultParentKey: item.key });
      });
    }
  });
});

function sanitizeLabel(value) {
  if (value === undefined || value === null) return "";
  const cleaned = String(value)
    .replace(/<[^>]*>/g, "")
    .replace(/[\r\n\t]+/g, " ")
    .trim();
  return cleaned.slice(0, 60);
}

function sanitizeIconClass(value, fallback = "", allowEmpty = false) {
  if (value === undefined || value === null) return allowEmpty ? "" : fallback;
  let cleaned = String(value).trim().replace(/\s+/g, " ");
  if (!cleaned) return allowEmpty ? "" : fallback;
  if (/^fa-[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(cleaned)) {
    cleaned = `fa ${cleaned}`;
  }
  if (/^(fa|fas|far|fab)\s+fa-[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(cleaned)) {
    return cleaned.toLowerCase();
  }
  return allowEmpty ? "" : fallback;
}

function buildDefaultMenuConfig() {
  return {
    version: 1,
    sections: DEFAULT_SIDEBAR_SECTIONS.map((sec) => ({
      key: sec.key,
      label: "",
      defaultLabel: sec.defaultLabel,
      items: sec.items.map((item) => {
        const out = {
          key: item.key,
          type: item.type,
          href: item.href || "",
          label: "",
          defaultLabel: item.defaultLabel,
          langKey: item.langKey || null,
          icon: item.defaultIcon,
          defaultIcon: item.defaultIcon,
        };
        if (item.type === "group") {
          out.children = (item.children || []).map((child) => ({
            key: child.key,
            href: child.href || "",
            label: "",
            defaultLabel: child.defaultLabel,
            langKey: child.langKey || null,
            icon: "",
            defaultIcon: "",
          }));
        }
        return out;
      }),
    })),
  };
}

/**
 * Validates and merges a saved/submitted menu config against the canonical registry.
 * - Preserves section order, item order (including cross-section moves), and child order
 * - Sanitizes custom labels and FontAwesome icon classes
 * - Strips unknown/duplicate keys
 * - Auto-merges any newly added canonical items so future features are never hidden
 */
function normalizeAndMergeMenuConfig(rawConfig) {
  let parsed = rawConfig;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch (e) {
      parsed = null;
    }
  }
  if (!parsed || !Array.isArray(parsed.sections)) {
    return buildDefaultMenuConfig();
  }

  const seenSections = new Set();
  const seenItems = new Set();
  const normalizedSections = [];
  const sectionByKey = new Map();

  for (const rawSec of parsed.sections) {
    if (!rawSec || typeof rawSec.key !== "string") continue;
    const canonSec = CANONICAL_SECTION_MAP.get(rawSec.key);
    if (!canonSec || seenSections.has(canonSec.key)) continue;
    seenSections.add(canonSec.key);

    const customSecLabel = sanitizeLabel(rawSec.label);
    const secLabel = customSecLabel && customSecLabel !== canonSec.defaultLabel ? customSecLabel : "";

    const secObj = {
      key: canonSec.key,
      label: secLabel,
      defaultLabel: canonSec.defaultLabel,
      items: [],
    };

    const rawItems = Array.isArray(rawSec.items) ? rawSec.items : [];
    for (const rawItem of rawItems) {
      if (!rawItem || typeof rawItem.key !== "string") continue;
      const canonItem = CANONICAL_ITEM_MAP.get(rawItem.key);
      if (!canonItem || seenItems.has(canonItem.key)) continue;
      seenItems.add(canonItem.key);

      const customItemLabel = sanitizeLabel(rawItem.label);
      const itemLabel = customItemLabel && customItemLabel !== canonItem.defaultLabel ? customItemLabel : "";
      const itemIcon = sanitizeIconClass(rawItem.icon, canonItem.defaultIcon, false);

      const itemObj = {
        key: canonItem.key,
        type: canonItem.type,
        href: canonItem.href || "",
        label: itemLabel,
        defaultLabel: canonItem.defaultLabel,
        langKey: canonItem.langKey || null,
        icon: itemIcon,
        defaultIcon: canonItem.defaultIcon,
      };

      if (canonItem.type === "group") {
        const canonChildren = Array.isArray(canonItem.children) ? canonItem.children : [];
        const canonChildMap = new Map(canonChildren.map((c) => [c.key, c]));
        const seenChildren = new Set();
        const normalizedChildren = [];

        const rawChildren = Array.isArray(rawItem.children) ? rawItem.children : [];
        for (const rawChild of rawChildren) {
          if (!rawChild || typeof rawChild.key !== "string") continue;
          const canonChild = canonChildMap.get(rawChild.key);
          if (!canonChild || seenChildren.has(canonChild.key)) continue;
          seenChildren.add(canonChild.key);

          const customChildLabel = sanitizeLabel(rawChild.label);
          const childLabel = customChildLabel && customChildLabel !== canonChild.defaultLabel ? customChildLabel : "";
          const childIcon = sanitizeIconClass(rawChild.icon, "", true);

          normalizedChildren.push({
            key: canonChild.key,
            href: canonChild.href || "",
            label: childLabel,
            defaultLabel: canonChild.defaultLabel,
            langKey: canonChild.langKey || null,
            icon: childIcon,
            defaultIcon: "",
          });
        }

        // Auto-append any new canonical children not yet in saved config
        for (const canonChild of canonChildren) {
          if (!seenChildren.has(canonChild.key)) {
            normalizedChildren.push({
              key: canonChild.key,
              href: canonChild.href || "",
              label: "",
              defaultLabel: canonChild.defaultLabel,
              langKey: canonChild.langKey || null,
              icon: "",
              defaultIcon: "",
            });
          }
        }

        itemObj.children = normalizedChildren;
      }

      secObj.items.push(itemObj);
    }

    normalizedSections.push(secObj);
    sectionByKey.set(secObj.key, secObj);
  }

  // Ensure every canonical section exists
  for (const canonSec of DEFAULT_SIDEBAR_SECTIONS) {
    if (!seenSections.has(canonSec.key)) {
      const secObj = {
        key: canonSec.key,
        label: "",
        defaultLabel: canonSec.defaultLabel,
        items: [],
      };
      normalizedSections.push(secObj);
      sectionByKey.set(secObj.key, secObj);
    }
  }

  // Auto-append any new canonical top-level items into their default section
  for (const canonSec of DEFAULT_SIDEBAR_SECTIONS) {
    const targetSec = sectionByKey.get(canonSec.key) || normalizedSections[0];
    for (const canonItem of canonSec.items) {
      if (!seenItems.has(canonItem.key)) {
        seenItems.add(canonItem.key);
        const itemObj = {
          key: canonItem.key,
          type: canonItem.type,
          href: canonItem.href || "",
          label: "",
          defaultLabel: canonItem.defaultLabel,
          langKey: canonItem.langKey || null,
          icon: canonItem.defaultIcon,
          defaultIcon: canonItem.defaultIcon,
        };
        if (canonItem.type === "group") {
          itemObj.children = (canonItem.children || []).map((c) => ({
            key: c.key,
            href: c.href || "",
            label: "",
            defaultLabel: c.defaultLabel,
            langKey: c.langKey || null,
            icon: "",
            defaultIcon: "",
          }));
        }
        targetSec.items.push(itemObj);
      }
    }
  }

  return {
    version: 1,
    sections: normalizedSections,
  };
}

/**
 * Strips runtime metadata to store compact JSON in MySQL.
 */
function serializeMenuConfigForStorage(normalizedConfig) {
  return JSON.stringify({
    version: 1,
    sections: (normalizedConfig.sections || []).map((sec) => ({
      key: sec.key,
      label: sec.label || "",
      items: (sec.items || []).map((item) => {
        const entry = {
          key: item.key,
          label: item.label || "",
          icon: item.icon || item.defaultIcon || "",
        };
        if (item.type === "group" && Array.isArray(item.children)) {
          entry.children = item.children.map((child) => ({
            key: child.key,
            label: child.label || "",
            icon: child.icon || "",
          }));
        }
        return entry;
      }),
    })),
  });
}

async function ensureStoreMenuSettingsTable() {
  if (!schemaReadyPromise) {
    schemaReadyPromise = mySqlQury(`
      CREATE TABLE IF NOT EXISTS tbl_store_menu_settings (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        store_id INT NOT NULL DEFAULT 0 COMMENT '0 = Global Default, >0 = Store Override',
        menu_config LONGTEXT NOT NULL COMMENT 'JSON layout of sections, items, labels, and icons',
        updated_by INT NULL DEFAULT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uq_store_menu_settings_store (store_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `).catch((err) => {
      schemaReadyPromise = null;
      throw err;
    });
  }
  return schemaReadyPromise;
}

function invalidateStoreMenuCache(storeId = null) {
  if (storeId === null || storeId === undefined || Number(storeId) === 0) {
    storeMenuCache.clear();
  } else {
    storeMenuCache.delete(Number(storeId));
  }
}

async function getEffectiveStoreMenuConfig(storeId = 0, forceRefresh = false) {
  const sid = Math.max(0, parseInt(storeId, 10) || 0);
  const now = Date.now();

  if (!forceRefresh && storeMenuCache.has(sid)) {
    const cached = storeMenuCache.get(sid);
    if (now - cached.cachedAt < CACHE_TTL_MS) {
      return cached.value;
    }
  }

  await ensureStoreMenuSettingsTable();

  const lookupIds = sid > 0 ? [sid, 0] : [0];
  const placeholders = lookupIds.map(() => "?").join(",");
  const rows = await mySqlQury(
    `SELECT store_id, menu_config, updated_at FROM tbl_store_menu_settings WHERE store_id IN (${placeholders})`,
    lookupIds
  );

  const rowMap = new Map();
  (rows || []).forEach((r) => rowMap.set(Number(r.store_id), r));

  const storeRow = sid > 0 ? rowMap.get(sid) || null : null;
  const globalRow = rowMap.get(0) || null;
  const activeRow = storeRow || globalRow || null;

  const value = {
    storeId: sid,
    hasStoreOverride: Boolean(storeRow),
    hasGlobalOverride: Boolean(globalRow),
    source: storeRow ? "store" : globalRow ? "global" : "default",
    updatedAt: activeRow ? activeRow.updated_at : null,
    config: activeRow ? normalizeAndMergeMenuConfig(activeRow.menu_config) : buildDefaultMenuConfig(),
  };

  storeMenuCache.set(sid, { cachedAt: now, value });
  return value;
}

async function saveStoreMenuConfig(storeId, rawConfig, updatedBy = null) {
  const sid = Math.max(0, parseInt(storeId, 10) || 0);
  await ensureStoreMenuSettingsTable();

  const normalized = normalizeAndMergeMenuConfig(rawConfig);
  const serialized = serializeMenuConfigForStorage(normalized);

  await mySqlQury(
    `INSERT INTO tbl_store_menu_settings (store_id, menu_config, updated_by)
     VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE
       menu_config = VALUES(menu_config),
       updated_by = VALUES(updated_by),
       updated_at = CURRENT_TIMESTAMP`,
    [sid, serialized, updatedBy ? Number(updatedBy) : null]
  );

  invalidateStoreMenuCache(sid);
  return getEffectiveStoreMenuConfig(sid, true);
}

async function resetStoreMenuConfig(storeId) {
  const sid = Math.max(0, parseInt(storeId, 10) || 0);
  await ensureStoreMenuSettingsTable();

  await mySqlQury(`DELETE FROM tbl_store_menu_settings WHERE store_id = ?`, [sid]);
  invalidateStoreMenuCache(sid);
  return getEffectiveStoreMenuConfig(sid, true);
}

/**
 * Evaluates whether a canonical menu permission key is allowed for the logged-in Admin/Store/Staff user.
 */
function buildPermissionMap(accessdata) {
  const isMaster = accessdata?.logas === "master";
  const roll = accessdata?.roll || {};
  const has = (field) => Boolean(roll[field] && String(roll[field]).includes("read"));

  const showOperationalReports = Boolean(isMaster || has("reports"));
  const showFinancialReports = Boolean(isMaster || has("financial_reports"));
  const showCashAccount = Boolean(
    (has("account") && roll.rollType != "master") ||
      (isMaster && accessdata?.mutibranch === false)
  );
  const showPayOut = Boolean(isMaster && accessdata?.mutibranch == true && has("Pay_Out"));
  const showServices = has("service");
  const showJobMaps = Boolean(
    showServices &&
      (isMaster || accessdata?.isstore === true || has("orders") || showServices)
  );
  const showBulkUploadServices = Boolean(
    showServices &&
      (isMaster || accessdata?.isstore === true) &&
      accessdata?.topbardata?.is_staff == 0
  );
  const showStoreSetting = Boolean(
    (isMaster && accessdata?.mutibranch === false) ||
      has("store_setting") ||
      (!isMaster && has("master"))
  );
  const showPrinterSetting = Boolean(isMaster || has("printer_setting"));
  const showMasterSetting = Boolean(isMaster && has("master_setting"));
  const showRoll = Boolean(isMaster && has("rollaccess"));
  const showMenuSettings = Boolean(isMaster || showStoreSetting);
  const isSuperAdmin = Boolean(
    isMaster &&
      Number(accessdata?.topbardata?.is_staff || 0) === 0 &&
      (!accessdata?.topbardata?.store_ID ||
        String(accessdata.topbardata.store_ID).trim() === "" ||
        String(accessdata.topbardata.store_ID).trim() === "0")
  );

  return {
    always: true,
    pos: has("pos"),
    racks: Boolean(isMaster || has("racks")),
    route_calendar: Boolean(isMaster || has("route_calendar")),
    pickup_board: Boolean(isMaster || has("pickup_requests")),
    delivery_board: Boolean(isMaster || has("delivery_requests")),
    assign_driver: Boolean(
      isMaster || has("pickup_requests") || has("delivery_requests") || has("delivery_men")
    ),
    order_management: has("orders"),
    customers: has("customers"),
    reports_group: showOperationalReports || showFinancialReports,
    operational_reports: showOperationalReports,
    financial_reports: showFinancialReports,
    cash_accounts_group: showCashAccount || showPayOut,
    cash_account: showCashAccount,
    payout: showPayOut,
    expenses: has("expense"),
    services: showServices,
    job_maps: showJobMaps,
    bulk_upload_services: showBulkUploadServices,
    coupons: has("coupon"),
    team_group: true, // pruned automatically if 0 visible children
    driver_setup: Boolean(isMaster || has("delivery_men")),
    staff: has("staff"),
    stores: Boolean(has("branch_n_store") && accessdata?.mutibranch == true),
    route_schedules_group: true,
    pickup_settings: Boolean(isMaster || has("pickup_settings")),
    delivery_settings: Boolean(isMaster || has("delivery_settings")),
    notifications_group: true,
    notification_settings: Boolean(isMaster || has("notification_setting") || has("mail") || has("sms")),
    notification_templates: Boolean(isMaster || has("notification_templates")),
    system_settings_group: true,
    store_settings: showStoreSetting,
    printer_settings: showPrinterSetting,
    menu_settings: showMenuSettings,
    master_settings: showMasterSetting,
    default_service_items: isSuperAdmin,
    default_job_maps: isSuperAdmin,
    default_addons: isSuperAdmin,
    modules_roles: showRoll,
  };
}

function resolveDisplayLabel(customLabel, langKey, defaultLabel, language) {
  if (customLabel && String(customLabel).trim() !== "") {
    return String(customLabel).trim();
  }
  if (langKey && language && language[langKey]) {
    return String(language[langKey]);
  }
  return defaultLabel;
}

function isSuperAdminMultiBranch(accessdata) {
  if (!accessdata || !accessdata.topbardata) return false;
  if (accessdata.impersonation && accessdata.impersonation.active) return false;
  const isMaster = accessdata.logas === "master";
  const isStaff = Number(accessdata.topbardata.is_staff || 0) !== 0;
  const rawStoreId = String(accessdata.topbardata.store_ID || "").trim();
  const hasStore = rawStoreId !== "" && rawStoreId !== "0";
  return Boolean(isMaster && !isStaff && !hasStore && accessdata.mutibranch === true);
}

/**
 * Pure view-layer resolver for Admin / Store Manager / Staff sidebar rendering.
 * - Multi-branch Super Admin receives the clean platform-only SUPER_ADMIN_SIDEBAR_SECTIONS.
 * - Store Managers, Staff, Single-Branch Master, and Impersonated Store sessions
 *   receive the customizable store layout (accessdata.sidebar_menu_config).
 */
function buildSidebarMenuForView(accessdata, language = {}) {
  const perms = buildPermissionMap(accessdata);

  if (isSuperAdminMultiBranch(accessdata)) {
    const visibleSections = [];
    for (const sec of SUPER_ADMIN_SIDEBAR_SECTIONS) {
      const visibleItems = [];
      for (const item of sec.items || []) {
        if (!perms[item.permKey]) continue;
        const label = resolveDisplayLabel("", item.langKey, item.defaultLabel, language);
        const icon = sanitizeIconClass(item.defaultIcon, item.defaultIcon, false);

        if (item.type === "group") {
          const visibleChildren = [];
          for (const child of item.children || []) {
            if (!perms[child.permKey]) continue;
            visibleChildren.push({
              key: child.key,
              href: child.href,
              label: resolveDisplayLabel("", child.langKey, child.defaultLabel, language),
              icon: "",
            });
          }
          if (visibleChildren.length === 0) continue;
          visibleItems.push({
            key: item.key,
            type: "group",
            label,
            icon,
            children: visibleChildren,
          });
        } else {
          visibleItems.push({
            key: item.key,
            type: "link",
            href: item.href,
            label,
            icon,
            badge: null,
          });
        }
      }
      if (visibleItems.length > 0) {
        visibleSections.push({
          key: sec.key,
          label: sec.defaultLabel,
          items: visibleItems,
        });
      }
    }
    return visibleSections;
  }

  const rawConfig =
    accessdata && accessdata.sidebar_menu_config
      ? accessdata.sidebar_menu_config
      : buildDefaultMenuConfig();
  const merged = normalizeAndMergeMenuConfig(rawConfig);

  const visibleSections = [];

  for (const sec of merged.sections) {
    const visibleItems = [];

    for (const item of sec.items || []) {
      const canonItem = CANONICAL_ITEM_MAP.get(item.key);
      if (!canonItem) continue;
      if (!perms[canonItem.permKey]) continue;

      const label = resolveDisplayLabel(item.label, canonItem.langKey, canonItem.defaultLabel, language);
      const icon = sanitizeIconClass(item.icon, canonItem.defaultIcon, false);

      if (canonItem.type === "group") {
        const visibleChildren = [];
        for (const child of item.children || []) {
          const canonChild = CANONICAL_CHILD_MAP.get(child.key);
          if (!canonChild) continue;
          if (!perms[canonChild.permKey]) continue;

          visibleChildren.push({
            key: canonChild.key,
            href: canonChild.href,
            label: resolveDisplayLabel(child.label, canonChild.langKey, canonChild.defaultLabel, language),
            icon: sanitizeIconClass(child.icon, "", true),
          });
        }

        if (visibleChildren.length === 0) continue;

        visibleItems.push({
          key: canonItem.key,
          type: "group",
          label,
          icon,
          children: visibleChildren,
        });
      } else {
        let badge = null;
        if (canonItem.badge) {
          const countVal = Number((accessdata && accessdata[canonItem.badge.countKey]) || 0);
          badge = {
            id: canonItem.badge.id,
            bgClass: canonItem.badge.bgClass,
            count: countVal,
          };
        }

        visibleItems.push({
          key: canonItem.key,
          type: "link",
          href: canonItem.href,
          label,
          icon,
          badge,
        });
      }
    }

    if (visibleItems.length > 0) {
      visibleSections.push({
        key: sec.key,
        label: sec.label || sec.defaultLabel,
        items: visibleItems,
      });
    }
  }

  return visibleSections;
}

module.exports = {
  CURATED_MENU_ICONS,
  DEFAULT_SIDEBAR_SECTIONS,
  SUPER_ADMIN_SIDEBAR_SECTIONS,
  isSuperAdminMultiBranch,
  buildDefaultMenuConfig,
  normalizeAndMergeMenuConfig,
  ensureStoreMenuSettingsTable,
  invalidateStoreMenuCache,
  getEffectiveStoreMenuConfig,
  saveStoreMenuConfig,
  resetStoreMenuConfig,
  buildSidebarMenuForView,
  sanitizeIconClass,
  sanitizeLabel,
};
