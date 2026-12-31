// functions/api/lyric.js
// 歌词代理：本地曲、在线曲都没有自带歌词，这里按「歌名 + 歌手」去网上找一份带时间轴的
// GET /api/lyric?title=晴天&artist=周杰伦
// GET /api/lyric?word=晴天 周杰伦
//
// 返回：
//   有歌词 { ok:true, lines:[{t:12.34, text:'…'}], matched:{title,artist}, source:'local'|'lrclib'|'kugou'|'netease' }
//   没歌词 { ok:true, lines:[], reason:'…' }        —— 前端据此收起歌词层
//
// 上游顺序（2026-12 实测）：
//   0) 仓库 lyrics/<编号>.lrc               自己补的词，最优先
//   1) LRCLIB  http://lrclib.net/api/search  开放歌词库，不需要 key，英文歌和经典中文歌命中率高
//   2) 酷狗    lyrics.kugou.com             中文新歌、抖音热歌命中率最高，免 key
//   3) 网易云  music.163.com/api/...         中文曲库全，但同一个 IP 查几次就返回 406，且在 Cloudflare 出口常搜不到
// 每个源都按「标题+歌手」严格打分，
// 宁可不显示歌词，也不能把别人的词贴到这首歌上。

const TIMEOUT_MS = 6000;
const PROJ_UA = 'xnncfu-music/1.0 (+https://www.myxnncfu.ccwu.cc)';
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}

function timeout(ms = TIMEOUT_MS) {
  return AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined;
}

async function fetchJson(url, headers = {}, ms = TIMEOUT_MS) {
  const res = await fetch(url, { headers, signal: timeout(ms), redirect: 'follow' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error('返回的不是 JSON');
  }
}

// 归一化：去掉括号里的补充说明（"（抖音热播）"、"【3D环绕】"）、书名号、符号、空格
function normalize(s) {
  return String(s || '')
    .replace(/[（(【\[《〈].*?[）)】\]》〉]/g, '')
    .replace(/[\s·・、,，.。!！?？'"“”‘’\-—_/\\|]/g, '')
    .toLowerCase();
}

// 歌手可能写成一串（"罗文/甄妮"），拆成 token 逐个比
function artistTokens(s) {
  return String(s || '')
    .split(/[\/&,，、·\s]+/)
    .map(normalize)
    .filter((t) => t.length > 0);
}

// 搜索用关键词：去掉"（抖音版）""-《某电影插曲》"这类尾巴，只留干净的歌名
// 在线歌单里的标题常带 "爱-《同桌的你》电影插曲" 这种修饰，直接拿去搜基本搜不到
function searchTitle(s) {
  return String(s || '')
    .replace(/[（(【\[《〈].*?[）)】\]》〉]/g, ' ')
    .replace(/[-—–|｜].*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// 第一个歌手就够搜了，避免 "群星/某某/某某" 把关键词拉长
function searchArtist(s) {
  return String(s || '')
    .replace(/[·・]?\s*(酷我|网易云?|QQ音乐|酷狗)\s*$/i, '')
    .split(/[\/&,，、]/)[0]
    .replace(/\s+/g, ' ')
    .trim();
}

// 标题 + 歌手两项都得分才算匹配（满分 10 + 5）
function scoreOf(title, artist, candTitle, candArtist) {
  const t = normalize(title);
  const ct = normalize(candTitle);
  let score = 0;

  if (t && ct === t) score += 10;
  else if (t && ct && (ct.includes(t) || t.includes(ct))) score += 5;

  const tokens = artistTokens(artist);
  if (tokens.length && candArtist) {
    const ca = normalize(candArtist);
    if (tokens.some((tk) => ca.includes(tk))) score += 5;
  }
  return score;
}

/* ---------- LRC 解析 ---------- */

// 这些行是制作信息，不是歌词，别放进滚动层
const META_LINE_RE =
  /^(作词|作曲|编曲|制作人|监制|出品|发行|录音|混音|母带|吉他|贝斯|鼓|键盘|和声|弦乐|OP|SP|词|曲)\s*[:：]/;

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
      if (!text || META_LINE_RE.test(text)) return;
      // 酷狗/网易的 lrc 开头常带「【版权所有…】」「未经许可请勿翻唱」和「歌名-歌手」表头
      if (/^【.*】$/.test(text) || /版权|未经许可|请勿翻唱/.test(text)) return;
      stamps.forEach((t) => out.push({ t, text }));
    });

  return out.sort((a, b) => a.t - b.t);
}

/* ---------- 源 0：仓库里的本地歌词文件 ---------- */

// 约定：仓库 lyrics/<曲目编号>.lrc，例如 lyrics/021.lrc。
// 自己补的词永远优先于网上搜的：网上找不到的新歌、小众歌，靠这一条才有着落。
async function readLocalLyric(env, id, origin) {
  if (!env || !env.ASSETS || !id) return null;
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(id)) return null;   // 防目录穿越

  try {
    const res = await env.ASSETS.fetch(new Request(new URL('/lyrics/' + id + '.lrc', origin)));
    if (!res.ok) return null;
    const text = await res.text();
    const lines = parseLrc(text);
    if (lines.length < 3) return null;
    return { lines, matched: { title: '', artist: '' }, source: 'local' };
  } catch (e) {
    return null;
  }
}

/* ---------- 源 1：LRCLIB ---------- */

async function lrclibSearch(query) {
  const data = await fetchJson('https://lrclib.net/api/search?' + query, { 'User-Agent': PROJ_UA });
  return Array.isArray(data) ? data : [];
}

// 优先带 track_name / artist_name 精确查，查不到再用 q= 全文查
async function tryLrclib(title, artist, word) {
  let items = [];
  try {
    items = await lrclibSearch(
      'track_name=' + encodeURIComponent(title) + '&artist_name=' + encodeURIComponent(artist)
    );
  } catch (e) {
    items = [];
  }

  if (!items.length && word) {
    try {
      items = await lrclibSearch('q=' + encodeURIComponent(word));
    } catch (e) {
      items = [];
    }
  }
  if (!items.length) return null;

  const ranked = items
    .map((it) => {
      const s =
        scoreOf(title, artist, it.trackName, it.artistName) +
        (it.syncedLyrics && it.syncedLyrics.trim() ? 2 : 0);
      return { it, s };
    })
    .sort((a, b) => b.s - a.s);

  const best = ranked[0];
  if (!best || best.s < 7) return null;

  const lines = parseLrc(best.it.syncedLyrics);
  if (lines.length < 5) return null;

  return {
    lines,
    matched: { title: best.it.trackName || '', artist: best.it.artistName || '' },
    source: 'lrclib'
  };
}

/* ---------- 源 2：酷狗（中文新歌、抖音热歌命中率最高，免 key） ---------- */

function b64ToText(b64) {
  const bin = atob(String(b64 || '').replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

async function tryKugou(title, artist, word) {
  const kw = encodeURIComponent(
    [searchTitle(title || word), searchArtist(artist)].filter(Boolean).join(' ')
  );

  let data;
  try {
    data = await fetchJson(
      'https://lyrics.kugou.com/search?ver=1&man=no&client=pc&keyword=' + kw + '&duration=&hash=',
      { 'User-Agent': BROWSER_UA }
    );
  } catch (e) {
    return { error: String((e && e.message) || e) };
  }

  const cands = (data && data.candidates) || [];
  if (!cands.length) return { note: '酷狗搜到 0 条' };

  const ranked = cands
    .map((c, i) => ({ c, i, score: scoreOf(title || word, artist, c.song, c.singer) }))
    .sort((a, b) => b.score - a.score || a.i - b.i);

  const usable = ranked.filter((r) => r.score >= 5);
  if (!usable.length) {
    return {
      note:
        '酷狗候选 ' + cands.length + ' 条，最高分 ' + ranked[0].score + '（' + ranked[0].c.song + '）'
    };
  }

  for (const cand of usable.slice(0, 3)) {
    try {
      const dl = await fetchJson(
        'https://lyrics.kugou.com/download?ver=1&client=pc&id=' +
          encodeURIComponent(cand.c.id) +
          '&accesskey=' +
          encodeURIComponent(cand.c.accesskey) +
          '&fmt=lrc&charset=utf8',
        { 'User-Agent': BROWSER_UA }
      );
      if (!dl || !dl.content) continue;
      let lines = parseLrc(b64ToText(dl.content));
      // 酷狗有些词把「歌名-歌手」也带上时间轴放在第一行，这种表头别滚进歌词层
      const tNorm = normalize(title || word);
      const aNorm = normalize(artist);
      if (tNorm && aNorm) {
        lines = lines.filter((l) => {
          const n = normalize(l.text);
          return !(n.includes(tNorm) && n.includes(aNorm));
        });
      }
      if (lines.length >= 5) {
        return {
          lines,
          matched: { title: cand.c.song || '', artist: cand.c.singer || '' },
          source: 'kugou'
        };
      }
    } catch (e) {
      // 单个候选失败就试下一个
    }
  }
  return { note: '酷狗歌词为空或行数太少' };
}

/* ---------- 源 3：网易云 ---------- */

async function neteaseSearch(word) {
  const data = await fetchJson(
    'https://music.163.com/api/search/get/web?csrf_token=&s=' +      encodeURIComponent(word) +
      '&type=1&offset=0&total=true&limit=8',
    { 'User-Agent': BROWSER_UA, Referer: 'https://music.163.com/' }
  );
  if (data && data.code === 406) throw new Error('网易限流（406）');
  return (data && data.result && data.result.songs) || [];
}

async function neteaseLyric(id) {
  const data = await fetchJson('https://music.163.com/api/song/lyric?id=' + encodeURIComponent(id) + '&lv=-1&kv=-1&tv=-1', {
    'User-Agent': BROWSER_UA,
    Referer: 'https://music.163.com/'
  });
  return (data && data.lrc && data.lrc.lyric) || '';
}

async function tryNetease(title, artist, word) {
  const sw = [searchTitle(title || word), searchArtist(artist)].filter(Boolean).join(' ') || word;
  let songs = [];
  try {
    songs = await neteaseSearch(sw);
    // 带歌手搜不到时，退回只用歌名搜一次
    if (!songs.length && title && sw !== searchTitle(title)) songs = await neteaseSearch(searchTitle(title));
  } catch (e) {
    return { error: String((e && e.message) || e) };
  }
  if (!songs.length) return { note: '网易搜到 0 条' };

  const ranked = songs
    .map((s, i) => {
      const artistName = (s.artists || s.ar || []).map((x) => x.name).join('/');
      return { s, i, artistName, score: scoreOf(title || word, artist, s.name, artistName) };
    })
    .sort((a, b) => b.score - a.score || a.i - b.i);

  // 搜索接口对不存在的词也会塞热门曲，标题对不上（< 5）一律不收
  const usable = ranked.filter((c) => c.score >= 5);
  if (!usable.length) {
    return { note: '网易候选 ' + songs.length + ' 条，最高分 ' + (ranked[0] ? ranked[0].score : 0) + '（' + ranked[0].s.name + '）' };
  }

  for (const cand of usable.slice(0, 3)) {
    try {
      const lines = parseLrc(await neteaseLyric(cand.s.id));
      if (lines.length >= 5) {
        return {
          lines,
          matched: { title: cand.s.name || '', artist: cand.artistName },
          source: 'netease'
        };
      }
    } catch (e) {
      // 单个候选失败就试下一个
    }
  }
  return { note: '网易歌词为空或行数太少' };
}

/* ---------- 入口 ---------- */

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const title = (url.searchParams.get('title') || '').trim();
  const artist = (url.searchParams.get('artist') || '').trim();
  const wordParam = (url.searchParams.get('word') || '').trim();
  const idParam = (url.searchParams.get('id') || '').trim();

  const word = wordParam || [title, artist].filter(Boolean).join(' ');
  if (!word && !idParam) return json({ ok: false, error: '缺少参数 title/artist、word 或 id' }, 400);
  if (word.length > 80) return json({ ok: false, error: '参数太长' }, 400);

  const notes = [];

  // 0) 仓库里的 lyrics/<编号>.lrc —— 自己补的，最优先
  const local = await readLocalLyric(env, idParam, url.origin);
  if (local) return json({ ok: true, ...local });

  // 只给了编号又没有本地文件，就没有词可搜了
  if (!word) {
    return json({
      ok: true,
      lines: [],
      reason: '这首还没有本地歌词（lyrics/' + idParam + '.lrc），也没给歌名可以上网搜'
    });
  }

  // 1) LRCLIB：稳、免 key，英文歌和经典中文歌命中率高
  try {
    const qTitle = searchTitle(title) || word;
    const qArtist = searchArtist(artist);
    const qWord = wordParam ? '' : [qTitle, qArtist].filter(Boolean).join(' ');
    const hit = await tryLrclib(qTitle, qArtist, qWord);
    if (hit) return json({ ok: true, ...hit });
  } catch (err) {
    notes.push('LRCLIB 失败：' + String((err && err.message) || err));
  }

  // 2) 酷狗：中文新歌、网络热歌基本都有词，优先级放在网易前面（网易在 Cloudflare 出口常被限流）
  if (title || word) {
    try {
      const r = await tryKugou(title, artist, word);
      if (r && r.lines) return json({ ok: true, ...r });
      if (r && r.error) notes.push('酷狗：' + r.error);
      else if (r && r.note) notes.push(r.note);
    } catch (err) {
      notes.push('酷狗失败：' + String((err && err.message) || err));
    }
  }

  // 3) 网易云：中文曲库更全，但会按 IP 限流，失败就跳过
  if (title || word) {
    try {
      const r = await tryNetease(title, artist, word);
      if (r && r.lines) return json({ ok: true, ...r });
      if (r && r.error) notes.push('网易：' + r.error);
      else if (r && r.note) notes.push(r.note);
    } catch (err) {
      notes.push('网易失败：' + String((err && err.message) || err));
    }
  }

  const body = {
    ok: true,
    lines: [],
    reason: notes.length ? notes.join('；') : '没有匹配到这首歌的滚动歌词'
  };
  // ?debug=1 时把两边的失败原因带出来，方便排查"为什么这首没词"
  if (url.searchParams.get('debug') === '1') body.debug = { notes, title, artist, word };
  return json(body);
}

export async function onRequest() {
  return json({ ok: false, error: '只接受 GET' }, 405);
}
