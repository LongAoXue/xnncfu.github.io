// functions/api/stream.js
// 在线播放中间层：把外部音乐平台的音频，用自己的域名转发给浏览器
//
// GET /api/stream?source=kuwo&kw=告白气球&n=1&br=1
//
// 为什么必须走这一层？
// 1. 混合内容：酷我给的是 http 地址，https 站点直接播会被浏览器拦截
// 2. 跨域：直接 <audio src="外部地址"> 能播，但 AudioContext 拿不到波形（频谱会静音）
// 3. 换链：直链带签名会过期，所以歌单里存的是「哪首歌」，每次播放现换地址
//
// 这一层只做转发，不落盘、不缓存音频字节。

const TIMEOUT_MS = 8000;
const RESOLVE_TTL = 5 * 60 * 1000; // 换到的直链在 5 分钟内可复用
const SOURCE_LABEL = { kuwo: '酷我', netease: '网易', qq: 'QQ' };

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}

function timeout(ms = TIMEOUT_MS) {
  return AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined;
}

// 换链结果缓存（同一实例内有效，冷启动会丢，丢了就重新换，不影响功能）
const resolveCache = new Map();

function cacheGet(key) {
  const hit = resolveCache.get(key);
  if (!hit) return null;
  if (hit.exp < Date.now()) {
    resolveCache.delete(key);
    return null;
  }
  return hit;
}

function cacheSet(key, value) {
  if (resolveCache.size > 200) resolveCache.clear();
  resolveCache.set(key, { ...value, exp: Date.now() + RESOLVE_TTL });
}

/* ---------- 换链：歌曲 → 可播放地址 ---------- */
async function resolveUrl({ source, kw, n, br, id }) {
  if (source === 'kuwo') {
    if (!kw) throw new Error('缺少 kw（搜索关键词），酷我需要靠它定位');
    const url = `https://oiapi.net/api/Kuwo?msg=${encodeURIComponent(kw)}&n=${n || 1}&br=${br ? 1 : 0}`;
    const res = await fetch(url, { signal: timeout() });
    if (!res.ok) throw new Error('酷我换链 HTTP ' + res.status);

    const body = await res.json();
    const data = body?.data;
    if (!data?.url) throw new Error(body?.message || '酷我没有返回播放地址');
    return { url: data.url, title: data.song, artist: data.singer };
  }

  if (source === 'netease') {
    if (!id) throw new Error('缺少歌曲 id');
    // 这个接口会 302 到真实音频地址，跟随后 res.url 就是可播地址
    const res = await fetch(
      `https://api.qijieya.cn/meting/?server=netease&type=url&id=${encodeURIComponent(id)}`,
      { signal: timeout(), redirect: 'follow' }
    );
    if (!res.ok) throw new Error('网易换链 HTTP ' + res.status);
    if (!/^https?:/i.test(res.url)) throw new Error('网易没有返回有效地址');
    // 这里不需要音频内容，用完就断开
    try { res.body?.cancel(); } catch (e) {}
    return { url: res.url };
  }

  if (source === 'qq') {
    // QQ 源目前只做到搜索，播放地址接口不稳定，失败就明确报错让前端提示
    if (!kw) throw new Error('缺少 kw');
    const url = `https://tang.api.s01s.cn/music_open_api.php?msg=${encodeURIComponent(kw)}&type=json`;
    const res = await fetch(url, { signal: timeout() });
    if (!res.ok) throw new Error('QQ 换链 HTTP ' + res.status);

    const body = await res.json();
    const list = Array.isArray(body) ? body : (Array.isArray(body?.data) ? body.data : []);
    const it = list[(n || 1) - 1];
    const playUrl = it?.url || it?.play_url || it?.src;
    if (!playUrl) throw new Error('QQ 源暂不提供播放地址');
    return { url: playUrl };
  }

  throw new Error('不支持的源：' + source);
}

function guessType(url) {
  const path = String(url).split('?')[0].toLowerCase();
  if (path.endsWith('.flac')) return 'audio/flac';
  if (path.endsWith('.mp3')) return 'audio/mpeg';
  if (path.endsWith('.m4a') || path.endsWith('.mp4')) return 'audio/mp4';
  if (path.endsWith('.ogg') || path.endsWith('.opus')) return 'audio/ogg';
  return 'application/octet-stream';
}

export async function onRequestGet({ request }) {
  const url = new URL(request.url);
  const source = url.searchParams.get('source') || '';
  const kw = url.searchParams.get('kw') || '';
  const n = Number(url.searchParams.get('n')) || 1;
  const br = url.searchParams.get('br') === '0' ? 0 : 1;
  const id = url.searchParams.get('id') || '';

  if (!source) return json({ ok: false, error: '缺少 source' }, 400);

  const range = request.headers.get('Range');
  const debug = url.searchParams.get('debug') === '1';

  // 取一次「换链 → 拉流」。force = 跳过缓存，强制重新换一个地址
  async function open(brTry, force) {
    const key = [source, kw, n, brTry, id].join('|');
    let resolved = force ? null : cacheGet(key);
    if (!resolved) {
      resolved = await resolveUrl({ source, kw, n, br: brTry, id });
      // 外部平台给的是 http，Worker 只认 https（同一个 CDN 域名两种都通）
      resolved.url = String(resolved.url).replace(/^http:\/\//i, 'https://');
      cacheSet(key, resolved);
    }
    const upstream = await fetch(resolved.url, {
      headers: range ? { Range: range } : {},
      redirect: 'follow',
      signal: timeout(10000)
    });
    return { upstream, resolved, key };
  }

  // 诊断模式：把每一步的状态回显出来，方便在线上定位问题
  if (debug) {
    const steps = [];
    try {
      const first = await open(br, true);
      steps.push({ step: 'try1', url: first.resolved.url, status: first.upstream.status });
      try { first.upstream.body?.cancel(); } catch (e) {}
      if ([403, 404, 410].includes(first.upstream.status)) {
        const second = await open(br === 1 ? 0 : br, true);
        steps.push({ step: 'try2', url: second.resolved.url, status: second.upstream.status });
        try { second.upstream.body?.cancel(); } catch (e) {}
      }
      return json({ ok: true, source, kw, n, br, steps });
    } catch (err) {
      return json({ ok: false, steps, error: String((err && err.message) || err) }, 200);
    }
  }

  try {
    let { upstream, resolved, key } = await open(br, false);

    // 链接过期 / 该曲没有可用音源：换一个新地址再试一次，失败时无损先降普通音质
    let retryable = [403, 404, 410].includes(upstream.status);
    if (retryable) {
      resolveCache.delete(key);
      try {
        ({ upstream, resolved } = await open(br === 1 ? 0 : br, true));
      } catch (e) {
        upstream = new Response('', { status: 502 });
      }
    }

    if (!upstream.ok && upstream.status !== 206) {
      // 注意：Pages Functions 返回 5xx 会被 Cloudflare 换成自己的错误页（body 变成 "error code: 502"），
      // 前端拿不到我们的提示语。所以这里统一用 200 + ok:false 表达业务失败。
      return json(
        {
          ok: false,
          upstreamStatus: upstream.status,
          error:
            '这首歌在' + (SOURCE_LABEL[source] || source) + '这边没有可用音源（' +
            upstream.status + '），换一首试试'
        },
        200
      );
    }

    const headers = new Headers();
    const upstreamType = (upstream.headers.get('Content-Type') || '').toLowerCase();

    // 有些源对会员曲/无效曲会返回一张 HTML 页面（状态还是 200），
    // 直接丢给 <audio> 只会得到“加载失败”，这里换成能看懂的提示
    if (upstreamType.includes('text/html')) {
      try { upstream.body?.cancel(); } catch (e) {}
      return json(
        {
          ok: false,
          upstreamStatus: upstream.status,
          error:
            '这首歌在' + (SOURCE_LABEL[source] || source) + '这边需要会员或已下架，换一首试试'
        },
        200
      );
    }

    headers.set('Content-Type', upstreamType || guessType(resolved.url));
    headers.set('Accept-Ranges', 'bytes');
    headers.set('Cache-Control', 'no-store');

    const contentRange = upstream.headers.get('Content-Range');
    if (contentRange) headers.set('Content-Range', contentRange);

    // 不转发上游的 Content-Length：上游常带压缩/断流，长度对不上会被边缘判定为损坏而抛 502

    // 故意不设 Content-Disposition：让浏览器当媒体流处理，而不是当附件下载
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch (err) {
    // 同上：不用 5xx，避免被边缘换成 Cloudflare 的错误页
    return json({ ok: false, error: String((err && err.message) || err) }, 200);
  }
}

export async function onRequest() {
  return json({ ok: false, error: '只接受 GET' }, 405);
}
