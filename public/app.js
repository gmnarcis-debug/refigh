(() => {
  "use strict";

  const ROOM_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const ROOM_PATTERN = /^[A-Z0-9]{4,24}$/;
  const USERNAME_PATTERN = /^[a-z0-9_.]{3,20}$/;
  const DEFAULT_LIMIT = 6;
  const MAX_NAME_LENGTH = 24;
  const MAX_CHAT_LENGTH = 500;
  const MAX_AVATAR_LENGTH = 48 * 1024;
  const AVATAR_PATTERN = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
  const MIN_ROOM_PASSWORD = 4;
  const FALLBACK_ICE_SERVERS = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];
  const VIDEO_QUALITY = {
    width: { ideal: 1280 },
    height: { ideal: 720 },
    frameRate: { ideal: 24, max: 30 },
  };
  const AUDIO_CONSTRAINTS = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };
  const MIC_OFF_SMALL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="1" y1="1" x2="23" y2="23"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6"/><path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23"/><line x1="12" y1="19" x2="12" y2="21"/></svg>';
  const BUSINESS_PHONE = "09013700379";
  const MAX_FILE_SIZE = 2 * 1024 * 1024;
  const FILE_CHUNK_BYTES = 48 * 1024;
  const FILE_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
  const FILE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /></svg>';

  // Read once at load: the address bar is rewritten later when a room opens.
  const ICE_TEST_MODE = new URLSearchParams(location.search).get("ice");

  let sharedAudioCtx = null;

  const state = {
    ws: null,
    pendingSocket: null,
    clientId: null,
    selfId: null,
    selfName: "",
    avatar: "",
    roomId: "",
    roomTitle: "",
    roomPassword: "",
    invitedRoom: "",
    limit: DEFAULT_LIMIT,
    inCall: false,
    joining: false,
    leaving: false,
    localStream: null,
    localVideoTrack: null,
    localTile: null,
    localVideoEl: null,
    facing: "user",
    cameraOn: true,
    micOn: true,
    switchingCamera: false,
    videoInputs: [],
    lastVideoDeviceId: null,
    callMode: "video",
    createMode: "video",
    uploading: false,
    downloads: new Map(),
    iceServers: FALLBACK_ICE_SERVERS,
    peers: new Map(),
    earlyMessages: [],
    reconnectTimer: null,
    reconnectAttempts: 0,
    chatOpen: false,
    chatUnread: 0,
    token: "",
    user: null,
    rooms: [],
    authMode: "login",
    pendingAction: null,
    creatingRoom: false,
    authBusy: false,
  };

  const els = {};

  function cacheEls() {
    const ids = [
      "toast", "lobby", "lobby-error", "join-form", "home-actions", "create-btn",
      "room-input", "join-btn", "invite-box", "invite-code", "invite-actions",
      "invite-join-btn", "new-room-btn", "lobby-busy", "lobby-busy-text",
      "name-input", "room-pass-input", "auth-open-btn", "user-chip", "user-name",
      "user-avatar", "logout-btn", "my-rooms-card", "my-rooms-list", "my-rooms-empty",
      "my-create-btn", "promo-copy-btn",
      "call", "room-code", "room-title", "participant-count", "copy-link-btn",
      "call-ad", "call-ad-close", "reconnect-banner", "reconnect-text", "video-grid",
      "waiting-card", "waiting-copy-btn", "mic-btn", "cam-btn", "flip-btn",
      "hangup-btn", "chat-btn", "chat-badge", "chat-scrim", "chat-panel",
      "chat-close-btn", "chat-messages", "chat-empty", "chat-form", "chat-input",
      "chat-send-btn",
      "auth-modal", "auth-close", "auth-title", "auth-tab-login", "auth-tab-register",
      "auth-error", "auth-form", "auth-username", "register-name-field",
      "auth-displayname", "auth-password", "auth-submit", "auth-switch",
      "create-modal", "create-close", "create-error", "create-form", "create-title",
      "create-password", "create-submit",
      "profile-modal", "profile-close", "profile-preview-btn", "profile-preview",
      "profile-name", "profile-error", "profile-pick-btn", "profile-remove-btn",
      "profile-hint", "profile-btn", "call-avatar", "invite-avatar-btn",
      "invite-avatar", "avatar-file", "call-mode-chip", "create-voice-btn",
      "create-mode-video", "create-mode-voice", "chat-file-btn", "chat-file",
      "photo-modal", "photo-full", "photo-name", "photo-close",
    ];
    for (const id of ids) {
      els[toCamel(id)] = document.getElementById(id);
    }
  }

  function toCamel(id) {
    return id.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
  }

  function toFa(value) {
    return Number(value).toLocaleString("fa-IR");
  }

  // crypto.randomUUID is missing in some older phone browsers, so build an id
  // with getRandomValues when needed.
  function makeId() {
    if (window.crypto?.randomUUID) {
      try {
        return crypto.randomUUID();
      } catch {
        // Fall through to the manual version.
      }
    }
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  // ---------- Toast and small helpers ----------

  let toastTimer = null;

  function showToast(message, duration = 2600) {
    if (!els.toast) return;
    els.toast.textContent = message;
    els.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove("show"), duration);
  }

  function getInitial(name) {
    const chars = Array.from(String(name || "").trim());
    return chars.length ? chars[0].toUpperCase() : "؟";
  }

  function getAudioTrack() {
    return state.localStream?.getAudioTracks()[0] || null;
  }

  function getVideoTrack() {
    return state.localStream?.getVideoTracks()[0] || null;
  }

  function cleanPeerState(value) {
    return {
      cam: !(value && value.cam === false),
      mic: !(value && value.mic === false),
    };
  }

  function loadSavedName() {
    try {
      return localStorage.getItem("hamsohbat:name") || "";
    } catch {
      return "";
    }
  }

  function saveName(name) {
    try {
      if (name) localStorage.setItem("hamsohbat:name", name);
    } catch {
      // Private mode may block storage; the name simply is not remembered.
    }
  }

  function loadToken() {
    try {
      return localStorage.getItem("hamsohbat:token") || "";
    } catch {
      return "";
    }
  }

  function storeToken(token) {
    try {
      if (token) localStorage.setItem("hamsohbat:token", token);
      else localStorage.removeItem("hamsohbat:token");
    } catch {
      // Storage can be blocked; the session then lasts for this tab only.
    }
  }

  function loadRoomPassword(code) {
    try {
      return localStorage.getItem(`hamsohbat:roompass:${code}`) || "";
    } catch {
      return "";
    }
  }

  function saveRoomPassword(code, password) {
    try {
      if (code && password) localStorage.setItem(`hamsohbat:roompass:${code}`, password);
    } catch {
      // Storage can be blocked; the password is simply not remembered.
    }
  }

  function forgetRoomPassword(code) {
    try {
      localStorage.removeItem(`hamsohbat:roompass:${code}`);
    } catch {
      // Nothing to clear.
    }
  }

  function formatDateFa(value) {
    const date = new Date(Number(value));
    if (Number.isNaN(date.getTime())) return "";
    try {
      return date.toLocaleDateString("fa-IR", { year: "numeric", month: "long", day: "numeric" });
    } catch {
      return "";
    }
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Clipboard API can be blocked; fall back to a temporary selection.
    }
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    let copied = false;
    try {
      copied = document.execCommand("copy");
    } catch {
      copied = false;
    }
    area.remove();
    return copied;
  }

  function inviteLinkFor(code) {
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = "";
    url.searchParams.set("room", code);
    return url.toString();
  }

  // ---------- API ----------

  async function api(path, { method = "GET", body, auth = true } = {}) {
    const headers = {};
    if (body !== undefined) headers["content-type"] = "application/json";
    if (auth && state.token) headers.authorization = `Bearer ${state.token}`;
    let response;
    try {
      response = await fetch(path, {
        method,
        headers,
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

  // ---------- Modals ----------

  function anyModalOpen() {
    return [els.authModal, els.createModal, els.profileModal, els.photoModal].some((modal) => modal && !modal.hidden);
  }

  function openModal(modal) {
    if (!modal) return;
    modal.hidden = false;
    document.body.classList.add("modal-open");
  }

  function closeModal(modal) {
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    if (!anyModalOpen()) document.body.classList.remove("modal-open");
  }

  // ---------- Auth ----------

  function authErrorMessage(code) {
    if (code === "invalid-username") return "نام کاربری باید ۳ تا ۲۰ کاراکتر انگلیسی، عدد یا _ باشد.";
    if (code === "username-taken") return "این نام کاربری قبلاً گرفته شده. یکی دیگر انتخاب کن.";
    if (code === "invalid-password") return "رمز عبور باید حداقل ۴ کاراکتر باشد.";
    if (code === "invalid-credentials") return "نام کاربری یا رمز عبور درست نیست.";
    if (code === "blocked") return "حساب تو غیرفعال شده است. با مدیر سایت تماس بگیر.";
    if (code === "network") return "اینترنت وصل نیست. اتصالت را بررسی کن و دوباره تلاش کن.";
    return "مشکلی پیش آمد. دوباره تلاش کن.";
  }

  function showAuthError(message) {
    els.authError.textContent = message;
    els.authError.hidden = false;
  }

  function hideAuthError() {
    els.authError.hidden = true;
    els.authError.textContent = "";
  }

  function setAuthMode(mode) {
    state.authMode = mode === "register" ? "register" : "login";
    const register = state.authMode === "register";
    els.authTabLogin.classList.toggle("is-active", !register);
    els.authTabRegister.classList.toggle("is-active", register);
    els.authTabLogin.setAttribute("aria-selected", String(!register));
    els.authTabRegister.setAttribute("aria-selected", String(register));
    els.registerNameField.hidden = !register;
    els.authTitle.textContent = register ? "ساخت حساب جدید" : "ورود به رفیق";
    els.authSubmit.textContent = register ? "ثبت‌نام و ادامه" : "ورود";
    els.authSwitch.textContent = register ? "حساب داری؟ وارد شو" : "حساب نداری؟ ثبت‌نام کن";
    els.authPassword.autocomplete = register ? "new-password" : "current-password";
    hideAuthError();
  }

  function openAuth(mode = "login", pendingAction = null) {
    state.pendingAction = pendingAction || null;
    setAuthMode(mode);
    els.authSubmit.disabled = false;
    openModal(els.authModal);
    setTimeout(() => {
      if (state.authMode === "register" && !els.authUsername.value) els.authUsername.focus();
      else els.authUsername.focus();
    }, 60);
  }

  function setSession(token, user) {
    state.token = token || "";
    state.user = user || null;
    storeToken(state.token);
    if (state.user && isValidAvatar(state.user.avatar)) {
      state.avatar = state.user.avatar;
      saveLocalAvatar(state.avatar);
    }
    if (state.user && els.nameInput && !els.nameInput.value.trim()) {
      els.nameInput.value = state.user.displayName;
    }
    updateAuthUi();
    if (state.user) loadMyRooms();
  }

  function clearSession() {
    state.token = "";
    state.user = null;
    state.rooms = [];
    state.avatar = loadLocalAvatar();
    storeToken("");
    updateAuthUi();
  }

  function updateAuthUi() {
    const loggedIn = Boolean(state.user);
    if (els.userChip) els.userChip.hidden = !loggedIn;
    if (els.authOpenBtn) els.authOpenBtn.hidden = loggedIn;
    if (els.myRoomsCard) els.myRoomsCard.hidden = !loggedIn;
    if (loggedIn) {
      els.userName.textContent = state.user.displayName;
    } else {
      els.myRoomsList.replaceChildren();
    }
    renderAvatarUi();
  }

  async function submitAuth(event) {
    if (event) event.preventDefault();
    if (state.authBusy) return;
    hideAuthError();
    const register = state.authMode === "register";
    const username = els.authUsername.value.trim().toLowerCase();
    const password = els.authPassword.value;
    const displayName = els.authDisplayname.value.trim();

    if (!USERNAME_PATTERN.test(username)) {
      showAuthError("نام کاربری باید ۳ تا ۲۰ کاراکتر انگلیسی، عدد یا _ باشد.");
      els.authUsername.focus();
      return;
    }
    if (password.length < 4) {
      showAuthError("رمز عبور باید حداقل ۴ کاراکتر باشد.");
      els.authPassword.focus();
      return;
    }

    state.authBusy = true;
    els.authSubmit.disabled = true;
    const oldLabel = els.authSubmit.textContent;
    els.authSubmit.textContent = register ? "در حال ساخت حساب…" : "در حال ورود…";
    try {
      const data = register
        ? await api("/api/auth/register", { method: "POST", body: { username, displayName, password }, auth: false })
        : await api("/api/auth/login", { method: "POST", body: { username, password }, auth: false });
      const pending = state.pendingAction;
      state.pendingAction = null;
      setSession(data.token, data.user);
      els.authPassword.value = "";
      closeModal(els.authModal);
      showToast(`خوش آمدی ${data.user.displayName} 👋`);
      if (pending === "create") openCreateModal();
    } catch (error) {
      showAuthError(authErrorMessage(error?.code));
    } finally {
      state.authBusy = false;
      els.authSubmit.disabled = false;
      els.authSubmit.textContent = oldLabel;
    }
  }

  async function logout() {
    const token = state.token;
    clearSession();
    closeModal(els.authModal);
    closeModal(els.createModal);
    showToast("از حساب خارج شدی");
    if (token) {
      api("/api/auth/logout", { method: "POST", auth: false }).catch(() => {});
    }
  }

  async function restoreSession() {
    const token = loadToken();
    if (!token) {
      updateAuthUi();
      return;
    }
    state.token = token;
    try {
      const data = await api("/api/auth/me");
      setSession(token, data.user);
    } catch (error) {
      const code = error?.code;
      clearSession();
      if (code === "blocked") showToast("حساب تو غیرفعال شده است. با مدیر سایت تماس بگیر.", 4000);
    }
  }

  // ---------- My rooms ----------

  async function loadMyRooms() {
    if (!state.user || !state.token) return;
    try {
      const data = await api("/api/rooms/mine");
      state.rooms = Array.isArray(data.rooms) ? data.rooms : [];
      renderMyRooms();
    } catch (error) {
      if (["unauthorized", "blocked"].includes(error?.code)) {
        clearSession();
        if (error?.code === "blocked") showToast("حساب تو غیرفعال شده است. با مدیر سایت تماس بگیر.", 4000);
        return;
      }
    }
  }

  function svgEl(markup) {
    const holder = document.createElement("span");
    holder.innerHTML = markup;
    return holder.firstElementChild;
  }

  function renderMyRooms() {
    if (!els.myRoomsList) return;
    els.myRoomsList.replaceChildren();
    const rooms = state.rooms;
    els.myRoomsEmpty.hidden = rooms.length > 0;
    for (const room of rooms) {
      const item = document.createElement("div");
      item.className = "room-item";
      item.dataset.code = room.code;

      const main = document.createElement("div");
      main.className = "room-item-main";
      const titleRow = document.createElement("div");
      titleRow.className = "room-item-title";
      titleRow.append(
        svgEl('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 7l-7 5 7 5V7z"/><rect x="1" y="5" width="15" height="14" rx="2.5"/></svg>'),
      );
      const strong = document.createElement("strong");
      strong.textContent = room.title || "اتاق بدون نام";
      titleRow.append(strong);

      const meta = document.createElement("div");
      meta.className = "room-item-meta";
      const code = document.createElement("code");
      code.dir = "ltr";
      code.textContent = room.code;
      const date = document.createElement("span");
      date.textContent = formatDateFa(room.createdAt) ? `ساخته‌شده ${formatDateFa(room.createdAt)}` : "";
      const lock = document.createElement("span");
      lock.className = "mini-lock";
      lock.textContent = "رمزدار";
      meta.append(code, date, lock);

      main.append(titleRow, meta);

      const actions = document.createElement("div");
      actions.className = "room-item-actions";
      const enterBtn = document.createElement("button");
      enterBtn.type = "button";
      enterBtn.className = "btn small primary";
      enterBtn.dataset.action = "enter";
      enterBtn.textContent = "ورود";
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "icon-btn";
      copyBtn.dataset.action = "copy";
      copyBtn.setAttribute("aria-label", "کپی لینک دعوت");
      copyBtn.title = "کپی لینک دعوت";
      copyBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "icon-btn danger";
      deleteBtn.dataset.action = "delete";
      deleteBtn.setAttribute("aria-label", "حذف اتاق");
      deleteBtn.title = "حذف اتاق";
      deleteBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>';
      actions.append(enterBtn, copyBtn, deleteBtn);

      item.append(main, actions);
      els.myRoomsList.append(item);
    }
  }

  function handleRoomListClick(event) {
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    const item = button.closest(".room-item");
    const code = item?.dataset.code;
    if (!code) return;
    const action = button.dataset.action;
    if (action === "enter") enterRoomFromList(code);
    else if (action === "copy") copyRoomLink(code);
    else if (action === "delete") deleteOwnRoom(code);
  }

  function enterRoomFromList(code) {
    if (state.joining || state.inCall) return;
    const saved = loadRoomPassword(code);
    if (saved) {
      startCall(code, saved);
      return;
    }
    state.invitedRoom = code;
    replaceUrlRoom(code);
    setLobbyMode("invite", code);
    hideLobbyError();
    els.roomPassInput.value = "";
    els.lobby.scrollIntoView({ behavior: "smooth", block: "start" });
    focusInviteFields();
  }

  async function copyRoomLink(code) {
    const ok = await copyText(inviteLinkFor(code));
    showToast(ok ? "لینک اتاق کپی شد" : "کپی نشد؛ لینک را دستی بردار");
  }

  async function deleteOwnRoom(code) {
    const room = state.rooms.find((item) => item.code === code);
    const title = room?.title || code;
    if (!window.confirm(`اتاق «${title}» حذف شود؟ لینک این اتاق دیگر کار نمی‌کند.`)) return;
    try {
      await api(`/api/rooms/${encodeURIComponent(code)}`, { method: "DELETE" });
      forgetRoomPassword(code);
      state.rooms = state.rooms.filter((item) => item.code !== code);
      renderMyRooms();
      showToast("اتاق حذف شد");
    } catch (error) {
      if (error?.code === "room-not-found") {
        state.rooms = state.rooms.filter((item) => item.code !== code);
        renderMyRooms();
        showToast("این اتاق قبلاً حذف شده بود");
        return;
      }
      showToast("حذف اتاق ممکن نشد. دوباره تلاش کن");
    }
  }

  // ---------- Create room ----------

  function showCreateError(message) {
    els.createError.textContent = message;
    els.createError.hidden = false;
  }

  function hideCreateError() {
    els.createError.hidden = true;
    els.createError.textContent = "";
  }

  function setCreateMode(mode) {
    state.createMode = mode === "voice" ? "voice" : "video";
    const voice = state.createMode === "voice";
    els.createModeVideo.classList.toggle("is-active", !voice);
    els.createModeVoice.classList.toggle("is-active", voice);
    els.createModeVideo.setAttribute("aria-checked", String(!voice));
    els.createModeVoice.setAttribute("aria-checked", String(voice));
  }

  function openCreateModal(mode = "video") {
    if (!state.user) {
      openAuth("login", "create");
      return;
    }
    hideCreateError();
    els.createTitle.value = "";
    els.createPassword.value = "";
    els.createSubmit.disabled = false;
    els.createSubmit.textContent = "ساخت اتاق و شروع تماس";
    setCreateMode(typeof mode === "string" ? mode : "video");
    openModal(els.createModal);
    setTimeout(() => els.createTitle.focus(), 60);
  }

  async function submitCreateRoom(event) {
    if (event) event.preventDefault();
    if (state.creatingRoom || state.joining || state.inCall) return;
    unlockAudio();
    hideCreateError();
    const title = els.createTitle.value.trim();
    const password = els.createPassword.value;
    if (password.length < MIN_ROOM_PASSWORD) {
      showCreateError("رمز اتاق باید حداقل ۴ کاراکتر باشد.");
      els.createPassword.focus();
      return;
    }

    state.creatingRoom = true;
    els.createSubmit.disabled = true;
    els.createSubmit.textContent = "در حال ساخت اتاق…";
    try {
      const data = await api("/api/rooms", { method: "POST", body: { title, password, mode: state.createMode } });
      const room = data.room;
      closeModal(els.createModal);
      showToast("اتاق ساخته شد 🎉");
      loadMyRooms();
      await startCall(room.code, password);
    } catch (error) {
      const code = error?.code;
      if (code === "unauthorized" || code === "blocked") {
        closeModal(els.createModal);
        if (code === "blocked") {
          clearSession();
          showToast("حساب تو غیرفعال شده است. با مدیر سایت تماس بگیر.", 4000);
        } else {
          clearSession();
          openAuth("login", "create");
          showAuthError("نشست تو منقضی شد. دوباره وارد شو.");
        }
      } else if (code === "invalid-password") {
        showCreateError("رمز اتاق باید بین ۴ تا ۶۴ کاراکتر باشد.");
      } else if (code === "too-many-rooms") {
        showCreateError("به سقف ۳۰ اتاق رسیدی. یکی از اتاق‌های قدیمی را حذف کن.");
      } else {
        showCreateError("ساخت اتاق ممکن نشد. دوباره تلاش کن.");
      }
    } finally {
      state.creatingRoom = false;
      els.createSubmit.disabled = false;
      els.createSubmit.textContent = "ساخت اتاق و شروع تماس";
    }
  }

  // ---------- Room codes and lobby ----------

  function normalizeCode(raw) {
    let value = String(raw || "").trim();
    if (!value) return "";
    const linkMatch = value.match(/[?&]room=([^&#\s]+)/i);
    if (linkMatch) {
      try {
        value = decodeURIComponent(linkMatch[1]);
      } catch {
        value = linkMatch[1];
      }
    }
    const persianDigits = "۰۱۲۳۴۵۶۷۸۹";
    const arabicDigits = "٠١٢٣٤٥٦٧٨٩";
    value = value
      .replace(/[۰-۹]/g, (digit) => String(persianDigits.indexOf(digit)))
      .replace(/[٠-٩]/g, (digit) => String(arabicDigits.indexOf(digit)));
    return value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 24);
  }

  function roomFromUrl() {
    let raw = "";
    try {
      raw = new URLSearchParams(window.location.search).get("room") || "";
    } catch {
      return "";
    }
    const code = normalizeCode(raw);
    return ROOM_PATTERN.test(code) ? code : "";
  }

  function replaceUrlRoom(code) {
    try {
      const url = new URL(window.location.href);
      url.search = "";
      url.hash = "";
      if (code) url.searchParams.set("room", code);
      window.history.replaceState(null, "", url);
    } catch {
      // History API is unavailable in some embedded browsers; the call still works.
    }
  }

  function generateRoomCode() {
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    let code = "";
    for (const byte of bytes) code += ROOM_ALPHABET[byte % ROOM_ALPHABET.length];
    return code;
  }

  function setLobbyMode(mode, code = "") {
    const invite = mode === "invite";
    els.joinForm.dataset.mode = invite ? "invite" : "home";
    els.inviteBox.hidden = !invite;
    els.homeActions.hidden = invite;
    els.inviteActions.hidden = !invite;
    els.lobby.classList.toggle("is-invite", invite);
    if (invite) {
      els.inviteCode.textContent = code;
      const preferred = state.user?.displayName || loadSavedName();
      if (preferred) els.nameInput.value = preferred;
    }
  }

  function focusInviteFields() {
    setTimeout(() => {
      if (!els.nameInput.value.trim()) els.nameInput.focus();
      else els.roomPassInput.focus();
    }, 140);
  }

  function showLobbyError(message) {
    els.lobbyError.textContent = message;
    els.lobbyError.hidden = false;
    // The error box sits at the top of the card. On phones the form can be
    // scrolled below it, so also show a toast and bring the error into view.
    showToast(message, 4600);
    if (!els.lobby.hidden) {
      try {
        els.lobbyError.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch {
        els.lobbyError.scrollIntoView();
      }
    }
  }

  function hideLobbyError() {
    els.lobbyError.hidden = true;
    els.lobbyError.textContent = "";
  }

  function setLobbyBusy(busy, message = "") {
    state.joining = busy;
    for (const button of [els.createBtn, els.joinBtn, els.inviteJoinBtn, els.newRoomBtn, els.myCreateBtn]) {
      if (button) button.disabled = busy;
    }
    els.nameInput.disabled = busy;
    els.roomInput.disabled = busy;
    els.roomPassInput.disabled = busy;
    els.lobbyBusy.hidden = !busy;
    if (message) els.lobbyBusyText.textContent = message;
  }

  function getSupportError() {
    if (!window.isSecureContext) {
      return "برای دسترسی به دوربین، صفحه باید با HTTPS باز شود.";
    }
    if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection || !window.WebSocket) {
      return "مرورگر تو از تماس تصویری پشتیبانی نمی‌کند. از Chrome، Safari یا Firefox جدید استفاده کن.";
    }
    return "";
  }

  function mediaErrorMessage(error, audioOnly = false) {
    const name = error?.name || "";
    if (["NotAllowedError", "PermissionDeniedError", "SecurityError"].includes(name)) {
      return audioOnly
        ? "اجازه دسترسی به میکروفون داده نشد. از تنظیمات مرورگر اجازه بده و دوباره امتحان کن."
        : "اجازه دسترسی به دوربین و میکروفون داده نشد. از تنظیمات مرورگر اجازه بده و دوباره امتحان کن.";
    }
    if (["NotFoundError", "DevicesNotFoundError", "OverconstrainedError"].includes(name)) {
      return audioOnly ? "میکروفون پیدا نشد." : "دوربین یا میکروفون پیدا نشد.";
    }
    if (["NotReadableError", "TrackStartError", "AbortError"].includes(name)) {
      return audioOnly
        ? "میکروفون در دسترس نیست. شاید برنامه دیگری از آن استفاده می‌کند."
        : "دوربین یا میکروفون در دسترس نیست. شاید برنامه دیگری از آن استفاده می‌کند.";
    }
    return audioOnly
      ? "اتصال به میکروفون ممکن نشد. دوباره تلاش کن."
      : "اتصال به دوربین و میکروفون ممکن نشد. دوباره تلاش کن.";
  }

  function joinErrorMessage(error, audioOnly = false) {
    const code = error?.code;
    if (code === "room-full") return "این اتاق پر است. ظرفیت هر اتاق ۶ نفر است.";
    if (code === "bad-password") return "رمز اتاق درست نیست. دوباره امتحان کن.";
    if (code === "room-not-found" || code === "room-deleted") return "اتاقی با این کد پیدا نشد. کد را بررسی کن یا از صاحب اتاق لینک تازه بگیر.";
    if (code === "too-many-attempts") return "چند بار رمز اشتباه وارد شد. یک دقیقه صبر کن و دوباره تلاش کن.";
    if (code === "blocked") return "حساب تو غیرفعال شده است. با مدیر سایت تماس بگیر.";
    if (["connection-failed", "server-error"].includes(code)) return "اتصال به اتاق برقرار نشد. اینترنتت را بررسی کن و دوباره تلاش کن.";
    if (error?.name) return mediaErrorMessage(error, audioOnly);
    return "ورود به تماس ممکن نشد. دوباره تلاش کن.";
  }

  function joinFromHomeInput() {
    if (state.joining || state.inCall) return;
    const code = normalizeCode(els.roomInput.value);
    if (!code) {
      showLobbyError("کد اتاق را وارد کن یا یک اتاق جدید بساز.");
      els.roomInput.focus();
      return;
    }
    if (!ROOM_PATTERN.test(code)) {
      showLobbyError("کد اتاق درست نیست. کد ۴ تا ۲۴ حرف یا عدد است.");
      els.roomInput.focus();
      return;
    }
    hideLobbyError();
    state.invitedRoom = code;
    replaceUrlRoom(code);
    setLobbyMode("invite", code);
    els.roomPassInput.value = "";
    els.lobby.scrollIntoView({ behavior: "smooth", block: "start" });
    focusInviteFields();
  }

  async function joinFromInviteForm(event) {
    if (event) event.preventDefault();
    if (state.joining || state.inCall) return;
    hideLobbyError();
    const code = state.invitedRoom;
    const password = els.roomPassInput.value;
    if (!code) {
      setLobbyMode("home");
      return;
    }
    if (!password) {
      showLobbyError("رمز اتاق را وارد کن.");
      els.roomPassInput.focus();
      return;
    }
    await startCall(code, password);
  }

  async function copyInviteLink() {
    const code = state.roomId || state.invitedRoom;
    if (!code) return;
    const ok = await copyText(inviteLinkFor(code));
    showToast(ok ? "لینک اتاق کپی شد" : "کپی نشد؛ لینک را از نوار آدرس بردار");
  }

  function showAdBanner() {
    try {
      if (localStorage.getItem("hamsohbat:adHidden") === "1") {
        els.callAd.hidden = true;
        return;
      }
    } catch {
      // Storage blocked; show the banner.
    }
    els.callAd.hidden = false;
  }

  function hideAdBanner(remember) {
    els.callAd.hidden = true;
    if (remember) {
      try {
        localStorage.setItem("hamsohbat:adHidden", "1");
      } catch {
        // Storage blocked; the banner hides for this session only.
      }
    }
  }

  // ---------- Audio playback on phones ----------

  function getAudioContext() {
    if (sharedAudioCtx) return sharedAudioCtx;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try {
      // Play call sound like a media app, even when the iPhone ringer is off.
      if (navigator.audioSession) navigator.audioSession.type = "playback";
    } catch {
      // This browser has no audio session setting.
    }
    try {
      sharedAudioCtx = new Ctx();
    } catch {
      sharedAudioCtx = null;
    }
    return sharedAudioCtx;
  }

  // Phone browsers only allow sound after a tap. This runs inside the tap that
  // starts or joins a call, so remote voices can play later without another tap.
  function unlockAudio() {
    const ctx = getAudioContext();
    if (!ctx) return;
    try {
      if (ctx.state === "suspended") {
        const resuming = ctx.resume();
        if (resuming && typeof resuming.catch === "function") resuming.catch(() => {});
      }
      const silent = ctx.createBuffer(1, 1, 22050);
      const source = ctx.createBufferSource();
      source.buffer = silent;
      source.connect(ctx.destination);
      source.start(0);
    } catch {
      // Sound still plays from the video element as a fallback.
    }
  }

  function resumeAudioContext() {
    const ctx = sharedAudioCtx;
    if (!ctx || ctx.state === "running") return;
    try {
      const resuming = ctx.resume();
      if (resuming && typeof resuming.catch === "function") resuming.catch(() => {});
    } catch {
      // Ignore; the next tap tries again.
    }
  }

  // ---------- Preferences and signaling ----------

  async function fetchIceServers() {
    try {
      const response = await fetch("/api/ice", { cache: "no-store" });
      if (!response.ok) throw new Error(`ICE request failed: ${response.status}`);
      const data = await response.json();
      let servers = Array.isArray(data.iceServers) && data.iceServers.length
        ? data.iceServers
        : FALLBACK_ICE_SERVERS;
      // Test switch: add ?ice=udp or ?ice=tcp to the page address to force one
      // kind of relay route and compare speed.
      const mode = ICE_TEST_MODE;
      if (mode === "udp" || mode === "tcp") {
        const keep = (url) => {
          if (/^stuns?:/i.test(url)) return true;
          return mode === "udp" ? /transport=udp/i.test(url) : /transport=tcp/i.test(url) || /^turns:/i.test(url);
        };
        servers = servers
          .map((server) => ({ ...server, urls: [].concat(server.urls).filter(keep) }))
          .filter((server) => server.urls.length);
      }
      return { iceServers: servers, turn: Boolean(data.turn) };
    } catch (error) {
      console.warn("Using fallback ICE servers", error);
      return { iceServers: FALLBACK_ICE_SERVERS, turn: false };
    }
  }

  async function readDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices.filter((device) => device.kind === "videoinput");
    } catch {
      return [];
    }
  }

  function openSignaling(roomId, name, password) {
    return new Promise((resolve, reject) => {
      let ws;
      if (!state.clientId) state.clientId = makeId();
      try {
        const wsUrl = new URL(`/api/rooms/${encodeURIComponent(roomId)}/ws`, window.location.origin);
        wsUrl.protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
        ws = new WebSocket(wsUrl);
      } catch {
        reject(Object.assign(new Error("connection-failed"), { code: "connection-failed" }));
        return;
      }

      state.pendingSocket = ws;
      let welcomed = false;
      let settled = false;

      const failBeforeWelcome = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutTimer);
        reject(error);
      };

      const timeoutTimer = setTimeout(() => {
        if (settled) return;
        failBeforeWelcome(Object.assign(new Error("connection-failed"), { code: "connection-failed" }));
        try {
          ws.close();
        } catch {
          // Already closing.
        }
      }, 15000);

      ws.onopen = () => {
        try {
          ws.send(JSON.stringify({ type: "auth", name, password, cid: state.clientId, avatar: state.avatar }));
        } catch {
          // The close handler below reports the failure.
        }
      };

      ws.onmessage = (event) => {
        let message;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!message || typeof message !== "object") return;

        if (message.type === "error") {
          const code = typeof message.code === "string" ? message.code : "server-error";
          if (!welcomed) {
            failBeforeWelcome(Object.assign(new Error(code), { code }));
            try {
              ws.close();
            } catch {
              // Already closing.
            }
          } else if (state.ws === ws) {
            state.ws = null;
            try {
              ws.close();
            } catch {
              // Already closing.
            }
            if (state.inCall && !state.leaving) handleSignalingClosed();
          }
          return;
        }

        if (message.type === "welcome") {
          if (welcomed) return;
          welcomed = true;
          if (state.pendingSocket === ws) state.pendingSocket = null;
          state.ws = ws;
          if (message.self?.id) state.selfId = message.self.id;
          if (Number.isFinite(message.limit)) state.limit = message.limit;
          if (!settled) {
            settled = true;
            clearTimeout(timeoutTimer);
            resolve(message);
          }
          return;
        }

        if (!welcomed || state.ws !== ws) return;
        handleSignalMessage(message);
      };

      ws.onclose = (event) => {
        if (state.pendingSocket === ws) state.pendingSocket = null;
        if (!settled) {
          let code = "connection-failed";
          if (event?.code === 4004) code = roomId ? "room-not-found" : "connection-failed";
          failBeforeWelcome(Object.assign(new Error(code), { code }));
          return;
        }
        if (state.ws !== ws) return;
        state.ws = null;
        if (state.inCall && !state.leaving) {
          if (event?.code === 4004) {
            leaveCall({ silent: true, keepRoom: true });
            showLobbyError("این اتاق حذف شد و تماس بسته شد.");
            return;
          }
          if (event?.code === 4003) {
            leaveCall({ silent: true, keepRoom: true });
            showLobbyError("چند بار رمز اشتباه وارد شد. یک دقیقه صبر کن و دوباره تلاش کن.");
            return;
          }
          handleSignalingClosed();
        }
      };

      ws.onerror = () => {
        // The close event that follows handles both joining and reconnecting.
      };
    });
  }

  function sendWs(message) {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return false;
    try {
      state.ws.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  function sendSignal(to, data) {
    return sendWs({ type: "signal", to, data });
  }

  function broadcastState() {
    sendWs({ type: "state", state: { cam: state.cameraOn, mic: state.micOn } });
  }

  function handleSignalMessage(message) {
    if (state.leaving) return;
    if (!state.inCall) {
      // The server already counts us as a participant once we are welcomed, but
      // the camera/microphone permission prompt can take several seconds. Offers
      // and join notices that arrive meanwhile must be kept, not dropped, or the
      // other person's call never gets an answer.
      if (state.joining && state.earlyMessages.length < 300) state.earlyMessages.push(message);
      return;
    }
    const type = message.type;
    if (type === "peer-joined") {
      if (message.peer?.id) addRemotePeer(message.peer, false);
      return;
    }
    if (type === "peer-left") {
      if (typeof message.peerId === "string") removePeer(message.peerId, true);
      return;
    }
    if (type === "peer-state") {
      if (typeof message.peerId === "string") updatePeerState(message.peerId, message.state);
      return;
    }
    if (type === "peer-avatar") {
      if (typeof message.peerId === "string") updatePeerAvatar(message.peerId, message.avatar);
      return;
    }
    if (type === "chat") {
      if (message.message && typeof message.message === "object") {
        appendChatMessage(message.message);
      }
      return;
    }
    if (type === "file-data") {
      handleFileData(message);
      return;
    }
    if (type === "file-done") {
      finishFileDownload(message.id);
      return;
    }
    if (type === "file-error") {
      failFileDownload(message.id, message.code);
      return;
    }
    if (type === "signal") {
      if (typeof message.from === "string" && message.data) handleSignal(message.from, message.data);
    }
  }

  // ---------- Joining and leaving ----------

  function applyCallModeUi() {
    const voice = state.callMode === "voice";
    els.call.classList.toggle("voice-call", voice);
    if (els.callModeChip) {
      els.callModeChip.textContent = voice ? "صوتی" : "تصویری";
      els.callModeChip.title = voice ? "تماس صوتی" : "تماس تصویری";
    }
  }

  function showCallScreen() {
    els.lobby.hidden = true;
    els.call.hidden = false;
    els.toast.classList.remove("show");
    els.roomCode.textContent = state.roomId;
    els.roomTitle.textContent = state.roomTitle || "";
    els.reconnectBanner.hidden = true;
    els.copyLinkBtn.disabled = false;
    applyCallModeUi();
    showAdBanner();
    renderAvatarUi();
    updateLayout();
  }

  async function startCall(rawCode, password) {
    if (state.joining || state.inCall) return;
    unlockAudio();
    const code = normalizeCode(rawCode);
    if (!ROOM_PATTERN.test(code)) {
      showLobbyError("کد اتاق درست نیست. کد ۴ تا ۲۴ حرف یا عدد است.");
      return;
    }
    if (typeof password !== "string" || !password) {
      showLobbyError("رمز اتاق را وارد کن.");
      els.roomPassInput.focus();
      return;
    }
    const supportError = getSupportError();
    if (supportError) {
      showLobbyError(supportError);
      return;
    }

    hideLobbyError();
    setLobbyBusy(true, "در حال باز کردن اتاق…");
    let enteredCall = false;
    let audioOnlyCall = false;

    try {
      state.roomId = code;
      state.selfName = (els.nameInput.value || "").trim().slice(0, MAX_NAME_LENGTH) || state.user?.displayName || "مهمان";
      state.leaving = false;
      state.earlyMessages = [];

      const ice = await fetchIceServers();
      state.iceServers = ice.iceServers;
      const welcome = await openSignaling(code, state.selfName, password);

      state.callMode = welcome.room?.mode === "voice" ? "voice" : "video";
      audioOnlyCall = state.callMode === "voice";
      setLobbyBusy(true, audioOnlyCall ? "در حال اتصال به میکروفون…" : "در حال اتصال به دوربین و میکروفون…");

      const stream = await acquireLocalMedia(audioOnlyCall);
      state.localStream = stream;
      state.localVideoTrack = getVideoTrack();
      if (state.localVideoTrack) {
        state.facing = inferFacing(state.localVideoTrack) || "user";
        state.lastVideoDeviceId = state.localVideoTrack.getSettings?.().deviceId || null;
      }
      state.cameraOn = !audioOnlyCall && Boolean(state.localVideoTrack);
      state.micOn = Boolean(getAudioTrack());

      state.roomPassword = password;
      saveRoomPassword(code, password);
      state.roomTitle = welcome.room?.title || "";
      state.selfId = welcome.self?.id || state.selfId;
      state.inCall = true;
      state.invitedRoom = code;
      saveName(state.selfName === "مهمان" ? "" : state.selfName);
      replaceUrlRoom(code);

      showCallScreen();
      createLocalTile();
      resetChat();
      for (const entry of Array.isArray(welcome.chat) ? welcome.chat : []) appendChatMessage(entry, true);
      refreshVideoDevices();
      for (const peer of welcome.peers || []) addRemotePeer(peer, true);
      const early = state.earlyMessages;
      state.earlyMessages = [];
      for (const queued of early) handleSignalMessage(queued);
      updateLayout();
      enteredCall = true;
      els.nameInput.blur();
    } catch (error) {
      // Expected problems (denied camera, wrong password, full room, no network)
      // are shown to the user below, so they do not need to be logged as errors.
      console.warn("Join failed", error);
      leaveCall({ silent: true, keepRoom: true });
      showLobbyError(joinErrorMessage(error, audioOnlyCall));
      if (error?.code === "bad-password") {
        els.roomPassInput.focus();
        els.roomPassInput.select?.();
      }
    } finally {
      setLobbyBusy(false);
      if (enteredCall) els.call.focus?.();
    }
  }

  function scheduleReconnect() {
    if (!state.inCall || state.leaving) return;
    clearTimeout(state.reconnectTimer);
    const delay = Math.min(500 * 2 ** state.reconnectAttempts, 6000);
    state.reconnectAttempts += 1;
    state.reconnectTimer = setTimeout(async () => {
      state.reconnectTimer = null;
      if (!state.inCall || state.leaving) return;
      try {
        const welcome = await openSignaling(state.roomId, state.selfName, state.roomPassword);
        if (!state.inCall || state.leaving) {
          if (state.ws) {
            try {
              state.ws.close(1000, "leave");
            } catch {
              // Already closed.
            }
          }
          return;
        }
        state.selfId = welcome.self?.id || state.selfId;
        state.reconnectAttempts = 0;
        els.reconnectBanner.hidden = true;
        for (const peer of welcome.peers || []) addRemotePeer(peer, true);
        updateLayout();
        showToast("اتصال دوباره برقرار شد");
      } catch (error) {
        if (!state.inCall || state.leaving) return;
        if (error?.code === "room-full") {
          leaveCall({ silent: true, keepRoom: true });
          showLobbyError("این اتاق پر شد و اتصال دوباره ممکن نشد.");
          return;
        }
        if (error?.code === "room-not-found" || error?.code === "room-deleted") {
          leaveCall({ silent: true, keepRoom: true });
          showLobbyError("این اتاق حذف شد و تماس بسته شد.");
          return;
        }
        scheduleReconnect();
      }
    }, delay);
  }

  function handleSignalingClosed() {
    teardownAllPeers();
    state.reconnectAttempts = 0;
    els.reconnectBanner.hidden = false;
    els.reconnectText.textContent = "اتصال به سرور قطع شد. در حال تلاش دوباره…";
    updateLayout();
    scheduleReconnect();
  }

  function leaveCall({ silent = false, keepRoom = false } = {}) {
    state.leaving = true;
    state.inCall = false;
    state.earlyMessages = [];
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
    state.reconnectAttempts = 0;

    const ws = state.ws;
    state.ws = null;
    if (ws) {
      try {
        ws.close(1000, "leave");
      } catch {
        // Already closed.
      }
    }
    const pending = state.pendingSocket;
    state.pendingSocket = null;
    if (pending) {
      try {
        pending.close();
      } catch {
        // Already closed.
      }
    }

    teardownAllPeers();

    if (state.localVideoTrack) {
      state.localVideoTrack.removeEventListener("ended", handleVideoEnded);
    }
    const audioTrack = getAudioTrack();
    if (audioTrack) audioTrack.removeEventListener("ended", handleAudioEnded);
    if (state.localStream) {
      for (const track of state.localStream.getTracks()) {
        track.removeEventListener("ended", handleVideoEnded);
        track.removeEventListener("ended", handleAudioEnded);
        track.stop();
      }
    }
    if (state.localTile) {
      if (state.localVideoEl) state.localVideoEl.srcObject = null;
      state.localTile.remove();
    }

    state.localStream = null;
    state.localVideoTrack = null;
    state.localTile = null;
    state.localVideoEl = null;
    state.clientId = null;
    state.selfId = null;
    state.selfName = "";
    state.roomId = "";
    state.roomTitle = "";
    state.roomPassword = "";
    state.cameraOn = true;
    state.micOn = true;
    state.facing = "user";
    state.lastVideoDeviceId = null;
    state.videoInputs = [];
    state.switchingCamera = false;
    state.callMode = "video";
    state.uploading = false;
    state.downloads.clear();
    applyCallModeUi();
    resetChat();

    els.call.hidden = true;
    els.lobby.hidden = false;
    els.reconnectBanner.hidden = true;
    els.roomCode.textContent = "------";
    els.roomTitle.textContent = "";
    els.participantCount.textContent = "۱ نفر";

    if (!keepRoom) {
      state.invitedRoom = "";
      els.roomInput.value = "";
      els.roomPassInput.value = "";
      replaceUrlRoom("");
      setLobbyMode("home");
      hideLobbyError();
    }

    setLobbyBusy(false);
    state.leaving = false;
    if (!silent) showToast("از تماس خارج شدی");
    if (state.user) loadMyRooms();
  }

  // ---------- Peer connections (WebRTC mesh) ----------

  function applyRemoteMediaUi(entry) {
    entry.tile.classList.toggle("video-off", !entry.state.cam);
    entry.tile.classList.toggle("mic-off", !entry.state.mic);
  }

  function setTileConnection(entry, status) {
    entry.tile.dataset.conn = status;
    if (status === "connected") {
      entry.statusText.textContent = "";
    } else if (status === "connecting") {
      entry.statusText.textContent = "در حال اتصال…";
    } else {
      entry.statusText.textContent = "اتصال قطع شد؛ تلاش برای وصل شدن…";
    }
  }

  function enqueuePeer(entry, task, onError) {
    const run = entry.chain.then(task);
    entry.chain = run.catch((error) => {
      if (onError) onError(error);
      else handlePeerTaskError(entry, error);
    });
    return run;
  }

  function handlePeerTaskError(entry, error) {
    if (entry.closed) return;
    console.warn(`Signaling task failed for ${entry.name}`, error);
  }

  async function syncSenders(entry) {
    for (const transceiver of entry.pc.getTransceivers()) {
      if (entry.closed) return;
      const kind = transceiver.receiver?.track?.kind || transceiver.sender?.track?.kind;
      if (kind === "audio") {
        await transceiver.sender.replaceTrack(getAudioTrack());
      } else if (kind === "video") {
        await transceiver.sender.replaceTrack(getVideoTrack());
      }
    }
  }

  async function replaceVideoForPeer(entry, track) {
    if (entry.closed || entry.pc.connectionState === "closed") return;
    for (const transceiver of entry.pc.getTransceivers()) {
      const kind = transceiver.receiver?.track?.kind || transceiver.sender?.track?.kind;
      if (kind === "video") await transceiver.sender.replaceTrack(track);
    }
  }

  // Camera changes are queued on each peer's signaling chain. That way a slow
  // negotiation can never overwrite a newer camera track with an older one.
  function replaceVideoOnPeers(track) {
    const tasks = [];
    for (const entry of state.peers.values()) {
      const task = enqueuePeer(
        entry,
        () => replaceVideoForPeer(entry, track),
        (error) => {
          if (!entry.closed) console.warn(`Updating video track failed for ${entry.name}`, error);
        },
      );
      tasks.push(task);
    }
    return Promise.allSettled(tasks);
  }

  async function flushCandidates(entry) {
    const queued = entry.pendingCandidates.splice(0);
    for (const candidate of queued) {
      if (entry.closed) return;
      try {
        await entry.pc.addIceCandidate(candidate);
      } catch (error) {
        console.warn("Ignoring stale ICE candidate", error);
      }
    }
  }

  async function restartConnection(entry) {
    if (entry.closed || entry.pc.signalingState !== "stable") return;
    const offer = await entry.pc.createOffer({ iceRestart: true });
    if (entry.closed) return;
    await entry.pc.setLocalDescription(offer);
    if (entry.closed) return;
    sendSignal(entry.id, { description: entry.pc.localDescription.toJSON() });
  }

  // Older phone browsers do not have connectionState; read ICE state instead.
  function peerConnectionState(pc) {
    if (pc.connectionState) return pc.connectionState;
    const ice = pc.iceConnectionState;
    if (ice === "connected" || ice === "completed") return "connected";
    if (ice === "disconnected") return "disconnected";
    if (ice === "failed") return "failed";
    if (ice === "closed") return "closed";
    return "connecting";
  }

  function schedulePeerRestart(entry, delay) {
    if (entry.closed || entry.restartTimer) return;
    entry.restartTimer = setTimeout(() => {
      entry.restartTimer = null;
      if (entry.closed) return;
      const connectionState = peerConnectionState(entry.pc);
      if (connectionState !== "disconnected" && connectionState !== "failed") return;

      if (entry.initiator) {
        enqueuePeer(entry, async () => {
          if (entry.closed) return;
          const current = peerConnectionState(entry.pc);
          if (current !== "disconnected" && current !== "failed") return;
          await restartConnection(entry);
        });
      } else {
        // Only the side that made the first offer creates offers. The other
        // side asks it to restart ICE.
        sendSignal(entry.id, { restartRequest: true });
      }
      schedulePeerRestart(entry, 3000);
    }, delay);
  }

  function handlePeerConnectionState(entry) {
    if (entry.closed) return;
    const connectionState = peerConnectionState(entry.pc);

    if (entry.restartTimer && connectionState !== "disconnected" && connectionState !== "failed") {
      clearTimeout(entry.restartTimer);
      entry.restartTimer = null;
    }

    if (connectionState === "connected") {
      setTileConnection(entry, "connected");
    } else if (connectionState === "new" || connectionState === "connecting") {
      setTileConnection(entry, "connecting");
    } else if (connectionState === "disconnected" || connectionState === "failed") {
      setTileConnection(entry, "reconnecting");
      schedulePeerRestart(entry, connectionState === "failed" ? 800 : 2500);
    }
  }

  async function processSignal(entry, data) {
    if (entry.closed) return;
    const pc = entry.pc;

    if (data.restartRequest === true) {
      if (entry.initiator) await restartConnection(entry);
      return;
    }

    if (data.description && typeof data.description === "object") {
      const description = data.description;
      if (typeof description.type !== "string" || typeof description.sdp !== "string") return;

      if (description.type === "offer") {
        await pc.setRemoteDescription({ type: "offer", sdp: description.sdp });
        await flushCandidates(entry);
        // An incoming offer creates receive-only transceivers on this side.
        // Both people must send media, so allow sending before answering.
        for (const transceiver of pc.getTransceivers()) {
          if (transceiver.direction === "recvonly") transceiver.direction = "sendrecv";
        }
        await syncSenders(entry);
        if (entry.closed) return;
        const answer = await pc.createAnswer();
        if (entry.closed) return;
        await pc.setLocalDescription(answer);
        if (entry.closed) return;
        sendSignal(entry.id, { description: pc.localDescription.toJSON() });
      } else if (description.type === "answer") {
        if (pc.signalingState !== "have-local-offer") return;
        await pc.setRemoteDescription({ type: "answer", sdp: description.sdp });
        await flushCandidates(entry);
      }
      return;
    }

    if (data.candidate && typeof data.candidate === "object" && typeof data.candidate.candidate === "string") {
      const candidate = {
        candidate: data.candidate.candidate,
        sdpMid: data.candidate.sdpMid ?? null,
        sdpMLineIndex: data.candidate.sdpMLineIndex ?? null,
        usernameFragment: data.candidate.usernameFragment ?? undefined,
      };
      if (!pc.remoteDescription) {
        entry.pendingCandidates.push(candidate);
        return;
      }
      try {
        await pc.addIceCandidate(candidate);
      } catch (error) {
        console.warn("Ignoring ICE candidate", error);
      }
    }
  }

  function handleSignal(from, data) {
    const entry = state.peers.get(from);
    if (!entry || entry.closed) return;
    enqueuePeer(entry, () => processSignal(entry, data));
  }

  function addRemotePeer(peerInfo, initiator) {
    if (!peerInfo || typeof peerInfo.id !== "string") return;
    if (peerInfo.id === state.selfId || state.peers.has(peerInfo.id)) return;
    if (state.peers.size + 1 >= state.limit) {
      // The server enforces the limit; this is only a safe guard.
      return;
    }

    const name = String(peerInfo.name || "مهمان").slice(0, MAX_NAME_LENGTH);
    const avatar = isValidAvatar(peerInfo.avatar) ? peerInfo.avatar : "";
    const { tile, video, statusText, avatarEl, miniAvatar } = createTile(peerInfo.id, name, false, avatar);

    let pc;
    try {
      pc = new RTCPeerConnection({ iceServers: state.iceServers, bundlePolicy: "max-bundle" });
    } catch (error) {
      console.error("Could not create peer connection", error);
      showToast("اتصال به این نفر ممکن نشد");
      tile.remove();
      return;
    }

    const entry = {
      id: peerInfo.id,
      name,
      avatar,
      avatarEl,
      miniAvatar,
      pc,
      initiator,
      tile,
      videoEl: video,
      statusText,
      chain: Promise.resolve(),
      pendingCandidates: [],
      remoteStream: new MediaStream(),
      audioRouted: false,
      audioSource: null,
      state: cleanPeerState(peerInfo.state),
      closed: false,
      restartTimer: null,
    };

    state.peers.set(entry.id, entry);
    els.videoGrid.append(tile);
    startNetDiag(entry);

    pc.onicecandidate = (event) => {
      if (entry.closed || !event.candidate) return;
      let candidate;
      try {
        candidate = event.candidate.toJSON();
      } catch {
        candidate = event.candidate;
      }
      sendSignal(entry.id, { candidate });
    };

    pc.ontrack = (event) => {
      if (entry.closed) return;
      if (!entry.remoteStream.getTracks().includes(event.track)) {
        entry.remoteStream.addTrack(event.track);
      }
      routeRemoteAudio(entry);
      attachStreamToVideo(entry.videoEl, entry.remoteStream);
    };

    pc.onconnectionstatechange = () => handlePeerConnectionState(entry);
    pc.oniceconnectionstatechange = () => handlePeerConnectionState(entry);

    applyRemoteMediaUi(entry);
    setTileConnection(entry, "connecting");
    updateLayout();

    if (initiator) {
      enqueuePeer(entry, async () => {
        if (entry.closed || pc.signalingState !== "stable") return;
        // Explicit transceivers keep audio and video slots open even when the
        // local camera is off, so turning it on later needs no renegotiation.
        pc.addTransceiver("audio", { direction: "sendrecv" });
        if (state.callMode !== "voice") pc.addTransceiver("video", { direction: "sendrecv" });
        await syncSenders(entry);
        if (entry.closed) return;
        const offer = await pc.createOffer();
        if (entry.closed) return;
        await pc.setLocalDescription(offer);
        if (entry.closed) return;
        sendSignal(entry.id, { description: pc.localDescription.toJSON() });
      });
    }
  }

  // Small live line on each remote tile: direct or relayed route, delay, speed
  // and packet loss. It shows why a picture is slow without opening any tools.
  function startNetDiag(entry) {
    const label = document.createElement("div");
    label.className = "net-diag";
    label.dir = "ltr";
    entry.tile.append(label);
    let lastBytes = 0;
    let lastTime = 0;
    entry.diagTimer = setInterval(async () => {
      if (entry.closed) return;
      try {
        const stats = await entry.pc.getStats();
        let pair = null;
        let inbound = null;
        const candidates = new Map();
        stats.forEach((report) => {
          if (report.type === "local-candidate" || report.type === "remote-candidate") candidates.set(report.id, report);
          if (report.type === "candidate-pair" && (report.nominated || report.selected) && report.state === "succeeded") pair = report;
          if (report.type === "inbound-rtp" && report.kind === "video") inbound = report;
        });
        const local = pair && candidates.get(pair.localCandidateId);
        const remote = pair && candidates.get(pair.remoteCandidateId);
        const relayed = local?.candidateType === "relay" || remote?.candidateType === "relay";
        const proto = String(local?.relayProtocol || local?.protocol || "").toUpperCase();
        const route = !pair ? "…" : relayed ? `RELAY/${proto || "?"}` : `DIRECT/${proto || "?"}`;
        const rtt = pair && Number.isFinite(pair.currentRoundTripTime) ? Math.round(pair.currentRoundTripTime * 1000) : null;
        let kbps = null;
        let lossPct = null;
        if (inbound) {
          const now = performance.now();
          if (lastTime) kbps = Math.round(((inbound.bytesReceived - lastBytes) * 8) / (now - lastTime));
          lastBytes = inbound.bytesReceived;
          lastTime = now;
          const total = (inbound.packetsReceived || 0) + (inbound.packetsLost || 0);
          if (total > 0) lossPct = Math.round(((inbound.packetsLost || 0) / total) * 100);
        }
        const parts = [route];
        if (rtt !== null) parts.push(`${rtt}ms`);
        if (kbps !== null) parts.push(`${kbps}kbps`);
        if (lossPct !== null) parts.push(`loss ${lossPct}%`);
        if (inbound?.frameWidth) parts.push(`${inbound.frameWidth}x${inbound.frameHeight}`);
        if (Number.isFinite(inbound?.framesPerSecond)) parts.push(`${Math.round(inbound.framesPerSecond)}fps`);
        label.textContent = parts.join(" · ");
      } catch {
        // Stats are only informational.
      }
    }, 3000);
  }

  function updatePeerState(peerId, value) {
    const entry = state.peers.get(peerId);
    if (!entry) return;
    const next = cleanPeerState(value);
    if (entry.state.cam === next.cam && entry.state.mic === next.mic) return;
    entry.state = next;
    applyRemoteMediaUi(entry);
  }

  function updatePeerAvatar(peerId, value) {
    const entry = state.peers.get(peerId);
    if (!entry) return;
    const avatar = isValidAvatar(value) ? value : "";
    entry.avatar = avatar;
    paintAvatar(entry.avatarEl, entry.name, avatar);
    paintMiniAvatar(entry.miniAvatar, entry.name, avatar);
  }

  function removePeer(peerId, announce) {
    const entry = state.peers.get(peerId);
    if (!entry) return;
    state.peers.delete(peerId);
    entry.closed = true;
    if (entry.diagTimer) {
      clearInterval(entry.diagTimer);
      entry.diagTimer = null;
    }
    if (entry.restartTimer) {
      clearTimeout(entry.restartTimer);
      entry.restartTimer = null;
    }
    if (entry.audioSource) {
      try {
        entry.audioSource.disconnect();
      } catch {
        // Already disconnected.
      }
      entry.audioSource = null;
    }
    const pc = entry.pc;
    pc.onicecandidate = null;
    pc.ontrack = null;
    pc.onconnectionstatechange = null;
    pc.oniceconnectionstatechange = null;
    try {
      pc.close();
    } catch {
      // Already closed.
    }
    if (entry.videoEl) entry.videoEl.srcObject = null;
    for (const track of entry.remoteStream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Track already ended.
      }
    }
    entry.tile.remove();
    updateLayout();
    if (announce) showToast(`${entry.name} از تماس خارج شد`);
  }

  function teardownAllPeers() {
    for (const peerId of [...state.peers.keys()]) removePeer(peerId, false);
  }

  // ---------- Local camera and microphone ----------

  function inferFacing(track) {
    const settings = track.getSettings?.() || {};
    if (settings.facingMode === "environment" || settings.facingMode === "user") {
      return settings.facingMode;
    }
    const label = String(track.label || "").toLowerCase();
    if (/(back|rear|environment|پشت|عقب)/.test(label)) return "environment";
    if (/(front|user|facetime|جلو)/.test(label)) return "user";
    // Unknown: the caller knows which camera it asked for.
    return "";
  }

  async function acquireLocalMedia(audioOnly = false) {
    if (audioOnly) {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO_CONSTRAINTS, video: false });
      const audioTrack = stream.getAudioTracks()[0];
      if (!audioTrack) {
        stream.getTracks().forEach((track) => track.stop());
        throw Object.assign(new Error("missing-media-tracks"), { name: "NotFoundError" });
      }
      audioTrack.addEventListener("ended", handleAudioEnded);
      return stream;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: AUDIO_CONSTRAINTS,
        video: { facingMode: { ideal: "user" }, ...VIDEO_QUALITY },
      });
    } catch (error) {
      if (error?.name !== "OverconstrainedError") throw error;
      stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO_CONSTRAINTS, video: true });
    }

    const audio = stream.getAudioTracks()[0];
    const video = stream.getVideoTracks()[0];
    if (!audio || !video) {
      stream.getTracks().forEach((track) => track.stop());
      throw Object.assign(new Error("missing-media-tracks"), { name: "NotFoundError" });
    }
    audio.addEventListener("ended", handleAudioEnded);
    video.addEventListener("ended", handleVideoEnded);
    return stream;
  }

  async function openVideoTrack(preferred = {}) {
    const facing = preferred.facing || state.facing || "user";
    const deviceId = preferred.deviceId || null;
    const attempts = [];
    if (deviceId) attempts.push({ deviceId: { exact: deviceId }, ...VIDEO_QUALITY });
    attempts.push({ facingMode: { ideal: facing }, ...VIDEO_QUALITY });
    attempts.push(true);

    let lastError = null;
    for (const video of attempts) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video });
        const track = stream.getVideoTracks()[0];
        if (track) return track;
        stream.getTracks().forEach((item) => item.stop());
      } catch (error) {
        lastError = error;
        if (error?.name === "NotAllowedError" || error?.name === "SecurityError") throw error;
      }
    }
    throw lastError || Object.assign(new Error("camera-unavailable"), { name: "NotFoundError" });
  }

  function setLocalVideoTrack(track, fallbackFacing) {
    const oldTrack = state.localVideoTrack;
    if (oldTrack && oldTrack !== track) {
      oldTrack.removeEventListener("ended", handleVideoEnded);
      oldTrack.stop();
      state.localStream?.removeTrack(oldTrack);
    }

    if (track) {
      track.addEventListener("ended", handleVideoEnded);
      if (state.localStream && !state.localStream.getVideoTracks().includes(track)) {
        state.localStream.addTrack(track);
      }
      state.localVideoTrack = track;
      const settings = track.getSettings?.() || {};
      if (settings.deviceId) state.lastVideoDeviceId = settings.deviceId;
      state.facing = inferFacing(track) || fallbackFacing || state.facing || "user";
    } else {
      state.localVideoTrack = null;
    }

    const videoEl = state.localVideoEl;
    if (videoEl && state.localStream) {
      if (videoEl.srcObject !== state.localStream) videoEl.srcObject = state.localStream;
      const playing = videoEl.play?.();
      if (playing && typeof playing.catch === "function") playing.catch(() => {});
    }
  }

  async function refreshVideoDevices() {
    state.videoInputs = await readDevices();
    updateControls();
  }

  function applyLocalMediaUi() {
    if (state.localTile && state.localVideoEl) {
      state.localTile.classList.toggle("video-off", !state.cameraOn);
      state.localTile.classList.toggle("mic-off", !state.micOn);
      state.localVideoEl.classList.toggle("mirrored", state.facing !== "environment");
    }
    updateControls();
  }

  function updateControls() {
    if (!els.micBtn) return;

    els.micBtn.classList.toggle("is-off", !state.micOn);
    els.micBtn.setAttribute("aria-pressed", String(state.micOn));
    els.micBtn.setAttribute("aria-label", state.micOn ? "قطع میکروفون" : "روشن کردن میکروفون");

    els.camBtn.classList.toggle("is-off", !state.cameraOn);
    els.camBtn.setAttribute("aria-pressed", String(state.cameraOn));
    els.camBtn.setAttribute("aria-label", state.cameraOn ? "خاموش کردن دوربین" : "روشن کردن دوربین");

    // Some phones list only one camera while the other is open, so the flip
    // button stays available whenever the camera is on. Switching tries the
    // opposite facing mode even when the device list is short.
    els.flipBtn.disabled = state.switchingCamera || !state.cameraOn;
    els.flipBtn.classList.toggle("is-busy", state.switchingCamera);
    els.flipBtn.title = state.cameraOn ? "جابه‌جایی دوربین جلو و عقب" : "اول دوربین را روشن کن";

    // A voice room has no camera controls at all.
    const voice = state.callMode === "voice";
    els.camBtn.hidden = voice;
    els.flipBtn.hidden = voice;
  }

  function toggleMic() {
    if (!state.inCall || state.switchingCamera) return;
    const track = getAudioTrack();
    if (!track) return;
    state.micOn = !state.micOn;
    track.enabled = state.micOn;
    applyLocalMediaUi();
    broadcastState();
  }

  async function toggleCamera() {
    if (!state.inCall || state.switchingCamera || state.callMode === "voice") return;

    if (state.cameraOn) {
      const track = state.localVideoTrack;
      state.cameraOn = false;
      if (track) {
        track.removeEventListener("ended", handleVideoEnded);
        track.stop();
        state.localStream?.removeTrack(track);
        state.localVideoTrack = null;
      }
      applyLocalMediaUi();
      broadcastState();
      await replaceVideoOnPeers(null);
      return;
    }

    state.switchingCamera = true;
    updateControls();
    try {
      const track = await openVideoTrack({ facing: state.facing, deviceId: state.lastVideoDeviceId });
      state.cameraOn = true;
      setLocalVideoTrack(track, state.facing);
      applyLocalMediaUi();
      broadcastState();
      await replaceVideoOnPeers(track);
      refreshVideoDevices();
    } catch (error) {
      console.warn("Could not turn camera on", error);
      showToast(mediaErrorMessage(error));
    } finally {
      state.switchingCamera = false;
      updateControls();
    }
  }

  const CAMERA_ACQUIRE_TIMEOUT_MS = 1200;
  const CAMERA_RELEASE_RETRY_MS = [0, 300, 700, 1200];

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // Starts one camera request. Some phones hang instead of rejecting while
  // another camera is still open, so a stuck request is dropped after a short
  // time and any camera that opens late is released.
  function tryVideoTrack(constraints, timeoutMs) {
    return new Promise((resolve) => {
      let settled = false;
      let timer = 0;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      timer = setTimeout(() => finish({ track: null, error: null, timedOut: true }), timeoutMs);
      navigator.mediaDevices.getUserMedia({ audio: false, video: constraints }).then(
        (stream) => {
          const track = stream.getVideoTracks()[0] || null;
          if (!track) stream.getTracks().forEach((item) => item.stop());
          if (settled) {
            if (track) track.stop();
            return;
          }
          finish({ track, error: null, timedOut: false });
        },
        (error) => finish({ track: null, error, timedOut: false }),
      );
    });
  }

  async function switchCamera() {
    if (!state.inCall || state.switchingCamera) return;
    if (!state.cameraOn || !state.localVideoTrack) {
      showToast("اول دوربین را روشن کن");
      return;
    }

    state.switchingCamera = true;
    state.localTile?.classList.add("switching");
    updateControls();

    const oldTrack = state.localVideoTrack;
    const oldSettings = oldTrack.getSettings?.() || {};
    const oldDeviceId = oldSettings.deviceId || null;
    const oldFacing = inferFacing(oldTrack) || state.facing || "user";
    const nextFacing = oldFacing === "environment" ? "user" : "environment";
    await refreshVideoDevices();
    const otherIds = state.videoInputs
      .map((device) => device.deviceId)
      .filter((deviceId) => deviceId && deviceId !== oldDeviceId);

    const attempts = [
      { facingMode: { exact: nextFacing }, ...VIDEO_QUALITY },
      ...otherIds.map((deviceId) => ({ deviceId: { exact: deviceId }, ...VIDEO_QUALITY })),
      { facingMode: { exact: nextFacing } },
      ...otherIds.map((deviceId) => ({ deviceId: { exact: deviceId } })),
      { facingMode: { ideal: nextFacing }, ...VIDEO_QUALITY },
      { facingMode: { ideal: nextFacing } },
    ];

    const acquireOtherCamera = async () => {
      for (const video of attempts) {
        const result = await tryVideoTrack(video, CAMERA_ACQUIRE_TIMEOUT_MS);
        if (result.error?.name === "NotAllowedError" || result.error?.name === "SecurityError") {
          throw result.error;
        }
        if (result.timedOut) return null;
        const candidate = result.track;
        if (!candidate) continue;
        const candidateId = candidate.getSettings?.().deviceId || null;
        if (oldDeviceId && candidateId && candidateId === oldDeviceId) {
          candidate.stop();
          continue;
        }
        return candidate;
      }
      return null;
    };

    const restoreOldCamera = async () => {
      for (const delay of [0, 250, 600]) {
        if (delay) await wait(delay);
        try {
          return await openVideoTrack({ facing: oldFacing, deviceId: oldDeviceId });
        } catch (error) {
          if (error?.name === "NotAllowedError" || error?.name === "SecurityError") throw error;
        }
      }
      return null;
    };

    try {
      let newTrack = await acquireOtherCamera();

      if (!newTrack) {
        // Many phones cannot open the second camera until the first one is
        // fully released. Stop it, then retry for a short while because the
        // camera needs a moment to free up.
        if (state.localVideoTrack === oldTrack) {
          oldTrack.removeEventListener("ended", handleVideoEnded);
          oldTrack.stop();
          state.localStream?.removeTrack(oldTrack);
          state.localVideoTrack = null;
        }
        await replaceVideoOnPeers(null);

        for (const delay of CAMERA_RELEASE_RETRY_MS) {
          if (delay) await wait(delay);
          newTrack = await acquireOtherCamera();
          if (newTrack) break;
        }

        if (!newTrack) {
          const restored = await restoreOldCamera();
          if (restored) {
            setLocalVideoTrack(restored, oldFacing);
            await replaceVideoOnPeers(restored);
            applyLocalMediaUi();
            showToast("دوربین دیگری پیدا نشد");
          } else {
            state.cameraOn = false;
            applyLocalMediaUi();
            broadcastState();
            showToast("دوربین قطع شد. دوباره روشنش کن");
          }
          return;
        }
      }

      setLocalVideoTrack(newTrack, nextFacing);
      await replaceVideoOnPeers(newTrack);
      applyLocalMediaUi();
      refreshVideoDevices();
      showToast(state.facing === "environment" ? "دوربین عقب فعال شد" : "دوربین جلو فعال شد");
    } catch (error) {
      console.warn("Camera switch failed", error);
      if (!state.localVideoTrack && state.cameraOn) {
        try {
          const restored = await restoreOldCamera();
          if (!restored) throw Object.assign(new Error("camera-restore-failed"), { name: "NotFoundError" });
          setLocalVideoTrack(restored, oldFacing);
          await replaceVideoOnPeers(restored);
          applyLocalMediaUi();
        } catch {
          state.cameraOn = false;
          applyLocalMediaUi();
          broadcastState();
        }
      }
      if (["NotAllowedError", "SecurityError"].includes(error?.name)) {
        showToast(mediaErrorMessage(error));
      } else {
        showToast("جابه‌جایی دوربین ممکن نشد. دوباره تلاش کن");
      }
    } finally {
      state.switchingCamera = false;
      state.localTile?.classList.remove("switching");
      updateControls();
    }
  }

  function handleVideoEnded(event) {
    if (!state.inCall || event.target !== state.localVideoTrack) return;
    const track = event.target;
    track.removeEventListener("ended", handleVideoEnded);
    track.stop();
    state.localStream?.removeTrack(track);
    state.localVideoTrack = null;
    if (state.cameraOn) {
      state.cameraOn = false;
      applyLocalMediaUi();
      broadcastState();
      replaceVideoOnPeers(null);
      showToast("دوربین قطع شد");
    }
  }

  function handleAudioEnded() {
    if (!state.inCall) return;
    if (state.micOn) {
      state.micOn = false;
      applyLocalMediaUi();
      broadcastState();
      showToast("میکروفون قطع شد");
    }
  }

  // ---------- Profile photos ----------

  function isValidAvatar(value) {
    return typeof value === "string" && value.length <= MAX_AVATAR_LENGTH && AVATAR_PATTERN.test(value);
  }

  function loadLocalAvatar() {
    try {
      const saved = localStorage.getItem("hamsohbat:avatar") || "";
      return isValidAvatar(saved) ? saved : "";
    } catch {
      return "";
    }
  }

  function saveLocalAvatar(value) {
    try {
      if (value) localStorage.setItem("hamsohbat:avatar", value);
      else localStorage.removeItem("hamsohbat:avatar");
    } catch {
      // Storage can be blocked; the photo still shows for this visit.
    }
  }

  function paintAvatar(el, name, url) {
    if (!el) return;
    if (url) {
      el.textContent = "";
      el.style.backgroundImage = `url("${url}")`;
    } else {
      el.textContent = getInitial(name);
      el.style.backgroundImage = "";
    }
    el.classList.toggle("has-photo", Boolean(url));
  }

  function paintMiniAvatar(el, name, url) {
    if (!el) return;
    if (url) {
      el.hidden = false;
      el.textContent = "";
      el.style.backgroundImage = `url("${url}")`;
    } else {
      el.hidden = true;
      el.textContent = "";
      el.style.backgroundImage = "";
    }
    el.classList.toggle("has-photo", Boolean(url));
  }

  function avatarUrlFrom(el) {
    const match = /^url\(["']?(.+?)["']?\)$/.exec((el && el.style.backgroundImage) || "");
    return match ? match[1] : "";
  }

  // Others can click a contact's photo to see the whole picture.
  function openPhotoViewer(url, name) {
    if (!isValidAvatar(url) || !els.photoModal) return;
    els.photoFull.src = url;
    els.photoFull.alt = `عکس پروفایل ${name || ""}`.trim();
    els.photoName.textContent = String(name || "").slice(0, MAX_NAME_LENGTH);
    openModal(els.photoModal);
  }

  function currentDisplayName() {
    return (
      (state.inCall ? state.selfName : "") ||
      (state.user && state.user.displayName) ||
      (els.nameInput && els.nameInput.value.trim()) ||
      "مهمان"
    );
  }

  function renderAvatarUi() {
    const name = currentDisplayName();
    paintAvatar(els.userAvatar, state.user?.displayName || name, state.avatar);
    paintAvatar(els.inviteAvatar, (els.nameInput?.value || "").trim() || "؟", state.avatar);
    paintAvatar(els.callAvatar, state.selfName || name, state.avatar);
    paintAvatar(els.profilePreview, name, state.avatar);
    if (els.profileName) els.profileName.textContent = state.user?.displayName || (state.inCall ? state.selfName : "");
    if (els.profileRemoveBtn) els.profileRemoveBtn.disabled = !state.avatar;
    if (els.profileBtn) {
      els.profileBtn.setAttribute("aria-label", state.avatar ? "تغییر عکس پروفایل" : "انتخاب عکس پروفایل");
    }
    if (els.profileHint) {
      els.profileHint.textContent = state.user
        ? "عکس در حسابت ذخیره می‌شود تا دفعه‌ی بعد هم همین بماند."
        : "عکس فقط در همین مرورگر ذخیره می‌شود. با ورود به حساب، در حسابت هم می‌ماند.";
    }
    if (state.localTile) {
      paintAvatar(state.localTile.querySelector(".tile-avatar"), state.selfName, state.avatar);
      paintMiniAvatar(state.localTile.querySelector(".mini-avatar"), state.selfName, state.avatar);
    }
  }

  function showProfileError(message) {
    if (!els.profileError) return;
    els.profileError.textContent = message;
    els.profileError.hidden = false;
  }

  function hideProfileError() {
    if (!els.profileError) return;
    els.profileError.hidden = true;
    els.profileError.textContent = "";
  }

  function openProfileModal() {
    hideProfileError();
    renderAvatarUi();
    openModal(els.profileModal);
  }

  // Keep the whole photo (no cropping) and shrink it to a normal avatar size,
  // so it still fits in chat messages and the account storage.
  function resizeAvatarFile(file) {
    return new Promise((resolve, reject) => {
      if (!file) {
        reject(new Error("empty"));
        return;
      }
      if (file.type && !file.type.startsWith("image/")) {
        reject(new Error("not-image"));
        return;
      }
      if (file.size > 25 * 1024 * 1024) {
        reject(new Error("too-big"));
        return;
      }
      const objectUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(objectUrl);
        try {
          const width = img.naturalWidth || img.width;
          const height = img.naturalHeight || img.height;
          if (!width || !height) {
            reject(new Error("decode"));
            return;
          }
          const attempts = [
            [420, 0.82],
            [420, 0.68],
            [320, 0.8],
            [320, 0.65],
            [240, 0.75],
            [200, 0.7],
            [160, 0.65],
          ];
          for (const [maxSide, quality] of attempts) {
            const scale = Math.min(1, maxSide / Math.max(width, height));
            const w = Math.max(1, Math.round(width * scale));
            const h = Math.max(1, Math.round(height * scale));
            const canvas = document.createElement("canvas");
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = "#1b2450";
            ctx.fillRect(0, 0, w, h);
            ctx.imageSmoothingQuality = "high";
            ctx.drawImage(img, 0, 0, w, h);
            const out = canvas.toDataURL("image/jpeg", quality);
            if (isValidAvatar(out)) {
              resolve(out);
              return;
            }
          }
          reject(new Error("too-big"));
        } catch (error) {
          reject(new Error("decode"));
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        reject(new Error("decode"));
      };
      img.src = objectUrl;
    });
  }

  async function applyAvatar(next) {
    state.avatar = isValidAvatar(next) ? next : "";
    saveLocalAvatar(state.avatar);
    if (state.user) state.user = { ...state.user, avatar: state.avatar };
    renderAvatarUi();
    if (state.inCall) sendWs({ type: "avatar", avatar: state.avatar });
    if (state.user && state.token) {
      try {
        const data = await api("/api/auth/avatar", { method: "POST", body: { avatar: state.avatar } });
        if (data.user) state.user = data.user;
      } catch (error) {
        if (error?.code === "unauthorized" || error?.code === "blocked") {
          clearSession();
          showToast("نشستت تمام شد. دوباره وارد شو.", 3500);
        } else {
          showToast("عکس در حساب ذخیره نشد، ولی در همین دستگاه نمایش داده می‌شود.", 3500);
        }
      }
    }
  }

  async function handleAvatarFile(event) {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file) return;
    hideProfileError();
    try {
      const data = await resizeAvatarFile(file);
      await applyAvatar(data);
      showToast("عکس پروفایل عوض شد ✅");
    } catch (error) {
      const readable = ["decode", "not-image", "too-big"].includes(error?.message);
      const message = readable
        ? "این عکس خوانده نشد. یک عکس دیگر (مثل JPG یا PNG) انتخاب کن."
        : "انتخاب عکس ممکن نشد. دوباره تلاش کن.";
      if (!els.profileModal.hidden) showProfileError(message);
      else showToast(message, 3200);
    }
  }

  // ---------- Video tiles ----------

  // Click a tile to show that person full screen; click again to go back.
  function collapseExpandedTiles() {
    const open = document.querySelectorAll(".tile.expanded");
    open.forEach((tile) => tile.classList.remove("expanded"));
    return open.length > 0;
  }

  function toggleTileExpanded(tile) {
    const wasExpanded = tile.classList.contains("expanded");
    collapseExpandedTiles();
    if (!wasExpanded) tile.classList.add("expanded");
  }

  function createTile(peerId, name, isLocal, avatar = "") {
    const tile = document.createElement("div");
    tile.className = "tile";
    tile.dataset.peer = isLocal ? "local" : peerId;
    tile.dataset.conn = isLocal ? "connected" : "connecting";
    tile.setAttribute("role", "group");
    tile.setAttribute("aria-label", isLocal ? "تصویر تو" : `تصویر ${name}`);

    const video = document.createElement("video");
    video.autoplay = true;
    video.playsInline = true;
    video.setAttribute("playsinline", "");
    video.setAttribute("webkit-playsinline", "");
    if (isLocal) {
      video.muted = true;
      video.defaultMuted = true;
      video.setAttribute("muted", "");
    }

    const placeholder = document.createElement("div");
    placeholder.className = "tile-placeholder";
    const avatarEl = document.createElement("div");
    avatarEl.className = "tile-avatar";
    paintAvatar(avatarEl, name, avatar);
    const placeholderLabel = document.createElement("span");
    placeholderLabel.className = "placeholder-label";
    placeholderLabel.textContent = state.callMode === "voice" ? "تماس صوتی" : "دوربین خاموش است";
    placeholder.append(avatarEl, placeholderLabel);

    const status = document.createElement("div");
    status.className = "tile-status";
    status.innerHTML = `<span class="spinner tiny" aria-hidden="true"></span><span class="status-text"></span>`;
    const statusText = status.querySelector(".status-text");

    const hint = document.createElement("span");
    hint.className = "tile-expand-hint";
    hint.textContent = "برای برگشت دوباره بزن";

    const meta = document.createElement("div");
    meta.className = "tile-meta";
    const nameEl = document.createElement("span");
    nameEl.className = "tile-name";
    const miniAvatar = document.createElement("span");
    miniAvatar.className = "mini-avatar";
    paintMiniAvatar(miniAvatar, name, avatar);
    const nameText = document.createElement("span");
    nameText.className = "tile-name-text";
    nameText.textContent = name;
    nameEl.append(miniAvatar, nameText);
    if (isLocal) {
      const tag = document.createElement("span");
      tag.className = "self-tag";
      tag.textContent = "تو";
      nameEl.append(tag);
    }
    const badges = document.createElement("span");
    badges.className = "tile-badges";
    badges.innerHTML = `<span class="badge badge-mic" title="میکروفون خاموش" aria-label="میکروفون خاموش">${MIC_OFF_SMALL}</span>`;
    meta.append(nameEl, badges);

    tile.append(video, placeholder, status, meta, hint);

    for (const avatarTarget of [avatarEl, miniAvatar]) {
      avatarTarget.addEventListener("click", (event) => {
        event.stopPropagation();
        const url = avatarUrlFrom(avatarTarget);
        if (url) openPhotoViewer(url, name);
      });
    }

    tile.setAttribute("tabindex", "0");
    tile.addEventListener("click", () => {
      if (!isLocal && video.paused && video.srcObject) {
        const playing = video.play?.();
        if (playing && typeof playing.catch === "function") playing.catch(() => {});
      }
      toggleTileExpanded(tile);
    });
    tile.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      tile.click();
    });

    return { tile, video, statusText, avatarEl, miniAvatar };
  }

  // Remote voices go through Web Audio when it was unlocked by a tap. This
  // makes sound start on iPhone and Android without another tap. The muted
  // video element only shows the picture. If Web Audio is not running, the
  // video element plays the sound itself.
  function routeRemoteAudio(entry) {
    if (entry.audioRouted) return;
    entry.audioRouted = true;
    const ctx = sharedAudioCtx;
    if (ctx && ctx.state === "running") {
      try {
        const source = ctx.createMediaStreamSource(entry.remoteStream);
        source.connect(ctx.destination);
        entry.audioSource = source;
        entry.videoEl.muted = true;
        return;
      } catch (error) {
        console.warn("Routing remote audio through the audio mixer failed", error);
        entry.audioSource = null;
      }
    }
    entry.videoEl.muted = false;
  }

  function attachStreamToVideo(video, stream) {
    if (video.srcObject !== stream) video.srcObject = stream;
    const playing = video.play?.();
    if (playing && typeof playing.catch === "function") playing.catch(() => {});
  }

  function createLocalTile() {
    const { tile, video } = createTile("local", state.selfName, true, state.avatar);
    state.localTile = tile;
    state.localVideoEl = video;
    els.videoGrid.append(tile);
    attachStreamToVideo(video, state.localStream);
    applyLocalMediaUi();
    updateLayout();
  }

  function updateLayout() {
    const count = state.peers.size + (state.localTile ? 1 : 0);
    els.videoGrid.dataset.count = String(count);
    els.participantCount.textContent = `${toFa(count)} نفر`;
    const reconnecting = !els.reconnectBanner.hidden;
    els.waitingCard.hidden = !state.inCall || state.peers.size > 0 || reconnecting;
  }

  function resumeVideos() {
    resumeAudioContext();
    document.querySelectorAll(".tile video").forEach((video) => {
      if (video.srcObject && video.paused) {
        const playing = video.play?.();
        if (playing && typeof playing.catch === "function") playing.catch(() => {});
      }
    });
  }

  // ---------- Room chat ----------

  function updateChatBadge() {
    if (!els.chatBadge) return;
    els.chatBadge.hidden = state.chatUnread === 0;
    els.chatBadge.textContent = state.chatUnread > 9 ? "+۹" : toFa(state.chatUnread);
  }

  function scrollChatToBottom() {
    if (!els.chatMessages) return;
    els.chatMessages.scrollTop = els.chatMessages.scrollHeight;
  }

  function openChat() {
    if (!els.chatPanel || state.chatOpen) return;
    state.chatOpen = true;
    state.chatUnread = 0;
    updateChatBadge();
    els.chatPanel.hidden = false;
    els.chatScrim.hidden = false;
    els.chatBtn.setAttribute("aria-expanded", "true");
    scrollChatToBottom();
    if (window.matchMedia?.("(min-width: 721px)").matches) els.chatInput.focus();
  }

  function closeChat() {
    if (!els.chatPanel || !state.chatOpen) return;
    state.chatOpen = false;
    els.chatPanel.hidden = true;
    els.chatScrim.hidden = true;
    els.chatBtn.setAttribute("aria-expanded", "false");
  }

  function toggleChat() {
    if (state.chatOpen) closeChat();
    else openChat();
  }

  function resetChat() {
    state.chatOpen = false;
    state.chatUnread = 0;
    state.uploading = false;
    state.downloads.clear();
    if (!els.chatPanel) return;
    updateChatAttachUi();
    els.chatPanel.hidden = true;
    els.chatScrim.hidden = true;
    els.chatBtn.setAttribute("aria-expanded", "false");
    els.chatMessages.replaceChildren(els.chatEmpty);
    els.chatEmpty.hidden = false;
    els.chatInput.value = "";
    updateChatBadge();
  }

  function formatChatTime(ts) {
    const date = new Date(Number(ts));
    if (Number.isNaN(date.getTime())) return "";
    try {
      return date.toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit" });
    } catch {
      return "";
    }
  }

  function formatFileSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${toFa(n)} بایت`;
    if (n < 1024 * 1024) return `${toFa(Math.max(1, Math.round(n / 1024)))} کیلوبایت`;
    return `${toFa((n / (1024 * 1024)).toFixed(1))} مگابایت`;
  }

  function buildFileBubble(fileMeta) {
    const card = document.createElement("div");
    card.className = "chat-file";
    card.dataset.fileId = fileMeta.id;
    const icon = document.createElement("span");
    icon.className = "chat-file-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = FILE_ICON;
    const info = document.createElement("span");
    info.className = "chat-file-info";
    const name = document.createElement("span");
    name.className = "chat-file-name";
    name.dir = "auto";
    name.textContent = fileMeta.name;
    name.title = fileMeta.name;
    const size = document.createElement("span");
    size.className = "chat-file-size";
    size.textContent = formatFileSize(fileMeta.size);
    info.append(name, size);
    const get = document.createElement("button");
    get.className = "chat-file-get";
    get.type = "button";
    get.textContent = "دریافت";
    get.setAttribute("aria-label", `دریافت ${fileMeta.name}`);
    get.addEventListener("click", () => requestFileDownload(fileMeta));
    card.append(icon, info, get);
    return card;
  }

  function appendChatMessage(message, fromHistory = false) {
    if (!els.chatMessages || !message) return;
    const rawFile = message.file;
    const fileMeta =
      rawFile && typeof rawFile === "object" && typeof rawFile.id === "string" && FILE_ID_PATTERN.test(rawFile.id)
        ? {
            id: rawFile.id,
            name: String(rawFile.name || "file").slice(0, 100),
            mime: String(rawFile.mime || "application/octet-stream").slice(0, 80),
            size: Number(rawFile.size) || 0,
          }
        : null;
    const text = typeof message.text === "string" ? message.text.slice(0, MAX_CHAT_LENGTH) : "";
    if (!fileMeta && !text.trim()) return;
    const own = message.from === state.selfId;
    const nearBottom = els.chatMessages.scrollHeight - els.chatMessages.scrollTop - els.chatMessages.clientHeight < 80;
    const senderName = own ? "تو" : String(message.name || "مهمان").slice(0, MAX_NAME_LENGTH);

    const item = document.createElement("div");
    item.className = own ? "chat-msg own" : "chat-msg";

    const meta = document.createElement("div");
    meta.className = "chat-msg-meta";
    const nameEl = document.createElement("span");
    nameEl.className = "chat-msg-name";
    nameEl.textContent = senderName;
    const timeEl = document.createElement("time");
    timeEl.className = "chat-msg-time";
    timeEl.textContent = formatChatTime(message.ts);
    const avatar = own ? state.avatar : (isValidAvatar(message.avatar) ? message.avatar : "");
    if (avatar) {
      const avatarEl = document.createElement("span");
      avatarEl.className = "chat-avatar chat-avatar-btn";
      avatarEl.style.backgroundImage = `url("${avatar}")`;
      avatarEl.title = "دیدن عکس پروفایل";
      avatarEl.setAttribute("role", "button");
      avatarEl.setAttribute("tabindex", "0");
      avatarEl.setAttribute("aria-label", `دیدن عکس پروفایل ${senderName}`);
      avatarEl.addEventListener("click", () => openPhotoViewer(avatar, senderName));
      avatarEl.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        openPhotoViewer(avatar, senderName);
      });
      meta.append(avatarEl);
    }
    meta.append(nameEl, timeEl);

    let bubble;
    if (fileMeta) {
      bubble = buildFileBubble(fileMeta);
    } else {
      bubble = document.createElement("p");
      bubble.className = "chat-msg-text";
      bubble.dir = "auto";
      bubble.textContent = text;
    }

    item.append(meta, bubble);
    els.chatMessages.append(item);
    els.chatEmpty.hidden = true;

    if (fromHistory) return;

    if (state.chatOpen) {
      if (own || nearBottom) scrollChatToBottom();
    } else if (!own) {
      state.chatUnread += 1;
      updateChatBadge();
    }
  }

  function sendChatMessage() {
    if (!els.chatInput) return;
    const text = els.chatInput.value.replace(/\r\n?/g, "\n").trim().slice(0, MAX_CHAT_LENGTH);
    if (!text) {
      els.chatInput.focus();
      return;
    }
    if (!sendWs({ type: "chat", text })) {
      showToast("پیام فرستاده نشد. اتصال به سرور برقرار نیست.");
      return;
    }
    els.chatInput.value = "";
    els.chatInput.focus();
  }

  // ---------- Room files ----------

  function updateChatAttachUi() {
    if (!els.chatFileBtn) return;
    els.chatFileBtn.disabled = state.uploading;
    els.chatFileBtn.classList.toggle("is-busy", state.uploading);
    els.chatFileBtn.title = state.uploading ? "در حال فرستادن فایل…" : "فرستادن فایل (حداکثر ۲ مگابایت)";
  }

  function bytesToBase64(buffer, start, end) {
    const bytes = new Uint8Array(buffer, start, end - start);
    let binary = "";
    const step = 8192;
    for (let i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    }
    return btoa(binary);
  }

  async function sendChatFile(file) {
    if (!file) return;
    if (state.uploading) {
      showToast("یک فایل دیگر در حال فرستادن است…");
      return;
    }
    if (!file.size) {
      showToast("این فایل خالی است.");
      return;
    }
    if (file.size > MAX_FILE_SIZE) {
      showToast("حجم فایل بیشتر از ۲ مگابایت است.");
      return;
    }
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
      showToast("فایل فرستاده نشد. اتصال به سرور برقرار نیست.");
      return;
    }
    const id = makeId();
    if (!FILE_ID_PATTERN.test(id)) return;
    state.uploading = true;
    updateChatAttachUi();
    let failed = false;
    try {
      const buffer = await file.arrayBuffer();
      const total = Math.ceil(file.size / FILE_CHUNK_BYTES);
      if (!sendWs({ type: "file-start", id, fileName: file.name || "file", mime: file.type || "application/octet-stream", size: file.size })) {
        failed = true;
      }
      for (let i = 0; !failed && i < total; i += 1) {
        const start = i * FILE_CHUNK_BYTES;
        const end = Math.min(file.size, start + FILE_CHUNK_BYTES);
        const data = bytesToBase64(buffer, start, end);
        if (!sendWs({ type: "file-chunk", id, index: i, data })) {
          failed = true;
          break;
        }
        // Give the socket a moment to flush after a few chunks.
        if (i % 4 === 3) await new Promise((resolve) => setTimeout(resolve, 0));
      }
      if (failed) showToast("فرستادن فایل ممکن نشد. دوباره تلاش کن.");
    } catch {
      showToast("فرستادن فایل ممکن نشد. دوباره تلاش کن.");
    } finally {
      state.uploading = false;
      updateChatAttachUi();
    }
  }

  function handleFileData(message) {
    const id = typeof message.id === "string" ? message.id : "";
    const pending = state.downloads.get(id);
    if (!pending) return;
    const index = message.index;
    const total = message.total;
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      !Number.isInteger(total) ||
      total < 1 ||
      total > 600 ||
      typeof message.data !== "string"
    ) {
      return;
    }
    if (!pending.total) pending.total = total;
    pending.parts[index] = message.data;
    if (typeof message.name === "string") pending.name = message.name.slice(0, 100);
    if (typeof message.mime === "string") pending.mime = message.mime.slice(0, 80);
  }

  function finishFileDownload(id) {
    const pending = state.downloads.get(id);
    if (!pending) return;
    state.downloads.delete(id);
    try {
      if (!pending.total || pending.parts.length < pending.total) throw new Error("incomplete");
      const chunks = [];
      for (let i = 0; i < pending.total; i += 1) {
        const part = pending.parts[i];
        if (typeof part !== "string") throw new Error("incomplete");
        const binary = atob(part);
        const bytes = new Uint8Array(binary.length);
        for (let j = 0; j < binary.length; j += 1) bytes[j] = binary.charCodeAt(j);
        chunks.push(bytes);
      }
      const blob = new Blob(chunks, { type: pending.mime || "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = pending.name || "file";
      link.rel = "noopener";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      showToast("فایل دریافت شد ✅");
    } catch {
      showToast("دریافت فایل کامل نشد. دوباره تلاش کن.");
    }
  }

  function failFileDownload(id, code) {
    if (id) state.downloads.delete(id);
    if (code === "not-found") showToast("این فایل دیگر در دسترس نیست.");
    else if (code === "too-big") showToast("حجم فایل بیشتر از ۲ مگابایت است.");
    else if (code === "duplicate") showToast("فرستادن فایل ممکن نشد. دوباره تلاش کن.");
    else if (state.uploading) showToast("فرستادن فایل ممکن نشد. دوباره تلاش کن.");
    else showToast("دریافت فایل ممکن نشد.");
  }

  function requestFileDownload(fileMeta) {
    if (!fileMeta || !fileMeta.id) return;
    if (state.downloads.has(fileMeta.id)) {
      showToast("این فایل در حال دریافت است…");
      return;
    }
    if (!sendWs({ type: "file-get", id: fileMeta.id })) {
      showToast("دریافت فایل ممکن نشد. اتصال به سرور برقرار نیست.");
      return;
    }
    state.downloads.set(fileMeta.id, { name: fileMeta.name, mime: fileMeta.mime, total: 0, parts: [] });
    showToast("در حال دریافت فایل…");
  }

  // ---------- Events and boot ----------

  function bindEvents() {
    // Top bar
    els.authOpenBtn.addEventListener("click", () => openAuth("login"));
    els.logoutBtn.addEventListener("click", logout);

    // Profile photo
    els.userAvatar.addEventListener("click", openProfileModal);
    els.profileBtn.addEventListener("click", openProfileModal);
    els.avatarFile.addEventListener("change", handleAvatarFile);
    els.inviteAvatarBtn.addEventListener("click", () => els.avatarFile.click());
    els.profilePickBtn.addEventListener("click", () => els.avatarFile.click());
    els.profilePreviewBtn.addEventListener("click", () => els.avatarFile.click());
    els.nameInput.addEventListener("input", () => {
      if (!state.inCall) renderAvatarUi();
    });
    els.profileRemoveBtn.addEventListener("click", async () => {
      hideProfileError();
      await applyAvatar("");
      showToast("عکس پروفایل حذف شد");
    });
    els.promoCopyBtn.addEventListener("click", async () => {
      const ok = await copyText(BUSINESS_PHONE);
      showToast(ok ? "شماره تماس کپی شد" : "کپی نشد؛ شماره را دستی بردار");
    });

    // Lobby
    els.createBtn.addEventListener("click", () => openCreateModal("video"));
    els.createVoiceBtn.addEventListener("click", () => openCreateModal("voice"));
    els.myCreateBtn.addEventListener("click", () => openCreateModal("video"));
    els.createModeVideo.addEventListener("click", () => setCreateMode("video"));
    els.createModeVoice.addEventListener("click", () => setCreateMode("voice"));
    els.joinBtn.addEventListener("click", joinFromHomeInput);
    els.roomInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        joinFromHomeInput();
      }
    });
    els.joinForm.addEventListener("submit", (event) => {
      event.preventDefault();
      if (state.joining || state.inCall) return;
      if (els.joinForm.dataset.mode === "invite") {
        joinFromInviteForm(event);
        return;
      }
      joinFromHomeInput();
    });
    els.newRoomBtn.addEventListener("click", () => {
      if (state.joining || state.inCall) return;
      state.invitedRoom = "";
      replaceUrlRoom("");
      setLobbyMode("home");
      hideLobbyError();
      els.roomInput.value = "";
      els.roomPassInput.value = "";
      openCreateModal();
    });
    els.myRoomsList.addEventListener("click", handleRoomListClick);

    // Modals
    for (const closer of document.querySelectorAll("[data-close-modal]")) {
      closer.addEventListener("click", () => closeModal(document.getElementById(closer.dataset.closeModal)));
    }
    els.authClose.addEventListener("click", () => closeModal(els.authModal));
    els.createClose.addEventListener("click", () => closeModal(els.createModal));
    els.authTabLogin.addEventListener("click", () => setAuthMode("login"));
    els.authTabRegister.addEventListener("click", () => setAuthMode("register"));
    els.authSwitch.addEventListener("click", () => setAuthMode(state.authMode === "login" ? "register" : "login"));
    els.authForm.addEventListener("submit", submitAuth);
    els.createForm.addEventListener("submit", submitCreateRoom);

    for (const toggle of document.querySelectorAll("[data-toggle-password]")) {
      toggle.addEventListener("click", () => {
        const input = document.getElementById(toggle.dataset.togglePassword);
        if (!input) return;
        const show = input.type === "password";
        input.type = show ? "text" : "password";
        toggle.setAttribute("aria-label", show ? "پنهان کردن رمز" : "نمایش رمز");
        toggle.classList.toggle("is-on", show);
      });
    }

    // Call
    els.copyLinkBtn.addEventListener("click", copyInviteLink);
    els.waitingCopyBtn.addEventListener("click", copyInviteLink);
    els.callAdClose.addEventListener("click", () => hideAdBanner(true));
    els.micBtn.addEventListener("click", toggleMic);
    els.camBtn.addEventListener("click", () => {
      toggleCamera();
    });
    els.flipBtn.addEventListener("click", () => {
      switchCamera();
    });
    els.hangupBtn.addEventListener("click", () => leaveCall());

    els.chatBtn.addEventListener("click", toggleChat);
    els.chatCloseBtn.addEventListener("click", closeChat);
    els.chatScrim.addEventListener("click", closeChat);
    els.chatForm.addEventListener("submit", (event) => {
      event.preventDefault();
      sendChatMessage();
    });
    els.chatFileBtn.addEventListener("click", () => {
      if (!state.uploading) els.chatFile.click();
    });
    els.chatFile.addEventListener("change", (event) => {
      const file = event.target.files && event.target.files[0];
      event.target.value = "";
      if (file) sendChatFile(file);
    });

    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      if (state.chatOpen) {
        closeChat();
      } else if (collapseExpandedTiles()) {
        // Closed the full-screen tile.
      } else if (!els.photoModal.hidden) {
        closeModal(els.photoModal);
      } else if (!els.authModal.hidden) {
        closeModal(els.authModal);
      } else if (!els.createModal.hidden) {
        closeModal(els.createModal);
      } else if (!els.profileModal.hidden) {
        closeModal(els.profileModal);
      }
    });

    document.addEventListener("pointerdown", resumeVideos, { passive: true });
    navigator.mediaDevices?.addEventListener?.("devicechange", () => {
      if (state.inCall) refreshVideoDevices();
    });
  }

  function init() {
    cacheEls();
    state.token = loadToken();
    state.avatar = loadLocalAvatar();
    setLobbyMode("home");

    const savedName = loadSavedName();
    if (savedName) els.nameInput.value = savedName.slice(0, MAX_NAME_LENGTH);
    updateControls();
    updateAuthUi();

    const supportError = getSupportError();
    if (supportError) {
      showLobbyError(supportError);
      for (const button of [els.createBtn, els.joinBtn, els.inviteJoinBtn]) button.disabled = true;
    }

    const invited = roomFromUrl();
    if (invited) {
      state.invitedRoom = invited;
      setLobbyMode("invite", invited);
    }

    bindEvents();
    restoreSession();
    if (invited) focusInviteFields();
  }

  init();
})();
