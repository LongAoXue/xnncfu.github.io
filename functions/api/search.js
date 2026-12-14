// functions/api/search.js
// 在线搜歌：统一多个第三方源的返回结构
// GET /api/search?q=告白气球&sources=kuwo,netease,qq&limit=10
//
// 设计要点：
// 1. 前端只认这个接口，第三方源挂了只影响这一个源，前端拿到 ok:false 就把它标灰
// 2. 每个源单独超时，谁慢谁失败，不拖累其他源
// 3. 返回里带 kw / n（关键词 + 序号），因为酷我换播放地址时要靠这两个，而不是歌曲 id

const TIMEOUT_MS = 7000;

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}

function timeout(ms = TIMEOUT_MS) {
  return AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined;
}

// 从多个可能的字段名里取第一个有值的
function pick(obj, keys) {
  for (const k of keys) {
    const v = obj?.[k];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return null;
}

// 秒数：接口里有时是 "215" 有时是 215000 毫秒
function toSeconds(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n > 10000 ? Math.round(n / 1000) : Math.round(n);
}

/* ---------- 酷我 ---------- */
async function searchKuwo(q, limit) {
  const url = `https://oiapi.net/api/Kuwo?msg=${encodeURIComponent(q)}&page=1&limit=${limit}`;
  const res = await fetch(url, { signal: timeout() });
  if (!res.ok) throw new Error('HTTP ' + res.status);

  const body = await res.json();
  const list = body?.data?.items;
  if (!Array.isArray(list)) {
    throw new Error(body?.message || '返回结构异常');
  }

  return list.slice(0, limit).map((it, i) => {
    const types = Array.isArray(it.types) ? it.types : [];
    // 实测：酷我的无损（flac）直链会返回 410 Gone，只有普通音质能放，
    // 所以统一按普通音质取流，quality 也如实显示能放到的格式
    const standard = types.find((t) => String(t.format).toLowerCase() !== 'flac') || types[0] || {};

    return {
      id: 'kuwo:' + (it.rid || `${q}#${i + 1}`),
      source: 'kuwo',
      kw: q,                       // 换播放地址要用
      n: i + 1,                    // 这条在该关键词结果里排第几
      br: 0,                       // 0 = 普通音质（无损直链不可用）
      rid: it.rid || null,
      title: it.song || '未知歌曲',
      artist: it.singer || '',
      album: it.album || '',
      duration: toSeconds(it.time),
      cover: it.picture || null,
      quality: String(standard.format || '').toUpperCase() || null
    };
  });
}

// 音质字段五花八门（"HQ极高（320k）"、"高清臻音（Spatial Autio）"…），收敛成短标签
function shortQuality(v) {
  const s = String(v || '');
  if (!s) return null;
  if (/臻音|spatial/i.test(s)) return 'SQ';
  const m = s.match(/(\d{3})\s*k/i);
  if (m) return m[1] + 'K';
  if (/无损|lossless|flac/i.test(s)) return 'FLAC';
  if (/hq|极高|较高/i.test(s)) return 'HQ';
  return null;
}

// 搜索接口会掺一些同歌手/同风格的推荐曲，标题和歌手都不沾关键词的直接丢掉
function matchesQuery(item, q) {
  const tokens = String(q).toLowerCase().split(/[\s,，·/]+/).filter((t) => t.length > 0);
  if (!tokens.length) return true;
  const hay = (String(item.title || '') + ' ' + String(item.artist || '')).toLowerCase();
  return tokens.some((t) => hay.includes(t));
}

/* ---------- 网易云（vkeys 聚合，只做搜索；播放走 meting 换链）---------- */
async function searchNetease(q, limit) {
  const url = `https://api.vkeys.cn/v2/music/netease?word=${encodeURIComponent(q)}&num=${limit * 2}&page=1`;
  const res = await fetch(url, { signal: timeout() });
  if (!res.ok) throw new Error('HTTP ' + res.status);

  const body = await res.json();
  const raw = Array.isArray(body?.data) ? body.data : [];
  const list = raw
    .map((it) => ({
      id: it.id,
      title: pick(it, ['song', 'name', 'title']) || '未知歌曲',
      artist: pick(it, ['singer', 'artist']) || '',
      album: pick(it, ['album']) || '',
      cover: pick(it, ['cover', 'pic']) || null,
      quality: shortQuality(pick(it, ['quality']))
    }))
    .filter((it) => matchesQuery(it, q))
    .slice(0, limit);

  if (!list.length) throw new Error('接口没有返回结果');

  return list.map((it, i) => ({
    id: 'netease:' + (it.id || `${q}#${i + 1}`),
    source: 'netease',
    kw: q,
    n: i + 1,
    br: 1,
    rid: it.id ? String(it.id) : null,
    title: it.title,
    artist: it.artist,
    album: it.album,
    duration: null,          // 这个接口的 time 是发行日期，不是时长
    cover: it.cover,
    quality: it.quality
  }));
}

/* ---------- QQ 音乐 ---------- */
async function searchQQ(q, limit) {
  const url = `https://tang.api.s01s.cn/music_open_api.php?msg=${encodeURIComponent(q)}&type=json`;
  const res = await fetch(url, { signal: timeout() });
  if (!res.ok) throw new Error('HTTP ' + res.status);

  const body = await res.json();
  const list = Array.isArray(body) ? body : (Array.isArray(body?.data) ? body.data : []);
  if (!list.length) throw new Error('返回结构异常');

  return list.slice(0, limit).map((it, i) => {
    const mid = pick(it, ['song_mid', 'mid', 'songmid']);
    return {
      id: 'qq:' + (mid || `${q}#${i + 1}`),
      source: 'qq',
      kw: q,
      n: i + 1,
      br: 1,
      rid: mid,
      title: pick(it, ['song', 'title', 'name', 'songname']) || '未知歌曲',
      artist: pick(it, ['singer', 'artist', 'singername']) || '',
      album: pick(it, ['album', 'albumname']) || '',
      duration: toSeconds(pick(it, ['interval', 'duration', 'time'])),
      cover: pick(it, ['pic', 'cover', 'album_pic']),
      quality: null
    };
  });
}

const SOURCES = {
  kuwo: { name: '酷我', run: searchKuwo },
  netease: { name: '网易云', run: searchNetease },
  qq: { name: 'QQ音乐', run: searchQQ }
};

export async function onRequestGet({ request }) {
  const url = new URL(request.url);
  const q = (url.searchParams.get('q') || '').trim();
  const limit = Math.min(30, Math.max(1, Number(url.searchParams.get('limit')) || 10));
  const wanted = (url.searchParams.get('sources') || 'kuwo,netease,qq')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (!q) return json({ ok: false, error: '缺少参数 q' }, 400);
  if (q.length > 60) return json({ ok: false, error: '关键词太长' }, 400);

  const settled = await Promise.all(
    wanted.map(async (source) => {
      const def = SOURCES[source];
      if (!def) return { source, ok: false, error: '不支持的源', items: [] };

      const started = Date.now();
      try {
        const items = await def.run(q, limit);
        // 接口通了但一条没搜到，多半是源侧限制了，按失败处理（前端会标灰并给原因）
        if (!items.length) throw new Error('接口没有返回结果');
        return { source, name: def.name, ok: true, items, ms: Date.now() - started };
      } catch (err) {
        return {
          source,
          name: def.name,
          ok: false,
          error: String(err && err.message || err),
          items: [],
          ms: Date.now() - started
        };
      }
    })
  );

  return json({
    ok: true,
    q,
    items: settled.flatMap((s) => s.items),
    sources: settled.map(({ source, name, ok, error, ms, items }) => ({
      source, name, ok, error: error || null, ms, count: items.length
    }))
  });
}

export async function onRequest() {
  return json({ ok: false, error: '只接受 GET' }, 405);
}
