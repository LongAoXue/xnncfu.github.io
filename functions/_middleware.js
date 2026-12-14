// functions/_middleware.js
// 两层门禁：
//   第一层 Cloudflare Access（在面板里配，www 域名先要邮箱验证码）
//   第二层就是本文件的口令门：整站除 /gate.json 外全部要口令
// Access 验过的请求带了合法 JWT，这里验签通过就跳过口令；直连 *.pages.dev 的请求没有 JWT，仍要口令。
// 想只锁音乐站，把 PROTECT_ALL 改成 false，就退回“只保护 PROTECT/PROTECT_PREFIX”的模式
//
// 口令校验两种来源，优先级从高到低：
//   1. 环境变量 MUSIC_PASS（在 Cloudflare 面板设置，口令不出现在仓库里，最稳）
//   2. 仓库里的 gate.json（PBKDF2 加盐哈希，改口令用 tools/make-gate.mjs 重新生成）
//
// 通过后在浏览器留一个 HMAC 签名的 HttpOnly Cookie，默认 7 天免输。

const COOKIE = 'music_gate';
const MAX_AGE = 7 * 24 * 60 * 60;      // 7 天

// 整站锁：true 时全站都要口令；false 时只锁下面的清单
const PROTECT_ALL = true;
const PROTECT = ['/music', '/music.html', '/api/search', '/api/stream'];
// 前缀保护：本地歌的音频也走自己的域名，别让人拿去当免费 CDN
const PROTECT_PREFIX = ['/api/audio'];
// 永远放行：门禁自己读配置用的哈希文件（里面只有盐和哈希，没有口令）
const ALWAYS_OPEN = ['/gate.json'];

// 静态资源的后缀，未登录时给一段 401 文本而不是整页 HTML
const ASSET_RE = /\.(css|js|mjs|json|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|mp3|m4a|mp4|webm|txt|xml|webmanifest|map)$/i;

// 简单的失败限流：同一 IP 10 分钟内最多错 8 次（每个实例一份，够挡脚本小子）
const FAIL_LIMIT = 8;
const FAIL_WINDOW = 10 * 60 * 1000;
const fails = new Map();

// Cloudflare Access（邮箱验证码那一层）
// 通过 Access 后边缘会在请求头里带一个 RS256 签名的 JWT，这里拿 Cloudflare 的公钥验签：
// 验过了就直接放行，不再要求输口令；没验过（比如绕过 www 直连 *.pages.dev）就回到口令门。
// team / aud 都不是秘密，写在这里省一次配置文件读取
const ACCESS = {
  team: 'huoliuxing.cloudflareaccess.com',
  aud: 'ae9affcb29dd3a91822a10c6fdf5601e11d36dfd00e6b1a59c7220168930d395'
};
let jwksCache = { at: 0, keys: [] };

function norm(path) {
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}

function isProtected(pathname) {
  const p = norm(pathname);
  if (ALWAYS_OPEN.includes(p)) return false;
  if (PROTECT_ALL) return true;
  if (PROTECT.includes(p)) return true;
  return PROTECT_PREFIX.some((prefix) => p === prefix || p.startsWith(prefix + '/'));
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

// JWT 用的是 base64url（没有 padding，+ / 换成 - _）
function b64urlToBytes(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  return b64ToBytes(b64);
}

// Cloudflare Access 的公钥集合，10 分钟缓存一次
async function loadJwks() {
  if (jwksCache.keys.length && Date.now() - jwksCache.at < 10 * 60 * 1000) return jwksCache.keys;
  const res = await fetch(`https://${ACCESS.team}/cdn-cgi/access/certs`);
  if (!res.ok) return jwksCache.keys;
  const body = await res.json();
  const keys = Array.isArray(body.keys) ? body.keys : [];
  jwksCache = { at: Date.now(), keys };
  return keys;
}

// 验 Access 下发的 JWT：签名、aud、iss、exp 全过才算数
async function accessEmail(request) {
  const jwt = request.headers.get('Cf-Access-Jwt-Assertion') || '';
  if (!jwt) return '';
  const parts = jwt.split('.');
  if (parts.length !== 3) return '';
  try {
    const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
    if (header.alg !== 'RS256') return '';
    const keys = await loadJwks();
    const jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) return '';
    const key = await crypto.subtle.importKey(
      'jwk',
      { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const signed = new TextEncoder().encode(parts[0] + '.' + parts[1]);
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(parts[2]), signed);
    if (!ok) return '';
    const payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!auds.includes(ACCESS.aud)) return '';
    if (payload.iss !== `https://${ACCESS.team}`) return '';
    if (!payload.exp || Date.now() > payload.exp * 1000) return '';
    return String(payload.email || 'access-user');
  } catch (err) {
    return '';
  }
}

function bytesToHex(buf) {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// 定长比较，避免按字符提前返回泄露信息
function safeEqual(a, b) {
  const x = String(a);
  const y = String(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

async function hmacHex(secret, msg) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return bytesToHex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg)));
}

async function pbkdf2Hex(password, saltB64, iterations) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: b64ToBytes(saltB64), iterations, hash: 'SHA-256' },
    key,
    256
  );
  return bytesToHex(bits);
}

// 读门禁配置：环境变量优先，其次 gate.json
let gateCache = { at: 0, cfg: null };

async function loadGate(env, request) {
  if (env && env.MUSIC_PASS) {
    return { mode: 'env', verify: async (pwd) => safeEqual(pwd, env.MUSIC_PASS), secret: env.MUSIC_PASS };
  }
  if (gateCache.cfg && Date.now() - gateCache.at < 60 * 1000) return gateCache.cfg;

  const res = await fetch(new URL('/gate.json', request.url), { cf: { cacheTtl: 30 } });
  if (!res.ok) return null;
  const cfg = await res.json();
  const out = {
    mode: 'file',
    secret: 'gate:' + cfg.hash,
    verify: async (pwd) => safeEqual(await pbkdf2Hex(pwd, cfg.salt, cfg.iterations), cfg.hash)
  };
  gateCache = { at: Date.now(), cfg: out };
  return out;
}

function getCookie(request, name) {
  const raw = request.headers.get('Cookie') || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

function ipOf(request) {
  return request.headers.get('CF-Connecting-IP') || 'unknown';
}

function tooMany(ip) {
  const rec = fails.get(ip);
  if (!rec) return false;
  if (Date.now() > rec.resetAt) {
    fails.delete(ip);
    return false;
  }
  return rec.count >= FAIL_LIMIT;
}

function markFail(ip) {
  const now = Date.now();
  const rec = fails.get(ip);
  if (!rec || now > rec.resetAt) {
    fails.set(ip, { count: 1, resetAt: now + FAIL_WINDOW });
  } else {
    rec.count += 1;
  }
  if (fails.size > 2000) fails.clear();
}

async function isAuthed(request, gate) {
  const raw = getCookie(request, COOKIE);
  if (!raw) return false;
  const dot = raw.lastIndexOf('.');
  if (dot < 0) return false;
  const exp = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  if (!/^\d+$/.test(exp) || Number(exp) < Date.now()) return false;
  return safeEqual(await hmacHex(gate.secret, exp), sig);
}

function loginPage(message) {
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>私人空间 · 验证</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    padding: 24px;
    font-family: -apple-system, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
    color: #eef1ff;
    background:
      radial-gradient(circle at 22% 18%, rgba(245, 200, 76, 0.16), transparent 46%),
      radial-gradient(circle at 78% 82%, rgba(90, 120, 255, 0.16), transparent 48%),
      #02030a;
  }
  .card {
    width: 100%; max-width: 380px; padding: 30px 26px 26px;
    border-radius: 20px;
    border: 1px solid rgba(255, 255, 255, 0.08);
    background: linear-gradient(160deg, rgba(22, 26, 52, 0.92), rgba(6, 9, 22, 0.96));
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.7), inset 0 1px 0 rgba(255, 255, 255, 0.06);
  }
  .disc {
    width: 52px; height: 52px; margin-bottom: 16px; border-radius: 50%;
    display: flex; align-items: center; justify-content: center;
    font-size: 22px;
    background: radial-gradient(circle, #ffe08a, #f5c84c 62%, #b8871c);
    box-shadow: 0 0 22px rgba(245, 200, 76, 0.45);
  }
  h1 { margin: 0 0 6px; font-size: 18px; letter-spacing: 0.5px; }
  p.sub { margin: 0 0 20px; font-size: 12px; color: #98a0c0; line-height: 1.6; }
  input[type="password"] {
    width: 100%; padding: 12px 14px; font-size: 14px;
    color: #eef1ff; background: rgba(4, 7, 18, 0.85);
    border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 12px;
    letter-spacing: 1px;
  }
  input[type="password"]:focus {
    outline: none; border-color: rgba(245, 200, 76, 0.6);
    box-shadow: 0 0 0 3px rgba(245, 200, 76, 0.13);
  }
  button {
    width: 100%; margin-top: 12px; padding: 12px;
    font-size: 14px; font-weight: 600; color: #221a05; cursor: pointer;
    border: none; border-radius: 12px;
    background: linear-gradient(140deg, #ffe08a, #f5c84c 55%, #c99a2e);
    box-shadow: 0 10px 24px rgba(0, 0, 0, 0.5);
  }
  button:active { transform: scale(0.985); }
  .err {
    margin: 0 0 14px; padding: 9px 12px; border-radius: 10px;
    font-size: 12px; color: #ffd7d7;
    background: rgba(255, 90, 90, 0.12);
    border: 1px solid rgba(255, 90, 90, 0.3);
  }
  .foot { margin: 18px 0 0; font-size: 10.5px; color: #6e7694; line-height: 1.7; }
</style>
</head>
<body>
  <form class="card" method="POST">
    <div class="disc">♪</div>
    <h1>私人空间</h1>
    <p class="sub">这个站点只对自己开放，请输入通行口令。</p>
    ${message ? `<div class="err">${message}</div>` : ''}
    <input type="password" name="pwd" placeholder="通行口令" autocomplete="current-password" autofocus>
    <button type="submit">进入</button>
    <p class="foot">验证通过后这台设备 7 天内免输；换设备或清了浏览器数据要重新输入。</p>  </form>
</body>
</html>`;
  return new Response(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=UTF-8', 'Cache-Control': 'no-store' }
  });
}

function unauthApi() {
  return new Response(JSON.stringify({ ok: false, error: '未通过验证：这台设备还没解锁这个站点' }), {
    status: 401,
    headers: { 'Content-Type': 'application/json; charset=UTF-8', 'Cache-Control': 'no-store' }
  });
}

// 图片/样式/脚本这类请求别回整页 HTML，否则控制台和播放器都看不懂
function unauthAsset() {
  return new Response('401 未通过验证', {
    status: 401,
    headers: { 'Content-Type': 'text/plain; charset=UTF-8', 'Cache-Control': 'no-store' }
  });
}

export async function onRequest(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);

  if (!isProtected(url.pathname)) return next();

  const gate = await loadGate(env, request);
  if (!gate) {
    return new Response('门禁没配置好：仓库里缺 gate.json，也没有设置 MUSIC_PASS。', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=UTF-8' }
    });
  }

  const isApi = url.pathname.startsWith('/api/');
  const ip = ipOf(request);

  // 退出
  if (url.searchParams.get('logout') === '1') {
    const back = url.pathname === '/' ? '/music' : norm(url.pathname);
    return new Response(null, {
      status: 303,
      headers: {
        Location: back,
        'Set-Cookie': COOKIE + '=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax'
      }
    });
  }

  // 提交口令
  if (request.method === 'POST' && !isApi) {
    if (tooMany(ip)) {
      return loginPage('试错次数太多，请 10 分钟后再来。');
    }
    try {
      let pwd = '';
      try {
        const form = await request.formData();
        pwd = String(form.get('pwd') || '');
      } catch (e) {
        pwd = '';
      }
      const ok = pwd && (await gate.verify(pwd));
      if (!ok) {
        markFail(ip);
        return loginPage('口令不对，再试一次。');
      }
      const exp = String(Date.now() + MAX_AGE * 1000);
      const sig = await hmacHex(gate.secret, exp);
      // 登录后去哪：原来是站内其他页面就回原页，否则回首页
      const to = url.pathname === '/' ? '/' : norm(url.pathname);
      return new Response(null, {
        status: 303,
        headers: {
          Location: to,
          'Set-Cookie':
            COOKIE + '=' + exp + '.' + sig + '; Path=/; Max-Age=' + MAX_AGE + '; HttpOnly; Secure; SameSite=Lax'
        }
      });
    } catch (err) {
      // 校验环节出异常时别抛 1101 白屏，给出可读信息（不含敏感数据）
      return new Response('口令校验出错：' + String((err && err.message) || err), {
        status: 500,
        headers: { 'Content-Type': 'text/plain; charset=UTF-8', 'Cache-Control': 'no-store' }
      });
    }
  }

  if (await isAuthed(request, gate)) return next();

  // 通过 Cloudflare Access 邮箱验证的请求直接放行，不再要口令（只验一次）
  if (await accessEmail(request)) return next();

  if (isApi) return unauthApi();
  if (ASSET_RE.test(url.pathname)) return unauthAsset();
  return loginPage('');
}
