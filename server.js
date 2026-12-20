// سرور برنامه «رفیق» روی Node.js (مناسب Fly.io)
// همان کارهای قبلی: حساب کاربری، اتاق‌ها، سیگنالینگ تماس، چت، ارسال فایل و پنل مدیریت.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto2 from "node:crypto";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { WebSocketServer } from "ws";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const PORT = Number(process.env.PORT) || 8080;
const ADMIN_PASSWORD = typeof process.env.ADMIN_PASSWORD === "string" ? process.env.ADMIN_PASSWORD : "";
const MAX_HTTP_BODY = 256 * 1024;
const HEARTBEAT_MS = 25 * 1000;

const ROOM_ID_PATTERN = /^[A-Z0-9]{4,24}$/;
const ROOM_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const ROOM_CODE_LENGTH = 6;
const MAX_PARTICIPANTS = 6;
const MAX_MESSAGE_LENGTH = 96 * 1024;
const MAX_CHAT_LENGTH = 500;
const MAX_CHAT_HISTORY = 50;
const MAX_AUTH_ATTEMPTS = 5;
const MAX_ADMIN_FAILS = 8;
const ADMIN_LOCK_MS = 60 * 1000;
const TURN_TTL_SECONDS = 86400;
const CLOSE_ROOM_FULL = 4001;
const CLOSE_BAD_PASSWORD = 4003;
const CLOSE_ROOM_GONE = 4004;
const PBKDF2_ITERATIONS = 10000;
const USER_SESSION_TTL = 30 * 24 * 60 * 60 * 1000;
const ADMIN_SESSION_TTL = 12 * 60 * 60 * 1000;
const USERNAME_PATTERN = /^[a-z0-9_.]{3,20}$/;
const MAX_ROOMS_PER_USER = 30;
const MAX_TITLE_LENGTH = 40;
const MIN_ROOM_PASSWORD = 4;
const MAX_ROOM_PASSWORD = 64;
const MAX_AVATAR_LENGTH = 48 * 1024;
const AVATAR_PATTERN = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const ADMIN_COOKIE = "hs_admin";
const MAX_FILE_SIZE = 2 * 1024 * 1024;
const FILE_CHUNK_BYTES = 48 * 1024;
const MAX_FILE_CHUNKS = Math.ceil(MAX_FILE_SIZE / FILE_CHUNK_BYTES);
const MAX_FILE_PART_LENGTH = 66 * 1024;
const MAX_ROOM_FILES = 12;
const MAX_FILE_NAME_LENGTH = 100;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

const encoder = new TextEncoder();

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
    body: JSON.stringify(data),
  };
}

function cleanName(value) {
  const text = typeof value === "string" ? value : "";
  const cleaned = Array.from(text)
    .filter((char) => char >= " " && char !== "\u007f")
    .slice(0, 24)
    .join("")
    .trim();
  return cleaned || "مهمان";
}

function cleanAvatar(value) {
  if (typeof value !== "string" || !value || value.length > MAX_AVATAR_LENGTH) return "";
  return AVATAR_PATTERN.test(value) ? value : "";
}

function cleanTitle(value, fallback = "اتاق بدون نام") {
  const text = typeof value === "string" ? value : "";
  const cleaned = Array.from(text)
    .filter((char) => char >= " " && char !== "\u007f")
    .slice(0, MAX_TITLE_LENGTH)
    .join("")
    .trim();
  return cleaned || fallback;
}

function cleanState(value) {
  return {
    cam: !(value && value.cam === false),
    mic: !(value && value.mic === false),
  };
}

function cleanChatText(value) {
  if (typeof value !== "string") return "";
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim()
    .slice(0, MAX_CHAT_LENGTH);
}

function cleanCallMode(value) {
  return value === "voice" ? "voice" : "video";
}

function cleanFileId(value) {
  return typeof value === "string" && ID_PATTERN.test(value) ? value : "";
}

function cleanFileName(value) {
  const text = typeof value === "string" ? value : "";
  const cleaned = text
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_FILE_NAME_LENGTH);
  return cleaned || "file";
}

function cleanMimeType(value) {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!text || text.length > 80 || !/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(text)) {
    return "application/octet-stream";
  }
  return text;
}

// ---------- Crypto helpers ----------

function bytesToBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(text) {
  const padded = String(text).replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function randomToken(byteLength = 24) {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

async function sha256Hex(text) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(String(text))));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a, b) {
  const left = String(a);
  const right = String(b);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return diff === 0;
}

async function derivePasswordHash(password, saltBytes) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: saltBytes, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    key,
    256,
  );
  return new Uint8Array(bits);
}

async function hashPassword(password, saltText = null) {
  const salt = saltText ? base64UrlToBytes(saltText) : crypto.getRandomValues(new Uint8Array(16));
  const hash = await derivePasswordHash(password, salt);
  return { salt: bytesToBase64Url(salt), hash: bytesToBase64Url(hash) };
}

async function verifyPassword(password, saltText, hashText) {
  try {
    const hash = await derivePasswordHash(password, base64UrlToBytes(saltText));
    return timingSafeEqual(bytesToBase64Url(hash), hashText);
  } catch {
    return false;
  }
}

function newRoomCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(ROOM_CODE_LENGTH));
  let code = "";
  for (const byte of bytes) code += ROOM_ALPHABET[byte % ROOM_ALPHABET.length];
  return code;
}


// ---------- Storage (SQLite on disk; the same get/put/list idea as before) ----------

function openDatabase() {
  const preferred = process.env.DATA_DIR || "/data";
  let dir = preferred;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
  } catch {
    dir = path.join(__dirname, "data");
    fs.mkdirSync(dir, { recursive: true });
    console.warn(`[هشدار] پوشه ${preferred} در دسترس نیست. داده‌ها در ${dir} ذخیره می‌شوند و با هر دپلوی پاک می‌شوند. یک Volume بسازید.`);
  }
  const file = path.join(dir, "refigh.sqlite");
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec("CREATE TABLE IF NOT EXISTS kv (ns TEXT NOT NULL, k TEXT NOT NULL, v TEXT NOT NULL, PRIMARY KEY (ns, k)) WITHOUT ROWID");
  console.log("Database:", file);
  return db;
}

const db = openDatabase();
const stmtGet = db.prepare("SELECT v FROM kv WHERE ns = ? AND k = ?");
const stmtPut = db.prepare("INSERT INTO kv (ns, k, v) VALUES (?, ?, ?) ON CONFLICT(ns, k) DO UPDATE SET v = excluded.v");
const stmtDel = db.prepare("DELETE FROM kv WHERE ns = ? AND k = ?");
const stmtList = db.prepare("SELECT k, v FROM kv WHERE ns = ? AND k >= ? AND k < ? ORDER BY k");
const stmtDelAll = db.prepare("DELETE FROM kv WHERE ns = ?");

function namespace(name) {
  return {
    async get(key) {
      const row = stmtGet.get(name, key);
      return row ? JSON.parse(row.v) : undefined;
    },
    async put(key, value) {
      stmtPut.run(name, key, JSON.stringify(value));
    },
    async delete(keys) {
      for (const key of [].concat(keys)) stmtDel.run(name, key);
    },
    async list({ prefix = "" } = {}) {
      const map = new Map();
      for (const row of stmtList.all(name, prefix, prefix + "\uffff")) map.set(row.k, JSON.parse(row.v));
      return map;
    },
    async deleteAll() {
      stmtDelAll.run(name);
    },
  };
}

function getCookie(request, name) {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return "";
}

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    avatar: cleanAvatar(user.avatar),
    createdAt: user.createdAt,
    blocked: Boolean(user.blocked),
    lastLoginAt: user.lastLoginAt || null,
  };
}

function publicRoom(room, includeOwner = true) {
  const data = {
    code: room.code,
    title: room.title,
    mode: cleanCallMode(room.mode),
    createdAt: room.createdAt,
    hasPassword: true,
  };
  if (includeOwner) {
    data.ownerId = room.ownerId;
    data.ownerName = room.ownerName;
  }
  return data;
}

// Drops empty entries and the port-53 alternates: browsers block port 53, so
// those URLs only make ICE gathering slower.
function cleanIceServers(servers) {
  const result = [];
  for (const server of Array.isArray(servers) ? servers : []) {
    if (!server || typeof server !== "object") continue;
    const urls = [].concat(server.urls || []).filter(
      (url) => typeof url === "string" && /^(stuns?|turns?):/i.test(url) && !/:53(?:\?|$)/.test(url),
    );
    if (!urls.length) continue;
    const entry = { urls: urls.length === 1 ? urls[0] : urls };
    if (typeof server.username === "string") entry.username = server.username;
    if (typeof server.credential === "string") entry.credential = server.credential;
    result.push(entry);
  }
  return result;
}


// STUN همیشه هست. اگر سرور TURN تنظیم شده باشد (با متغیرهای محیطی) به لیست اضافه می‌شود:
//  - ICE_SERVERS_JSON: کل لیست به صورت JSON
//  - TURN_URLS + TURN_USERNAME + TURN_CREDENTIAL: یک سرور TURN با نام کاربری ثابت
//  - TURN_URLS + TURN_SECRET: سرور coturn با رمز مشترک (use-auth-secret)
const DEFAULT_STUN = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];

function getIceServers() {
  const env = process.env;
  try {
    if (env.ICE_SERVERS_JSON) {
      const parsed = cleanIceServers(JSON.parse(env.ICE_SERVERS_JSON));
      if (parsed.length) {
        const hasTurn = parsed.some((s) => [].concat(s.urls).some((u) => /^turns?:/i.test(u)));
        return { iceServers: parsed, turn: hasTurn };
      }
    }
    const urls = String(env.TURN_URLS || "")
      .split(",")
      .map((u) => u.trim())
      .filter(Boolean);
    if (urls.length) {
      const server = { urls };
      if (env.TURN_SECRET) {
        const username = String(Math.floor(Date.now() / 1000) + TURN_TTL_SECONDS) + ":refigh";
        server.username = username;
        server.credential = crypto2.createHmac("sha1", env.TURN_SECRET).update(username).digest("base64");
      } else if (env.TURN_USERNAME && env.TURN_CREDENTIAL) {
        server.username = env.TURN_USERNAME;
        server.credential = env.TURN_CREDENTIAL;
      }
      const cleaned = cleanIceServers([server]);
      if (cleaned.length) return { iceServers: [...DEFAULT_STUN, ...cleaned], turn: true };
    }
  } catch (error) {
    console.error("ICE configuration error", error);
  }
  return { iceServers: DEFAULT_STUN, turn: false };
}


// ---------- Rooms ----------
// هر اتاق یک شیء در حافظه است. رمز اتاق (به صورت هش)، فایل‌ها در دیتابیس ذخیره می‌شوند.
// چت و آواتارها فقط تا وقتی اتاق فعال است در حافظه می‌مانند (مثل قبل).

function send(ws, message) {
  if (ws.readyState !== 1) return false;
  try {
    ws.send(typeof message === "string" ? message : JSON.stringify(message));
    return true;
  } catch {
    return false;
  }
}

function closeSocket(ws, code, reason) {
  try {
    ws.close(code, reason);
  } catch {
    // Already closed.
  }
}

class Room {
  constructor(code) {
    this.code = code;
    this.storage = namespace(`room:${code}`);
    this.sockets = new Set();
    this.chatHistory = [];
    this.uploads = new Map();
    this.avatars = new Map();
    this.authFails = 0;
    this.authBlockedUntil = 0;
  }

  async init(data) {
    const existing = await this.storage.get("meta");
    if (!existing) {
      await this.storage.put("meta", {
        code: data.code,
        title: cleanTitle(data.title),
        mode: cleanCallMode(data.mode),
        salt: data.salt,
        passHash: data.passHash,
        ownerId: typeof data.ownerId === "string" ? data.ownerId : "",
        ownerName: typeof data.ownerName === "string" ? data.ownerName : "",
        createdAt: Date.now(),
      });
    }
  }

  async wipe() {
    this.chatHistory = [];
    this.uploads.clear();
    this.avatars.clear();
    try {
      await this.storage.deleteAll();
    } catch {
      // Nothing stored yet.
    }
    for (const socket of [...this.sockets]) closeSocket(socket, CLOSE_ROOM_GONE, "room-deleted");
  }

  async accept(ws) {
    const meta = await this.storage.get("meta");
    this.sockets.add(ws);
    if (!meta) {
      ws.attachment = { stage: "reject" };
      send(ws, { type: "error", code: "room-not-found" });
      closeSocket(ws, CLOSE_ROOM_GONE, "room-not-found");
      return;
    }
    ws.attachment = { stage: "pending", fails: 0 };
    send(ws, { type: "auth-required", title: meta.title });
  }

  broadcast(message, except = null) {
    const payload = JSON.stringify(message);
    for (const socket of this.sockets) {
      if (socket === except) continue;
      const info = socket.attachment;
      if (!info || info.stage !== "peer") continue;
      send(socket, payload);
    }
  }

  roomAvatar(peerId) {
    return peerId ? cleanAvatar(this.avatars.get(peerId)) : "";
  }

  async handleAuth(ws, peer, data) {
    if (data.type !== "auth") return;
    const meta = await this.storage.get("meta");
    if (!meta) {
      send(ws, { type: "error", code: "room-not-found" });
      closeSocket(ws, CLOSE_ROOM_GONE, "room-not-found");
      return;
    }

    const now = Date.now();
    if (this.authBlockedUntil > now) {
      send(ws, { type: "error", code: "too-many-attempts" });
      closeSocket(ws, CLOSE_BAD_PASSWORD, "too-many-attempts");
      return;
    }

    const password = typeof data.password === "string" ? data.password.slice(0, 128) : "";
    const ok = password.length > 0 && (await verifyPassword(password, meta.salt, meta.passHash));
    if (!ok) {
      this.authFails += 1;
      if (this.authFails >= 30) {
        this.authFails = 0;
        this.authBlockedUntil = now + 2 * 60 * 1000;
      }
      peer.fails = (peer.fails || 0) + 1;
      const left = MAX_AUTH_ATTEMPTS - peer.fails;
      if (left <= 0) {
        send(ws, { type: "error", code: "too-many-attempts" });
        closeSocket(ws, CLOSE_BAD_PASSWORD, "bad-password");
      } else {
        send(ws, { type: "error", code: "bad-password", attemptsLeft: left });
      }
      return;
    }

    this.authFails = 0;

    // The part below has no awaits, so two people joining at the same moment
    // can never both take the last free seat.
    const rawCid = typeof data.cid === "string" ? data.cid : "";
    const cid = /^[A-Za-z0-9_-]{8,64}$/.test(rawCid) ? rawCid : null;
    const replaced = [];
    const active = [];
    for (const socket of this.sockets) {
      if (socket === ws) continue;
      const info = socket.attachment;
      if (!info || info.stage !== "peer") continue;
      if (cid && info.cid === cid) replaced.push(socket);
      else active.push(socket);
    }

    if (active.length >= MAX_PARTICIPANTS) {
      send(ws, { type: "error", code: "room-full" });
      closeSocket(ws, CLOSE_ROOM_FULL, "room-full");
      return;
    }

    const name = cleanName(data.name);
    const avatar = cleanAvatar(data.avatar);
    const member = {
      stage: "peer",
      id: crypto.randomUUID(),
      name,
      state: { cam: cleanCallMode(meta.mode) !== "voice", mic: true },
      cid,
    };
    ws.attachment = member;
    if (avatar) this.avatars.set(member.id, avatar);

    for (const socket of replaced) closeSocket(socket, 4002, "replaced");

    const peers = active
      .map((socket) => socket.attachment)
      .filter(Boolean)
      .map((info) => ({
        id: info.id,
        name: info.name,
        avatar: this.roomAvatar(info.id),
        state: cleanState(info.state),
      }));

    const delivered = send(ws, {
      type: "welcome",
      self: { id: member.id, name: member.name, avatar },
      peers,
      limit: MAX_PARTICIPANTS,
      chat: this.chatHistory,
      room: { code: meta.code, title: meta.title, mode: cleanCallMode(meta.mode) },
    });
    if (!delivered) return;

    this.broadcast(
      { type: "peer-joined", peer: { id: member.id, name: member.name, avatar, state: member.state } },
      ws,
    );
  }

  fileChunkKey(id, index) {
    return `fchunk:${id}:${String(index).padStart(3, "0")}`;
  }

  async pruneRoomFiles() {
    try {
      const metas = await this.storage.list({ prefix: "fmeta:" });
      if (metas.size <= MAX_ROOM_FILES) return;
      const sorted = [...metas.entries()].sort((a, b) => (a[1]?.ts || 0) - (b[1]?.ts || 0));
      const extra = sorted.slice(0, sorted.length - MAX_ROOM_FILES);
      for (const [key, meta] of extra) {
        if (meta && typeof meta.id === "string" && Number.isInteger(meta.chunks)) {
          const chunkKeys = [];
          for (let i = 0; i < meta.chunks; i += 1) chunkKeys.push(this.fileChunkKey(meta.id, i));
          await this.storage.delete(chunkKeys);
        }
        await this.storage.delete(key);
      }
    } catch (error) {
      console.warn("Pruning room files failed", error);
    }
  }

  pushChat(entry) {
    this.chatHistory.push(entry);
    if (this.chatHistory.length > MAX_CHAT_HISTORY) {
      this.chatHistory.splice(0, this.chatHistory.length - MAX_CHAT_HISTORY);
    }
  }

  async finishFileUpload(ws, peer, id) {
    const upload = this.uploads.get(id);
    if (!upload || upload.ws !== ws) return;
    this.uploads.delete(id);
    try {
      if (await this.storage.get(`fmeta:${id}`)) {
        send(ws, { type: "file-error", id, code: "duplicate" });
        return;
      }
      const now = Date.now();
      const meta = { id, name: upload.name, mime: upload.mime, size: upload.size, chunks: upload.total, ts: now };
      await this.storage.put(`fmeta:${id}`, meta);
      for (let i = 0; i < upload.parts.length; i += 1) {
        await this.storage.put(this.fileChunkKey(id, i), upload.parts[i]);
      }
      await this.pruneRoomFiles();
      const entry = {
        id: crypto.randomUUID(),
        from: peer.id,
        name: peer.name,
        avatar: this.roomAvatar(peer.id),
        text: "",
        file: { id, name: meta.name, mime: meta.mime, size: meta.size },
        ts: now,
      };
      this.pushChat(entry);
      this.broadcast({ type: "chat", message: entry });
    } catch (error) {
      console.error("Saving room file failed", error);
      send(ws, { type: "file-error", id, code: "server-error" });
    }
  }

  async onMessage(ws, message) {
    const peer = ws.attachment;
    if (!peer) return;
    if (typeof message !== "string" || message.length > MAX_MESSAGE_LENGTH) return;

    let data;
    try {
      data = JSON.parse(message);
    } catch {
      return;
    }
    if (!data || typeof data !== "object") return;

    if (peer.stage === "reject") {
      send(ws, { type: "error", code: "room-not-found" });
      closeSocket(ws, CLOSE_ROOM_GONE, "room-not-found");
      return;
    }
    if (peer.stage === "pending") {
      await this.handleAuth(ws, peer, data);
      return;
    }
    if (peer.stage !== "peer") return;

    if (data.type === "signal") {
      if (typeof data.to !== "string" || !data.data || typeof data.data !== "object") return;
      let target = null;
      for (const socket of this.sockets) {
        if (socket !== ws && socket.attachment?.id === data.to) {
          target = socket;
          break;
        }
      }
      if (target) send(target, { type: "signal", from: peer.id, data: data.data });
      return;
    }

    if (data.type === "state") {
      peer.state = cleanState(data.state);
      this.broadcast({ type: "peer-state", peerId: peer.id, state: peer.state });
      return;
    }

    if (data.type === "avatar") {
      const avatar = cleanAvatar(data.avatar);
      if (avatar) this.avatars.set(peer.id, avatar);
      else this.avatars.delete(peer.id);
      this.broadcast({ type: "peer-avatar", peerId: peer.id, avatar });
      return;
    }

    if (data.type === "chat") {
      const text = cleanChatText(data.text);
      if (!text) return;
      const entry = {
        id: crypto.randomUUID(),
        from: peer.id,
        name: peer.name,
        avatar: this.roomAvatar(peer.id),
        text,
        ts: Date.now(),
      };
      this.pushChat(entry);
      this.broadcast({ type: "chat", message: entry });
      return;
    }

    if (data.type === "file-start") {
      const id = cleanFileId(data.id);
      const size = Number(data.size);
      if (!id || this.uploads.has(id)) return;
      if (!Number.isInteger(size) || size <= 0 || size > MAX_FILE_SIZE) {
        send(ws, { type: "file-error", id, code: "too-big" });
        return;
      }
      const total = Math.ceil(size / FILE_CHUNK_BYTES);
      if (total < 1 || total > MAX_FILE_CHUNKS) return;
      this.uploads.set(id, {
        ws,
        total,
        parts: [],
        name: cleanFileName(data.fileName),
        mime: cleanMimeType(data.mime),
        size,
      });
      return;
    }

    if (data.type === "file-chunk") {
      const id = cleanFileId(data.id);
      const upload = id ? this.uploads.get(id) : null;
      if (!upload || upload.ws !== ws) return;
      const index = data.index;
      const part = data.data;
      const valid =
        Number.isInteger(index) &&
        index === upload.parts.length &&
        typeof part === "string" &&
        part.length > 0 &&
        part.length <= MAX_FILE_PART_LENGTH &&
        BASE64_PATTERN.test(part);
      if (!valid) {
        this.uploads.delete(id);
        send(ws, { type: "file-error", id, code: "bad-chunk" });
        return;
      }
      upload.parts.push(part);
      if (upload.parts.length >= upload.total) await this.finishFileUpload(ws, peer, id);
      return;
    }

    if (data.type === "file-get") {
      const id = cleanFileId(data.id);
      try {
        const meta = id ? await this.storage.get(`fmeta:${id}`) : null;
        if (!meta || !Number.isInteger(meta.chunks)) {
          send(ws, { type: "file-error", id: id || "", code: "not-found" });
          return;
        }
        for (let i = 0; i < meta.chunks; i += 1) {
          const part = await this.storage.get(this.fileChunkKey(id, i));
          if (typeof part !== "string") throw new Error("missing-chunk");
          send(ws, {
            type: "file-data",
            id,
            index: i,
            total: meta.chunks,
            name: meta.name,
            mime: meta.mime,
            size: meta.size,
            data: part,
          });
          // Let the socket drain so a large file does not fill the server's memory.
          while (ws.readyState === 1 && ws.bufferedAmount > 1024 * 1024) {
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
        }
        send(ws, { type: "file-done", id });
      } catch (error) {
        console.warn("Sending room file failed", error);
        send(ws, { type: "file-error", id: id || "", code: "server-error" });
      }
    }
  }

  onClose(ws) {
    const peer = ws.attachment;
    this.sockets.delete(ws);
    for (const [id, upload] of this.uploads) {
      if (upload.ws === ws) this.uploads.delete(id);
    }
    if (peer && peer.stage === "peer") {
      this.avatars.delete(peer.id);
      this.broadcast({ type: "peer-left", peerId: peer.id }, ws);
    }
  }
}

const rooms = new Map();

function getRoom(code) {
  let room = rooms.get(code);
  if (!room) {
    room = new Room(code);
    rooms.set(code, room);
  }
  return room;
}

function dropIdleRoom(code) {
  const room = rooms.get(code);
  if (room && room.sockets.size === 0) rooms.delete(code);
}

// ---------- Directory: users, sessions, room index, admin ----------

const dir = namespace("dir");
let adminFails = 0;
let adminBlockedUntil = 0;

async function wipeRoom(code) {
  try {
    const room = getRoom(code);
    await room.wipe();
    rooms.delete(code);
  } catch (error) {
    console.warn("Room wipe failed", error);
  }
  await namespace(`room:${code}`).deleteAll();
  await dir.delete(`room:${code}`);
}

async function readUserSession(request) {
  const header = request.headers.get("authorization") || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const key = `sess:${await sha256Hex(match[1].trim())}`;
  const session = await dir.get(key);
  if (!session) return null;
  if (session.exp < Date.now()) {
    await dir.delete(key);
    return null;
  }
  const user = await dir.get(`user:${session.userId}`);
  if (!user) return null;
  return { user, sessionKey: key };
}

async function isAdmin(request) {
  const token = getCookie(request, ADMIN_COOKIE);
  if (!token) return false;
  const key = `asess:${await sha256Hex(token)}`;
  const session = await dir.get(key);
  if (!session) return false;
  if (session.exp < Date.now()) {
    await dir.delete(key);
    return false;
  }
  return true;
}

async function dropUserSessions(userId) {
  const sessions = await dir.list({ prefix: "sess:" });
  for (const [key, session] of sessions) {
    if (session && session.userId === userId) await dir.delete(key);
  }
}

async function handleRegister(request) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return jsonResponse({ error: "bad_request" }, 400);
  const username = String(body.username || "").trim().toLowerCase();
  const password = typeof body.password === "string" ? body.password : "";
  if (!USERNAME_PATTERN.test(username)) return jsonResponse({ error: "invalid-username" }, 400);
  if (password.length < 4 || password.length > 72) return jsonResponse({ error: "invalid-password" }, 400);
  const displayName = cleanName(body.displayName || username);

  const existing = await dir.get(`uname:${username}`);
  if (existing) return jsonResponse({ error: "username-taken" }, 409);

  const id = crypto.randomUUID();
  const { salt, hash } = await hashPassword(password);
  const now = Date.now();
  const user = {
    id,
    username,
    displayName,
    avatar: cleanAvatar(body.avatar),
    salt,
    passHash: hash,
    createdAt: now,
    lastLoginAt: now,
    blocked: false,
  };
  // Checked again right before writing so two sign-ups for one name cannot both win.
  if (await dir.get(`uname:${username}`)) return jsonResponse({ error: "username-taken" }, 409);
  await dir.put(`user:${id}`, user);
  await dir.put(`uname:${username}`, id);

  const token = randomToken();
  await dir.put(`sess:${await sha256Hex(token)}`, { userId: id, exp: now + USER_SESSION_TTL });
  return jsonResponse({ token, user: publicUser(user) });
}

async function handleLogin(request) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return jsonResponse({ error: "bad_request" }, 400);
  const username = String(body.username || "").trim().toLowerCase();
  const password = typeof body.password === "string" ? body.password : "";
  const id = await dir.get(`uname:${username}`);
  const user = id ? await dir.get(`user:${id}`) : null;
  const ok = user ? await verifyPassword(password, user.salt, user.passHash) : false;
  if (!user || !ok) return jsonResponse({ error: "invalid-credentials" }, 401);
  if (user.blocked) return jsonResponse({ error: "blocked" }, 403);

  const now = Date.now();
  user.lastLoginAt = now;
  await dir.put(`user:${user.id}`, user);
  const token = randomToken();
  await dir.put(`sess:${await sha256Hex(token)}`, { userId: user.id, exp: now + USER_SESSION_TTL });
  return jsonResponse({ token, user: publicUser(user) });
}

async function handleLogout(request) {
  const header = request.headers.get("authorization") || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (match) await dir.delete(`sess:${await sha256Hex(match[1].trim())}`);
  return jsonResponse({ ok: true });
}

async function handleUpdateAvatar(user, request) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return jsonResponse({ error: "bad_request" }, 400);
  const raw = typeof body.avatar === "string" ? body.avatar : "";
  const avatar = raw ? cleanAvatar(raw) : "";
  if (raw && !avatar) return jsonResponse({ error: "invalid-avatar" }, 400);
  user.avatar = avatar;
  await dir.put(`user:${user.id}`, user);
  return jsonResponse({ user: publicUser(user) });
}

async function listRoomsOf(userId) {
  const all = await dir.list({ prefix: "room:" });
  const list = [];
  for (const room of all.values()) {
    if (room && room.ownerId === userId) list.push(room);
  }
  return list;
}

async function createRoom(user, request) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return jsonResponse({ error: "bad_request" }, 400);
  const password = typeof body.password === "string" ? body.password : "";
  if (password.length < MIN_ROOM_PASSWORD || password.length > MAX_ROOM_PASSWORD) {
    return jsonResponse({ error: "invalid-password" }, 400);
  }

  const owned = await listRoomsOf(user.id);
  if (owned.length >= MAX_ROOMS_PER_USER) return jsonResponse({ error: "too-many-rooms" }, 400);

  const mode = cleanCallMode(body.mode);
  let code = null;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const candidate = newRoomCode();
    if (!(await dir.get(`room:${candidate}`))) {
      code = candidate;
      break;
    }
  }
  if (!code) return jsonResponse({ error: "could-not-create" }, 500);

  const title = cleanTitle(body.title, `اتاق ${user.displayName}`);
  const { salt, hash } = await hashPassword(password);
  const room = {
    code,
    title,
    mode,
    ownerId: user.id,
    ownerName: user.displayName,
    createdAt: Date.now(),
  };

  try {
    await getRoom(code).init({ code, title, mode, salt, passHash: hash, ownerId: user.id, ownerName: user.displayName });
  } catch (error) {
    console.error("Room init failed", error);
    return jsonResponse({ error: "could-not-create" }, 500);
  }
  await dir.put(`room:${code}`, room);
  dropIdleRoom(code);
  return jsonResponse({ room: publicRoom(room) });
}

async function handleDeleteOwnRoom(user, code) {
  const room = await dir.get(`room:${code}`);
  if (!room) return jsonResponse({ error: "room-not-found" }, 404);
  if (room.ownerId !== user.id) return jsonResponse({ error: "forbidden" }, 403);
  await wipeRoom(code);
  return jsonResponse({ ok: true });
}

async function handleAdminData(request) {
  if (!(await isAdmin(request))) return jsonResponse({ error: "unauthorized" }, 401);
  const users = [];
  const roomCount = new Map();
  const roomList = [];
  const allRooms = await dir.list({ prefix: "room:" });
  for (const room of allRooms.values()) {
    if (!room) continue;
    roomList.push(publicRoom(room));
    roomCount.set(room.ownerId, (roomCount.get(room.ownerId) || 0) + 1);
  }
  roomList.sort((a, b) => b.createdAt - a.createdAt);
  const allUsers = await dir.list({ prefix: "user:" });
  for (const user of allUsers.values()) {
    if (!user) continue;
    users.push({ ...publicUser(user), roomCount: roomCount.get(user.id) || 0 });
  }
  users.sort((a, b) => b.createdAt - a.createdAt);
  return jsonResponse({
    stats: {
      users: users.length,
      blocked: users.filter((user) => user.blocked).length,
      rooms: roomList.length,
    },
    users,
    rooms: roomList,
  });
}

async function handleAdminLogin(request) {
  const now = Date.now();
  if (adminBlockedUntil > now) return jsonResponse({ error: "too-many-attempts" }, 429);
  if (!ADMIN_PASSWORD) return jsonResponse({ error: "admin-not-configured" }, 503);

  const body = await request.json().catch(() => null);
  const password = body && typeof body.password === "string" ? body.password : "";
  const ok = timingSafeEqual(await sha256Hex(password), await sha256Hex(ADMIN_PASSWORD));
  if (!ok) {
    adminFails += 1;
    if (adminFails >= MAX_ADMIN_FAILS) {
      adminFails = 0;
      adminBlockedUntil = now + ADMIN_LOCK_MS;
    }
    return jsonResponse({ error: "invalid-admin-password" }, 401);
  }

  adminFails = 0;
  const token = randomToken();
  await dir.put(`asess:${await sha256Hex(token)}`, { exp: now + ADMIN_SESSION_TTL });
  const secure = request.isHttps ? " Secure;" : "";
  return jsonResponse({ ok: true }, 200, {
    "set-cookie": `${ADMIN_COOKIE}=${token}; Path=/; HttpOnly;${secure} SameSite=Strict; Max-Age=${Math.floor(ADMIN_SESSION_TTL / 1000)}`,
  });
}

async function handleAdminLogout(request) {
  const token = getCookie(request, ADMIN_COOKIE);
  if (token) await dir.delete(`asess:${await sha256Hex(token)}`);
  return jsonResponse({ ok: true }, 200, {
    "set-cookie": `${ADMIN_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`,
  });
}

async function handleAdminUserUpdate(request, userId) {
  if (!(await isAdmin(request))) return jsonResponse({ error: "unauthorized" }, 401);
  const user = await dir.get(`user:${userId}`);
  if (!user) return jsonResponse({ error: "user-not-found" }, 404);
  const body = await request.json().catch(() => null);
  if (!body || typeof body.blocked !== "boolean") return jsonResponse({ error: "bad_request" }, 400);
  user.blocked = body.blocked;
  await dir.put(`user:${userId}`, user);
  if (user.blocked) await dropUserSessions(userId);
  return jsonResponse({ ok: true, user: publicUser(user) });
}

async function handleAdminUserDelete(request, userId) {
  if (!(await isAdmin(request))) return jsonResponse({ error: "unauthorized" }, 401);
  const user = await dir.get(`user:${userId}`);
  if (!user) return jsonResponse({ error: "user-not-found" }, 404);
  const owned = await listRoomsOf(userId);
  for (const room of owned) await wipeRoom(room.code);
  await dropUserSessions(userId);
  await dir.delete(`uname:${user.username}`);
  await dir.delete(`user:${userId}`);
  return jsonResponse({ ok: true });
}

async function handleAdminRoomDelete(request, code) {
  if (!(await isAdmin(request))) return jsonResponse({ error: "unauthorized" }, 401);
  const room = await dir.get(`room:${code}`);
  if (!room) return jsonResponse({ error: "room-not-found" }, 404);
  await wipeRoom(code);
  return jsonResponse({ ok: true });
}

async function handleApi(request) {
  const url = new URL(request.url, "http://localhost");
  const pathname = url.pathname;
  const method = request.method.toUpperCase();

  try {
    if (pathname === "/api/ice" && method === "GET") return jsonResponse(getIceServers());

    if (pathname === "/api/auth/register" && method === "POST") return await handleRegister(request);
    if (pathname === "/api/auth/login" && method === "POST") return await handleLogin(request);
    if (pathname === "/api/auth/logout" && method === "POST") return await handleLogout(request);
    if (pathname === "/api/auth/me" && method === "GET") {
      const auth = await readUserSession(request);
      if (!auth) return jsonResponse({ error: "unauthorized" }, 401);
      if (auth.user.blocked) return jsonResponse({ error: "blocked" }, 403);
      return jsonResponse({ user: publicUser(auth.user) });
    }

    if (pathname === "/api/auth/avatar" && method === "POST") {
      const auth = await readUserSession(request);
      if (!auth) return jsonResponse({ error: "unauthorized" }, 401);
      if (auth.user.blocked) return jsonResponse({ error: "blocked" }, 403);
      return await handleUpdateAvatar(auth.user, request);
    }

    if (pathname === "/api/rooms" && method === "POST") {
      const auth = await readUserSession(request);
      if (!auth) return jsonResponse({ error: "unauthorized" }, 401);
      if (auth.user.blocked) return jsonResponse({ error: "blocked" }, 403);
      return await createRoom(auth.user, request);
    }

    if (pathname === "/api/rooms/mine" && method === "GET") {
      const auth = await readUserSession(request);
      if (!auth) return jsonResponse({ error: "unauthorized" }, 401);
      if (auth.user.blocked) return jsonResponse({ error: "blocked" }, 403);
      const list = await listRoomsOf(auth.user.id);
      list.sort((a, b) => b.createdAt - a.createdAt);
      return jsonResponse({ rooms: list.map((room) => publicRoom(room, false)) });
    }

    const roomDelete = pathname.match(/^\/api\/rooms\/([A-Z0-9]{4,24})$/);
    if (roomDelete && method === "DELETE") {
      const auth = await readUserSession(request);
      if (!auth) return jsonResponse({ error: "unauthorized" }, 401);
      if (auth.user.blocked) return jsonResponse({ error: "blocked" }, 403);
      return await handleDeleteOwnRoom(auth.user, roomDelete[1]);
    }

    if (pathname === "/api/admin/login" && method === "POST") return await handleAdminLogin(request);
    if (pathname === "/api/admin/logout" && method === "POST") return await handleAdminLogout(request);
    if (pathname === "/api/admin/session" && method === "GET") {
      return jsonResponse({ admin: await isAdmin(request), configured: Boolean(ADMIN_PASSWORD) });
    }
    if (pathname === "/api/admin/data" && method === "GET") return await handleAdminData(request);

    const adminUserBlock = pathname.match(/^\/api\/admin\/users\/([A-Za-z0-9-]{8,64})\/block$/);
    if (adminUserBlock && method === "POST") return await handleAdminUserUpdate(request, adminUserBlock[1]);

    const adminUserDelete = pathname.match(/^\/api\/admin\/users\/([A-Za-z0-9-]{8,64})$/);
    if (adminUserDelete && method === "DELETE") return await handleAdminUserDelete(request, adminUserDelete[1]);

    const adminRoomDelete = pathname.match(/^\/api\/admin\/rooms\/([A-Z0-9]{4,24})$/);
    if (adminRoomDelete && method === "DELETE") return await handleAdminRoomDelete(request, adminRoomDelete[1]);

    return jsonResponse({ error: "not_found" }, 404);
  } catch (error) {
    console.error("API request failed", error);
    return jsonResponse({ error: "server-error" }, 500);
  }
}

// ---------- HTTP server (static files + API + WebSocket) ----------

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
};
const COMPRESSIBLE = new Set([".html", ".js", ".css", ".json", ".svg", ".txt"]);
const fileCache = new Map();

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
};

function resolveStaticFile(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  let rel = decoded.replace(/\/+$/, "");
  if (rel === "") rel = "/index.html";
  const candidates = [rel];
  if (!path.extname(rel)) candidates.push(`${rel}.html`, `${rel}/index.html`);
  for (const candidate of candidates) {
    const full = path.normalize(path.join(PUBLIC_DIR, candidate));
    if (full !== PUBLIC_DIR && !full.startsWith(PUBLIC_DIR + path.sep)) continue;
    try {
      const stat = fs.statSync(full);
      if (stat.isFile()) return { full, stat };
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

function serveStatic(req, res, pathname) {
  const method = req.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    res.writeHead(405, { allow: "GET, HEAD", ...SECURITY_HEADERS });
    res.end();
    return;
  }
  const found = resolveStaticFile(pathname);
  if (!found) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8", ...SECURITY_HEADERS });
    res.end("Not found");
    return;
  }

  const ext = path.extname(found.full).toLowerCase();
  const etag = `W/"${found.stat.size.toString(16)}-${Math.floor(found.stat.mtimeMs).toString(16)}"`;
  const headers = {
    "content-type": MIME[ext] || "application/octet-stream",
    "cache-control": "no-cache",
    etag,
    vary: "accept-encoding",
    ...SECURITY_HEADERS,
  };
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }

  let entry = fileCache.get(found.full);
  if (!entry || entry.etag !== etag) {
    const raw = fs.readFileSync(found.full);
    entry = { etag, raw, gzip: COMPRESSIBLE.has(ext) && raw.length > 1024 ? zlib.gzipSync(raw, { level: 9 }) : null };
    fileCache.set(found.full, entry);
  }

  let body = entry.raw;
  if (entry.gzip && /\bgzip\b/.test(String(req.headers["accept-encoding"] || ""))) {
    body = entry.gzip;
    headers["content-encoding"] = "gzip";
  }
  headers["content-length"] = body.length;
  res.writeHead(200, headers);
  res.end(method === "HEAD" ? undefined : body);
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_HTTP_BODY) {
        tooBig = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(tooBig ? null : Buffer.concat(chunks).toString("utf8")));
    req.on("error", () => resolve(null));
  });
}

function toRequest(req, rawBody) {
  const forwardedProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
  return {
    url: req.url || "/",
    method: req.method || "GET",
    isHttps: forwardedProto === "https" || Boolean(req.socket.encrypted),
    headers: { get: (name) => (req.headers[String(name).toLowerCase()] ?? null) },
    json: async () => {
      if (rawBody == null) throw new Error("no-body");
      return JSON.parse(rawBody);
    },
  };
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", "http://localhost");

    if (url.pathname === "/healthz") {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
      res.end("ok");
      return;
    }

    if (url.pathname.startsWith("/api/")) {
      const method = (req.method || "GET").toUpperCase();
      const rawBody = method === "GET" || method === "HEAD" ? "" : await readBody(req);
      const result = await handleApi(toRequest(req, rawBody));
      res.writeHead(result.status, { ...result.headers, ...SECURITY_HEADERS });
      res.end(result.body);
      return;
    }

    serveStatic(req, res, url.pathname);
  } catch (error) {
    console.error("Request failed", error);
    if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
    res.end("Server error");
  }
});

// ---------- WebSocket ----------

const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024, perMessageDeflate: false });

server.on("upgrade", (req, socket, head) => {
  const reject = (status, text) => {
    socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  };
  let match;
  try {
    const url = new URL(req.url || "/", "http://localhost");
    match = url.pathname.match(/^\/api\/rooms\/([^/]+)\/ws$/);
  } catch {
    return reject(400, "Bad Request");
  }
  if (!match) return reject(404, "Not Found");

  let roomId;
  try {
    roomId = decodeURIComponent(match[1]).toUpperCase();
  } catch {
    return reject(400, "Bad Request");
  }
  if (!ROOM_ID_PATTERN.test(roomId)) return reject(400, "Bad Request");

  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.isAlive = true;
    ws.attachment = null;
    ws.chain = Promise.resolve();
    ws.on("pong", () => {
      ws.isAlive = true;
    });
    const room = getRoom(roomId);
    ws.room = room;
    ws.chain = ws.chain.then(() => room.accept(ws)).catch((error) => console.error("Room accept failed", error));

    ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      const text = data.toString("utf8");
      // Messages of one socket are handled one after another, in the order they arrived.
      ws.chain = ws.chain.then(() => room.onMessage(ws, text)).catch((error) => console.error("Room message failed", error));
    });
    ws.on("close", () => {
      ws.chain = ws.chain.then(() => {
        room.onClose(ws);
        dropIdleRoom(room.code);
      });
    });
    ws.on("error", (error) => console.warn("WebSocket error", error?.message || error));
  });
});

// Ping every client regularly: keeps the connection open through Fly's proxy
// and removes people whose phone silently lost the network.
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    try {
      ws.ping();
    } catch {
      // Already closing.
    }
  }
}, HEARTBEAT_MS);

// Old sessions are removed once an hour so the database does not grow forever.
async function cleanupExpired() {
  try {
    const now = Date.now();
    for (const prefix of ["sess:", "asess:"]) {
      const all = await dir.list({ prefix });
      for (const [key, value] of all) {
        if (value && value.exp < now) await dir.delete(key);
      }
    }
  } catch (error) {
    console.warn("Cleanup failed", error);
  }
}
const cleanupTimer = setInterval(cleanupExpired, 60 * 60 * 1000);
cleanupExpired();

server.keepAliveTimeout = 65 * 1000;
server.listen(PORT, "0.0.0.0", () => {
  console.log(`Refigh is running on port ${PORT}`);
  if (!ADMIN_PASSWORD) console.warn("[هشدار] ADMIN_PASSWORD تنظیم نشده؛ پنل مدیریت کار نمی‌کند.");
  const ice = getIceServers();
  console.log(ice.turn ? "TURN: configured" : "TURN: not configured (STUN only)");
});

function shutdown() {
  clearInterval(heartbeat);
  clearInterval(cleanupTimer);
  server.close(() => {
    try {
      db.close();
    } catch {
      // Already closed.
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
