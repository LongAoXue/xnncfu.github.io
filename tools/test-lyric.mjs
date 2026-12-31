// tools/test-lyric.mjs
// 歌词接口离线回归：node tools/test-lyric.mjs
// 注意：会真实访问 LRCLIB / 网易云，需要联网；网易若被限流不影响 LRCLIB 用例。
import { onRequestGet } from '../functions/api/lyric.js';

let pass = 0;
let fail = 0;

function ok(name, cond, extra) {
  if (cond) {
    pass++;
    console.log('  ✓ ' + name);
  } else {
    fail++;
    console.log('  ✗ ' + name + (extra ? '  → ' + JSON.stringify(extra).slice(0, 300) : ''));
  }
}

function req(qs) {
  return { request: new Request('https://x.test/api/lyric' + qs) };
}

async function lyric(title, artist) {
  const res = await onRequestGet(
    req('?title=' + encodeURIComponent(title) + '&artist=' + encodeURIComponent(artist))
  );
  return await res.json();
}

// 1. 经典中文歌（LRCLIB 一定有的）
let b1 = await lyric('海阔天空', 'BEYOND');
ok('海阔天空有歌词', b1.ok === true && Array.isArray(b1.lines) && b1.lines.length > 10, {
  n: b1.lines && b1.lines.length,
  reason: b1.reason,
  source: b1.source
});
ok('时间戳是升序数字', (b1.lines || []).every((l, i) => typeof l.t === 'number' && (i === 0 || l.t >= b1.lines[i - 1].t)));
ok('正文里没有残留时间标签', (b1.lines || []).every((l) => !/\[\d{1,3}:\d{1,2}/.test(l.text)));
ok('没有把作词作曲行当歌词', (b1.lines || []).every((l) => !/^(作词|作曲|编曲)\s*[:：]/.test(l.text)));

// 2. 另一首中文歌
let b2 = await lyric('相思', '毛阿敏');
ok('相思有歌词', b2.ok === true && (b2.lines || []).length > 5, { n: b2.lines && b2.lines.length, reason: b2.reason });

// 3. 英文歌
let b3 = await lyric('That Girl', 'Olly Murs');
ok('That Girl 有歌词', b3.ok === true && (b3.lines || []).length > 5, { n: b3.lines && b3.lines.length, reason: b3.reason });

// 3.5 中文网络热歌（LRCLIB 没有，靠酷狗兜底）
let b35 = await lyric('山风山风等等我', '万海东');
ok('酷狗兜底：山风山风等等我', b35.ok === true && (b35.lines || []).length >= 5, {
  n: b35.lines && b35.lines.length,
  source: b35.source,
  reason: b35.reason
});
ok('酷狗结果带时间轴', (b35.lines || []).every((l) => typeof l.t === 'number' && l.text));

// 4. 查不到的歌：ok 但 lines 为空，并带 reason
let b4 = await lyric('zzz这是一首不存在的歌qqq7788', 'x');ok('查不到歌返回空列表而不是报错', b4.ok === true && Array.isArray(b4.lines) && b4.lines.length === 0, b4);
ok('查不到时给 reason', typeof b4.reason === 'string' && b4.reason.length > 0, b4);

// 5. 缺参数
let r5 = await onRequestGet(req(''));
ok('缺参数返回 400', r5.status === 400, { status: r5.status });

// 6. 本地歌词优先：仓库里有 lyrics/<id>.lrc 就直接用，不去网上搜
const fakeEnv = {
  ASSETS: {
    async fetch(input) {
      const u = new URL(input.url || String(input));
      if (u.pathname === '/lyrics/004.lrc') {
        return new Response('[00:01.00]本地第一句\n[00:05.00]本地第二句\n[00:09.00]本地第三句\n', { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }
  }
};
let b6 = await (
  await onRequestGet({
    request: new Request('https://x.test/api/lyric?title=' + encodeURIComponent('海阔天空') + '&artist=BEYOND&id=004'),
    env: fakeEnv
  })
).json();
ok('lyrics/004.lrc 优先于网络', b6.source === 'local' && b6.lines.length === 3, b6);
ok('本地歌词也是升序带时间轴', b6.lines.every((l, i) => typeof l.t === 'number' && (i === 0 || l.t >= b6.lines[i - 1].t)));

// 7. 目录穿越的 id 必须被拦掉，别让人读到仓库里的别的文件
let b7 = await (
  await onRequestGet({
    request: new Request('https://x.test/api/lyric?id=' + encodeURIComponent('../_headers')),
    env: fakeEnv
  })
).json();
ok('非法 id 不会读到文件', b7.source !== 'local', b7);

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
