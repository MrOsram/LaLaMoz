/* تعهد روزانه — لایهٔ UI (Vanilla، بدون وابستگی، بدون build).
 *
 * قواعد سخت این لایه:
 * - هیچ محاسبهٔ مالی این‌جا نیست: مبلغ/سقف/تصمیم فقط از سرور می‌آید.
 * - بستن مدال = هیچ تصمیمی؛ پذیرش نیازمند کلیک صریح «تأیید نهایی» است.
 * - «رد می‌کنم» هیچ محدودیتی در پلتفرم ایجاد نمی‌کند و چیزی ثبت نمی‌شود (فقط لاگ سرور).
 * - هیچ MutationObserver ای روی document.body نیست (علت ریشه‌ای فریز قبلی چت)؛
 *   فقط یک‌بار `#aop-commit-root` ساخته می‌شود و state داخلی با replaceChildren
 *   به‌روز می‌شود — بدون حلقهٔ بازخورد.
 * - تعداد رندر محدود است (بدون setInterval، بدون polling).
 *
 * API: /api/v1/commitments/*  (نشست + CSRF، same-origin)
 */
(function () {
  "use strict";

  var API = "/api/v1/commitments";
  var state = {
    open: false,
    step: "intro", // intro | confirm | invoice | done | error
    intro: null,
    invoice: null,
    loading: false,
    error: "",
    message: "",
  };
  var root = null;

  /* ------------------------------------------------------------------ utils */

  function fa(n) {
    try {
      if (window.AOPNumber && typeof window.AOPNumber.fa === "function") {
        return window.AOPNumber.fa(n);
      }
    } catch (_) {}
    return String(n).replace(/\d/g, function (d) { return "۰۱۲۳۴۵۶۷۸۹"[d]; });
  }

  function money(n) {
    var value = Number(n) || 0;
    return fa(value.toLocaleString("en-US")) + " تومان";
  }

  function csrfToken() {
    var match = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : "";
  }

  function api(path, options) {
    var opt = options || {};
    var headers = { "Content-Type": "application/json", "X-CSRFToken": csrfToken() };
    return fetch(API + path, {
      method: opt.method || "GET",
      credentials: "same-origin",
      headers: headers,
      body: opt.body ? JSON.stringify(opt.body) : undefined,
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (!response.ok) {
          var error = new Error((data && data.detail) || "خطا در ارتباط با سرور");
          error.code = data && data.code;
          error.status = response.status;
          throw error;
        }
        return data;
      });
    });
  }

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        if (key === "class") node.className = attrs[key];
        else if (key === "text") node.textContent = attrs[key];
        else if (key === "html") node.innerHTML = attrs[key];
        else if (key.slice(0, 2) === "on") node.addEventListener(key.slice(2), attrs[key]);
        else if (attrs[key] !== null && attrs[key] !== undefined) node.setAttribute(key, attrs[key]);
      });
    }
    (children || []).forEach(function (child) { if (child) node.appendChild(child); });
    return node;
  }

  /* ------------------------------------------------------------------- root */

  function ensureRoot() {
    if (root && root.isConnected) return root;
    root = document.getElementById("aop-commit-root");
    if (!root) {
      root = el("div", { id: "aop-commit-root", "aria-live": "polite" });
      document.body.appendChild(root);
    }
    return root;
  }

  function close() {
    state.open = false;
    var host = ensureRoot();
    host.replaceChildren(); // بدون observer، بدون حلقه
    document.documentElement.style.removeProperty("overflow");
    if (lastFocus && lastFocus.focus) {
      try { lastFocus.focus({ preventScroll: true }); } catch (_) {}
    }
    lastFocus = null;
  }

  var lastFocus = null;

  function trapFocus(panel) {
    panel.addEventListener("keydown", function (event) {
      if (event.key === "Escape") { event.preventDefault(); close(); return; }
      if (event.key !== "Tab") return;
      var nodes = panel.querySelectorAll('button,[href],input,select,textarea,[tabindex]:not([tabindex="-1"])');
      if (!nodes.length) return;
      var first = nodes[0];
      var last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });
  }

  /* ---------------------------------------------------------------- content */

  function statusBlock() {
    if (state.loading) {
      return el("div", {}, [
        el("div", { class: "aop-commit-status", "data-state": "loading", text: "در حال دریافت اطلاعات از سرور…" }),
        el("div", { class: "aop-commit-skeleton" }, [el("span"), el("span"), el("span")]),
      ]);
    }
    if (state.error) {
      return el("div", { class: "aop-commit-status", "data-state": "error", text: state.error });
    }
    if (state.message) {
      return el("div", { class: "aop-commit-status", "data-state": "success", text: state.message });
    }
    return null;
  }

  function introView() {
    var intro = state.intro || {};
    var math = el("div", { class: "aop-commit-math" }, [
      el("div", { class: "aop-commit-stat" }, [
        el("b", { text: money(intro.per_task_amount || 10000) }),
        el("span", { text: "به ازای هر فعالیت انجام‌نشده" }),
      ]),
      el("div", { class: "aop-commit-stat" }, [
        el("b", { text: money(intro.daily_cap || 50000) }),
        el("span", { text: "سقف جریمهٔ هر روز" }),
      ]),
    ]);
    return el("div", {}, [
      math,
      el("p", { class: "aop-commit-body", text: intro.body || "در حال دریافت متن تعهد…" }),
      el("div", { class: "aop-commit-actions" }, [
        el("button", {
          class: "aop-commit-btn aop-commit-btn--primary", type: "button", text: "جریمه رو قبول می‌کنم",
          onclick: function () { state.step = "confirm"; render(); },
        }),
        el("button", {
          class: "aop-commit-btn aop-commit-btn--quiet", type: "button",
          text: "رد می‌کنم و بدون تعهد ادامه می‌دم",
          onclick: decline,
        }),
      ]),
      el("p", { class: "aop-commit-hint", text: "بستن این پنجره هیچ تعهدی ایجاد نمی‌کند. این سیستم اختیاری است و هیچ بخشی از لالاموز را محدود نمی‌کند." }),
      statusBlock(),
    ]);
  }

  function confirmView() {
    return el("div", {}, [
      el("p", { class: "aop-commit-body", text: "برای فعال‌شدن تعهد، یک بار دیگر تأیید کن. از این لحظه فعالیت‌هایی که خودت انتخاب می‌کنی و مهلتشان بگذرد، مشمول جریمهٔ روزانه می‌شوند." }),
      el("ul", { class: "aop-commit-list" }, [
        el("li", { class: "aop-commit-row" }, [el("span", { text: "مبلغ هر فعالیت انجام‌نشده" }), el("span", { class: "aop-commit-amount", text: money((state.intro || {}).per_task_amount || 10000) })]),
        el("li", { class: "aop-commit-row" }, [el("span", { text: "سقف روزانه" }), el("span", { class: "aop-commit-amount", text: money((state.intro || {}).daily_cap || 50000) })]),
        el("li", { class: "aop-commit-row" }, [el("span", { text: "پرداخت" }), el("i", { text: "فقط با اقدام مستقیم خودت — بدون برداشت خودکار" })]),
      ]),
      el("div", { class: "aop-commit-actions" }, [
        el("button", {
          class: "aop-commit-btn aop-commit-btn--primary", type: "button", text: "تأیید نهایی تعهد",
          disabled: state.loading ? "disabled" : null, onclick: accept,
        }),
        el("button", {
          class: "aop-commit-btn aop-commit-btn--quiet", type: "button", text: "برگشت",
          onclick: function () { state.error = ""; state.step = "intro"; render(); },
        }),
      ]),
      statusBlock(),
    ]);
  }

  function invoiceView() {
    var invoice = state.invoice || {};
    var rows = (invoice.items || []).map(function (item) {
      return el("li", { class: "aop-commit-row aop-commit-row--missed" }, [
        el("span", { text: item.title || item.quest_client_id }),
        el("span", { class: "aop-commit-amount", text: money(item.amount) }),
      ]);
    });
    if (!rows.length) {
      rows = [el("li", { class: "aop-commit-row aop-commit-row--safe" }, [el("span", { text: "هیچ فعالیت انجام‌نشده‌ای ثبت نشد." })])];
    }
    var decided = invoice.decision && invoice.decision !== "pending";
    return el("div", {}, [
      el("div", { class: "aop-commit-math" }, [
        el("div", { class: "aop-commit-stat" }, [el("b", { text: fa(invoice.missed_count || 0) }), el("span", { text: "فعالیت انجام‌نشده" })]),
        el("div", { class: "aop-commit-stat" }, [el("b", { text: money(invoice.amount || 0) }), el("span", { text: "جریمهٔ محاسبه‌شده" })]),
      ]),
      el("ul", { class: "aop-commit-list" }, rows),
      decided
        ? el("p", { class: "aop-commit-hint", text: invoice.decision === "accepted" ? "این جریمه را پذیرفته‌ای. مبلغ قابل پرداخت: " + money(invoice.payable || 0) : "این جریمه را رد کردی؛ هیچ بدهی ثبت نشد." })
        : el("div", { class: "aop-commit-actions" }, [
            el("button", {
              class: "aop-commit-btn aop-commit-btn--danger", type: "button", text: "این جریمه را می‌پذیرم",
              disabled: state.loading ? "disabled" : null,
              onclick: function () { decide(invoice.id, "accepted"); },
            }),
            el("button", {
              class: "aop-commit-btn aop-commit-btn--quiet", type: "button", text: "رد می‌کنم، بدون بدهی",
              disabled: state.loading ? "disabled" : null,
              onclick: function () { decide(invoice.id, "rejected"); },
            }),
          ]),
      statusBlock(),
    ]);
  }

  /* ----------------------------------------------------------------- actions */

  function decline() {
    state.loading = true;
    state.error = "";
    render();
    api("/decline/", { method: "POST", body: {} })
      .then(function () {
        state.loading = false;
        state.message = "بدون تعهد ادامه می‌دهی؛ هیچ بدهی و محدودیتی ایجاد نشد.";
        state.step = "done";
        render();
      })
      .catch(function (error) {
        state.loading = false;
        state.error = error.message;
        render();
      });
  }

  function accept() {
    if (!state.intro) return;
    state.loading = true;
    state.error = "";
    render();
    api("/accept/", {
      method: "POST",
      body: { consent_sha256: state.intro.consent_sha256, client_request_id: "ui-" + Date.now() },
    })
      .then(function () {
        state.loading = false;
        state.message = "تعهد فعال شد. هر روز فقط یک صورتحساب برایت صادر می‌شود.";
        state.step = "done";
        render();
      })
      .catch(function (error) {
        state.loading = false;
        state.error = error.message;
        if (error.status === 409) state.step = "intro";
        render();
      });
  }

  function decide(invoiceId, decision) {
    state.loading = true;
    state.error = "";
    render();
    api("/invoices/" + invoiceId + "/decide/", { method: "POST", body: { decision: decision } })
      .then(function (invoice) {
        state.invoice = invoice;
        state.loading = false;
        state.message = decision === "accepted" ? "جریمه پذیرفته شد. پرداخت کاملاً اختیاری و دستی است." : "رد شد؛ هیچ بدهی ثبت نشد.";
        render();
      })
      .catch(function (error) {
        state.loading = false;
        state.error = error.message;
        render();
      });
  }

  /* ------------------------------------------------------------------ render */

  function render() {
    if (!state.open) return;
    var host = ensureRoot();
    var title = (state.intro && state.intro.title) || "به قولی که به خودت دادی پایبند بمون!";
    var heading = state.step === "invoice" ? "خلاصهٔ جریمهٔ امروز" : title;
    var panel = el("div", {
      class: "aop-commit-panel", role: "dialog", "aria-modal": "true",
      "aria-labelledby": "aop-commit-title", dir: "rtl",
    }, [
      el("div", { class: "aop-commit-grip", "aria-hidden": "true" }),
      el("div", { class: "aop-commit-head" }, [
        el("div", {}, [
          el("span", { class: "aop-commit-latin", text: "DAILY COMMITMENT" }),
          el("h2", { class: "aop-commit-title", id: "aop-commit-title", text: heading }),
        ]),
        el("button", {
          class: "aop-commit-close", type: "button", "aria-label": "بستن بدون تصمیم", text: "×",
          onclick: close,
        }),
      ]),
      state.step === "confirm" ? confirmView()
        : state.step === "invoice" ? invoiceView()
          : state.step === "done" ? el("div", {}, [el("p", { class: "aop-commit-body", text: state.message }), statusBlock(),
              el("div", { class: "aop-commit-actions" }, [el("button", { class: "aop-commit-btn", type: "button", text: "بستن", onclick: close })])])
            : introView(),
    ]);
    var scrim = el("div", {
      class: "aop-commit-scrim",
      onclick: function (event) { if (event.target === scrim) close(); },
    }, [panel]);
    trapFocus(panel);
    host.replaceChildren(scrim);
    var focusTarget = panel.querySelector(".aop-commit-btn--primary, .aop-commit-close");
    if (focusTarget) { try { focusTarget.focus({ preventScroll: true }); } catch (_) {} }
  }

  /* -------------------------------------------------------------- public API */

  function open(options) {
    var opt = options || {};
    lastFocus = document.activeElement;
    state.open = true;
    state.error = "";
    state.message = "";
    state.invoice = null;
    state.step = opt.invoiceId ? "invoice" : "intro";
    state.loading = !state.intro || !!opt.invoiceId;
    render();
    if (opt.invoiceId) {
      api("/status/").then(function (data) {
        state.intro = state.intro || data.rules;
        var match = (data.invoices || []).filter(function (row) { return row.id === opt.invoiceId; })[0];
        state.invoice = match || null;
        state.loading = false;
        if (!match) state.error = "صورتحساب پیدا نشد.";
        render();
      }).catch(function (error) {
        state.loading = false;
        state.error = error.message;
        render();
      });
      return;
    }
    state.loading = true;
    render();
    api("/intro/").then(function (data) {
      state.intro = data;
      state.loading = false;
      render();
    }).catch(function (error) {
      state.loading = false;
      state.error = error.message;
      render();
    });
  }

  function issueToday() {
    state.open = true;
    state.step = "invoice";
    state.loading = true;
    state.error = "";
    render();
    api("/invoices/issue/", { method: "POST", body: {} })
      .then(function (invoice) {
        state.invoice = invoice;
        state.loading = false;
        render();
      })
      .catch(function (error) {
        state.loading = false;
        state.error = error.message;
        render();
      });
  }

  window.AOPCommitment = { open: open, close: close, issueToday: issueToday, state: state };
})();
