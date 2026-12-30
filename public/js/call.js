
   function setCookie(name, value, days) {
      var expires = "";
      if (days) {
         var date = new Date();
         date.setTime(date.getTime() + (days * 24 * 60 * 60 * 1000));
         expires = "; expires=" + date.toUTCString();
      }
      document.cookie = name + "=" + encodeURIComponent(value || "") + expires + "; path=/; SameSite=Lax";
   }

   function getCookie(name) {
      var nameEQ = name + "=";
      var ca = document.cookie.split(';');
      for (var i = 0; i < ca.length; i++) {
         var c = ca[i];
         while (c.charAt(0) == ' ') c = c.substring(1, c.length);
         if (c.indexOf(nameEQ) == 0) return decodeURIComponent(c.substring(nameEQ.length, c.length));
      }
      return null;
   }

   function eraseCookie(name) {
      document.cookie = name + '=; Path=/; Expires=Thu, 01 Jan 1970 00:00:01 GMT;';
   }

   function applyTheme(theme) {
      var targetTheme = (theme === 'dark') ? 'dark' : 'light';
      $('body').attr('data-theme-version', targetTheme);
      $('html').attr('data-theme-version', targetTheme);

      if (targetTheme === 'dark') {
         $('body').addClass('dark-only');
         $('html').addClass('dark-only');
         $('.mode').addClass('dark').attr('data-id', 'light');
         $('.lighticon').hide();
         $('.darkicon').show();
      } else {
         $('body').removeClass('dark-only');
         $('html').removeClass('dark-only');
         $('.mode').removeClass('dark').attr('data-id', 'dark');
         $('.darkicon').hide();
         $('.lighticon').show();
      }

      if (typeof dezSettings === 'function' && typeof dezSettingsOptions !== 'undefined') {
         dezSettingsOptions.version = targetTheme;
         new dezSettings(dezSettingsOptions);
      }
   }

   $(document).on("click", "#header_theme_toggle, #pos_theme_toggle, .mode", function (e) {
      // Skip if this element or an ancestor already handled the same native click via inline onclick="window.toggleAppTheme(event)"
      var rawEvt = (e && e.originalEvent) ? e.originalEvent : e;
      if (rawEvt && rawEvt.__icThemeToggled) {
         return false;
      }
      if (typeof window.toggleAppTheme === 'function') {
         window.toggleAppTheme(e);
         return false;
      } else {
         e.preventDefault();
         e.stopPropagation();
         if (rawEvt) rawEvt.__icThemeToggled = true;
         var currentTheme = $('body').attr('data-theme-version') || getCookie('version') || (typeof localStorage !== 'undefined' ? localStorage.getItem('theme_version') : 'light');
         var newTheme = (currentTheme === 'dark') ? 'light' : 'dark';

         applyTheme(newTheme);

         try {
            if (typeof localStorage !== 'undefined') {
               localStorage.setItem('theme_version', newTheme);
            }
         } catch (err) {}
         setCookie('version', newTheme, 365);
         return false;
      }
   });

   (function () {
      var saved = getCookie('version') || (typeof localStorage !== 'undefined' ? localStorage.getItem('theme_version') : '') || $('html').attr('data-theme-version') || 'light';
      applyTheme(saved);
   })();

   $('.lang').on('click', function () {
      var type = $(this).attr('data-lang');
      html.attr('dir', type);
      html.attr('class', '');
      html.addClass(type);
      body.attr('direction', type);
      setCookie('direction', type);
   });
   $(document).ready(function () {
      var savedTheme = getCookie('version') || (typeof localStorage !== 'undefined' ? localStorage.getItem('theme_version') : '') || $('html').attr('data-theme-version') || 'light';
      applyTheme(savedTheme);

      $(document).on("click", ".lang", function () {
         var lang = $(this).attr("data-value")
         var base_url = window.location.origin;

         $.ajax({
            url: base_url + "/lang/" + lang,
            type: "GET",
            dataType: "JSON",
            success: function (res) {
               location.reload();
            }
         })
      })
   })


   $(document).on('click', '#action', function () {
      var id = $(this).attr('data-id');
      var cleanId = String(id).replace(/['"]/g, '').trim();
      var act = "/expense/updatecategorytype/" + cleanId;
      var typeName = $(this).attr('data-name') || '';

      $('#name, #edit_category_type_name').val(typeName).attr('value', typeName);
      $("#editexpcattype_form").attr('action', act);
   })


   $(document).on('click', '#expcataction', function () {
      var baseUrl = window.location.origin;
      var storeid = $(this).attr('data-storeid');
      var cattypeid = $(this).attr('data-exp_cat_type_id');
      var id = $(this).attr('data-id');
      var catname = $(this).attr('data-catname') || '';

      if (id) {
         var cleanId = String(id).replace(/['"]/g, '').trim();
         var act = "/expense/updateexpcat/" + cleanId;
         $("#updateexpcat_form").attr('action', act);
         $('#name').val(catname).attr('value', catname);

         if (storeid && storeid !== 'undefined' && storeid !== 'null') {
            $.ajax({
               type: 'get',
               url: baseUrl + "/expense/cattypelist/" + storeid,
               dataType: 'json',
               success: function (res) {
                  $('#cttyid').html('');
                  if (res && res.data && res.data.length > 0) {
                     $.each(res.data, function (index, value) {
                        $('#cttyid').append('<option value="' + value.id + '">' + value.type_name + '</option>');
                     });
                  }
                  $('#cttyid').val(cattypeid).trigger('change');
                  if ($.fn.selectpicker) {
                     $('.default-select').selectpicker('refresh');
                  }
               }
            });
         } else if (cattypeid) {
            $('#cttyid').val(cattypeid).trigger('change');
            if ($.fn.selectpicker) {
               $('.default-select').selectpicker('refresh');
            }
         }
      }
   })


   $('body').on("change", "#expense_add_admin", function () {
      var baseUrl = window.location.origin;
      var id = this.value;
      if (!id) return;
      $.ajax({
         type: 'get',
         url: baseUrl + "/expense/expcatlist/" + id,
         dataType: 'json',
         success: function (res) {
            $('#exp_add_category').prop('disabled', false).html('<option value="" selected disabled>Select Category</option>');
            if (res.data && res.data.length > 0) {
               $.each(res.data, function (index, value) {
                  $('#exp_add_category').append('<option value="' + value.id + '">' + value.cat_name + '</option>');
               });
            } else {
               $('#exp_add_category').html('<option value="" selected disabled>No categories available for this store</option>');
            }
            $('#exp_add_category').trigger('change');

            $('#exp_add_payment').prop('disabled', false).html('<option value="" selected disabled>Select Payment</option>');
            if (res.acountlist && res.acountlist.length > 0) {
               $.each(res.acountlist, function (index, value) {
                  $('#exp_add_payment').append('<option value="' + value.id + '">' + value.ac_name + '</option>');
               });
            } else {
               $('#exp_add_payment').html('<option value="" selected disabled>No payment methods available for this store</option>');
            }
            $('#exp_add_payment').trigger('change');

            if ($.fn.selectpicker) {
               $('.default-select').selectpicker('refresh');
            }
         }
      });
   });

   $('#myexpen input[type=radio]').click(function () {
      if (this.value == "no") {
         $('#tex_perce').addClass('d-none');
         $('#tex_perce').prop('required', false);
      } else {
         $('#tex_perce').removeClass('d-none');
         $('#tex_perce').prop('required', true);
      }
   });

   $(document).on('click', '#expaction', function () {
      var baseUrl = window.location.origin;
      var storeid = $(this).attr('data-storeid');
      var cat = $(this).attr('data-category');
      var payment = $(this).attr('data-payment');
      var id = $(this).attr('data-id');
      if (!id) return;

      var cleanId = String(id).replace(/['"]/g, '').trim();
      var act = "/expense/updateexp/" + cleanId;
      $("#expupdat_form").attr('action', act);

      var tax = $(this).attr('data-tex');
      var amount = Number($(this).attr('data-amount')) || 0;
      var date = $(this).attr('data-date');
      var notes = $(this).attr('data-toward') || '';
      var taxpercent = Number($(this).attr('data-texpercent')) || 0;

      $('#amount_update').val(amount);
      $('#notes_update').val(notes).attr('value', notes);
      if (date) {
         $('#date_update').val(new Date(date).toLocaleDateString('en-CA'));
      }

      if (tax == "yes") {
         $('#yes_tax_included_update').prop('checked', true);
         $('#tex_perce_update').removeClass('d-none').prop('required', true).val(taxpercent);
      } else {
         $('#no_tax_included_update').prop('checked', true);
         $('#tex_perce_update').addClass('d-none').prop('required', false).val(0);
      }

      // Dynamically load categories and accounts for this specific store
      if (storeid && storeid !== 'undefined' && storeid !== 'null') {
         $.ajax({
            type: 'get',
            url: baseUrl + "/expense/expcatlist/" + storeid + "?include_cat_id=" + (cat || '') + "&include_account_id=" + (payment || ''),
            dataType: 'json',
            success: function (res) {
               $('#category_update').html('');
               if (res.data && res.data.length > 0) {
                  $.each(res.data, function (index, value) {
                     $('#category_update').append('<option value="' + value.id + '">' + value.cat_name + '</option>');
                  });
               }
               $('#category_update').val(cat).trigger('change');

               $('#payment_update').html('');
               if (res.acountlist && res.acountlist.length > 0) {
                  $.each(res.acountlist, function (index, value) {
                     $('#payment_update').append('<option value="' + value.id + '">' + value.ac_name + '</option>');
                  });
               }
               $('#payment_update').val(payment).trigger('change');

               if ($.fn.selectpicker) {
                  $('.default-select').selectpicker('refresh');
               }
            }
         });
      } else {
         if (cat) $('#category_update').val(cat).trigger('change');
         if (payment) $('#payment_update').val(payment).trigger('change');
      }
   });


   $('#expupdat_form input[type=radio]').click(function () {

      if (this.value == "no") {
         $('#tex_perce_update').addClass('d-none')
         $('#tex_perce_update').prop('required', false)
         $('#tex_perce_update').val(Number(0))
      } else {
         $('#tex_perce_update').removeClass('d-none')
         $('#tex_perce_update').prop('required', true)

      }
   })




   $(document).on('click', '#updaterollmaster', function () {

      var id = $(this).attr('data-id')
      var baseUrl = window.location.origin;
      var act = "/tool/updateroll/" + id

      $.ajax({
         type: 'get',
         url: baseUrl + "/tool/rolldetails/" + id,
         dataType: 'json',
         success: function ({ rolldata }) {
            $('#name_update').attr('value', rolldata.roll)
            $('#roll_type').val(rolldata.rollType)

            $("#updateroll_form").attr('action', act)

            $('#update_orders_read').attr('checked', rolldata.orders.includes('read'))
            $('#update_orders_write').attr('checked', rolldata.orders.includes('write'))
            $('#update_orders_edit').attr('checked', rolldata.orders.includes('edit'))
            $('#update_orders_delete').attr('checked', rolldata.orders.includes('delete'))

            $('#update_expense_read').attr('checked', rolldata.expense.includes('read'))
            $('#update_expense_write').attr('checked', rolldata.expense.includes('write'))
            $('#update_expense_edit').attr('checked', rolldata.expense.includes('edit'))
            $('#update_expense_delete').attr('checked', rolldata.expense.includes('delete'))

            $('#update_service_read').attr('checked', rolldata.service.includes('read'))
            $('#update_service_write').attr('checked', rolldata.service.includes('write'))
            $('#update_service_edit').attr('checked', rolldata.service.includes('edit'))
            $('#update_service_delete').attr('checked', rolldata.service.includes('delete'))

            $('#update_reports_read').attr('checked', rolldata.reports.includes('read'))
            $('#update_reports_write').attr('checked', rolldata.reports.includes('write'))
            $('#update_reports_edit').attr('checked', rolldata.reports.includes('edit'))
            $('#update_reports_delete').attr('checked', rolldata.reports.includes('delete'))

            $('#update_customers_read').attr('checked', rolldata.customers.includes('read'))
            $('#update_customers_write').attr('checked', rolldata.customers.includes('write'))
            $('#update_customers_edit').attr('checked', rolldata.customers.includes('edit'))
            $('#update_customers_delete').attr('checked', rolldata.customers.includes('delete'))

            $('#update_tools_read').attr('checked', rolldata.tools.includes('read'))
            $('#update_tools_write').attr('checked', rolldata.tools.includes('write'))
            $('#update_tools_edit').attr('checked', rolldata.tools.includes('edit'))
            $('#update_tools_delete').attr('checked', rolldata.tools.includes('delete'))

            $('#update_mail_read').attr('checked', rolldata.mail.includes('read'))
            $('#update_mail_write').attr('checked', rolldata.mail.includes('write'))
            $('#update_mail_edit').attr('checked', rolldata.mail.includes('edit'))
            $('#update_mail_delete').attr('checked', rolldata.mail.includes('delete'))

            $('#update_master_read').attr('checked', rolldata.master.includes('read'))
            $('#update_master_write').attr('checked', rolldata.master.includes('write'))
            $('#update_master_edit').attr('checked', rolldata.master.includes('edit'))
            $('#update_master_delete').attr('checked', rolldata.master.includes('delete'))

            $('#update_sms_read').attr('checked', rolldata.sms.includes('read'))
            $('#update_sms_write').attr('checked', rolldata.sms.includes('write'))
            $('#update_sms_edit').attr('checked', rolldata.sms.includes('edit'))
            $('#update_sms_delete').attr('checked', rolldata.sms.includes('delete'))

            $('#update_Pay_Out_read').attr('checked', rolldata.Pay_Out.includes('read'))
            $('#update_Pay_Out_write').attr('checked', rolldata.Pay_Out.includes('write'))
            $('#update_Pay_Out_edit').attr('checked', rolldata.Pay_Out.includes('edit'))
            $('#update_Pay_Out_delete').attr('checked', rolldata.Pay_Out.includes('delete'))

            $('#update_master_setting_read').attr('checked', rolldata.master_setting.includes('read'))
            $('#update_master_setting_write').attr('checked', rolldata.master_setting.includes('write'))
            $('#update_master_setting_edit').attr('checked', rolldata.master_setting.includes('edit'))
            $('#update_master_setting_delete').attr('checked', rolldata.master_setting.includes('delete'))

            $('#update_branch_n_store_read').attr('checked', rolldata.branch_n_store.includes('read'))
            $('#update_branch_n_store_write').attr('checked', rolldata.branch_n_store.includes('write'))
            $('#update_branch_n_store_edit').attr('checked', rolldata.branch_n_store.includes('edit'))
            $('#update_branch_n_store_delete').attr('checked', rolldata.branch_n_store.includes('delete'))

            $('#update_staff_read').attr('checked', rolldata.staff.includes('read'))
            $('#update_staff_write').attr('checked', rolldata.staff.includes('write'))
            $('#update_staff_edit').attr('checked', rolldata.staff.includes('edit'))
            $('#update_staff_delete').attr('checked', rolldata.staff.includes('delete'))

            $('#update_pos_read').attr('checked', rolldata.pos.includes('read'))
            $('#update_pos_write').attr('checked', rolldata.pos.includes('write'))
            $('#update_pos_edit').attr('checked', rolldata.pos.includes('edit'))
            $('#update_pos_delete').attr('checked', rolldata.pos.includes('delete'))

            $('#update_roll_read').attr('checked', rolldata.rollaccess.includes('read'))
            $('#update_roll_write').attr('checked', rolldata.rollaccess.includes('write'))
            $('#update_roll_edit').attr('checked', rolldata.rollaccess.includes('edit'))
            $('#update_roll_delete').attr('checked', rolldata.rollaccess.includes('delete'))

            $('#update_coupon_read').attr('checked', rolldata.coupon.includes('read'))
            $('#update_coupon_write').attr('checked', rolldata.coupon.includes('write'))
            $('#update_coupon_edit').attr('checked', rolldata.coupon.includes('edit'))
            $('#update_coupon_delete').attr('checked', rolldata.coupon.includes('delete'))

            $('#update_account_read').attr('checked', rolldata.account.includes('read'))
            $('#update_account_write').attr('checked', rolldata.account.includes('write'))
            $('#update_account_edit').attr('checked', rolldata.account.includes('edit'))
            $('#update_account_delete').attr('checked', rolldata.account.includes('delete'))

            $('#update_notification_setting_read').prop('checked', Boolean(rolldata.notification_setting && rolldata.notification_setting.includes('read')))
            $('#update_notification_setting_edit').prop('checked', Boolean(rolldata.notification_setting && rolldata.notification_setting.includes('edit')))

            $('#update_notification_templates_read').prop('checked', Boolean(rolldata.notification_templates && rolldata.notification_templates.includes('read')))
            $('#update_notification_templates_edit').prop('checked', Boolean(rolldata.notification_templates && rolldata.notification_templates.includes('edit')))

            $('#update_store_setting_read').prop('checked', Boolean(rolldata.store_setting && rolldata.store_setting.includes('read')))
            $('#update_store_setting_edit').prop('checked', Boolean(rolldata.store_setting && rolldata.store_setting.includes('edit')))

            $('#update_printer_setting_read').prop('checked', Boolean(rolldata.printer_setting && rolldata.printer_setting.includes('read')))
            $('#update_printer_setting_edit').prop('checked', Boolean(rolldata.printer_setting && rolldata.printer_setting.includes('edit')))
            $('#update_all_staff_records_read').prop('checked', Boolean(rolldata.all_staff_records && rolldata.all_staff_records.includes('read')))
            $('#update_customer_credentials_edit').prop('checked', Boolean(rolldata.customer_credentials && rolldata.customer_credentials.includes('edit')))

            $('#update_pickup_requests_read').prop('checked', Boolean(rolldata.pickup_requests && rolldata.pickup_requests.includes('read')))
            $('#update_pickup_requests_edit').prop('checked', Boolean(rolldata.pickup_requests && rolldata.pickup_requests.includes('edit')))

            $('#update_delivery_requests_read').prop('checked', Boolean(rolldata.delivery_requests && rolldata.delivery_requests.includes('read')))
            $('#update_delivery_requests_edit').prop('checked', Boolean(rolldata.delivery_requests && rolldata.delivery_requests.includes('edit')))

            $('#update_pickup_settings_read').prop('checked', Boolean(rolldata.pickup_settings && rolldata.pickup_settings.includes('read')))
            $('#update_pickup_settings_write').prop('checked', Boolean(rolldata.pickup_settings && rolldata.pickup_settings.includes('write')))
            $('#update_pickup_settings_edit').prop('checked', Boolean(rolldata.pickup_settings && rolldata.pickup_settings.includes('edit')))
            $('#update_pickup_settings_delete').prop('checked', Boolean(rolldata.pickup_settings && rolldata.pickup_settings.includes('delete')))

            $('#update_delivery_settings_read').prop('checked', Boolean(rolldata.delivery_settings && rolldata.delivery_settings.includes('read')))
            $('#update_delivery_settings_write').prop('checked', Boolean(rolldata.delivery_settings && rolldata.delivery_settings.includes('write')))
            $('#update_delivery_settings_edit').prop('checked', Boolean(rolldata.delivery_settings && rolldata.delivery_settings.includes('edit')))
            $('#update_delivery_settings_delete').prop('checked', Boolean(rolldata.delivery_settings && rolldata.delivery_settings.includes('delete')))

            $('#update_delivery_men_read').prop('checked', Boolean(rolldata.delivery_men && rolldata.delivery_men.includes('read')))
            $('#update_delivery_men_write').prop('checked', Boolean(rolldata.delivery_men && rolldata.delivery_men.includes('write')))
            $('#update_delivery_men_edit').prop('checked', Boolean(rolldata.delivery_men && rolldata.delivery_men.includes('edit')))
            $('#update_delivery_men_delete').prop('checked', Boolean(rolldata.delivery_men && rolldata.delivery_men.includes('delete')))

            $('#update_racks_read').prop('checked', Boolean(rolldata.racks && rolldata.racks.includes('read')))
            $('#update_racks_write').prop('checked', Boolean(rolldata.racks && rolldata.racks.includes('write')))
            $('#update_racks_edit').prop('checked', Boolean(rolldata.racks && rolldata.racks.includes('edit')))
            $('#update_racks_delete').prop('checked', Boolean(rolldata.racks && rolldata.racks.includes('delete')))

            $('#update_route_calendar_read').prop('checked', Boolean(rolldata.route_calendar && rolldata.route_calendar.includes('read')))
            $('#update_route_calendar_edit').prop('checked', Boolean(rolldata.route_calendar && rolldata.route_calendar.includes('edit')))

            $('#update_pos_price_discount_override_edit').prop('checked', Boolean(rolldata.pos_price_discount_override && rolldata.pos_price_discount_override.includes('edit')))
            $('#update_order_payment_collect_write').prop('checked', Boolean(rolldata.order_payment_collect && rolldata.order_payment_collect.includes('write')))
            $('#update_financial_reports_read').prop('checked', Boolean(rolldata.financial_reports && rolldata.financial_reports.includes('read')))



            $('#rollactive').prop('checked', rolldata.delet_flage == 0 ? true : false)



         }
      })

   })

   $(document).on('click', '#updaterollstore', function () {

      var id = $(this).attr('data-id')
      var baseUrl = window.location.origin;
      var act = "/tool/updateroll/" + id

      $.ajax({
         type: 'get',
         url: baseUrl + "/tool/rolldetails/" + id,
         dataType: 'json',
         success: function ({ rolldata }) {
            $('#name_update_store').attr('value', rolldata.roll)
            $('#roll_type_store').val(rolldata.rollType)

            $("#updateroll_store_form").attr('action', act)

            $('#updatestore_orders_read').attr('checked', rolldata.orders.includes('read'))
            $('#updatestore_orders_write').attr('checked', rolldata.orders.includes('write'))
            $('#updatestore_orders_edit').attr('checked', rolldata.orders.includes('edit'))
            $('#updatestore_orders_delete').attr('checked', rolldata.orders.includes('delete'))

            $('#updatestore_expense_read').attr('checked', rolldata.expense.includes('read'))
            $('#updatestore_expense_write').attr('checked', rolldata.expense.includes('write'))
            $('#updatestore_expense_edit').attr('checked', rolldata.expense.includes('edit'))
            $('#updatestore_expense_delete').attr('checked', rolldata.expense.includes('delete'))

            $('#updatestore_service_read').attr('checked', rolldata.service.includes('read'))
            $('#updatestore_service_write').attr('checked', rolldata.service.includes('write'))
            $('#updatestore_service_edit').attr('checked', rolldata.service.includes('edit'))
            $('#updatestore_service_delete').attr('checked', rolldata.service.includes('delete'))

            $('#updatestore_reports_read').attr('checked', rolldata.reports.includes('read'))
            $('#updatestore_reports_write').attr('checked', rolldata.reports.includes('write'))
            $('#updatestore_reports_edit').attr('checked', rolldata.reports.includes('edit'))
            $('#updatestore_reports_delete').attr('checked', rolldata.reports.includes('delete'))

            $('#updatestore_customers_read').attr('checked', rolldata.customers.includes('read'))
            $('#updatestore_customers_write').attr('checked', rolldata.customers.includes('write'))
            $('#updatestore_customers_edit').attr('checked', rolldata.customers.includes('edit'))
            $('#updatestore_customers_delete').attr('checked', rolldata.customers.includes('delete'))

            $('#updatestore_tools_read').attr('checked', rolldata.tools.includes('read'))
            $('#updatestore_tools_write').attr('checked', rolldata.tools.includes('write'))
            $('#updatestore_tools_edit').attr('checked', rolldata.tools.includes('edit'))
            $('#updatestore_tools_delete').attr('checked', rolldata.tools.includes('delete'))

            $('#updatestore_mail_read').attr('checked', rolldata.mail.includes('read'))
            $('#updatestore_mail_write').attr('checked', rolldata.mail.includes('write'))
            $('#updatestore_mail_edit').attr('checked', rolldata.mail.includes('edit'))
            $('#updatestore_mail_delete').attr('checked', rolldata.mail.includes('delete'))

            $('#updatestore_master_read').attr('checked', rolldata.master.includes('read'))
            $('#updatestore_master_write').attr('checked', rolldata.master.includes('write'))
            $('#updatestore_master_edit').attr('checked', rolldata.master.includes('edit'))
            $('#updatestore_master_delete').attr('checked', rolldata.master.includes('delete'))

            $('#updatestore_sms_read').attr('checked', rolldata.sms.includes('read'))
            $('#updatestore_sms_write').attr('checked', rolldata.sms.includes('write'))
            $('#updatestore_sms_edit').attr('checked', rolldata.sms.includes('edit'))
            $('#updatestore_sms_delete').attr('checked', rolldata.sms.includes('delete'))

            $('#update_Pay_Out_read').attr('checked', rolldata.Pay_Out.includes('read'))
            $('#update_Pay_Out_write').attr('checked', rolldata.Pay_Out.includes('write'))
            $('#update_Pay_Out_edit').attr('checked', rolldata.Pay_Out.includes('edit'))
            $('#update_Pay_Out_delete').attr('checked', rolldata.Pay_Out.includes('delete'))

            $('#update_master_setting_read').attr('checked', rolldata.master_setting.includes('read'))
            $('#update_master_setting_write').attr('checked', rolldata.master_setting.includes('write'))
            $('#update_master_setting_edit').attr('checked', rolldata.master_setting.includes('edit'))
            $('#update_master_setting_delete').attr('checked', rolldata.master_setting.includes('delete'))

            $('#update_branch_n_store_read').attr('checked', rolldata.branch_n_store.includes('read'))
            $('#update_branch_n_store_write').attr('checked', rolldata.branch_n_store.includes('write'))
            $('#update_branch_n_store_edit').attr('checked', rolldata.branch_n_store.includes('edit'))
            $('#update_branch_n_store_delete').attr('checked', rolldata.branch_n_store.includes('delete'))

            $('#updatestore_staff_read').attr('checked', rolldata.staff.includes('read'))
            $('#updatestore_staff_write').attr('checked', rolldata.staff.includes('write'))
            $('#updatestore_staff_edit').attr('checked', rolldata.staff.includes('edit'))
            $('#updatestore_staff_delete').attr('checked', rolldata.staff.includes('delete'))

            $('#updatestore_pos_read').attr('checked', rolldata.pos.includes('read'))
            $('#updatestore_pos_write').attr('checked', rolldata.pos.includes('write'))
            $('#updatestore_pos_edit').attr('checked', rolldata.pos.includes('edit'))
            $('#update_pos_delete').attr('checked', rolldata.pos.includes('delete'))

            $('#updatestore_roll_read').attr('checked', rolldata.rollaccess.includes('read'))
            $('#updatestore_roll_write').attr('checked', rolldata.rollaccess.includes('write'))
            $('#updatestore_roll_edit').attr('checked', rolldata.rollaccess.includes('edit'))
            $('#updatestore_roll_delete').attr('checked', rolldata.rollaccess.includes('delete'))

            $('#updatestore_coupon_read').attr('checked', rolldata.coupon.includes('read'))
            $('#updatestore_coupon_write').attr('checked', rolldata.coupon.includes('write'))
            $('#updatestore_coupon_edit').attr('checked', rolldata.coupon.includes('edit'))
            $('#updatestore_coupon_delete').attr('checked', rolldata.coupon.includes('delete'))

            $('#updatestore_account_read').attr('checked', rolldata.account.includes('read'))
            $('#updatestore_account_write').attr('checked', rolldata.account.includes('write'))
            $('#updatestore_account_edit').attr('checked', rolldata.account.includes('edit'))
            $('#updatestore_account_delete').attr('checked', rolldata.account.includes('delete'))

            $('#updatestore_notification_setting_read').prop('checked', Boolean(rolldata.notification_setting && rolldata.notification_setting.includes('read')))
            $('#updatestore_notification_setting_edit').prop('checked', Boolean(rolldata.notification_setting && rolldata.notification_setting.includes('edit')))

            $('#updatestore_notification_templates_read').prop('checked', Boolean(rolldata.notification_templates && rolldata.notification_templates.includes('read')))
            $('#updatestore_notification_templates_edit').prop('checked', Boolean(rolldata.notification_templates && rolldata.notification_templates.includes('edit')))

            $('#updatestore_store_setting_read').prop('checked', Boolean(rolldata.store_setting && rolldata.store_setting.includes('read')))
            $('#updatestore_store_setting_edit').prop('checked', Boolean(rolldata.store_setting && rolldata.store_setting.includes('edit')))

            $('#updatestore_printer_setting_read').prop('checked', Boolean(rolldata.printer_setting && rolldata.printer_setting.includes('read')))
            $('#updatestore_printer_setting_edit').prop('checked', Boolean(rolldata.printer_setting && rolldata.printer_setting.includes('edit')))
            $('#updatestore_all_staff_records_read').prop('checked', Boolean(rolldata.all_staff_records && rolldata.all_staff_records.includes('read')))
            $('#updatestore_customer_credentials_edit').prop('checked', Boolean(rolldata.customer_credentials && rolldata.customer_credentials.includes('edit')))

            $('#updatestore_pickup_requests_read').prop('checked', Boolean(rolldata.pickup_requests && rolldata.pickup_requests.includes('read')))
            $('#updatestore_pickup_requests_edit').prop('checked', Boolean(rolldata.pickup_requests && rolldata.pickup_requests.includes('edit')))

            $('#updatestore_delivery_requests_read').prop('checked', Boolean(rolldata.delivery_requests && rolldata.delivery_requests.includes('read')))
            $('#updatestore_delivery_requests_edit').prop('checked', Boolean(rolldata.delivery_requests && rolldata.delivery_requests.includes('edit')))

            $('#updatestore_pickup_settings_read').prop('checked', Boolean(rolldata.pickup_settings && rolldata.pickup_settings.includes('read')))
            $('#updatestore_pickup_settings_write').prop('checked', Boolean(rolldata.pickup_settings && rolldata.pickup_settings.includes('write')))
            $('#updatestore_pickup_settings_edit').prop('checked', Boolean(rolldata.pickup_settings && rolldata.pickup_settings.includes('edit')))
            $('#updatestore_pickup_settings_delete').prop('checked', Boolean(rolldata.pickup_settings && rolldata.pickup_settings.includes('delete')))

            $('#updatestore_delivery_settings_read').prop('checked', Boolean(rolldata.delivery_settings && rolldata.delivery_settings.includes('read')))
            $('#updatestore_delivery_settings_write').prop('checked', Boolean(rolldata.delivery_settings && rolldata.delivery_settings.includes('write')))
            $('#updatestore_delivery_settings_edit').prop('checked', Boolean(rolldata.delivery_settings && rolldata.delivery_settings.includes('edit')))
            $('#updatestore_delivery_settings_delete').prop('checked', Boolean(rolldata.delivery_settings && rolldata.delivery_settings.includes('delete')))

            $('#updatestore_delivery_men_read').prop('checked', Boolean(rolldata.delivery_men && rolldata.delivery_men.includes('read')))
            $('#updatestore_delivery_men_write').prop('checked', Boolean(rolldata.delivery_men && rolldata.delivery_men.includes('write')))
            $('#updatestore_delivery_men_edit').prop('checked', Boolean(rolldata.delivery_men && rolldata.delivery_men.includes('edit')))
            $('#updatestore_delivery_men_delete').prop('checked', Boolean(rolldata.delivery_men && rolldata.delivery_men.includes('delete')))

            $('#updatestore_racks_read').prop('checked', Boolean(rolldata.racks && rolldata.racks.includes('read')))
            $('#updatestore_racks_write').prop('checked', Boolean(rolldata.racks && rolldata.racks.includes('write')))
            $('#updatestore_racks_edit').prop('checked', Boolean(rolldata.racks && rolldata.racks.includes('edit')))
            $('#updatestore_racks_delete').prop('checked', Boolean(rolldata.racks && rolldata.racks.includes('delete')))

            $('#updatestore_route_calendar_read').prop('checked', Boolean(rolldata.route_calendar && rolldata.route_calendar.includes('read')))
            $('#updatestore_route_calendar_edit').prop('checked', Boolean(rolldata.route_calendar && rolldata.route_calendar.includes('edit')))

            $('#updatestore_pos_price_discount_override_edit').prop('checked', Boolean(rolldata.pos_price_discount_override && rolldata.pos_price_discount_override.includes('edit')))
            $('#updatestore_order_payment_collect_write').prop('checked', Boolean(rolldata.order_payment_collect && rolldata.order_payment_collect.includes('write')))
            $('#updatestore_financial_reports_read').prop('checked', Boolean(rolldata.financial_reports && rolldata.financial_reports.includes('read')))



            $('#rollactive').prop('checked', rolldata.delet_flage == 0 ? true : false)



         }
      })

   })

   $(document).on('click', '#updaterollcustomer', function () {

      var id = $(this).attr('data-id')
      var baseUrl = window.location.origin;
      var act = "/tool/updateroll/" + id

      $.ajax({
         type: 'get',
         url: baseUrl + "/tool/rolldetails/" + id,
         dataType: 'json',
         success: function ({ rolldata }) {
            $('#name_update_customer').attr('value', rolldata.roll)
            $('#roll_type_customer').val(rolldata.rollType)

            $("#updateroll_customer_form").attr('action', act)

            $('#updatecustomer_pos_read').attr('checked', rolldata.pos.includes('read'))
            $('#updatecustomer_pos_write').attr('checked', rolldata.pos.includes('write'))
            $('#updatecustomer_pos_edit').attr('checked', rolldata.pos.includes('edit'))
            $('#updatecustomer_pos_delete').attr('checked', rolldata.pos.includes('delete'))

            $('#updatecustomer_orders_read').attr('checked', rolldata.orders.includes('read'))
            $('#updatecustomer_orders_write').attr('checked', rolldata.orders.includes('write'))
            $('#updatecustomer_orders_edit').attr('checked', rolldata.orders.includes('edit'))
            $('#updatecustomer_orders_delete').attr('checked', rolldata.orders.includes('delete'))

            $('#updatecustomer_customers_read').attr('checked', rolldata.customers.includes('read'))
            $('#updatecustomer_customers_write').attr('checked', rolldata.customers.includes('write'))
            $('#updatecustomer_customers_edit').attr('checked', rolldata.customers.includes('edit'))
            $('#updatecustomer_customers_delete').attr('checked', rolldata.customers.includes('delete'))



            $('#rollactive').attr('checked', rolldata.delet_flage == 0 ? true : false)



         }
      })

   })




   $(document).on('click', '#action', function () {
      var id = $(this).attr('data-id')
      var act = "/coustomer/update/'" + id + "'"
      var approved = $(this).attr('data-approved');
      var active = $(this).attr('data-active')
      $('#name').attr('value', ($(this).attr('data-name')))
      $('#number').attr('value', ($(this).attr('data-number')))
      $('#email').attr('value', ($(this).attr('data-email')))
      $('#address').attr('value', ($(this).attr('data-addresh')))
      $('#tax').attr('value', ($(this).attr('data-tax')))
      $("#coustomer_form").attr('action', act)
      if (approved == 1) {
         $('#Approved').attr('checked', 'true')
      }
      if (active == 0) {
         $('#active').attr('checked', 'true')
      }
      $('#customroll').val(($(this).attr('data-roll')))
   })


   $(document).on('click', '#serviceType', function () {
      var id = $(this).attr('data-id')
      var act = "/services/updateservicestype/" + id + ""
      var tax = $(this).attr('data-status')

      $("#updateservicetype_form").attr('action', act)
      $('#servicetype_name_update').attr('value', ($(this).attr('data-serviceType')))
      if (tax == 0) {
         $('#active_update').prop('checked', true)
      }
   })


   // Service_changes 

   let service_type_id = 0;
   let service_price_id = 0;

   $('body').on("click", "#add_service", function () {
      let isValid = true;

      $('#tblPage tr').each(function () {
         const $row = $(this);
         const $serviceType = $row.find('select[name="service_type"]');
         const $servicePrice = $row.find('input[name="service_price"]');
         $row.find('.bootstrap-select .btn').removeClass('invalid-select');

         $serviceType.removeClass('is-invalid');
         $servicePrice.removeClass('is-invalid');

         const typeVal = $serviceType.val();
         const priceVal = $servicePrice.val()?.trim();

         if (!typeVal || typeVal === "") {
            isValid = false;
            $serviceType.addClass('is-invalid');
            $row.find('.select2-container .select2-selection--single').addClass('invalid-select');
         }

         if (priceVal === "" || isNaN(priceVal)) {
            isValid = false;
            $servicePrice.addClass('is-invalid');
         }
      });

      if (!isValid) return;

      var baseUrl = window.location.origin;
      var id = $('#add_servie_storelist').val();
      if (!id) {
         if (typeof toastr !== 'undefined') {
            toastr.warning('Please select a store first');
         }
         return;
      }

      service_type_id++;
      service_price_id++;

      $('#servalid').get(0).value++;

      $.ajax({
         type: 'get',
         url: baseUrl + "/services/typelist/" + id,
         dataType: 'json',
         success: function (res) {
            if (!res || !Array.isArray(res.data) || res.data.length === 0) {
               $('#servalid').get(0).value = Math.max(0, Number($('#servalid').get(0).value) - 1);
               if (typeof toastr !== 'undefined') {
                  toastr.warning('No active parent job types found for this store');
               }
               return;
            }
            var nextSeq = $('#tblPage tr').length + 1;
            $("#tblPage").append('<tr>' +
               '<td><input type="number" name="service_type_seq" class="form-control text-center" value="' + nextSeq + '" min="1" required></td>' +
               '<td><div class="form-group"><select class="default-select form-control wide service_type_select" required name="service_type" id="service_type' + service_type_id + '">' +
               '<option value="">Select Service Type</option>' +
               '</select></div></td>' +
               '<td><div class="form-group"><input type="number" step="0.01" name="service_price" class="total form-control" id="service_price' + service_price_id + '" value="100" min="0" required></div></td>' +
               '<td><input type="number" name="service_type_items" class="form-control text-center" value="1" min="1" required></td>' +
               '<td><input type="number" name="service_type_ready_time" class="form-control text-center" value="1440" min="0" required></td>' +
               '<td class="text-center"><a id="remove" style="cursor: pointer;"><i class="fa fa-times text-danger"></i></a></td>' +
               '</tr>');

            const $select = $('#service_type' + service_type_id);

            $.each(res.data, function (index, value) {
               $select.append('<option value="' + value.id + '">' + value.services_type + '</option>');
            });


            if ($select.hasClass("select2-hidden-accessible")) {
               $select.select2("destroy");
            }

            $select.select2({
               placeholder: 'Select Service Type',
               width: '100%',
               dropdownParent: $('body'),
            });


         }

      });

   });

   $('body').on("click", "#remove", function () {
      $('#servalid').get(0).value--
      $(this).parents('tr').remove();
   })
   // Service_changes end




   function showPreview(event) {
      if (event.target.files.length > 0) {
         var src = URL.createObjectURL(event.target.files[0]);
         var preview = document.getElementById("file-preview");
         preview.src = src;
         preview.style.display = "block";
      }
   }

   function showfavicon(event) {
      if (event.target.files.length > 0) {
         var src = URL.createObjectURL(event.target.files[0]);
         var preview = document.getElementById("file-favicon");
         preview.src = src;
         preview.style.display = "block";
      }
   }

   $('body').on("change", "#add_servie_storelist", function () {
      $("#tblPage").html('');
      $('#servalid').val(0)
   })

   $('body').on("click", "#add", function () {
      if ($('#tblPage').length > 0 && $('#tblPage tr').length === 0) {
         toastr.error('Please Add 1 Service Type', {
            timeOut: 500000000,
            closeButton: !0,
            debug: !1,
            newestOnTop: !0,
            progressBar: !0,
            positionClass: "toast-top-right",
            preventDuplicates: !0,
            onclick: null,
            showDuration: "300",
            hideDuration: "1000",
            extendedTimeOut: "1000",
            showEasing: "swing",
            hideEasing: "linear",
            showMethod: "fadeIn",
            hideMethod: "fadeOut",
            tapToDismiss: !1
         })
         return false
      }
   })

   // verify.kmsteams.com call removed

   $(document).on('click', '.btn-edit-addon, #services_addons_update', function () {
      var id = $(this).attr('data-id');
      if (!id) return;
      var act = "/services/updateaddon/" + id + "";
      var status = $(this).attr('data-status');

      $("#updateaddon_form").attr('action', act);
      $('#active_addon_update').prop('checked', String(status) === '0');
      $('#addon_name_update').val($(this).attr('data-addon') || '');
      $('#addon_price_update').val(Number($(this).attr('data-price')) || 0);
   })



   $(document).on('click', '#update_staff', function () {
      var id = $(this).attr('data-id')
      var act = "/tool/updatestaff/" + id
      var contect = Number($(this).attr('data-number'))
      var status = $(this).attr('data-approved');
      var roll = $(this).attr('data-roll_id')

      var baseUrl = window.location.origin;
      $.ajax({
         type: 'get',
         url: baseUrl + "/tool/rolllist/" + id,
         dataType: 'json',
         success: function (res) {
            $('#update_staff_roll1').html('')
            $.each(res.rolllist, function (index, value) {

               $('#update_staff_roll1').append(`<option value="${value.id}">${value.roll}</option>`)
            })
            $('select[name=roll_list_update]').val(roll)
            $('.default-select').selectpicker('refresh');
         }
      })

      $("#update_staff_form").attr('action', act)
      $('#name_update').attr('value', ($(this).attr('data-name')))
      $('#number_update').attr('value', contect)
      $('#email_update').attr('value', $(this).attr('data-email'))
      $('#username_update').attr('value', $(this).attr('data-username'))
      $('#roll_list_update').attr('value', $(this).attr('data-roll_id'))
      var storeId = $(this).attr('data-store-id')
      if (storeId) {
         $('#store_update').val(storeId)
      }


      $('#active_update').prop('checked', status == 1)
      $('.default-select').selectpicker('refresh');

   })


   $(document).on('click', '#update_Account, .update_Account', function () {
      var id = $(this).attr('data-id')
      var act = "/account/updateaccount/" + id
      var number = $(this).attr('data-number') || ''

      $("#account_form").attr('action', act)
      $('#ac_name_update').val($(this).attr('data-titel') || '')
      $('#ac_number_update').val(number)
      $('#ac_description_update').val($(this).attr('data-descrip') || '')
   })


   function makeid(length) {
      var result = '';
      var characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
      var charactersLength = characters.length;
      for (var i = 0; i < length; i++) {
         result += characters.charAt(Math.floor(Math.random() * charactersLength));
      }
      return result;
   }

   $(document).on('click', '#gen_code', function () {
      $('#coupon_code').val(makeid(6));
      return false;
   });





   $(document).on('click', '#coupons_update', function () {
      var id = $(this).attr('data-id')
      var act = "/coupon/update/" + id
      var storelist = ($(this).attr('data-storelist'));
      var storelistarray = storelist.split(',')

      $("#coupon_update_form").attr('action', act)
      $('#coupon_titel_update').attr('value', ($(this).attr('data-titel')))
      $('#coupon_type_update').val($(this).attr('data-type'))
      $('#coupon_limit_update').attr('value', $(this).attr('data-limit'))
      $('#coupon_start_date_update').val(new Date($(this).attr('data-start')).toLocaleDateString('en-CA'))
      $('#coupon_end_date_update').val(new Date($(this).attr('data-end')).toLocaleDateString('en-CA'))
      $('#coupon_purchase_update').attr('value', $(this).attr('data-minorder'))
      $('#coupon_discount_amount_update').attr('value', $(this).attr('data-discount'))

      $('select[name=storelist]').val(storelistarray);
      $('.default-select').selectpicker('refresh');
      $('#coupon_status_update').prop('checked', $(this).attr('data-status') == 0)
   })



   $('body').on("change", "#expense_cat_add_admin", function () {

      var baseUrl = window.location.origin;
      var id = this.value
      $.ajax({
         type: 'get',
         url: baseUrl + "/expense/cattypelist/" + id,
         dataType: 'json',
         success: function (res) {

            $('#type_id').html('')

            $.each(res.data, function (index, value) {
               $('#type_id').append('<option value=' + value.id + '>' + value.type_name + '</option>')
            })

            $('.default-select').selectpicker('refresh');

         }
      })
   })




   // WebPOS Service Filtering System (Search + Job Sub-Type)
   window.selectedPos2JobTypeFilter = 'all';

   window.filterPosServices = function () {
      let search_query = ($('#service_pos_search').val() || '').trim().toLowerCase();
      let jtFilterId = String(window.selectedPos2JobTypeFilter || 'all');

      let cards = document.querySelectorAll('#pos_service .pos-service-item, #pos_service .services');
      let visibleCount = 0;
      for (var i = 0; i < cards.length; i++) {
         let card = cards[i];
         let serviceName = (card.getAttribute('data-name') || card.textContent || '').toLowerCase();
         let jtName = (card.getAttribute('data-job-type-name') || '').toLowerCase();
         let itemJtId = String(card.getAttribute('data-job-type-id') || '');

         let matchesSearch = !search_query || serviceName.includes(search_query) || (jtName && jtName.includes(search_query));
         let matchesJobType = (jtFilterId === 'all') || (itemJtId === jtFilterId);

         if (matchesSearch && matchesJobType) {
            card.classList.remove("is-hidden");
            visibleCount++;
         } else {
            card.classList.add("is-hidden");
         }
      }

      let emptyNotice = document.getElementById('pos_no_matching_services');
      if (cards.length > 0) {
         if (visibleCount === 0) {
            if (!emptyNotice) {
               $('#pos_service').append('<div id="pos_no_matching_services" class="p-4 text-center w-100 text-muted"><i class="fas fa-search me-1"></i> No services found matching the selected filter</div>');
            } else {
               emptyNotice.style.display = 'block';
            }
         } else if (emptyNotice) {
            emptyNotice.style.display = 'none';
         }
      }
   };

   $(document).on("input keyup search change", "#service_pos_search", function () {
      let search_query = (this.value || '').trim().toLowerCase();
      if (search_query.length > 0) {
         $('#pos_search_clear').show();
      } else {
         $('#pos_search_clear').hide();
      }
      window.filterPosServices();
   });

   $(document).on("click", "#pos_search_clear", function () {
      $('#service_pos_search').val('').trigger('input').focus();
   });

   $(document).on("keydown", "#service_pos_search", function (e) {
      if (e.key === "Escape") {
         $(this).val('').trigger('input');
      }
   });

   $('body').on("change", "#pos_store_id", async function () {
      if ($('#is_pos2').val() === '1') return;


      await clearcart();

      var storeid = $('#pos_store_id').val()
      var baseUrl = window.location.origin;
      await $.ajax({
         type: 'get',
         url: baseUrl + "/admin/customerlist/" + storeid,
         dataType: 'json',
         success: function (res) {
            window.POS_CUSTOMER_LIST = res.customerList || [];
            $('#single-select').prop('disabled', false);
            if (res.customerList.length < 1) {
               $('#single-select').html('<option value="0" selected disabled >No Customers Registered in Selected Store</option>');
            } else {
               $('#single-select').html('<option value="0" selected disabled >Select Customer *</option>');
            }
            $.each(res.customerList, function (index, value) {
               var extra = value.number || value.store_name || '';
               var extraText = extra ? ' (' + extra + ')' : '';
               $('#single-select').append(
                  '<option value="' + value.id + '" data-customer-type="' + (value.customer_type || 'Counter & Counter') + '" data-address="' + (value.address || '') + '" data-city="' + (value.city || '') + '" data-state="' + (value.state || '') + '" data-zipcode="' + (value.zipcode || '') + '">' +
                  value.name + extraText +
                  '</option>'
               );
            });
            $('#single-select').val('0');
            if (typeof window.syncPosCustomerDisplay === 'function') {
               window.syncPosCustomerDisplay('0');
            }
            $('#coupon_storlist_update').val(storeid);
         }
      })


      await $.ajax({
         type: 'get',
         url: baseUrl + "/admin/servicelist/" + storeid,
         dataType: 'json',
         success: function (res) {
            $('#pos_service').html('')
            var activeSize = res.pos_image_size || $('#pos_image_size').val() || 'medium';
            $('#pos_image_size').val(activeSize);
            $('#pos_service')
               .removeClass('pos-img-size-small pos-img-size-medium pos-img-size-large')
               .addClass('pos-img-size-' + activeSize);

            if (res.service_list.length < 1) {
               $('#pos_service').html('<div class="p-2 center"><div class=""><div class="card-body p-2 "> <h3 class="text-center text-danger">Not listed any services yet</h3> </div></div></div>')
            } else {
               $.each(res.service_list, function (index, value) {
                  var pcsBadge = (value.no_of_items && parseInt(value.no_of_items) > 1)
                     ? '<span class="position-absolute top-0 end-0 badge bg-primary text-white m-1 rounded-pill shadow-sm" style="z-index: 2; font-size: 0.7rem;">' + value.no_of_items + ' Pcs</span>'
                     : '';
                  var imgUrl = value.pos_image_url || ('../../uploads/' + activeSize + '/' + encodeURIComponent(value.image || ''));
                  $('#pos_service').append(
                     '<a href="#" class="pos-service-item services text-decoration-none" data-name="' + (value.name || '').toLowerCase() + '" data-bs-toggle="modal" data-bs-target="#service_type_model" data-id="' + value.id + '">' +
                     '<div class="card h-100 shadow-sm border rounded-3 text-center overflow-hidden pos-service-card position-relative">' +
                     pcsBadge +
                     '<div class="ratio ratio-1x1 bg-light position-relative">' +
                     '<img src="' + imgUrl + '" class="card-img-top w-100 h-100 pos-service-img" onerror="this.style.display=\'none\'; this.nextElementSibling.classList.remove(\'d-none\'); this.nextElementSibling.classList.add(\'d-flex\');" alt="' + value.name + '">' +
                     '<div class="pos-service-fallback-icon position-absolute top-0 start-0 w-100 h-100 align-items-center justify-content-center text-primary fs-3 d-none"><i class="fa fa-tshirt"></i></div>' +
                     '</div>' +
                     '<div class="card-body p-2 d-flex align-items-center justify-content-center">' +
                     '<h6 class="card-title m-0 fw-bold text-dark fs-7 pos-service-name" title="' + value.name + '">' + value.name + '</h6>' +
                     '</div>' +
                     '</div>' +
                     '</a>'
                  );
               })
            }

            window.filterPosServices();
         }
      })


      await $.ajax({
         type: 'get',
         url: baseUrl + "/admin/addonlist/" + storeid,
         dataType: 'json',
         success: function (res) {
            $('#POS_addons').html('')
            $('#POS_tax_percent').html('<p class="mb-0 mx-2 " id="POS_tax_percent"><small> Tax (' + res.cart.tax + ' %) : </small></p>')
            if (res.override_rate_percent !== undefined && res.override_rate_percent !== null) {
               $('#pos_override_rate_percent').val(res.override_rate_percent);
            }
            if (res.show_pos_addon_total !== undefined && typeof window.applyPosAddonTotalVisibility === 'function') {
               window.applyPosAddonTotalVisibility(res.show_pos_addon_total);
            }

            if (res.addon_list.length < 1) {
               $('#POS_addons').html('<div class="p-3 text-center w-100"><h5 class="text-danger">No addon List Found</h5></div>')
            }
            $.each(res.addon_list, function (index, value) {
               const defPrice = (Number(value.price) || 0).toFixed(2);
               $('#POS_addons').append(`
                 <div class="col-md-6">
                   <div class="card h-100 border p-2 mb-0 d-flex flex-row align-items-center justify-content-between rounded-3 addon-clickable pos-addon-modal-card" data-id="${value.id}">
                     <label class="d-flex align-items-center gap-2 mb-0 flex-grow-1 cursor-pointer" for="update_customer_read_${value.id}" role="button">
                       <input class="form-check-input m-0 pos-addon-checkbox" type="checkbox"
                              id="update_customer_read_${value.id}"
                              name="addon" value="${value.id}"
                              data-addon-name="${value.addon}"
                              data-default-price="${defPrice}">
                       <div>
                         <h6 class="mb-0 fw-semibold text-dark">${value.addon}</h6>
                         <small class="text-muted">Default: $${defPrice}</small>
                       </div>
                     </label>
                     <div class="d-flex align-items-center ms-2 flex-shrink-0">
                       <div class="pos-stepper pos-stepper-addon">
                         <button type="button" class="pos-stepper-btn pos-stepper-btn-minus" tabindex="-1" aria-label="Decrease addon amount"></button>
                         <input type="number" class="pos-stepper-input pos-modal-addon-price"
                                name="addon_price_${value.id}" id="pos_addon_price_${value.id}"
                                data-addon-id="${value.id}" data-default-price="${defPrice}"
                                value="${defPrice}" min="0" step="0.25" title="Unit Addon Amount">
                         <button type="button" class="pos-stepper-btn pos-stepper-btn-plus" tabindex="-1" aria-label="Increase addon amount"></button>
                       </div>
                     </div>
                   </div>
                 </div>
               `);
            });
            if (typeof window.syncPosAddonsUI === 'function') {
               window.syncPosAddonsUI(res.cart ? res.cart.addon_id : '0', res.cart ? res.cart.addon_price : 0, []);
            }


         }
      })

      if (typeof updatePosReadyScheduleUI === 'function') {
         let currentOrderType = $('#pos_order_type').val() || 'Counter & Counter';
         let isDel = isPosDeliveryOrderType(currentOrderType);
         if (isDel && !window.isPosDeliveryScheduleManual) {
            updatePosReadyScheduleUI('#POS_delivery_date', '#POS_delivery_time', '#btn_auto_ready_schedule', $('#POS_order_date').val(), false);
         } else if (!isDel && !window.isPosPickupScheduleManual) {
            updatePosReadyScheduleUI('#POS_pickup_date', '#POS_pickup_time', '#btn_auto_pickup_schedule', $('#POS_order_date').val(), false);
         }
      }
   })

   function applyCustomerTypeToPos(rawType) {
      if (!rawType) return;
      var $select = $('#edit_pos_order_type').length ? $('#edit_pos_order_type') : $('#pos_order_type');
      if (!$select.length) return;

      var clean = String(rawType).trim();
      var norm = clean.replace(/\b(Counter|Route)\s*[-]\s*(Counter|Route)\b/gi, function(m, a, b) { return a + ' • ' + b; })
                      .replace(/\s*([•&–—]|\s-\s)\s*/g, ' • ')
                      .replace(/^([CR])\s*[-•&]\s*([CR])$/i, function(m, a, b) {
                         return a.toUpperCase() + ' • ' + b.toUpperCase();
                      });

      var matchedVal = null;

      // 1. Exact value match or normalized match against option value
      $select.find('option').each(function () {
         var v = $(this).val();
         if (!v) return;
         if (v.toLowerCase() === clean.toLowerCase() || v.toLowerCase() === norm.toLowerCase()) {
            matchedVal = v;
            return false;
         }
      });

      // 2. data-code match or option text match
      if (!matchedVal) {
         $select.find('option').each(function () {
            var code = $(this).attr('data-code');
            var text = $(this).text().trim();
            if (code && (code.toLowerCase() === clean.toLowerCase() || code.toLowerCase() === norm.toLowerCase())) {
               matchedVal = $(this).val();
               return false;
            }
            if (text && (text.toLowerCase() === clean.toLowerCase() || text.toLowerCase() === norm.toLowerCase())) {
               matchedVal = $(this).val();
               return false;
            }
         });
      }

      // 3. Canonical code mappings
      if (!matchedVal) {
         var codeMap = {
            'c • c': 'counter • counter',
            'c • r': 'counter • route',
            'r • r': 'route • route',
            'r • c': 'route • counter'
         };
         var targetKey = codeMap[norm.toLowerCase()] || norm.toLowerCase();
         $select.find('option').each(function () {
            var v = ($(this).val() || '').toLowerCase();
            var c = ($(this).attr('data-code') || '').toLowerCase();
            if (v.includes(targetKey) || c.includes(targetKey)) {
               matchedVal = $(this).val();
               return false;
            }
         });
      }

      if (matchedVal) {
         $select.val(matchedVal);
         $select.trigger('change');
         var isEdit = $('#edit_pos_order_type').length > 0;
         updatePosScheduleGroupsVisibility(matchedVal, isEdit);
      }
   }
   window.applyCustomerTypeToPos = applyCustomerTypeToPos;

   function isPosRoutePickup(orderType) {
      if (!orderType) return false;
      if (typeof window.OrderTypes !== 'undefined' && typeof window.OrderTypes.hasPickup === 'function') {
         return window.OrderTypes.hasPickup(orderType);
      }
      var str = String(orderType).trim();
      var norm = str.replace(/\b(Counter|Route)\s*[-]\s*(Counter|Route)\b/gi, function(m, a, b) { return a + ' • ' + b; })
                    .replace(/\s*([•&–—]|\s-\s)\s*/g, ' • ')
                    .replace(/^([CR])\s*[-•&]\s*([CR])$/i, function(m, a, b) {
                       return a.toUpperCase() + ' • ' + b.toUpperCase();
                    });
      var pickupList = [
         'Route • Route', 'Route • Counter', 'R • R', 'R • C',
         'Route & Route', 'Route & Counter', 'R & R', 'R & C',
         'Pick-up • Delivery', 'Pick-up • Counter', 'Pick-up & Delivery', 'Pick-up & Counter',
         'Store collection • Store delivery', 'Store collection • Customer pick-up',
         'Store collection & Store delivery', 'Store collection & Store pickup'
      ];
      return pickupList.includes(norm) || pickupList.includes(str);
   }
   window.isPosRoutePickup = isPosRoutePickup;

   function isPosRouteDelivery(orderType) {
      if (!orderType) return false;
      if (typeof window.OrderTypes !== 'undefined' && typeof window.OrderTypes.hasDelivery === 'function') {
         return window.OrderTypes.hasDelivery(orderType);
      }
      var str = String(orderType).trim();
      var norm = str.replace(/\b(Counter|Route)\s*[-]\s*(Counter|Route)\b/gi, function(m, a, b) { return a + ' • ' + b; })
                    .replace(/\s*([•&–—]|\s-\s)\s*/g, ' • ')
                    .replace(/^([CR])\s*[-•&]\s*([CR])$/i, function(m, a, b) {
                       return a.toUpperCase() + ' • ' + b.toUpperCase();
                    });
      var deliveryList = [
         'Route • Route', 'Counter • Route', 'R • R', 'C • R',
         'Route & Route', 'Counter & Route', 'R & R', 'C & R',
         'Counter • Delivery', 'Counter & Delivery', 'Pick-up • Delivery', 'Pick-up & Delivery',
         'Customer drop-off • Store delivery', 'Customer drop-off & Store delivery',
         'Store collection • Store delivery', 'Store collection & Store delivery'
      ];
      return deliveryList.includes(norm) || deliveryList.includes(str);
   }
   window.isPosRouteDelivery = isPosRouteDelivery;

   function isPosDeliveryOrderType(orderType) {
      return isPosRouteDelivery(orderType);
   }
   window.isPosDeliveryOrderType = isPosDeliveryOrderType;


   $('body').on("change", "#single-select", async function () {
      var id = this.value;
      if (!id || id === '0') {
         if (typeof window.updatePosCustomerIntelligence === 'function') {
            window.updatePosCustomerIntelligence({ total_orders: 0, unpaid_orders: 0, unpaid_amount: 0, memo: '' });
         }
         return;
      }

      // Fast-path: read data-customer-type directly from the selected option for instant zero-latency UI update
      var selectedOption = $(this).find('option:selected');
      var fastCustomerType = selectedOption.attr('data-customer-type');
      if (fastCustomerType) {
         applyCustomerTypeToPos(fastCustomerType);
      }

      var baseUrl = window.location.origin;
      $.ajax({
         type: 'get',
         url: baseUrl + "/admin/newcustomerid/" + id,
         dataType: 'json',
         success: function (res) {
            if (res && res.stats && typeof window.updatePosCustomerIntelligence === 'function') {
               window.updatePosCustomerIntelligence(res.stats);
            }
            if (res && res.customer_type) {
               applyCustomerTypeToPos(res.customer_type);
            }
         }
      });
   });

   $(document).on("click", ".pos-service-item, .services, #POS_service, [data-bs-target='#service_type_model']", function (e) {
      if ($('#is_pos2').val() === '1') return;
      let $item = $(this).closest('.pos-service-item, .services, [data-id]');
      let id = $item.attr('data-id') || $(this).attr('data-id');
      if (!id) return;

      var isEdit = $('#edit_service_pos_cart_submit').length > 0 || $('#pos_order_id[name="order_id"]').length > 0;
      var storeEl = $('#pos_store_id');
      if (!isEdit && storeEl.length > 0) {
         var storeVal = storeEl.val() || $('#pos_staff_store_id').val();
         if (!storeVal || storeVal === '0') {
            toastr.warning('Please Select Store First');
            e.preventDefault();
            e.stopPropagation();
            return false;
         }
      }

      var baseUrl = window.location.origin;
      $('#pos_servicetypeselect').html(
         '<div class="text-center py-4">' +
         '<div class="spinner-border spinner-border-sm text-primary me-2" role="status"></div>' +
         '<span class="text-muted">Loading service types...</span>' +
         '</div>'
      );

      $.ajax({
         type: 'get',
         url: baseUrl + "/admin/getservicetype/" + id,
         dataType: 'json',
         success: function (res) {
            $('#pos_servicetypeselect').html('');
            $('#POS_serviceid1').attr('value', res.serviceid).val(res.serviceid);

            if (!res.data || res.data.length === 0) {
               $('#pos_servicetypeselect').html(
                  '<div class="text-center py-4 text-muted">' +
                  '<i class="fa fa-info-circle text-secondary mb-2" style="font-size:24px; display:block;"></i>' +
                  'No service types configured for this service.' +
                  '</div>'
               );
               return;
            }

            var symbol = (res.accessdata && res.accessdata.symbol) ? res.accessdata.symbol : '$';
            var plac = (res.accessdata && typeof res.accessdata.plac !== 'undefined') ? res.accessdata.plac : 0;

            $.each(res.data, function (index, value) {
               var isFirst = (index === 0) ? 'checked' : '';
               var formattedPrice = (plac == 0)
                  ? (symbol + ' ' + value.price)
                  : (value.price + ' ' + symbol);

               var itemsCount = parseInt(value.items) || 1;
               var itemsText = itemsCount + (itemsCount === 1 ? ' item' : ' items');

               var mins = parseInt(value.ready_time) || 0;
               var readyTimeText = '';
               if (mins >= 1440) {
                  var days = Math.round((mins / 1440) * 10) / 10;
                  readyTimeText = days + (days === 1 ? ' day' : ' days');
               } else if (mins >= 60) {
                  var hours = Math.round((mins / 60) * 10) / 10;
                  readyTimeText = hours + (hours === 1 ? ' hr' : ' hrs');
               } else {
                  readyTimeText = mins + ' min';
               }

               var itemHtml =
                  '<div class="pos-service-type-row mb-2 p-2 border rounded d-flex align-items-center justify-content-between" style="cursor: pointer; background: #fafafa; transition: background 0.15s ease;">' +
                  '<div class="form-check mb-0 d-flex align-items-center flex-grow-1" style="cursor: pointer;">' +
                  '<input class="form-check-input me-3" type="radio" name="servicetype" id="st_radio_' + value.id + '" value="' + value.id + ',' + value.price + ',' + value.servicetype + '" ' + isFirst + ' required style="cursor: pointer; min-width: 18px; min-height: 18px;">' +
                  '<label class="form-check-label flex-grow-1 d-flex justify-content-between align-items-center mb-0 cursor-pointer flex-wrap gap-2" for="st_radio_' + value.id + '" style="cursor: pointer; font-size: 14px; font-weight: 500;">' +
                  '<div class="d-flex align-items-center flex-wrap gap-2">' +
                  '<span class="text-dark fw-bold">' + value.servicetype + '</span>' +
                  '<span class="badge bg-light text-secondary border"><i class="fas fa-layer-group me-1"></i>' + itemsText + '</span>' +
                  '<span class="badge bg-light text-secondary border"><i class="fas fa-clock me-1"></i>' + readyTimeText + '</span>' +
                  '</div>' +
                  '<span class="badge bg-primary text-white font-weight-bold px-2 py-1" style="font-size: 13px;">' + formattedPrice + '</span>' +
                  '</label>' +
                  '</div>' +
                  '</div>';

               $('#pos_servicetypeselect').append(itemHtml);
            });
         },
         error: function (xhr, status, err) {
            console.error('Error fetching service types:', err);
            $('#pos_servicetypeselect').html(
               '<div class="text-center py-4 text-danger">' +
               '<i class="fa fa-exclamation-triangle mb-2" style="font-size:24px; display:block;"></i>' +
               'Failed to load service types. Please try again.' +
               '</div>'
            );
         }
      });
   });

   $(document).on("click", ".pos-service-type-row", function (e) {
      if (!$(e.target).is('input[type="radio"]')) {
         $(this).find('input[type="radio"]').prop('checked', true).trigger('change');
      }
   });

   window.GARMENT_COLOR_HEX_MAP = {
      'black': '#000000',
      'white': '#FFFFFF',
      'gray': '#808080',
      'charcoal': '#36454F',
      'navy': '#000080',
      'blue': '#2563EB',
      'light blue': '#93C5FD',
      'red': '#DC2626',
      'burgundy': '#800020',
      'pink': '#F472B6',
      'purple': '#800080',
      'lavender': '#E6E6FA',
      'green': '#16A34A',
      'olive': '#808000',
      'yellow': '#EAB308',
      'orange': '#F97316',
      'brown': '#8B4513',
      'beige': '#F5F5DC',
      'cream': '#FFFDD0',
      'khaki': '#C3B091',
      'multi-color': 'linear-gradient(135deg, #ef4444, #eab308, #22c55e, #3b82f6)',
      'other': '#94A3B8',
      'unknown': '#64748B'
   };

   window.getGarmentColorHex = function (name) {
      if (!name) return null;
      var lower = String(name).trim().toLowerCase();
      return window.GARMENT_COLOR_HEX_MAP[lower] || (name.startsWith('#') ? name : null);
   };

   function renderCartRowHTML(value, isEdit, orderId, loginas) {
      var isCustomerDisabled = (loginas === 0 || loginas === '0');
      var canOverridePrice = !isCustomerDisabled && ($('#can_override_pos_price_discount').val() !== '0');
      var isRateDisabled = !canOverridePrice;
      var brandColorDisabledAttr = isCustomerDisabled ? 'disabled' : '';
      var rateReadonly = isRateDisabled ? 'readonly' : '';
      var rateDisabledAttr = isRateDisabled ? 'disabled' : '';
      var rateStepperClass = isRateDisabled ? 'pos-stepper is-readonly' : 'pos-stepper';
      var valueId = isEdit ? 'edit_POSservice_item_value' : 'POSservice_item_value';
      var resetClass = isEdit ? 'edit_reset_service_rate' : 'reset_service_rate';
      var priceId = isEdit ? 'edit_POSservice_type_price' : 'POSservice_type_price';
      var qtyId = isEdit ? 'edit_POSservice_type_quntity' : 'POSservice_type_quntity';
      var delId = isEdit ? 'edit_remove_service_list' : 'remove_service_list';
      var orderAttr = isEdit ? (' data-order_id="' + orderId + '"') : '';
      var pcsBadge = (value.no_of_items && parseInt(value.no_of_items) > 1)
         ? (' <span class="badge bg-secondary text-white ms-1" style="font-size:0.75rem;">' + value.no_of_items + ' Pcs</span>')
         : '';
      var itemValDisplay = (value.item_value && parseFloat(value.item_value) > 0) ? value.item_value : '';
      var origRate = (value.original_rate && parseFloat(value.original_rate) > 0) ? value.original_rate : value.service_type_price;
      var resetBtnHtml = isRateDisabled ? '' : (
         '<button type="button" class="btn btn-outline-secondary p-0 d-inline-flex align-items-center justify-content-center ' + resetClass + '" style="width: 26px; height: 30px;" data-id="' + value.id + '" data-original-rate="' + origRate + '"' + orderAttr + ' title="Reset to original rate (' + parseFloat(origRate || 0).toFixed(2) + ')">' +
         '<i class="fa fa-undo" style="font-size: 11px;"></i>' +
         '</button>'
      );
      var brandLabel = (value.brand_label && String(value.brand_label).trim()) ? String(value.brand_label).trim() : '';
      var brandBtnClass = brandLabel ? 'btn-primary' : 'btn-outline-secondary';
      var brandBtnText = brandLabel || 'Brand';
      var brandTitle = brandLabel
         ? (brandLabel + ' (' + (value.brand_category || '') + ' +' + (value.brand_upcharge_percent || 0) + '% / ' + (value.brand_price_multiplier || 1) + 'x)')
         : 'Select Brand';

      var primColor = (value.primary_color && String(value.primary_color).trim()) ? String(value.primary_color).trim() : '';
      var secColor = (value.secondary_color && String(value.secondary_color).trim()) ? String(value.secondary_color).trim() : '';
      var pattern = (value.garment_pattern && String(value.garment_pattern).trim()) ? String(value.garment_pattern).trim() : 'Solid';
      var genderOpts = (Array.isArray(window.POS_GENDER_OPTIONS) && window.POS_GENDER_OPTIONS.length > 0)
         ? window.POS_GENDER_OPTIONS
         : [
            { id: 1, fullname: 'Men', code: 'M', description: "Men's garments", status: 'active' },
            { id: 2, fullname: 'Women', code: 'W', description: "Women's garments", status: 'active' },
            { id: 3, fullname: 'None', code: 'N', description: 'No specific gender / unisex', status: 'active' }
         ];
      var resolveGenderOpt = function (raw) {
         var s = String(raw || '').trim().toLowerCase();
         var alias = s === 'male' ? 'men' : (s === 'female' ? 'women' : s);
         if (alias) {
            for (var i = 0; i < genderOpts.length; i++) {
               var g = genderOpts[i];
               if (String(g.fullname || '').trim().toLowerCase() === alias || String(g.code || '').trim().toLowerCase() === alias) {
                  return g;
               }
            }
         }
         for (var j = 0; j < genderOpts.length; j++) {
            var gn = genderOpts[j];
            if (String(gn.fullname || '').trim().toLowerCase() === 'none' || String(gn.code || '').trim().toUpperCase() === 'N') {
               return gn;
            }
         }
         return genderOpts[0];
      };
      var getGenderBadgeCls = function (code) {
         var c = String(code || '').trim().toUpperCase();
         if (c === 'M') return 'bg-primary-subtle text-primary';
         if (c === 'W') return 'bg-danger-subtle text-danger';
         if (c === 'N') return 'bg-secondary-subtle text-secondary';
         return 'bg-info-subtle text-info';
      };
      var getGenderBtnStateCls = function (code) {
         var c = String(code || '').trim().toUpperCase();
         if (c === 'M') return 'is-male';
         if (c === 'W') return 'is-female';
         if (c === 'N') return '';
         return 'is-custom';
      };

      var resolvedG = resolveGenderOpt(value.gender);
      var itemGender = resolvedG ? String(resolvedG.fullname || 'None') : 'None';
      var genderShort = resolvedG ? String(resolvedG.code || 'N') : 'N';
      var genderStateClass = getGenderBtnStateCls(genderShort);

      var colorTitle = primColor
         ? (primColor + (secColor ? (' / ' + secColor) : '') + (pattern ? (' • ' + pattern) : ''))
         : ('Select Color & Pattern: ' + pattern);

      var colorAndPatternLabel = primColor ? (primColor + ' • ' + pattern) : ('Color • ' + pattern);

      var colorBtnClass = primColor ? 'has-color' : '';
      var primHex = window.getGarmentColorHex(primColor) || (value.service_color || '#000000');
      var secHex = window.getGarmentColorHex(secColor);

      var colorSwatchesHtml = '';
      if (primColor) {
         colorSwatchesHtml = '<span class="rounded-circle d-inline-block border flex-shrink-0" style="width: 12px; height: 12px; background: ' + primHex + ';"></span>';
         if (secColor && secHex) {
            colorSwatchesHtml += '<span class="rounded-circle d-inline-block border flex-shrink-0" style="width: 10px; height: 10px; margin-left: -5px; background: ' + secHex + ';"></span>';
         }
         colorSwatchesHtml += '<span class="pos-color-label text-truncate ms-1" style="max-width: 115px;">' + colorAndPatternLabel + '</span>';
      } else {
         colorSwatchesHtml = '<i class="fa fa-palette me-1"></i><span class="pos-color-label text-truncate" style="max-width: 115px;">' + colorAndPatternLabel + '</span>';
      }

      var colorBtnHtml = '<button type="button" class="btn btn-xs pos-btn-color ' + colorBtnClass + ' px-2 py-1 text-truncate d-inline-flex align-items-center" style="max-width: 145px; font-size: 11px;" data-id="' + value.id + '" data-primary-color="' + primColor.replace(/"/g, '&quot;') + '" data-secondary-color="' + secColor.replace(/"/g, '&quot;') + '" data-pattern="' + pattern.replace(/"/g, '&quot;') + '" data-gender="' + itemGender.replace(/"/g, '&quot;') + '" data-brand-id="' + (value.brand_id || 0) + '" data-brand-label="' + brandLabel.replace(/"/g, '&quot;') + '" data-original-rate="' + origRate + '"' + orderAttr + ' title="' + colorTitle.replace(/"/g, '&quot;') + '" ' + brandColorDisabledAttr + '>' +
         colorSwatchesHtml +
         '</button>';

      var genderMenuItemsHtml = '';
      for (var gi = 0; gi < genderOpts.length; gi++) {
         var gOpt = genderOpts[gi];
         var gFull = String(gOpt.fullname || '');
         var gCode = String(gOpt.code || '');
         var gDesc = String(gOpt.description || gFull);
         var isAct = gFull.toLowerCase() === itemGender.toLowerCase();
         genderMenuItemsHtml += '<li><button type="button" class="dropdown-item pos-gender-option d-flex align-items-center gap-2' + (isAct ? ' active' : '') + '" data-value="' + gFull.replace(/"/g, '&quot;') + '" data-code="' + gCode.replace(/"/g, '&quot;') + '" title="' + gDesc.replace(/"/g, '&quot;') + '"><span class="badge ' + getGenderBadgeCls(gCode) + '">' + gCode + '</span><span>' + gFull + '</span></button></li>';
      }

      var genderDropdownHtml = '<div class="dropdown d-inline-block pos-gender-dropdown" data-id="' + value.id + '" data-gender="' + itemGender.replace(/"/g, '&quot;') + '"' + orderAttr + '>' +
         '<button type="button" class="btn btn-xs dropdown-toggle pos-gender-btn ' + genderStateClass + '" aria-expanded="false" title="' + itemGender.replace(/"/g, '&quot;') + '" ' + brandColorDisabledAttr + '>' +
         '<span class="pos-gender-code">' + genderShort + '</span>' +
         '</button>' +
         '<ul class="dropdown-menu dropdown-menu-start pos-gender-menu shadow-sm py-1">' +
         genderMenuItemsHtml +
         '</ul>' +
         '</div>';

      var activePos2JtId = Number($('#pos2_active_job_type_id').val() || 0);
      var rowServiceTypeId = Number(value.service_type_id || 0);
      var rowServiceTypeName = String(value.service_type_name || '').trim();
      var showRowSubTypeTag = Boolean(
         rowServiceTypeName &&
         activePos2JtId > 0 &&
         rowServiceTypeId > 0 &&
         rowServiceTypeId !== activePos2JtId
      );
      var escapedSubTypeName = rowServiceTypeName
         .replace(/&/g, '&amp;')
         .replace(/</g, '&lt;')
         .replace(/>/g, '&gt;')
         .replace(/"/g, '&quot;');
      var rowJobTypeBadgeHtml = showRowSubTypeTag
         ? ('<span class="badge bg-info-subtle text-info rounded-pill pos2-cart-subtype-badge" title="' + escapedSubTypeName + '">' + escapedSubTypeName + '</span>')
         : '';

      var parsedRowAddons = [];
      try {
         if (value.addons_json) {
            var rawA = (typeof value.addons_json === 'string') ? JSON.parse(value.addons_json) : value.addons_json;
            if (Array.isArray(rawA)) {
               parsedRowAddons = rawA.filter(function (a) { return a && (a.name || a.addon); });
            }
         }
      } catch (_) { parsedRowAddons = []; }

      var currSym = $('input[name="sym"]').val() || '$';
      var addonsJsonAttr = JSON.stringify(parsedRowAddons).replace(/'/g, '&#39;');
      var addonsBtnInner = '';
      var addonsTooltip = 'Add addons to this item';
      if (parsedRowAddons.length > 0) {
         var visibleNames = parsedRowAddons.slice(0, 2).map(function (a) {
            return String(a.name || a.addon || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
         }).join(', ');
         var hiddenCount = Math.max(0, parsedRowAddons.length - 2);
         addonsTooltip = parsedRowAddons.map(function (a) {
            return (a.name || a.addon || '') + ' (' + currSym + Number(a.price || 0).toFixed(2) + ')';
         }).join(', ');
         addonsBtnInner = '<i class="fa fa-puzzle-piece me-1"></i><span class="pos-item-addons-names">' + visibleNames + '</span>' +
            (hiddenCount > 0 ? ('<span class="badge bg-primary text-white ms-1 pos-item-addons-more">+' + hiddenCount + '</span>') : '');
      } else {
         addonsBtnInner = '<i class="fa fa-plus me-1"></i><span>Addons</span>';
      }

      var itemAddonsBtnHtml = '<button type="button" class="btn btn-xs pos-item-addons-btn ' + (parsedRowAddons.length > 0 ? 'has-addons' : '') + '" data-id="' + value.id + '" data-job-type-id="' + (value.service_type_id || '') + '" data-item-name="' + String(value.service_name || '').replace(/"/g, '&quot;') + '" data-qty="' + (value.service_quntity || 1) + '" data-addons=\'' + addonsJsonAttr + '\'' + orderAttr + ' title="' + addonsTooltip.replace(/"/g, '&quot;') + '" ' + brandColorDisabledAttr + '>' +
         addonsBtnInner +
         '</button>';

      var rowRateNum = Number(value.service_type_price) || 0;
      var rowQtyNum = Number(value.service_quntity) || 0;
      var rowValNum = Math.max(0, parseFloat(value.item_value) || 0);
      var rowUnitAddons = parsedRowAddons.reduce(function (sum, a) { return sum + Math.max(0, Number(a.price) || 0); }, 0);
      var rowAddonTotal = parsedRowAddons.length > 0
         ? Number((rowUnitAddons * rowQtyNum).toFixed(2))
         : Math.max(0, Number(value.addon_price) || 0);
      var rowLineTotal = Number(((rowRateNum * rowQtyNum) + rowAddonTotal).toFixed(2));
      var rowTotalTooltip = 'Rate: ' + currSym + rowRateNum.toFixed(2) + ' × ' + rowQtyNum +
         (rowAddonTotal > 0 ? (' + Addons: ' + currSym + rowAddonTotal.toFixed(2)) : '') +
         (rowValNum > 0 ? (' (Declared Value: ' + currSym + rowValNum.toFixed(2) + ')') : '');

      return '<tr>' +
         '<td>' +
         '<div class="pos-cart-service-info">' +
         '<span class="pos-cart-item-title" title="' + (value.service_name || '') + '">' + (value.service_name || '') + pcsBadge + '</span>' +
         '<div class="d-flex align-items-center gap-1 flex-wrap mt-1">' +
         rowJobTypeBadgeHtml +
         genderDropdownHtml +
         itemAddonsBtnHtml +
         '</div>' +
         '</div>' +
         '</td>' +
         '<td class="text-center">' +
         '<button type="button" class="btn btn-xs ' + brandBtnClass + ' px-2 py-1 text-truncate pos-btn-brand" style="max-width: 85px; font-size: 11px;" data-id="' + value.id + '" data-brand-id="' + (value.brand_id || 0) + '" data-brand-label="' + brandLabel.replace(/"/g, '&quot;') + '" data-primary-color="' + primColor.replace(/"/g, '&quot;') + '" data-secondary-color="' + secColor.replace(/"/g, '&quot;') + '" data-pattern="' + pattern.replace(/"/g, '&quot;') + '" data-gender="' + itemGender.replace(/"/g, '&quot;') + '" data-original-rate="' + origRate + '"' + orderAttr + ' title="' + brandTitle.replace(/"/g, '&quot;') + '" ' + brandColorDisabledAttr + '>' +
         '<i class="fa fa-tag me-1"></i>' + brandBtnText +
         '</button>' +
         '</td>' +
         '<td class="text-center">' +
         colorBtnHtml +
         '</td>' +
         '<td class="text-center">' +
         '<div class="d-inline-flex align-items-center justify-content-center gap-1">' +
         '<input type="number" class="form-control pos-table-input" style="width: 72px; height: 30px !important;" value="' + itemValDisplay + '" placeholder="0.00" name="item_value" id="' + valueId + '" data-id="' + value.id + '" data-original-rate="' + origRate + '"' + orderAttr + ' min="0" step="0.25" ' + rateReadonly + '>' +
         resetBtnHtml +
         '</div>' +
         '</td>' +
         '<td class="text-center">' +
         '<div class="' + rateStepperClass + ' pos-stepper-rate">' +
         '<button type="button" class="pos-stepper-btn pos-stepper-btn-minus" ' + rateDisabledAttr + ' tabindex="-1"></button>' +
         '<input type="number" class="pos-stepper-input pos-table-input-price" value="' + value.service_type_price + '" name="service_type_price" id="' + priceId + '" data-id="' + value.id + '"' + orderAttr + ' min="0" step="0.25" ' + rateReadonly + '>' +
         '<button type="button" class="pos-stepper-btn pos-stepper-btn-plus" ' + rateDisabledAttr + ' tabindex="-1"></button>' +
         '</div>' +
         '</td>' +
         '<td class="text-center">' +
         '<div class="pos-stepper pos-stepper-qty">' +
         '<button type="button" class="pos-stepper-btn pos-stepper-btn-minus" tabindex="-1"></button>' +
         '<input type="number" class="pos-stepper-input pos-table-input-qty" id="' + qtyId + '" value="' + value.service_quntity + '" min="1" step="1" data-id="' + value.id + '"' + orderAttr + '>' +
         '<button type="button" class="pos-stepper-btn pos-stepper-btn-plus" tabindex="-1"></button>' +
         '</div>' +
         '</td>' +
         '<td class="text-end pe-2">' +
         '<span class="pos-cart-item-total fw-bold text-nowrap" data-id="' + value.id + '" title="' + rowTotalTooltip.replace(/"/g, '&quot;') + '">' + currSym + rowLineTotal.toFixed(2) + '</span>' +
         '</td>' +
         '<td class="text-center">' +
         '<a class="pos-btn-del" id="' + delId + '" data-id="' + value.id + '"' + orderAttr + ' title="Delete">' +
         '<i class="fa fa-trash"></i>' +
         '</a>' +
         '</td>' +
         '</tr>';
   }
   window.renderPosCartRowHTML = renderCartRowHTML;

   $(document).ready(function () {
      var baseUrl = window.location.origin;

      $("#add_service_pos_cart_submit").click(function (e) {
         e.preventDefault();
         $.ajax({
            type: 'POST',
            url: baseUrl + "/admin/addservicelist",
            data: $('#add_service_pos_cart').serialize(),
            success: function (res) {
               $('#service_type_model').modal('hide');
               $('#POS_gross_total').html(res.cart.gross_total.toFixed(2))
               $('#POS_sub_total').html(res.cart.sub_total.toFixed(2))
               $('#POS_addon_total').html(res.cart.addon_price.toFixed(2))
               $('#POS_coupon_total').html(res.cart.coupon_discount.toFixed(2))
               $('#POS_tax_total').html(res.cart.tax_amount.toFixed(2))

               $('#POS_service_added_list').html(' ')
               $.each(res.cartservice, function (index, value) {
                  $('#POS_service_added_list').append(renderCartRowHTML(value, false, null, res.loginas));
               })
               if (res.loginas == 0 || $('#can_override_pos_price_discount').val() === '0') {
                  $('input[name=service_type_price]').prop('readonly', true)
               }

               poscurrency()
            },

         });
      })

   });

   $(document).ready(function () {
      $('#edit_POS_order_date').attr('min', new Date().toLocaleDateString('en-CA'))
      var baseUrl = window.location.origin;

      $("#edit_service_pos_cart_submit").click(function (e) {
         e.preventDefault();
         $.ajax({
            type: 'POST',
            url: baseUrl + "/admin/editservicelist",
            data: $('#add_service_pos_cart').serialize(),
            success: function (res) {
               $('#service_type_model').modal('hide');
               $('#POS_paid_amount').html(res.order_date.paid_amount.toFixed(2))
               $('#POS_gross_total').html(res.order_date.gross_total.toFixed(2))
               $('#POS_sub_total').html(res.order_date.sub_total.toFixed(2))
               $('#POS_addon_total').html(res.order_date.addon_price.toFixed(2))
               $('#POS_coupon_total').html(res.order_date.coupon_discount.toFixed(2))
               $('#POS_tax_total').html(res.order_date.tax_amount.toFixed(2))


               $('#POS_service_added_list').html(' ')
               $.each(res.cartservice, function (index, value) {
                  $('#POS_service_added_list').append(renderCartRowHTML(value, true, res.order_date.id, res.loginas));
               })
               if (res.loginas == 0 || $('#can_override_pos_price_discount').val() === '0') {
                  $('input[name=service_type_price]').prop('readonly', true)
               }

               poscurrency()
            },

         });
      })

   });

   $(document).on("click", "#edit_remove_service_list", function () {
      let service_id = $(this).attr('data-id')
      let order_id = $(this).attr('data-order_id') || $('#pos_order_id').val() || $('#order_id').val() || $('input[name=order_id]').val();

      var baseUrl = window.location.origin;
      $.ajax({
         type: 'POST',
         url: baseUrl + "/admin/edit_removeservicelist",
         dataType: 'json',
         data: { service_id, order_id },
         success: function (res) {

            if (res == 400) {
               toastr.error('gross_total Less-than paid_amount')
            }

            $('#POS_paid_amount').html(res.order_date.paid_amount.toFixed(2))
            $('#POS_gross_total').html(res.order_date.gross_total.toFixed(2))
            $('#POS_sub_total').html(res.order_date.sub_total.toFixed(2))
            $('#POS_addon_total').html(res.order_date.addon_price.toFixed(2))
            $('#POS_coupon_total').html(res.order_date.coupon_discount.toFixed(2))
            $('#POS_tax_total').html(res.order_date.tax_amount.toFixed(2))

            $('#POS_service_added_list').html(' ')
            $.each(res.cartservice, function (index, value) {
               $('#POS_service_added_list').append(renderCartRowHTML(value, true, res.order_date.id, res.loginas));
            })
            if (res.loginas == 0 || $('#can_override_pos_price_discount').val() === '0') {
               $('input[name=service_type_price]').prop('readonly', true)
            }
            poscurrency()
         }
      })
   })

   $(document).on("click", "#remove_service_list", function () {
      let id = $(this).attr('data-id')
      var baseUrl = window.location.origin;
      $.ajax({
         type: 'get',
         url: baseUrl + "/admin/removeservicelist/" + id,
         dataType: 'json',
         success: function (res) {

            $('#POS_gross_total').html(res.cart.gross_total.toFixed(2))
            $('#POS_sub_total').html(res.cart.sub_total.toFixed(2))
            $('#POS_addon_total').html(res.cart.addon_price.toFixed(2))
            $('#POS_coupon_total').html(res.cart.coupon_discount.toFixed(2))
            $('#POS_tax_total').html(res.cart.tax_amount.toFixed(2))
            $('#POS_service_added_list').html(' ')
            $.each(res.cartservice, function (index, value) {
               $('#POS_service_added_list').append(renderCartRowHTML(value, false, null, res.loginas));
            })
            if (res.loginas == 0 || $('#can_override_pos_price_discount').val() === '0') {
               $('input[name=service_type_price]').prop('readonly', true)
            }
            poscurrency()
         }
      })
   })

   $(document).on("change", "#POS_service_color", function () {
      let id = $(this).attr('data-id')
      let color = $(this).val()
      var baseUrl = window.location.origin;
      $.ajax({
         type: 'post',
         url: baseUrl + "/admin/color",
         data: { id: id, color: color },
         dataType: 'json',
         success: function (res) {

         }
      })
   })

   // ==========================================
   // POS Ready Schedule Automated Engine
   // ==========================================
   window.isPosDeliveryScheduleManual = false;
   window.isPosPickupScheduleManual = false;
   window.isPosReadyScheduleManual = false;
   window.isPosEditReadyScheduleManual = false;

   function updatePosScheduleGroupsVisibility(orderType, isEdit) {
      if (typeof isEdit === 'undefined') {
         isEdit = $('#edit_pos_order_type').length > 0;
      }
      orderType = orderType || 'Counter • Counter';
      const prefix = isEdit ? '#edit_' : '#';
      const hasPickup = isPosRoutePickup(orderType);
      const hasDelivery = isPosRouteDelivery(orderType);

      if (hasPickup) {
         $(prefix + 'pos_pickup_date_group').removeClass('d-none').show();
         $(prefix + 'modal_pickup_group').removeClass('d-none').show();
      } else {
         $(prefix + 'pos_pickup_date_group').hide();
         $(prefix + 'modal_pickup_group').hide();
      }

      // Ready schedule is ALWAYS visible across all 4 customer types
      $(prefix + 'pos_ready_date_group').removeClass('d-none').show();
      $(prefix + 'modal_ready_group').removeClass('d-none').show();

      if (hasDelivery) {
         $(prefix + 'pos_delivery_date_group').removeClass('d-none').show();
         $(prefix + 'modal_delivery_group').removeClass('d-none').show();
      } else {
         $(prefix + 'pos_delivery_date_group').hide();
         $(prefix + 'modal_delivery_group').hide();
      }

      $(prefix + 'modal_pos_order_type').val(orderType);
      if (isEdit) {
         $('#edit_modal_order_type').val(orderType);
      } else {
         $('#modal_order_type').val(orderType);
      }
   }
   window.updatePosScheduleGroupsVisibility = updatePosScheduleGroupsVisibility;

   function updatePosCheckoutBtnState() {
      var serviselength = $('#POS_service_added_list tr').length;
      var orderType = $('#pos_order_type').val() || 'Counter & Counter';
      var isRoutePickup = isPosRoutePickup(orderType);
      var $btn = $('#POS_payment_model_show');
      if ($btn.length === 0) return;

      if (serviselength < 1) {
         if (isRoutePickup) {
            $btn.removeClass('btn-success').addClass('btn-primary');
            $btn.find('span').text('Schedule Route Pick-up');
            $btn.find('i').removeClass('fa-arrow-right').addClass('fa-truck-pickup');
         } else {
            $btn.removeClass('btn-primary').addClass('btn-success');
            $btn.find('span').text('Save Order (0 Items)');
            $btn.find('i').removeClass('fa-truck-pickup').addClass('fa-arrow-right');
         }
      } else {
         $btn.removeClass('btn-primary').addClass('btn-success');
         $btn.find('span').text('Payment / Deposit');
         $btn.find('i').removeClass('fa-truck-pickup').addClass('fa-arrow-right');
      }
   }
   window.updatePosCheckoutBtnState = updatePosCheckoutBtnState;

   function calculateClientReadySchedule(intakeStr, schedule) {
      const sched = schedule || window.POS_READY_SCHEDULE || {
         leadDays: 2,
         cutoffTime: "13:00",
         readyTime: "16:00",
         workingDays: [1, 2, 3, 4, 5, 6]
      };

      let intakeDate = new Date();
      if (intakeStr) {
         const parts = intakeStr.split('-');
         if (parts.length === 3) {
            const now = new Date();
            intakeDate = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10), now.getHours(), now.getMinutes(), now.getSeconds());
         }
      }

      const cutoffParts = (sched.cutoffTime || "13:00").split(':');
      const cHour = parseInt(cutoffParts[0], 10) || 13;
      const cMin = parseInt(cutoffParts[1], 10) || 0;
      const intakeMinutes = intakeDate.getHours() * 60 + intakeDate.getMinutes();
      const cutoffMinutes = cHour * 60 + cMin;
      const isAfterCutoff = intakeMinutes >= cutoffMinutes;

      let requiredDays = isAfterCutoff ? (parseInt(sched.leadDays) + 1) : parseInt(sched.leadDays);
      if (isNaN(requiredDays) || requiredDays < 0) requiredDays = 2;

      let workingDays = [1, 2, 3, 4, 5, 6];
      if (Array.isArray(sched.workingDays) && sched.workingDays.length > 0) {
         workingDays = sched.workingDays.map(Number);
      } else if (typeof sched.workingDaysRaw === 'string') {
         workingDays = sched.workingDaysRaw.split(',').map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n));
      }

      let cur = new Date(intakeDate.getFullYear(), intakeDate.getMonth(), intakeDate.getDate(), 12, 0, 0);
      while (!workingDays.includes(cur.getDay())) {
         cur.setDate(cur.getDate() + 1);
      }
      while (requiredDays > 0) {
         cur.setDate(cur.getDate() + 1);
         if (workingDays.includes(cur.getDay())) {
            requiredDays--;
         }
      }

      const yyyy = cur.getFullYear();
      const mm = String(cur.getMonth() + 1).padStart(2, '0');
      const dd = String(cur.getDate()).padStart(2, '0');
      const readyDate = `${yyyy}-${mm}-${dd}`;
      const readyTime = (sched.readyTime && sched.readyTime.length >= 4) ? sched.readyTime : "16:00";

      return { readyDate, readyTime, isAfterCutoff };
   }

   function updatePosReadyScheduleUI(targetDateInput, targetTimeInput, autoBtn, orderDateVal, isManualReset) {
      const isReady = String(targetDateInput).includes('ready');
      const isDel = String(targetDateInput).includes('delivery');
      const isEdit = String(targetDateInput).includes('edit');

      if (isReady && (isEdit ? window.isPosEditReadyScheduleManual : window.isPosReadyScheduleManual) && !isManualReset) {
         return;
      }
      if (isDel && window.isPosDeliveryScheduleManual && !isManualReset) {
         return;
      }
      if (!isDel && !isReady && window.isPosPickupScheduleManual && !isManualReset) {
         return;
      }

      let storeId = $('#pos_store_id').val() || $('#pos_staff_store_id').val() || '';
      let baseUrl = window.location.origin;

      // 1. Instantaneous local calculation for 0ms visual feedback
      let localCalc = calculateClientReadySchedule(orderDateVal, window.POS_READY_SCHEDULE);
      $(targetDateInput).val(localCalc.readyDate);
      if ($(targetTimeInput).is('select')) {
         let h = (localCalc.readyTime && localCalc.readyTime.includes(':'))
            ? (localCalc.readyTime.split(':')[0].padStart(2, '0') + ':00')
            : localCalc.readyTime;
         $(targetTimeInput).val(h);
      } else {
         $(targetTimeInput).val(localCalc.readyTime);
      }

      if (isReady) {
         $('input[name=readydate]').val(localCalc.readyDate);
         $('input[name=readytime]').val(localCalc.readyTime);
         let currentOrderType = (isEdit ? $('#edit_pos_order_type').val() : $('#pos_order_type').val()) || 'Counter & Counter';
         if (!isPosRouteDelivery(currentOrderType)) {
            $('input[name=deliverydate]').val(localCalc.readyDate);
            $('input[name=deliverytime]').val(localCalc.readyTime);
            $('#deliverydate_hidden').val(localCalc.readyDate);
         }
      } else if (isDel) {
         $('input[name=deliverydate]').val(localCalc.readyDate);
         $('input[name=deliverytime]').val(localCalc.readyTime);
         $('#deliverydate_hidden').val(localCalc.readyDate);
      } else {
         $('input[name=pickupdate]').val(localCalc.readyDate);
         $('input[name=pickuptime]').val(localCalc.readyTime);
         $('#pickupdate_hidden').val(localCalc.readyDate);
      }

      // 2. Fetch authoritative calculation from backend
      $.ajax({
         type: 'GET',
         url: baseUrl + "/admin/calculate_ready_schedule",
         data: { store_id: storeId, order_date: orderDateVal },
         dataType: 'json',
         success: function (res) {
            if (res && res.success && res.result) {
               if (res.schedule) window.POS_READY_SCHEDULE = res.schedule;
               $(targetDateInput).val(res.result.readyDate);
               if ($(targetTimeInput).is('select')) {
                  let h = (res.result.readyTime && res.result.readyTime.includes(':'))
                     ? (res.result.readyTime.split(':')[0].padStart(2, '0') + ':00')
                     : res.result.readyTime;
                  $(targetTimeInput).val(h);
               } else {
                  $(targetTimeInput).val(res.result.readyTime);
               }
               if (isReady) {
                  $('input[name=readydate]').val(res.result.readyDate);
                  $('input[name=readytime]').val(res.result.readyTime);
                  let currentOrderType = (isEdit ? $('#edit_pos_order_type').val() : $('#pos_order_type').val()) || 'Counter & Counter';
                  if (!isPosRouteDelivery(currentOrderType)) {
                     $('input[name=deliverydate]').val(res.result.readyDate);
                     $('input[name=deliverytime]').val(res.result.readyTime);
                     $('#deliverydate_hidden').val(res.result.readyDate);
                  }
               } else if (isDel) {
                  $('input[name=deliverydate]').val(res.result.readyDate);
                  $('input[name=deliverytime]').val(res.result.readyTime);
                  $('#deliverydate_hidden').val(res.result.readyDate);
               } else {
                  $('input[name=pickupdate]').val(res.result.readyDate);
                  $('input[name=pickuptime]').val(res.result.readyTime);
                  $('#pickupdate_hidden').val(res.result.readyDate);
               }
            }
         }
      });
   }

   function syncPosOrderTypeDropdownUI(orderTypeVal) {
      var $dropdown = $('#pos_order_type_dropdown');
      if (!$dropdown.length) return;
      var $select = $('#edit_pos_order_type').length ? $('#edit_pos_order_type') : $('#pos_order_type');
      var targetVal = orderTypeVal || ($select.length ? $select.val() : '') || 'Counter • Counter';

      var matchedCode = '';
      var matchedName = targetVal;
      var $matchedOpt = null;

      $dropdown.find('.pos-order-type-option').each(function () {
         var $opt = $(this);
         var v = String($opt.attr('data-value') || '').trim();
         var c = String($opt.attr('data-code') || '').trim();
         if (v.toLowerCase() === String(targetVal).trim().toLowerCase() || (c && c.toLowerCase() === String(targetVal).trim().toLowerCase())) {
            $matchedOpt = $opt;
            matchedCode = c || v;
            matchedName = $opt.attr('data-name') || v;
            return false;
         }
      });

      if (!$matchedOpt && $select.length) {
         var $selOpt = $select.find('option:selected');
         if ($selOpt.length) {
            matchedCode = $selOpt.attr('data-code') || $selOpt.text().trim() || targetVal;
            matchedName = $selOpt.val() || targetVal;
         }
      }

      if (!matchedCode) matchedCode = 'C • C';

      var isRoute = /route|pick-?up|delivery|\bR\b/i.test(matchedCode) || /route|pick-?up|delivery/i.test(matchedName);
      $('#pos_order_type_code_text').text(matchedCode);
      $('#pos_order_type_btn').attr('title', matchedName).toggleClass('is-route', isRoute);
      $dropdown.find('.pos-order-type-option').removeClass('active');
      if ($matchedOpt) {
         $matchedOpt.addClass('active');
      }
   }
   window.syncPosOrderTypeDropdownUI = syncPosOrderTypeDropdownUI;

   $(document).on('click', '.pos-order-type-option', function (e) {
      e.preventDefault();
      var $opt = $(this);
      var newVal = $opt.attr('data-value');
      if (!newVal) return;

      var $select = $('#edit_pos_order_type').length ? $('#edit_pos_order_type') : $('#pos_order_type');
      syncPosOrderTypeDropdownUI(newVal);
      if ($select.length && $select.val() !== newVal) {
         $select.val(newVal).trigger('change');
      }
   });

   // Handle POS Order Type Dropdown Change
   $(document).on("change", "#pos_order_type", function () {
      let orderType = $(this).val();
      syncPosOrderTypeDropdownUI(orderType);
      updatePosScheduleGroupsVisibility(orderType, false);
      updatePosCheckoutBtnState();

      let orderDate = $('#POS_order_date').val() || new Date().toISOString().slice(0, 10);
      if (!window.isPosReadyScheduleManual) {
         updatePosReadyScheduleUI('#POS_ready_date', '#POS_ready_time', '#btn_auto_ready_schedule', orderDate, false);
      }

      var baseUrl = window.location.origin;
      $.ajax({
         type: 'post',
         url: baseUrl + "/admin/pos_order_type",
         data: {
            order_type: orderType,
            ready_date: $('#POS_ready_date').val(),
            ready_time: $('#POS_ready_time').val(),
            delivery_date: $('#POS_delivery_date').val(),
            delivery_time: $('#POS_delivery_time').val(),
            pickup_date: $('#POS_pickup_date').val(),
            pickup_time: $('#POS_pickup_time').val()
         },
         dataType: 'json',
         success: function (res) {}
      });
   });

   // Handle Edit POS Order Type Dropdown Change
   $(document).on("change", "#edit_pos_order_type", function () {
      let orderType = $(this).val();
      syncPosOrderTypeDropdownUI(orderType);
      let order_id = $('#order_id').val();
      updatePosScheduleGroupsVisibility(orderType, true);

      let orderDate = $('#edit_POS_order_date').val() || new Date().toISOString().slice(0, 10);
      if (!window.isPosEditReadyScheduleManual) {
         updatePosReadyScheduleUI('#edit_POS_ready_date', '#edit_POS_ready_time', '#btn_auto_edit_ready_schedule', orderDate, false);
      }

      var baseUrl = window.location.origin;
      $.ajax({
         type: 'post',
         url: baseUrl + "/admin/edit_pos_order_type",
         data: {
            order_type: orderType,
            order_id: order_id,
            ready_date: $('#edit_POS_ready_date').val(),
            ready_time: $('#edit_POS_ready_time').val(),
            delivery_date: $('#edit_POS_delivery_date').val(),
            delivery_time: $('#edit_POS_delivery_time').val(),
            pickup_date: $('#edit_POS_pickup_date').val(),
            pickup_time: $('#edit_POS_pickup_time').val()
         },
         dataType: 'json',
         success: function (res) {}
      });
   });

   // POS Intake Order Date Change
   $(document).on("change", "#POS_order_date", function () {
      let date = $(this).val();
      $('#POS_ready_date').attr('min', date);
      $('#POS_delivery_date').attr('min', date);
      $('#POS_pickup_date').attr('min', date);

      if (!window.isPosReadyScheduleManual) {
         updatePosReadyScheduleUI('#POS_ready_date', '#POS_ready_time', '#btn_auto_ready_schedule', date, false);
      } else {
         let currentReady = $('#POS_ready_date').val();
         if (!currentReady || currentReady < date) {
            $('#POS_ready_date').val(date);
            currentReady = date;
         }
         $('input[name=readydate]').val(currentReady).attr('min', date);
      }

      var baseUrl = window.location.origin;
      var ready_date = $('#POS_ready_date').val();
      var ready_time = $('#POS_ready_time').val() || '16:00';
      var delivery_date = $('#POS_delivery_date').val();
      var delivery_time = $('#POS_delivery_time').val() || '16:00';
      var pickup_date = $('#POS_pickup_date').val();
      var pickup_time = $('#POS_pickup_time').val() || '16:00';
      $.ajax({
         type: 'post',
         url: baseUrl + "/admin/date",
         data: { date, delivery_date, delivery_time, ready_date, ready_time, pickup_date, pickup_time },
         dataType: 'json',
         success: function (res) {}
      });
   });

   // POS Ready Date Manual Change
   $(document).on("change", "#POS_ready_date, #POS_ready_time", function () {
      window.isPosReadyScheduleManual = true;
      $('#btn_auto_ready_schedule').removeClass('btn-outline-primary').addClass('btn-warning text-dark').attr('title', 'Manual ready schedule locked - Click to reset to auto');

      let ready_date = $('#POS_ready_date').val();
      let ready_time = $('#POS_ready_time').val() || '16:00';
      let order_date = $('#POS_order_date').val();
      if (order_date && ready_date < order_date) {
         ready_date = order_date;
         $('#POS_ready_date').val(ready_date);
      }
      $('input[name=readydate]').val(ready_date);
      $('input[name=readytime]').val(ready_time);

      var baseUrl = window.location.origin;
      $.ajax({
         type: 'post',
         url: baseUrl + "/admin/ready_date",
         data: { ready_date, ready_time },
         dataType: 'json',
         success: function (res) {}
      });
   });

   // POS Reset Ready Schedule to Auto
   $(document).on("click", "#btn_auto_ready_schedule", function (e) {
      e.preventDefault();
      window.isPosReadyScheduleManual = false;
      $(this).removeClass('btn-warning text-dark').addClass('btn-outline-primary').attr('title', 'Reset to automated ready schedule');
      let orderDate = $('#POS_order_date').val() || new Date().toISOString().slice(0, 10);
      updatePosReadyScheduleUI('#POS_ready_date', '#POS_ready_time', this, orderDate, true);
      let ready_date = $('#POS_ready_date').val();
      let ready_time = $('#POS_ready_time').val() || '16:00';
      var baseUrl = window.location.origin;
      $.ajax({
         type: 'post',
         url: baseUrl + "/admin/ready_date",
         data: { ready_date, ready_time },
         dataType: 'json',
         success: function (res) {
            toastr.info('Ready schedule recalculated automatically');
         }
      });
   });

   // POS Delivery Date Manual Change
   $(document).on("change", "#POS_delivery_date, #POS_delivery_time", function () {
      window.isPosDeliveryScheduleManual = true;
      let delivery_date = $('#POS_delivery_date').val();
      let delivery_time = $('#POS_delivery_time').val() || '16:00';
      let order_date = $('#POS_order_date').val();
      if (order_date && delivery_date < order_date) {
         delivery_date = order_date;
         $('#POS_delivery_date').val(delivery_date);
      }
      $('input[name=deliverydate]').val(delivery_date);
      $('input[name=deliverytime]').val(delivery_time);
      $('#deliverydate_hidden').val(delivery_date);

      var baseUrl = window.location.origin;
      $.ajax({
         type: 'post',
         url: baseUrl + "/admin/delivery_date",
         data: { delivery_date, delivery_time },
         dataType: 'json',
         success: function (res) {}
      });
   });

   // POS Pickup Date Manual Change
   $(document).on("change", "#POS_pickup_date, #POS_pickup_time", function () {
      window.isPosPickupScheduleManual = true;
      let pickup_date = $('#POS_pickup_date').val();
      let pickup_time = $('#POS_pickup_time').val() || '16:00';
      let order_date = $('#POS_order_date').val();
      if (order_date && pickup_date < order_date) {
         pickup_date = order_date;
         $('#POS_pickup_date').val(pickup_date);
      }
      $('input[name=pickupdate]').val(pickup_date);
      $('input[name=pickuptime]').val(pickup_time);
      $('#pickupdate_hidden').val(pickup_date);

      var baseUrl = window.location.origin;
      $.ajax({
         type: 'post',
         url: baseUrl + "/admin/pickup_date",
         data: { pickup_date, pickup_time },
         dataType: 'json',
         success: function (res) {}
      });
   });

   // Edit POS Intake Order Date Change
   $(document).on("change", "#edit_POS_order_date", function () {
      var order_id = $('#order_id').val();
      let date = $(this).val();
      $('#edit_POS_ready_date').attr('min', date);
      $('#edit_POS_delivery_date').attr('min', date);
      $('#edit_POS_pickup_date').attr('min', date);

      if (!window.isPosEditReadyScheduleManual) {
         updatePosReadyScheduleUI('#edit_POS_ready_date', '#edit_POS_ready_time', '#btn_auto_edit_ready_schedule', date, false);
      } else {
         let currentReady = $('#edit_POS_ready_date').val();
         if (!currentReady || currentReady < date) {
            $('#edit_POS_ready_date').val(date);
            currentReady = date;
         }
         $('input[name=readydate]').val(currentReady).attr('min', date);
      }

      var baseUrl = window.location.origin;
      var ready_date = $('#edit_POS_ready_date').val();
      var ready_time = $('#edit_POS_ready_time').val() || '16:00';
      var delivery_date = $('#edit_POS_delivery_date').val();
      var delivery_time = $('#edit_POS_delivery_time').val() || '16:00';
      var pickup_date = $('#edit_POS_pickup_date').val();
      var pickup_time = $('#edit_POS_pickup_time').val() || '16:00';
      $.ajax({
         type: 'post',
         url: baseUrl + "/admin/edit_date",
         data: { date, delivery_date, delivery_time, ready_date, ready_time, pickup_date, pickup_time, order_id },
         dataType: 'json',
         success: function (res) {}
      });
   });

   // Edit POS Ready Date Manual Change
   $(document).on("change", "#edit_POS_ready_date, #edit_POS_ready_time", function () {
      window.isPosEditReadyScheduleManual = true;
      $('#btn_auto_edit_ready_schedule').removeClass('btn-outline-primary').addClass('btn-warning text-dark').attr('title', 'Manual ready schedule locked - Click to reset to auto');

      var order_id = $('#order_id').val();
      let ready_date = $('#edit_POS_ready_date').val();
      let ready_time = $('#edit_POS_ready_time').val() || '16:00';
      let order_date = $('#edit_POS_order_date').val();
      if (order_date && ready_date < order_date) {
         ready_date = order_date;
         $('#edit_POS_ready_date').val(ready_date);
      }
      $('input[name=readydate]').val(ready_date);
      $('input[name=readytime]').val(ready_time);

      var baseUrl = window.location.origin;
      $.ajax({
         type: 'post',
         url: baseUrl + "/admin/edit_ready_date",
         data: { ready_date, ready_time, order_id },
         dataType: 'json',
         success: function (res) {}
      });
   });

   // Edit POS Reset Ready Schedule to Auto
   $(document).on("click", "#btn_auto_edit_ready_schedule", function (e) {
      e.preventDefault();
      window.isPosEditReadyScheduleManual = false;
      $(this).removeClass('btn-warning text-dark').addClass('btn-outline-primary').attr('title', 'Reset to automated ready schedule');
      var order_id = $('#order_id').val();
      let orderDate = $('#edit_POS_order_date').val() || new Date().toISOString().slice(0, 10);
      updatePosReadyScheduleUI('#edit_POS_ready_date', '#edit_POS_ready_time', this, orderDate, true);
      let ready_date = $('#edit_POS_ready_date').val();
      let ready_time = $('#edit_POS_ready_time').val() || '16:00';
      var baseUrl = window.location.origin;
      $.ajax({
         type: 'post',
         url: baseUrl + "/admin/edit_ready_date",
         data: { ready_date, ready_time, order_id },
         dataType: 'json',
         success: function (res) {
            toastr.info('Ready schedule recalculated automatically');
         }
      });
   });

   // Edit POS Delivery Date Manual Change
   $(document).on("change", "#edit_POS_delivery_date, #edit_POS_delivery_time", function () {
      var order_id = $('#order_id').val();
      let delivery_date = $('#edit_POS_delivery_date').val();
      let delivery_time = $('#edit_POS_delivery_time').val() || '16:00';
      let order_date = $('#edit_POS_order_date').val();
      if (order_date && delivery_date < order_date) {
         delivery_date = order_date;
         $('#edit_POS_delivery_date').val(delivery_date);
      }
      $('input[name=deliverydate]').val(delivery_date);
      $('input[name=deliverytime]').val(delivery_time);
      $('#deliverydate_hidden').val(delivery_date);

      var baseUrl = window.location.origin;
      $.ajax({
         type: 'post',
         url: baseUrl + "/admin/edit_delivery_date",
         data: { delivery_date, delivery_time, order_id },
         dataType: 'json',
         success: function (res) {}
      });
   });

   // Edit POS Pickup Date Manual Change
   $(document).on("change", "#edit_POS_pickup_date, #edit_POS_pickup_time", function () {
      var order_id = $('#order_id').val();
      let pickup_date = $('#edit_POS_pickup_date').val();
      let pickup_time = $('#edit_POS_pickup_time').val() || '16:00';
      let order_date = $('#edit_POS_order_date').val();
      if (order_date && pickup_date < order_date) {
         pickup_date = order_date;
         $('#edit_POS_pickup_date').val(pickup_date);
      }
      $('input[name=pickupdate]').val(pickup_date);
      $('input[name=pickuptime]').val(pickup_time);
      $('#pickupdate_hidden').val(pickup_date);

      var baseUrl = window.location.origin;
      $.ajax({
         type: 'post',
         url: baseUrl + "/admin/edit_pickup_date",
         data: { pickup_date, pickup_time, order_id },
         dataType: 'json',
         success: function (res) {}
      });
   });

   // Two-Way Sync from Modal Inputs to POS Inputs
   $(document).on("change", "input[name=readydate]", function () {
      let val = $(this).val();
      if ($('#POS_ready_date').length) {
         $('#POS_ready_date').val(val).trigger('change');
      }
      if ($('#edit_POS_ready_date').length) {
         $('#edit_POS_ready_date').val(val).trigger('change');
      }
   });

   $(document).on("change", "input[name=readytime]", function () {
      let val = $(this).val();
      if ($('#POS_ready_time').length) {
         $('#POS_ready_time').val(val).trigger('change');
      }
      if ($('#edit_POS_ready_time').length) {
         $('#edit_POS_ready_time').val(val).trigger('change');
      }
   });

   $(document).on("change", "input[name=deliverydate]", function () {
      let val = $(this).val();
      if ($('#POS_delivery_date').length) {
         $('#POS_delivery_date').val(val).trigger('change');
      }
      if ($('#edit_POS_delivery_date').length) {
         $('#edit_POS_delivery_date').val(val).trigger('change');
      }
   });

   $(document).on("change", "input[name=deliverytime]", function () {
      let val = $(this).val();
      let hourVal = (val && val.includes(':')) ? (val.split(':')[0].padStart(2, '0') + ':00') : val;
      if ($('#POS_delivery_time').length) {
         if ($('#POS_delivery_time').is('select')) {
            $('#POS_delivery_time').val(hourVal).trigger('change');
         } else {
            $('#POS_delivery_time').val(val).trigger('change');
         }
      }
      if ($('#edit_POS_delivery_time').length) {
         if ($('#edit_POS_delivery_time').is('select')) {
            $('#edit_POS_delivery_time').val(hourVal).trigger('change');
         } else {
            $('#edit_POS_delivery_time').val(val).trigger('change');
         }
      }
   });

   $(document).on("change", "input[name=pickupdate]", function () {
      let val = $(this).val();
      if ($('#POS_pickup_date').length) {
         $('#POS_pickup_date').val(val).trigger('change');
      }
      if ($('#edit_POS_pickup_date').length) {
         $('#edit_POS_pickup_date').val(val).trigger('change');
      }
   });

   $(document).on("change", "input[name=pickuptime]", function () {
      let val = $(this).val();
      let hourVal = (val && val.includes(':')) ? (val.split(':')[0].padStart(2, '0') + ':00') : val;
      if ($('#POS_pickup_time').length) {
         if ($('#POS_pickup_time').is('select')) {
            $('#POS_pickup_time').val(hourVal).trigger('change');
         } else {
            $('#POS_pickup_time').val(val).trigger('change');
         }
      }
      if ($('#edit_POS_pickup_time').length) {
         if ($('#edit_POS_pickup_time').is('select')) {
            $('#edit_POS_pickup_time').val(hourVal).trigger('change');
         } else {
            $('#edit_POS_pickup_time').val(val).trigger('change');
         }
      }
   });

   // Void Order Confirmation Trigger
   $(document).on("click", "#btn_pos_void, #edit_btn_pos_void", function () {
      if ($(this).attr('data-deposit-locked') === '1' || $(this).prop('disabled')) {
         if (typeof toastr !== 'undefined') {
            toastr.error('This order cannot be voided because a deposit or payment has already been recorded.');
         }
         return false;
      }
      var isEdit = ($(this).attr('id') === 'edit_btn_pos_void' || $('#pos_mode').val() === 'edit') ? '1' : '0';
      var customerId = isEdit === '1'
         ? ($('#customer_id').val() || $('#single-select').val() || '0')
         : ($('#single-select').val() || $('#customer').val() || $('#POS_coustomer_id').val() || '0');

      if (!customerId || !(Number(customerId) > 0)) {
         if (typeof toastr !== 'undefined') {
            toastr.warning('Please select a customer before voiding this order.');
         } else {
            alert('Please select a customer before voiding this order.');
         }
         if (isEdit !== '1' && typeof window.openPosCustomerSelectModal === 'function') {
            window.openPosCustomerSelectModal();
         }
         return false;
      }

      var orderId = isEdit === '1'
         ? ($('#order_id').val() || $('#pos_order_id').val() || '')
         : ($('#pos_order_id').val() || '');

      $('#pos_void_target_order_id').val(orderId);
      $('#pos_void_is_edit').val(isEdit);
      $('#pos_void_modal_order_id_text').text(orderId);
      $('#pos_void_reason_select').val('Customer declined price / service charge');
      $('#pos_void_notes_input').val('');
      $('#pos_void_confirm_modal').modal('show');
   });

   // Execute Void Order on Confirmation
   $(document).on("click", "#btn_pos_confirm_void_submit", function () {
      var $btn = $(this);
      var orderId = $('#pos_void_target_order_id').val();
      var isEdit = $('#pos_void_is_edit').val();
      var reason = $('#pos_void_reason_select').val();
      var note = $('#pos_void_notes_input').val();
      var customerId = isEdit === '1'
         ? ($('#customer_id').val() || $('#single-select').val() || '0')
         : ($('#single-select').val() || $('#customer').val() || $('#POS_coustomer_id').val() || '0');

      if (!customerId || !(Number(customerId) > 0)) {
         $('#pos_void_confirm_modal').modal('hide');
         if (typeof toastr !== 'undefined') {
            toastr.warning('Please select a customer before voiding this order.');
         } else {
            alert('Please select a customer before voiding this order.');
         }
         if (isEdit !== '1' && typeof window.openPosCustomerSelectModal === 'function') {
            window.openPosCustomerSelectModal();
         }
         return false;
      }

      $btn.prop('disabled', true).html('<i class="fa fa-spinner fa-spin me-1"></i>Voiding...');

      $.ajax({
         type: 'POST',
         url: window.location.origin + '/admin/void_order',
         data: {
            order_id: orderId,
            reason: reason,
            note: note,
            is_edit: isEdit,
            customer_id: customerId
         },
         dataType: 'json',
         success: function (res) {
            $('#pos_void_confirm_modal').modal('hide');
            if (res && res.success) {
               if (typeof toastr !== 'undefined') {
                  toastr.success(res.message || ('Order #' + orderId + ' has been voided.'), 'Order Voided');
               }
               setTimeout(function () {
                  if (isEdit === '1') {
                     window.location.href = '/order/list';
                  } else {
                     window.location.href = $('#pos_base_url').val() || '/pos-2';
                  }
               }, 600);
            } else {
               if (typeof toastr !== 'undefined') {
                  toastr.error((res && res.message) || 'Failed to void order.', 'Error');
               }
            }
         },
         error: function (xhr) {
            var msg = (xhr && xhr.responseJSON && xhr.responseJSON.message) ? xhr.responseJSON.message : 'Error voiding order.';
            if (typeof toastr !== 'undefined') {
               toastr.error(msg, 'Error');
            }
         },
         complete: function () {
            $btn.prop('disabled', false).html('<i class="fa fa-ban me-1"></i>Confirm Void Order');
         }
      });
   });

   function showPosConfirmModal(selector) {
      try {
         var el = document.querySelector(selector);
         if (el && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
            bootstrap.Modal.getOrCreateInstance(el).show();
            return;
         }
      } catch (err) {}
      try {
         $(selector).modal('show');
      } catch (err) {}
   }

   function hidePosConfirmModal(selector) {
      try {
         var el = document.querySelector(selector);
         if (el && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
            var inst = bootstrap.Modal.getInstance(el) || bootstrap.Modal.getOrCreateInstance(el);
            inst.hide();
            return;
         }
      } catch (err) {}
      try {
         $(selector).modal('hide');
      } catch (err) {}
   }

   var isStartingNewOrder = false;

   // Start New Order Button Click
   $(document).on("click", "#btn_pos_new_order", function (e) {
      e.preventDefault();
      var rowCount = $('#POS_service_added_list tr').length;
      var hasItems = rowCount > 0 && !$('#POS_service_added_list').text().includes('Your cart is empty');
      var currentOrderId = $('#pos_order_id').val() || '';

      if (hasItems) {
         $('#pos_new_order_active_id').text(currentOrderId);
         showPosConfirmModal('#pos_new_order_confirm_modal');
      } else {
         executeStartNewOrder($(this));
      }
   });

   $(document).on("click", "#btn_pos_new_order_void_first", function (e) {
      e.preventDefault();
      hidePosConfirmModal('#pos_new_order_confirm_modal');
      setTimeout(function () {
         $('#btn_pos_void').trigger('click');
      }, 300);
   });

   $(document).on("click", "#btn_pos_new_order_discard_fresh", function (e) {
      e.preventDefault();
      executeStartNewOrder($(this));
   });

   function executeStartNewOrder($triggerBtn) {
      if (isStartingNewOrder) return;
      isStartingNewOrder = true;

      var targetPosUrl = $('#pos_base_url').val() || '/pos-2';
      var $btn = ($triggerBtn && $triggerBtn.length) ? $triggerBtn : $('#btn_pos_new_order_discard_fresh');
      var originalHtml = $btn.length ? $btn.html() : '';
      if ($btn.length) {
         $btn.prop('disabled', true).html('<i class="fa fa-spinner fa-spin me-1"></i>Starting New Order...');
      }
      $('#btn_pos_new_order_void_first').prop('disabled', true);

      $.ajax({
         type: 'POST',
         url: window.location.origin + '/admin/new_order',
         cache: false,
         dataType: 'json',
         success: function (res) {
            if (res && res.success) {
               hidePosConfirmModal('#pos_new_order_confirm_modal');
               if (typeof toastr !== 'undefined') {
                  var label = res.new_order_id ? ('Started New Order #' + res.new_order_id) : 'Started New Order';
                  toastr.info(label, 'New Order');
               }
               var nextUrl = (res.redirect && typeof res.redirect === 'string') ? res.redirect : targetPosUrl;
               setTimeout(function () {
                  window.location.replace(nextUrl);
               }, 200);
               return;
            }
            isStartingNewOrder = false;
            if ($btn.length) {
               $btn.prop('disabled', false).html(originalHtml);
            }
            $('#btn_pos_new_order_void_first').prop('disabled', false);
            var errMsg = (res && res.message) ? res.message : 'Unable to discard current order. Please try again.';
            if (typeof toastr !== 'undefined') {
               toastr.error(errMsg, 'New Order Error');
            } else {
               alert(errMsg);
            }
         },
         error: function (xhr) {
            isStartingNewOrder = false;
            if ($btn.length) {
               $btn.prop('disabled', false).html(originalHtml);
            }
            $('#btn_pos_new_order_void_first').prop('disabled', false);
            var msg = (xhr && xhr.responseJSON && xhr.responseJSON.message)
               ? xhr.responseJSON.message
               : 'Failed to start new order. Please refresh and try again.';
            if (typeof toastr !== 'undefined') {
               toastr.error(msg, 'New Order Error');
            } else {
               alert(msg);
            }
         }
      });
   }

   // Save Order as Draft
   $(document).on("click", "#btn_pos_save_draft", function (e) {
      e.preventDefault();
      var rowCount = $('#POS_service_added_list tr').length;
      var hasItems = rowCount > 0 && !$('#POS_service_added_list').text().includes('Your cart is empty');
      if (!hasItems) {
         if (typeof toastr !== 'undefined') {
            toastr.warning('Your cart is empty. Please add services before saving draft.');
         } else {
            alert('Your cart is empty.');
         }
         return false;
      }

      var customerId = $('#single-select').val() || $('#customer').val() || $('#POS_coustomer_id').val() || '0';
      if (!customerId || !(Number(customerId) > 0)) {
         if (typeof toastr !== 'undefined') {
            toastr.warning('Please select a customer before saving the order.');
         } else {
            alert('Please select a customer before saving the order.');
         }
         if (typeof window.openPosCustomerSelectModal === 'function') {
            window.openPosCustomerSelectModal();
         }
         return false;
      }

      var $btn = $(this);
      $btn.prop('disabled', true).html('<i class="fa fa-spinner fa-spin me-1"></i><span>Saving...</span>');

      var orderType = $('#pos_order_type').val() || $('#POS_order_type').val() || 'Counter & Counter';
      var readyDate = $('#POS_ready_date').val() || '';
      var deliveryDate = $('#POS_delivery_date').val() || '';
      var pickupDate = $('#POS_pickup_date').val() || '';
      var extraDiscount = $('#POS_extra_discount').val() || 0;
      var notes = $('#notes').val() || '';

      $.ajax({
         type: 'POST',
         url: window.location.origin + '/admin/save_draft_order',
         data: {
            customer_id: customerId,
            order_type: orderType,
            readydate: readyDate,
            deliverydate: deliveryDate,
            pickupdate: pickupDate,
            extradiscount: extraDiscount,
            note: notes
         },
         dataType: 'json',
         success: function (res) {
            if (res && res.success) {
               if (typeof toastr !== 'undefined') {
                  toastr.success(res.message || ('Draft order #' + res.order_id + ' saved successfully!'));
               }
               setTimeout(function () {
                  window.location.href = $('#pos_base_url').val() || '/pos-2';
               }, 400);
            } else {
               $btn.prop('disabled', false).html('<i class="fa fa-save me-1"></i><span>Save Draft</span>');
               var msg = (res && res.message) ? res.message : 'Failed to save draft order.';
               if (typeof toastr !== 'undefined') toastr.error(msg);
               else alert(msg);
            }
         },
         error: function (xhr) {
            $btn.prop('disabled', false).html('<i class="fa fa-save me-1"></i><span>Save Draft</span>');
            var errMsg = 'Server error saving draft order.';
            try {
               var parsed = JSON.parse(xhr.responseText);
               if (parsed && parsed.message) errMsg = parsed.message;
            } catch (e) {}
            if (typeof toastr !== 'undefined') toastr.error(errMsg);
            else alert(errMsg);
         }
      });
   });

   // Direct Print Order from POS Cart Toolbar
   $(document).on("click", "#btn_pos_direct_print", function (e) {
      e.preventDefault();
      var rowCount = $('#POS_service_added_list tr').length;
      var hasItems = rowCount > 0 && !$('#POS_service_added_list').text().includes('Your cart is empty');
      if (!hasItems) {
         if (typeof toastr !== 'undefined') {
            toastr.warning('Your cart is empty. Please add services before printing.');
         } else {
            alert('Your cart is empty.');
         }
         return false;
      }

      var customerId = $('#single-select').val() || $('#customer').val() || $('#POS_coustomer_id').val() || '0';
      if (!customerId || !(Number(customerId) > 0)) {
         if (typeof toastr !== 'undefined') {
            toastr.warning('Please select a customer before printing.');
         } else {
            alert('Please select a customer before printing.');
         }
         if (typeof window.openPosCustomerSelectModal === 'function') {
            window.openPosCustomerSelectModal();
         }
         return false;
      }

      var $btn = $(this);
      $btn.prop('disabled', true).html('<i class="fa fa-spinner fa-spin me-1"></i><span>Printing...</span>');

      var orderType = $('#pos_order_type').val() || $('#POS_order_type').val() || 'Counter & Counter';
      var readyDate = $('#POS_ready_date').val() || '';
      var readyTime = $('#POS_ready_time').val() || '16:00:00';
      var deliveryDate = $('#POS_delivery_date').val() || '';
      var deliveryTime = $('#POS_delivery_time').val() || '16:00:00';
      var pickupDate = $('#POS_pickup_date').val() || '';
      var pickupTime = $('#POS_pickup_time').val() || '10:00:00';
      var extraDiscount = $('#POS_extra_discount').val() || 0;
      var notes = $('#notes').val() || '';
      var paymentType = $('#POS_payment_type_list').val() || '0';

      $.ajax({
         type: 'POST',
         url: window.location.origin + '/admin/save_order',
         data: {
            customer_id: customerId,
            order_type: orderType,
            readydate: readyDate,
            readytime: readyTime,
            deliverydate: deliveryDate,
            deliverytime: deliveryTime,
            pickupdate: pickupDate,
            pickuptime: pickupTime,
            extradiscount: extraDiscount,
            note: notes,
            paid_amount: 0,
            payment_type: paymentType
         },
         dataType: 'json',
         success: function (res) {
            if (res && res.success) {
               if (typeof toastr !== 'undefined') {
                  toastr.success(res.message || ('Order #' + res.order_id + ' placed successfully!'));
               }
               setTimeout(function () {
                  var printReturnParam = $('#is_pos2').val() === '1' ? '&return_to=%2Fpos-2' : '';
                  window.location.href = '/admin/posprint?id=' + encodeURIComponent(res.id || res.order_id) + printReturnParam;
               }, 300);
            } else {
               $btn.prop('disabled', false).html('<i class="fa fa-print me-1"></i><span>Print</span>');
               var msg = (res && res.message) ? res.message : 'Failed to place order.';
               if (typeof toastr !== 'undefined') toastr.error(msg);
               else alert(msg);
            }
         },
         error: function (xhr) {
            $btn.prop('disabled', false).html('<i class="fa fa-print me-1"></i><span>Print</span>');
            var errMsg = 'Server error placing order.';
            try {
               var parsed = JSON.parse(xhr.responseText);
               if (parsed && parsed.message) errMsg = parsed.message;
            } catch (e) {}
            if (typeof toastr !== 'undefined') toastr.error(errMsg);
            else alert(errMsg);
         }
      });
   });

   $(document).on("click", "#POS_clear", function () {
      clearcart();
   })

   async function clearcart() {

      var baseUrl = window.location.origin;
      $.ajax({
         type: 'get',
         url: baseUrl + "/admin/clearcart",
         dataType: 'json',
         success: function (res) {
            $('#POS_gross_total').html(res.cart.gross_total.toFixed(2))
            $('#POS_sub_total').html(res.cart.sub_total.toFixed(2))
            $('#POS_addon_total').html(res.cart.addon_price.toFixed(2))
            $('#POS_coupon_total').html(res.cart.coupon_discount.toFixed(2))
            $('#POS_tax_total').html(res.cart.tax_amount.toFixed(2))
            $('#POS_service_added_list').html(' ')
            $('input[name=addon]').prop('checked', false)
            $('.pos-modal-addon-price').each(function () {
               const defVal = $(this).attr('data-default-price') || '0.00';
               $(this).val(Number(defVal).toFixed(2));
            });
            if (typeof window.syncPosAddonsUI === 'function') {
               window.syncPosAddonsUI('0', 0, []);
            }
            if ($('#pos_order_type').length) {
               $('#pos_order_type').val('Counter • Counter');
               if (!$('#pos_order_type').val()) {
                  $('#pos_order_type').val('Counter & Counter');
               }
               syncPosOrderTypeDropdownUI($('#pos_order_type').val() || 'Counter • Counter');
               updatePosScheduleGroupsVisibility($('#pos_order_type').val() || 'Counter • Counter', false);
               $('#modal_pos_order_type').val($('#pos_order_type').val() || 'Counter • Counter');
            }
            poscurrency()
         }
      })
   }



   $(document).on("click", ".pos-stepper-btn", function (e) {
      e.preventDefault();
      var $btn = $(this);
      var $stepper = $btn.closest(".pos-stepper");
      if ($stepper.hasClass("is-readonly") || $btn.is(":disabled")) {
         return;
      }
      var $input = $stepper.find("input[type=number]");
      if (!$input.length || $input.prop("readonly") || $input.prop("disabled")) {
         return;
      }

      var el = $input[0];
      var isPlus = $btn.hasClass("pos-stepper-btn-plus");
      var min = el.hasAttribute("min") ? parseFloat(el.getAttribute("min")) : -Infinity;
      var max = el.hasAttribute("max") ? parseFloat(el.getAttribute("max")) : Infinity;
      var currentVal = parseFloat(el.value);
      if (isNaN(currentVal)) {
         currentVal = (min !== -Infinity && !isNaN(min)) ? min : 0;
      }

      var stepAttr = el.getAttribute("step");
      var step = (stepAttr && stepAttr !== "any" && !isNaN(parseFloat(stepAttr))) ? parseFloat(stepAttr) : 1;
      var newVal;
      if (isPlus) {
         newVal = Math.round((currentVal + step) * 1000) / 1000;
         if (max !== Infinity && newVal > max) newVal = max;
      } else {
         newVal = Math.round((currentVal - step) * 1000) / 1000;
         if (min !== -Infinity && newVal < min) newVal = min;
      }

      if (newVal === currentVal) {
         return;
      }

      if (step < 1) {
         el.value = newVal.toFixed(2);
      } else if (Number.isInteger(newVal)) {
         el.value = newVal;
      } else {
         el.value = parseFloat(newVal.toFixed(2));
      }

      $input.trigger("change");
   });

   // =========================================================================
   // POS Garment Brand Lookup & Multi-Camera Stream Modal
   // =========================================================================
   var posBrandCameraStream = null;
   var posBrandCameraActiveDeviceId = '';
   var posBrandCameraRequestSeq = 0;
   var posBrandCameraFrozen = false;
   var posBrandSearchDebounce = null;
   var posBrandCurrentList = [];

   function scorePosCameraDevice(dev) {
      var label = String((dev && dev.label) || '').trim().toLowerCase();
      if (!label) return 0;
      if (/virtual|obs\b|snap\s*camera|manycam|droidcam|iriun|epoccam|phone\s*link|ndi\b|camo|splitcam|youcam|xsplit/i.test(label)) {
         return -100;
      }
      if (/\bir\b|infrared|depth|hello/i.test(label)) {
         return -50;
      }
      if (/\bhp\b|hewlett/i.test(label)) {
         return /hd|truevision|wide\s*vision|webcam/i.test(label) ? 110 : 100;
      }
      return 20;
   }

   function pickPreferredPosCamera(videoDevices, savedDeviceId, forceUserChoice) {
      if (!Array.isArray(videoDevices) || videoDevices.length === 0) return null;

      var savedDev = savedDeviceId
         ? videoDevices.find(function (d) { return d.deviceId === savedDeviceId; })
         : null;

      if (forceUserChoice && savedDev) {
         return savedDev;
      }

      var ranked = videoDevices.slice().sort(function (a, b) {
         return scorePosCameraDevice(b) - scorePosCameraDevice(a);
      });
      var topDev = ranked[0];
      var topScore = scorePosCameraDevice(topDev);

      // Prefer HP camera by default over virtual/IR or non-HP cameras unless user explicitly chose another camera right now
      if (savedDev) {
         var savedScore = scorePosCameraDevice(savedDev);
         if (savedScore >= 100 || (savedScore >= 0 && topScore < 100)) {
            return savedDev;
         }
      }
      return topDev;
   }

   function releasePosBrandCameraTracks() {
      var hadStream = Boolean(posBrandCameraStream);
      if (posBrandCameraStream) {
         try {
            posBrandCameraStream.getTracks().forEach(function (track) {
               track.stop();
            });
         } catch (e) {}
         posBrandCameraStream = null;
      }
      posBrandCameraActiveDeviceId = '';
      var videoEl = document.getElementById('pos_brand_camera_video');
      if (videoEl) {
         try { videoEl.pause(); } catch (e) {}
         videoEl.srcObject = null;
      }
      posBrandCameraFrozen = false;
      $('#pos_brand_camera_canvas').addClass('d-none');
      $('#btn_pos_freeze_camera').removeClass('btn-primary').addClass('btn-outline-primary')
         .html('<i class="fa fa-snowflake me-1"></i><span>Freeze Frame</span>');
      return hadStream;
   }

   function stopPosBrandCamera() {
      posBrandCameraRequestSeq += 1;
      releasePosBrandCameraTracks();
   }

   function setPosCameraStatusOverlay(visible, text) {
      var $status = $('#pos_brand_camera_status');
      var $statusText = $('#pos_brand_camera_status_text');
      if (typeof text === 'string') {
         $statusText.text(text);
      }
      if (visible) {
         $status.removeClass('d-none').addClass('d-flex');
      } else {
         $status.addClass('d-none').removeClass('d-flex');
      }
   }

   async function enumeratePosVideoDevices() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
         return [];
      }
      try {
         var devices = await navigator.mediaDevices.enumerateDevices();
         return devices.filter(function (d) { return d.kind === 'videoinput'; });
      } catch (e) {
         return [];
      }
   }

   async function populatePosCameraDevices(preferredId) {
      var $select = $('#pos_brand_camera_select');
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
         $select.html('<option value="">Camera API not supported</option>');
         if (window.VirtualSelectBridge && $select[0]) window.VirtualSelectBridge.refresh($select[0]);
         return [];
      }
      try {
         var videoDevices = await enumeratePosVideoDevices();
         if (videoDevices.length === 0) {
            $select.html('<option value="">No camera detected</option>');
            if (window.VirtualSelectBridge && $select[0]) window.VirtualSelectBridge.refresh($select[0]);
            return [];
         }

         // Sort HP cameras first in the dropdown for clarity
         var sortedDevices = videoDevices.slice().sort(function (a, b) {
            return scorePosCameraDevice(b) - scorePosCameraDevice(a);
         });

         var chosen = pickPreferredPosCamera(
            sortedDevices,
            preferredId || posBrandCameraActiveDeviceId || localStorage.getItem('pos_preferred_camera_id') || '',
            Boolean(preferredId)
         );
         var chosenId = chosen ? chosen.deviceId : sortedDevices[0].deviceId;

         $select.empty();
         sortedDevices.forEach(function (dev, idx) {
            var label = dev.label || ('Camera ' + (idx + 1));
            $select.append(
               $('<option>', {
                  value: dev.deviceId,
                  text: label,
                  selected: dev.deviceId === chosenId
               })
            );
         });
         if (chosenId) {
            $select.val(chosenId);
         }
         if (window.VirtualSelectBridge && $select[0]) {
            window.VirtualSelectBridge.refresh($select[0]);
         }
         return sortedDevices;
      } catch (err) {
         $select.html('<option value="">Unable to list cameras</option>');
         if (window.VirtualSelectBridge && $select[0]) window.VirtualSelectBridge.refresh($select[0]);
         return [];
      }
   }

   async function openVideoStreamWithFallback(deviceId) {
      var attempts = [];
      if (deviceId) {
         attempts.push({ audio: false, video: { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } } });
         attempts.push({ audio: false, video: { deviceId: { exact: deviceId } } });
         attempts.push({ audio: false, video: { deviceId: { ideal: deviceId } } });
      } else {
         attempts.push({ audio: false, video: { width: { ideal: 1280 }, height: { ideal: 720 } } });
      }
      attempts.push({ audio: false, video: true });

      var lastErr = null;
      for (var i = 0; i < attempts.length; i++) {
         try {
            return await navigator.mediaDevices.getUserMedia(attempts[i]);
         } catch (err) {
            lastErr = err;
            if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
               throw err;
            }
            if (err && err.name === 'NotReadableError') {
               await new Promise(function (resolve) { setTimeout(resolve, 180); });
            }
         }
      }
      throw lastErr || new Error('Unable to access camera');
   }

   async function startPosBrandCamera(specificDeviceId, opts) {
      opts = opts || {};
      var isUserSwitch = Boolean(opts.isUserSwitch);
      var forceRestart = Boolean(opts.forceRestart);

      // Avoid tearing down an already-live stream for the same camera
      if (
         !forceRestart &&
         specificDeviceId &&
         posBrandCameraStream &&
         posBrandCameraActiveDeviceId === specificDeviceId
      ) {
         var existingTracks = posBrandCameraStream.getVideoTracks ? posBrandCameraStream.getVideoTracks() : [];
         if (existingTracks.length > 0 && existingTracks[0].readyState === 'live') {
            setPosCameraStatusOverlay(false);
            return;
         }
      }

      var mySeq = ++posBrandCameraRequestSeq;
      var hadPreviousStream = releasePosBrandCameraTracks();

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
         setPosCameraStatusOverlay(true, 'Camera streaming is not supported in this browser.');
         return;
      }

      setPosCameraStatusOverlay(true, 'Starting camera stream...');

      // Give Windows Media Foundation / USB camera driver (e.g. HP HD Camera) a short beat to release old handle
      if (hadPreviousStream) {
         await new Promise(function (resolve) { setTimeout(resolve, 140); });
         if (mySeq !== posBrandCameraRequestSeq) return;
      }

      var videoDevices = await enumeratePosVideoDevices();
      if (mySeq !== posBrandCameraRequestSeq) return;

      var hasLabels = videoDevices.some(function (d) { return Boolean(d.label && d.label.trim()); });
      var savedId = isUserSwitch
         ? specificDeviceId
         : (specificDeviceId || localStorage.getItem('pos_preferred_camera_id') || '');
      var preferredDevice = hasLabels
         ? pickPreferredPosCamera(videoDevices, savedId, isUserSwitch)
         : (isUserSwitch && specificDeviceId ? { deviceId: specificDeviceId } : null);
      var targetDeviceId = preferredDevice ? preferredDevice.deviceId : (savedId || '');

      var stream = null;
      try {
         stream = await openVideoStreamWithFallback(targetDeviceId);
      } catch (err) {
         if (mySeq !== posBrandCameraRequestSeq) return;
         var reason = (err && err.name === 'NotAllowedError')
            ? 'Camera permission denied. Please allow camera access in browser settings.'
            : ((err && err.message) ? err.message : 'Check camera connection/permissions');
         setPosCameraStatusOverlay(true, 'No camera accessible (' + reason + ')');
         await populatePosCameraDevices();
         return;
      }

      // Guard against stale async completion (modal closed or newer start requested)
      if (mySeq !== posBrandCameraRequestSeq || !$('#pos_brand_modal').hasClass('show')) {
         try { stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
         return;
      }

      // If labels were hidden before permission was granted, re-enumerate now and switch to HP camera if a better device is present
      if (!isUserSwitch && !hasLabels) {
         var postPermDevices = await enumeratePosVideoDevices();
         if (mySeq !== posBrandCameraRequestSeq || !$('#pos_brand_modal').hasClass('show')) {
            try { stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
            return;
         }
         var initialTrack = stream.getVideoTracks()[0];
         var initialDeviceId = (initialTrack && initialTrack.getSettings) ? (initialTrack.getSettings().deviceId || '') : '';
         var bestAfterPerm = pickPreferredPosCamera(postPermDevices, '', false);
         if (bestAfterPerm && bestAfterPerm.deviceId && bestAfterPerm.deviceId !== initialDeviceId && scorePosCameraDevice(bestAfterPerm) >= 100) {
            try { stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
            await new Promise(function (resolve) { setTimeout(resolve, 140); });
            if (mySeq !== posBrandCameraRequestSeq || !$('#pos_brand_modal').hasClass('show')) return;
            try {
               stream = await openVideoStreamWithFallback(bestAfterPerm.deviceId);
               targetDeviceId = bestAfterPerm.deviceId;
            } catch (switchErr) {
               if (mySeq !== posBrandCameraRequestSeq) return;
               stream = await openVideoStreamWithFallback(initialDeviceId);
            }
            if (mySeq !== posBrandCameraRequestSeq || !$('#pos_brand_modal').hasClass('show')) {
               try { stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
               return;
            }
         }
      }

      posBrandCameraStream = stream;
      var activeTrack = stream.getVideoTracks()[0];
      var activeDeviceId = (activeTrack && activeTrack.getSettings)
         ? (activeTrack.getSettings().deviceId || targetDeviceId)
         : targetDeviceId;
      posBrandCameraActiveDeviceId = activeDeviceId || '';

      var videoEl = document.getElementById('pos_brand_camera_video');
      if (videoEl && posBrandCameraStream) {
         videoEl.muted = true;
         videoEl.playsInline = true;
         videoEl.srcObject = posBrandCameraStream;

         await new Promise(function (resolve) {
            if (videoEl.readyState >= 1) {
               resolve();
               return;
            }
            var settled = false;
            var done = function () {
               if (settled) return;
               settled = true;
               videoEl.removeEventListener('loadedmetadata', done);
               resolve();
            };
            videoEl.addEventListener('loadedmetadata', done);
            setTimeout(done, 1800);
         });

         if (mySeq !== posBrandCameraRequestSeq || !$('#pos_brand_modal').hasClass('show')) {
            releasePosBrandCameraTracks();
            return;
         }

         try {
            await videoEl.play();
         } catch (e) {}

         setPosCameraStatusOverlay(false);

         if (activeDeviceId) {
            try { localStorage.setItem('pos_preferred_camera_id', activeDeviceId); } catch (e) {}
         }
         await populatePosCameraDevices(activeDeviceId);
      }
   }

   function getBrandCategoryBadgeClass(cat) {
      var c = String(cat || '').toUpperCase();
      if (c === 'BESPOKE') return 'bg-danger text-white';
      if (c === 'HIGH-END') return 'bg-warning text-dark';
      if (c === 'DESIGNER') return 'bg-info text-dark';
      return 'bg-secondary text-white';
   }

   function updatePosBrandPreview() {
      var selectedId = parseInt($('#pos_brand_modal_selected_id').val()) || 0;
      var origRate = parseFloat($('#pos_brand_modal_original_rate').val()) || 0;
      var brandObj = posBrandCurrentList.find(function (b) { return parseInt(b.id) === selectedId; });

      if (!brandObj) {
         $('#pos_brand_preview_text').text('Select a brand from the list above to preview rate override.');
         $('#pos_brand_preview_rate').text('');
         return;
      }

      var mult = parseFloat(brandObj.price_multiplier) || 1;
      var upcharge = parseFloat(brandObj.upcharge_percent) || 0;
      var newRate = (origRate * mult).toFixed(2);
      $('#pos_brand_preview_text').html(
         'Selected: <strong>' + brandObj.brand_label + '</strong> <span class="badge ' + getBrandCategoryBadgeClass(brandObj.category) + ' ms-1">' + brandObj.category + '</span> (+' + upcharge + '% / ' + mult + 'x)'
      );
      $('#pos_brand_preview_rate').html(
         'Orig: ' + origRate.toFixed(2) + ' &rarr; <span class="text-primary">New Rate: ' + newRate + '</span>'
      );
   }

   function renderPosBrandRows(brands) {
      posBrandCurrentList = brands || [];
      var $tbody = $('#pos_brand_results_tbody');
      $tbody.empty();

      if (!posBrandCurrentList.length) {
         $tbody.html('<tr><td colspan="5" class="text-center py-4 text-muted">No matching brands found in WebPOS Search Key.</td></tr>');
         return;
      }

      var selectedId = parseInt($('#pos_brand_modal_selected_id').val()) || 0;
      posBrandCurrentList.forEach(function (b) {
         var isChecked = (parseInt(b.id) === selectedId);
         var badgeClass = getBrandCategoryBadgeClass(b.category);
         var mgrBadge = (String(b.manager_approval).toUpperCase() === 'YES')
            ? '<span class="badge bg-danger-subtle text-danger ms-1" style="font-size:10px;">Mgr Approval</span>'
            : '';
         var rowHtml = '<tr class="pos-brand-select-row ' + (isChecked ? 'table-primary' : '') + '" style="cursor:pointer;" data-brand-id="' + b.id + '">' +
            '<td class="text-center">' +
            '<input type="radio" class="form-check-input pos-brand-radio" name="pos_brand_radio" value="' + b.id + '" ' + (isChecked ? 'checked' : '') + '>' +
            '</td>' +
            '<td>' +
            '<div class="fw-bold text-dark fs-13">' + b.brand_label + mgrBadge + '</div>' +
            '<div class="text-muted" style="font-size:11px;">Key: <code>' + (b.pos_search_key || '') + '</code>' + (b.garment_specialty_note ? (' &bull; ' + b.garment_specialty_note) : '') + '</div>' +
            '</td>' +
            '<td class="text-center"><span class="badge ' + badgeClass + '">' + (b.category || 'REGULAR') + '</span></td>' +
            '<td class="text-center fw-bold text-primary">+' + (parseFloat(b.upcharge_percent) || 0) + '%</td>' +
            '<td class="text-center fw-bold">' + (parseFloat(b.price_multiplier) || 1).toFixed(2) + 'x</td>' +
            '</tr>';
         $tbody.append(rowHtml);
      });
      updatePosBrandPreview();
   }

   function searchPosBrands(query, onComplete) {
      var baseUrl = window.location.origin;
      $.ajax({
         type: 'GET',
         url: baseUrl + '/admin/search_brands',
         data: { q: query || '' },
         dataType: 'json',
         success: function (res) {
            var brands = (res && res.brands) ? res.brands : [];
            renderPosBrandRows(brands);
            if (typeof onComplete === 'function') {
               onComplete(brands);
            }
         },
         error: function () {
            $('#pos_brand_results_tbody').html('<tr><td colspan="5" class="text-center py-4 text-danger">Failed to load brands.</td></tr>');
            if (typeof onComplete === 'function') {
               onComplete([]);
            }
         }
      });
   }

   function openPosBrandModalForElement($btn) {
      var serviceId = $btn.attr('data-id');
      var orderId = $btn.attr('data-order_id') || $('#pos_order_id').val() || $('#order_id').val() || $('input[name=order_id]').val() || '';
      var isEdit = ($btn.attr('data-order_id') || $('#pos_mode').val() === 'edit') ? '1' : '0';
      var origRate = parseFloat($btn.attr('data-original-rate')) || 0;
      var currentBrandId = parseInt($btn.attr('data-brand-id')) || 0;
      var primaryColor = $btn.attr('data-primary-color') || '';
      var secondaryColor = $btn.attr('data-secondary-color') || '';
      var pattern = $btn.attr('data-pattern') || 'Solid';
      var rowGenderVal = $btn.closest('tr').find('.pos-gender-dropdown').attr('data-gender');
      var gender = rowGenderVal || $btn.attr('data-gender') || 'None';

      $('#pos_brand_modal_service_id').val(serviceId);
      $('#pos_brand_modal_order_id').val(orderId);
      $('#pos_brand_modal_is_edit').val(isEdit);
      $('#pos_brand_modal_original_rate').val(origRate);
      $('#pos_brand_modal_selected_id').val(currentBrandId);
      $('#pos_brand_search_input').val('');
      $('#pos_brand_camera_canvas').addClass('d-none');
      $('#pos_brand_ocr_overlay').addClass('d-none').removeClass('d-flex');
      posBrandCameraFrozen = false;
      $('#btn_pos_scan_cloth').removeClass('btn-outline-primary').addClass('btn-primary').prop('disabled', false)
         .html('<i class="fa fa-camera-retro me-1"></i><span id="btn_pos_scan_cloth_text">Scan Cloth Details</span>');

      // Populate Color, Pattern & Gender dropdowns
      $('#pos_modal_primary_color').val(primaryColor).trigger('change');
      $('#pos_modal_secondary_color').val(secondaryColor).trigger('change');
      $('#pos_modal_pattern').val(pattern).trigger('change');
      syncPosModalGenderUI(gender);

      $('#pos_brand_modal').modal('show');
      searchPosBrands('');
      setTimeout(function () {
         $('#pos_brand_search_input').trigger('focus');
      }, 300);
   }

   $(document).on('click', '.pos-btn-brand, .pos-btn-color', function () {
      openPosBrandModalForElement($(this));
   });

   $('#pos_brand_modal').on('shown.bs.modal', function () {
      startPosBrandCamera(undefined, { isUserSwitch: false, forceRestart: false });
   });

   $('#pos_brand_modal').on('hide.bs.modal hidden.bs.modal', function () {
      stopPosBrandCamera();
      $('#pos_brand_camera_canvas').addClass('d-none');
      $('#pos_brand_ocr_overlay').addClass('d-none').removeClass('d-flex');
      posBrandCameraFrozen = false;
      $('#btn_pos_scan_cloth').removeClass('btn-outline-primary').addClass('btn-primary').prop('disabled', false)
         .html('<i class="fa fa-camera-retro me-1"></i><span id="btn_pos_scan_cloth_text">Scan Cloth Details</span>');
   });

   window.addEventListener('beforeunload', stopPosBrandCamera);

   $(document).on('change', '#pos_brand_camera_select', function () {
      var devId = String($(this).val() || '').trim();
      if (!devId) return;
      if (posBrandCameraStream && posBrandCameraActiveDeviceId === devId) {
         return;
      }
      try { localStorage.setItem('pos_preferred_camera_id', devId); } catch (e) {}
      startPosBrandCamera(devId, { isUserSwitch: true, forceRestart: true });
   });

   $(document).on('click', '#btn_pos_refresh_cameras', function () {
      startPosBrandCamera(undefined, { isUserSwitch: false, forceRestart: true });
   });

   $(document).on('click', '#btn_pos_scan_cloth, #btn_pos_freeze_camera', function () {
      var videoEl = document.getElementById('pos_brand_camera_video');
      var canvasEl = document.getElementById('pos_brand_camera_canvas');
      if (!videoEl || !canvasEl) return;

      // If already frozen / displaying scan results, click unfreezes back to live camera
      if (posBrandCameraFrozen) {
         $('#pos_brand_camera_canvas').addClass('d-none');
         $('#pos_brand_ocr_overlay').addClass('d-none').removeClass('d-flex');
         posBrandCameraFrozen = false;
         $('#btn_pos_scan_cloth').removeClass('btn-outline-primary').addClass('btn-primary').prop('disabled', false)
            .html('<i class="fa fa-camera-retro me-1"></i><span id="btn_pos_scan_cloth_text">Scan Cloth Details</span>');
         if (!posBrandCameraStream) {
            startPosBrandCamera($('#pos_brand_camera_select').val());
         }
         return;
      }

      // Check if camera is streaming
      if (!posBrandCameraStream || videoEl.videoWidth === 0) {
         if (typeof toastr !== 'undefined') {
            toastr.warning('Please wait for camera stream to start or select an active camera.', 'Camera Not Ready');
         }
         return;
      }

      // Capture frame to canvas
      canvasEl.width = videoEl.videoWidth || 640;
      canvasEl.height = videoEl.videoHeight || 480;
      var ctx = canvasEl.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(videoEl, 0, 0, canvasEl.width, canvasEl.height);

      // Display frozen canvas and scanning overlay
      $('#pos_brand_camera_canvas').removeClass('d-none');
      $('#pos_brand_ocr_overlay').removeClass('d-none').addClass('d-flex');
      posBrandCameraFrozen = true;

      var $btn = $('#btn_pos_scan_cloth');
      $btn.prop('disabled', true).html('<i class="fa fa-spinner fa-spin me-1"></i><span>Scanning Tag...</span>');

      // Export canvas frame as Blob and dispatch to OCR Proxy
      canvasEl.toBlob(function (blob) {
         if (!blob) {
            $('#pos_brand_ocr_overlay').addClass('d-none').removeClass('d-flex');
            $btn.prop('disabled', false).html('<i class="fa fa-camera-retro me-1"></i><span>Scan Cloth Details</span>');
            posBrandCameraFrozen = false;
            if (typeof toastr !== 'undefined') toastr.error('Failed to capture frame from video.');
            return;
         }

         var formData = new FormData();
         formData.append('image', blob, 'tag_frame.jpg');
         formData.append('threshold', '80');

         var targetStoreId = $('#pos_store_id').val() || '';
         if (targetStoreId) {
            formData.append('store_id', targetStoreId);
         }

         $.ajax({
            type: 'POST',
            url: window.location.origin + '/admin/scan_ocr',
            data: formData,
            processData: false,
            contentType: false,
            dataType: 'json',
            timeout: 15000,
            success: function (res) {
               // Render annotated bounding box image if provided by OCR pipeline
               if (res && res.ocr && res.ocr.annotated_image_b64) {
                  var annotatedImg = new Image();
                  annotatedImg.onload = function () {
                     ctx.drawImage(annotatedImg, 0, 0, canvasEl.width, canvasEl.height);
                  };
                  annotatedImg.src = 'data:image/jpeg;base64,' + res.ocr.annotated_image_b64;
               }

               var primaryText = (res && res.ocr && res.ocr.primary_brand_text) ? res.ocr.primary_brand_text.trim() : '';
               var posMatch = (res && res.pos_match) ? res.pos_match : {};
               var topCandidate = (posMatch.top_candidates && posMatch.top_candidates.length > 0) ? posMatch.top_candidates[0] : null;

               if (posMatch.is_matched && topCandidate) {
                  var searchKey = topCandidate.pos_search_key || topCandidate.brand_label;
                  $('#pos_brand_search_input').val(searchKey);
                  searchPosBrands(searchKey, function (brands) {
                     var match = brands.find(function (b) {
                        return (topCandidate.id && parseInt(b.id) === parseInt(topCandidate.id)) ||
                               (b.brand_name && b.brand_name.toLowerCase() === (topCandidate.brand_label || '').toLowerCase()) ||
                               (b.pos_search_key && b.pos_search_key.toLowerCase() === (searchKey || '').toLowerCase());
                     });
                     if (match) {
                        $('#pos_brand_modal_selected_id').val(match.id);
                        $('.pos-brand-select-row').removeClass('table-primary');
                        var $r = $('.pos-brand-select-row[data-brand-id="' + match.id + '"]');
                        $r.addClass('table-primary');
                        $r.find('.pos-brand-radio').prop('checked', true);
                        updatePosBrandPreview();
                     }
                  });
                  if (typeof toastr !== 'undefined') {
                     toastr.success('Matched brand <b>' + (topCandidate.brand_label || searchKey) + '</b> (' + Math.round(posMatch.match_score || 0) + '% score)', 'Tag Recognized', { timeOut: 4000, escapeHtml: false });
                  }
               } else if (topCandidate && (posMatch.match_score >= 60)) {
                  var searchKey = topCandidate.pos_search_key || topCandidate.brand_label;
                  $('#pos_brand_search_input').val(searchKey);
                  searchPosBrands(searchKey);
                  if (typeof toastr !== 'undefined') {
                     toastr.info('Suggested brand <b>' + (topCandidate.brand_label || searchKey) + '</b> (' + Math.round(posMatch.match_score) + '% score). Please verify.', 'OCR Candidate', { timeOut: 4500, escapeHtml: false });
                  }
               } else if (primaryText) {
                  $('#pos_brand_search_input').val(primaryText);
                  searchPosBrands(primaryText);
                  if (typeof toastr !== 'undefined') {
                     toastr.warning('Detected text: "<b>' + primaryText + '</b>", but no brand catalog match found.', 'OCR Scanned', { timeOut: 5000, escapeHtml: false });
                  }
               } else {
                  if (typeof toastr !== 'undefined') {
                     toastr.warning('No legible brand text detected on tag. Try adjusting lighting or tag position.', 'Tag OCR Notice', { timeOut: 4500 });
                  }
               }
            },
            error: function (xhr, status) {
               var errMsg = 'OCR scan failed.';
               if (xhr && xhr.responseJSON && xhr.responseJSON.error) {
                  errMsg = xhr.responseJSON.error;
               } else if (status === 'timeout') {
                  errMsg = 'OCR Microservice request timed out. Please check if Python Flask service is running.';
               }
               if (typeof toastr !== 'undefined') {
                  toastr.error(errMsg, 'OCR Error', { timeOut: 5000 });
               }
            },
            complete: function () {
               $('#pos_brand_ocr_overlay').addClass('d-none').removeClass('d-flex');
               $btn.prop('disabled', false)
                  .removeClass('btn-primary').addClass('btn-outline-primary')
                  .html('<i class="fa fa-sync-alt me-1"></i><span id="btn_pos_scan_cloth_text">Scan Again</span>');
            }
         });
      }, 'image/jpeg', 0.92);
   });

   $(document).on('click', '#btn_pos_toggle_camera', function () {
      if (posBrandCameraStream) {
         stopPosBrandCamera();
         setPosCameraStatusOverlay(true, 'Camera paused. Click power button to resume.');
      } else {
         var selectedDev = String($('#pos_brand_camera_select').val() || '').trim();
         startPosBrandCamera(selectedDev || undefined, { isUserSwitch: Boolean(selectedDev), forceRestart: true });
      }
   });

   $(document).on('input keyup', '#pos_brand_search_input', function () {
      var q = $(this).val();
      if (posBrandSearchDebounce) clearTimeout(posBrandSearchDebounce);
      posBrandSearchDebounce = setTimeout(function () {
         searchPosBrands(q);
      }, 200);
   });

   $(document).on('click', '#btn_pos_brand_search_clear', function () {
      $('#pos_brand_search_input').val('').trigger('input').trigger('focus');
   });

   $(document).on('click', '.pos-brand-select-row', function () {
      var bId = $(this).attr('data-brand-id');
      $('.pos-brand-select-row').removeClass('table-primary');
      $(this).addClass('table-primary');
      $(this).find('.pos-brand-radio').prop('checked', true);
      $('#pos_brand_modal_selected_id').val(bId);
      updatePosBrandPreview();
   });

   function applyPosBrandSelection(brandIdToApply, explicitPrimaryColor, explicitSecondaryColor, explicitPattern, explicitGender) {
      var baseUrl = window.location.origin;
      var serviceId = $('#pos_brand_modal_service_id').val();
      var orderId = $('#pos_brand_modal_order_id').val();
      var isEdit = $('#pos_brand_modal_is_edit').val() === '1';
      var primaryColor = (typeof explicitPrimaryColor !== 'undefined') ? explicitPrimaryColor : ($('#pos_modal_primary_color').val() || '');
      var secondaryColor = (typeof explicitSecondaryColor !== 'undefined') ? explicitSecondaryColor : ($('#pos_modal_secondary_color').val() || '');
      var pattern = (typeof explicitPattern !== 'undefined') ? explicitPattern : ($('#pos_modal_pattern').val() || 'Solid');
      var gender = (typeof explicitGender !== 'undefined') ? explicitGender : ($('#pos_modal_gender').val() || 'None');

      if (!serviceId) return;

      var endpoint = isEdit ? (baseUrl + '/admin/edit_changebrand') : (baseUrl + '/admin/changebrand');
      var payload = isEdit
         ? { id: serviceId, brand_id: brandIdToApply, order_id: orderId, primary_color: primaryColor, secondary_color: secondaryColor, garment_pattern: pattern, gender: gender }
         : { id: serviceId, brand_id: brandIdToApply, primary_color: primaryColor, secondary_color: secondaryColor, garment_pattern: pattern, gender: gender };

      $.ajax({
         type: 'POST',
         url: endpoint,
         data: payload,
         dataType: 'json',
         success: function (res) {
            if (isEdit) {
               if (res == 400) {
                  toastr.error('gross_total Less-than paid_amount');
                  return;
               }
               $('#POS_paid_amount').html(res.order_date.paid_amount.toFixed(2));
               $('#POS_gross_total').html(res.order_date.gross_total.toFixed(2));
               $('#POS_sub_total').html(res.order_date.sub_total.toFixed(2));
               $('#POS_addon_total').html(res.order_date.addon_price.toFixed(2));
               $('#POS_coupon_total').html(res.order_date.coupon_discount.toFixed(2));
               $('#POS_tax_total').html(res.order_date.tax_amount.toFixed(2));
               $('#POS_service_added_list').html(' ');
               $.each(res.cartservice, function (index, value) {
                  $('#POS_service_added_list').append(renderCartRowHTML(value, true, res.order_date.id, res.loginas));
               });
            } else {
               $('#POS_gross_total').html(res.cart.gross_total.toFixed(2));
               $('#POS_sub_total').html(res.cart.sub_total.toFixed(2));
               $('#POS_addon_total').html(res.cart.addon_price.toFixed(2));
               $('#POS_coupon_total').html(res.cart.coupon_discount.toFixed(2));
               $('#POS_tax_total').html(res.cart.tax_amount.toFixed(2));
               $('#POS_service_added_list').html(' ');
               $.each(res.cartservice, function (index, value) {
                  $('#POS_service_added_list').append(renderCartRowHTML(value, false, null, res.loginas));
               });
            }
            if (res.loginas == 0 || $('#can_override_pos_price_discount').val() === '0') {
               $('input[name=service_type_price]').prop('readonly', true);
            }
            poscurrency();
            $('#pos_brand_modal').modal('hide');
         }
      });
   }

   $(document).on('click', '#btn_pos_apply_brand', function () {
      var selectedBrandId = parseInt($('#pos_brand_modal_selected_id').val()) || 0;
      applyPosBrandSelection(selectedBrandId);
   });

   function resolvePosGenderFromCache(genderVal) {
      var opts = (Array.isArray(window.POS_GENDER_OPTIONS) && window.POS_GENDER_OPTIONS.length > 0)
         ? window.POS_GENDER_OPTIONS
         : [
            { fullname: 'Men', code: 'M' },
            { fullname: 'Women', code: 'W' },
            { fullname: 'None', code: 'N' }
         ];
      var s = String(genderVal || '').trim().toLowerCase();
      var alias = s === 'male' ? 'men' : (s === 'female' ? 'women' : s);
      if (alias) {
         for (var i = 0; i < opts.length; i++) {
            if (String(opts[i].fullname || '').trim().toLowerCase() === alias || String(opts[i].code || '').trim().toLowerCase() === alias) {
               return opts[i];
            }
         }
      }
      for (var j = 0; j < opts.length; j++) {
         if (String(opts[j].fullname || '').trim().toLowerCase() === 'none' || String(opts[j].code || '').trim().toUpperCase() === 'N') {
            return opts[j];
         }
      }
      return opts[0];
   }

   function syncPosModalGenderUI(genderVal) {
      var opt = resolvePosGenderFromCache(genderVal);
      var val = opt.fullname;
      var code = opt.code;
      $('#pos_modal_gender').val(val);
      $('#pos_modal_gender_label').text(code + ' - ' + val);
      $('#pos_modal_gender_dropdown .pos-modal-gender-option').each(function () {
         var isMatch = String($(this).attr('data-value') || '').toLowerCase() === val.toLowerCase();
         $(this).toggleClass('active', isMatch);
      });
   }

   function syncRowGenderDropdownUI($wrap, genderVal) {
      var opt = resolvePosGenderFromCache(genderVal);
      var val = opt.fullname;
      var shortCode = String(opt.code || 'N').toUpperCase();
      var $btn = $wrap.find('.pos-gender-btn');
      $wrap.attr('data-gender', val);
      $btn.attr('title', val);
      $btn.find('.pos-gender-code').text(shortCode);
      $btn.removeClass('is-male is-female is-custom');
      if (shortCode === 'M') $btn.addClass('is-male');
      else if (shortCode === 'W') $btn.addClass('is-female');
      else if (shortCode !== 'N') $btn.addClass('is-custom');
      $wrap.find('.pos-gender-option').each(function () {
         var isMatch = String($(this).attr('data-value') || '').toLowerCase() === val.toLowerCase();
         $(this).toggleClass('active', isMatch);
      });
   }

   $(document).on('click', '#btn_pos_clear_brand', function () {
      $('#pos_modal_primary_color').val('').trigger('change');
      $('#pos_modal_secondary_color').val('').trigger('change');
      $('#pos_modal_pattern').val('Solid').trigger('change');
      syncPosModalGenderUI('None');
      $('#pos_brand_modal_selected_id').val(0);
      $('.pos-brand-select-row').removeClass('table-primary');
      $('.pos-brand-radio').prop('checked', false);
      updatePosBrandPreview();
      applyPosBrandSelection(0, '', '', 'Solid', 'None');
   });

   // Modal Bootstrap Dropdown for Garment Gender
   $(document).on('click', '.pos-modal-gender-option', function (e) {
      e.preventDefault();
      var val = $(this).attr('data-value') || 'None';
      syncPosModalGenderUI(val);
   });

   // Portal-based Bootstrap Dropdown for cart rows (escapes .card backdrop-filter & .pos-table-scroll overflow clipping)
   var activeGenderPortal = null;

   function closeActiveGenderPortal() {
      if (!activeGenderPortal) return;
      var p = activeGenderPortal;
      activeGenderPortal = null;
      p.$menu.removeClass('show pos-gender-menu-portal').css({
         position: '',
         top: '',
         left: '',
         display: '',
         zIndex: '',
         margin: ''
      });
      if (p.$wrap && p.$wrap.length && $.contains(document.documentElement, p.$wrap[0])) {
         p.$wrap.append(p.$menu);
      } else {
         p.$menu.remove();
      }
      p.$btn.removeClass('show').attr('aria-expanded', 'false');
   }

   $(document).on('click', '.pos-gender-btn', function (e) {
      e.preventDefault();
      e.stopPropagation();
      var $btn = $(this);
      if ($btn.prop('disabled')) return;

      var $wrap = $btn.closest('.pos-gender-dropdown');
      var wasSameOpen = Boolean(activeGenderPortal && activeGenderPortal.$btn[0] === $btn[0]);
      closeActiveGenderPortal();
      if (wasSameOpen) return;

      var $menu = $wrap.find('.pos-gender-menu').first();
      if (!$menu.length) return;

      $menu.data('originWrap', $wrap);
      $menu.appendTo('body').addClass('show pos-gender-menu-portal').css({
         position: 'fixed',
         display: 'block',
         zIndex: 2050,
         margin: 0,
         top: '-9999px',
         left: '-9999px'
      });

      var rect = $btn[0].getBoundingClientRect();
      var menuW = $menu.outerWidth() || 120;
      var menuH = $menu.outerHeight() || 110;
      var leftPos = Math.max(8, Math.min(rect.left, window.innerWidth - menuW - 8));
      var topPos = (rect.bottom + 4 + menuH > window.innerHeight - 8)
         ? Math.max(8, rect.top - menuH - 4)
         : (rect.bottom + 4);

      $menu.css({
         top: topPos + 'px',
         left: leftPos + 'px'
      });

      $btn.addClass('show').attr('aria-expanded', 'true');
      activeGenderPortal = { $wrap: $wrap, $btn: $btn, $menu: $menu };
   });

   $(document).on('click', function (e) {
      if (activeGenderPortal && !$(e.target).closest('.pos-gender-menu, .pos-gender-btn').length) {
         closeActiveGenderPortal();
      }
   });

   $(document).on('keydown', function (e) {
      if (e.key === 'Escape' && activeGenderPortal) {
         closeActiveGenderPortal();
      }
   });

   $(window).on('resize', closeActiveGenderPortal);
   $(document).ready(function () {
      $('.pos-table-scroll').on('scroll', closeActiveGenderPortal);
   });

   // Inline Bootstrap Dropdown item selection on cart rows
   $(document).on('click', '.pos-gender-option', function (e) {
      e.preventDefault();
      e.stopPropagation();
      var $opt = $(this);
      var $menu = $opt.closest('.pos-gender-menu');
      var $wrap = $menu.data('originWrap') || $opt.closest('.pos-gender-dropdown');
      var serviceId = $wrap.attr('data-id');
      var orderId = $wrap.attr('data-order_id') || '';
      var isEdit = Boolean(orderId) || $('#pos_mode').val() === 'edit';
      var prevVal = $wrap.attr('data-gender') || 'None';
      var newVal = $opt.attr('data-value') || 'None';

      closeActiveGenderPortal();

      if (!serviceId) return;
      if (newVal === prevVal) return;

      var baseUrl = window.location.origin;
      var endpoint = isEdit ? (baseUrl + '/admin/edit_changegender') : (baseUrl + '/admin/changegender');
      var payload = isEdit
         ? { id: serviceId, order_id: orderId || $('#order_id').val() || '', gender: newVal }
         : { id: serviceId, gender: newVal };

      syncRowGenderDropdownUI($wrap, newVal);

      $.ajax({
         type: 'POST',
         url: endpoint,
         data: payload,
         dataType: 'json',
         success: function (res) {
            if (res && res.success) {
               var savedGender = res.gender || newVal;
               syncRowGenderDropdownUI($wrap, savedGender);
               var $row = $wrap.closest('tr');
               $row.find('.pos-btn-brand, .pos-btn-color').attr('data-gender', savedGender);
            } else {
               syncRowGenderDropdownUI($wrap, prevVal);
               if (typeof toastr !== 'undefined') {
                  toastr.error((res && res.message) || 'Failed to update gender.');
               }
            }
         },
         error: function () {
            syncRowGenderDropdownUI($wrap, prevVal);
            if (typeof toastr !== 'undefined') {
               toastr.error('Error saving garment gender.');
            }
         }
      });
   });

   // Live preview of cart row Total while typing Value, Rate, or Qty
   $(document).on("input", '#POS_service_added_list input[name="item_value"], #POS_service_added_list input[name="service_type_price"], #POS_service_added_list .pos-table-input-qty', function () {
      var $row = $(this).closest("tr");
      var $totalEl = $row.find(".pos-cart-item-total");
      if (!$totalEl.length) return;

      var currSym = $('input[name="sym"]').val() || '$';
      var isValueInput = $(this).attr("name") === "item_value";
      var rawVal = Math.max(0, parseFloat($row.find('input[name="item_value"]').val()) || 0);
      var $rateInput = $row.find('input[name="service_type_price"]');
      var rate = parseFloat($rateInput.val()) || 0;
      if (isValueInput) {
         var origR = parseFloat($(this).attr('data-original-rate'));
         var baseRate = !isNaN(origR) ? origR : rate;
         var pctRaw = parseFloat($('#pos_override_rate_percent').val());
         var pct = !isNaN(pctRaw) ? pctRaw : 10;
         rate = rawVal > 0
            ? Number((baseRate + (rawVal * pct) / 100).toFixed(2))
            : baseRate;
         $rateInput.val(rate.toFixed(2));
      }
      var qty = Math.max(0, parseFloat($row.find(".pos-table-input-qty").val()) || 0);
      var unitAddonSum = 0;
      try {
         var rawAddons = $row.find(".pos-item-addons-btn").attr("data-addons");
         if (rawAddons) {
            var parsed = JSON.parse(rawAddons);
            if (Array.isArray(parsed)) {
               parsed.forEach(function (a) {
                  unitAddonSum += Math.max(0, Number(a && a.price) || 0);
               });
            }
         }
      } catch (_) {}
      var lineTotal = Number(((rate * qty) + (unitAddonSum * qty)).toFixed(2));
      $totalEl.text(currSym + lineTotal.toFixed(2));
   });

   $(document).on("change", "#POSservice_item_value", function () {
      var baseUrl = window.location.origin;
      var item_value = $(this).val();
      var id = $(this).attr('data-id');

      $.ajax({
         type: 'post',
         url: baseUrl + "/admin/changevalue",
         data: { id: id, item_value: item_value },
         dataType: 'json',
         success: function (res) {
            $('#POS_gross_total').html(res.cart.gross_total.toFixed(2));
            $('#POS_sub_total').html(res.cart.sub_total.toFixed(2));
            $('#POS_addon_total').html(res.cart.addon_price.toFixed(2));
            $('#POS_coupon_total').html(res.cart.coupon_discount.toFixed(2));
            $('#POS_tax_total').html(res.cart.tax_amount.toFixed(2));
            $('#POS_service_added_list').html(' ');
            $.each(res.cartservice, function (index, value) {
               $('#POS_service_added_list').append(renderCartRowHTML(value, false, null, res.loginas));
            });
            if (res.loginas == 0 || $('#can_override_pos_price_discount').val() === '0') {
               $('input[name=service_type_price]').prop('readonly', true);
            }
            poscurrency();
         }
      });
   });

   $(document).on("click", ".reset_service_rate", function () {
      var baseUrl = window.location.origin;
      var id = $(this).attr('data-id');

      $.ajax({
         type: 'post',
         url: baseUrl + "/admin/changevalue",
         data: { id: id, item_value: 0, reset: true },
         dataType: 'json',
         success: function (res) {
            $('#POS_gross_total').html(res.cart.gross_total.toFixed(2));
            $('#POS_sub_total').html(res.cart.sub_total.toFixed(2));
            $('#POS_addon_total').html(res.cart.addon_price.toFixed(2));
            $('#POS_coupon_total').html(res.cart.coupon_discount.toFixed(2));
            $('#POS_tax_total').html(res.cart.tax_amount.toFixed(2));
            $('#POS_service_added_list').html(' ');
            $.each(res.cartservice, function (index, value) {
               $('#POS_service_added_list').append(renderCartRowHTML(value, false, null, res.loginas));
            });
            if (res.loginas == 0 || $('#can_override_pos_price_discount').val() === '0') {
               $('input[name=service_type_price]').prop('readonly', true);
            }
            poscurrency();
         }
      });
   });

   $(document).on("change", "#edit_POSservice_item_value", function () {
      var baseUrl = window.location.origin;
      var item_value = $(this).val();
      var id = $(this).attr('data-id');
      var order_id = $(this).attr('data-order_id') || $('#pos_order_id').val() || $('#order_id').val() || $('input[name=order_id]').val();

      $.ajax({
         type: 'post',
         url: baseUrl + "/admin/edit_changevalue",
         data: { id: id, item_value: item_value, order_id: order_id },
         dataType: 'json',
         success: function (res) {
            if (res == 400) {
               toastr.error('gross_total Less-than paid_amount');
               return;
            }
            $('#POS_paid_amount').html(res.order_date.paid_amount.toFixed(2));
            $('#POS_gross_total').html(res.order_date.gross_total.toFixed(2));
            $('#POS_sub_total').html(res.order_date.sub_total.toFixed(2));
            $('#POS_addon_total').html(res.order_date.addon_price.toFixed(2));
            $('#POS_coupon_total').html(res.order_date.coupon_discount.toFixed(2));
            $('#POS_tax_total').html(res.order_date.tax_amount.toFixed(2));
            $('#POS_service_added_list').html(' ');
            $.each(res.cartservice, function (index, value) {
               $('#POS_service_added_list').append(renderCartRowHTML(value, true, res.order_date.id, res.loginas));
            });
            if (res.loginas == 0 || $('#can_override_pos_price_discount').val() === '0') {
               $('input[name=service_type_price]').prop('readonly', true);
            }
            poscurrency();
         }
      });
   });

   $(document).on("click", ".edit_reset_service_rate", function () {
      var baseUrl = window.location.origin;
      var id = $(this).attr('data-id');
      var order_id = $(this).attr('data-order_id') || $('#pos_order_id').val() || $('#order_id').val() || $('input[name=order_id]').val();

      $.ajax({
         type: 'post',
         url: baseUrl + "/admin/edit_changevalue",
         data: { id: id, item_value: 0, reset: true, order_id: order_id },
         dataType: 'json',
         success: function (res) {
            if (res == 400) {
               toastr.error('gross_total Less-than paid_amount');
               return;
            }
            $('#POS_paid_amount').html(res.order_date.paid_amount.toFixed(2));
            $('#POS_gross_total').html(res.order_date.gross_total.toFixed(2));
            $('#POS_sub_total').html(res.order_date.sub_total.toFixed(2));
            $('#POS_addon_total').html(res.order_date.addon_price.toFixed(2));
            $('#POS_coupon_total').html(res.order_date.coupon_discount.toFixed(2));
            $('#POS_tax_total').html(res.order_date.tax_amount.toFixed(2));
            $('#POS_service_added_list').html(' ');
            $.each(res.cartservice, function (index, value) {
               $('#POS_service_added_list').append(renderCartRowHTML(value, true, res.order_date.id, res.loginas));
            });
            if (res.loginas == 0 || $('#can_override_pos_price_discount').val() === '0') {
               $('input[name=service_type_price]').prop('readonly', true);
            }
            poscurrency();
         }
      });
   });

   $(document).on("change", "#POSservice_type_price", function () {
      var baseUrl = window.location.origin;
      var price = $(this).val();
      var id = $(this).attr('data-id')

      $.ajax({
         type: 'post',
         url: baseUrl + "/admin/changeamount",
         data: { id: id, price: price },
         dataType: 'json',
         success: function (res) {

            $('#POS_gross_total').html(res.cart.gross_total.toFixed(2))
            $('#POS_sub_total').html(res.cart.sub_total.toFixed(2))
            $('#POS_addon_total').html(res.cart.addon_price.toFixed(2))
            $('#POS_coupon_total').html(res.cart.coupon_discount.toFixed(2))
            $('#POS_tax_total').html(res.cart.tax_amount.toFixed(2))
            $('#POS_service_added_list').html(' ')
            $.each(res.cartservice, function (index, value) {
               $('#POS_service_added_list').append(renderCartRowHTML(value, false, null, res.loginas));
            })
            if (res.loginas == 0 || $('#can_override_pos_price_discount').val() === '0') {
               $('input[name=service_type_price]').prop('readonly', true)
            }
            poscurrency()
         }
      })
   })




   $(document).on("change", "#edit_POSservice_type_price", function () {
      var baseUrl = window.location.origin;
      var price = $(this).val();
      var id = $(this).attr('data-id')
      var order_id = $(this).attr('data-order_id') || $('#pos_order_id').val() || $('#order_id').val() || $('input[name=order_id]').val();

      $.ajax({
         type: 'post',
         url: baseUrl + "/admin/edit_changeamount",
         data: { id: id, price: price, order_id },
         dataType: 'json',
         success: function (res) {
            if (res == 400) {
               toastr.error('gross_total Less-than paid_amount')
            }
            $('#POS_paid_amount').html(res.order_date.paid_amount.toFixed(2))
            $('#POS_gross_total').html(res.order_date.gross_total.toFixed(2))
            $('#POS_sub_total').html(res.order_date.sub_total.toFixed(2))
            $('#POS_addon_total').html(res.order_date.addon_price.toFixed(2))
            $('#POS_coupon_total').html(res.order_date.coupon_discount.toFixed(2))
            $('#POS_tax_total').html(res.order_date.tax_amount.toFixed(2))
            $('#POS_service_added_list').html(' ')
            $.each(res.cartservice, function (index, value) {
               $('#POS_service_added_list').append(renderCartRowHTML(value, true, res.order_date.id, res.loginas));
            })
            if (res.loginas == 0 || $('#can_override_pos_price_discount').val() === '0') {
               $('input[name=service_type_price]').prop('readonly', true)
            }
            poscurrency()
         }
      })
   })


   $(document).on("change", "#edit_POSservice_type_quntity", function () {
      var baseUrl = window.location.origin;
      var qty = $(this).val();
      var id = $(this).attr('data-id')
      var order_id = $(this).attr('data-order_id') || $('#pos_order_id').val() || $('#order_id').val() || $('input[name=order_id]').val();

      $.ajax({
         type: 'post',
         url: baseUrl + "/admin/edit_changequntity",
         data: { id: id, qty: qty, order_id },
         dataType: 'json',
         success: function (res) {
            if (res == 400) {
               toastr.error('gross_total Less-than paid_amount')
            }
            $('#POS_paid_amount').html(res.order_date.paid_amount.toFixed(2))
            $('#POS_gross_total').html(res.order_date.gross_total.toFixed(2))
            $('#POS_sub_total').html(res.order_date.sub_total.toFixed(2))
            $('#POS_addon_total').html(res.order_date.addon_price.toFixed(2))
            $('#POS_coupon_total').html(res.order_date.coupon_discount.toFixed(2))
            $('#POS_tax_total').html(res.order_date.tax_amount.toFixed(2))
            $('#POS_service_added_list').html(' ')
            $.each(res.cartservice, function (index, value) {
               $('#POS_service_added_list').append(renderCartRowHTML(value, true, res.order_date.id, res.loginas));
            })
            if (res.loginas == 0 || $('#can_override_pos_price_discount').val() === '0') {
               $('input[name=service_type_price]').prop('readonly', true)
            }
            poscurrency()
         }
      })
   })






   $(document).on("change", "#POSservice_type_quntity", function () {
      var baseUrl = window.location.origin;
      var qty = $(this).val();
      var id = $(this).attr('data-id')

      $.ajax({
         type: 'post',
         url: baseUrl + "/admin/changequntity",
         data: { id: id, qty: qty },
         dataType: 'json',
         success: function (res) {

            $('#POS_gross_total').html(res.cart.gross_total.toFixed(2))
            $('#POS_sub_total').html(res.cart.sub_total.toFixed(2))
            $('#POS_addon_total').html(res.cart.addon_price.toFixed(2))
            $('#POS_coupon_total').html(res.cart.coupon_discount.toFixed(2))
            $('#POS_tax_total').html(res.cart.tax_amount.toFixed(2))
            $('#POS_service_added_list').html(' ')
            $.each(res.cartservice, function (index, value) {
               $('#POS_service_added_list').append(renderCartRowHTML(value, false, null, res.loginas));
            })
            if (res.loginas == 0 || $('#can_override_pos_price_discount').val() === '0') {
               $('input[name=service_type_price]').prop('readonly', true)
            }
            poscurrency()
         }
      })
   })



   $(document).ready(function () {
      var baseUrl = window.location.origin;

      function isPosEditOrderMode() {
         return $('#edit_addons_pos_cart_submit').length > 0 || $('#pos_addons_order_id').length > 0 || $('#pos_mode').val() === 'edit';
      }

      function getPosEditOrderId() {
         return $('#pos_addons_order_id').val() || $('#order_id').val() || '';
      }

      window.updatePosModalAddonsPreview = function () {
         var sym = $('input[name="sym"]').val() || '$';
         var qty = Math.max(1, parseFloat($('#pos_addons_item_qty').val()) || 1);
         var unitTotal = 0;
         $('#POS_addons .pos-addon-checkbox').each(function () {
            var $cb = $(this);
            var id = $cb.val();
            var $card = $cb.closest('.pos-addon-modal-card');
            var $priceInput = $('#pos_addon_price_' + id);
            var priceVal = Math.max(0, parseFloat($priceInput.val()) || 0);
            if ($cb.prop('checked')) {
               unitTotal += priceVal;
               $card.addClass('border-primary bg-light-subtle');
            } else {
               $card.removeClass('border-primary bg-light-subtle');
            }
         });
         var lineTotal = unitTotal * qty;
         $('#pos_modal_addons_total_preview').text(sym + lineTotal.toFixed(2));
         if (qty > 1) {
            $('#pos_modal_addons_qty_hint').text('(' + sym + unitTotal.toFixed(2) + ' × ' + qty + ')');
         } else {
            $('#pos_modal_addons_qty_hint').text('');
         }
      };

      // Backward-compatible helper for store-switch / clearcart callers
      window.syncPosAddonsUI = function (addonIdsStr, addonTotalVal) {
         var cleanTotal = Math.max(0, parseFloat(addonTotalVal) || 0);
         $('#POS_addon_total').html(cleanTotal.toFixed(2));
      };

      function applyPosItemAddonsResponse(res, isEdit) {
         if (!res || res == 400 || res.success === false) {
            if (typeof toastr !== 'undefined') toastr.error((res && res.message) || 'Failed to save item addons.');
            return;
         }
         if (isEdit) {
            var ord = res.order_date || {};
            $('#POS_paid_amount').html((Number(ord.paid_amount) || 0).toFixed(2));
            $('#POS_gross_total').html((Number(ord.gross_total) || 0).toFixed(2));
            $('#POS_sub_total').html((Number(ord.sub_total) || 0).toFixed(2));
            $('#POS_addon_total').html((Number(ord.addon_price) || 0).toFixed(2));
            $('#POS_coupon_total').html((Number(ord.coupon_discount) || 0).toFixed(2));
            $('#POS_tax_total').html((Number(ord.tax_amount) || 0).toFixed(2));
            if (Array.isArray(res.cartservice)) {
               $('#POS_service_added_list').html('');
               $.each(res.cartservice, function (index, value) {
                  $('#POS_service_added_list').append(renderCartRowHTML(value, true, ord.id, res.loginas));
               });
            }
         } else {
            var crt = res.cart || {};
            $('#POS_gross_total').html((Number(crt.gross_total) || 0).toFixed(2));
            $('#POS_sub_total').html((Number(crt.sub_total) || 0).toFixed(2));
            $('#POS_addon_total').html((Number(crt.addon_price) || 0).toFixed(2));
            $('#POS_coupon_total').html((Number(crt.coupon_discount) || 0).toFixed(2));
            $('#POS_tax_total').html((Number(crt.tax_amount) || 0).toFixed(2));
            if (Array.isArray(res.cartservice)) {
               $('#POS_service_added_list').html('');
               $.each(res.cartservice, function (index, value) {
                  $('#POS_service_added_list').append(renderCartRowHTML(value, false, null, res.loginas));
               });
            }
         }
         if (res.loginas == 0 || $('#can_override_pos_price_discount').val() === '0') {
            $('input[name=service_type_price]').prop('readonly', true);
         }
         poscurrency();
      }

      // Build a single addon card inside #POS_addons (preserves .pos-stepper.pos-stepper-addon contract)
      function renderPosModalAddonCardHtml(addonObj, currSym, savedMatch) {
         var adId = Number(addonObj.id);
         var adNameEsc = $('<div>').text(String(addonObj.addon || addonObj.name || '')).html();
         var defaultPriceNum = Number(addonObj.price);
         if (!Number.isFinite(defaultPriceNum) || defaultPriceNum < 0) defaultPriceNum = 0;
         var defaultPriceStr = defaultPriceNum.toFixed(2);
         var effectiveValStr = (savedMatch && savedMatch.price !== undefined)
            ? Number(savedMatch.price).toFixed(2)
            : defaultPriceStr;
         var isChecked = Boolean(savedMatch);

         var subHint = '';
         if (addonObj._previouslySavedOnly) {
            subHint = '<span class="badge bg-warning-subtle text-warning border border-warning-subtle ms-1">Previously Saved</span>';
         } else if (addonObj.is_inherited && addonObj.matched_job_type_name) {
            var parentEsc = $('<div>').text(String(addonObj.matched_job_type_name)).html();
            subHint = ' <span class="badge bg-info-subtle text-info border border-info-subtle ms-1" title="Inherited from parent Job Type">From ' + parentEsc + '</span>';
         }

         return (
            '<div class="col-md-6">' +
               '<div class="card h-100 border p-2 mb-0 d-flex flex-row align-items-center justify-content-between rounded-3 addon-clickable pos-addon-modal-card" data-id="' + adId + '">' +
                  '<label class="d-flex align-items-center gap-2 mb-0 flex-grow-1 cursor-pointer" for="update_customer_read_' + adId + '" role="button">' +
                     '<input class="form-check-input mb-1 pos-addon-checkbox" type="checkbox" id="update_customer_read_' + adId + '" name="addon" value="' + adId + '" data-addon-name="' + adNameEsc + '" data-default-price="' + defaultPriceStr + '"' + (isChecked ? ' checked' : '') + '>' +
                     '<div>' +
                        '<h6 class="mb-0 fw-semibold text-dark">' + adNameEsc + subHint + '</h6>' +
                        '<small class="text-muted">Default: ' + currSym + defaultPriceStr + ' / pc</small>' +
                     '</div>' +
                  '</label>' +
                  '<div class="d-flex align-items-center ms-2 flex-shrink-0">' +
                     '<div class="pos-stepper pos-stepper-addon">' +
                        '<button type="button" class="pos-stepper-btn pos-stepper-btn-minus" tabindex="-1" aria-label="Decrease addon amount"></button>' +
                        '<input type="number" class="pos-stepper-input pos-modal-addon-price" name="addon_price_' + adId + '" id="pos_addon_price_' + adId + '" data-addon-id="' + adId + '" data-default-price="' + defaultPriceStr + '" value="' + effectiveValStr + '" min="0" step="0.25" title="Unit Addon Amount">' +
                        '<button type="button" class="pos-stepper-btn pos-stepper-btn-plus" tabindex="-1" aria-label="Increase addon amount"></button>' +
                     '</div>' +
                  '</div>' +
               '</div>' +
            '</div>'
         );
      }

      // Open Addons modal scoped to a specific cart item row (strict job-type / sub-type lineage filtering)
      $(document).on('click', '.pos-item-addons-btn', function (e) {
         e.preventDefault();
         var $btn = $(this);
         if ($btn.prop('disabled')) return;

         var itemId = $btn.attr('data-id') || '';
         var itemName = $btn.attr('data-item-name') || 'Item';
         var itemJobTypeId = $btn.attr('data-job-type-id') || '';
         var fallbackJobTypeId = $('#pos2_active_job_type_id').val() || '';
         var activeStoreId = $('#pos_store_id').val() || $('#pos_staff_store_id').val() || '';
         var $row = $btn.closest('tr');
         var liveQty = parseFloat($row.find('.pos-table-input-qty').val()) || parseFloat($btn.attr('data-qty')) || 1;
         var orderId = $btn.attr('data-order_id') || getPosEditOrderId();

         var savedAddons = [];
         try {
            var raw = $btn.attr('data-addons');
            if (raw) savedAddons = JSON.parse(raw);
            if (!Array.isArray(savedAddons)) savedAddons = [];
         } catch (_) { savedAddons = []; }

         var savedById = {};
         savedAddons.forEach(function (ad) {
            if (ad && ad.id) savedById[Number(ad.id)] = ad;
         });

         $('#pos_addons_item_id').val(itemId);
         $('#pos_addons_item_qty').val(liveQty);
         if (orderId && $('#pos_addons_order_id').length) {
            $('#pos_addons_order_id').val(orderId);
         }

         var safeItemName = $('<div>').text(itemName).html();
         $('#pos_addons_modal_item_label').html(
            'Addons for: <strong class="text-primary">' + safeItemName + '</strong>' +
            (liveQty > 1 ? (' <span class="badge bg-secondary-subtle text-secondary ms-1">Qty: ' + liveQty + '</span>') : '')
         );

         var $container = $('#POS_addons');
         $container.html(
            '<div class="col-12 text-center py-4 text-muted">' +
               '<i class="fas fa-spinner fa-spin me-2"></i>Loading addons for this job type...' +
            '</div>'
         );
         window.updatePosModalAddonsPreview();
         $('#addons').modal('show');

         var reqQuery = {
            service_list_id: itemId,
            job_type_id: itemJobTypeId,
            fallback_job_type_id: fallbackJobTypeId,
            store_id: activeStoreId
         };
         if (orderId) reqQuery.order_id = orderId;

         $.ajax({
            type: 'GET',
            url: baseUrl + '/pos-2/item-addons',
            data: reqQuery,
            dataType: 'json',
            success: function (res) {
               // Ignore stale response if cashier clicked another item before AJAX completed
               if (String($('#pos_addons_item_id').val()) !== String(itemId)) return;

               var currSym = $('input[name="sym"]').val() || '$';
               var resolvedList = (res && Array.isArray(res.addons)) ? res.addons : [];
               var seenIds = {};
               var htmlParts = [];

               if (res && res.lineage_label) {
                  var safeLineage = $('<div>').text(res.lineage_label).html();
                  $('#pos_addons_modal_item_label').html(
                     'Addons for: <strong class="text-primary">' + safeItemName + '</strong>' +
                     ' <span class="badge bg-info-subtle text-info border border-info-subtle ms-1">' + safeLineage + '</span>' +
                     (liveQty > 1 ? (' <span class="badge bg-secondary-subtle text-secondary ms-1">Qty: ' + liveQty + '</span>') : '')
                  );
               }

               resolvedList.forEach(function (ad) {
                  var aid = Number(ad.id);
                  seenIds[aid] = true;
                  htmlParts.push(renderPosModalAddonCardHtml(ad, currSym, savedById[aid] || null));
               });

               // Preserve previously saved addons on edited orders even if currently unpriced on this job type
               savedAddons.forEach(function (ad) {
                  if (!ad || !ad.id) return;
                  var aid = Number(ad.id);
                  if (seenIds[aid]) return;
                  htmlParts.push(renderPosModalAddonCardHtml({
                     id: aid,
                     addon: ad.name || ad.addon || ('Addon #' + aid),
                     price: Number(ad.default_price !== undefined ? ad.default_price : ad.price) || 0,
                     _previouslySavedOnly: true
                  }, currSym, ad));
               });

               if (htmlParts.length === 0) {
                  $container.html(
                     '<div class="col-12 text-center py-4">' +
                        '<div class="text-muted mb-1"><i class="fa fa-puzzle-piece fa-2x opacity-50"></i></div>' +
                        '<h6 class="fw-bold text-muted mb-1">No addons configured for this job type</h6>' +
                        '<small class="text-muted">Set addon prices for this job type or its parent under <strong>Services &rsaquo; Service Addons</strong>.</small>' +
                     '</div>'
                  );
               } else {
                  $container.html(htmlParts.join(''));
               }

               window.updatePosModalAddonsPreview();
            },
            error: function () {
               if (String($('#pos_addons_item_id').val()) !== String(itemId)) return;
               $container.html(
                  '<div class="col-12 text-center py-4 text-danger">' +
                     '<i class="fa fa-exclamation-triangle me-2"></i>Unable to load addons for this job type.' +
                  '</div>'
               );
               window.updatePosModalAddonsPreview();
            }
         });
      });

      $(document).on('change', '#POS_addons .pos-addon-checkbox', function () {
         window.updatePosModalAddonsPreview();
      });

      $(document).on('input change', '#POS_addons .pos-modal-addon-price', function () {
         var addonId = $(this).attr('data-addon-id');
         var val = parseFloat($(this).val());
         if (!isNaN(val) && val > 0) {
            $('#POS_addons .pos-addon-checkbox[value="' + addonId + '"]').prop('checked', true);
         }
         window.updatePosModalAddonsPreview();
      });

      $('#addons').on('show.bs.modal', function () {
         window.updatePosModalAddonsPreview();
      });

      $("#add_addons_pos_cart_submit").click(function (e) {
         e.preventDefault();
         if (!$('#pos_addons_item_id').val()) return;
         $.ajax({
            type: 'POST',
            url: baseUrl + "/admin/item_addons",
            data: $('#add_addons_pos_cart').serialize(),
            dataType: 'json',
            success: function (res) {
               $('#addons').modal('hide');
               applyPosItemAddonsResponse(res, false);
            },
            error: function (xhr) {
               var msg = (xhr && xhr.responseJSON && xhr.responseJSON.message) || 'Error saving item addons.';
               if (typeof toastr !== 'undefined') toastr.error(msg);
            }
         });
      });

      $("#edit_addons_pos_cart_submit").click(function (e) {
         e.preventDefault();
         if (!$('#pos_addons_item_id').val()) return;
         $.ajax({
            type: 'POST',
            url: baseUrl + "/admin/edit_item_addons",
            data: $('#add_addons_pos_cart').serialize(),
            dataType: 'json',
            success: function (res) {
               $('#addons').modal('hide');
               applyPosItemAddonsResponse(res, true);
            },
            error: function (xhr) {
               var msg = (xhr && xhr.responseJSON && xhr.responseJSON.message) || 'Error saving item addons.';
               if (typeof toastr !== 'undefined') toastr.error(msg);
            }
         });
      });

      // Clear all addons for the currently active modal item
      $(document).on('click', '#btn_modal_clear_addons', function (e) {
         e.preventDefault();
         var itemId = $('#pos_addons_item_id').val();
         if (!itemId) return;

         $('#POS_addons .pos-addon-checkbox').prop('checked', false);
         $('#POS_addons .pos-modal-addon-price').each(function () {
            var defPrice = $(this).attr('data-default-price') || '0.00';
            $(this).val(Number(defPrice).toFixed(2));
         });
         window.updatePosModalAddonsPreview();

         var isEdit = isPosEditOrderMode();
         var endpoint = isEdit ? "/admin/edit_item_addons" : "/admin/item_addons";
         var payload = { service_list_id: itemId, clear_addons: '1' };
         if (isEdit) {
            payload.order_id = getPosEditOrderId();
         }

         $.ajax({
            type: 'POST',
            url: baseUrl + endpoint,
            data: payload,
            dataType: 'json',
            success: function (res) {
               $('#addons').modal('hide');
               applyPosItemAddonsResponse(res, isEdit);
            }
         });
      });
   });



   $(document).on("click", '#POS_coupon_model_show', function () {
      var customer = $('#single-select').val()
      var baseUrl = window.location.origin;
      if (customer) {
         $.ajax({
            type: 'GET',
            url: baseUrl + "/admin/couponlist/" + customer,
            dataType: 'json',
            success: function (res) {
               console.log(res.couponlist);
               $('#coupon_area').html('');
               if (res.couponlist.length < 1) {
                  $('#coupon_search').html('');
                  $('#coupon_area').html('<div class="p-2 center"><div class=""><div class="card-body p-2 "> <h3 class="text-center text-danger">No Coupon List Found</h3> </div></div></div>')
               }
               $.each(res.couponlist, function (index, value) {
                  console.log(value);

                  // Check if coupon already applied or not applicable due to min purchase
                  const isApplied = res.cart.coupon_id == value.id;
                  const isDisabled = res.cart.sub_total + res.cart.addon_price < value.min_purchase;

                  // Decide button to show: Apply or Remove
                  let actionButton = '';
                  if (isApplied) {
                     actionButton = `
            <button id='POS_remove_coupon' type="button" data-id="${value.id}"  class="btn btn-xxs btn-danger">
                Remove <span class="btn-icon-end"><i class="fas fa-trash"></i></span>
            </button>
        `;
                  } else {
                     actionButton = `
            <button type="button" class="btn btn-xxs btn-whatsapp" 
                id="POS_apply_coupon" 
                data-id="${value.id}" 
                ${isDisabled ? 'disabled' : ''}>
                Apply <span class="btn-icon-end"><i class="fas fa-save"></i></span>
            </button>
        `;
                  }

                  $('#coupon_area').append(`
        <div class="card">
            <div class="card-body p-0">
                <div class="col-12 mb-1 p-2">
                    <div class="d-flex justify-content-between">
                        <h5>${value.titel}</h5>
                        <h5>Coupon code: ${value.code}</h5>
                    </div>
                    <div class="d-flex justify-content-between">
                        <span>Discount: <strong class="couponsymbol">${value.discount}</strong></span>
                        <span>Min. Purchase Amount: <strong class="couponsymbol">${value.min_purchase}</strong></span>
                    </div>
                    <div class="d-flex justify-content-end mb-0">
                        ${actionButton}
                    </div>
                    ${isApplied ? '<div class="d-flex justify-content-between"><span class="text-secondary">This Coupon Currently Applied</span></div>' : ''}
                </div>
            </div>
        </div>
    `);
               });
               couponcurrency();
               $('#POS_coupon_model').modal('show');
            },

         });

      } else {
         toastr.warning('Select Customer First ')
      }

   })




   $(document).on("click", '#edit_POS_coupon_model_show', function () {
      var customer = $('#customer_id').val()
      var order_id = $('#order_id').val()
      var baseUrl = window.location.origin;
      if (customer) {
         $.ajax({
            type: 'POST',
            url: baseUrl + "/admin/edit_couponlist",
            dataType: 'json',
            data: { customer, order_id },
            success: function (res) {
               console.log(res.couponlist);
               $('#coupon_area').html('');
               if (res.couponlist.length < 1) {
                  $('#coupon_search').html('');
                  $('#coupon_area').html('<div class="p-2 center"><div class=""><div class="card-body p-2 "> <h3 class="text-center text-danger">No Coupon List Found</h3> </div></div></div>')
               }
               $.each(res.couponlist, function (index, value) {
                  const isApplied = res.order_date.coupon_id == value.id;
                  const isDisabled = res.order_date.sub_total + res.order_date.addon_price < value.min_purchase;

                  let actionButton = '';

                  if (isApplied) {
                     actionButton = '<button id="edit_POS_remove_coupon" type="button" data-order_id="' + res.order_date.id + '" data-id="' + value.id + '" class="btn btn-xxs btn-danger">Remove <span class="btn-icon-end"><i class="fas fa-trash"></i></span></button>';
                  } else {
                     actionButton = '<button type="button" class="btn btn-xxs btn-whatsapp" id="edit_POS_apply_coupon" data-order_id="' + res.order_date.id + '" data-id="' + value.id + '" ' + (isDisabled ? 'disabled' : '') + '>Apply <span class="btn-icon-end"><i class="fas fa-save"></i></span></button>';
                  }

                  $('#coupon_area').append(
                     '<div class="card">' +
                     '<div class="card-body p-0">' +
                     '<div class="col-12 mb-1 p-2">' +
                     '<div class="d-flex justify-content-between">' +
                     '<h5>' + value.titel + '</h5>' +
                     '<h5>Coupon code: ' + value.code + '</h5>' +
                     '</div>' +
                     '<div class="d-flex justify-content-between">' +
                     '<span>Discount: <strong class="couponsymbol">' + value.discount + '</strong></span>' +
                     '<span>Min. Purchase Amount: <strong class="couponsymbol">' + value.min_purchase + '</strong></span>' +
                     '</div>' +
                     '<div class="d-flex justify-content-end mb-0">' +
                     actionButton +
                     '</div>' +
                     (isApplied ? '<div class="d-flex justify-content-between"><span class="text-secondary">This Coupon Currently Applied</span></div>' : '') +
                     '</div>' +
                     '</div>' +
                     '</div>'
                  );
               });
               couponcurrency();
               $('#POS_coupon_model').modal('show');
            },

         });

      } else {
         toastr.warning('Select Customer First ')
      }

   })





   $(document).on('click', "#POS_remove_coupon", function () {
      var couponid = $(this).attr('data-id')
      var baseUrl = window.location.origin;
      $.ajax({
         type: 'GET',
         url: baseUrl + "/admin/removecoupon/" + couponid,
         dataType: 'json',
         success: function (res) {
            $('#POS_coupon_model').modal('hide');
            $('#POS_gross_total').html(res.cart.gross_total.toFixed(2))
            $('#POS_sub_total').html(res.cart.sub_total.toFixed(2))
            $('#POS_addon_total').html(res.cart.addon_price.toFixed(2))
            $('#POS_coupon_total').html(res.cart.coupon_discount.toFixed(2))
            $('#POS_tax_total').html(res.cart.tax_amount.toFixed(2))

            poscurrency()
         }

      })
   })


   $(document).on('click', "#POS_apply_coupon", function () {
      var couponid = $(this).attr('data-id')
      var baseUrl = window.location.origin;
      $.ajax({
         type: 'GET',
         url: baseUrl + "/admin/couponadd/" + couponid,
         dataType: 'json',
         success: function (res) {
            $('#POS_coupon_model').modal('hide');
            $('#POS_gross_total').html(res.cart.gross_total.toFixed(2))
            $('#POS_sub_total').html(res.cart.sub_total.toFixed(2))
            $('#POS_addon_total').html(res.cart.addon_price.toFixed(2))
            $('#POS_coupon_total').html(res.cart.coupon_discount.toFixed(2))
            $('#POS_tax_total').html(res.cart.tax_amount.toFixed(2))

            poscurrency()
         }

      })
   })



      $(document).on('click', "#edit_POS_remove_coupon", function () {
      var couponid = $(this).attr('data-id')
      var order_id = $(this).attr('data-order_id')
      var baseUrl = window.location.origin;
      $.ajax({
         type: 'POST',
         url: baseUrl + "/admin/edit_couponremove",
         dataType: 'json',
         data: { couponid, order_id },
         success: function (res) {
            if (res == 400) {
               toastr.error('gross_total Less-than paid_amount')
            }
            $('#POS_coupon_model').modal('hide');
            $('#POS_paid_amount').html(res.order_date.paid_amount.toFixed(2))
            $('#POS_gross_total').html(res.order_date.gross_total.toFixed(2))
            $('#POS_sub_total').html(res.order_date.sub_total.toFixed(2))
            $('#POS_addon_total').html(res.order_date.addon_price.toFixed(2))
            $('#POS_coupon_total').html(res.order_date.coupon_discount.toFixed(2))
            $('#POS_tax_total').html(res.order_date.tax_amount.toFixed(2))

            poscurrency()
         }

      })
   })



   $(document).on('click', "#edit_POS_apply_coupon", function () {
      var couponid = $(this).attr('data-id')
      var order_id = $(this).attr('data-order_id')
      var baseUrl = window.location.origin;
      $.ajax({
         type: 'POST',
         url: baseUrl + "/admin/edit_couponadd",
         dataType: 'json',
         data: { couponid, order_id },
         success: function (res) {
            if (res == 400) {
               toastr.error('gross_total Less-than paid_amount')
            }
            $('#POS_coupon_model').modal('hide');
            $('#POS_paid_amount').html(res.order_date.paid_amount.toFixed(2))
            $('#POS_gross_total').html(res.order_date.gross_total.toFixed(2))
            $('#POS_sub_total').html(res.order_date.sub_total.toFixed(2))
            $('#POS_addon_total').html(res.order_date.addon_price.toFixed(2))
            $('#POS_coupon_total').html(res.order_date.coupon_discount.toFixed(2))
            $('#POS_tax_total').html(res.order_date.tax_amount.toFixed(2))

            poscurrency()
         }

      })
   })





   $(document).on('click', "#POS_coupon_code", function () {
      var code = $('input[name=coupon_code]').val()
      if (code.length !== 6) {
         toastr.warning('Please Enter Valid Coupon Code')
      } else {
         var baseUrl = window.location.origin;
         $.ajax({
            type: 'GET',
            url: baseUrl + "/admin/manualcoupon/" + code,
            dataType: 'json',
            success: function (res) {
               if (res.status === "error") {
                  toastr.error(res.message)
               }
               $('#POS_coupon_model').modal('hide');
               $('input[name=coupon_code]').val('')
               $('#POS_gross_total').html(res.cart.gross_total.toFixed(2))
               $('#POS_sub_total').html(res.cart.sub_total.toFixed(2))
               $('#POS_addon_total').html(res.cart.addon_price.toFixed(2))
               $('#POS_coupon_total').html(res.cart.coupon_discount.toFixed(2))
               $('#POS_tax_total').html(res.cart.tax_amount.toFixed(2))

               poscurrency()
            }

         })
      }
   })



   $(document).on('click', "#edit_POS_coupon_code", function () {
      var code = $('input[name=coupon_code]').val()
      var order_id = $('#order_id').val()
      if (code.length !== 6) {
         toastr.warning('Please Enter Valid Coupon Code')
      } else {
         var baseUrl = window.location.origin;
         $.ajax({
            type: 'POST',
            url: baseUrl + "/admin/edit_manualcoupon",
            dataType: 'json',
            data: { code, order_id },
            success: function (res) {
               if (res == 400) {
                  toastr.error('gross_total Less-than paid_amount')
               }
               if (res.status === "error") {
                  toastr.error(res.message)
               }
               $('#POS_coupon_model').modal('hide');
               $('input[name=coupon_code]').val('')
               $('#POS_paid_amount').html(res.order_date.paid_amount.toFixed(2))
               $('#POS_gross_total').html(res.order_date.gross_total.toFixed(2))
               $('#POS_sub_total').html(res.order_date.sub_total.toFixed(2))
               $('#POS_addon_total').html(res.order_date.addon_price.toFixed(2))
               $('#POS_coupon_total').html(res.order_date.coupon_discount.toFixed(2))
               $('#POS_tax_total').html(res.order_date.tax_amount.toFixed(2))

               poscurrency()
            }

         })
      }
   })




   $(document).on("click", '#POS_payment_model_show', function () {
      var store = $('#pos_store_id').val() || $('#pos_staff_store_id').val();
      var customer = $('#single-select').val();
      var serviselength = $('#POS_service_added_list tr').length;
      var currentOrderType = $('#pos_order_type').val() || 'Counter & Counter';
      var isRoutePickup = isPosRoutePickup(currentOrderType);
      var baseUrl = window.location.origin;

      if (!store || store === '0') {
         toastr.warning('Please Select Store');
         return;
      }
      if (!customer || customer === '0') {
         toastr.warning('Please Select Customer');
         if (typeof window.openPosCustomerSelectModal === 'function') {
            window.openPosCustomerSelectModal();
         }
         return;
      }

      $('#modal_customer_id').val(customer);
      $('#modal_store_id').val(store);
         $.ajax({
            type: 'GET',
            url: baseUrl + "/admin/paymentdata/",
            dataType: 'json',
            success: function (res) {
               $('#POS_payment_type_list').html('<option value="0" disabled>Choose Payment Type</option>');
               $.each(res.payment, function (index, value) {
                  var isSelected = (res.default_payment_type && String(value.id) === String(res.default_payment_type)) ? ' selected' : '';
                  $('#POS_payment_type_list').append('<option value="' + value.id + '"' + isSelected + '>' + value.ac_name + '</option>');
               });
               if (res.default_payment_type) {
                  $('#POS_payment_type_list').val(res.default_payment_type);
               }
               $("#POS_payment_type_list").prop('required', false);
               $('.default-select').selectpicker('refresh');
               let orderDateMin = $('#POS_order_date').val() || new Date(res.cart.order_date).toLocaleDateString('en-CA');
               let chosenReady = $('#POS_ready_date').val() || (res.cart.ready_date ? new Date(res.cart.ready_date).toLocaleDateString('en-CA') : new Date(res.cart.delivery_date).toLocaleDateString('en-CA'));
               let chosenReadyTime = $('#POS_ready_time').val() || '16:00';
               let chosenDel = $('#POS_delivery_date').val() || new Date(res.cart.delivery_date).toLocaleDateString('en-CA');
               let chosenDelTime = $('#POS_delivery_time').val() || '16:00';
               let chosenPick = $('#POS_pickup_date').val() || (res.cart.pickup_date ? new Date(res.cart.pickup_date).toLocaleDateString('en-CA') : chosenDel);
               let chosenPickTime = $('#POS_pickup_time').val() || '16:00';

               updatePosScheduleGroupsVisibility(currentOrderType, false);

               $('input[name=readydate]').val(chosenReady);
               $('input[name=readydate]').attr('min', orderDateMin);
               $('input[name=readytime]').val(chosenReadyTime);

               $('input[name=deliverydate]').val(chosenDel);
               $('input[name=deliverydate]').attr('min', orderDateMin);
               $('input[name=deliverytime]').val(chosenDelTime);
               $('#deliverydate_hidden').val(chosenDel);

               $('input[name=pickupdate]').val(chosenPick);
               $('input[name=pickupdate]').attr('min', orderDateMin);
               $('input[name=pickuptime]').val(chosenPickTime);
               $('#pickupdate_hidden').val(chosenPick);
                 $('#pos_disc_type_fixed').prop('checked', true);
                 $('#pos_disc_btn_fixed').addClass('active');
                 $('#pos_disc_btn_percent').removeClass('active');
                 var initSym = $('input[name=sym]').val() || '$';
                 $('#pos_discount_prefix').text(initSym);
                 $('#payment_extradiscount_percent_info').text('');

                 var cartGross = (serviselength < 1) ? 0 : ((res.cart && typeof res.cart.gross_total === 'number') ? res.cart.gross_total : 0);
                 var cartSub = (serviselength < 1) ? 0 : ((res.cart && typeof res.cart.sub_total === 'number') ? res.cart.sub_total : 0);
                 var cartAddon = (serviselength < 1) ? 0 : ((res.cart && typeof res.cart.addon_price === 'number') ? res.cart.addon_price : 0);
                 var cartCoupon = (serviselength < 1) ? 0 : ((res.cart && typeof res.cart.coupon_discount === 'number') ? res.cart.coupon_discount : 0);
                 var cartTax = (serviselength < 1) ? 0 : ((res.cart && typeof res.cart.tax_amount === 'number') ? res.cart.tax_amount : 0);
                 var cartTaxPct = (res.cart && res.cart.tax !== undefined) ? res.cart.tax : 0;
                 var cartPaid = (serviselength < 1) ? 0 : ((res.cart && typeof res.cart.paid_amount === 'number') ? res.cart.paid_amount : 0);
                 var initDisc = (serviselength < 1) ? 0 : ((res.cart && Number(res.cart.extra_discount)) ? Number(res.cart.extra_discount) : 0);

                 $('input[name=extradiscount]').val(initDisc);
                 $('#POS_extra_discount_order').val(initDisc > 0 ? initDisc : '');
                $('input[name=paid_amount]').val(cartPaid > 0 ? cartPaid : '')
                $('input[name=note]').val((res.cart && res.cart.notes) || '')
                $('input[name=reference_number]').val('')

               $('#payment_grosstotal').html(cartGross.toFixed(2))
               $('#POS_gross_order').val(cartGross.toFixed(2))
               $('#POS_subtotal_order').val(cartSub.toFixed(2))
               var showAddonOnPosCreate = $('#pos_show_addon_total').val() === '1';
               $('#payment_subtotal').html((showAddonOnPosCreate ? cartSub : (cartSub + cartAddon)).toFixed(2))
               $('#payment_addons').html(cartAddon.toFixed(2))
               $('.pos-payment-addon-row').toggleClass('d-none', !showAddonOnPosCreate);
               $('#payment_coupondiscount').html(cartCoupon.toFixed(2))
               $('#payment_text_amount').html(cartTax.toFixed(2))
               $('#payment_extradiscount').html(initDisc.toFixed(2))
               $('#payment_text_perdent').html(' (' + cartTaxPct + ' %)')
               $('#POS_total_balance').html((cartGross - cartPaid).toFixed(2))

               $('#paid_amount').attr('max', cartGross)
               paymentcurrency();
               $('#POS_payment_model').modal('show');
            }
         })
   })

   function escapePayHtml(val) {
      return String(val === null || val === undefined ? '' : val)
         .replace(/&/g, '&amp;')
         .replace(/</g, '&lt;')
         .replace(/>/g, '&gt;')
         .replace(/"/g, '&quot;')
         .replace(/'/g, '&#39;');
   }

   function fmtPosPayCurrency(amount) {
      var num = Number(amount) || 0;
      var sym = $('input[name="sym"]').val() || '$';
      var pls = String($('input[name="pls"]').val() || '0');
      return pls === '1' ? (num.toFixed(2) + ' ' + sym) : (sym + num.toFixed(2));
   }

   function renderPosEditPaymentHistory(history) {
      var list = Array.isArray(history) ? history : [];
      var activeCount = list.filter(function (p) { return !p.is_voided; }).length;
      $('#posEditPaymentHistoryCount').text(activeCount + (activeCount === 1 ? ' Payment' : ' Payments'));
      var $tbody = $('#posEditPaymentHistoryBody');
      if (!$tbody.length) return;
      if (list.length === 0) {
         $tbody.html('<tr><td colspan="5" class="text-center text-muted py-3">No payments recorded yet.</td></tr>');
         return;
      }
      var rowsHtml = list.map(function (p) {
         var refNote = [p.reference_number ? ('Ref: ' + p.reference_number) : '', p.note || ''].filter(Boolean).join(' • ');
         var rowCls = p.is_voided ? 'text-muted text-decoration-line-through opacity-75' : '';
         var voidTag = p.is_voided
            ? ' <span class="badge bg-danger-subtle text-danger border fs-10 ms-1 text-decoration-none">Voided</span>'
            : '';
         return (
            '<tr class="' + rowCls + '">' +
            '<td class="ps-3 text-nowrap">' + escapePayHtml(p.payment_date_formatted || p.payment_date || '—') + '</td>' +
            '<td><span class="badge bg-primary-subtle text-primary border fs-10">' + escapePayHtml(p.payment_method || p.ac_name || 'Payment') + '</span>' + voidTag + '</td>' +
            '<td class="text-truncate" style="max-width: 180px;" title="' + escapePayHtml(refNote || p.void_reason || '') + '">' + escapePayHtml(refNote || '—') + '</td>' +
            '<td class="text-end fw-semibold ' + (p.is_voided ? 'text-muted' : 'text-success') + '">' + escapePayHtml(fmtPosPayCurrency(p.payment_amount)) + '</td>' +
            '<td class="text-end pe-3 fw-semibold">' + (p.balance_after !== null && p.balance_after !== undefined ? escapePayHtml(fmtPosPayCurrency(p.balance_after)) : '—') + '</td>' +
            '</tr>'
         );
      }).join('');
      $tbody.html(rowsHtml);
   }

   function recalcEditPosPaymentModal() {
      var hidden_disc = Number($('#edit_POS_extra_discount_order_hidden').val()) || 0;
      var disc = Number($('input[name=extradiscount]').val()) || 0;
      var gross = Number($('#POS_gross_order').val()) || 0;
      var prevPaid = Number($('#edit_POS_previous_paid_hidden').val()) || 0;
      var newPay = Number($('#edit_paid_amount').val()) || 0;
      var sub_total = Number($('#POS_subtotal_order').val()) || Number($('input[name=sub]').val()) || 0;
      var newGross = Math.max(0, Number((gross - disc + hidden_disc).toFixed(2)));
      var remainingBeforePay = Math.max(0, Number((newGross - prevPaid).toFixed(2)));
      var remainingAfterPay = Number((newGross - prevPaid - newPay).toFixed(2));

      $('#payment_grosstotal').html(newGross.toFixed(2));
      $('#edit_payment_already_paid').text(fmtPosPayCurrency(prevPaid));
      $('#edit_payment_new_amount').text(fmtPosPayCurrency(newPay));
      $('#edit_paid_amount').attr('max', remainingBeforePay.toFixed(2));
      $('#POS_total_balance').html(Math.max(0, remainingAfterPay).toFixed(2));
      $('#btn_edit_pos_pay_remaining').prop('disabled', remainingBeforePay <= 0.009);

      if (disc > sub_total) {
         $('#POS_worning').html('Discount Amount Cannot Be Greater Than Sub-Total Amount');
         $('#POS_worning_paid').html('');
         $('#edit_cart_submit_for_order, #edit_modal_print_btn').prop('disabled', true);
      } else if (newGross < prevPaid - 0.009) {
         $('#POS_worning').html('Order Total Cannot Be Less Than Already Paid Amount (' + fmtPosPayCurrency(prevPaid) + ')');
         $('#POS_worning_paid').html('');
         $('#edit_cart_submit_for_order, #edit_modal_print_btn').prop('disabled', true);
      } else if (newPay < 0) {
         $('#POS_worning').html('');
         $('#POS_worning_paid').html('New Payment Amount Cannot Be Negative');
         $('#edit_cart_submit_for_order, #edit_modal_print_btn').prop('disabled', true);
      } else if (newPay > remainingBeforePay + 0.009) {
         $('#POS_worning').html('');
         $('#POS_worning_paid').html('New Payment Cannot Exceed Remaining Balance (' + fmtPosPayCurrency(remainingBeforePay) + ')');
         $('#edit_cart_submit_for_order, #edit_modal_print_btn').prop('disabled', true);
      } else {
         $('#POS_worning').html('');
         $('#POS_worning_paid').html('');
         $('#edit_cart_submit_for_order, #edit_modal_print_btn').prop('disabled', false);
      }
   }

   $(document).on("click", '#edit_POS_payment_model_show', function () {
      var customer = $('#customer_id').val() || $('#single-select').val();
      var order_id = $('#order_id').val() || $('#edit_modal_order_id').val();
      var serviselength = $('#POS_service_added_list tr').length;
      var editCurrentOrderType = $('#edit_pos_order_type').val() || 'Counter & Counter';
      var isRoutePickup = isPosRoutePickup(editCurrentOrderType);

      var baseUrl = window.location.origin;
      if (!customer) {
         toastr.warning('Please Select Customer')
      } else {
         $.ajax({
            type: 'POST',
            url: baseUrl + "/admin/edit_paymentdata",
            dataType: 'json',
            data: { customer, order_id },
            success: function (res) {
               $('#POS_payment_type_list').html('<option value="0" disabled>Choose Payment Type</option>');
               var selectedPayType = res.default_payment_type || '';
               $.each(res.payment, function (index, value) {
                  var isSelected = (selectedPayType && (String(value.id) === String(selectedPayType) || String(value.ac_name).toLowerCase() === String(selectedPayType).toLowerCase())) ? ' selected' : '';
                  $('#POS_payment_type_list').append('<option value="' + value.id + '"' + isSelected + '>' + value.ac_name + '</option>');
               });
               if (selectedPayType) {
                  $('#POS_payment_type_list').val(selectedPayType);
               }
               $("#POS_payment_type_list").prop('required', false);
               $('.default-select').selectpicker('refresh');
               let editOrderDateMin = $('#edit_POS_order_date').val() || new Date(res.order_date.order_date).toLocaleDateString('en-CA');
               let editChosenReady = $('#edit_POS_ready_date').val() || (res.order_date.ready_date ? new Date(res.order_date.ready_date).toLocaleDateString('en-CA') : new Date(res.order_date.delivery_date).toLocaleDateString('en-CA'));
               let editChosenReadyTime = $('#edit_POS_ready_time').val() || '16:00';
               let editChosenDel = $('#edit_POS_delivery_date').val() || new Date(res.order_date.delivery_date).toLocaleDateString('en-CA');
               let editChosenDelTime = $('#edit_POS_delivery_time').val() || '16:00';
               let editChosenPick = $('#edit_POS_pickup_date').val() || (res.order_date.pickup_date ? new Date(res.order_date.pickup_date).toLocaleDateString('en-CA') : editChosenDel);
               let editChosenPickTime = $('#edit_POS_pickup_time').val() || '16:00';
               editCurrentOrderType = $('#edit_pos_order_type').val() || res.order_date.order_type || 'Counter & Counter';

               updatePosScheduleGroupsVisibility(editCurrentOrderType, true);

               $('input[name=readydate]').val(editChosenReady);
               $('input[name=readydate]').attr('min', editOrderDateMin);
               $('input[name=readytime]').val(editChosenReadyTime);

               $('input[name=deliverydate]').val(editChosenDel);
               $('input[name=deliverydate]').attr('min', editOrderDateMin);
               $('input[name=deliverytime]').val(editChosenDelTime);
               $('#deliverydate_hidden').val(editChosenDel);

               $('input[name=pickupdate]').val(editChosenPick);
               $('input[name=pickupdate]').attr('min', editOrderDateMin);
               $('input[name=pickuptime]').val(editChosenPickTime);
               $('#pickupdate_hidden').val(editChosenPick);
                 $('#edit_pos_disc_type_fixed').prop('checked', true);
                 $('#edit_pos_disc_btn_fixed').addClass('active');
                 $('#edit_pos_disc_btn_percent').removeClass('active');
                 var initEditSym = $('input[name=sym]').val() || '$';
                 $('#edit_pos_discount_prefix').text(initEditSym);
                 $('#edit_payment_extradiscount_percent_info').text('');
                 var initEditDisc = Number(res.order_date.extra_discount) || 0;
                 var prevPaidNum = Number(res.order_date.paid_amount) || 0;
                 $('input[name=extradiscount]').val(initEditDisc);
                 $('#edit_POS_extra_discount_order').val(initEditDisc > 0 ? initEditDisc : '');
                 $('#edit_POS_extra_discount_order_hidden').val(initEditDisc);
                 $('#edit_POS_previous_paid_hidden').val(prevPaidNum.toFixed(2));
                 $('#edit_paid_amount').val('');
                 $('#edit_POS_payment_note').val('');
                 $('input[name=note]').val(res.order_date.note || res.order_date.notes || '');
                 $('input[name=reference_number]').val('');

               $('#payment_grosstotal').html((Number(res.order_date.gross_total) || 0).toFixed(2));
               $('#POS_gross_order').val((Number(res.order_date.gross_total) || 0).toFixed(2));
               $('#POS_subtotal_order').val((Number(res.order_date.sub_total) || 0).toFixed(2));
               var showAddonOnPosEdit = $('#pos_show_addon_total').val() === '1';
               var editSubNum = Number(res.order_date.sub_total) || 0;
               var editAddonNum = Number(res.order_date.addon_price) || 0;
               $('#payment_subtotal').html((showAddonOnPosEdit ? editSubNum : (editSubNum + editAddonNum)).toFixed(2));
               $('#payment_addons').html(editAddonNum.toFixed(2));
               $('.pos-payment-addon-row').toggleClass('d-none', !showAddonOnPosEdit);
               $('#payment_coupondiscount').html((Number(res.order_date.coupon_discount) || 0).toFixed(2));
               $('#payment_text_amount').html((Number(res.order_date.tax_amount) || 0).toFixed(2));
               $('#payment_extradiscount').html(initEditDisc.toFixed(2));
               $('#payment_text_perdent').html(' (' + (res.order_date.tax || 0) + ' %)');

               renderPosEditPaymentHistory(res.payment_history || []);
               recalcEditPosPaymentModal();
               paymentcurrency();
               $('#POS_payment_model').modal('show');
            }
         })
      }
   })

   $(document).on('click', '#btn_pos_pay_full', function () {
      var disc = Number($('input[name=extradiscount]').val()) || 0;
      var gross = Number($('#POS_gross_order').val()) || 0;
      var newGross = Math.max(0, Number((gross - disc).toFixed(2)));
      $('#paid_amount').val(newGross.toFixed(2)).trigger('input');
   });

   $(document).on('click', '#btn_edit_pos_pay_remaining', function () {
      var hidden_disc = Number($('#edit_POS_extra_discount_order_hidden').val()) || 0;
      var disc = Number($('input[name=extradiscount]').val()) || 0;
      var gross = Number($('#POS_gross_order').val()) || 0;
      var prevPaid = Number($('#edit_POS_previous_paid_hidden').val()) || 0;
      var newGross = Math.max(0, Number((gross - disc + hidden_disc).toFixed(2)));
      var remaining = Math.max(0, Number((newGross - prevPaid).toFixed(2)));
      $('#edit_paid_amount').val(remaining.toFixed(2)).trigger('input');
   });




    $(document).on('change', 'input[name=discount_type]', function () {
       var selected = $(this).val();
       if (selected === 'percent') {
          $('#pos_disc_btn_percent').addClass('active');
          $('#pos_disc_btn_fixed').removeClass('active');
          $('#pos_discount_prefix').text('%');
          $('#POS_extra_discount_order').attr('placeholder', '0 - 100%');
       } else {
          $('#pos_disc_btn_fixed').addClass('active');
          $('#pos_disc_btn_percent').removeClass('active');
          var sym = $('input[name=sym]').val() || '$';
          $('#pos_discount_prefix').text(sym);
          $('#POS_extra_discount_order').attr('placeholder', '0.00');
       }
       $('#POS_extra_discount_order').trigger('input');
    });

    $(document).on('change', 'input[name=edit_discount_type]', function () {
       var selected = $(this).val();
       if (selected === 'percent') {
          $('#edit_pos_disc_btn_percent').addClass('active');
          $('#edit_pos_disc_btn_fixed').removeClass('active');
          $('#edit_pos_discount_prefix').text('%');
          $('#edit_POS_extra_discount_order').attr('placeholder', '0 - 100%');
       } else {
          $('#edit_pos_disc_btn_fixed').addClass('active');
          $('#edit_pos_disc_btn_percent').removeClass('active');
          var sym = $('input[name=sym]').val() || '$';
          $('#edit_pos_discount_prefix').text(sym);
          $('#edit_POS_extra_discount_order').attr('placeholder', '0.00');
       }
       $('#edit_POS_extra_discount_order').trigger('input');
    });

    $(document).on('input', '#POS_extra_discount_order', function () {
       var discType = $('input[name=discount_type]:checked').val() || 'fixed';
       var rawVal = parseFloat($(this).val()) || 0;
       var sub_total = Number($('#POS_subtotal_order').val()) || Number($('input[name=sub]').val()) || 0;
       var gross = Number($('#POS_gross_order').val()) || 0;
       var paid = Number($('input[name=paid_amount]').val()) || 0;

       if (rawVal < 0) {
          rawVal = 0;
          $(this).val(0);
       }

       var disc = 0;
       if (discType === 'percent') {
          if (rawVal > 100) {
             rawVal = 100;
             $(this).val(100);
          }
          disc = (sub_total * rawVal) / 100;
          disc = Math.round(disc * 100) / 100;
          if (rawVal > 0) {
             $('#payment_extradiscount_percent_info').text('(' + rawVal + '%)');
          } else {
             $('#payment_extradiscount_percent_info').text('');
          }
       } else {
          disc = rawVal;
          $('#payment_extradiscount_percent_info').text('');
       }

       $('input[name=extradiscount]').val(disc);
       $('#payment_extradiscount').html(disc.toFixed(2));

       var newGross = Math.max(0, gross - disc);
       $('#payment_grosstotal').html(newGross.toFixed(2));
       $('#paid_amount').attr('max', newGross.toFixed(2));
       $('#POS_total_balance').html((newGross - paid).toFixed(2));

       if (disc > sub_total) {
          $('#POS_worning').html('Discount Amount Cannot Be Greater Than Sub-Total Amount');
          $('#printcheck, #cart_submit_for_order').prop('disabled', true);
       } else if (paid > newGross) {
          $('#POS_worning_paid').html('Paid Amount Cannot Be Greater Than Total Amount');
          $('#printcheck, #cart_submit_for_order').prop('disabled', true);
       } else {
          $('#POS_worning_paid').html('');
          $('#POS_worning').html('');
          $('#printcheck, #cart_submit_for_order').prop('disabled', false);
       }
       extracurrency();
    });

    $(document).on('input', '#edit_POS_extra_discount_order', function () {
       var discType = $('input[name=edit_discount_type]:checked').val() || 'fixed';
       var rawVal = parseFloat($(this).val()) || 0;
       var hidden_disc = Number($('#edit_POS_extra_discount_order_hidden').val()) || 0;
       var sub_total = Number($('#POS_subtotal_order').val()) || Number($('input[name=sub]').val()) || 0;
       var gross = Number($('#POS_gross_order').val()) || 0;
       var paid = Number($('input[name=paid_amount]').val()) || 0;

       if (rawVal < 0) {
          rawVal = 0;
          $(this).val(0);
       }

       var disc = 0;
       if (discType === 'percent') {
          if (rawVal > 100) {
             rawVal = 100;
             $(this).val(100);
          }
          disc = (sub_total * rawVal) / 100;
          disc = Math.round(disc * 100) / 100;
          if (rawVal > 0) {
             $('#edit_payment_extradiscount_percent_info').text('(' + rawVal + '%)');
          } else {
             $('#edit_payment_extradiscount_percent_info').text('');
          }
       } else {
          disc = rawVal;
          $('#edit_payment_extradiscount_percent_info').text('');
       }

       $('input[name=extradiscount]').val(disc);
       $('#payment_extradiscount').html(disc.toFixed(2));
       recalcEditPosPaymentModal();
       extracurrency();
    });

    $(document).on('input', '#paid_amount', function () {
       var disc = Number($('input[name=extradiscount]').val()) || 0;
       var gross = Number($('#POS_gross_order').val()) || 0;
       var paid = Number($('input[name=paid_amount]').val()) || 0;
       var sub_total = Number($('#POS_subtotal_order').val()) || Number($('input[name=sub]').val()) || 0;
       var newGross = Math.max(0, gross - disc);

       $('#POS_total_balance').html((newGross - paid).toFixed(2));

       if (paid > newGross) {
          $('#POS_worning_paid').html('Paid Amount Cannot Be Greater Than Total Amount');
          $('#printcheck, #cart_submit_for_order').prop('disabled', true);
       } else if (disc > sub_total) {
          $('#POS_worning').html('Discount Amount Cannot Be Greater Than Sub-Total Amount');
          $('#printcheck, #cart_submit_for_order').prop('disabled', true);
       } else if (paid < 0) {
          $('#POS_worning_paid').html('Paid Amount Cannot Be Negative');
          $('#printcheck, #cart_submit_for_order').prop('disabled', true);
       } else {
          $('#POS_worning_paid').html('');
          $('#POS_worning').html('');
          $('#printcheck, #cart_submit_for_order').prop('disabled', false);
       }
       payamucurrency();
    });

    $(document).on('input', '#edit_paid_amount', function () {
       recalcEditPosPaymentModal();
       payamucurrency();
    });



   function formatPosSavedAmount(val) {
      var num = Number(val) || 0;
      var sym = $('input[name="sym"]').val() || '$';
      var pls = String($('input[name="pls"]').val() || '0');
      return pls === '1' ? (num.toFixed(2) + ' ' + sym) : (sym + num.toFixed(2));
   }

   function showPosOrderSavedModal(res, isEditUpdate) {
      var ord = (res && res.order) ? res.order : {};
      var cust = (res && res.customer) ? res.customer : {};
      var orderNo = ord.order_id || $('#pos_order_id').val() || '';
      var custName = '';
      if (cust.last_name && cust.first_name) {
         custName = cust.last_name + ', ' + cust.first_name;
      } else if (cust.name) {
         custName = cust.name;
      } else {
         custName = $('#pos_customer_display_input').val() || 'Customer';
      }

      $('#posOrderSavedTitle').text(isEditUpdate ? 'Order Updated Successfully' : 'Order Saved Successfully');
      $('#posOrderSavedSubtitle').text(
         isEditUpdate
            ? 'Your order changes and payment details have been saved.'
            : 'The order has been saved and is ready in the system.'
      );
      $('#posOrderSavedOrderNo').text(orderNo ? ('#' + orderNo) : '—');
      $('#posOrderSavedCustomer').text(custName || '—');
      $('#posOrderSavedTotal').text(formatPosSavedAmount(ord.gross_total));
      $('#posOrderSavedPaid').text(formatPosSavedAmount(ord.paid_amount));
      $('#posOrderSavedBalance').text(formatPosSavedAmount(ord.balance_amount));

      var newOrderUrl = $('#pos_base_url').val() || '/pos-2';
      $('#btnPosOrderSavedNewOrder').attr('href', newOrderUrl);

      var openSavedModal = function () {
         var savedEl = document.getElementById('posOrderSavedModal');
         if (savedEl && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
            bootstrap.Modal.getOrCreateInstance(savedEl, { backdrop: 'static', keyboard: false }).show();
         } else if (savedEl) {
            $('#posOrderSavedModal').modal('show');
         }
      };

      var payEl = document.getElementById('POS_payment_model');
      if (payEl && $(payEl).hasClass('show')) {
         $(payEl).one('hidden.bs.modal', function () {
            openSavedModal();
         });
         var payInst = (typeof bootstrap !== 'undefined' && bootstrap.Modal) ? bootstrap.Modal.getInstance(payEl) : null;
         if (payInst) payInst.hide();
         else $(payEl).modal('hide');
      } else {
         openSavedModal();
      }
   }

   $("#cart_submit_for_order").click(function (e) {
      e.preventDefault();
      var customerId = $('#single-select').val() || $('#modal_customer_id').val() || $('#customer').val() || '0';
      if (!customerId || !(Number(customerId) > 0)) {
         $('#POS_payment_model').modal('hide');
         if (typeof toastr !== 'undefined') {
            toastr.warning('Please select a customer before saving the order.');
         } else {
            alert('Please select a customer before saving the order.');
         }
         if (typeof window.openPosCustomerSelectModal === 'function') {
            window.openPosCustomerSelectModal();
         }
         return false;
      }

      var paid = Number($('input[name=paid_amount]').val())
      var date = $('input[name=deliverydate]').val()
      var date_hidden = $('input[name=deliverydate_hidden]').val()
      var payment_type = $('#POS_payment_type_list').val()
      var baseUrl = window.location.origin;


      if (paid > 0) {
         if (!payment_type) {
            return toastr.warning('Please Select Payment Type')
         }

      }

      if (date < date_hidden) {
         return document.getElementById("POS_worning").innerHTML = "Enter Delivery Date";
      }

      var $btn = $(this);
      var origBtnHtml = $btn.html();
      $btn.prop('disabled', true).html('<i class="fa fa-spinner fa-spin me-2"></i>Saving...');

      var $posForm = $('#pyment_POS_cart').length ? $('#pyment_POS_cart') : $('#posprintform');
      $.ajax({
         type: 'POST',
         url: baseUrl + "/admin/order",
         data: $posForm.serialize(),
         success: function (res) {
            $btn.prop('disabled', false).html(origBtnHtml);
            if (typeof toastr !== 'undefined') {
               toastr.success('Order saved successfully');
            }
            if ($('#posOrderSavedModal').length) {
               showPosOrderSavedModal(res, false);
            } else {
               window.location.href = $('#pos_base_url').val() || '/pos-2';
            }
         },
         error: function (xhr) {
            $btn.prop('disabled', false).html(origBtnHtml);
            var errMsg = (xhr && xhr.responseJSON && xhr.responseJSON.message)
               ? xhr.responseJSON.message
               : 'Error saving order. Please select a customer and try again.';
            if (typeof toastr !== 'undefined') toastr.error(errMsg);
            else alert(errMsg);
         }

      });
   })





   $("#edit_cart_submit_for_order").click(function (e) {
      e.preventDefault();
      var paid = Number($('input[name=paid_amount]').val())
      var date = $('input[name=deliverydate]').val()
      var date_hidden = $('input[name=deliverydate_hidden]').val()
      var payment_type = $('#POS_payment_type_list').val()
      var baseUrl = window.location.origin;


      if (paid > 0) {
         if (!payment_type) {
            return toastr.warning('Please Select Payment Type')
         }

      }

      if (date < date_hidden) {
         return document.getElementById("POS_worning").innerHTML = "Enter Delivery Date";
      }

      var $btn = $(this);
      var origBtnHtml = $btn.html();
      $btn.prop('disabled', true).html('<i class="fa fa-spinner fa-spin me-2"></i>Saving...');

      $.ajax({
         type: 'POST',
         url: baseUrl + "/admin/edit_order",
         data: $('#pyment_POS_cart').serialize(),
         success: function (res) {
            $btn.prop('disabled', false).html(origBtnHtml);
            if (typeof toastr !== 'undefined') {
               toastr.success('Order successfully updated');
            }
            if ($('#posOrderSavedModal').length) {
               showPosOrderSavedModal(res, true);
            } else {
               var targetId = (res && res.order && res.order.id) ? res.order.id : ($('#pos_order_id').val() || $('input[name=order_id]').val());
               setTimeout(function () {
                  window.location.href = baseUrl + "/order/view/" + targetId;
               }, 600);
            }
         },
         error: function (xhr) {
            $btn.prop('disabled', false).html(origBtnHtml);
            var errMsg = (xhr && xhr.responseJSON && (xhr.responseJSON.message || xhr.responseJSON.error))
               ? (xhr.responseJSON.message || xhr.responseJSON.error)
               : 'Failed to update order';
            toastr.error(errMsg);
         }
      });
   });

   $(document).on("click", "#edit_direct_save_btn", function (e) {
      e.preventDefault();
      var order_id = $('#order_id').val() || $('#pos_order_id').val();
      var baseUrl = window.location.origin;

      $.ajax({
         type: 'POST',
         url: baseUrl + "/admin/edit_order_direct",
         data: { order_id: order_id },
         success: function (res) {
            toastr.success('Order changes saved successfully');
            setTimeout(function () {
               window.location.href = baseUrl + "/order/view/" + order_id;
            }, 600);
         },
         error: function (xhr) {
            var errMsg = (xhr && xhr.responseJSON && (xhr.responseJSON.message || xhr.responseJSON.error))
               ? (xhr.responseJSON.message || xhr.responseJSON.error)
               : 'Failed to save order changes';
            toastr.error(errMsg);
         }
      });
   });

   // Edit Mode: Direct Print from POS Cart Toolbar
   $(document).on("click", "#edit_btn_pos_print", function (e) {
      e.preventDefault();
      var order_id = $('#order_id').val() || $('#pos_order_id').val();
      var baseUrl = window.location.origin;
      var $btn = $(this);
      $btn.prop('disabled', true).html('<i class="fa fa-spinner fa-spin me-1"></i><span>Printing...</span>');

      $.ajax({
         type: 'POST',
         url: baseUrl + "/admin/edit_order_direct",
         data: { order_id: order_id },
         success: function (res) {
            toastr.success('Order changes saved. Redirecting to print...');
            setTimeout(function () {
               window.location.href = baseUrl + "/admin/posprint?id=" + encodeURIComponent(order_id);
            }, 300);
         },
         error: function (xhr) {
            $btn.prop('disabled', false).html('<i class="fa fa-print me-1"></i><span>Print</span>');
            var errMsg = (xhr && xhr.responseJSON && (xhr.responseJSON.message || xhr.responseJSON.error))
               ? (xhr.responseJSON.message || xhr.responseJSON.error)
               : 'Failed to save order changes';
            toastr.error(errMsg);
         }
      });
   });

   // Edit Mode: Print from Make Payment Modal
   $(document).on("click", "#edit_modal_print_btn", function (e) {
      e.preventDefault();
      var paid = Number($('input[name=paid_amount]').val());
      var date = $('input[name=deliverydate]').val();
      var date_hidden = $('input[name=deliverydate_hidden]').val();
      var payment_type = $('#POS_payment_type_list').val();
      var baseUrl = window.location.origin;

      if (paid > 0 && !payment_type) {
         return toastr.warning('Please Select Payment Type');
      }

      if (date < date_hidden) {
         return document.getElementById("POS_worning").innerHTML = "Enter Delivery Date";
      }

      var $btn = $(this);
      $btn.prop('disabled', true).html('<i class="fa fa-spinner fa-spin me-2"></i>Printing...');

      $.ajax({
         type: 'POST',
         url: baseUrl + "/admin/edit_order",
         data: $('#pyment_POS_cart').serialize(),
         success: function (res) {
            $('#POS_payment_model').modal('hide');
            toastr.success('Order successfully updated. Redirecting to print...');
            var targetId = (res && res.order && res.order.id) ? res.order.id : ($('#pos_order_id').val() || $('input[name=order_id]').val());
            setTimeout(function () {
               window.location.href = baseUrl + "/admin/posprint?id=" + encodeURIComponent(targetId);
            }, 300);
         },
         error: function (xhr) {
            $btn.prop('disabled', false).html('<i class="fa fa-print me-2"></i>Print');
            var errMsg = (xhr && xhr.responseJSON && (xhr.responseJSON.message || xhr.responseJSON.error))
               ? (xhr.responseJSON.message || xhr.responseJSON.error)
               : 'Failed to update order';
            toastr.error(errMsg);
         }
      });
   });





   // $(document).on('click', '#pri_invo', function () {
   //    var printContents = document.getElementById('invoice_page').innerHTML;
   //    document.body.innerHTML = printContents;
   //    window.print();
   //    location.reload();
   // })

   $(document).ready(function () {
      let todayStr = new Date().toLocaleDateString('en-CA');
      $('#POS_order_date').attr('min', todayStr);
      let orderVal = $('#POS_order_date').val() || todayStr;
      $('#POS_delivery_date').attr('min', orderVal);
      $('#POS_pickup_date').attr('min', orderVal);

      if ($('#edit_POS_order_date').length) {
         let editOrderVal = $('#edit_POS_order_date').val() || todayStr;
         $('#edit_POS_delivery_date').attr('min', editOrderVal);
         $('#edit_POS_pickup_date').attr('min', editOrderVal);
      }

      $('#invoice').modal({
         backdrop: 'static',
         keyboard: false
      })

      $('#POS_payment_model').modal({
         backdrop: 'static',
         keyboard: false
      })
   });


   async function changeOrderStatus(statusid, orderid) {
      var baseUrl = window.location.origin;
      $.ajax({
         type: 'GET',
         url: baseUrl + "/order/changestatus/" + statusid + ',' + orderid,
         dataType: 'json',
         success: function (res) {
            var msg = (res && (res.message || res.messge)) || '';
            if (res && res.status == "error") {
               toastr.error(msg || 'Unable to change order status.');
            } else if (res && res.status == "success") {
               toastr.success(msg || 'Order status changed.');
               setTimeout(() => {
                  location.reload();
               }, 800);
            } else {
               toastr.error(msg || 'Unexpected response while changing order status.');
            }
         },
         error: function (xhr) {
            var errMsg = (xhr && xhr.responseJSON && (xhr.responseJSON.message || xhr.responseJSON.messge))
               ? (xhr.responseJSON.message || xhr.responseJSON.messge)
               : 'Failed to change order status. Please try again.';
            toastr.error(errMsg);
         }
      });
   }


   async function open_patment_model(orderid, options) {
      var opts = options || {};
      var isReleaseMode = Boolean(opts.releaseMode);
      var baseUrl = window.location.origin;
      function escHtml(v) {
         return String(v === null || v === undefined ? '' : v)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
      }

      $.ajax({
         type: 'GET',
         url: baseUrl + "/order/paymodel/" + orderid,
         dataType: 'json',
         success: function (res) {
            var ord = res.order || {};
            var cust = res.customer || { name: 'Unknown Customer' };
            var grossVal = Number(ord.gross_total) || 0;
            var paidVal = Number(ord.paid_amount) || 0;
            var balVal = Math.max(0, Number(ord.balance_amount) || 0);
            var history = Array.isArray(res.payment_history) ? res.payment_history : [];

            var $modalTitle = $('#addpaymentmodel1 .modal-title');
            if ($modalTitle.length) {
               $modalTitle.html(
                  isReleaseMode
                     ? '<i class="fa fa-hand-holding-usd text-success me-2"></i>Pay &amp; Release Order'
                     : '<i class="fa fa-coins text-primary me-2"></i>Record Payment'
               );
            }

            var historyHtml = '';
            if (history.length > 0) {
               var items = history.map(function (p) {
                  return '<div class="d-flex justify-content-between align-items-center py-1 border-bottom small">' +
                     '<span><span class="badge bg-primary-subtle text-primary border me-1">' + escHtml(p.payment_method || p.ac_name || 'Payment') + '</span>' +
                     '<span class="text-muted">' + escHtml(p.payment_date_formatted || '') + '</span></span>' +
                     '<strong class="text-success invosymbol">' + (Number(p.payment_amount) || 0).toFixed(2) + '</strong>' +
                     '</div>';
               }).join('');
               historyHtml =
                  '<div class="mb-3 p-2 rounded border bg-light-subtle">' +
                  '<div class="small fw-semibold text-muted mb-1"><i class="fa fa-history me-1"></i>Prior Payments (' + history.length + ')</div>' +
                  items +
                  '</div>';
            }

            var releaseBannerHtml = isReleaseMode
               ? '<div class="alert alert-warning py-2 px-3 small mb-3 d-flex align-items-center gap-2">' +
                 '<i class="fa fa-info-circle flex-shrink-0"></i>' +
                 '<span>Order <strong>#' + escHtml(ord.order_id || '') + '</strong> is not paid in full. Collect the remaining balance to release the order.</span>' +
                 '</div>'
               : '';

            var releaseSwitchHtml = isReleaseMode
               ? '<div class="border rounded-3 p-2 px-3 mt-3 d-flex align-items-center justify-content-between gap-2">' +
                 '<div>' +
                 '<div class="fw-semibold small">Release &amp; Mark Delivered</div>' +
                 '<small class="text-muted d-block" id="ol_release_hint">Automatically marks order Delivered and frees assigned rack(s) once paid in full</small>' +
                 '</div>' +
                 '<div class="form-check form-switch mb-0 flex-shrink-0">' +
                 '<input class="form-check-input" type="checkbox" role="switch" id="ol_also_release_toggle" checked>' +
                 '</div>' +
                 '</div>'
               : '';

            $('#orderlistpaymentmodel').html(
               '<form id="add_order_payment" method="post" class="need-validation">' +
               releaseBannerHtml +
               '<div class="card border shadow-none mb-3"><div class="card-body p-3 small">' +
               '<div class="d-flex justify-content-between mb-1"><span class="text-muted">Customer:</span><strong>' + escHtml(cust.name || 'Unknown Customer') + '</strong></div>' +
               '<div class="d-flex justify-content-between mb-1"><span class="text-muted">Order ID:</span><strong>#' + escHtml(ord.order_id || '') + '</strong></div>' +
               '<div class="d-flex justify-content-between mb-2"><span class="text-muted">Order Date:</span><span>' + (ord.order_date ? new Date(ord.order_date).toLocaleDateString('en-CA') : '-') + '</span></div>' +
               '<div class="row g-2 text-center border-top pt-2">' +
               '<div class="col-4"><div class="text-muted small">Total</div><div class="fw-bold invosymbol">' + grossVal.toFixed(2) + '</div></div>' +
               '<div class="col-4 border-start border-end"><div class="text-muted small">Paid</div><div class="fw-bold text-success invosymbol">' + paidVal.toFixed(2) + '</div></div>' +
               '<div class="col-4"><div class="text-muted small">Balance</div><div class="fw-bold text-danger invosymbol">' + balVal.toFixed(2) + '</div></div>' +
               '</div></div></div>' +
               historyHtml +
               '<input type="hidden" name="orderid" value="' + escHtml(ord.id) + '">' +
               '<input type="hidden" id="ol_order_no_hidden" value="' + escHtml(ord.order_id || ord.id) + '">' +
               '<input type="hidden" name="balan" value="' + balVal.toFixed(2) + '">' +
               '<input type="hidden" name="source" value="order_list">' +
               '<div class="row g-3">' +
               '<div class="col-md-6">' +
               '<div class="d-flex align-items-center justify-content-between mb-1">' +
               '<label class="form-label fw-semibold mb-0" for="ol_paid_amount_input">Payment Amount <span class="text-danger">*</span></label>' +
               '<button type="button" class="btn btn-xs btn-outline-success rounded-pill px-2 py-0 fw-semibold" id="btn_ol_pay_full">Pay Full</button>' +
               '</div>' +
               '<input type="number" class="form-control" id="ol_paid_amount_input" name="paid" placeholder="0.00" min="0.01" max="' + balVal.toFixed(2) + '" step="0.01" value="' + balVal.toFixed(2) + '" required>' +
               '<small class="text-muted">Remaining after payment: <strong id="ol_balance_after_preview" class="text-success">0.00</strong></small>' +
               '</div>' +
               '<div class="col-md-6">' +
               '<label class="form-label fw-semibold" for="payment">Payment Method <span class="text-danger">*</span></label>' +
               '<select class="form-select" name="payment" id="payment" required>' +
               '<option value="" disabled>Choose Payment Type</option>' +
               '</select>' +
               '</div>' +
               '<div class="col-md-6">' +
               '<label class="form-label fw-semibold" for="ol_ref_input">Reference # <span class="text-muted fw-normal">(Optional)</span></label>' +
               '<input type="text" class="form-control" id="ol_ref_input" name="reference_number" placeholder="Txn / Card / Check #">' +
               '</div>' +
               '<div class="col-md-6">' +
               '<label class="form-label fw-semibold" for="ol_note_input">Payment Note <span class="text-muted fw-normal">(Optional)</span></label>' +
               '<input type="text" class="form-control" id="ol_note_input" name="note" placeholder="' + (isReleaseMode ? 'e.g. Paid on pickup' : 'e.g. Partial payment') + '">' +
               '</div>' +
               '</div>' +
               releaseSwitchHtml +
               '</form>'
            );

            $.each(res.account || [], function (index, data) {
               var sel = (res.default_payment_type && String(data.id) === String(res.default_payment_type)) ? ' selected' : '';
               $('#payment').append('<option value="' + escHtml(data.id) + '"' + sel + '>' + escHtml(data.ac_name) + '</option>');
            });
            if (res.default_payment_type) {
               $('#payment').val(String(res.default_payment_type));
            }

            function syncOlReleaseButtonState() {
               var v = Number($('#ol_paid_amount_input').val()) || 0;
               var rem = Math.max(0, balVal - v);
               $('#ol_balance_after_preview')
                  .text(rem.toFixed(2))
                  .toggleClass('text-danger', rem > 0.009)
                  .toggleClass('text-success', rem <= 0.009);

               var $submitBtn = $('#add_order_payment_submit');
               var $releaseToggle = $('#ol_also_release_toggle');
               if (isReleaseMode && $releaseToggle.length) {
                  var isPartial = rem > 0.009;
                  if (isPartial) {
                     $releaseToggle.prop('checked', false).prop('disabled', true);
                     $('#ol_release_hint').text('Partial payment — full balance must be paid before this order can be released');
                  } else {
                     if ($releaseToggle.prop('disabled')) {
                        $releaseToggle.prop('disabled', false).prop('checked', true);
                     }
                     $('#ol_release_hint').text('Automatically marks order Delivered and frees assigned rack(s) once paid in full');
                  }
                  var willRelease = !isPartial && $releaseToggle.is(':checked');
                  $submitBtn
                     .toggleClass('btn-success', willRelease)
                     .toggleClass('btn-primary', !willRelease)
                     .html(willRelease
                        ? '<i class="fa fa-check-circle me-1"></i><span>Pay &amp; Release Order</span>'
                        : '<i class="fa fa-save me-1"></i><span>' + (isPartial ? 'Record Partial Payment' : 'Save Payment') + '</span>'
                     );
               } else {
                  $submitBtn
                     .removeClass('btn-success')
                     .addClass('btn-primary')
                     .html('<i class="fa fa-save me-1"></i><span>Save Payment</span>');
               }
            }

            $('#btn_ol_pay_full').off('click').on('click', function () {
               $('#ol_paid_amount_input').val(balVal.toFixed(2)).trigger('input');
            });
            $('#ol_paid_amount_input').off('input').on('input', syncOlReleaseButtonState);
            $('#ol_also_release_toggle').off('change').on('change', syncOlReleaseButtonState);
            syncOlReleaseButtonState();

            $('#addpaymentmodel1').modal('show');
            invocurrency();
         },
         error: function (xhr) {
            var errMsg = (xhr && xhr.responseJSON && (xhr.responseJSON.message || xhr.responseJSON.messge))
               ? (xhr.responseJSON.message || xhr.responseJSON.messge)
               : 'Unable to open payment dialog.';
            toastr.error(errMsg);
         }
      });
   }


   $(document).on('submit', '#add_order_payment', function (e) {
      e.preventDefault();
      $('#add_order_payment_submit').trigger('click');
   });

   $('#add_order_payment_submit').click(function (e) {
      e.preventDefault();

      var orderId = $('#add_order_payment input[name=orderid]').val();
      var orderNo = $('#ol_order_no_hidden').val() || orderId;
      var balance = Number($('input[name=balan]').val()) || 0;
      var paid = Number($('input[name=paid]').val()) || 0;
      var payment_type = $('#payment').val();
      var $releaseToggle = $('#ol_also_release_toggle');
      var shouldRelease = Boolean(
         $releaseToggle.length &&
         $releaseToggle.is(':checked') &&
         !$releaseToggle.prop('disabled') &&
         (balance - paid) <= 0.009
      );
      var baseUrl = window.location.origin;

      if (!Number.isFinite(paid) || paid <= 0) {
         return toastr.warning('Please enter a payment amount greater than 0');
      }
      if (paid > balance + 0.009) {
         return toastr.warning('Payment amount cannot exceed remaining balance (' + balance.toFixed(2) + ')');
      }
      if (!payment_type) {
         return toastr.warning('Please select a payment method / account');
      }

      var $btn = $(this);
      var origHtml = $btn.html();
      $btn.prop('disabled', true).html('<i class="fa fa-spinner fa-spin me-2"></i>' + (shouldRelease ? 'Processing...' : 'Saving...'));

      var finishPaymentUi = function () {
         $btn.prop('disabled', false).html(origHtml);
         $('#addpaymentmodel1').modal('hide');
         if (window.orderTable && typeof window.orderTable.ajax === 'object') {
            window.orderTable.ajax.reload(null, false);
         } else {
            setTimeout(function () {
               location.reload();
            }, 250);
         }
      };

      $.ajax({
         type: 'POST',
         url: baseUrl + "/order/addpayment",
         data: $('#add_order_payment').serialize(),
         dataType: 'json',
         success: function (res) {
            if (res && res.status === "success") {
               if (shouldRelease && orderId) {
                  $.ajax({
                     type: 'GET',
                     url: baseUrl + '/order/changestatus/4,' + encodeURIComponent(orderId),
                     dataType: 'json',
                     success: function (stRes) {
                        if (stRes && stRes.status === 'success') {
                           toastr.success('Payment recorded and Order #' + orderNo + ' released & marked Delivered!');
                        } else {
                           toastr.success(res.message || 'Payment recorded successfully');
                           toastr.warning((stRes && (stRes.message || stRes.messge)) || 'Payment saved, but order could not be released automatically.');
                        }
                        finishPaymentUi();
                     },
                     error: function (stXhr) {
                        var stMsg = (stXhr && stXhr.responseJSON && (stXhr.responseJSON.message || stXhr.responseJSON.messge))
                           ? (stXhr.responseJSON.message || stXhr.responseJSON.messge)
                           : 'Payment saved, but order status update failed.';
                        toastr.success(res.message || 'Payment recorded successfully');
                        toastr.warning(stMsg);
                        finishPaymentUi();
                     }
                  });
               } else {
                  toastr.success(res.message || 'Payment recorded successfully');
                  finishPaymentUi();
               }
            } else {
               $btn.prop('disabled', false).html(origHtml);
               toastr.error((res && res.message) || 'Unable to save payment');
            }
         },
         error: function (xhr) {
            $btn.prop('disabled', false).html(origHtml);
            var msg = (xhr && xhr.responseJSON && xhr.responseJSON.message) || 'Failed to record payment. Please try again.';
            toastr.error(msg);
         }
      });
   })


   $('#daily_report_store').on("change", function () {

      var store = $(this).val()
      var date = $('#daily_report_date').val()
      dailyorder(date, store)

   })


   $('#daily_report_date').on("change", function () {

      var store = $('#daily_report_store').val()
      var date = $(this).val()
      dailyorder(date, store)

   })



   $('#order_report_store').on("change", function () {

      var store = $(this).val()
      var startdate = $('#order_report_start_date').val()
      var enddate = $('#order_report_end_date').val()
      var status = $('#order_report_status').val()

      orderreports(store, startdate, enddate, status)
   })


   $('#order_report_status').on("change", function () {

      var status = $(this).val()
      var store = $('#order_report_store').val()
      var startdate = $('#order_report_start_date').val()
      var enddate = $('#order_report_end_date').val()

      orderreports(store, startdate, enddate, status)
   })


   $('#order_report_start_date').on("change", function () {

      var store = $('#order_report_store').val()
      var startdate = $(this).val()
      var enddate = $('#order_report_end_date').val()
      var status = $('#order_report_status').val()

      orderreports(store, startdate, enddate, status)
   })


   $('#order_report_end_date').on("change", function () {

      var store = $('#order_report_store').val()
      var startdate = $('#order_report_start_date').val()
      var enddate = $(this).val()
      var status = $('#order_report_status').val()

      orderreports(store, startdate, enddate, status)
   })



   $('#sales_report_store').on("change", function () {

      var store = $(this).val()
      var startdate = $('#sales_report_start_date').val()
      var enddate = $('#sales_report_end_date').val()

      salesreports(store, startdate, enddate)
   })


   $('#sales_report_start_date').on("change", function () {

      var store = $('#sales_report_store').val()
      var startdate = $(this).val()
      var enddate = $('#sales_report_end_date').val()

      salesreports(store, startdate, enddate)
   })


   $('#sales_report_end_date').on("change", function () {

      var store = $('#sales_report_store').val()
      var startdate = $('#sales_report_start_date').val()
      var enddate = $(this).val()

      salesreports(store, startdate, enddate)
   })



   $('#Expence_report_store').on("change", function () {

      var store = $(this).val()
      var startdate = $('#Expence_report_start_date').val()
      var enddate = $('#Expence_report_end_date').val()

      expencereports(store, startdate, enddate)
   })


   $('#Expence_report_start_date').on("change", function () {

      var store = $('#Expence_report_store').val()
      var startdate = $(this).val()
      var enddate = $('#Expence_report_end_date').val()

      expencereports(store, startdate, enddate)
   })


   $('#Expence_report_end_date').on("change", function () {

      var store = $('#Expence_report_store').val()
      var startdate = $('#Expence_report_start_date').val()
      var enddate = $(this).val()

      expencereports(store, startdate, enddate)
   })





   $('#tax_report_store').on("change", function () {

      var store = $(this).val()
      var startdate = $('#tax_report_start_date').val()
      var enddate = $('#tax_report_end_date').val()
      var filter = $('#tax_report_status').val()

      taxreports(store, startdate, enddate, filter)
   })


   $('#tax_report_start_date').on("change", function () {

      var store = $('#tax_report_store').val()
      var startdate = $(this).val()
      var enddate = $('#tax_report_end_date').val()
      var filter = $('#tax_report_status').val()

      taxreports(store, startdate, enddate, filter)
   })


   $('#tax_report_end_date').on("change", function () {

      var store = $('#tax_report_store').val()
      var startdate = $('#tax_report_start_date').val()
      var enddate = $(this).val()
      var filter = $('#tax_report_status').val()

      taxreports(store, startdate, enddate, filter)
   })


   $('#tax_report_status').on("change", function () {

      var store = $('#tax_report_store').val()
      var startdate = $('#tax_report_start_date').val()
      var enddate = $('#tax_report_end_date').val()
      var filter = $(this).val()

      taxreports(store, startdate, enddate, filter)
   })


   $('#multy').on('change', function () {

      var multy = $('#multy').prop('checked')

      if (!multy) {


         $('#POS_coupon_model').modal('show');
      }

   })


   $(document).on('click', '#order_report_print', function () {

      var printContents = document.getElementById('invoice_page').innerHTML;
      document.body.innerHTML = printContents;
      window.print();
      location.reload();
   })



   $(document).ready(function () {
      var list = Intl.supportedValuesOf('timeZone')
      var timezone = $('#timezone').attr('data-id')

      $.each(list, function (index, value) {
         $('#timezone').append(' <option value="' + value + '" >' + value + '</option>')
      })

      $('select[name=timezone]').val(timezone)
      $('.default-select').selectpicker('refresh');


   })


   $(document).ready(function () {
      orderreport()
   });

   function orderreport() {
      var rowCount = $("#tb_row_order_report tr").length;

      $("#orders_report").text(rowCount);
      var sum = 0;
      $("td:nth-child(4):visible").each(function () {
         sum += Number($(this).text())
      });
      $("#order_report_amount").html(sum.toFixed(2));
   }



   // ==========================================
   // ORDER LIST: SEARCH, STATUS FILTER & PAGINATION
   // ==========================================
   let orderListOffset = 10;
   let orderSearchTimer = null;

   function renderOrderRowHtml(data, accessdata, language, isStaff, login) {
      accessdata = accessdata || {};
      language = language || {};

      const formatDate = (rawDate) => {
         if (!rawDate) return '';
         const date = new Date(rawDate);
         if (isNaN(date.getTime())) return '';
         const dd = String(date.getDate()).padStart(2, '0');
         const mm = String(date.getMonth() + 1).padStart(2, '0');
         const yyyy = date.getFullYear();
         return `${yyyy}-${mm}-${dd}`;
      };

      const orderDateStr = formatDate(data.order_date);
      const deliveryDateStr = formatDate(data.delivery_date);

      const statusMap = {
         1: 'dark',
         2: 'warning',
         3: 'secondary',
         4: 'info',
         5: 'danger',
         6: 'danger'
      };
      const statusClass = statusMap[data.order_status] || 'dark';
      const statusBtn = `<button type="button" class="btn btn-${statusClass} btn-xxs text-nowrap" disabled>${data.orderStatus || ''}</button>`;

      let paymentBtn = '';
      if (Number(data.balance_amount) > 0) {
         if (accessdata.logas === 'custmor') {
            paymentBtn = `<button type="button" class="btn light btn-info btn-xxs mb-2" disabled>${language.Pending || 'Pending'}</button>`;
         } else {
            const canEdit = (!accessdata.roll?.orders || accessdata.roll.orders.includes('edit')) ? '' : 'disabled';
            paymentBtn = `<button onclick="open_patment_model('${data.id}')" type="button" class="btn light btn-success btn-xxs mb-2" ${canEdit}>${language.Add_Payment || 'Add Payment'}</button>`;
         }
      } else {
         paymentBtn = `<button type="button" class="btn light btn-dark btn-xxs mb-2" disabled>${language.Fully_Paid || 'Fully Paid'}</button>`;
      }

      const editBtn = (data.order_status != 6)
         ? `<a href="/admin/edit/${data.id}" class="btn-tbl-action btn-tbl-edit" title="${language.Edit || 'Edit'}"><i class="fas fa-pencil-alt"></i></a>`
         : '';

      const canDeleteOrder = (accessdata.logas !== 'custmor') && (accessdata.topbardata?.is_staff == 0 || (accessdata.roll?.orders && accessdata.roll.orders.includes('delete')));
      const deleteBtn = canDeleteOrder
         ? `<button type="button" class="btn-tbl-action btn-tbl-delete" data-bs-toggle="modal" data-bs-target="#deleteOrderModal" data-id="${data.id}" data-orderid="${data.order_id}" title="${language.Delete || 'Delete'}"><i class="fa fa-trash"></i></button>`
         : '';

      const hideStore = (isStaff || login !== 'master');
      const storeCol = hideStore
         ? `<td class="d-none"></td>`
         : `<td><p class="text-sm mb-0 text-uppercase">${data.storeName || ''}</p></td>`;

      return `
        <tr class="load_data">
          <td>
            <p class="text-sm mb-0 text-nowrap"><span class="me-1">${language.Order_ID || 'Order ID'} :</span><span>${data.order_id || ''}</span></p>
            <p class="text-sm mb-0 text-nowrap"><span class="me-1">${language.Order_Date || 'Order Date'} :</span><span>${orderDateStr}</span></p>
            <p class="text-sm mb-0 text-nowrap"><span class="me-1">${language.Delivery_Date || 'Delivery Date'} :</span><span>${deliveryDateStr}</span></p>
          </td>
          <td>
            <p class="text-sm px-2 mb-0 text-nowrap">${data.name || ''}</p>
            <p class="text-sm px-2 mb-0">${data.number || ''}</p>
          </td>
          <td>
            <p class="text-sm px-2 mb-0 text-nowrap symbol">${data.gross_total || '0'}</p>
          </td>
          <td>${statusBtn}</td>
          <td>
            <p class="text-sm mb-0 text-nowrap"><span class="me-2">${language.Total_Amount || 'Total Amount'} :</span><span class="symbol">${data.gross_total || '0'}</span></p>
            <p class="text-sm mb-1 text-nowrap"><span class="me-2">${language.Paid_Amount || 'Paid Amount'} :</span><span class="symbol">${data.paid_amount || '0'}</span></p>
            ${paymentBtn}
          </td>
          ${storeCol}
          <td class="text-center">
            <div class="tbl-action-group">
              ${editBtn}
              <a href="/order/view/${data.id}" class="btn-tbl-action btn-tbl-view" title="${language.View || 'View'}">
                <i class="fa fa-eye"></i>
              </a>
              <button type="button" class="btn-tbl-action btn-tbl-print" id="print_barcode" data-bs-toggle="modal" data-bs-target="#exampleModalLong" data-id="${data.id}" title="${language.Print || 'Print'}">
                <i class="fa fa-print"></i>
              </button>
              ${deleteBtn}
            </div>
          </td>
        </tr>
      `;
   }

   function fetchFilteredOrders(resetOffset) {
      if (resetOffset) {
         orderListOffset = 0;
      }
      const status = $("#orders_list_status").val() || "";
      const search = ($("#order_list_serach").val() || "").trim();

      $.ajax({
         type: 'GET',
         url: `/order/liststattus/${encodeURIComponent(status)}`,
         data: { search: search },
         success: function (res) {
            const list = res.orderlist || res.orderlists || [];
            const accessdata = res.accessdata || {};
            const language = res.language || {};
            const login = res.login;
            const isStaff = res.isStaff;

            let html = "";
            if (!list || list.length === 0) {
               html = `
                  <tr>
                     <td colspan="7" class="text-center text-danger py-4">
                        ${language.No_Order_List_Found || 'No Order List Found'}
                     </td>
                  </tr>
               `;
               $('#loadMoreorder').addClass("d-none");
            } else {
               list.forEach(function (order) {
                  html += renderOrderRowHtml(order, accessdata, language, isStaff, login);
               });

               if (list.length < 10) {
                  $('#loadMoreorder').addClass("d-none");
               } else {
                  $('#loadMoreorder').removeClass("d-none");
               }
            }

            $("#order_list_tbl").html(html);
            orderListOffset = list.length;

            setTimeout(() => {
               if (typeof forcurrency === 'function') forcurrency();
               if (typeof pagetablecurrency === 'function') pagetablecurrency();
            }, 0);
         },
         error: function (err) {
            console.error("Error fetching filtered orders:", err);
         }
      });
   }

   $(document).ready(function () {
      if ($("#order_list_tbl").length > 0) {
         orderListOffset = $("#order_list_tbl .load_data").length;
         if (orderListOffset < 10) {
            $("#loadMoreorder").addClass("d-none");
         } else {
            $("#loadMoreorder").removeClass("d-none");
         }
      }

      // Search input with debounce & instant Enter key
      $(document).on("input keyup", "#order_list_serach", function (e) {
         if (e.which === 13) {
            e.preventDefault();
            clearTimeout(orderSearchTimer);
            fetchFilteredOrders(true);
            return;
         }
         clearTimeout(orderSearchTimer);
         orderSearchTimer = setTimeout(function () {
            fetchFilteredOrders(true);
         }, 350);
      });

      // Status dropdown change
      $(document).on("change", "#orders_list_status", function () {
         clearTimeout(orderSearchTimer);
         fetchFilteredOrders(true);
      });

      // Load more button
      $(document).on("click", "#loadMoreorder", function (e) {
         e.preventDefault();
         const $btn = $(this);
         const originalText = $btn.html();
         $btn.addClass("disabled").html('<span class="spinner-border spinner-border-sm me-1" role="status" aria-hidden="true"></span> Loading...');

         const status = $("#orders_list_status").val() || "";
         const search = ($("#order_list_serach").val() || "").trim();

         $.ajax({
            type: 'POST',
            url: '/order/getmore',
            data: {
               from: orderListOffset,
               orderstatus: status,
               search: search
            },
            success: function (res) {
               $btn.removeClass("disabled").html(originalText);
               const list = res.orderlists || res.orderlist || [];
               const accessdata = res.accessdata || {};
               const language = res.language || {};
               const login = res.login;
               const isStaff = res.isStaff;

               if (list && list.length > 0) {
                  let html = "";
                  list.forEach(function (order) {
                     html += renderOrderRowHtml(order, accessdata, language, isStaff, login);
                  });
                  $("#order_list_tbl").append(html);
                  orderListOffset += list.length;

                  if (list.length < 10) {
                     $("#loadMoreorder").addClass("d-none");
                  }
               } else {
                  $("#loadMoreorder").addClass("d-none");
               }

               setTimeout(() => {
                  if (typeof forcurrency === 'function') forcurrency();
                  if (typeof pagetablecurrency === 'function') pagetablecurrency();
               }, 0);
            },
            error: function (err) {
               $btn.removeClass("disabled").html(originalText);
               console.error("Error loading more orders:", err);
            }
         });
      });
   });


   $(document).ready(function () {
      sale()
   });

   function sale() {
      var rowCount = $("#tb_row_sales_report tr").length;

      $("#sales_report").text(rowCount);
      var tax = 0;
      $("td:nth-child(8):visible").each(function () {
         tax += Number($(this).text())
      });

      $("#sales_report_tax").html(tax.toFixed(2));
      var sum = 0;
      $("td:nth-child(9):visible").each(function () {
         sum += Number($(this).text())
      });

      $("#sales_report_amount").html(sum.toFixed(2));
   }





   $(document).ready(function () {
      expence()
   });

   function expence() {
      var rowCount = $("#tb_row_expence_report tr").length;
      $("#expence_report").text(rowCount);


      var tax = 0;
      $("td:nth-child(5):visible").each(function () {
         tax += Number($(this).text())
      });
      $("#expence_report_taxamount").html(tax.toFixed(2));


      var sum = 0;
      $("td:nth-child(3):visible").each(function () {
         sum += Number($(this).text())
      });
      $("#expence_report_amount").html(sum.toFixed(2));
   }




   $(document).ready(function () {
      tax()
   });

   function tax() {

      var tax = 0;
      $("td:nth-child(5):visible").each(function () {
         tax += Number($(this).text())
      });
      $("#tax_report_tax").html(tax.toFixed(2));

      var sum = 0;
      $("td:nth-child(6):visible").each(function () {
         sum += Number($(this).text())
      });
      $("#tax_report_amount").html(sum.toFixed(2));
   }




   $(document).ready(function () {
      currency();
   })




   function currency() {
      var sym = $('input[name=sym]').val()
      var pls = $('input[name=pls]').val()

      var thousands_replace = $('input[name=thousands_separator]').val()
      var num = document.getElementsByClassName("symbol")

      if (thousands_replace == '1') {
         var separator = ','
      } else if (thousands_replace == '2') {
         var separator = '.'
      } else if (thousands_replace == '3') {
         var separator = '`'
      } else if (thousands_replace == '4') {
         var separator = ''
      } else {
         var separator = ' '
      }

      for (var i = 0; i < num.length; ++i) {
         var val = num[i]
         var data = val.innerHTML

         var num_parts = data.toString().split(".");
         num_parts[0] = num_parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, separator);

         val.innerHTML = num_parts.join(".")
      }

      if (pls == 1) {
         var users = document.getElementsByClassName('symbol');
         for (var i = 0; i < users.length; ++i) {
            var user = users[i];
            user.innerHTML = user.innerHTML + ' ' + sym;
         }
      } else {
         var users = document.getElementsByClassName('symbol');
         for (var i = 0; i < users.length; ++i) {
            var user = users[i];
            user.innerHTML = sym + ' ' + user.innerHTML;
         }
      }

   }

   function couponcurrency() {
      var sym = $('input[name=sym]').val()
      var pls = $('input[name=pls]').val()


      var thousands_replace = $('input[name=thousands_separator]').val()
      var num = document.getElementsByClassName("couponsymbol")

      if (thousands_replace == '1') {
         var separator = ','
      } else if (thousands_replace == '2') {
         var separator = '.'
      } else if (thousands_replace == '3') {
         var separator = '`'
      } else if (thousands_replace == '4') {
         var separator = ''
      } else {
         var separator = ' '
      }

      for (var i = 0; i < num.length; ++i) {
         var val = num[i]
         var data = val.innerHTML

         var num_parts = data.toString().split(".");
         num_parts[0] = num_parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, separator);

         val.innerHTML = num_parts.join(".")
      }


      if (pls == 1) {
         var users = document.getElementsByClassName('couponsymbol');
         for (var i = 0; i < users.length; ++i) {
            var user = users[i];
            user.innerHTML = user.innerHTML + ' ' + sym;
         }
      } else {
         var users = document.getElementsByClassName('couponsymbol');
         for (var i = 0; i < users.length; ++i) {
            var user = users[i];
            user.innerHTML = sym + ' ' + user.innerHTML;
         }
      }

   }

   function paymentcurrency() {
      var sym = $('input[name=sym]').val()
      var pls = $('input[name=pls]').val()

      var thousands_replace = $('input[name=thousands_separator]').val()
      var num = document.getElementsByClassName("paysymbol")

      if (thousands_replace == '1') {
         var separator = ','
      } else if (thousands_replace == '2') {
         var separator = '.'
      } else if (thousands_replace == '3') {
         var separator = '`'
      } else if (thousands_replace == '4') {
         var separator = ''
      } else {
         var separator = ' '
      }

      for (var i = 0; i < num.length; ++i) {
         var val = num[i]
         var data = val.innerHTML

         var num_parts = data.toString().split(".");
         num_parts[0] = num_parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, separator);

         val.innerHTML = num_parts.join(".")
      }

      if (pls == 1) {
         var users = document.getElementsByClassName('paysymbol');
         for (var i = 0; i < users.length; ++i) {
            var user = users[i];
            user.innerHTML = user.innerHTML + ' ' + sym;
         }
      } else {
         var users = document.getElementsByClassName('paysymbol');
         for (var i = 0; i < users.length; ++i) {
            var user = users[i];
            user.innerHTML = sym + ' ' + user.innerHTML;
         }
      }

   }

   function extracurrency() {
      var sym = $('input[name=sym]').val()
      var pls = $('input[name=pls]').val()


      var thousands_replace = $('input[name=thousands_separator]').val()
      var num = document.getElementsByClassName("extsymbol")

      if (thousands_replace == '1') {
         var separator = ','
      } else if (thousands_replace == '2') {
         var separator = '.'
      } else if (thousands_replace == '3') {
         var separator = '`'
      } else if (thousands_replace == '4') {
         var separator = ''
      } else {
         var separator = ' '
      }

      for (var i = 0; i < num.length; ++i) {
         var val = num[i]
         var data = val.innerHTML

         var num_parts = data.toString().split(".");
         num_parts[0] = num_parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, separator);

         val.innerHTML = num_parts.join(".")
      }

      if (pls == 1) {
         var users = document.getElementsByClassName('extsymbol');
         for (var i = 0; i < users.length; ++i) {
            var user = users[i];
            user.innerHTML = user.innerHTML + ' ' + sym;
         }
      } else {
         var users = document.getElementsByClassName('extsymbol');
         for (var i = 0; i < users.length; ++i) {
            var user = users[i];
            user.innerHTML = sym + ' ' + user.innerHTML;
         }
      }

   }

   function payamucurrency() {
      var sym = $('input[name=sym]').val()
      var pls = $('input[name=pls]').val()


      var thousands_replace = $('input[name=thousands_separator]').val()
      var num = document.getElementsByClassName("pamtsymbol")

      if (thousands_replace == '1') {
         var separator = ','
      } else if (thousands_replace == '2') {
         var separator = '.'
      } else if (thousands_replace == '3') {
         var separator = '`'
      } else if (thousands_replace == '4') {
         var separator = ''
      } else {
         var separator = ' '
      }

      for (var i = 0; i < num.length; ++i) {
         var val = num[i]
         var data = val.innerHTML

         var num_parts = data.toString().split(".");
         num_parts[0] = num_parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, separator);

         val.innerHTML = num_parts.join(".")
      }


      if (pls == 1) {
         var users = document.getElementsByClassName('pamtsymbol');
         for (var i = 0; i < users.length; ++i) {
            var user = users[i];
            user.innerHTML = user.innerHTML + ' ' + sym;
         }
      } else {
         var users = document.getElementsByClassName('pamtsymbol');
         for (var i = 0; i < users.length; ++i) {
            var user = users[i];
            user.innerHTML = sym + ' ' + user.innerHTML;
         }
      }

   }

   window.applyPosAddonTotalVisibility = function (showFlag) {
      var show = (showFlag === true || showFlag === 1 || showFlag === '1' || showFlag === 'true');
      $('#pos_show_addon_total').val(show ? '1' : '0');
      $('#pos_addon_total_row').toggleClass('d-none', !show);
      $('.pos-payment-addon-row').toggleClass('d-none', !show);

      var $subEl = $('#POS_sub_total');
      var $addonEl = $('#POS_addon_total');
      if ($subEl.length) {
         var rawSub = parseFloat($subEl.attr('data-raw-sub'));
         var rawAddon = parseFloat($addonEl.attr('data-raw-addon'));
         if (!isNaN(rawSub)) {
            if (isNaN(rawAddon)) rawAddon = 0;
            var targetSub = show ? rawSub : (rawSub + rawAddon);
            var sym = $('input[name=sym]').val() || '$';
            var pls = $('input[name=pls]').val();
            var thousands_replace = $('input[name=thousands_separator]').val();
            var sep = thousands_replace == '1' ? ',' : (thousands_replace == '2' ? '.' : (thousands_replace == '3' ? '`' : (thousands_replace == '4' ? '' : ' ')));
            var parts = targetSub.toFixed(2).split('.');
            parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, sep);
            var formatted = parts.join('.');
            $subEl.html(pls == 1 ? (formatted + ' ' + sym) : (sym + ' ' + formatted));
         }
      }
   };

   window.poscurrency = poscurrency;
   function poscurrency() {
      var $subEl = $('#POS_sub_total');
      var $addonEl = $('#POS_addon_total');
      if ($subEl.length && $addonEl.length) {
         var subRawTxt = String($subEl.text() || '').trim();
         var addonRawTxt = String($addonEl.text() || '').trim();
         if (/^-?\d+(\.\d+)?$/.test(subRawTxt) && /^-?\d+(\.\d+)?$/.test(addonRawTxt)) {
            var rawSubNum = parseFloat(subRawTxt) || 0;
            var rawAddonNum = parseFloat(addonRawTxt) || 0;
            $subEl.attr('data-raw-sub', rawSubNum.toFixed(2));
            $addonEl.attr('data-raw-addon', rawAddonNum.toFixed(2));
            if ($('#pos_show_addon_total').val() !== '1') {
               $subEl.html((rawSubNum + rawAddonNum).toFixed(2));
            }
         }
      }
      if ($('#POS_addon_total').length && $('#POS_addon_total_input').length) {
         var rawAddonTxt = String($('#POS_addon_total').text() || '').replace(/[^0-9.-]/g, '');
         var parsedAddon = parseFloat(rawAddonTxt);
         if (!isNaN(parsedAddon)) {
            $('#POS_addon_total_input').val(parsedAddon.toFixed(2));
         }
      }
      var sym = $('input[name=sym]').val()
      var pls = $('input[name=pls]').val()


      var thousands_replace = $('input[name=thousands_separator]').val()
      var num = document.getElementsByClassName("possymbol")

      if (thousands_replace == '1') {
         var separator = ','
      } else if (thousands_replace == '2') {
         var separator = '.'
      } else if (thousands_replace == '3') {
         var separator = '`'
      } else if (thousands_replace == '4') {
         var separator = ''
      } else {
         var separator = ' '
      }

      for (var i = 0; i < num.length; ++i) {
         var val = num[i]
         var data = val.innerHTML

         var num_parts = data.toString().split(".");
         num_parts[0] = num_parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, separator);

         val.innerHTML = num_parts.join(".")
      }


      if (pls == 1) {
         var users = document.getElementsByClassName('possymbol');
         for (var i = 0; i < users.length; ++i) {
            var user = users[i];
            user.innerHTML = user.innerHTML + ' ' + sym;
         }
      } else {
         var users = document.getElementsByClassName('possymbol');
         for (var i = 0; i < users.length; ++i) {
            var user = users[i];
            user.innerHTML = sym + ' ' + user.innerHTML;
         }
      }

      if (typeof updatePosCheckoutBtnState === 'function') {
         updatePosCheckoutBtnState();
      }
   }


   function invocurrency() {
      var sym = $('input[name=sym]').val()
      var pls = $('input[name=pls]').val()


      var thousands_replace = $('input[name=thousands_separator]').val()
      var num = document.getElementsByClassName("invosymbol")

      if (thousands_replace == '1') {
         var separator = ','
      } else if (thousands_replace == '2') {
         var separator = '.'
      } else if (thousands_replace == '3') {
         var separator = '`'
      } else if (thousands_replace == '4') {
         var separator = ''
      } else {
         var separator = ' '
      }

      for (var i = 0; i < num.length; ++i) {
         var val = num[i]
         var data = val.innerHTML

         var num_parts = data.toString().split(".");
         num_parts[0] = num_parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, separator);

         val.innerHTML = num_parts.join(".")
      }


      if (pls == 1) {
         var users = document.getElementsByClassName('invosymbol');
         for (var i = 0; i < users.length; ++i) {
            var user = users[i];
            user.innerHTML = user.innerHTML + ' ' + sym;
         }
      } else {
         var users = document.getElementsByClassName('invosymbol');
         for (var i = 0; i < users.length; ++i) {
            var user = users[i];
            user.innerHTML = sym + ' ' + user.innerHTML;
         }
      }

   }









   function dailyorder(date, store) {

      var baseUrl = window.location.origin;
      $.ajax({
         type: 'POST',
         url: baseUrl + "/report/report",
         data: { date, store },
         dataType: 'json',
         success: function (res) {

            $('#daily_report_date').val(new Date(res.date).toLocaleDateString('en-CA'))
            $('select[name=storeid]').val(res.store)
            $('.default-select').selectpicker('refresh');

            $('#daily_report_orders').html(res.orders)
            $('#daily_report_ordersdelivery').html(res.ordersdeliver)
            $('#daily_report_totalsale').html(res.orderstotalseal.toFixed(2))
            $('#daily_report_payment').html(res.totalpay.toFixed(2))
            $('#daily_report_expence').html(res.expence.toFixed(2))
            currency()
         }
      })

   }



   function orderreports(store, startdate, enddate, status) {

      var baseUrl = window.location.origin;
      $.ajax({
         type: 'POST',
         url: baseUrl + "/report/orderreports",
         data: { startdate, store, enddate, status },
         dataType: 'json',
         success: function (res) {

            $('#order_report_start_date').val(new Date(res.startdate).toLocaleDateString('en-CA'))
            $('#order_report_end_date').val(new Date(res.enddate).toLocaleDateString('en-CA'))
            $('select[name=storeid]').val(res.store)
            // $('select[name=status]').val('e')
            $('.default-select').selectpicker('refresh');

            $('#tb_row_order_report').html('')
            $.each(res.orderdata, function (index, value) {

               var status;

               if (value.status == "Pending") {
                  status = 'badge badge-warning';
               } else if (value.status == "Processing") {
                  status = 'badge badge-info';
               } else if (value.status == "Ready To deliver") {
                  status = 'badge badge-secondary';
               } else if (value.status == "Deliver") {
                  status = 'badge badge-primary';
               } else {
                  status = 'badge badge-dark';
               }

               $('#tb_row_order_report').append('<tr>' +
                  '<td> ' + new Date(value.order_date).toLocaleDateString('en-CA') + ' </td>' +
                  '<td>' + value.order_id + ' </td>' +
                  '<td>' + value.custoname + '</td>' +
                  '<td class="symbol">' + value.gross_total + '</td>' +
                  // '<td><span class="symbol"> '+value.status +'</span></td>'+                 
                  '<td><span class="' + status + '">' + value.status + '</span></td>' +
                  '</tr>')
            })


            var rowCount = $("#tb_row_order_report tr").length;

            $("#orders_report").text(rowCount);
            var table = document.getElementById("tb_row_order_report")

            var sum = 0;

            for (var i = 0; i < table.rows.length; i++) {
               sum = sum + parseFloat(table.rows[i].cells[3].innerHTML);
            }


            $("#order_report_amount").html(sum);

            currency()
         }
      })

   }


   function salesreports(store, startdate, enddate) {
      var baseUrl = window.location.origin;
      $.ajax({
         type: 'POST',
         url: baseUrl + "/report/salesreports",
         data: { startdate, store, enddate },
         dataType: 'json',
         success: function (res) {
            $('#sales_report_start_date').val(new Date(res.startdate).toLocaleDateString('en-CA'))
            $('#sales_report_end_date').val(new Date(res.enddate).toLocaleDateString('en-CA'))
            $('select[name=storeid]').val(res.store)
            $('.default-select').selectpicker('refresh');

            $('#tb_row_sales_report').html('')
            $.each(res.salesdata, function (index, value) {

               $('#tb_row_sales_report').append('<tr>' +
                  '<td> ' + new Date(value.order_date).toLocaleDateString('en-CA') + ' </td>' +
                  '<td>' + value.order_id + ' </td>' +
                  '<td>' + value.custoname + '</td>' +
                  '<td class="symbol">' + value.sub_total + '</td>' +
                  '<td class="symbol">' + value.addon_price + '</td>' +
                  '<td class="symbol">' + value.extra_discount + '</td>' +
                  '<td class="symbol">' + value.coupon_discount + '</td>' +
                  '<td class="symbol">' + value.tax_amount + '</td>' +
                  '<td class="symbol">' + value.gross_total + '</td>' +

                  '</tr>')
            });

            var rowCount = $("#tb_row_sales_report tr").length;
            $("#sales_report").text(rowCount);


            var table = document.getElementById("tb_row_sales_report")
            var sum = 0;
            var tax = 0;

            for (var i = 0; i < table.rows.length; i++) {
               tax = tax + parseFloat(table.rows[i].cells[7].innerHTML);
            }

            for (var i = 0; i < table.rows.length; i++) {
               sum = sum + parseFloat(table.rows[i].cells[8].innerHTML);
            }

            document.getElementById("sales_report_amount").innerHTML = sum.toFixed(2);
            document.getElementById("sales_report_tax").innerHTML = tax.toFixed(2);

            currency()



         }

      })
   }


   function expencereports(store, startdate, enddate) {
      var baseUrl = window.location.origin;
      $.ajax({
         type: 'POST',
         url: baseUrl + "/report/expencereport",
         data: { startdate, store, enddate },
         dataType: 'json',
         success: function (res) {
            $('#Expence_report_start_date').val(new Date(res.startdate).toLocaleDateString('en-CA'))
            $('#Expence_report_end_date').val(new Date(res.enddate).toLocaleDateString('en-CA'))
            $('select[name=storeid]').val(res.store)
            $('.default-select').selectpicker('refresh');

            $('#tb_row_expence_report').html('')
            $.each(res.expencedata, function (index, value) {

               $('#tb_row_expence_report').append('<tr>' +
                  '<td> ' + new Date(value.date).toLocaleDateString('en-CA') + ' </td>' +
                  '<td>' + value.cat_name + '</td>' +
                  '<td class="symbol">' + value.amount.toFixed(2) + '</td>' +
                  '<td>' + value.taxpercent + '</td>' +
                  '<td class="symbol">' + value.taxamount.toFixed(2) + '</td>' +
                  '<td>' + value.ac_name + '</td>' +

                  '</tr>')
            });

            var rowCount = $("#tb_row_expence_report tr").length;
            $("#expence_report").text(rowCount);

            var tax = 0;
            $("td:nth-child(5):visible").each(function () {
               tax += Number($(this).text())
            });
            $("#expence_report_taxamount").html(tax.toFixed(2));


            var sum = 0;
            $("td:nth-child(3):visible").each(function () {
               sum += Number($(this).text())
            });
            $("#expence_report_amount").html(sum.toFixed(2));

            currency()



         }

      })
   }



   function taxreports(store, startdate, enddate, filter) {
      var baseUrl = window.location.origin;
      $.ajax({
         type: 'POST',
         url: baseUrl + "/report/taxreport",
         data: { store, startdate, enddate, filter },
         dataType: 'json',
         success: function (res) {
            $('#tax_report_start_date').val(new Date(res.startdate).toLocaleDateString('en-CA'))
            $('#tax_report_end_date').val(new Date(res.enddate).toLocaleDateString('en-CA'))
            $('select[name=storeid]').val(res.store)
            $('select[name=status]').val(res.filter)
            $('.default-select').selectpicker('refresh');

            $('#tb_row_tax_report').html('')
            $.each(res.taxdata, function (index, value) {

               $('#tb_row_tax_report').append('<tr>' +
                  '<td>' + Number(index + 1) + '</td>' +
                  '<td> ' + new Date(value.date).toLocaleDateString('en-CA') + ' </td>' +
                  '<td>' + value.particulars + '</td>' +
                  '<td class="symbol">' + value.befortax.toFixed(2) + '</td>' +
                  '<td class="symbol">' + value.taxamount.toFixed(2) + '</td>' +
                  '<td class="symbol">' + value.amount.toFixed(2) + '</td>' +
                  '</tr>')
            });

            var tax = 0;
            $("td:nth-child(5):visible").each(function () {
               tax += Number($(this).text())
            });
            $("#tax_report_tax").html(tax.toFixed(2));


            var sum = 0;
            $("td:nth-child(6):visible").each(function () {
               sum += Number($(this).text())
            });
            $("#tax_report_amount").html(sum.toFixed(2));

            currency()



         }

      })
   }

   function downloadreport() {
      var baseUrl = window.location.origin;
      var store = $('#order_report_store').val()
      var startdate = $('#order_report_start_date').val()
      var enddate = $('#order_report_end_date').val()

      window.location.href = baseUrl + "/report/export-order/" + startdate + "+" + store + "+" + enddate;

   }


   function downloadsalesreport() {
      var baseUrl = window.location.origin;
      var store = $('#sales_report_store').val()
      var startdate = $('#sales_report_start_date').val()
      var enddate = $('#sales_report_end_date').val()

      window.location.href = baseUrl + "/report/export-sales/" + startdate + "+" + store + "+" + enddate;

   }


   function downloadExpencereport() {
      var baseUrl = window.location.origin;
      var store = $('#Expence_report_store').val()
      var startdate = $('#Expence_report_start_date').val()
      var enddate = $('#Expence_report_end_date').val()

      window.location.href = baseUrl + "/report/export-expence/" + startdate + "+" + store + "+" + enddate;
   }


   function downloadtaxreport() {
      var baseUrl = window.location.origin;
      var store = $('#tax_report_store').val()
      var startdate = $('#tax_report_start_date').val()
      var enddate = $('#tax_report_end_date').val()
      var filter = $('#tax_report_status').val()
      window.location.href = baseUrl + "/report/export-tax/" + startdate + "+" + store + "+" + enddate + "+" + filter;
   }


   $(document).ready(function () {
      var size_item = $('.load_data').length;
      var v = 10;
      $('.load_data').hide(); // hide all divs with class `listing`
      $('.load_data:lt(' + v + ')').show();
      $('#loadMore').click(function () {
         v = (v + 10 <= size_item) ? v + 10 : size_item;
         $('.load_data:lt(' + v + ')').show();
         // hide load more button if all items are visible
         if ($(".load_data:visible").length >= size_item) { $("#loadMore").hide(); }
      });


      $(document).on('click', '#print_barcode', function () {
         var baseUrl = window.location.origin;
         const id = $(this).attr('data-id')

         $.ajax({
            type: 'GET',
            url: baseUrl + '/order/barcode/' + id,
            dataType: 'json',
            success: function (res) {
               $('#add_barcode').html(" ")
               if (!res.service_list || res.service_list.length === 0) {
                  $('#add_barcode').html('<div class="p-4 text-center text-muted"><em>No service items recorded for this order.</em></div>');
                  return;
               }
               $.each(res.service_list, function (index, value) {
                  var a = '#barcode' + index
                  $.each(res.service_list_data, function (x, data) {
                     if (value == data.id) {
                        console.log(data.service_name);
                        $('#add_barcode').append('<div class="mb-3">' +
                           '<h4 class="text-black">' + (res.accessdata && res.accessdata.masterstore ? res.accessdata.masterstore.app_name : 'Laundry') + '</h4>' +
                           '<h5 class="mb-0">Order id: ' + res.order_date[0].order_id + '</h5>' +
                           '<svg class="barcode" style="width: 200px !important;" id="barcode' + index + '"></svg>' +
                           '</div>')
                        var pcsText = (data.no_of_items && parseInt(data.no_of_items) > 1) ? ' (' + data.no_of_items + ' Pcs)' : '';
                        JsBarcode(a, res.order_date[0].order_id, {
                           width: 1.7,
                           height: 100,
                           fontSize: 14,
                           text: data.service_name + pcsText + '[' + data.service_type_name + ']'
                        });
                     }
                  })
               })
            }
         })

      })

      $(document).on('click', '#print_label', function () {
         var printContents = document.getElementById('add_barcode').innerHTML;
         document.body.innerHTML = printContents;
         window.print();
         location.reload();
      })






   });



   //    var size_item = $('.load_data').length;
   // console.log("ordersize",ordersize);

   // $('.load_data').hide(); // hide all divs with class `listing`
   // $('.load_data:lt('+v+')').show();


   //    var size_item = $('.load_data').length;
   // console.log("ordersize",ordersize);

   // $('.load_data').hide(); // hide all divs with class `listing`
   // $('.load_data:lt('+v+')').show();

   function clearCurrency() {
      $('.symbol').each(function () {
         const text = $(this).text();
         const clean = text.replace(/[^\d.-]/g, '');
         $(this).text(clean);
      });
   }

   function applyCurrency() {
      var sym = $('input[name=sym]').val()
      $('.symbol').each(function () {
         const value = parseFloat($(this).text());
         if (!isNaN(value)) {
            $(this).text(sym + value.toFixed(2));
         }
      });
   }

   function forcurrency() {
      clearCurrency();
      applyCurrency();
   }

   $(document).on('click', '#rollmanegemaster', function () {

      var id = $(this).attr('data-rollup-id')
      var act = `/tool/rollUp/${id}`
      console.log(id);

      $.ajax({
         type: 'get',
         url: `/tool/rolldetailstaff/${id}`,
         success: function ({ rolldata }) {
            $('#name_update').attr('value', rolldata.roll)
            $('#roll_type').val(rolldata.rollType)

            $("#updateroll_form_master").attr('action', act)

            $('#update_orders_read').attr('checked', rolldata.orders.includes('read'))
            $('#update_orders_write').attr('checked', rolldata.orders.includes('write'))
            $('#update_orders_edit').attr('checked', rolldata.orders.includes('edit'))
            $('#update_orders_delete').attr('checked', rolldata.orders.includes('delete'))

            $('#update_expense_read').attr('checked', rolldata.expense.includes('read'))
            $('#update_expense_write').attr('checked', rolldata.expense.includes('write'))
            $('#update_expense_edit').attr('checked', rolldata.expense.includes('edit'))
            $('#update_expense_delete').attr('checked', rolldata.expense.includes('delete'))

            $('#update_service_read').attr('checked', rolldata.service.includes('read'))
            $('#update_service_write').attr('checked', rolldata.service.includes('write'))
            $('#update_service_edit').attr('checked', rolldata.service.includes('edit'))
            $('#update_service_delete').attr('checked', rolldata.service.includes('delete'))

            $('#update_reports_read').attr('checked', rolldata.reports.includes('read'))
            $('#update_reports_write').attr('checked', rolldata.reports.includes('write'))
            $('#update_reports_edit').attr('checked', rolldata.reports.includes('edit'))
            $('#update_reports_delete').attr('checked', rolldata.reports.includes('delete'))

            $('#update_customers_read').attr('checked', rolldata.customers.includes('read'))
            $('#update_customers_write').attr('checked', rolldata.customers.includes('write'))
            $('#update_customers_edit').attr('checked', rolldata.customers.includes('edit'))
            $('#update_customers_delete').attr('checked', rolldata.customers.includes('delete'))

            $('#update_tools_read').attr('checked', rolldata.tools.includes('read'))
            $('#update_tools_write').attr('checked', rolldata.tools.includes('write'))
            $('#update_tools_edit').attr('checked', rolldata.tools.includes('edit'))
            $('#update_tools_delete').attr('checked', rolldata.tools.includes('delete'))

            $('#update_mail_read').attr('checked', rolldata.mail.includes('read'))
            $('#update_mail_write').attr('checked', rolldata.mail.includes('write'))
            $('#update_mail_edit').attr('checked', rolldata.mail.includes('edit'))
            $('#update_mail_delete').attr('checked', rolldata.mail.includes('delete'))

            $('#update_master_read').attr('checked', rolldata.master.includes('read'))
            $('#update_master_write').attr('checked', rolldata.master.includes('write'))
            $('#update_master_edit').attr('checked', rolldata.master.includes('edit'))
            $('#update_master_delete').attr('checked', rolldata.master.includes('delete'))

            $('#update_sms_read').attr('checked', rolldata.sms.includes('read'))
            $('#update_sms_write').attr('checked', rolldata.sms.includes('write'))
            $('#update_sms_edit').attr('checked', rolldata.sms.includes('edit'))
            $('#update_sms_delete').attr('checked', rolldata.sms.includes('delete'))

            $('#update_Pay_Out_read').attr('checked', rolldata.Pay_Out.includes('read'))
            $('#update_Pay_Out_write').attr('checked', rolldata.Pay_Out.includes('write'))
            $('#update_Pay_Out_edit').attr('checked', rolldata.Pay_Out.includes('edit'))
            $('#update_Pay_Out_delete').attr('checked', rolldata.Pay_Out.includes('delete'))

            $('#update_master_setting_read').attr('checked', rolldata.master_setting.includes('read'))
            $('#update_master_setting_write').attr('checked', rolldata.master_setting.includes('write'))
            $('#update_master_setting_edit').attr('checked', rolldata.master_setting.includes('edit'))
            $('#update_master_setting_delete').attr('checked', rolldata.master_setting.includes('delete'))

            $('#update_branch_n_store_read').attr('checked', rolldata.branch_n_store.includes('read'))
            $('#update_branch_n_store_write').attr('checked', rolldata.branch_n_store.includes('write'))
            $('#update_branch_n_store_edit').attr('checked', rolldata.branch_n_store.includes('edit'))
            $('#update_branch_n_store_delete').attr('checked', rolldata.branch_n_store.includes('delete'))

            $('#update_staff_read').attr('checked', rolldata.staff.includes('read'))
            $('#update_staff_write').attr('checked', rolldata.staff.includes('write'))
            $('#update_staff_edit').attr('checked', rolldata.staff.includes('edit'))
            $('#update_staff_delete').attr('checked', rolldata.staff.includes('delete'))

            $('#update_pos_read').attr('checked', rolldata.pos.includes('read'))
            $('#update_pos_write').attr('checked', rolldata.pos.includes('write'))
            $('#update_pos_edit').attr('checked', rolldata.pos.includes('edit'))
            $('#update_pos_delete').attr('checked', rolldata.pos.includes('delete'))

            $('#update_roll_read').attr('checked', rolldata.rollaccess.includes('read'))
            $('#update_roll_write').attr('checked', rolldata.rollaccess.includes('write'))
            $('#update_roll_edit').attr('checked', rolldata.rollaccess.includes('edit'))
            $('#update_roll_delete').attr('checked', rolldata.rollaccess.includes('delete'))

            $('#update_coupon_read').attr('checked', rolldata.coupon.includes('read'))
            $('#update_coupon_write').attr('checked', rolldata.coupon.includes('write'))
            $('#update_coupon_edit').attr('checked', rolldata.coupon.includes('edit'))
            $('#update_coupon_delete').attr('checked', rolldata.coupon.includes('delete'))

            $('#update_account_read').attr('checked', rolldata.account.includes('read'))
            $('#update_account_write').attr('checked', rolldata.account.includes('write'))
            $('#update_account_edit').attr('checked', rolldata.account.includes('edit'))
            $('#update_account_delete').attr('checked', rolldata.account.includes('delete'))

            $('#update_notification_setting_read').prop('checked', Boolean(rolldata.notification_setting && rolldata.notification_setting.includes('read')))
            $('#update_notification_setting_edit').prop('checked', Boolean(rolldata.notification_setting && rolldata.notification_setting.includes('edit')))

            $('#update_notification_templates_read').prop('checked', Boolean(rolldata.notification_templates && rolldata.notification_templates.includes('read')))
            $('#update_notification_templates_edit').prop('checked', Boolean(rolldata.notification_templates && rolldata.notification_templates.includes('edit')))

            $('#update_store_setting_read').prop('checked', Boolean(rolldata.store_setting && rolldata.store_setting.includes('read')))
            $('#update_store_setting_edit').prop('checked', Boolean(rolldata.store_setting && rolldata.store_setting.includes('edit')))

            $('#update_printer_setting_read').prop('checked', Boolean(rolldata.printer_setting && rolldata.printer_setting.includes('read')))
            $('#update_printer_setting_edit').prop('checked', Boolean(rolldata.printer_setting && rolldata.printer_setting.includes('edit')))
            $('#update_all_staff_records_read').prop('checked', Boolean(rolldata.all_staff_records && rolldata.all_staff_records.includes('read')))
            $('#update_customer_credentials_edit').prop('checked', Boolean(rolldata.customer_credentials && rolldata.customer_credentials.includes('edit')))

            $('#update_pickup_requests_read').prop('checked', Boolean(rolldata.pickup_requests && rolldata.pickup_requests.includes('read')))
            $('#update_pickup_requests_edit').prop('checked', Boolean(rolldata.pickup_requests && rolldata.pickup_requests.includes('edit')))

            $('#update_delivery_requests_read').prop('checked', Boolean(rolldata.delivery_requests && rolldata.delivery_requests.includes('read')))
            $('#update_delivery_requests_edit').prop('checked', Boolean(rolldata.delivery_requests && rolldata.delivery_requests.includes('edit')))

            $('#update_pickup_settings_read').prop('checked', Boolean(rolldata.pickup_settings && rolldata.pickup_settings.includes('read')))
            $('#update_pickup_settings_write').prop('checked', Boolean(rolldata.pickup_settings && rolldata.pickup_settings.includes('write')))
            $('#update_pickup_settings_edit').prop('checked', Boolean(rolldata.pickup_settings && rolldata.pickup_settings.includes('edit')))
            $('#update_pickup_settings_delete').prop('checked', Boolean(rolldata.pickup_settings && rolldata.pickup_settings.includes('delete')))

            $('#update_delivery_settings_read').prop('checked', Boolean(rolldata.delivery_settings && rolldata.delivery_settings.includes('read')))
            $('#update_delivery_settings_write').prop('checked', Boolean(rolldata.delivery_settings && rolldata.delivery_settings.includes('write')))
            $('#update_delivery_settings_edit').prop('checked', Boolean(rolldata.delivery_settings && rolldata.delivery_settings.includes('edit')))
            $('#update_delivery_settings_delete').prop('checked', Boolean(rolldata.delivery_settings && rolldata.delivery_settings.includes('delete')))

            $('#update_delivery_men_read').prop('checked', Boolean(rolldata.delivery_men && rolldata.delivery_men.includes('read')))
            $('#update_delivery_men_write').prop('checked', Boolean(rolldata.delivery_men && rolldata.delivery_men.includes('write')))
            $('#update_delivery_men_edit').prop('checked', Boolean(rolldata.delivery_men && rolldata.delivery_men.includes('edit')))
            $('#update_delivery_men_delete').prop('checked', Boolean(rolldata.delivery_men && rolldata.delivery_men.includes('delete')))

            $('#update_racks_read').prop('checked', Boolean(rolldata.racks && rolldata.racks.includes('read')))
            $('#update_racks_write').prop('checked', Boolean(rolldata.racks && rolldata.racks.includes('write')))
            $('#update_racks_edit').prop('checked', Boolean(rolldata.racks && rolldata.racks.includes('edit')))
            $('#update_racks_delete').prop('checked', Boolean(rolldata.racks && rolldata.racks.includes('delete')))

            $('#update_route_calendar_read').prop('checked', Boolean(rolldata.route_calendar && rolldata.route_calendar.includes('read')))
            $('#update_route_calendar_edit').prop('checked', Boolean(rolldata.route_calendar && rolldata.route_calendar.includes('edit')))

            $('#update_pos_price_discount_override_edit').prop('checked', Boolean(rolldata.pos_price_discount_override && rolldata.pos_price_discount_override.includes('edit')))
            $('#update_order_payment_collect_write').prop('checked', Boolean(rolldata.order_payment_collect && rolldata.order_payment_collect.includes('write')))
            $('#update_financial_reports_read').prop('checked', Boolean(rolldata.financial_reports && rolldata.financial_reports.includes('read')))



            $('#rollactive').prop('checked', rolldata.delet_flage == 0 ? true : false)



         }
      })

   })

   $(document).on('click', '#rollmanegestore', function () {

      var id = $(this).attr('data-rollup-id')
      var act = `/tool/rollUp/${id}`

      $.ajax({
         type: 'get',
         url: `/tool/rolldetailstaff/${id}`,
         success: function ({ rolldata }) {
            $('#name_update_store').attr('value', rolldata.roll)
            $('#roll_type_store').val(rolldata.rollType)

            $("#updateroll_store_form").attr('action', act)

            $('#updatestore_orders_read').attr('checked', rolldata.orders.includes('read'))
            $('#updatestore_orders_write').attr('checked', rolldata.orders.includes('write'))
            $('#updatestore_orders_edit').attr('checked', rolldata.orders.includes('edit'))
            $('#updatestore_orders_delete').attr('checked', rolldata.orders.includes('delete'))

            $('#updatestore_expense_read').attr('checked', rolldata.expense.includes('read'))
            $('#updatestore_expense_write').attr('checked', rolldata.expense.includes('write'))
            $('#updatestore_expense_edit').attr('checked', rolldata.expense.includes('edit'))
            $('#updatestore_expense_delete').attr('checked', rolldata.expense.includes('delete'))

            $('#updatestore_service_read').attr('checked', rolldata.service.includes('read'))
            $('#updatestore_service_write').attr('checked', rolldata.service.includes('write'))
            $('#updatestore_service_edit').attr('checked', rolldata.service.includes('edit'))
            $('#updatestore_service_delete').attr('checked', rolldata.service.includes('delete'))

            $('#updatestore_reports_read').attr('checked', rolldata.reports.includes('read'))
            $('#updatestore_reports_write').attr('checked', rolldata.reports.includes('write'))
            $('#updatestore_reports_edit').attr('checked', rolldata.reports.includes('edit'))
            $('#updatestore_reports_delete').attr('checked', rolldata.reports.includes('delete'))

            $('#updatestore_customers_read').attr('checked', rolldata.customers.includes('read'))
            $('#updatestore_customers_write').attr('checked', rolldata.customers.includes('write'))
            $('#updatestore_customers_edit').attr('checked', rolldata.customers.includes('edit'))
            $('#updatestore_customers_delete').attr('checked', rolldata.customers.includes('delete'))

            $('#updatestore_tools_read').attr('checked', rolldata.tools.includes('read'))
            $('#updatestore_tools_write').attr('checked', rolldata.tools.includes('write'))
            $('#updatestore_tools_edit').attr('checked', rolldata.tools.includes('edit'))
            $('#updatestore_tools_delete').attr('checked', rolldata.tools.includes('delete'))

            $('#updatestore_mail_read').attr('checked', rolldata.mail.includes('read'))
            $('#updatestore_mail_write').attr('checked', rolldata.mail.includes('write'))
            $('#updatestore_mail_edit').attr('checked', rolldata.mail.includes('edit'))
            $('#updatestore_mail_delete').attr('checked', rolldata.mail.includes('delete'))

            $('#updatestore_master_read').attr('checked', rolldata.master.includes('read'))
            $('#updatestore_master_write').attr('checked', rolldata.master.includes('write'))
            $('#updatestore_master_edit').attr('checked', rolldata.master.includes('edit'))
            $('#updatestore_master_delete').attr('checked', rolldata.master.includes('delete'))

            $('#updatestore_sms_read').attr('checked', rolldata.sms.includes('read'))
            $('#updatestore_sms_write').attr('checked', rolldata.sms.includes('write'))
            $('#updatestore_sms_edit').attr('checked', rolldata.sms.includes('edit'))
            $('#updatestore_sms_delete').attr('checked', rolldata.sms.includes('delete'))

            $('#update_Pay_Out_read').attr('checked', rolldata.Pay_Out.includes('read'))
            $('#update_Pay_Out_write').attr('checked', rolldata.Pay_Out.includes('write'))
            $('#update_Pay_Out_edit').attr('checked', rolldata.Pay_Out.includes('edit'))
            $('#update_Pay_Out_delete').attr('checked', rolldata.Pay_Out.includes('delete'))

            $('#update_master_setting_read').attr('checked', rolldata.master_setting.includes('read'))
            $('#update_master_setting_write').attr('checked', rolldata.master_setting.includes('write'))
            $('#update_master_setting_edit').attr('checked', rolldata.master_setting.includes('edit'))
            $('#update_master_setting_delete').attr('checked', rolldata.master_setting.includes('delete'))

            $('#update_branch_n_store_read').attr('checked', rolldata.branch_n_store.includes('read'))
            $('#update_branch_n_store_write').attr('checked', rolldata.branch_n_store.includes('write'))
            $('#update_branch_n_store_edit').attr('checked', rolldata.branch_n_store.includes('edit'))
            $('#update_branch_n_store_delete').attr('checked', rolldata.branch_n_store.includes('delete'))

            $('#updatestore_staff_read').attr('checked', rolldata.staff.includes('read'))
            $('#updatestore_staff_write').attr('checked', rolldata.staff.includes('write'))
            $('#updatestore_staff_edit').attr('checked', rolldata.staff.includes('edit'))
            $('#updatestore_staff_delete').attr('checked', rolldata.staff.includes('delete'))

            $('#updatestore_pos_read').attr('checked', rolldata.pos.includes('read'))
            $('#updatestore_pos_write').attr('checked', rolldata.pos.includes('write'))
            $('#updatestore_pos_edit').attr('checked', rolldata.pos.includes('edit'))
            $('#updatestore_pos_delete').attr('checked', rolldata.pos.includes('delete'))

            $('#updatestore_roll_read').attr('checked', rolldata.rollaccess.includes('read'))
            $('#updatestore_roll_write').attr('checked', rolldata.rollaccess.includes('write'))
            $('#updatestore_roll_edit').attr('checked', rolldata.rollaccess.includes('edit'))
            $('#updatestore_roll_delete').attr('checked', rolldata.rollaccess.includes('delete'))

            $('#updatestore_coupon_read').attr('checked', rolldata.coupon.includes('read'))
            $('#updatestore_coupon_write').attr('checked', rolldata.coupon.includes('write'))
            $('#updatestore_coupon_edit').attr('checked', rolldata.coupon.includes('edit'))
            $('#updatestore_coupon_delete').attr('checked', rolldata.coupon.includes('delete'))

            $('#updatestore_account_read').attr('checked', rolldata.account.includes('read'))
            $('#updatestore_account_write').attr('checked', rolldata.account.includes('write'))
            $('#updatestore_account_edit').attr('checked', rolldata.account.includes('edit'))
            $('#updatestore_account_delete').attr('checked', rolldata.account.includes('delete'))

            $('#updatestore_notification_setting_read').prop('checked', Boolean(rolldata.notification_setting && rolldata.notification_setting.includes('read')))
            $('#updatestore_notification_setting_edit').prop('checked', Boolean(rolldata.notification_setting && rolldata.notification_setting.includes('edit')))

            $('#updatestore_notification_templates_read').prop('checked', Boolean(rolldata.notification_templates && rolldata.notification_templates.includes('read')))
            $('#updatestore_notification_templates_edit').prop('checked', Boolean(rolldata.notification_templates && rolldata.notification_templates.includes('edit')))

            $('#updatestore_store_setting_read').prop('checked', Boolean(rolldata.store_setting && rolldata.store_setting.includes('read')))
            $('#updatestore_store_setting_edit').prop('checked', Boolean(rolldata.store_setting && rolldata.store_setting.includes('edit')))

            $('#updatestore_printer_setting_read').prop('checked', Boolean(rolldata.printer_setting && rolldata.printer_setting.includes('read')))
            $('#updatestore_printer_setting_edit').prop('checked', Boolean(rolldata.printer_setting && rolldata.printer_setting.includes('edit')))
            $('#updatestore_all_staff_records_read').prop('checked', Boolean(rolldata.all_staff_records && rolldata.all_staff_records.includes('read')))
            $('#updatestore_customer_credentials_edit').prop('checked', Boolean(rolldata.customer_credentials && rolldata.customer_credentials.includes('edit')))

            $('#updatestore_pickup_requests_read').prop('checked', Boolean(rolldata.pickup_requests && rolldata.pickup_requests.includes('read')))
            $('#updatestore_pickup_requests_edit').prop('checked', Boolean(rolldata.pickup_requests && rolldata.pickup_requests.includes('edit')))

            $('#updatestore_delivery_requests_read').prop('checked', Boolean(rolldata.delivery_requests && rolldata.delivery_requests.includes('read')))
            $('#updatestore_delivery_requests_edit').prop('checked', Boolean(rolldata.delivery_requests && rolldata.delivery_requests.includes('edit')))

            $('#updatestore_pickup_settings_read').prop('checked', Boolean(rolldata.pickup_settings && rolldata.pickup_settings.includes('read')))
            $('#updatestore_pickup_settings_write').prop('checked', Boolean(rolldata.pickup_settings && rolldata.pickup_settings.includes('write')))
            $('#updatestore_pickup_settings_edit').prop('checked', Boolean(rolldata.pickup_settings && rolldata.pickup_settings.includes('edit')))
            $('#updatestore_pickup_settings_delete').prop('checked', Boolean(rolldata.pickup_settings && rolldata.pickup_settings.includes('delete')))

            $('#updatestore_delivery_settings_read').prop('checked', Boolean(rolldata.delivery_settings && rolldata.delivery_settings.includes('read')))
            $('#updatestore_delivery_settings_write').prop('checked', Boolean(rolldata.delivery_settings && rolldata.delivery_settings.includes('write')))
            $('#updatestore_delivery_settings_edit').prop('checked', Boolean(rolldata.delivery_settings && rolldata.delivery_settings.includes('edit')))
            $('#updatestore_delivery_settings_delete').prop('checked', Boolean(rolldata.delivery_settings && rolldata.delivery_settings.includes('delete')))

            $('#updatestore_delivery_men_read').prop('checked', Boolean(rolldata.delivery_men && rolldata.delivery_men.includes('read')))
            $('#updatestore_delivery_men_write').prop('checked', Boolean(rolldata.delivery_men && rolldata.delivery_men.includes('write')))
            $('#updatestore_delivery_men_edit').prop('checked', Boolean(rolldata.delivery_men && rolldata.delivery_men.includes('edit')))
            $('#updatestore_delivery_men_delete').prop('checked', Boolean(rolldata.delivery_men && rolldata.delivery_men.includes('delete')))

            $('#updatestore_racks_read').prop('checked', Boolean(rolldata.racks && rolldata.racks.includes('read')))
            $('#updatestore_racks_write').prop('checked', Boolean(rolldata.racks && rolldata.racks.includes('write')))
            $('#updatestore_racks_edit').prop('checked', Boolean(rolldata.racks && rolldata.racks.includes('edit')))
            $('#updatestore_racks_delete').prop('checked', Boolean(rolldata.racks && rolldata.racks.includes('delete')))

            $('#updatestore_route_calendar_read').prop('checked', Boolean(rolldata.route_calendar && rolldata.route_calendar.includes('read')))
            $('#updatestore_route_calendar_edit').prop('checked', Boolean(rolldata.route_calendar && rolldata.route_calendar.includes('edit')))

            $('#updatestore_pos_price_discount_override_edit').prop('checked', Boolean(rolldata.pos_price_discount_override && rolldata.pos_price_discount_override.includes('edit')))
            $('#updatestore_order_payment_collect_write').prop('checked', Boolean(rolldata.order_payment_collect && rolldata.order_payment_collect.includes('write')))
            $('#updatestore_financial_reports_read').prop('checked', Boolean(rolldata.financial_reports && rolldata.financial_reports.includes('read')))



            $('#rollactive').prop('checked', rolldata.delet_flage == 0 ? true : false)



         }
      })

   })
   