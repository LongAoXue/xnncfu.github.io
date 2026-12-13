// functions/api/reco/submit.js
const CATEGORIES = ['小说', '技术', '历史', '其他'];

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

export async function onRequestPost({ request, env }) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, msg: '请求体不是合法 JSON' }, 400);
  }

  const title    = String(body.title    ?? '').trim();
  const author   = String(body.author   ?? '').trim();
  const category = String(body.category ?? '').trim();
  const reason   = String(body.reason   ?? '').trim();
  const nickname = String(body.nickname ?? '').trim() || '匿名';

  if (!title)  return json({ ok: false, msg: '书名不能为空' }, 400);
  if (!reason) return json({ ok: false, msg: '推荐理由不能为空' }, 400);
  if (!CATEGORIES.includes(category)) {
    return json({ ok: false, msg: '分类不合法' }, 400);
  }

  // 长度上限，防止有人塞几十万字
  if (title.length > 100)    return json({ ok: false, msg: '书名太长' }, 400);
  if (author.length > 50)    return json({ ok: false, msg: '作者名太长' }, 400);
  if (reason.length > 10000) return json({ ok: false, msg: '内容限 10000 字以内' }, 400);
  if (nickname.length > 30)  return json({ ok: false, msg: '昵称太长' }, 400);

  await env.DB
    .prepare(
      `INSERT INTO recommendations (title, author, category, reason, nickname, status)
       VALUES (?, ?, ?, ?, ?, 'pending')`
    )
    .bind(title, author, category, reason, nickname)
    .run();

  return json({ ok: true, msg: '已提交，等待审核' });
}

// 其他方法一律拒绝
export async function onRequest({ request }) {
  return json({ ok: false, msg: '只接受 POST' }, 405);
}