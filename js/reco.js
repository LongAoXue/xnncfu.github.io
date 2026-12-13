// js/reco.js
const form      = document.getElementById('reco-form');
const listEl    = document.getElementById('reco-list');
const msgEl     = document.getElementById('reco-msg');
const submitBtn = document.getElementById('reco-submit');

function setMsg(text, type) {
  msgEl.textContent = text;
  msgEl.className = 'msg' + (type ? ' ' + type : '');
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function render(items) {
  listEl.innerHTML = '';
  if (!items.length) {
    listEl.appendChild(el('div', 'empty', '还没有文章。'));
    return;
  }

  for (const it of items) {
    const a = document.createElement('a');
    a.className = 'card';
    a.href = '/post?id=' + encodeURIComponent(it.file);

    a.appendChild(el('h3', null, it.title));

    const meta = [it.author, it.date].filter(Boolean).join(' · ');
    if (meta) a.appendChild(el('div', 'meta', meta));

    if (it.summary) a.appendChild(el('p', null, it.summary));

    const tags = Array.isArray(it.tags) ? it.tags : [];
    if (tags.length) {
      const box = el('div', 'tags');
      tags.forEach(t => box.appendChild(el('span', null, t)));
      a.appendChild(box);
    }

    listEl.appendChild(a);
  }
}

async function loadList() {
  try {
    const res = await fetch('/docs/posts/index.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    render(data.items || []);
  } catch (e) {
    listEl.innerHTML = '';
    listEl.appendChild(el('div', 'empty', '加载失败：' + e.message));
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

  if (!payload.title)    return setMsg('标题不能为空', 'err');
  if (!payload.category) return setMsg('请选择分类', 'err');
  if (!payload.reason)   return setMsg('正文不能为空', 'err');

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

    setMsg('已提交，等待审核。', 'ok');
    form.reset();
  } catch (err) {
    setMsg(err.message, 'err');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = '提交';
  }
});

loadList();
