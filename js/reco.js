// js/reco.js
const TOKEN_KEY = 'reco_admin_token';

const form      = document.getElementById('reco-form');
const listEl    = document.getElementById('reco-list');
const todoSlot  = document.getElementById('todo-slot');
const msgEl     = document.getElementById('reco-msg');
const submitBtn = document.getElementById('reco-submit');
const mask      = document.getElementById('mask');
const btnOpen   = document.getElementById('btn-open');
const btnClose  = document.getElementById('btn-close');

/* ---------- 工具 ---------- */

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

/* ---------- 模态框 ---------- */

function openModal() {
  mask.classList.add('show');
  document.body.classList.add('modal-open');
  setTimeout(() => document.getElementById('title').focus(), 60);
}

function closeModal() {
  mask.classList.remove('show');
  document.body.classList.remove('modal-open');
}

btnOpen.addEventListener('click', openModal);
btnClose.addEventListener('click', closeModal);

mask.addEventListener('click', (e) => {
  if (e.target === mask) closeModal();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && mask.classList.contains('show')) closeModal();
});

/* ---------- 文章列表 ---------- */

function renderList(items) {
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
    renderList(data.items || []);
  } catch (e) {
    listEl.innerHTML = '';
    listEl.appendChild(el('div', 'empty', '加载失败：' + e.message));
  }
}

/* ---------- 待办横幅 ---------- */

function renderTodo(items) {
  todoSlot.innerHTML = '';

  const box = el('div', 'todo');

  const head = el('div', 'todo-head');
  const left = document.createElement('span');
  left.innerHTML = '<b>' + items.length + '</b> 篇已通过，待精修发布';
  head.appendChild(left);

  const link = el('a', null, '去处理 →');
  link.href = '/admin.html';
  head.appendChild(link);

  box.appendChild(head);

  const ul = document.createElement('ul');
  items.slice(0, 5).forEach(it => {
    ul.appendChild(el('li', null, it.title));
  });
  if (items.length > 5) {
    ul.appendChild(el('li', null, '……还有 ' + (items.length - 5) + ' 篇'));
  }
  box.appendChild(ul);

  todoSlot.appendChild(box);
}

async function loadTodo() {
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token) return;

  try {
    const res = await fetch('/api/reco/approved?status=approved', {
      headers: { 'Authorization': 'Bearer ' + token }
    });
    if (!res.ok) return;
    const data = await res.json();
    if (!data.ok || !data.items || !data.items.length) return;
    renderTodo(data.items);
  } catch {
    /* 静默失败，不影响列表 */
  }
}

/* ---------- 投稿 ---------- */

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
    setTimeout(closeModal, 1200);
  } catch (err) {
    setMsg(err.message, 'err');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = '提交';
  }
});

/* ---------- 启动 ---------- */

loadList();
loadTodo();
