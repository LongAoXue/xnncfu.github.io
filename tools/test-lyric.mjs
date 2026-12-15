// tools/test-lyric.mjs
// 歌词接口离线回归：node tools/test-lyric.mjs
import { onRequestGet } from '../functions/api/lyric.js';

let pass = 0;
let fail = 0;

function ok(name, cond, extra) {
  if (cond) {
    pass++;
    console.log('  ✓ ' + name);
  } else {
    fail++;
    console.log('  ✗ ' + name + (extra ? '  → ' + JSON.stringify(extra).slice(0, 200) : ''));
  }
}

function req(qs) {
  return { request: new Request('https://x.test/api/lyric' + qs) };
}

// 1. 正常能找到歌词
let body = await (await onRequestGet(req('?title=' + encodeURIComponent('山风山风等等我') + '&artist=' + encodeURIComponent('万海东')))).json();
ok('找到歌词', body.ok === true && Array.isArray(body.lines) && body.lines.length > 5, body);
ok('时间戳是升序数字', body.lines.every((l, i) => typeof l.t === 'number' && (i === 0 || l.t >= body.lines[i - 1].t)), body.lines && body.lines.slice(0, 3));
ok('歌词行有文字', body.lines.slice(0, 5).every((l) => typeof l.text === 'string' && l.text.length > 0));
ok('没有把时间标签留在正文里', body.lines.slice(0, 5).every((l) => !/\[\d{1,3}:\d{1,2}/.test(l.text)), body.lines && body.lines.slice(0, 2));

// 2. 经典歌（歌手字段带括号补充）
let b2 = await (await onRequestGet(req('?title=' + encodeURIComponent('海阔天空') + '&artist=' + encodeURIComponent('BEYOND')))).json();
ok('海阔天空有歌词', b2.ok === true && b2.lines.length > 10, { n: b2.lines && b2.lines.length, reason: b2.reason });

// 3. 查不到的歌：ok 但 lines 为空，并带 reason
let b3 = await (await onRequestGet(req('?title=' + encodeURIComponent('zzz这是一首不存在的歌qqq7788') + '&artist=x'))).json();
ok('查不到歌返回空列表而不是报错', b3.ok === true && Array.isArray(b3.lines) && b3.lines.length === 0, b3);
ok('查不到时给 reason', typeof b3.reason === 'string' && b3.reason.length > 0, b3);

// 4. 缺参数
let r4 = await onRequestGet(req(''));
ok('缺参数返回 400', r4.status === 400, { status: r4.status });

console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
