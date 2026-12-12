// functions/api/reco/dbtest.js
export async function onRequest({ env }) {
  if (!env.DB) {
    return new Response(JSON.stringify({ ok: false, msg: '没有 DB 绑定' }), {
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const row = await env.DB
    .prepare('SELECT COUNT(*) AS n FROM recommendations')
    .first();

  return new Response(JSON.stringify({ ok: true, count: row.n }), {
    headers: { 'Content-Type': 'application/json' }
  });
}