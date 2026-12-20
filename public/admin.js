(() => {
  "use strict";

  const state = {
    data: null,
    search: "",
    busy: false,
  };

  const els = {};

  function cacheEls() {
    const ids = [
      "toast", "login-view", "login-error", "login-form", "admin-password",
      "pass-toggle", "login-submit", "dash-view", "refresh-btn", "logout-btn",
      "dash-error", "stat-users", "stat-rooms", "stat-blocked", "user-search",
      "users-list", "users-empty", "rooms-list", "rooms-empty",
    ];
    for (const id of ids) {
      els[id.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = document.getElementById(id);
    }
  }

  let toastTimer = null;

  function showToast(message, duration = 2600) {
    els.toast.textContent = message;
    els.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove("show"), duration);
  }

  function toFa(value) {
    return Number(value).toLocaleString("fa-IR");
  }

  function formatDate(value) {
    const date = new Date(Number(value));
    if (Number.isNaN(date.getTime())) return "—";
    try {
      return date.toLocaleDateString("fa-IR", { year: "numeric", month: "long", day: "numeric" });
    } catch {
      return "—";
    }
  }

  function formatDateTime(value) {
    const date = new Date(Number(value));
    if (Number.isNaN(date.getTime())) return "—";
    try {
      return date.toLocaleString("fa-IR", { year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });
    } catch {
      return "—";
    }
  }

  function initial(name) {
    const chars = Array.from(String(name || "").trim());
    return chars.length ? chars[0].toUpperCase() : "؟";
  }

  async function api(path, { method = "GET", body } = {}) {
    let response;
    try {
      response = await fetch(path, {
        method,
        headers: body !== undefined ? { "content-type": "application/json" } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        cache: "no-store",
        credentials: "same-origin",
      });
    } catch {
      throw Object.assign(new Error("network"), { code: "network" });
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      const code = (data && typeof data.error === "string" && data.error) || `http-${response.status}`;
      throw Object.assign(new Error(code), { code, status: response.status });
    }
    return data || {};
  }

  // ---------- Views ----------

  function showLoginError(message) {
    els.loginError.textContent = message;
    els.loginError.hidden = false;
  }

  function hideLoginError() {
    els.loginError.hidden = true;
    els.loginError.textContent = "";
  }

  function showDashError(message) {
    els.dashError.textContent = message;
    els.dashError.hidden = false;
  }

  function hideDashError() {
    els.dashError.hidden = true;
    els.dashError.textContent = "";
  }

  function showLogin() {
    els.dashView.hidden = true;
    els.loginView.hidden = false;
    els.adminPassword.value = "";
    setTimeout(() => els.adminPassword.focus(), 60);
  }

  function showDash() {
    els.loginView.hidden = true;
    els.dashView.hidden = false;
    hideLoginError();
  }

  function loginErrorMessage(code) {
    if (code === "invalid-admin-password") return "رمز مدیریت درست نیست.";
    if (code === "too-many-attempts") return "چند بار رمز اشتباه وارد شد. یک دقیقه صبر کن و دوباره تلاش کن.";
    if (code === "admin-not-configured") return "رمز مدیریت هنوز تنظیم نشده است. فایل نصب (deploy.bat) را دوباره اجرا کن.";
    if (code === "network") return "اینترنت وصل نیست. اتصالت را بررسی کن و دوباره تلاش کن.";
    return "مشکلی پیش آمد. دوباره تلاش کن.";
  }

  async function submitLogin(event) {
    event.preventDefault();
    hideLoginError();
    const password = els.adminPassword.value;
    if (!password) {
      showLoginError("رمز مدیریت را وارد کن.");
      els.adminPassword.focus();
      return;
    }
    els.loginSubmit.disabled = true;
    els.loginSubmit.textContent = "در حال بررسی…";
    try {
      await api("/api/admin/login", { method: "POST", body: { password } });
      els.adminPassword.value = "";
      showDash();
      await loadData();
    } catch (error) {
      showLoginError(loginErrorMessage(error?.code));
    } finally {
      els.loginSubmit.disabled = false;
      els.loginSubmit.textContent = "ورود به پنل";
    }
  }

  async function loadData() {
    hideDashError();
    try {
      const data = await api("/api/admin/data");
      state.data = data;
      render();
    } catch (error) {
      if (error?.status === 401) {
        state.data = null;
        showLogin();
        showLoginError("نشست مدیر منقضی شد. دوباره وارد شو.");
        return;
      }
      showDashError("گرفتن اطلاعات ممکن نشد. دوباره «به‌روزرسانی» را بزن.");
    }
  }

  function render() {
    const data = state.data;
    if (!data) return;
    const stats = data.stats || { users: 0, rooms: 0, blocked: 0 };
    els.statUsers.textContent = toFa(stats.users);
    els.statRooms.textContent = toFa(stats.rooms);
    els.statBlocked.textContent = toFa(stats.blocked);
    renderUsers();
    renderRooms();
  }

  function renderUsers() {
    const users = (state.data?.users || []).filter((user) => {
      const query = state.search.trim().toLowerCase();
      if (!query) return true;
      return user.username.toLowerCase().includes(query) || String(user.displayName || "").toLowerCase().includes(query);
    });
    els.usersList.replaceChildren();
    els.usersEmpty.hidden = users.length > 0;
    for (const user of users) {
      const row = document.createElement("div");
      row.className = user.blocked ? "user-row is-blocked" : "user-row";

      const avatar = document.createElement("span");
      avatar.className = "user-avatar";
      avatar.textContent = initial(user.displayName || user.username);

      const main = document.createElement("div");
      main.className = "user-main";

      const title = document.createElement("div");
      title.className = "user-title";
      const name = document.createElement("strong");
      name.textContent = user.displayName || user.username;
      const handle = document.createElement("span");
      handle.className = "user-handle";
      handle.dir = "ltr";
      handle.textContent = `@${user.username}`;
      const status = document.createElement("span");
      status.className = user.blocked ? "pill blocked" : "pill ok";
      status.textContent = user.blocked ? "مسدود" : "فعال";
      title.append(name, handle, status);

      const meta = document.createElement("div");
      meta.className = "user-meta";
      const created = document.createElement("span");
      created.textContent = `عضویت: ${formatDate(user.createdAt)}`;
      const rooms = document.createElement("span");
      rooms.textContent = `اتاق‌ها: ${toFa(user.roomCount || 0)}`;
      const last = document.createElement("span");
      last.textContent = `آخرین ورود: ${user.lastLoginAt ? formatDateTime(user.lastLoginAt) : "—"}`;
      meta.append(created, rooms, last);

      main.append(title, meta);

      const actions = document.createElement("div");
      actions.className = "user-actions";
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = user.blocked ? "btn small secondary" : "btn small danger-ghost";
      toggle.dataset.action = "toggle-block";
      toggle.dataset.id = user.id;
      toggle.dataset.blocked = String(user.blocked);
      toggle.textContent = user.blocked ? "رفع مسدودی" : "مسدود کردن";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "btn small danger-ghost";
      remove.dataset.action = "delete-user";
      remove.dataset.id = user.id;
      remove.textContent = "حذف";
      actions.append(toggle, remove);

      row.append(avatar, main, actions);
      els.usersList.append(row);
    }
  }

  function renderRooms() {
    const rooms = state.data?.rooms || [];
    els.roomsList.replaceChildren();
    els.roomsEmpty.hidden = rooms.length > 0;
    for (const room of rooms) {
      const row = document.createElement("div");
      row.className = "room-row";

      const icon = document.createElement("span");
      icon.className = "room-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 7l-7 5 7 5V7z"/><rect x="1" y="5" width="15" height="14" rx="2.5"/></svg>';

      const main = document.createElement("div");
      main.className = "room-main";
      const title = document.createElement("div");
      title.className = "room-title";
      const strong = document.createElement("strong");
      strong.textContent = room.title || "اتاق بدون نام";
      const code = document.createElement("span");
      code.className = "room-code";
      code.dir = "ltr";
      code.textContent = room.code;
      const lock = document.createElement("span");
      lock.className = "pill soft";
      lock.textContent = "رمزدار";
      title.append(strong, code, lock);

      const meta = document.createElement("div");
      meta.className = "room-meta";
      const owner = document.createElement("span");
      owner.textContent = `صاحب اتاق: ${room.ownerName || "—"}`;
      const created = document.createElement("span");
      created.textContent = `ساخته‌شده: ${formatDate(room.createdAt)}`;
      meta.append(owner, created);

      main.append(title, meta);

      const actions = document.createElement("div");
      actions.className = "user-actions";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "btn small danger-ghost";
      remove.dataset.action = "delete-room";
      remove.dataset.code = room.code;
      remove.textContent = "حذف اتاق";
      actions.append(remove);

      row.append(icon, main, actions);
      els.roomsList.append(row);
    }
  }

  // ---------- Actions ----------

  async function handleUsersClick(event) {
    const button = event.target.closest("button[data-action]");
    if (!button || state.busy) return;
    const action = button.dataset.action;
    const id = button.dataset.id;
    const user = (state.data?.users || []).find((item) => item.id === id);
    if (!user) return;

    if (action === "toggle-block") {
      const next = !user.blocked;
      button.disabled = true;
      state.busy = true;
      try {
        await api(`/api/admin/users/${encodeURIComponent(id)}/block`, { method: "POST", body: { blocked: next } });
        showToast(next ? `«${user.displayName}» مسدود شد` : `مسدودی «${user.displayName}» برداشته شد`);
        await loadData();
      } catch (error) {
        if (error?.status === 401) {
          showLogin();
          return;
        }
        showToast("انجام این کار ممکن نشد. دوباره تلاش کن");
        button.disabled = false;
      } finally {
        state.busy = false;
      }
      return;
    }

    if (action === "delete-user") {
      const ok = window.confirm(`کاربر «${user.displayName}» (${user.username}) حذف شود؟ همه اتاق‌های او هم پاک می‌شود و این کار برگشت‌پذیر نیست.`);
      if (!ok) return;
      button.disabled = true;
      state.busy = true;
      try {
        await api(`/api/admin/users/${encodeURIComponent(id)}`, { method: "DELETE" });
        showToast("کاربر حذف شد");
        await loadData();
      } catch (error) {
        if (error?.status === 401) {
          showLogin();
          return;
        }
        showToast("حذف کاربر ممکن نشد. دوباره تلاش کن");
        button.disabled = false;
      } finally {
        state.busy = false;
      }
    }
  }

  async function handleRoomsClick(event) {
    const button = event.target.closest("button[data-action='delete-room']");
    if (!button || state.busy) return;
    const code = button.dataset.code;
    const ok = window.confirm(`اتاق ${code} حذف شود؟ لینک آن از کار می‌افتد و تماس‌های فعالش بسته می‌شوند.`);
    if (!ok) return;
    button.disabled = true;
    state.busy = true;
    try {
      await api(`/api/admin/rooms/${encodeURIComponent(code)}`, { method: "DELETE" });
      showToast("اتاق حذف شد");
      await loadData();
    } catch (error) {
      if (error?.status === 401) {
        showLogin();
        return;
      }
      showToast("حذف اتاق ممکن نشد. دوباره تلاش کن");
      button.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  async function logout() {
    try {
      await api("/api/admin/logout", { method: "POST" });
    } catch {
      // The local view is reset even if the request fails.
    }
    state.data = null;
    showLogin();
    showToast("از پنل خارج شدی");
  }

  function togglePassword() {
    const show = els.adminPassword.type === "password";
    els.adminPassword.type = show ? "text" : "password";
    els.passToggle.classList.toggle("is-on", show);
    els.passToggle.setAttribute("aria-label", show ? "پنهان کردن رمز" : "نمایش رمز");
  }

  function bindEvents() {
    els.loginForm.addEventListener("submit", submitLogin);
    els.passToggle.addEventListener("click", togglePassword);
    els.logoutBtn.addEventListener("click", logout);
    els.refreshBtn.addEventListener("click", async () => {
      els.refreshBtn.disabled = true;
      await loadData();
      els.refreshBtn.disabled = false;
      showToast("اطلاعات به‌روز شد");
    });
    els.usersList.addEventListener("click", handleUsersClick);
    els.roomsList.addEventListener("click", handleRoomsClick);
    els.userSearch.addEventListener("input", () => {
      state.search = els.userSearch.value;
      renderUsers();
    });
  }

  async function init() {
    cacheEls();
    bindEvents();
    try {
      const session = await api("/api/admin/session");
      if (session.admin) {
        showDash();
        await loadData();
        return;
      }
      showLogin();
      if (session.configured === false) {
        showLoginError("رمز مدیریت هنوز تنظیم نشده است. فایل نصب (deploy.bat) را دوباره اجرا کن.");
      }
    } catch {
      showLogin();
      showLoginError("ارتباط با سرور برقرار نشد. اینترنتت را بررسی کن.");
    }
  }

  init();
})();
