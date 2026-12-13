// functions/api/reco/approved.js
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

  const url = new URL(request.url);
  let status = url.searchParams.get('status') || 'approved';
  if (status !== 'approved' && status !== 'rejected') status = 'approved';

  const { results } = await env.DB
    .prepare(
      `SELECT id, title, author, category, reason, nickname, created_at
       FROM recommendations
       WHERE status = ?
       ORDER BY created_at DESC
       LIMIT 200`
    )
    .bind(status)
    .all();

  return json({ ok: true, items: results });
}

export async function onRequest() {
  return json({ ok: false, msg: '只接受 GET' }, 405);
}
