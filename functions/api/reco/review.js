// functions/api/reco/review.js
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

export async function onRequestPost({ request, env }) {
  if (!checkAuth(request, env)) {
    return json({ ok: false, msg: '口令不对' }, 401);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, msg: '请求体不是合法 JSON' }, 400);
  }

  const id     = Number(body.id);
  const action = String(body.action || '');

  if (!Number.isInteger(id) || id <= 0) {
    return json({ ok: false, msg: 'id 不合法' }, 400);
  }
  if (action !== 'approve' && action !== 'reject') {
    return json({ ok: false, msg: 'action 只能是 approve 或 reject' }, 400);
  }

  const status = action === 'approve' ? 'approved' : 'rejected';

  // 只改 pending 的，已处理过的不会被二次覆盖
  const r = await env.DB
    .prepare(
      `UPDATE recommendations SET status = ?
       WHERE id = ? AND status = 'pending'`
    )
    .bind(status, id)
    .run();

  if (!r.meta || r.meta.changes === 0) {
    return json({ ok: false, msg: '没有这条待审记录' }, 404);
  }

  return json({ ok: true, msg: action === 'approve' ? '已通过' : '已拒绝' });
}

export async function onRequest() {
  return json({ ok: false, msg: '只接受 POST' }, 405);
}