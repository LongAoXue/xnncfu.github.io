// 在 Node 里离线验证 functions/_middleware.js 的门禁行为（不进 Cloudflare 也能测）
// 用法：node tools/test-gate.mjs "<口令>"
import fs from 'node:fs';
import path from 'node:path';

const pass = process.argv[2];
if (!pass) {
  console.error('用法：node tools/test-gate.mjs "<口令>"');
  process.exit(1);
}

const gateJson = fs.readFileSync(path.resolve('gate.json'), 'utf8');

// 拦掉 middleware 里读 /gate.json 的 fetch
const realFetch = globalThis.fetch;
globalThis.fetch = async (input) => {
  const u = typeof input === 'string' ? input : input.url || String(input);
  if (u.includes('/gate.json')) {
    return new Response(gateJson, { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return realFetch(input);
};

const src = fs.readFileSync(path.resolve('functions/_middleware.js'), 'utf8');
const mod = await import('data:text/javascript;base64,' + Buffer.from(src, 'utf8').toString('base64'));
const onRequest = mod.onRequest;

const NEXT = Symbol('next');
function ctx(method, pathname, opts = {}) {
  const headers = new Headers(opts.headers || {});
  return {
    request: new Request('https://www.myxnncfu.ccwu.cc' + pathname, {
      method,
      headers,
      body: opts.body
    }),
    env: opts.env || {},
    next: async () => new Response(NEXT.description || 'NEXT', { status: 200, headers: { 'x-next': '1' } })
  };
}

let passCount = 0;
let failCount = 0;
function check(name, cond, extra = '') {
  if (cond) {
    passCount++;
    console.log('  ✓ ' + name);
  } else {
    failCount++;
    console.log('  ✗ ' + name + (extra ? '  → ' + extra : ''));
  }
}

function formBody(pwd) {
  const fd = new FormData();
  fd.set('pwd', pwd);
  return fd;
}

console.log('\n[1] 未登录访问 /music');
let r = await onRequest(ctx('GET', '/music'));
let html = await r.text();
check('返回 200 登录页', r.status === 200 && html.includes('私人空间'));
check('页面不泄露口令', !html.includes(pass));
check('带 noindex', html.includes('noindex'));

console.log('\n[2] 口令错误');
r = await onRequest(ctx('POST', '/music', { body: formBody('wrong-pass-123') }));
html = await r.text();
check('仍停在登录页', r.status === 200 && html.includes('口令不对'));
check('没有下发 Cookie', !r.headers.get('Set-Cookie'));

console.log('\n[3] 口令正确');
r = await onRequest(ctx('POST', '/music', { body: formBody(pass) }));
const setCookie = r.headers.get('Set-Cookie') || '';
check('303 跳转回 /music', r.status === 303 && r.headers.get('Location') === '/music', r.status + ' ' + r.headers.get('Location'));
check('下发了 music_gate', setCookie.startsWith('music_gate='));
check('Cookie 是 HttpOnly + Secure + 7 天', /HttpOnly/.test(setCookie) && /Secure/.test(setCookie) && /Max-Age=604800/.test(setCookie));
const cookie = setCookie.split(';')[0];

console.log('\n[4] 带 Cookie 访问');
r = await onRequest(ctx('GET', '/music', { headers: { Cookie: cookie } }));
check('放行到 next()', r.headers.get('x-next') === '1');
r = await onRequest(ctx('GET', '/api/stream', { headers: { Cookie: cookie } }));
check('/api/stream 放行', r.headers.get('x-next') === '1');

console.log('\n[5] 接口未登录');
r = await onRequest(ctx('GET', '/api/stream'));
let json = await r.json();
check('返回 401 JSON', r.status === 401 && json.ok === false, r.status);
r = await onRequest(ctx('GET', '/api/search'));
check('/api/search 也拦', r.status === 401);

console.log('\n[6] Cookie 被篡改 / 过期');
const [exp, sig] = cookie.split('music_gate=')[1].split('.');
r = await onRequest(ctx('GET', '/music', { headers: { Cookie: 'music_gate=' + exp + '.' + sig.slice(0, -2) + 'fa' } }));
check('签名不对 → 回到登录页', r.status === 200 && (await r.text()).includes('私人空间'));
r = await onRequest(ctx('GET', '/music', { headers: { Cookie: 'music_gate=' + (Number(exp) - 8 * 86400000) + '.' + sig } }));
check('过期 → 回到登录页', r.status === 200 && (await r.text()).includes('私人空间'));

console.log('\n[7] 整站都要口令');
for (const p of ['/', '/index.html', '/posts', '/api/reco/list']) {
  r = await onRequest(ctx('GET', p));
  const isApi = p.startsWith('/api/');
  check(p + (isApi ? ' 返回 401' : ' 返回登录页'), isApi ? r.status === 401 : (await r.text()).includes('私人空间'));
}
r = await onRequest(ctx('GET', '/css/player.css'));
check('静态资源未登录给 401 文本', r.status === 401 && (await r.text()).includes('401'));
r = await onRequest(ctx('GET', '/gate.json'));
check('gate.json 始终放行（门禁自己要读）', r.headers.get('x-next') === '1');
r = await onRequest(ctx('GET', '/css/player.css', { headers: { Cookie: cookie } }));
check('登录后静态资源放行', r.headers.get('x-next') === '1');

console.log('\n[8] 退出登录');
r = await onRequest(ctx('GET', '/music?logout=1', { headers: { Cookie: cookie } }));
check('303 且清空 Cookie', r.status === 303 && /Max-Age=0/.test(r.headers.get('Set-Cookie') || ''));

console.log('\n[9] 连续试错限流');
fails: for (let i = 0; i < 9; i++) {
  r = await onRequest(ctx('POST', '/music', {
    body: formBody('bad-' + i),
    headers: { 'CF-Connecting-IP': '203.0.113.9' }
  }));
  if (i === 8) {
    const t = await r.text();
    check('第 9 次被限流', t.includes('次数太多'), r.status);
    break fails;
  }
}

console.log('\n[10] 伪造的 Access JWT 不被信任');
r = await onRequest(ctx('GET', '/music', { headers: { 'Cf-Access-Jwt-Assertion': 'eyJhbGciOiJSUzI1NiIsImtpZCI6ImZha2UifQ.eyJhdWQiOiJ4IiwiZXhwIjo5OTk5OTk5OTk5fQ.c2ln' } }));
check('假 JWT → 仍回登录页', r.status === 200 && (await r.text()).includes('私人空间'));

console.log('\n[11] 环境变量优先级（MUSIC_PASS）');
r = await onRequest(ctx('POST', '/music', { body: formBody('env-pass-xyz'), env: { MUSIC_PASS: 'env-pass-xyz' } }));
check('环境变量里的口令可登录', r.status === 303);
r = await onRequest(ctx('POST', '/music', { body: formBody(pass), env: { MUSIC_PASS: 'env-pass-xyz' } }));
check('设了环境变量后 gate.json 的口令失效', r.status === 200);

console.log(`\n结果：${passCount} 通过 / ${failCount} 失败\n`);
process.exit(failCount ? 1 : 0);
