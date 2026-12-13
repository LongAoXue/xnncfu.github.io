// functions/api/reco/delete.js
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

  const id = parseInt(body.id, 10);
  if (!Number.isInteger(id) || id <= 0) {
    return json({ ok: false, msg: 'id 不合法' }, 400);
  }

  // 只允许删已通过/已拒绝，待审的必须先走审核流程
  const res = await env.DB
    .prepare(
      `DELETE FROM recommendations
       WHERE id = ? AND status IN ('approved', 'rejected')`
    )
    .bind(id)
    .run();

  const changes = (res.meta && res.meta.changes) || 0;
  if (!changes) {
    return json({ ok: false, msg: '没找到这条，或状态不允许删除' }, 404);
  }

  return json({ ok: true, msg: '已彻底删除' });
}

export async function onRequest() {
  return json({ ok: false, msg: '只接受 POST' }, 405);
}
