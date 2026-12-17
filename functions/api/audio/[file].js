// functions/api/audio/[[path]].js
export async function onRequest({ request, params }) {
  const filename = params.file;
  if (!filename) return new Response('Not Found', { status: 404 });

  const upstreamUrl =
    `https://github.com/longaoxue/xnncfu.github.io/releases/download/music-v1/${encodeURIComponent(filename)}`;

  // 透传 Range，保证进度条能拖
  const reqHeaders = {};
  const range = request.headers.get('Range');
  if (range) reqHeaders['Range'] = range;

  const upstream = await fetch(upstreamUrl, {
    headers: reqHeaders,
    redirect: 'follow'
  });

  if (!upstream.ok && upstream.status !== 206) {
    return new Response(`上游返回 ${upstream.status}`, { status: upstream.status });
  }

  // 重建 header，只保留需要的
  const headers = new Headers();

  // 按扩展名给正确的 MIME：mp3/flac/m4a 混着放，一律标 audio/mpeg 会让部分浏览器
  // （尤其 Safari、iOS）直接判成"无法播放"。上游 GitHub 返回的是 octet-stream，不可用。
  const ext = (String(filename).split('.').pop() || '').toLowerCase();
  const TYPES = {
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    mp4: 'audio/mp4',
    aac: 'audio/aac',
    flac: 'audio/flac',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    opus: 'audio/ogg'
  };
  headers.set('Content-Type', TYPES[ext] || 'application/octet-stream');
  headers.set('Accept-Ranges', 'bytes');              // 关键：支持分段
  // 门禁是私有站点，不能让 Cloudflare 边缘缓存这份音频：
  // public 会让缓存绕过 middleware，未登录也能拿到已经缓存过的那一份
  headers.set('Cache-Control', 'private, max-age=86400');


  const contentRange = upstream.headers.get('Content-Range');
  if (contentRange) headers.set('Content-Range', contentRange);

  const contentLength = upstream.headers.get('Content-Length');
  if (contentLength) headers.set('Content-Length', contentLength);

  // 注意：故意不设 Content-Disposition，让浏览器自己决定播放

  return new Response(upstream.body, {
    status: upstream.status,
    headers
  });
}