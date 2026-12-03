// 注册登录认证：零依赖，Node 内置 crypto。
// 口令哈希：scrypt（N=16384, r=8, p=1, 64 字节输出），存 `scrypt$N$r$p$saltHex$hashHex`。
// 会话：HttpOnly Cookie `ls_session` = base64url(JSON).base64url(HMAC-SHA256)，
// 载荷 { uid, u, exp }，30 天过期，密钥走环境变量 SESSION_SECRET。
// 用户表 users：首次注册/登录时自动建（CREATE TABLE IF NOT EXISTS）。

const crypto = require("crypto");
const { tursoPipeline, tursoErr } = require("./turso");

const COOKIE_NAME = "ls_session";
const SESSION_MAX_AGE = 2592000; // 30 天（秒）

const USERS_TABLE =
  "CREATE TABLE IF NOT EXISTS users (" +
  "id INTEGER PRIMARY KEY AUTOINCREMENT, " +
  "username TEXT NOT NULL UNIQUE, " +
  "password_hash TEXT NOT NULL, " +
  "created_at INTEGER NOT NULL DEFAULT 0)";

async function ensureUsersTable() {
  const results = await tursoPipeline([{ type: "execute", stmt: { sql: USERS_TABLE, args: [] } }]);
  const err = tursoErr(results, 0);
  if (err) throw new Error("建用户表失败：" + err);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return ["scrypt", 16384, 8, 1, salt.toString("hex"), hash.toString("hex")].join("$");
}

function verifyPassword(password, stored) {
  try {
    const parts = String(stored || "").split("$");
    if (parts.length !== 6 || parts[0] !== "scrypt") return false;
    const [, N, r, p, saltHex, hashHex] = parts;
    const salt = Buffer.from(saltHex, "hex");
    const expect = Buffer.from(hashHex, "hex");
    const got = crypto.scryptSync(password, salt, expect.length, {
      N: Number(N), r: Number(r), p: Number(p),
    });
    if (got.length !== expect.length) return false;
    return crypto.timingSafeEqual(got, expect);
  } catch {
    return false;
  }
}

function b64urlEncode(buf) {
  return Buffer.from(buf).toString("base64url");
}

function b64urlDecode(s) {
  return Buffer.from(String(s || ""), "base64url");
}

function sessionSecret() {
  return process.env.SESSION_SECRET || "";
}

function signSession(user) {
  const payload = { uid: user.id, u: user.username, exp: Math.floor(Date.now() / 1000) + SESSION_MAX_AGE };
  const body = b64urlEncode(JSON.stringify(payload));
  const sig = crypto.createHmac("sha256", sessionSecret()).update(body).digest();
  return body + "." + b64urlEncode(sig);
}

function verifySession(value) {
  try {
    if (!value || !sessionSecret()) return null;
    const [body, sig] = String(value).split(".");
    if (!body || !sig) return null;
    const expect = crypto.createHmac("sha256", sessionSecret()).update(body).digest();
    const got = b64urlDecode(sig);
    if (got.length !== expect.length || !crypto.timingSafeEqual(got, expect)) return null;
    const payload = JSON.parse(b64urlDecode(body).toString("utf8"));
    if (!payload || !payload.uid || !payload.u) return null;
    if (payload.exp * 1000 < Date.now()) return null;
    return { id: payload.uid, username: payload.u };
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const header = req.headers?.cookie || "";
  const out = {};
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// 读会话用户；未登录返回 null（调用方回 401）。
function authUser(req) {
  const cookies = req.cookies || parseCookies(req);
  return verifySession(cookies[COOKIE_NAME]);
}

function sessionCookieHeader(value, maxAge) {
  // Secure：Vercel 全站 HTTPS；localhost 也是安全上下文，浏览器同样接受。
  return (
    COOKIE_NAME + "=" + value +
    "; HttpOnly; Path=/; Max-Age=" + maxAge +
    "; SameSite=Lax; Secure"
  );
}

function setSessionCookie(res, user) {
  res.setHeader("Set-Cookie", sessionCookieHeader(signSession(user), SESSION_MAX_AGE));
}

function clearSessionCookie(res) {
  res.setHeader("Set-Cookie", sessionCookieHeader("", 0));
}

function validUsername(name) {
  return /^[A-Za-z0-9_]{3,20}$/.test(String(name || ""));
}

module.exports = {
  COOKIE_NAME,
  SESSION_MAX_AGE,
  ensureUsersTable,
  hashPassword,
  verifyPassword,
  signSession,
  verifySession,
  parseCookies,
  authUser,
  setSessionCookie,
  clearSessionCookie,
  validUsername,
};
