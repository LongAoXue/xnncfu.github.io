// functions/api/lyric.js
// 歌词代理：本地曲和在线曲都没有自带歌词，这里按「歌名 + 歌手」去网易云找一份
// GET /api/lyric?title=晴天&artist=周杰伦
// GET /api/lyric?word=晴天 周杰伦
//
// 返回：
//   有歌词 { ok:true, lines:[{t:12.34, text:'…'}], matched:{title,artist}, source:'netease' }
//   没歌词 { ok:true, lines:[], reason:'…' }        —— 前端据此停止展示歌词层
// 设计要点：找不到就老老实实说找不到，不猜、不拼接，避免把别的歌的歌词贴上去

const TIMEOUT_MS = 8000;

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}

function timeout(ms = TIMEOUT_MS) {
  return AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined;
}

// 归一化：去掉括号里的补充说明（"（抖音热播）"、"（Live）"）、符号、空格
function normalize(s) {
  return String(s || '')
    .replace(/[（(【\[].*?[）)】\]]/g, '')
    .replace(/[\s·・、,，.。!！?？'"“”‘’\-—_/\\]/g, '')
    .toLowerCase();
}

// 歌手可能写成一串（"罗文/甄妮"），拆成 token 逐个比
function artistTokens(s) {
  return String(s || '')
    .split(/[\/&,，、·\s]+/)
    .map(normalize)
    .filter((t) => t.length > 0);
}

function scoreOf(item, title, artist) {
  const t = normalize(title);
  const it = normalize(item.song);
  const ia = String(item.singer || '');

  let score = 0;
  if (t && it === t) score += 8;
  else if (t && it && (it.includes(t) || t.includes(it))) score += 4;

  const tokens = artistTokens(artist);
  if (tokens.length) {
    const singerNorm = normalize(ia);
    if (tokens.some((tk) => singerNorm.includes(tk))) score += 4;
  }
  return score;
}

async function searchNetease(word, num) {
  const url = `https://api.vkeys.cn/v2/music/netease?word=${encodeURIComponent(word)}&num=${num}&page=1`;
  const res = await fetch(url, { signal: timeout() });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const body = await res.json();
  const list = Array.isArray(body?.data) ? body.data : [];
  return list.filter((it) => it && it.id);
}

// "[00:15.27]山风山风等等我\n[00:18.24]…" → [{t, text}]
// 一行里可能挂多个时间标签（重复句），按顺序都展开
function parseLrc(raw) {
  const out = [];
  const re = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;

  String(raw || '')
    .split(/\r?\n/)
    .forEach((line) => {
      const stamps = [];
      let m;
      re.lastIndex = 0;
      let lastEnd = 0;
      while ((m = re.exec(line)) !== null) {
        const mm = Number(m[1]) || 0;
        const ss = Number(m[2]) || 0;
        const fracRaw = m[3] || '0';
        const frac = Number(fracRaw) / Math.pow(10, fracRaw.length);
        stamps.push(mm * 60 + ss + frac);
        lastEnd = m.index + m[0].length;
      }
      const text = line.slice(lastEnd).trim();
      stamps.forEach((t) => out.push({ t, text }));
    });

  // 时间标签可能存在 0 秒的版权行/制作信息行，保留但排序；空行丢掉
  return out
    .filter((l) => l.text !== '')
    .sort((a, b) => a.t - b.t);
}

async function fetchLyric(id) {
  const url = `https://api.vkeys.cn/v2/music/netease/lyric?id=${encodeURIComponent(id)}`;
  const res = await fetch(url, { signal: timeout() });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const body = await res.json();
  const data = body?.data || body || {};
  return data.lrc || data.lyric || data.tlyric || '';
}

export async function onRequestGet({ request }) {
  const url = new URL(request.url);
  const title = (url.searchParams.get('title') || '').trim();
  const artist = (url.searchParams.get('artist') || '').trim();
  const wordParam = (url.searchParams.get('word') || '').trim();

  const word = wordParam || [title, artist].filter(Boolean).join(' ');
  if (!word) return json({ ok: false, error: '缺少参数 title/artist 或 word' }, 400);
  if (word.length > 80) return json({ ok: false, error: '参数太长' }, 400);

  let candidates = [];
  try {
    candidates = await searchNetease(word, 6);
    // 带歌手搜不到时，退回只用歌名搜一次
    if (!candidates.length && title && word !== title) {
      candidates = await searchNetease(title, 6);
    }
  } catch (err) {
    return json({ ok: true, lines: [], reason: '歌词搜索失败：' + String((err && err.message) || err) });
  }

  if (!candidates.length) return json({ ok: true, lines: [], reason: '没有搜到这首歌' });

  // 按匹配度排序，同分时保持接口原顺序
  const ranked = candidates
    .map((it, i) => ({ it, i, s: scoreOf(it, title || word, artist) }))
    .sort((a, b) => b.s - a.s || a.i - b.i);

  // 搜索接口对不存在的词也会塞热门曲，标题对不上（s < 4）就一律不收，
  // 宁可不显示歌词，也不能把别人的词配到这首歌上
  const usable = ranked.filter((cand) => cand.s >= 4);
  if (!usable.length) return json({ ok: true, lines: [], reason: '没有匹配到这首歌的歌词' });

  for (const cand of usable.slice(0, 3)) {
    try {
      const lrc = await fetchLyric(cand.it.id);
      const lines = parseLrc(lrc);
      if (lines.length >= 5) {
        return json({
          ok: true,
          lines,
          matched: { title: cand.it.song || '', artist: cand.it.singer || '' },
          source: 'netease'
        });
      }
    } catch (err) {
      // 单个候选失败就试下一个
    }
  }

  return json({ ok: true, lines: [], reason: '这首歌没有可用的滚动歌词' });
}

export async function onRequest() {
  return json({ ok: false, error: '只接受 GET' }, 405);
}
