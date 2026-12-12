// functions/api/reco/pending.js
function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}

function checkAuth(request, env) {
  const token = env.ADMIN_TOKEN;
  if (!token) return false;
  const auth = request.headers.get('Authorization') || '';
  const given = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (given.length !== token.length) return false;
  // 常量时间比较，避免逐字符试探
  let diff = 0;
  for (let i = 0; i < token.length; i++) {
    diff |= token.charCodeAt(i) ^ given.charCodeAt(i);
  }
  return diff === 0;
}

export async function onRequestGet({ request, env }) {
  if (!checkAuth(request, env)) {
    return json({ ok: false, msg: '口令不对' }, 401);
  }

  const { results } = await env.DB
    .prepare(
      `SELECT id, title, author, category, reason, nickname, created_at
       FROM recommendations
       WHERE status = 'pending'
       ORDER BY created_at ASC`
    )
    .all();

  return json({ ok: true, items: results });
}

export async function onRequest() {
  return json({ ok: false, msg: '只接受 GET' }, 405);
}