// js/reco.js
const form      = document.getElementById('reco-form');
const listEl    = document.getElementById('reco-list');
const msgEl     = document.getElementById('reco-msg');
const submitBtn = document.getElementById('reco-submit');

function setMsg(text, type) {
  msgEl.textContent = text;
  msgEl.className = 'msg' + (type ? ' ' + type : '');
}

function fmtDate(s) {
  if (!s) return '';
  const d = new Date(s.replace(' ', 'T') + 'Z');   // D1 存的是 UTC
  if (isNaN(d.getTime())) return s;
  return d.toLocaleDateString('zh-CN');
}

function render(items) {
  listEl.innerHTML = '';
  if (!items.length) {
    const p = document.createElement('div');
    p.className = 'empty';
    p.textContent = '还没有推荐，来做第一个吧。';
    listEl.appendChild(p);
    return;
  }

  for (const it of items) {
    const card = document.createElement('div');
    card.className = 'card';

    const h = document.createElement('h3');
    h.textContent = it.title;
    card.appendChild(h);

    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = [it.author, it.category].filter(Boolean).join(' · ');
    card.appendChild(meta);

    const p = document.createElement('p');
    p.textContent = it.reason;
    card.appendChild(p);

    const foot = document.createElement('div');
    foot.className = 'foot';
    foot.textContent = (it.nickname || '匿名') + ' · ' + fmtDate(it.created_at);
    card.appendChild(foot);

    listEl.appendChild(card);
  }
}

async function loadList() {
  try {
    const res  = await fetch('/api/reco/list');
    const data = await res.json();
    if (!data.ok) throw new Error(data.msg || '加载失败');
    render(data.items || []);
  } catch (e) {
    listEl.innerHTML = '';
    const p = document.createElement('div');
    p.className = 'empty';
    p.textContent = '加载失败：' + e.message;
    listEl.appendChild(p);
  }
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();

  const payload = {
    title:    form.title.value.trim(),
    author:   form.author.value.trim(),
    category: form.category.value,
    reason:   form.reason.value.trim(),
    nickname: form.nickname.value.trim()
  };

  if (!payload.title)    return setMsg('书名不能为空', 'err');
  if (!payload.category) return setMsg('请选择分类', 'err');
  if (!payload.reason)   return setMsg('推荐理由不能为空', 'err');

  submitBtn.disabled = true;
  submitBtn.textContent = '提交中…';
  setMsg('');

  try {
    const res = await fetch('/api/reco/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();

    if (!data.ok) throw new Error(data.msg || '提交失败');

    setMsg('已提交，等待审核。通过后会出现在下方。', 'ok');
    form.reset();
  } catch (err) {
    setMsg(err.message, 'err');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = '提交推荐';
  }
});

loadList();

// 盲测-20261213-abc