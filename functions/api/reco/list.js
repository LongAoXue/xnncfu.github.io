// functions/api/reco/list.js
function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=60'
    }
  });
}

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  let limit = parseInt(url.searchParams.get('limit') || '100', 10);
  if (!Number.isFinite(limit) || limit < 1) limit = 100;
  if (limit > 200) limit = 200;

  const { results } = await env.DB
    .prepare(
      `SELECT id, title, author, category, reason, nickname, created_at
       FROM recommendations
       WHERE status = 'approved'
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .bind(limit)
    .all();

  return json({ ok: true, items: results });
}

export async function onRequest() {
  return json({ ok: false, msg: '只接受 GET' }, 405);
}