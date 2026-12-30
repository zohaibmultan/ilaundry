const express = require("express");
const router = express.Router();
const jwt = require("jsonwebtoken");
const auth = require("../middelwer/auth");
const { upload } = require("../middelwer/multer");
const access = require("../middelwer/access");
const countryCodes = require("country-codes-list");
const bcrypt = require("bcrypt");
const crypto = require("crypto");
const nodemailer = require("nodemailer");
var {
  DataDelete,
  DataUpdate,
  DataInsert,
  DataFind,
} = require("../middelwer/databaseQurey");
const { mySqlQury } = require("../middelwer/db");
const { getEffectiveReadySchedule } = require("../middelwer/readyScheduleHelper");
const {
  resolveCustomerStoreContext,
  loadCustomerOrdersEnriched,
  formatCustomerProfileAddress,
  formatCustomerName,
  extractLocalDateIso,
} = require("../middelwer/customerPortalHelper");
const {
  NORMALIZED_PHONE_SQL,
  normalizePhoneDigits,
  findActiveCustomerByPhone,
  findActiveAdminPhoneOrUsernameConflict,
} = require("../middelwer/customerPhoneHelper");
const { loadDriverDashboardData } = require("./driver");
const { getAvailabilityMeta } = require("../middelwer/deliveryMenHelper");
const { copyDefaultServicesToStore } = require("../middelwer/defaultServicesHelper");
const { copyDefaultJobTypesToStore } = require("../middelwer/defaultJobTypesHelper");
const { copyDefaultAddonsToStore } = require("../middelwer/defaultAddonsHelper");

router.get("/", async (req, res) => {
  try {
    const masterstore = await DataFind(
      "SELECT * FROM tbl_master_shop where id=1",
    );

    let data = await DataFind("SELECT id FROM tbl_admin WHERE delet_flage=0");

    if (!data || data.length == 0) {
      try {
        const newroll = await DataInsert(
          `tbl_admin`,
          `name,number,email,username,password,store_ID,roll_id,approved,is_staff`,
          `'admin','12344556','admin@mail.com','admin','$2b$10$oxlEhLqJE80Z5L/4EsSRp.09xT6qs.qPbY9RyGyePryrBiyftHgRe',' ','','active','0'`,
          req.hostname,
          req.protocol,
        );

        if (newroll && newroll != -1) {
          const rollFind = await DataFind(
            `SELECT * FROM tbl_roll WHERE rollType = 'master' `,
          );

          if (rollFind && rollFind.length > 0) {
            const rf = rollFind[0];
            const RollAdd = await DataInsert(
              `tbl_staff_roll`,
              `customers, orders, expense, service, reports, tools, mail, master, sms, staff, pos, rollaccess, account, coupon, branch_n_store, master_setting, Pay_Out, customer_credentials, pickup_requests, delivery_requests, pickup_settings, delivery_settings, delivery_men, racks, route_calendar, pos_price_discount_override, order_payment_collect, financial_reports, main_roll_id, staff_id, is_staff`,
              `'${rf.customers || rf.customer || ""}', '${rf.orders}', '${rf.expense}', '${rf.service}', '${rf.reports}', '${rf.tools}', '${rf.mail}', 
              '${rf.master}', '${rf.sms}', '${rf.staff}', '${rf.pos}', '${rf.rollaccess}', '${rf.account}', '${rf.coupon}', 
              '${rf.branch_n_store}', '${rf.master_setting}', '${rf.Pay_Out}', '${rf.customer_credentials || "edit"}', '${rf.pickup_requests || "read,edit"}', '${rf.delivery_requests || "read,edit"}', '${rf.pickup_settings || "read,write,edit,delete"}', '${rf.delivery_settings || "read,write,edit,delete"}', '${rf.delivery_men || "read,write,edit,delete"}', '${rf.racks || "read,write,edit,delete"}', '${rf.route_calendar || "read,edit"}', '${rf.pos_price_discount_override || "edit"}', '${rf.order_payment_collect || "write"}', '${rf.financial_reports || "read"}', '${rf.id}', '${newroll.insertId}', '0'`,
              req.hostname,
              req.protocol,
            );

            if (RollAdd && RollAdd != -1) {
              await DataFind(`
                UPDATE tbl_admin 
                SET roll_id = '${RollAdd.insertId}' 
                WHERE id = '${newroll.insertId}'
              `);
            }
          }
        }
      } catch (seedErr) {
        console.warn(
          "Auto-seeding default admin non-fatal error:",
          seedErr.message,
        );
      }
    }

    let rollverify = await DataFind(`SELECT * FROM tbl_roll`);

    const show_demo_accounts = process.env.show_demo_accounts !== undefined
      ? String(process.env.show_demo_accounts).trim().toLowerCase() === "true"
      : true;
    const enable_store_signup = process.env.enable_store_signup !== undefined
      ? String(process.env.enable_store_signup).trim().toLowerCase() === "true"
      : true;
    const enable_customer_signup = process.env.enable_customer_signup !== undefined
      ? String(process.env.enable_customer_signup).trim().toLowerCase() === "true"
      : true;

    let demo_users = [];
    if (show_demo_accounts) {
      try {
        demo_users = (await DataFind(
          `SELECT a.id, a.username, a.name, a.email, a.number, a.store_ID, a.roll_id, a.is_staff,
                  s.name AS store_name,
                  r.roll AS role_name
           FROM tbl_admin a
           LEFT JOIN tbl_store s ON s.id = a.store_ID
           LEFT JOIN tbl_roll r ON r.id = a.roll_id
           WHERE a.delet_flage = 0 AND a.approved = 1 AND a.username IS NOT NULL AND LENGTH(a.username) > 0
           ORDER BY a.id ASC`
        )) || [];
      } catch (demoErr) {
        console.warn("Failed to fetch demo users:", demoErr.message);
        demo_users = [];
      }
    }

    res.render("login", {
      data: masterstore && masterstore.length > 0 ? masterstore[0] : {},
      rollverify: rollverify || [],
      show_demo_accounts,
      enable_store_signup,
      enable_customer_signup,
      demo_users,
    });
  } catch (err) {
    console.error("Root / route error:", err);
    const fallbackStoreSignup = process.env.enable_store_signup !== undefined
      ? String(process.env.enable_store_signup).trim().toLowerCase() === "true"
      : true;
    const fallbackCustomerSignup = process.env.enable_customer_signup !== undefined
      ? String(process.env.enable_customer_signup).trim().toLowerCase() === "true"
      : true;
    res.render("login", {
      data: {},
      rollverify: [],
      show_demo_accounts: true,
      enable_store_signup: fallbackStoreSignup,
      enable_customer_signup: fallbackCustomerSignup,
      demo_users: [],
    });
  }
});

router.get("/validate", async (req, res) => {
  return res.redirect("/");
});

// <<<<<<<<<<<<<<<<<<<< Forgot Password & Reset Password Routes >>>>>>>>>>>>>>>>>>>>
router.get("/forgot-password", async (req, res) => {
  try {
    const masterstore = await DataFind(
      "SELECT * FROM tbl_master_shop WHERE id=1",
    );
    res.render("forgot_password", {
      data: masterstore && masterstore.length > 0 ? masterstore[0] : {},
      success: req.flash("success"),
      error: req.flash("error"),
    });
  } catch (error) {
    console.log(error);
    res.redirect("/");
  }
});

router.post("/forgot-password", async (req, res) => {
  try {
    const { identifier } = req.body;
    if (!identifier || !identifier.trim()) {
      req.flash("error", "Please enter a valid Username or Email address.");
      return res.redirect("/forgot-password");
    }

    const rawIdentifier = identifier.trim();
    const cleanIdentifier = rawIdentifier.replace(/'/g, "\\'");
    const identifierDigits = normalizePhoneDigits(rawIdentifier);

    // 1. Search in tbl_customer (phone/username are unique; emails may be shared)
    let user = [];
    if (identifierDigits && identifierDigits.length >= 6) {
      user = await mySqlQury(
        `SELECT id, username, email, name, number
         FROM tbl_customer
         WHERE (username = ? OR email = ? OR number = ? OR ${NORMALIZED_PHONE_SQL} = ?)
           AND delet_flage = 0`,
        [rawIdentifier, rawIdentifier, rawIdentifier, identifierDigits],
      );
    } else {
      user = await mySqlQury(
        `SELECT id, username, email, name, number
         FROM tbl_customer
         WHERE (username = ? OR email = ? OR number = ?)
           AND delet_flage = 0`,
        [rawIdentifier, rawIdentifier, rawIdentifier],
      );
    }
    let table = "tbl_customer";

    if (user.length > 1) {
      const exactMatches = user.filter((row) => {
        const rowUser = String(row.username || "").trim();
        const rowNum = String(row.number || "").trim();
        const rowDigits = normalizePhoneDigits(rowNum);
        return (
          rowUser === rawIdentifier ||
          rowNum === rawIdentifier ||
          (identifierDigits && identifierDigits.length >= 6 && rowDigits === identifierDigits)
        );
      });
      if (exactMatches.length === 1) {
        user = exactMatches;
      } else {
        req.flash(
          "error",
          "Multiple accounts share this email address. Please enter your phone number or username instead.",
        );
        return res.redirect("/forgot-password");
      }
    }

    // 2. If not found in tbl_customer, search in tbl_admin
    if (user.length === 0) {
      user = await DataFind(
        `SELECT id, username, email, name FROM tbl_admin WHERE (username='${cleanIdentifier}' OR email='${cleanIdentifier}') AND delet_flage=0`,
      );
      table = "tbl_admin";
    }

    if (user.length === 0) {
      req.flash(
        "error",
        "No account found registered with that Username or Email.",
      );
      return res.redirect("/forgot-password");
    }

    // Generate secure token (valid for 1 hour)
    const token = crypto.randomBytes(32).toString("hex");

    await DataFind(
      `UPDATE ${table} SET reset_token='${token}', reset_token_expires=DATE_ADD(NOW(), INTERVAL 1 HOUR) WHERE id=${user[0].id}`,
    );

    const resetUrl = `${req.protocol}://${req.get("host")}/reset-password?token=${token}`;

    // Attempt to dispatch email if tbl_mail is configured
    const mailConfig = await DataFind("SELECT * FROM tbl_mail WHERE id=1");
    let emailSent = false;

    if (
      mailConfig.length > 0 &&
      mailConfig[0].host &&
      mailConfig[0].username &&
      mailConfig[0].password &&
      mailConfig[0].frommail &&
      user[0].email
    ) {
      try {
        const transporter = nodemailer.createTransport({
          host: mailConfig[0].host,
          port: Number(mailConfig[0].port) || 587,
          secure: Number(mailConfig[0].port) === 465,
          auth: {
            user: mailConfig[0].username,
            pass: mailConfig[0].password,
          },
        });

        await transporter.sendMail({
          from: mailConfig[0].frommail,
          to: user[0].email,
          subject: "Password Reset Request",
          html: `
            <div style="font-family: Arial, sans-serif; max-width: 580px; margin: 0 auto; padding: 25px; border: 1px solid #e2e8f0; border-radius: 12px;">
              <h2 style="color: #0081EE; margin-bottom: 12px;">Password Reset Request</h2>
              <p style="color: #334155; font-size: 15px; line-height: 1.5;">Hello <strong>${user[0].name || user[0].username}</strong>,</p>
              <p style="color: #334155; font-size: 15px; line-height: 1.5;">We received a request to reset your account password. Click the button below to choose a new password:</p>
              <div style="text-align: center; margin: 30px 0;">
                <a href="${resetUrl}" style="background-color: #0081EE; color: #ffffff; padding: 12px 28px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block;">Reset My Password</a>
              </div>
              <p style="color: #64748b; font-size: 13px;">This link will expire in 1 hour. If you did not make this request, you can safely ignore this email.</p>
              <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 25px 0;">
              <p style="color: #94a3b8; font-size: 11px;">If the button doesn't work, copy and paste this URL into your browser:<br>${resetUrl}</p>
            </div>
          `,
        });
        emailSent = true;
      } catch (mailErr) {
        console.log(
          "Mail dispatch error (fallback will be shown):",
          mailErr.message,
        );
      }
    }

    if (emailSent) {
      req.flash(
        "success",
        `A password reset link has been dispatched to ${user[0].email}. Please check your inbox.`,
      );
    } else {
      req.flash(
        "success",
        `Password reset link generated! <a href="/reset-password?token=${token}" class="fw-bold text-primary text-decoration-underline ms-1">Click here to set your new password &rarr;</a>`,
      );
    }

    return res.redirect("/forgot-password");
  } catch (error) {
    console.log(error);
    req.flash("error", "An unexpected error occurred. Please try again.");
    return res.redirect("/forgot-password");
  }
});

router.get("/reset-password", async (req, res) => {
  try {
    const { token } = req.query;
    if (!token || !token.trim()) {
      req.flash("error", "Missing or invalid password reset token.");
      return res.redirect("/forgot-password");
    }

    const cleanToken = token.trim().replace(/'/g, "\\'");
    let user = await DataFind(
      `SELECT id, username, email, name FROM tbl_customer WHERE reset_token='${cleanToken}' AND reset_token_expires > NOW() AND delet_flage=0`,
    );

    if (user.length === 0) {
      user = await DataFind(
        `SELECT id, username, email, name FROM tbl_admin WHERE reset_token='${cleanToken}' AND reset_token_expires > NOW() AND delet_flage=0`,
      );
    }

    if (user.length === 0) {
      req.flash(
        "error",
        "This password reset link is invalid or has expired. Please request a new one.",
      );
      return res.redirect("/forgot-password");
    }

    const masterstore = await DataFind(
      "SELECT * FROM tbl_master_shop WHERE id=1",
    );

    res.render("reset_password", {
      data: masterstore && masterstore.length > 0 ? masterstore[0] : {},
      token: cleanToken,
      user: user[0],
      success: req.flash("success"),
      error: req.flash("error"),
    });
  } catch (error) {
    console.log(error);
    res.redirect("/forgot-password");
  }
});

router.post("/reset-password", async (req, res) => {
  try {
    const { token, password, confirm_password } = req.body;

    if (!token || !token.trim()) {
      req.flash("error", "Missing reset token.");
      return res.redirect("/forgot-password");
    }

    if (!password || password.length < 4) {
      req.flash("error", "Password must be at least 4 characters long.");
      return res.redirect(`/reset-password?token=${encodeURIComponent(token)}`);
    }

    if (password !== confirm_password) {
      req.flash("error", "New password and Confirm password do not match.");
      return res.redirect(`/reset-password?token=${encodeURIComponent(token)}`);
    }

    const cleanToken = token.trim().replace(/'/g, "\\'");

    let user = await DataFind(
      `SELECT id FROM tbl_customer WHERE reset_token='${cleanToken}' AND reset_token_expires > NOW() AND delet_flage=0`,
    );
    let table = "tbl_customer";

    if (user.length === 0) {
      user = await DataFind(
        `SELECT id FROM tbl_admin WHERE reset_token='${cleanToken}' AND reset_token_expires > NOW() AND delet_flage=0`,
      );
      table = "tbl_admin";
    }

    if (user.length === 0) {
      req.flash(
        "error",
        "Password reset session has expired or is invalid. Please submit a new request.",
      );
      return res.redirect("/forgot-password");
    }

    const hashedPassword = bcrypt.hashSync(password, 10);

    await DataFind(
      `UPDATE ${table} SET password='${hashedPassword}', reset_token=NULL, reset_token_expires=NULL WHERE id=${user[0].id}`,
    );

    if (table === "tbl_admin") {
      await mySqlQury(
        "UPDATE tbl_delivery_men SET password = ? WHERE admin_id = ? AND delet_flage = 0",
        [hashedPassword, Number(user[0].id)]
      ).catch((dmSyncErr) => {
        console.warn("Warning: failed to sync tbl_delivery_men password on reset:", dmSyncErr.message);
      });
    }

    req.flash(
      "success",
      "Password updated successfully! You can now sign in with your new password.",
    );
    return res.redirect("/");
  } catch (error) {
    console.log(error);
    req.flash("error", "An error occurred while resetting password.");
    return res.redirect("/forgot-password");
  }
});

// login post router
router.post("/login", async (req, res) => {
  try {
    // await DataFind("UPDATE tbl_admin SET approved = 1 WHERE id=34")
    const { username, password } = req.body;
    // console.log('loginas', loginas);
    let loginas = 0;
    // if (loginas == 0) {
    //   var qury =
    //     "SELECT * FROM tbl_customer WHERE username='" +
    //     username +
    //     "' AND delet_flage=0 AND approved=1";
    // } else {
    //   var qury =
    //     "SELECT * FROM tbl_admin WHERE username='" +
    //     username +
    //     "' AND delet_flage=0 AND approved=1";
    // }

    const rawUsername = String(username || "").trim();
    if (!rawUsername) {
      req.flash("error", "Please enter your username.");
      return res.redirect(req.get("Referrer") || "/");
    }

    // Admin, staff, and customers always log in using username only (never email or phone)
    let data = await mySqlQury(
      `SELECT * FROM tbl_customer
       WHERE username = ? AND delet_flage = 0 AND approved = 1`,
      [rawUsername],
    );

    if (data.length == 0) {
      loginas = 1;
      data = await mySqlQury(
        `SELECT * FROM tbl_admin
         WHERE username = ? AND delet_flage = 0`,
        [rawUsername],
      );
      console.log(data);

      if (data.length > 0 && data[0].approved == "0") {
        req.flash("error", `${data[0].name} is not approved`);
        return res.redirect(req.get("Referrer") || "/");
      }

      if (data.length > 0 && String(data[0].is_staff) !== "0") {
        const linkedDm = await mySqlQury(
          "SELECT id, status, delet_flage FROM tbl_delivery_men WHERE admin_id = ? ORDER BY delet_flage ASC, id DESC LIMIT 1",
          [data[0].id]
        ).catch(() => []);
        if (linkedDm && linkedDm[0] && (Number(linkedDm[0].delet_flage) === 1 || Number(linkedDm[0].status) !== 1)) {
          req.flash("error", "Your driver account is inactive. Please contact the store administrator.");
          return res.redirect(req.get("Referrer") || "/");
        }
      }

      if (data.length > 0) {
        rollFind = await DataFind(
          `SELECT r.* FROM tbl_staff_roll sr JOIN tbl_roll AS r ON r.id = sr.main_roll_id WHERE sr.staff_id = '${data[0].id}' `,
        );

        console.log("rollFind", rollFind);

        if (rollFind.length > 0 && rollFind[0].roll_status === "deactive") {
          req.flash(
            "error",
            `${
              rollFind[0].roll.charAt(0).toUpperCase() +
              rollFind[0].roll.slice(1)
            } is deactive`,
          );
          return res.redirect(req.get("Referrer") || "/");
        }
      }

      if (data.length == 0) {
        req.flash("error", "Wrong user name!!!!");
        return res.redirect(req.get("Referrer") || "/");
      }
      let isValidPass = bcrypt.compareSync(password, data[0].password);

      if (!isValidPass) {
        req.flash("error", "Wrong Password!!!!");
        return res.redirect(req.get("Referrer") || "/");
      }
    }

    if (data.length > 0 && data[0].approved == "0") {
      req.flash("error", `${data[0].name} is not approved`);
      return res.redirect(req.get("Referrer") || "/");
    }

    if (data.length == 0) {
      req.flash("error", "Wrong user name!!!!");
      return res.redirect(req.get("Referrer") || "/");
    }

    if (!data[0].password || String(data[0].password).trim().length === 0) {
      req.flash("error", "Your account credentials have not been activated yet. Please wait for store approval.");
      return res.redirect(req.get("Referrer") || "/");
    }

    let isValidPass = bcrypt.compareSync(password, data[0].password);
    if (!isValidPass) {
      req.flash("error", "Wrong Password!!!!");
      return res.redirect(req.get("Referrer") || "/");
    }
    if (loginas == 0) {
      rollFind = await DataFind(
        `SELECT * FROM  tbl_roll  WHERE id = ${data[0].main_roll_id}`,
      );

      console.log("rollFind", rollFind);

      if (rollFind.length > 0 && rollFind[0].roll_status === "deactive") {
        req.flash(
          "error",
          `${
            rollFind[0].roll.charAt(0).toUpperCase() + rollFind[0].roll.slice(1)
          } is deactive`,
        );
        return res.redirect(req.get("Referrer") || "/");
      }
      var token = await jwt.sign(
        { id: data[0].id, roll: 0, store: data[0].store_ID, loginas },
        process.env.TOKEN_KEY,
        { expiresIn: "1h" },
      );
    } else {
      var token = await jwt.sign(
        {
          id: data[0].id,
          roll: data[0].roll_id,
          store: data[0].store_ID,
          loginas,
        },
        process.env.TOKEN_KEY,
        { expiresIn: "1h" },
      );
    }

    // Token lifetime matches cookie lifetime (1h) so a leaked token cannot be replayed indefinitely.
    res.cookie("webtoken", token, {
      expires: new Date(Date.now() + 1000 * 60 * 60),
      httpOnly: true,
      sameSite: "lax",
      secure: req.secure || req.headers["x-forwarded-proto"] === "https",
    });

    const lang = req.cookies.lang;

    if (lang == undefined) {
      const lang_data = jwt.sign({ lang: "en" }, process.env.TOKEN);
      res.cookie("lang", lang_data, {
        path: "/",
        maxAge: 365 * 24 * 60 * 60 * 1000,
      });
    }

    req.flash("success", `${data[0].name}, Welcome back!!`);
    return res.redirect("/index");
  } catch (error) {
    console.log(error);
  }
});

// customer register render router
router.get("/register", async (req, res) => {
  const isCustomerSignupEnabled = process.env.enable_customer_signup !== undefined
    ? String(process.env.enable_customer_signup).trim().toLowerCase() === "true"
    : true;
  if (!isCustomerSignupEnabled) {
    return res.redirect("/");
  }

  const isStoreSignupEnabled = process.env.enable_store_signup !== undefined
    ? String(process.env.enable_store_signup).trim().toLowerCase() === "true"
    : true;
  const data = await DataFind(
    "SELECT type , customer_selection FROM tbl_master_shop",
  );
  const masterstore = await DataFind(
    "SELECT * FROM tbl_master_shop where id=1",
  );

  const customerTypes = await DataFind(
    "SELECT * FROM tbl_customer_type WHERE status = 1 ORDER BY id ASC",
  );

  let communicationPreferences = [];
  try {
    communicationPreferences = await DataFind(
      "SELECT id, code, name, description FROM tbl_communication_preferences WHERE status = 1 ORDER BY sort_order ASC, id ASC"
    );
  } catch (err) {
    console.warn("Communication preferences fetch warning:", err.message);
  }

  const Country_name = countryCodes.customList("countryCode", "{countryCode}");
  const nameCode = Object.values(Country_name);

  const myCountryCodesObject = countryCodes.customList(
    "countryCode",
    "+{countryCallingCode}",
  );
  const CountryCode = Object.values(myCountryCodesObject);

  const activeStoresRaw = await DataFind(
    "SELECT id, name, city, state, zipcode, service_zipcodes FROM tbl_store WHERE status = 1 AND (delete_flage = 0 OR delete_flage IS NULL) ORDER BY id ASC",
  );

  const parseZipTokens = (rawZips, fallbackZip) => {
    const src = (rawZips !== undefined && rawZips !== null && String(rawZips).trim() !== "")
      ? String(rawZips)
      : String(fallbackZip || "");
    const seen = new Set();
    const list = [];
    src.split(/[,;\n]+/).forEach((part) => {
      const clean = part.trim();
      if (clean && !seen.has(clean.toLowerCase())) {
        seen.add(clean.toLowerCase());
        list.push(clean);
      }
    });
    return list;
  };

  const serviceZipEntries = [];
  const seenStoreZipPairs = new Set();
  const enrichedStores = (activeStoresRaw || []).map((st) => {
    const zipList = parseZipTokens(st.service_zipcodes, st.zipcode);
    zipList.forEach((z) => {
      const pairKey = `${st.id}::${z.toLowerCase()}`;
      if (!seenStoreZipPairs.has(pairKey)) {
        seenStoreZipPairs.add(pairKey);
        serviceZipEntries.push({
          zip: z,
          storeId: st.id,
          storeName: st.name || "",
          city: st.city || "",
          state: st.state || "",
        });
      }
    });
    return {
      ...st,
      service_zip_list: zipList,
    };
  });

  if (data[0].type == 1) {
    const storeList = enrichedStores;

    if (storeList.length == 0) {
      req.flash("error", "Currently, no stores are available.");
      return res.redirect(req.get("Referrer") || "/");
    }
    let multiy = "";
    if (data[0].customer_selection == 1) {
      multiy = true;
    } else {
      multiy = false;
    }

    res.render("register", {
      multiy: multiy,
      store: storeList,
      service_zip_entries: serviceZipEntries,
      data: masterstore[0],
      nameCode,
      CountryCode,
      customer_types: customerTypes,
      communication_preferences: communicationPreferences,
      enable_store_signup: isStoreSignupEnabled,
    });
  } else {
    res.render("register", {
      multiy: false,
      store: [],
      service_zip_entries: serviceZipEntries,
      data: masterstore[0],
      nameCode,
      CountryCode,
      customer_types: customerTypes,
      communication_preferences: communicationPreferences,
      enable_store_signup: isStoreSignupEnabled,
    });
  }
});

// store register render router
router.get("/shopregister", async (req, res) => {
  const isStoreSignupEnabled = process.env.enable_store_signup !== undefined
    ? String(process.env.enable_store_signup).trim().toLowerCase() === "true"
    : true;
  if (!isStoreSignupEnabled) {
    return res.redirect("/");
  }

  const masterstore = await DataFind(
    "SELECT * FROM tbl_master_shop where id=1",
  );
  const Country_name = countryCodes.customList("countryCode", "{countryCode}");
  const nameCode = Object.values(Country_name);

  const myCountryCodesObject = countryCodes.customList(
    "countryCode",
    "+{countryCallingCode}",
  );
  const CountryCode = Object.values(myCountryCodesObject);
  res.render("shop_self_register", {
    data: masterstore[0],
    nameCode,
    CountryCode,
  });
});

// customer register post router
router.post("/register", async (req, res) => {
  const wantsJson = Boolean(
    req.xhr ||
    (req.headers.accept && String(req.headers.accept).toLowerCase().includes("application/json"))
  );
  const isCustomerSignupEnabled = process.env.enable_customer_signup !== undefined
    ? String(process.env.enable_customer_signup).trim().toLowerCase() === "true"
    : true;
  if (!isCustomerSignupEnabled) {
    if (wantsJson) {
      return res.status(403).json({
        success: false,
        message: "Customer signup is currently disabled.",
      });
    }
    req.flash("error", "Customer signup is currently disabled.");
    return res.redirect("/");
  }
  const respondError = (statusCode, msg) => {
    if (wantsJson) {
      return res.status(statusCode).json({ success: false, message: msg });
    }
    req.flash("error", msg);
    return res.redirect("/register");
  };

  try {
    const {
      first_name,
      last_name,
      name,
      dob,
      number,
      email,
      customer_type,
      taxnumber,
      address,
      city,
      state,
      zipcode,
      store,
    } = req.body;

    let fName = (first_name || '').trim();
    let lName = (last_name || '').trim();
    if (!fName && !lName && name) {
      const raw = name.trim();
      if (raw.includes(',')) {
        const parts = raw.split(',');
        lName = parts[0].trim();
        fName = parts.slice(1).join(',').trim();
      } else {
        const parts = raw.split(/\s+/);
        fName = parts[0] || '';
        lName = parts.slice(1).join(' ') || '';
      }
    }
    let combinedName = (lName && fName) ? `${lName}, ${fName}` : (lName || fName || (name ? name.trim() : ''));

    const safeFirstName = fName.replace(/'/g, "\\'");
    const safeLastName = lName.replace(/'/g, "\\'");
    const safeName = combinedName.replace(/'/g, "\\'");
    const cleanDob = (dob && String(dob).trim() !== '') ? String(dob).trim().replace(/'/g, "\\'") : null;
    const safeDobSQL = cleanDob ? `'${cleanDob}'` : 'NULL';
    const rawNumber = (number || '').trim();
    if (!rawNumber) {
      return respondError(400, "Phone Number is required.");
    }

    const safeNumber = rawNumber.replace(/'/g, "\\'");
    const safeEmail = (email || '').trim().replace(/'/g, "\\'");
    const safeAddress = (address || '').trim().replace(/'/g, "\\'");
    const safeCity = (city || '').trim().replace(/'/g, "\\'");
    const safeState = (state || '').trim().replace(/'/g, "\\'");
    const safeZipcode = (zipcode || req.body.zip_code || '').trim().replace(/'/g, "\\'");
    const safeTaxNumber = (taxnumber || '').trim().replace(/'/g, "\\'");
    // Preferences and store assignment are left blank on self-signup when omitted
    // so admin / store staff can configure them during approval.
    const safeCustomerType = (customer_type !== undefined && customer_type !== null && String(customer_type).trim() !== '')
      ? String(customer_type).trim().replace(/'/g, "\\'")
      : '';

    let commPrefId = null;
    const rawCommPref = (req.body.communication_preference !== undefined && req.body.communication_preference !== null)
      ? String(req.body.communication_preference).trim()
      : '';
    if (rawCommPref) {
      const cleanPref = rawCommPref.replace(/'/g, "\\'");
      const prefRows = await DataFind(
        `SELECT id FROM tbl_communication_preferences WHERE (id = '${cleanPref}' OR LOWER(code) = LOWER('${cleanPref}') OR LOWER(name) = LOWER('${cleanPref}')) AND status = 1 LIMIT 1`
      );
      if (prefRows && prefRows.length > 0) {
        commPrefId = prefRows[0].id;
      }
    }
    const safeCommPrefSQL = commPrefId ? `${commPrefId}` : 'NULL';
    const safeSmsOptIn = (String(req.body.sms_opt_in) === '1' || req.body.sms_opt_in === true || req.body.sms_opt_in === 'on') ? 1 : 0;

    const existingPhone = await findActiveCustomerByPhone(rawNumber);
    if (existingPhone) {
      return respondError(409, "This mobile number is already registered.");
    }

    const adminPhoneConflict = await findActiveAdminPhoneOrUsernameConflict(rawNumber);
    if (adminPhoneConflict) {
      return respondError(409, "This mobile number is already registered.");
    }

    // Customer self-signups always start as Pending (approved = 0) with blank credentials;
    // admin or store staff approves the customer, sets preferences, and creates username & password.
    const approved = 0;
    const safeUsername = "";
    const hashpass = "";

    let customerId = await DataFind(
      `SELECT * FROM tbl_roll WHERE rollType='customer'`,
    );

    let resolvedStoreId = (store !== undefined && store !== null) ? String(store).trim().replace(/'/g, "\\'") : "";
    if (!resolvedStoreId) {
      // In single-store mode, attach the default store automatically; in multi-store mode keep unassigned for approval
      const shopCfg = await DataFind("SELECT type, fromStore FROM tbl_master_shop WHERE id = 1 LIMIT 1");
      if (shopCfg && shopCfg.length > 0 && String(shopCfg[0].type) !== "1" && shopCfg[0].fromStore) {
        resolvedStoreId = String(shopCfg[0].fromStore).trim().replace(/'/g, "\\'");
      }
    }

    const customerInsert = await DataInsert(
      `tbl_customer`,
      `name,first_name,last_name,dob,number,email,address,city,state,zipcode,customer_type,communication_preference_id,sms_opt_in,taxnumber,username,password,main_roll_id,approved,store_ID`,
      `'${safeName}','${safeFirstName}','${safeLastName}',${safeDobSQL},'${safeNumber}','${safeEmail}','${safeAddress}','${safeCity}','${safeState}','${safeZipcode}','${safeCustomerType}',${safeCommPrefSQL},${safeSmsOptIn},'${safeTaxNumber}','${safeUsername}','${hashpass}','${customerId[0].id}',${approved},'${resolvedStoreId}'`,
      req.hostname,
      req.protocol,
    );

    if (customerInsert == -1) {
      return respondError(500, "Registration failed, please check your input and try again.");
    }

    const successMsg =
      "Your registration has been submitted! An administrator will approve your account and activate your login credentials.";

    if (wantsJson) {
      return res.status(200).json({
        success: true,
        message: successMsg,
        customerName: combinedName,
        phone: rawNumber,
      });
    }

    req.flash("success", successMsg);
    return res.redirect("/register");
  } catch (error) {
    console.log(error);
    return respondError(500, "An error occurred during registration. Please try again.");
  }
});

// store register post router
router.post("/shopregister", upload.single("logo"), async (req, res) => {
  try {
    const isStoreSignupEnabled = process.env.enable_store_signup !== undefined
      ? String(process.env.enable_store_signup).trim().toLowerCase() === "true"
      : true;
    if (!isStoreSignupEnabled) {
      return res.redirect("/");
    }

    const {
      name,
      number,
      store_email,
      state,
      city,
      username,
      password,
      commission,
      taxpercent,
      country,
      district,
      zip_code,
      address,
      contact_first_name,
      contact_last_name,
      contact_phone,
      contact_email,
    } = req.body;
    const checkname = await DataFind(
      "SELECT * FROM tbl_store WHERE name='" + name + "'",
    );
    if (checkname.length > 0) {
      req.flash("error", "This Store Name Alredy Register!!!!");
      return res.redirect(req.get("Referrer") || "/");
    }

    const checknumber = await DataFind(
      "SELECT * FROM tbl_store WHERE mobile_number='" + number + "'",
    );
    if (checknumber.length > 0) {
      req.flash("error", "This Number Alredy Register!!!!");
      return res.redirect(req.get("Referrer") || "/");
    }

    const checkstore_email = await DataFind(
      "SELECT * FROM tbl_store WHERE store_email='" + store_email + "'",
    );
    if (checkstore_email.length > 0) {
      req.flash("error", "This Email Alredy Register!!!!");
      return res.redirect(req.get("Referrer") || "/");
    }

    var logo = req.file ? req.file.filename : "";
    const autoApproval = await DataFind(
      "SELECT store_autoapprove,storeroll FROM tbl_master_shop where id=1",
    );
    const isAutoApproved =
      autoApproval.length > 0 && autoApproval[0].store_autoapprove == 1;
    const approvedStatus = isAutoApproved ? 1 : 0;

    let targetRoll = null;
    if (autoApproval.length > 0 && autoApproval[0].storeroll) {
      const customRoll = await DataFind(
        `SELECT * FROM tbl_roll WHERE id = '${autoApproval[0].storeroll}' AND delet_flage = 0`,
      );
      if (customRoll.length > 0 && customRoll[0].rollType === "store") {
        targetRoll = customRoll[0];
      }
    }
    if (!targetRoll) {
      const defaultStoreRoll = await DataFind(
        `SELECT * FROM tbl_roll WHERE rollType = 'store' AND delet_flage = 0 ORDER BY id ASC LIMIT 1`,
      );
      if (defaultStoreRoll.length > 0) {
        targetRoll = defaultStoreRoll[0];
      }
    }
    const targetRollId = targetRoll ? targetRoll.id : 13;

    const salt = bcrypt.genSaltSync(10);
    const hashpass = bcrypt.hashSync(password, salt);

    const admindata = await DataInsert(
      `tbl_admin`,
      `name,number,email,username,password,store_ID,roll_id,approved,is_staff`,
      `'${name}','${number}','${store_email}','${username}','${hashpass}','',0,${approvedStatus},'0'`,
      req.hostname,
      req.protocol,
    );

    if (admindata == -1) {
      req.flash(
        "error",
        "Failed to create shop admin, please check input and try again",
      );
      return res.redirect("back");
    }

    var newid = admindata.insertId;

    const safeContactFName = (contact_first_name || "").trim().replace(/'/g, "\\'");
    const safeContactLName = (contact_last_name || "").trim().replace(/'/g, "\\'");
    const safeContactPhone = (contact_phone || "").trim().replace(/'/g, "\\'");
    const safeContactEmail = (contact_email || "").trim().replace(/'/g, "\\'");
    const safeStoreCountry = ((country || "").trim() || "United State").slice(0, 45).replace(/'/g, "\\'");
    const safeSelfServiceZips = String(req.body.service_zipcodes || zip_code || "").trim().replace(/'/g, "\\'");

    const storedata = await DataInsert(
      `tbl_store`,
      `name,logo,mobile_number,username,password,shop_commission,tax_percent,country,state,city,district,zipcode,service_zipcodes,store_email,address,admin_id,status,roll_id,contact_first_name,contact_last_name,contact_phone,contact_email`,
      `'${name}','${logo}','${number}','${username}','${hashpass}',0,0,'${safeStoreCountry}','${state || " "}','${city || " "}','${district || " "}','${zip_code || " "}','${safeSelfServiceZips}','${store_email}','${address || " "}',${newid},${approvedStatus},${targetRollId},'${safeContactFName}','${safeContactLName}','${safeContactPhone}','${safeContactEmail}'`,
      req.hostname,
      req.protocol,
    );

    if (storedata == -1) {
      req.flash(
        "error",
        "Failed to create store record, please check input and try again",
      );
      return res.redirect("back");
    }

    // Create staff_roll record for complete store management permissions
    const customersPerm = targetRoll?.customers || "read,write,edit,delete";
    const ordersPerm = targetRoll?.orders || "read,write,edit,delete";
    const expensePerm = targetRoll?.expense || "read,write,edit,delete";
    const servicePerm = targetRoll?.service || "read,write,edit,delete";
    const reportsPerm = targetRoll?.reports || "read";
    const toolsPerm = targetRoll?.tools || "read";
    const mailPerm = targetRoll?.mail || "read,edit";
    const masterPerm = targetRoll?.master || "read,edit";
    const smsPerm = targetRoll?.sms || "read,write,edit,delete";
    const staffPerm = targetRoll?.staff || "read,write,edit,delete";
    const posPerm = targetRoll?.pos || "read,write,edit";
    const accountPerm = targetRoll?.account || "read,write,edit,delete";
    const couponPerm = "read,write,edit,delete";
    const customerCredentialsPerm = targetRoll?.customer_credentials || "edit";
    const pickupReqPerm = targetRoll?.pickup_requests || "read,edit";
    const deliveryReqPerm = targetRoll?.delivery_requests || "read,edit";
    const pickupSettingsPerm = targetRoll?.pickup_settings || "read,write,edit,delete";
    const deliverySettingsPerm = targetRoll?.delivery_settings || "read,write,edit,delete";
    const deliveryMenPerm = targetRoll?.delivery_men || "read,write,edit,delete";
    const racksPerm = targetRoll?.racks || "read,write,edit,delete";
    const routeCalPerm = targetRoll?.route_calendar || "read,edit";
    const posOverridePerm = targetRoll?.pos_price_discount_override || "edit";
    const orderPayPerm = targetRoll?.order_payment_collect || "write";
    const finReportsPerm = targetRoll?.financial_reports || "read";

    const staffRollInsert = await DataInsert(
      `tbl_staff_roll`,
      `customers, orders, expense, service, reports, tools, mail, master, sms, staff, pos, rollaccess, account, coupon, branch_n_store, master_setting, Pay_Out, customer_credentials, pickup_requests, delivery_requests, pickup_settings, delivery_settings, delivery_men, racks, route_calendar, pos_price_discount_override, order_payment_collect, financial_reports, main_roll_id, staff_id, is_staff`,
      `'${customersPerm}', '${ordersPerm}', '${expensePerm}', '${servicePerm}', '${reportsPerm}', '${toolsPerm}', '${mailPerm}', '${masterPerm}', '${smsPerm}', '${staffPerm}', '${posPerm}', '', '${accountPerm}', '${couponPerm}', '', '', '', '${customerCredentialsPerm}', '${pickupReqPerm}', '${deliveryReqPerm}', '${pickupSettingsPerm}', '${deliverySettingsPerm}', '${deliveryMenPerm}', '${racksPerm}', '${routeCalPerm}', '${posOverridePerm}', '${orderPayPerm}', '${finReportsPerm}', '${targetRollId}', '${newid}', '0'`,
      req.hostname,
      req.protocol,
    );

    const staffRollId =
      staffRollInsert && staffRollInsert != -1
        ? staffRollInsert.insertId
        : targetRollId;

    await DataUpdate(
      "tbl_admin",
      `store_ID=${storedata.insertId}, roll_id=${staffRollId}, approved=${approvedStatus}`,
      `id=${newid}`,
      req.hostname,
      req.protocol,
    );

    // Automatically copy active Default Service Items, Default Job Maps, and Default Add-ons to the new store
    const newRegisteredStoreId = Number(storedata.insertId);
    try {
      await copyDefaultServicesToStore(newRegisteredStoreId);
    } catch (copyErr) {
      console.error("[POST /shopregister] copyDefaultServicesToStore warning:", copyErr.message);
    }
    try {
      await copyDefaultJobTypesToStore(newRegisteredStoreId);
    } catch (copyErr) {
      console.error("[POST /shopregister] copyDefaultJobTypesToStore warning:", copyErr.message);
    }
    try {
      await copyDefaultAddonsToStore(newRegisteredStoreId);
    } catch (copyErr) {
      console.error("[POST /shopregister] copyDefaultAddonsToStore warning:", copyErr.message);
    }

    if (isAutoApproved) {
      req.flash(
        "success",
        "Store registration successful! You can now sign in with your credentials.",
      );
    } else {
      req.flash(
        "success",
        "Your store registration has been received and will be sent to the administration for approval!",
      );
    }
    res.redirect("/");
  } catch (error) {
    console.log(error);
    req.flash(
      "error",
      "An error occurred during registration. Please try again.",
    );
    res.redirect("back");
  }
});

function enrichRecentOrders(orders, accessdata, isMaster = false) {
  // Permanent order records: orders can never be deleted
  const canDelete = false;
  const canEdit = isMaster || Boolean(
    accessdata &&
    accessdata.roll &&
    accessdata.roll.orders &&
    accessdata.roll.orders.includes("edit")
  );
  const canCollectPayment = isMaster || Boolean(
    accessdata &&
    accessdata.roll &&
    accessdata.roll.order_payment_collect &&
    accessdata.roll.order_payment_collect.includes("write")
  );

  return (orders || [])
    .filter((order) => ![6, 9].includes(Number(order.order_status)))
    .map((order) => {
    const oDate = order.order_date ? new Date(order.order_date) : null;
    let formattedOrderDate = "";
    if (oDate && !isNaN(oDate.getTime())) {
      const oDay = (oDate.getDate() < 10 ? "0" : "") + oDate.getDate();
      const oMonth = (oDate.getMonth() + 1 < 10 ? "0" : "") + (oDate.getMonth() + 1);
      const oYear = oDate.getFullYear();
      formattedOrderDate = `${oYear}-${oMonth}-${oDay}`;
    }

    const dDate = order.delivery_date ? new Date(order.delivery_date) : null;
    let formattedDeliveryDate = "";
    if (dDate && !isNaN(dDate.getTime())) {
      const dDay = (dDate.getDate() < 10 ? "0" : "") + dDate.getDate();
      const dMonth = (dDate.getMonth() + 1 < 10 ? "0" : "") + (dDate.getMonth() + 1);
      const dYear = dDate.getFullYear();
      formattedDeliveryDate = `${dYear}-${dMonth}-${dDay}`;
    }

    const pDate = order.pickup_date ? new Date(order.pickup_date) : null;
    let formattedPickupDate = "";
    if (pDate && !isNaN(pDate.getTime())) {
      const pDay = (pDate.getDate() < 10 ? "0" : "") + pDate.getDate();
      const pMonth = (pDate.getMonth() + 1 < 10 ? "0" : "") + (pDate.getMonth() + 1);
      const pYear = pDate.getFullYear();
      formattedPickupDate = `${pYear}-${pMonth}-${pDay}`;
    }

    const rDate = order.ready_date ? new Date(order.ready_date) : (order.delivery_date ? new Date(order.delivery_date) : null);
    let formattedReadyDate = "";
    if (rDate && !isNaN(rDate.getTime())) {
      const rDay = (rDate.getDate() < 10 ? "0" : "") + rDate.getDate();
      const rMonth = (rDate.getMonth() + 1 < 10 ? "0" : "") + (rDate.getMonth() + 1);
      const rYear = rDate.getFullYear();
      formattedReadyDate = `${rYear}-${rMonth}-${rDay}`;
    }

    const isZeroItemOrder = !order.service_list || order.service_list === '' || order.service_list === '0' || order.service_list === 'null';

    let statusClass = "status-processing";
    if (order.order_status == 1) statusClass = "status-pending";
    else if (order.order_status == 2) statusClass = "status-processing";
    else if (order.order_status == 3) statusClass = "status-ready";
    else if (order.order_status == 4) statusClass = "status-delivered";
    else if (order.order_status == 5) statusClass = "status-returned";
    else if (order.order_status == 6) statusClass = "status-cancelled";
    else if (order.order_status == 8) statusClass = "status-draft";
    else if (order.order_status == 9) statusClass = "status-submitted";
    else if (order.order_status == 10) statusClass = "status-accepted";

    const gross = parseFloat(order.gross_total || 0);
    const paid = parseFloat(order.paid_amount || 0);
    const balance = (order.balance_amount !== undefined && order.balance_amount !== null)
      ? parseFloat(order.balance_amount)
      : Math.max(0, gross - paid);

    return {
      ...order,
      customer_name: order.customer || order.customer_name || 'Unknown Customer',
      customer_number: order.customer_number || '',
      storeName: order.store || order.storeName || '',
      orderStatusName: order.status || order.orderStatusName || 'Pending',
      formattedOrderDate,
      formattedDeliveryDate,
      formattedPickupDate,
      formattedReadyDate,
      isZeroItemOrder,
      order_type: order.order_type || 'Counter • Counter',
      statusClass,
      balance_amount: balance,
      canDelete,
      canEdit,
      canCollectPayment,
      isMaster,
    };

  });
}

// home page
router.get("/index", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;

    const accessdata = await access(req.user);

    if (Number(loginas) === 0) {
      const { customer, store: customerStore } = await resolveCustomerStoreContext(id, store);
      if (!customer) {
        req.flash("error", "Customer profile not found.");
        return res.redirect("/");
      }

      const effectiveStoreId = customerStore ? customerStore.id : (store || 1);
      const readySchedule = await getEffectiveReadySchedule(effectiveStoreId);
      const { orders: customerOrders, stats } = await loadCustomerOrdersEnriched(
        customer.id,
        customerStore ? customerStore.name : "Main Store"
      );

      const now = new Date();
      let defaultDateObj = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 10, 0, 0);
      let defaultPickupTime = "10:00";
      if (now.getHours() >= 16) {
        defaultDateObj.setDate(defaultDateObj.getDate() + 1);
      } else if (now.getHours() >= 9) {
        const nextHour = now.getHours() + 1;
        defaultDateObj.setHours(nextHour, 0, 0, 0);
        defaultPickupTime = `${String(nextHour).padStart(2, "0")}:00`;
      }

      return res.render("customer_portal", {
        accessdata,
        customer,
        customerDisplayName: formatCustomerName(customer),
        defaultPickupAddress: formatCustomerProfileAddress(customer),
        customerStore: customerStore || {},
        readySchedule,
        customerOrders,
        activeOrders: customerOrders.filter((o) => o.isActive),
        stats,
        defaultPickupDate: extractLocalDateIso(defaultDateObj),
        defaultPickupTime,
        minPickupDate: extractLocalDateIso(now),
        language: req.language_data,
        language_name: req.language_name,
      });
    }

    // Dedicated Driver Portal Dashboard for logged-in Route Drivers
    if (accessdata && accessdata.isDriver && accessdata.driverProfile) {
      const driverDash = await loadDriverDashboardData(accessdata.driverProfile, accessdata);
      return res.render("driver_dashboard", {
        accessdata,
        driverProfile: accessdata.driverProfile,
        driverStore: driverDash.driverStore,
        availabilityMeta: driverDash.availabilityMeta,
        kpis: driverDash.kpis,
        assignedPickups: driverDash.assignedPickups,
        assignedDeliveries: driverDash.assignedDeliveries,
        recentNotifications: driverDash.recentNotifications,
        language: req.language_data,
        language_name: req.language_name,
      });
    }

    const rolldetail = await DataFind(`
      SELECT 
        sr.*, 
        r.roll_status, 
        r.rollType 
      FROM tbl_staff_roll sr
      JOIN tbl_roll r ON sr.main_roll_id = r.id
      WHERE sr.id = ${roll}
    `);

    if (!rolldetail || rolldetail.length === 0) {
      req.flash("error", "Staff role not found. Please contact administrator.");
      return res.redirect("/");
    }

    const adminData = await DataFind(
      `SELECT store_ID, is_staff FROM tbl_admin WHERE id = ${id}`,
    );
    const userStoreId =
      adminData.length > 0 &&
      adminData[0].store_ID &&
      String(adminData[0].store_ID).trim() !== "" &&
      String(adminData[0].store_ID).trim() !== "0"
        ? String(adminData[0].store_ID).trim()
        : store && String(store).trim() !== "" && String(store).trim() !== "0"
          ? String(store).trim()
          : null;

    const isStaff = adminData.length > 0 && adminData[0].is_staff != 0;
    const isStoreRole =
      rolldetail && rolldetail.length > 0 && rolldetail[0].rollType === "store";
    const isStoreScoped =
      Boolean(userStoreId) && (isStaff || isStoreRole || Boolean(userStoreId));
    const activeStoreId = isStoreScoped ? userStoreId : null;

    let storeName = "";
    if (activeStoreId) {
      const sName = await DataFind(
        `SELECT name FROM tbl_store WHERE id = '${activeStoreId}'`,
      );
      if (sName.length > 0) storeName = sName[0].name;
    }

    if (isStaff) {
      const canAccessPos = Boolean(
        rolldetail[0]?.pos &&
        (rolldetail[0].pos.includes("read") || rolldetail[0].pos.includes("write"))
      );
      const canReadOrders = Boolean(rolldetail[0]?.orders && rolldetail[0].orders.includes("read"));
      const canReadReports = Boolean(rolldetail[0]?.reports && rolldetail[0].reports.includes("read"));
      const canReadFinancialReports = Boolean(rolldetail[0]?.financial_reports && rolldetail[0].financial_reports.includes("read"));
      const canViewAllStaffRecords = Boolean(
        accessdata.logas === 'master' ||
        (rolldetail[0]?.all_staff_records && rolldetail[0].all_staff_records.includes("read"))
      );

      const staffOrderFilter = canViewAllStaffRecords
        ? `store_id = '${userStoreId}'`
        : `store_id = '${userStoreId}' AND (created_by = '1,${id}' OR created_by = '${id}')`;

      const staffStats = await DataFind(`
        SELECT 
          COALESCE(SUM(CASE WHEN order_status NOT IN ('6', '9') THEN gross_total ELSE 0 END), 0) AS staff_sales,
          COUNT(CASE WHEN order_status NOT IN ('6', '9') THEN id ELSE NULL END) AS staff_orders
        FROM tbl_order
        WHERE ${staffOrderFilter}
      `);

      const recentOrderFilter = canViewAllStaffRecords
        ? `tbl_order.store_id = '${userStoreId}'`
        : `tbl_order.store_id = '${userStoreId}' AND (tbl_order.created_by = '1,${id}' OR tbl_order.created_by = '${id}' OR tbl_order.created_by LIKE '0,%')`;

      const rawRecentOrder = await DataFind(`
        SELECT 
          tbl_order.order_id, 
          tbl_order.id, 
          tbl_order.order_date, 
          tbl_order.delivery_date, 
          tbl_order.pickup_date, 
          tbl_order.order_type, 
          tbl_order.gross_total, 
          tbl_order.paid_amount, 
          tbl_order.balance_amount, 
          tbl_order.store_id, 
          tbl_order.order_status, 
          COALESCE(tbl_customer.name, 'Unknown Customer') as customer, 
          COALESCE(tbl_customer.number, '') as customer_number, 
          COALESCE(tbl_orderstatus.status, 'Pending') as status, 
          COALESCE(tbl_store.name, '') as store
        FROM tbl_order
        LEFT JOIN tbl_customer ON tbl_order.customer_id = tbl_customer.id  
        LEFT JOIN tbl_orderstatus ON tbl_order.order_status = tbl_orderstatus.id 
        LEFT JOIN tbl_store ON tbl_order.store_id = tbl_store.id 
        WHERE ${recentOrderFilter}
          AND tbl_order.order_status NOT IN ('6', '9')
        ORDER BY tbl_order.id DESC, tbl_order.order_id DESC 
        LIMIT 10
      `);

      const recentOrder = enrichRecentOrders(rawRecentOrder, accessdata, false);

      return res.render("staff_dashboard", {
        accessdata,
        data: {
          totalorder: staffStats[0]?.staff_orders || 0,
          tottalsales: staffStats[0]?.staff_sales || 0,
        },
        recentOrder: recentOrder || [],
        roll: rolldetail[0],
        language: req.language_data,
        language_name: req.language_name,
        storeName,
        isStaff: true,
        canAccessPos,
        canReadOrders,
        canReadReports,
        canReadFinancialReports,
        canViewAllStaffRecords
      });
    }

    if (isStoreScoped && activeStoreId) {
      // Store view: strictly scoped to assigned store (both store user and staff)
      const storeStats = await DataFind(`
        SELECT 
          (SELECT COALESCE(SUM(gross_total), 0) FROM tbl_order WHERE store_id = '${activeStoreId}' AND order_status NOT IN ('6', '9')) AS tottalsales,
          (SELECT COUNT(*) FROM tbl_order WHERE store_id = '${activeStoreId}' AND order_status NOT IN ('6', '9')) AS totalorder,
          (SELECT COUNT(*) FROM tbl_services WHERE store_ID = '${activeStoreId}') AS totalservices,
          (SELECT COUNT(*) FROM tbl_customer WHERE store_ID = '${activeStoreId}' AND approved = '1' AND delet_flage != '1' AND name != 'Walk in Customer') AS totalcustomer
      `);

      const rawRecentOrder = await DataFind(`
        SELECT 
          tbl_order.order_id, 
          tbl_order.id, 
          tbl_order.order_date, 
          tbl_order.delivery_date, 
          tbl_order.pickup_date, 
          tbl_order.order_type, 
          tbl_order.gross_total, 
          tbl_order.paid_amount, 
          tbl_order.balance_amount, 
          tbl_order.store_id, 
          tbl_order.order_status, 
          COALESCE(tbl_customer.name, 'Unknown Customer') as customer, 
          COALESCE(tbl_customer.number, '') as customer_number, 
          COALESCE(tbl_orderstatus.status, 'Pending') as status, 
          COALESCE(tbl_store.name, '') as store
        FROM tbl_order
        LEFT JOIN tbl_customer ON tbl_order.customer_id = tbl_customer.id  
        LEFT JOIN tbl_orderstatus ON tbl_order.order_status = tbl_orderstatus.id 
        LEFT JOIN tbl_store ON tbl_order.store_id = tbl_store.id 
        WHERE tbl_order.store_id = '${activeStoreId}'
          AND tbl_order.order_status NOT IN ('6', '9')
        ORDER BY tbl_order.id DESC, tbl_order.order_id DESC 
        LIMIT 10
      `);

      const recentOrder = enrichRecentOrders(rawRecentOrder, accessdata, false);

      const chartOrders = await DataFind(`
        SELECT 
          YEAR(order_date) AS year,
          MONTH(order_date) AS month,
          COUNT(id) AS total_orders,
          COALESCE(SUM(gross_total), 0) AS total_sales
        FROM tbl_order 
        WHERE store_id = '${activeStoreId}' AND YEAR(order_date) = YEAR(CURDATE()) AND order_status NOT IN ('6', '9')
        GROUP BY YEAR(order_date), MONTH(order_date)
        ORDER BY month ASC
      `);

      let orderfunction = await groupOrdersByYearAndMonth(chartOrders);
      let countorder = orderfunction.totorder;
      let countsales = orderfunction.totsales;

      return res.render("index", {
        accessdata,
        data: storeStats[0] || {
          tottalsales: 0,
          totalorder: 0,
          totalservices: 0,
          totalcustomer: 0,
        },
        recentOrder,
        roll: rolldetail[0],
        language: req.language_data,
        language_name: req.language_name,
        countorder,
        countsales,
        isStoreScoped: true,
        isStaff,
        staffStoreId: activeStoreId,
        staffStoreName: storeName,
        storeName,
        storeStatsList: [],
        storeList: [],
      });
    } else {
      // Super Admin view: overall totals across all stores + per-store stats + top 10 orders across all stores with store name
      const overallStats = await DataFind(`
        SELECT 
          (SELECT COALESCE(SUM(gross_total), 0) FROM tbl_order WHERE order_status NOT IN ('6', '9')) AS tottalsales,
          (SELECT COUNT(*) FROM tbl_order WHERE order_status NOT IN ('6', '9')) AS totalorder,
          (SELECT COUNT(*) FROM tbl_services) AS totalservices,
          (SELECT COUNT(*) FROM tbl_customer WHERE delet_flage != '1' AND approved = '1' AND name != 'Walk in Customer') AS totalcustomer
      `);

      const storeList = await DataFind(
        "SELECT id, name FROM tbl_store WHERE status = 1 AND delete_flage = 0 ORDER BY id ASC",
      );

      const storeStatsList = await DataFind(`
        SELECT 
          s.id AS store_id,
          s.name AS store_name,
          COALESCE(SUM(CASE WHEN o.order_status NOT IN ('6', '9') THEN o.gross_total ELSE 0 END), 0) AS tottalsales,
          COUNT(DISTINCT CASE WHEN o.order_status NOT IN ('6', '9') THEN o.id ELSE NULL END) AS totalorder,
          (SELECT COUNT(*) FROM tbl_services WHERE store_ID = s.id) AS totalservices,
          (SELECT COUNT(*) FROM tbl_customer WHERE store_ID = s.id AND delet_flage != '1' AND approved = '1' AND name != 'Walk in Customer') AS totalcustomer
        FROM tbl_store s
        LEFT JOIN tbl_order o ON s.id = o.store_id
        WHERE s.status = 1 AND s.delete_flage = 0
        GROUP BY s.id, s.name
        ORDER BY s.id ASC
      `);

      const rawRecentOrder = await DataFind(`
        SELECT 
          tbl_order.order_id, 
          tbl_order.id, 
          tbl_order.order_date, 
          tbl_order.delivery_date, 
          tbl_order.pickup_date, 
          tbl_order.order_type, 
          tbl_order.gross_total, 
          tbl_order.paid_amount, 
          tbl_order.balance_amount, 
          tbl_order.store_id, 
          tbl_order.order_status, 
          COALESCE(tbl_customer.name, 'Unknown Customer') as customer, 
          COALESCE(tbl_customer.number, '') as customer_number, 
          COALESCE(tbl_orderstatus.status, 'Pending') as status, 
          COALESCE(tbl_store.name, '') as store 
        FROM tbl_order 
        LEFT JOIN tbl_customer ON tbl_order.customer_id = tbl_customer.id 
        LEFT JOIN tbl_orderstatus ON tbl_order.order_status = tbl_orderstatus.id 
        LEFT JOIN tbl_store ON tbl_order.store_id = tbl_store.id 
        WHERE tbl_order.order_status NOT IN ('6', '9')
        ORDER BY tbl_order.id DESC, tbl_order.order_id DESC 
        LIMIT 10
      `);

      const recentOrder = enrichRecentOrders(rawRecentOrder, accessdata, true);

      const chartOrders = await DataFind(`
        SELECT 
          YEAR(order_date) AS year,
          MONTH(order_date) AS month,
          COUNT(id) AS total_orders,
          COALESCE(SUM(gross_total), 0) AS total_sales
        FROM tbl_order 
        WHERE YEAR(order_date) = YEAR(CURDATE()) AND order_status NOT IN ('6', '9')
        GROUP BY YEAR(order_date), MONTH(order_date)
        ORDER BY month ASC
      `);

      let orderfunction = await groupOrdersByYearAndMonth(chartOrders);
      let countorder = orderfunction.totorder;
      let countsales = orderfunction.totsales;

      return res.render("index", {
        accessdata,
        data: overallStats[0] || {
          tottalsales: 0,
          totalorder: 0,
          totalservices: 0,
          totalcustomer: 0,
        },
        recentOrder,
        roll: rolldetail[0],
        language: req.language_data,
        language_name: req.language_name,
        countorder,
        countsales,
        isStoreScoped: false,
        isStaff: false,
        staffStoreId: null,
        staffStoreName: "",
        storeName: "",
        storeStatsList,
        storeList,
      });
    }
  } catch (err) {
    console.error("Error in /index:", err);
    req.flash("error", "Internal Server Error");
    return res.redirect("/");
  }
});

router.get("/api/dashboard-stats", auth, async (req, res) => {
  try {
    const { id, roll, store } = req.user;
    const adminData = await DataFind(
      `SELECT store_ID, is_staff FROM tbl_admin WHERE id = ${id}`,
    );
    const userStoreId =
      adminData.length > 0 &&
      adminData[0].store_ID &&
      String(adminData[0].store_ID).trim() !== "" &&
      String(adminData[0].store_ID).trim() !== "0"
        ? String(adminData[0].store_ID).trim()
        : store && String(store).trim() !== "" && String(store).trim() !== "0"
          ? String(store).trim()
          : null;

    const isStaff = adminData.length > 0 && adminData[0].is_staff != 0;

    if (isStaff) {
      const canViewAllStaffRecords = Boolean(
        accessdata.logas === 'master' ||
        (accessdata.roll?.all_staff_records && accessdata.roll.all_staff_records.includes("read"))
      );
      const staffOrderFilter = canViewAllStaffRecords
        ? `store_id = '${userStoreId}'`
        : `store_id = '${userStoreId}' AND (created_by = '1,${id}' OR created_by = '${id}')`;

      const staffStats = await DataFind(`
        SELECT 
          COALESCE(SUM(CASE WHEN order_status NOT IN ('6', '9') THEN gross_total ELSE 0 END), 0) AS tottalsales,
          COUNT(CASE WHEN order_status NOT IN ('6', '9') THEN id ELSE NULL END) AS totalorder
        FROM tbl_order
        WHERE ${staffOrderFilter}
      `);

      return res.status(200).json({
        success: true,
        data: staffStats[0] || { tottalsales: 0, totalorder: 0 },
        isStaff: true,
        canViewAllStaffRecords
      });
    }

    let isStoreRole = false;
    if (roll) {
      const rolldetail = await DataFind(`
        SELECT r.rollType 
        FROM tbl_staff_roll sr
        JOIN tbl_roll r ON sr.main_roll_id = r.id
        WHERE sr.id = ${roll}
      `);
      if (rolldetail.length > 0 && rolldetail[0].rollType === "store") {
        isStoreRole = true;
      }
    }

    const isStoreScoped =
      Boolean(userStoreId) && (isStaff || isStoreRole || Boolean(userStoreId));
    let targetStore = req.query.store_id;

    if (isStoreScoped) {
      targetStore = userStoreId;
    }

    let statsQuery;
    if (targetStore && targetStore !== "0" && targetStore !== "all") {
      statsQuery = `
        SELECT 
          (SELECT COALESCE(SUM(gross_total), 0) FROM tbl_order WHERE store_id = '${targetStore}' AND order_status NOT IN ('6', '9')) AS tottalsales,
          (SELECT COUNT(*) FROM tbl_order WHERE store_id = '${targetStore}' AND order_status NOT IN ('6', '9')) AS totalorder,
          (SELECT COUNT(*) FROM tbl_services WHERE store_ID = '${targetStore}') AS totalservices,
          (SELECT COUNT(*) FROM tbl_customer WHERE (store_ID = '${targetStore}' OR reffstore = '${targetStore}') AND delet_flage != '1') AS totalcustomer
      `;
    } else {
      statsQuery = `
        SELECT 
          (SELECT COALESCE(SUM(gross_total), 0) FROM tbl_order WHERE order_status NOT IN ('6', '9')) AS tottalsales,
          (SELECT COUNT(*) FROM tbl_order WHERE order_status NOT IN ('6', '9')) AS totalorder,
          (SELECT COUNT(*) FROM tbl_services) AS totalservices,
          (SELECT COUNT(*) FROM tbl_customer WHERE delet_flage != '1') AS totalcustomer
      `;
    }

    const totalsele = await DataFind(statsQuery);
    const stats =
      totalsele && totalsele[0]
        ? totalsele[0]
        : { tottalsales: 0, totalorder: 0, totalservices: 0, totalcustomer: 0 };

    let storeStatsList = [];
    if (!isStoreScoped) {
      storeStatsList = await DataFind(`
        SELECT 
          s.id AS store_id,
          s.name AS store_name,
          COALESCE(SUM(CASE WHEN o.order_status NOT IN ('6', '9') THEN o.gross_total ELSE 0 END), 0) AS tottalsales,
          COUNT(DISTINCT CASE WHEN o.order_status NOT IN ('6', '9') THEN o.id ELSE NULL END) AS totalorder,
          (SELECT COUNT(*) FROM tbl_services WHERE store_ID = s.id) AS totalservices,
          (SELECT COUNT(*) FROM tbl_customer WHERE (store_ID = s.id OR reffstore = s.id) AND delet_flage != '1') AS totalcustomer
        FROM tbl_store s
        LEFT JOIN tbl_order o ON s.id = o.store_id
        WHERE s.status = 1 AND s.delete_flage = 0
        GROUP BY s.id, s.name
        ORDER BY s.id ASC
      `);
    }

    return res.json({
      success: true,
      isStoreScoped,
      isStaff,
      targetStore: targetStore || "all",
      data: {
        tottalsales: Number(stats.tottalsales || 0),
        totalorder: Number(stats.totalorder || 0),
        totalservices: Number(stats.totalservices || 0),
        totalcustomer: Number(stats.totalcustomer || 0),
      },
      storeStatsList,
    });
  } catch (err) {
    console.error("Error in /api/dashboard-stats:", err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

async function groupOrdersByYearAndMonth(orders) {
  if (!orders || orders.length === 0) {
    return { totorder: "", totsales: "" };
  }

  // If already aggregated by MySQL query (has month & total_orders/total_sales)
  if (orders[0].month !== undefined && (orders[0].total_orders !== undefined || orders[0].total_sales !== undefined)) {
    const currentYear = new Date().getFullYear();
    let totmonth = "";
    let totmonsales = "";
    orders.forEach((r) => {
      const tm = r.month;
      const to = r.total_orders || 0;
      const ts = Number(r.total_sales || 0).toFixed(0);
      totmonth += totmonth === "" ? `${tm}#${to}` : `@${tm}#${to}`;
      totmonsales += totmonsales === "" ? `${tm}#${ts}` : `@${tm}#${ts}`;
    });
    return {
      totorder: totmonth ? `${currentYear}&!${totmonth}` : "",
      totsales: totmonsales ? `${currentYear}&!${totmonsales}` : ""
    };
  }

  // Fallback for raw order rows
  const groupedOrders = [];
  let totorder = "",
    totsales = "";

  orders.forEach((order) => {
    const orderDate = new Date(order.order_date);
    const year = orderDate.getFullYear();
    const month = orderDate.getMonth() + 1;

    let yearGroup = groupedOrders.find((item) => item.year === year);
    if (!yearGroup) {
      yearGroup = { year: year, months: [] };
      groupedOrders.push(yearGroup);
    }

    let monthGroup = yearGroup.months.find((item) => item.month === month);
    if (!monthGroup) {
      monthGroup = { month: month, orders: [] };
      yearGroup.months.push(monthGroup);
    }

    monthGroup.orders.push(order);
  });

  groupedOrders.forEach((yearGroup) => {
    let totmonth = "",
      totmonsales = "";
    yearGroup.months.forEach((monthGroup) => {
      let tm = monthGroup.month,
        to = monthGroup.orders.length,
        gtotal = 0;
      monthGroup.totalOrders = to;

      totmonth += totmonth === "" ? `${tm}#${to}` : `@${tm}#${to}`;

      monthGroup.orders.forEach((gross) => {
        gtotal += parseFloat(gross.gross_total);
      });
      totmonsales +=
        totmonsales === ""
          ? `${tm}#${gtotal.toFixed(0)}`
          : `@${tm}#${gtotal.toFixed(0)}`;

      delete monthGroup.orders;
    });

    totorder +=
      totorder === ""
        ? yearGroup.year + "&!" + totmonth
        : "&&!" + yearGroup.year + "&!" + totmonth;
    totsales +=
      totsales === ""
        ? yearGroup.year + "&!" + totmonsales
        : "&&!" + yearGroup.year + "&!" + totmonsales;
  });

  return { totorder, totsales };
}

router.get("/profile", auth, async (req, res) => {
  try {
    const { id, roll, store, loginas } = req.user;
    const accessdata = await access(req.user);

    let customerProfile = null;
    let customerTypes = [];
    let communicationPreferences = [];
    let storeContact = { name: "", phone: "", email: "" };
    let driverProfile = null;
    let driverAvailabilityMeta = null;

    if (Number(loginas) === 0 || accessdata?.logas === "custmor") {
      const [custRows, cTypes, commPrefs] = await Promise.all([
        mySqlQury(
          `SELECT c.*,
                  DATE_FORMAT(c.dob, '%Y-%m-%d') AS dob_formatted_sql,
                  COALESCE(s.name, '') AS store_name,
                  COALESCE(s.mobile_number, '') AS store_phone,
                  COALESCE(s.store_email, '') AS store_email
           FROM tbl_customer c
           LEFT JOIN tbl_store s ON c.store_ID = s.id
           WHERE c.id = ?
           LIMIT 1`,
          [parseInt(id, 10) || 0],
        ),
        mySqlQury(
          "SELECT id, name, code, description FROM tbl_customer_type WHERE status = 1 ORDER BY id ASC",
        ),
        mySqlQury(
          "SELECT id, code, name, description FROM tbl_communication_preferences WHERE status = 1 ORDER BY sort_order ASC, id ASC",
        ),
      ]);

      if (custRows && custRows.length > 0) {
        const c = custRows[0];
        let dobFormatted = c.dob_formatted_sql ? String(c.dob_formatted_sql).trim() : "";
        if (!dobFormatted && c.dob) {
          if (c.dob instanceof Date && !isNaN(c.dob.getTime())) {
            dobFormatted = extractLocalDateIso(c.dob);
          } else {
            const rawDob = String(c.dob).trim();
            if (/^\d{4}-\d{2}-\d{2}/.test(rawDob)) {
              dobFormatted = rawDob.slice(0, 10);
            }
          }
        }
        customerProfile = {
          ...c,
          dob_formatted: dobFormatted,
          sms_opt_in: Number(c.sms_opt_in) === 1 ? 1 : 0,
        };
        storeContact = {
          name: String(c.store_name || "").trim(),
          phone: String(c.store_phone || "").trim(),
          email: String(c.store_email || "").trim(),
        };
      }

      if (!storeContact.phone && !storeContact.email) {
        const fallbackStoreRows = await mySqlQury(
          "SELECT name, mobile_number, store_email FROM tbl_store WHERE status = 1 AND delete_flage = 0 ORDER BY id ASC LIMIT 1",
        );
        if (fallbackStoreRows && fallbackStoreRows.length > 0) {
          const fs = fallbackStoreRows[0];
          storeContact = {
            name: storeContact.name || String(fs.name || "").trim(),
            phone: String(fs.mobile_number || "").trim(),
            email: String(fs.store_email || "").trim(),
          };
        }
      }

      customerTypes = cTypes || [];
      communicationPreferences = commPrefs || [];
    } else {
      // Load full Driver / Dispatcher profile if logged-in account is linked to tbl_delivery_men
      const adminIdNum = parseInt(id, 10) || 0;
      const linkedDriverId =
        accessdata && accessdata.driverProfile && accessdata.driverProfile.id
          ? Number(accessdata.driverProfile.id)
          : 0;

      let drvRows = [];
      if (linkedDriverId > 0) {
        drvRows = await mySqlQury(
          `SELECT d.*,
                  DATE_FORMAT(d.driving_license_expiry, '%Y-%m-%d') AS license_expiry_sql,
                  DATE_FORMAT(d.joining_date, '%Y-%m-%d') AS joining_date_sql,
                  COALESCE(s.name, '') AS store_name,
                  COALESCE(s.mobile_number, '') AS store_phone,
                  COALESCE(s.store_email, '') AS store_email
           FROM tbl_delivery_men d
           LEFT JOIN tbl_store s ON d.store_id = s.id
           WHERE d.id = ? AND d.delet_flage = 0
           LIMIT 1`,
          [linkedDriverId],
        );
      } else if (adminIdNum > 0) {
        drvRows = await mySqlQury(
          `SELECT d.*,
                  DATE_FORMAT(d.driving_license_expiry, '%Y-%m-%d') AS license_expiry_sql,
                  DATE_FORMAT(d.joining_date, '%Y-%m-%d') AS joining_date_sql,
                  COALESCE(s.name, '') AS store_name,
                  COALESCE(s.mobile_number, '') AS store_phone,
                  COALESCE(s.store_email, '') AS store_email
           FROM tbl_delivery_men d
           LEFT JOIN tbl_store s ON d.store_id = s.id
           WHERE d.admin_id = ? AND d.delet_flage = 0
           ORDER BY d.id DESC
           LIMIT 1`,
          [adminIdNum],
        );
      }

      if (drvRows && drvRows.length > 0) {
        const d = drvRows[0];
        const safeDriver = { ...d };
        delete safeDriver.password;

        const licenseExpiryIso = d.license_expiry_sql ? String(d.license_expiry_sql).trim() : "";
        const joiningDateIso = d.joining_date_sql ? String(d.joining_date_sql).trim() : "";
        let licenseStatus = "valid";
        if (licenseExpiryIso) {
          const todayIso = extractLocalDateIso(new Date());
          if (licenseExpiryIso < todayIso) {
            licenseStatus = "expired";
          } else {
            const expDt = new Date(licenseExpiryIso + "T00:00:00");
            const diffDays = Math.ceil((expDt.getTime() - Date.now()) / (1000 * 60 * 60 * 24));
            if (diffDays <= 30) licenseStatus = "expiring_soon";
          }
        }

        const serviceZipList = String(d.service_zipcodes || "")
          .split(/[\s,;]+/)
          .map((z) => z.trim())
          .filter(Boolean);

        driverProfile = {
          ...safeDriver,
          license_expiry_formatted: licenseExpiryIso,
          joining_date_formatted: joiningDateIso,
          license_status: licenseStatus,
          service_zip_list: serviceZipList,
          profile_photo_url: d.profile_photo ? `/uploads/${d.profile_photo}` : "",
          id_card_image_url: d.id_card_image ? `/uploads/${d.id_card_image}` : "",
          driving_license_image_url: d.driving_license_image ? `/uploads/${d.driving_license_image}` : "",
        };
        driverAvailabilityMeta = getAvailabilityMeta(d.availability_status);
        storeContact = {
          name: String(d.store_name || "").trim(),
          phone: String(d.store_phone || "").trim(),
          email: String(d.store_email || "").trim(),
        };
      }
    }

    return res.render("profile", {
      accessdata,
      customerProfile,
      customerTypes,
      communicationPreferences,
      storeContact,
      driverProfile,
      driverAvailabilityMeta,
      language: req.language_data,
      language_name: req.language_name,
    });
  } catch (error) {
    console.error("Error in GET /profile:", error);
    req.flash("error", "Unable to load profile details.");
    return res.redirect("/index");
  }
});

router.post("/updatecustompro", auth, upload.single("image"), async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "For demo purpose we disabled crud operations!!");
      return res.redirect("/profile");
    }

    const { id, loginas } = req.user;
    if (Number(loginas) !== 0) {
      req.flash("error", "You are not authorized to update a customer profile from this session.");
      return res.redirect("/profile");
    }

    const customerId = parseInt(id, 10) || 0;
    if (customerId <= 0) {
      req.flash("error", "Invalid customer session.");
      return res.redirect("/profile");
    }

    const existingRows = await mySqlQury(
      "SELECT * FROM tbl_customer WHERE id = ? LIMIT 1",
      [customerId],
    );
    if (!existingRows || existingRows.length === 0) {
      req.flash("error", "Customer profile not found.");
      return res.redirect("/profile");
    }
    const oldCust = existingRows[0];

    let fName = String(req.body.first_name || "").trim();
    let lName = String(req.body.last_name || "").trim();
    const fallbackName = String(req.body.name || "").trim();

    if (!fName && !lName && fallbackName) {
      if (fallbackName.includes(",")) {
        const parts = fallbackName.split(",");
        lName = parts[0].trim();
        fName = parts.slice(1).join(",").trim();
      } else {
        const parts = fallbackName.split(/\s+/);
        fName = parts[0] || "";
        lName = parts.slice(1).join(" ") || "";
      }
    }

    const cleanNumber = String(req.body.number || "").trim();
    const cleanEmail = String(req.body.email || "").trim();
    const cleanMemo = String(req.body.memo || "").trim();
    const rawDob = String(req.body.dob || "").trim();
    const cleanDob = /^\d{4}-\d{2}-\d{2}$/.test(rawDob) ? rawDob : null;

    if (!fName || !lName) {
      req.flash("error", "First Name and Last Name are required.");
      return res.redirect("/profile");
    }
    if (!cleanNumber) {
      req.flash("error", "Contact Number is required.");
      return res.redirect("/profile");
    }

    // Normalized active-only phone uniqueness check (duplicate emails are allowed)
    const existingPhone = await findActiveCustomerByPhone(cleanNumber, customerId);
    if (existingPhone) {
      req.flash("error", "This mobile number is already registered with another account.");
      return res.redirect("/profile");
    }

    const adminPhoneConflict = await findActiveAdminPhoneOrUsernameConflict(cleanNumber);
    if (adminPhoneConflict) {
      req.flash("error", "This mobile number is already registered with another account.");
      return res.redirect("/profile");
    }

    // Address, preferred service type, and communication preference are store-managed (read-only for customers).
    // Customers may toggle SMS order status notifications freely.
    const cleanSmsOptIn =
      String(req.body.sms_opt_in) === "1" ||
      req.body.sms_opt_in === true ||
      req.body.sms_opt_in === "on"
        ? 1
        : 0;

    const combinedName = `${lName}, ${fName}`.slice(0, 45);
    const finalImg =
      req.file && req.file.filename ? req.file.filename : oldCust.img || "";

    await mySqlQury(
      `UPDATE tbl_customer
       SET name = ?,
           first_name = ?,
           last_name = ?,
           dob = ?,
           number = ?,
           email = ?,
           sms_opt_in = ?,
           memo = ?,
           img = ?
       WHERE id = ?`,
      [
        combinedName,
        fName.slice(0, 150),
        lName.slice(0, 150),
        cleanDob,
        cleanNumber.slice(0, 45),
        cleanEmail.slice(0, 45),
        cleanSmsOptIn,
        cleanMemo,
        finalImg,
        customerId,
      ],
    );

    req.flash("success", "Profile Details Updated Successfully!");
    return res.redirect("/profile");
  } catch (error) {
    console.error("Error in POST /updatecustompro:", error);
    req.flash("error", "An error occurred while updating profile.");
    return res.redirect("/profile");
  }
});

router.post("/updatecustompro/password", auth, async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "For demo purpose we disabled crud operations!!");
      return res.redirect("/profile");
    }

    const { id, loginas } = req.user;
    if (Number(loginas) !== 0) {
      req.flash("error", "You are not authorized to update a customer password from this session.");
      return res.redirect("/profile");
    }

    const customerId = parseInt(id, 10) || 0;
    if (customerId <= 0) {
      req.flash("error", "Invalid customer session.");
      return res.redirect("/profile");
    }

    const currentPassword = String(req.body.current_password || "");
    const rawPassword = String(req.body.password || "");
    const rawConfirmPassword = String(req.body.confirm_password || "");

    if (!currentPassword) {
      req.flash("error", "Please enter your current password.");
      return res.redirect("/profile");
    }
    if (rawPassword.length < 6) {
      req.flash("error", "New password must be at least 6 characters long.");
      return res.redirect("/profile");
    }
    if (rawPassword !== rawConfirmPassword) {
      req.flash("error", "New Password and Confirm Password do not match.");
      return res.redirect("/profile");
    }

    const existingRows = await mySqlQury(
      "SELECT id, password FROM tbl_customer WHERE id = ? LIMIT 1",
      [customerId],
    );
    if (!existingRows || existingRows.length === 0) {
      req.flash("error", "Customer profile not found.");
      return res.redirect("/profile");
    }

    const storedPassword = String(existingRows[0].password || "");
    let isCurrentValid = false;
    if (storedPassword.length > 0) {
      try {
        isCurrentValid = bcrypt.compareSync(currentPassword, storedPassword);
      } catch (cmpErr) {
        isCurrentValid = false;
      }
    }

    if (!isCurrentValid) {
      req.flash("error", "Current password is incorrect.");
      return res.redirect("/profile");
    }

    const hashedPassword = bcrypt.hashSync(rawPassword, bcrypt.genSaltSync(10));
    await mySqlQury(
      "UPDATE tbl_customer SET password = ? WHERE id = ?",
      [hashedPassword, customerId],
    );

    req.flash("success", "Password updated successfully!");
    return res.redirect("/profile");
  } catch (error) {
    console.error("Error in POST /updatecustompro/password:", error);
    req.flash("error", "An error occurred while updating your password.");
    return res.redirect("/profile");
  }
});

router.post(
  "/profile/upload-photo",
  auth,
  (req, res, next) => {
    upload.single("image")(req, res, (err) => {
      if (err) {
        const msg =
          err.code === "LIMIT_FILE_SIZE"
            ? "Cropped image exceeds the 2MB upload limit."
            : err.message || "Invalid image file format.";
        return res.status(400).json({ success: false, message: msg });
      }
      return next();
    });
  },
  async (req, res) => {
    try {
      if (process.env.DISABLE_DB_WRITE === "true") {
        return res.status(403).json({
          success: false,
          message: "For demo purpose we disabled crud operations!!",
        });
      }

      if (!req.file || !req.file.filename) {
        return res.status(400).json({
          success: false,
          message: "No cropped image received. Please select and crop an image first.",
        });
      }

      const { id, loginas } = req.user || {};
      const userId = parseInt(id, 10) || 0;
      if (userId <= 0) {
        return res.status(401).json({
          success: false,
          message: "Invalid user session. Please log in again.",
        });
      }

      const filename = String(req.file.filename).trim();

      if (Number(loginas) === 0) {
        const existing = await mySqlQury(
          "SELECT id FROM tbl_customer WHERE id = ? LIMIT 1",
          [userId],
        );
        if (!existing || existing.length === 0) {
          return res.status(404).json({
            success: false,
            message: "Customer profile not found.",
          });
        }
        await mySqlQury("UPDATE tbl_customer SET img = ? WHERE id = ?", [
          filename,
          userId,
        ]);
      } else {
        const existing = await mySqlQury(
          "SELECT id FROM tbl_admin WHERE id = ? LIMIT 1",
          [userId],
        );
        if (!existing || existing.length === 0) {
          return res.status(404).json({
            success: false,
            message: "User profile not found.",
          });
        }
        await mySqlQury("UPDATE tbl_admin SET img = ? WHERE id = ?", [
          filename,
          userId,
        ]);

        // Keep linked Driver Setup record synchronized when a driver uploads a profile photo
        try {
          await mySqlQury(
            "UPDATE tbl_delivery_men SET profile_photo = ? WHERE admin_id = ? AND delet_flage = 0",
            [filename, userId],
          );
        } catch (dmSyncErr) {
          console.warn(
            "Warning: failed to sync tbl_delivery_men.profile_photo on cropped upload:",
            dmSyncErr.message,
          );
        }
      }

      return res.status(200).json({
        success: true,
        filename,
        imageUrl: `/uploads/${filename}`,
        message: "Profile photo updated successfully!",
      });
    } catch (error) {
      console.error("Error in POST /profile/upload-photo:", error);
      return res.status(500).json({
        success: false,
        message: "An unexpected error occurred while uploading your profile photo.",
      });
    }
  },
);

router.post("/updatestaff", auth, upload.single("image"), async (req, res) => {
  try {
    if (process.env.DISABLE_DB_WRITE === "true") {
      req.flash("error", "For demo purpose we disabled crud operations!!");
      return res.redirect(req.get("Referrer") || "/");
    }

    const { id, roll, store, loginas } = req.user;
    const { name, number, email, password } = req.body;

    const checknumber = await DataFind(
      "SELECT * FROM tbl_admin WHERE number='" +
        number +
        "' AND id !=" +
        id +
        "",
    );

    if (checknumber.length > 0) {
      req.flash("error", "This Number Alredy Register!!!!");
      return res.redirect(req.get("Referrer") || "/");
    }

    const checkstore_email = await DataFind(
      "SELECT * FROM tbl_admin WHERE email='" + email + "' AND id !=" + id + "",
    );

    if (checkstore_email.length > 0) {
      req.flash("error", "This Email Alredy Register!!!!");
      return res.redirect(req.get("Referrer") || "/");
    }

    let OldData = await DataFind(`SELECT * FROM tbl_admin WHERE id='${id}'`);
    let hashpass = "";

    if (password && password.length > 0) {
      const salt = bcrypt.genSaltSync(10);
      hashpass = bcrypt.hashSync(password, salt);
    } else {
      hashpass = (OldData && OldData[0]) ? OldData[0].password : "";
    }

    let imgClause = "";
    if (req.file && req.file.filename) {
      imgClause = `,img='${req.file.filename}'`;
    }

    const data = await DataUpdate(
      `tbl_admin`,
      `name='${name}',number='${number}',email='${email}',password='${hashpass}'${imgClause}`,
      `id=${id}`,
      req.hostname,
      req.protocol,
    );

    if (data == -1) {
      req.flash("error", "Action failed, please check input and try again");
      return res.redirect("back");
    }

    // Keep linked Driver Setup record (tbl_delivery_men) synchronized when driver updates own profile
    try {
      const dmSets = ["full_name = ?", "mobile_number = ?", "email = ?", "password = ?"];
      const dmParams = [
        String(name || "").trim(),
        String(number || "").trim(),
        String(email || "").trim() || null,
        hashpass,
      ];
      if (req.file && req.file.filename) {
        dmSets.push("profile_photo = ?");
        dmParams.push(req.file.filename);
      }
      dmParams.push(Number(id) || 0);
      await mySqlQury(
        `UPDATE tbl_delivery_men SET ${dmSets.join(", ")} WHERE admin_id = ? AND delet_flage = 0`,
        dmParams
      );
    } catch (dmSyncErr) {
      console.warn("Warning: failed to sync tbl_delivery_men on profile update:", dmSyncErr.message);
    }

    req.flash("success", "Profile Details Updated Successfully!");
    return res.redirect(req.get("Referrer") || "/");
  } catch (error) {
    console.log(error);
    req.flash("error", "An error occurred while updating profile");
    return res.redirect(req.get("Referrer") || "/");
  }
});

//logout get router
router.get("/logout", auth, async (req, res) => {
  res.clearCookie("webtoken");
  res.clearCookie("lang");

  res.redirect("/");
});

// =========== lang ============= //

router.get("/lang/:id", async (req, res) => {
  try {
    const { getMultiLanguageEnabled } = require("../middelwer/language");
    const isMultiLang = await getMultiLanguageEnabled();
    if (!isMultiLang) {
      res.clearCookie("lang");
      return res.status(200).json({ token: null, lang: "en", disabled: true });
    }

    const token = jwt.sign({ lang: req.params.id }, process.env.TOKEN);
    res.cookie("lang", token, { path: "/", maxAge: 365 * 24 * 60 * 60 * 1000 });

    return res.status(200).json({ token, lang: req.params.id });
  } catch (error) {
    console.log(error);
    return res.status(500).json({ error: "Failed to set language" });
  }
});

// =========== Public Legal Pages (A2P Carrier Compliance) ============= //

async function resolveLegalBrandDetails(req) {
  const masterList = await DataFind("SELECT * FROM tbl_master_shop WHERE id=1 LIMIT 1");
  const masterShop = masterList && masterList.length > 0 ? masterList[0] : {};

  let brandName = "FOUR SEASONS ICLEANERS";
  let supportPhone = "(516) 792-0530";
  let supportEmail = "support@fourseasonsicleaners.com";
  let supportAddress = "123 Main Street, Suite 100";

  // Check store 20 (Four Seasons iCleaners) or master shop for real store info
  const storeRows = await DataFind("SELECT * FROM tbl_store WHERE id = 20 OR delete_flage = 0 ORDER BY id = 20 DESC, id ASC LIMIT 1");
  if (storeRows && storeRows.length > 0) {
    const s = storeRows[0];
    if (s.name) brandName = s.name.trim();
    if (s.mobile_number) supportPhone = s.mobile_number.trim();
    if (s.store_email) supportEmail = s.store_email.trim();
    supportAddress = [s.address, s.city, s.state, s.zipcode].filter(Boolean).join(", ") || supportAddress;
  } else if (masterShop.app_name) {
    brandName = masterShop.app_name.trim();
  }

  return { masterShop, brandName, supportPhone, supportEmail, supportAddress };
}

router.get("/privacy-policy", async (req, res) => {
  try {
    const legalData = await resolveLegalBrandDetails(req);
    return res.render("privacy_policy", legalData);
  } catch (err) {
    console.error("Error rendering privacy policy:", err);
    return res.status(500).send("Error loading Privacy Policy");
  }
});

router.get("/terms-and-conditions", async (req, res) => {
  try {
    const legalData = await resolveLegalBrandDetails(req);
    return res.render("terms_and_conditions", legalData);
  } catch (err) {
    console.error("Error rendering terms and conditions:", err);
    return res.status(500).send("Error loading Terms & Conditions");
  }
});

router.get("/terms-of-service", (req, res) => {
  return res.redirect(301, "/terms-and-conditions");
});

router.get("/compliance/sms-opt-in", async (req, res) => {
  try {
    const legalData = await resolveLegalBrandDetails(req);
    return res.render("compliance_optin", legalData);
  } catch (err) {
    console.error("Error rendering compliance opt-in page:", err);
    return res.status(500).send("Error loading Compliance Exhibit");
  }
});

module.exports = router;
