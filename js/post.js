(function () {
  'use strict';

  var stateEl = document.getElementById('state');
  var docEl = document.getElementById('doc');
  var titleEl = document.getElementById('doc-title');
  var metaEl = document.getElementById('doc-meta');
  var tagsEl = document.getElementById('doc-tags');
  var bodyEl = document.getElementById('doc-body');

  function fail(msg) {
    stateEl.hidden = false;
    stateEl.className = 'state err';
    stateEl.textContent = msg;
    docEl.hidden = true;
  }

  var id = new URLSearchParams(location.search).get('id');
  if (!id) {
    fail('缺少文章参数');
    return;
  }
  if (id.indexOf('..') !== -1 || !/^[\w\u4e00-\u9fa5.\-]+\.md$/.test(id)) {
    fail('文章名不合法');
    return;
  }

  var md = window.markdownit({
    html: false,
    linkify: true,
    breaks: false,
    typographer: false
  });

  function parseFrontMatter(text) {
    var m = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n?/.exec(text);
    if (!m) return { meta: {}, body: text };

    var meta = {};
    m[1].split(/\r?\n/).forEach(function (line) {
      line = line.trim();
      if (!line || line.charAt(0) === '#' || line.indexOf(':') === -1) return;

      var i = line.indexOf(':');
      var key = line.slice(0, i).trim();
      var val = line.slice(i + 1).trim();

      if (val.length >= 2) {
        var q = val.charAt(0);
        if ((q === '"' || q === "'") && val.charAt(val.length - 1) === q) {
          val = val.slice(1, -1);
        }
      }
      if (val.charAt(0) === '[' && val.charAt(val.length - 1) === ']') {
        var inner = val.slice(1, -1).trim();
        val = inner
          ? inner.split(',').map(function (s) {
              return s.trim().replace(/^["']|["']$/g, '');
            }).filter(Boolean)
          : [];
      }
      meta[key] = val;
    });

    return { meta: meta, body: text.slice(m[0].length) };
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function looksLikeHtml(text) {
    var head = text.slice(0, 256).replace(/^\uFEFF/, '').trim().toLowerCase();
    return head.indexOf('<!doctype') === 0 ||
           head.indexOf('<html') === 0 ||
           head.indexOf('<head') === 0;
  }

  fetch('/docs/posts/' + encodeURIComponent(id), { cache: 'no-cache' })
    .then(function (res) {
      if (!res.ok) {
        if (res.status === 404) throw new Error('文章不存在');
        throw new Error('读取失败（HTTP ' + res.status + '）');
      }
      var ct = res.headers.get('content-type') || '';
      if (ct.indexOf('text/markdown') === -1 && ct.indexOf('text/plain') === -1) {
        throw new Error('文章不存在');
      }
      return res.text();
    })
    .then(function (text) {
      if (!text || !text.trim()) throw new Error('文章是空的');
      if (looksLikeHtml(text)) throw new Error('文章不存在');

      var parsed = parseFrontMatter(text);
      var meta = parsed.meta;

      titleEl.textContent = meta.title || id.replace(/\.md$/, '');
      metaEl.textContent = [meta.author, meta.date].filter(Boolean).join(' · ');

      var tags = Array.isArray(meta.tags) ? meta.tags : (meta.tags ? [meta.tags] : []);
      tagsEl.innerHTML = tags.map(function (t) {
        return '<span>' + esc(t) + '</span>';
      }).join('');

      bodyEl.innerHTML = md.render(parsed.body);

      Array.prototype.forEach.call(bodyEl.querySelectorAll('img'), function (img) {
        img.setAttribute('loading', 'lazy');
        img.setAttribute('decoding', 'async');
        img.setAttribute('referrerpolicy', 'no-referrer');
      });

      Array.prototype.forEach.call(bodyEl.querySelectorAll('a'), function (a) {
        var href = a.getAttribute('href') || '';
        if (/^https?:/i.test(href)) {
          a.setAttribute('target', '_blank');
          a.setAttribute('rel', 'noopener noreferrer');
        }
      });

      document.title = (meta.title || '阅读') + ' · 推荐墙';
      stateEl.hidden = true;
      docEl.hidden = false;
      window.scrollTo(0, 0);
    })
    .catch(function (e) {
      fail(e.message || '加载失败');
    });
})();
