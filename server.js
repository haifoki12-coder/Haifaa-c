"use strict";
const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const cron = require("node-cron");
const webpush = require("web-push");

const PORT = process.env.PORT || 3000;
const KEY = process.env.APP_KEY || "";
const TZ = process.env.TZ_NAME || "Asia/Baghdad";
const CC = process.env.COUNTRY_CODE || "964";
const HOUR = Math.min(23, Math.max(0, parseInt(process.env.ALERT_HOUR, 10) || 8));
const FILE = process.env.DATA_FILE || path.join(__dirname, "data", "state.json");
const { TWILIO_ACCOUNT_SID: SID, TWILIO_AUTH_TOKEN: TOKEN, TWILIO_WHATSAPP_FROM: FROM, TWILIO_CONTENT_SID: TEMPLATE } = process.env;

if (KEY.length < 6) { console.error("Set APP_KEY (at least 6 characters)."); process.exit(1); }
const tw = SID && TOKEN && FROM ? require("twilio")(SID, TOKEN) : null;
if (!tw) console.warn("Twilio keys not set: WhatsApp sending is OFF.");

// ---------- storage ----------
function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString("hex");
  return { salt, hash: crypto.scryptSync(String(pin), salt, 32).toString("hex") };
}
let db = { ver: 0, state: null, mgr: null };
try { db = Object.assign(db, JSON.parse(fs.readFileSync(FILE, "utf8"))); } catch (e) { /* first start */ }
if (!db.mgr) db.mgr = hashPin(process.env.MANAGER_PIN || "1234");
if (!db.vapid) db.vapid = webpush.generateVAPIDKeys();
db.subs = db.subs || [];
webpush.setVapidDetails(process.env.CONTACT_EMAIL ? "mailto:" + process.env.CONTACT_EMAIL : "mailto:admin@example.com", db.vapid.publicKey, db.vapid.privateKey);
function save() {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, FILE);
}
save();
function checkPin(pin) {
  const h = crypto.scryptSync(String(pin || ""), db.mgr.salt, 32);
  return crypto.timingSafeEqual(h, Buffer.from(db.mgr.hash, "hex"));
}
const sha = (x) => crypto.createHash("sha256").update(String(x)).digest();
const safeEq = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));

// ---------- helpers ----------
const digits = (x) => String(x || "").replace(/\D/g, "");
function intl(p) { let d = digits(p); if (d[0] === "0") d = CC + d.slice(1); return d; }
const SHORT = ["Phlebotomy", "Hematology", "Parasitology", "Microbiology", "Histopathology", "Biochem & Immuno", "General"];
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());
const left = (exp) => Math.round((Date.parse(exp + "T00:00:00Z") - Date.parse(today() + "T00:00:00Z")) / 864e5);

async function sendWA(to, text) {
  if (!tw) throw new Error("WhatsApp not configured");
  const p = { from: FROM, to: "whatsapp:+" + to };
  if (TEMPLATE) {
    p.contentSid = TEMPLATE;
    p.contentVariables = JSON.stringify({ 1: text.replace(/\s*\n+\s*/g, " | ").slice(0, 900) });
  } else p.body = text;
  return tw.messages.create(p);
}
function allowedNumbers() {
  const s = db.state || {}, set = new Set();
  (s.team || []).forEach((t) => t.phone && set.add(intl(t.phone)));
  ((s.wa && s.wa.nums) || []).forEach((n) => n && set.add(intl(n)));
  return set;
}
async function pushTo(match, payload) {
  const list = db.subs.filter(match), dead = new Set();
  let sent = 0;
  await Promise.all(list.map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, JSON.stringify(payload), { TTL: 86400, urgency: "high" });
      sent++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) dead.add(s.endpoint);
      else console.error("Push failed:", e.statusCode || e.message);
    }
  }));
  if (dead.size) { db.subs = db.subs.filter((s) => !dead.has(s.endpoint)); save(); }
  return sent;
}
function alertCounts(s) {
  const lim = (s.wa && s.wa.days) || 60, items = s.data || [];
  return { lim, e: items.filter((r) => left(r.exp) < 0).length, y: items.filter((r) => { const d = left(r.exp); return d >= 0 && d <= lim; }).length };
}
function alertText(s, test) {
  const lim = (s.wa && s.wa.days) || 60, items = s.data || [];
  const e = items.filter((r) => left(r.exp) < 0);
  const y = items.filter((r) => { const d = left(r.exp); return d >= 0 && d <= lim; });
  if (!e.length && !y.length) return test ? "LabStock TEST: no expired or expiring reagents." : "";
  let t = (test ? "LabStock TEST\n" : "") + "LabStock alert";
  if (e.length) t += "\n\nEXPIRED:\n" + e.map((r) => "- " + r.name + " (Lot " + r.lot + ", " + SHORT[r.dept] + ", exp " + r.exp + ")").join("\n");
  if (y.length) t += "\n\nEXPIRING within " + lim + " days:\n" + y.map((r) => "- " + r.name + " (" + SHORT[r.dept] + ", " + left(r.exp) + " days left, exp " + r.exp + ")").join("\n");
  return t;
}
async function runAlerts(test) {
  const s = db.state;
  if (!s) return { sent: 0, reason: "No data yet" };
  const text = alertText(s, test);
  if (!text) return { sent: 0, reason: "Nothing is expiring" };
  const c = alertCounts(s);
  const body = c.e || c.y ? (c.e ? c.e + " expired" : "") + (c.e && c.y ? ", " : "") + (c.y ? c.y + " expiring within " + c.lim + " days" : "") : "No expired or expiring reagents.";
  const pushed = await pushTo((x) => x.role === "manager", { title: test ? "LabStock test alert" : "⚠ LabStock expiry alert", body, url: "/" });
  let wa = 0;
  const nums = [...new Set(((s.wa && s.wa.nums) || []).filter(Boolean).map(intl))];
  if (tw && nums.length) {
    const r = await Promise.allSettled(nums.map((n) => sendWA(n, text)));
    r.forEach((x) => x.status === "rejected" && console.error("Alert failed:", x.reason && x.reason.message));
    wa = r.filter((x) => x.status === "fulfilled").length;
  }
  s.wa = s.wa || {};
  s.wa.log = [new Date().toLocaleString("en-GB", { timeZone: TZ }) + " → " + (test ? "Test alert" : "Daily expiry alert") + ": " + pushed + " notification(s), " + wa + " WhatsApp"].concat(s.wa.log || []).slice(0, 50);
  db.ver++; save();
  const sent = pushed + wa;
  return { sent, reason: sent ? "" : "Nobody received it. Turn on notifications on the manager's phone, or add Twilio keys." };
}

// ---------- app ----------
const app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "5mb" }));
app.use(express.static(path.join(__dirname, "public")));

const auth = (req, res, next) => (req.get("x-app-key") && safeEq(req.get("x-app-key"), KEY) ? next() : res.status(401).json({ error: "bad access code" }));
const tokens = new Set();
const mgr = (req, res, next) => (tokens.has((req.body || {}).token) ? next() : res.status(403).json({ error: "manager only" }));
const tries = new Map();
function limited(ip) {
  const now = Date.now(), e = tries.get(ip) || { n: 0, t: now };
  if (now - e.t > 6e5) { e.n = 0; e.t = now; }
  e.n++; tries.set(ip, e);
  return e.n > 10;
}
let sentThisHour = 0;
setInterval(() => { sentThisHour = 0; }, 36e5).unref();

app.get("/api/ping", (q, r) => r.json({ ok: true, whatsapp: !!tw, push: true }));
app.get("/api/state", auth, (q, r) => r.json({ ver: db.ver, state: db.state }));
app.put("/api/state", auth, (req, res) => {
  const { ver, state } = req.body || {};
  if (!state || typeof state !== "object" || !Array.isArray(state.data)) return res.status(400).json({ error: "bad state" });
  if (ver !== db.ver) return res.status(409).json({ ver: db.ver, state: db.state });
  db.ver++; db.state = state; save();
  res.json({ ver: db.ver });
});
app.post("/api/login-manager", auth, (req, res) => {
  if (limited(req.ip)) return res.status(429).json({ error: "too many tries" });
  if (!checkPin((req.body || {}).pin)) return res.status(401).json({ error: "wrong pin" });
  const t = crypto.randomBytes(24).toString("hex");
  tokens.add(t); setTimeout(() => tokens.delete(t), 12 * 36e5).unref();
  res.json({ token: t });
});
app.post("/api/manager-pin", auth, mgr, (req, res) => {
  const pin = String((req.body || {}).pin || "");
  if (!/^\d{4,8}$/.test(pin)) return res.status(400).json({ error: "PIN must be 4 to 8 digits" });
  db.mgr = hashPin(pin); save(); res.json({ ok: true });
});
let pushThisHour = 0;
setInterval(() => { pushThisHour = 0; }, 36e5).unref();
app.get("/api/push/key", auth, (q, r) => r.json({ key: db.vapid.publicKey }));
app.post("/api/push/subscribe", auth, (req, res) => {
  const { sub, role, name, dept, token } = req.body || {};
  if (!sub || typeof sub.endpoint !== "string" || !/^https:\/\//.test(sub.endpoint) || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return res.status(400).json({ error: "bad subscription" });
  const r = role === "manager" ? "manager" : "staff";
  if (r === "manager" && !tokens.has(token)) return res.status(403).json({ error: "manager only" });
  const rec = { endpoint: sub.endpoint, keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) }, role: r, name: String(name || "").slice(0, 80), dept: Number.isInteger(dept) ? dept : null };
  db.subs = db.subs.filter((x) => x.endpoint !== rec.endpoint).concat(rec).slice(-300);
  save(); res.json({ ok: true });
});
app.post("/api/notify", auth, async (req, res) => {
  const { to, title, body } = req.body || {};
  if (!to || typeof title !== "string" || typeof body !== "string" || title.length > 80 || body.length > 300) return res.status(400).json({ error: "bad request", sent: 0 });
  let m;
  if (to.manager) m = (s) => s.role === "manager";
  else if (to.all) m = (s) => s.role === "staff";
  else if (Number.isInteger(to.dept)) m = (s) => s.role === "staff" && s.dept === to.dept;
  else if (typeof to.name === "string") m = (s) => s.role === "staff" && s.name === to.name;
  else return res.status(400).json({ error: "bad target", sent: 0 });
  if (pushThisHour > 500) return res.status(429).json({ error: "hourly limit reached", sent: 0 });
  const sent = await pushTo(m, { title, body, url: "/" });
  pushThisHour += sent;
  res.json({ sent });
});
app.post("/api/send", auth, async (req, res) => {
  const { to, text } = req.body || {};
  if (!Array.isArray(to) || !to.length || to.length > 25 || typeof text !== "string" || !text || text.length > 1500) return res.status(400).json({ error: "bad request", sent: 0 });
  if (!tw) return res.status(503).json({ error: "WhatsApp not configured", sent: 0 });
  const ok = allowedNumbers(), list = [...new Set(to.map(intl))].filter((n) => ok.has(n));
  if (!list.length) return res.status(400).json({ error: "number is not in the team list", sent: 0 });
  if (sentThisHour + list.length > 200) return res.status(429).json({ error: "hourly limit reached", sent: 0 });
  sentThisHour += list.length;
  const r = await Promise.allSettled(list.map((n) => sendWA(n, text)));
  r.forEach((x) => x.status === "rejected" && console.error("Send failed:", x.reason && x.reason.message));
  res.json({ sent: r.filter((x) => x.status === "fulfilled").length, failed: r.filter((x) => x.status === "rejected").length });
});
app.post("/api/alerts/run", auth, mgr, async (req, res) => {
  try { res.json(await runAlerts(!!req.body.test)); } catch (e) { console.error(e); res.status(500).json({ sent: 0, reason: "Server error" }); }
});
app.use((err, req, res, next) => res.status(400).json({ error: "bad request" }));

cron.schedule("0 " + HOUR + " * * *", () => {
  const w = db.state && db.state.wa;
  if (w && w.on !== false) runAlerts(false).catch(console.error);
}, { timezone: TZ });

app.listen(PORT, () => console.log("LabStock running on port " + PORT + " | daily alert " + HOUR + ":00 " + TZ + " | WhatsApp " + (tw ? "ON" : "OFF")));
