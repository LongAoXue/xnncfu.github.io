// tools/add-song.mjs
// 一条命令加歌：读音频标签 → 传 GitHub Release（纯 ASCII 名）→ 追加 playlist.json
//              → 顺带把同名 .lrc 放进 lyrics/<编号>.lrc → 自检 → 提交推送
//
// 用法：
//   node tools/add-song.mjs "E:\音乐\玫瑰也曾温柔过.flac"
//   node tools/add-song.mjs "D:\歌\晴天.mp3" --title "晴天" --artist "周杰伦" --lrc "D:\歌\晴天.lrc"
//
// 选项：
//   --title  xxx      歌名（默认读音频标签，读不到用文件名）
//   --artist xxx      歌手
//   --lrc    <文件>    指定歌词文件；不填则自动找音频同目录同名 .lrc
//   --id     022      指定编号（默认取歌单里最大的 +1）
//   --cover  <路径>    封面图（默认 /images/covers/default.jpg）
//   --token  xxx      GitHub token（也可用 GITHUB_TOKEN 环境变量，或 %USERPROFILE%\.music-gh-token 文件）
//   --no-push         只改本地文件，不提交
//   --dry             只打印计划，不写文件、不上传
//
// 关键约定（踩过的坑）：
//   中文文件名在上传到 Release 时会被清洗成 ".-."（021-玫瑰也曾温柔过-王娜.flac → 021-.-.flac），
//   所以资产名一律用「编号.ext」，中文只写进 playlist.json 的 title/artist，网页显示与文件名解耦。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const PLAYLIST = path.join(ROOT, 'playlist.json');
const LYRIC_DIR = path.join(ROOT, 'lyrics');

const GH = { owner: 'LongAoXue', repo: 'xnncfu.github.io', tag: 'music-v1', branch: 'main' };
const GIT = fs.existsSync('C:\\Program Files\\Git\\cmd\\git.exe') ? 'C:\\Program Files\\Git\\cmd\\git.exe' : 'git';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 小于这个体积就不压缩：10MB 以下直接传原文件
const LITE_MIN = 10;

/* ---------- 参数 ---------- */

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const key = a.slice(2);
    if (key === 'dry' || key === 'no-push' || key === 'replace') { out[key] = true; continue; }
    out[key] = argv[++i];
  }
  return out;
}

function die(msg) {
  console.error('\n✗ ' + msg);
  process.exit(1);
}

/* ---------- 读音频标签（不依赖 ffmpeg） ---------- */

// FLAC：fLaC + metadata blocks，type 4 是 Vorbis comment（KEY=VALUE）
function parseFlac(buf) {
  if (buf.toString('ascii', 0, 4) !== 'fLaC') return null;
  const out = {};
  let off = 4;

  while (off + 4 <= buf.length) {
    const header = buf[off];
    const isLast = (header & 0x80) !== 0;
    const type = header & 0x7f;
    const len = buf.readUIntBE(off + 1, 3);
    const start = off + 4;
    const end = Math.min(start + len, buf.length);

    if (type === 4 && start + 8 <= end) {
      let p = start;
      const vlen = buf.readUInt32LE(p);
      p += 4 + vlen;
      if (p + 4 <= end) {
        const count = buf.readUInt32LE(p);
        p += 4;
        for (let i = 0; i < count && p + 4 <= end; i++) {
          const clen = buf.readUInt32LE(p);
          p += 4;
          if (p + clen > end) break;
          const str = buf.toString('utf8', p, p + clen);
          p += clen;
          const eq = str.indexOf('=');
          if (eq <= 0) continue;
          const key = str.slice(0, eq).toUpperCase();
          const val = str.slice(eq + 1).trim();
          if (key === 'TITLE' && !out.title) out.title = val;
          else if (key === 'ARTIST' && !out.artist) out.artist = val;
          else if (key === 'ALBUM' && !out.album) out.album = val;
        }
      }
    }

    off = start + len;
    if (isLast) break;
  }
  return out;
}

// MP3：ID3v2 帧 TIT2 / TPE1 / TALB
function parseId3(buf) {
  if (buf.length < 10 || buf.toString('ascii', 0, 3) !== 'ID3') return null;
  const ver = buf[3];
  const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
  const end = Math.min(10 + size, buf.length);

  const out = {};
  let p = 10;

  const decodeText = (body) => {
    const enc = body[0];
    let s = '';
    if (enc === 0) s = body.toString('latin1', 1);
    else if (enc === 1) {
      // UTF-16 带 BOM：跳过 BOM 再按 utf16le 解
      const hasBom = body[1] === 0xff && body[2] === 0xfe;
      s = body.toString('utf16le', hasBom ? 3 : 1);
    } else if (enc === 2) s = body.toString('utf16be', 1);
    else s = body.toString('utf8', 1);
    return s.replace(/\u0000+$/g, '').replace(/\uFFFE|\uFEFF/g, '').trim();
  };

  while (p + 10 <= end) {
    const id = buf.toString('ascii', p, p + 4);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;

    const fsize = ver === 4
      ? ((buf[p + 4] & 0x7f) << 21) | ((buf[p + 5] & 0x7f) << 14) | ((buf[p + 6] & 0x7f) << 7) | (buf[p + 7] & 0x7f)
      : buf.readUInt32BE(p + 4);

    const start = p + 10;
    if (fsize <= 0 || start + fsize > end) break;
    const body = buf.subarray(start, start + fsize);

    if (id === 'TIT2') out.title = out.title || decodeText(body);
    else if (id === 'TPE1') out.artist = out.artist || decodeText(body);
    else if (id === 'TALB') out.album = out.album || decodeText(body);

    p = start + fsize;
  }
  return out;
}

function readTags(file) {
  const buf = fs.readFileSync(file);
  try {
    return parseFlac(buf) || parseId3(buf) || {};
  } catch (e) {
    return {};
  }
}

// 文件名兜底："歌手 - 歌名.flac" / "歌名.flac"
function guessFromName(file) {
  const base = path
    .basename(file, path.extname(file))
    .replace(/^\d+[-._\s]*/, '')            // 去掉编号前缀
    .replace(/#[A-Za-z0-9]{4,10}\s*$/, '')  // 下载站附加的 #gk5SR / #bW6Z
    .replace(/\s*\+\s*/g, ' ')              // 步青云+(戏腔版) 里的加号
    .trim();

  // ① 歌手 - 歌名（中间有空格）
  const m = base.split(/\s+-\s+/);
  if (m.length >= 2) return { artist: m[0].trim(), title: m.slice(1).join(' - ').trim() };

  // ② 歌名-歌手 / 歌名_歌手：只有正好两段才拆，多段的一律整段当标题，免得拆错
  const p = base.split(/\s*[-_]\s*/);
  if (p.length === 2 && p[0].trim() && p[1].trim()) {
    return { title: p[0].trim(), artist: p[1].trim() };
  }
  return { title: base.trim(), artist: '' };
}

/* ---------- GitHub ---------- */

// 本机 git 里已经存过 GitHub 凭据的话，直接拿来用，省得另外准备 token
function tokenFromGitCredential() {
  try {
    const out = execFileSync(GIT, ['credential', 'fill'], {
      input: 'protocol=https\nhost=github.com\n\n',
      encoding: 'utf8',
      cwd: ROOT,
      timeout: 20000
    });
    const m = String(out).match(/^password=(.+)$/m);
    return m ? m[1].trim() : '';
  } catch (e) {
    return '';
  }
}

function readToken(arg) {
  if (arg) return arg;
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  const f = path.join(process.env.USERPROFILE || process.env.HOME || '', '.music-gh-token');
  try {
    const t = fs.readFileSync(f, 'utf8').trim();
    if (t) return t;
  } catch (e) {}
  const g = tokenFromGitCredential();
  if (g) {
    console.log('· 用本机 git 里已存的 GitHub 凭据当令牌');
    return g;
  }
  return '';
}

/* ---------- TLS 兜底 ---------- */
// 本机若装了 GitHub 加速器（Steam++/Watt Toolkit 之类），它会在 127.0.0.1:443 做中间人，
// Node 自带的 CA 列表不认它的根证书，所有 https 都报 UNABLE_TO_VERIFY_LEAF_SIGNATURE。
// 浏览器/curl 能连是因为走系统证书库，Node 不走。探测到就只在本进程里放宽校验。

let tlsChecked = false;
async function ensureTls() {
  if (tlsChecked) return;
  tlsChecked = true;
  try {
    await fetch('https://api.github.com/zen', { signal: AbortSignal.timeout(15000) });
  } catch (e) {
    const code = (e && e.cause && e.cause.code) || '';
    const msg = String((e && e.message) || '');
    if (/CERT|SIGNATURE|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(code) || /certificate/i.test(msg)) {
      // 吞掉 Node 对这条环境变量自己打的 warning，避免刷屏
      const nativeWarn = process.emitWarning.bind(process);
      process.emitWarning = (w, ...rest) => {
        const s = typeof w === 'string' ? w : (w && w.message) || '';
        if (s.includes('NODE_TLS_REJECT_UNAUTHORIZED')) return;
        return nativeWarn(w, ...rest);
      };
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
      console.log('· 检测到本机加速器证书不被 Node 信任，本进程已跳过证书校验（仅这次运行）');
    }
  }
}

async function ghJson(url, opts, token) {
  const res = await fetch(url, {
    ...opts,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + token,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'xnncfu-add-song',
      ...(opts && opts.headers ? opts.headers : {})
    },
    signal: AbortSignal.timeout(120000)
  });
  const text = await res.text();
  if (!res.ok) throw new Error('GitHub ' + res.status + '：' + text.slice(0, 200));
  return text ? JSON.parse(text) : null;
}

async function ensureRelease(token) {
  try {
    return await ghJson(`https://api.github.com/repos/${GH.owner}/${GH.repo}/releases/tags/${GH.tag}`, {}, token);
  } catch (e) {
    // 没有就先建一个
    return await ghJson(
      `https://api.github.com/repos/${GH.owner}/${GH.repo}/releases`,
      { method: 'POST', body: JSON.stringify({ tag_name: GH.tag, name: GH.tag, target_commitish: GH.branch }) },
      token
    );
  }
}

const MIME = {
  mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'audio/mp4', flac: 'audio/flac',
  wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg', aac: 'audio/aac'
};

async function uploadAsset(token, releaseId, name, file) {
  const buf = fs.readFileSync(file);

  // 同名资产先删掉，避免 GitHub 报 already_exists
  // 注意 per_page=100：Release 里资产已经超过 30 个，默认分页会让自检和新资产看不见
  const assets = await ghJson(`https://api.github.com/repos/${GH.owner}/${GH.repo}/releases/${releaseId}/assets?per_page=100`, {}, token);
  for (const a of assets || []) {
    if (a.name === name) {
      console.log('· 删除同名旧资产 ' + name);
      await ghJson(`https://api.github.com/repos/${GH.owner}/${GH.repo}/releases/assets/${a.id}`, { method: 'DELETE' }, token);
    }
  }

  const ext = path.extname(file).slice(1).toLowerCase();
  const res = await fetch(
    `https://uploads.github.com/repos/${GH.owner}/${GH.repo}/releases/${releaseId}/assets?name=${encodeURIComponent(name)}`,
    {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Length': String(buf.length),
        'User-Agent': 'xnncfu-add-song'
      },
      body: buf,
      signal: AbortSignal.timeout(300000)
    }
  );

  const text = await res.text();
  if (!res.ok) throw new Error('上传失败 ' + res.status + '：' + text.slice(0, 300));
  return JSON.parse(text);
}

/* ---------- 歌词 ---------- */

// 有人习惯把「歌名.lrc」「歌名-歌手.lrc」直接丢进 lyrics/，这里自动认领成 <编号>.lrc
function claimLrcFromLibrary(title, artist, id) {
  let names = [];
  try {
    names = fs.readdirSync(LYRIC_DIR).filter((n) => n.toLowerCase().endsWith('.lrc'));
  } catch (e) {
    return null;
  }
  const norm = (s) => String(s || '').replace(/[\s_·,，、（）()【】\[\]-]+/g, '').toLowerCase();
  const t = norm(title);
  if (t.length < 2) return null;
  const target = path.join(LYRIC_DIR, id + '.lrc');

  for (const n of names) {
    const stem = n.replace(/\.lrc$/i, '');
    if (/^\d{3,}$/.test(stem)) continue;             // 已经是 <编号>.lrc
    const s = norm(stem);
    if (!s) continue;
    if (s === t || s === norm(title + artist) || (t.length >= 2 && (s.includes(t) || t.includes(s)))) {
      fs.copyFileSync(path.join(LYRIC_DIR, n), target);
      console.log('  · 从 lyrics/ 认领歌词：' + n + ' → ' + id + '.lrc（原文件原样保留）');
      return target;
    }
  }
  return null;
}

function pickLrcFile(audioFile, given) {
  if (given) return fs.existsSync(given) ? given : null;
  const guess = path.join(path.dirname(audioFile), path.basename(audioFile, path.extname(audioFile)) + '.lrc');
  return fs.existsSync(guess) ? guess : null;
}

// 只收带时间轴的 lrc；纯文本歌词贴上去不会滚动，宁可先不收
function checkLrc(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/).filter((l) => /\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/.test(l));
  return { ok: lines.length >= 3, count: lines.length, text };
}

/* ---------- 主流程 ---------- */

const args = parseArgs(process.argv.slice(2));

// 支持一次加多首：add-song.mjs "D:\音乐\*.flac"  或  add-song.mjs a.flac b.flac
// （Windows 的 PowerShell 不会自己展开通配符，所以这里自己展开）
const AUDIO_EXT = ['mp3', 'flac', 'm4a', 'aac', 'wav', 'ogg', 'opus', 'mp4'];

function expandInputs(list) {
  const out = [];
  for (const raw of list) {
    if (!/[*?]/.test(raw)) {
      out.push(raw);
      continue;
    }
    const dir = path.dirname(raw);
    const wildcard = path.basename(raw);
    const re = new RegExp(
      '^' +
        wildcard.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') +
        '$',
      'i'
    );
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch (e) {
      console.log('! 读不了目录：' + dir);
    }
    names
      .filter((n) => re.test(n))
      .filter((n) => AUDIO_EXT.includes(path.extname(n).slice(1).toLowerCase()))   // 别把 .lrc、封面图当歌传
      .sort()
      .forEach((n) => out.push(path.join(dir, n)));
  }
  return out;
}

const inputs = expandInputs(args._);
if (!inputs.length) {
  die('用法：node tools/add-song.mjs <音频文件或通配> [--title 歌名] [--artist 歌手] [--lrc 文件] [--dry]');
}
for (const f of inputs) {
  if (!fs.existsSync(f)) die('找不到文件：' + f);
}
if (inputs.length > 1 && (args.title || args.artist || args.id || args.lrc)) {
  die('一次加多首时不能用 --title / --artist / --id / --lrc：每首的歌名歌手都不一样');
}
console.log('这轮要加 ' + inputs.length + ' 首：' + inputs.map((f) => path.basename(f)).join('、'));

// ffmpeg 只找一次，整批共用
const FFMPEG = (function () {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) return process.env.FFMPEG_PATH;
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'pipe' });
    return 'ffmpeg';
  } catch (e) {
    return null;
  }
})();

await ensureTls();

const token = args.dry ? '' : readToken(args.token);
if (!args.dry && !token) {
  die('没有 GitHub token：加 --token xxx，或设环境变量 GITHUB_TOKEN，或把 token 存到 %USERPROFILE%\\.music-gh-token');
}

// 单首：读标签 → 取编号 → 压轻量版 → 上传 → 自检 → 写歌单 / 歌词
let drySeq = 0;   // --dry 不落盘，编号得自己往后数，否则每首都算成同一个号

async function addOne(audio) {
  const playlist = JSON.parse(fs.readFileSync(PLAYLIST, 'utf8'));
  const maxId = playlist.reduce((m, it) => Math.max(m, Number(it.id) || 0), 0);
  const nextId = maxId + 1 + (args.dry ? drySeq : 0);
  const id = String(args.id || String(nextId).padStart(3, '0')).padStart(3, '0');
  if (args.dry) drySeq++;

  if (playlist.some((it) => String(it.id) === id) && !args.replace) {
    throw new Error('歌单里已经有编号 ' + id + ' 了（' + audio + '）');
  }

  const tags = readTags(audio);
  const guess = guessFromName(audio);
  const title = (args.title || tags.title || guess.title || '').trim();
  const artist = (args.artist || tags.artist || guess.artist || '').trim();
  if (!title) throw new Error('读不出歌名，加 --title "歌名" 再跑：' + audio);

  const ext = path.extname(audio).slice(1).toLowerCase();
  const assetName = id + '.' + ext;               // 纯 ASCII，绕开中文被清洗的坑
  const src = '/api/audio/' + assetName;
  const cover = args.cover || '/images/covers/default.jpg';

  let lrcFile = pickLrcFile(audio, args.lrc);
  if (!lrcFile) lrcFile = claimLrcFromLibrary(title, artist, id);
  let lrc = null;
  if (lrcFile) {
    lrc = checkLrc(lrcFile);
    if (!lrc.ok) console.log('! 歌词文件有 ' + lrc.count + ' 行带时间轴，不足 3 行，先不收录：' + lrcFile);
  }

  const srcBytes = fs.statSync(audio).size;
  console.log('\n=== ' + id + '  ' + title + ' - ' + artist + ' ===');
  console.log('  音频   ' + path.basename(audio) + '  (' + (srcBytes / 1048576).toFixed(1) + ' MB)');
  console.log('  资产名 ' + assetName + '  →  ' + src);
  console.log('  歌词   ' + (lrc && lrc.ok ? 'lyrics/' + id + '.lrc（' + lrc.count + ' 行）' : '无'));

  if (args.dry) {
    if (srcBytes >= LITE_MIN * 1048576) console.log('  优化   会另传一份 160k AAC 给网页播放');
    return { id, title, artist };
  }

  // 大文件先压成 160k AAC：FLAC 动辄 30MB，原样放上去播放会卡成幻灯片
  let litePath = null;
  if (srcBytes >= LITE_MIN * 1048576 && !args['no-lite']) {
    if (!FFMPEG) {
      console.log('  ! 没找到 ffmpeg：这次直接传原文件，网页播放可能要缓冲很久');
    } else {
      litePath = path.join(os.tmpdir(), 'add-song-' + id + '.m4a');
      console.log('  · 压成 160k AAC …');
      execFileSync(
        FFMPEG,
        ['-y', '-loglevel', 'error', '-i', audio, '-vn', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', litePath],
        { stdio: 'pipe' }
      );
      console.log('    压好：' + (fs.statSync(litePath).size / 1048576).toFixed(1) + ' MB（原文件照样留在 Release 里）');
    }
  }
  const finalSrc = litePath ? '/api/audio/' + id + '.m4a' : src;

  // 1) 上传原文件
  const release = await ensureRelease(token);
  const asset = await uploadAsset(token, release.id, assetName, audio);
  console.log('  · 上传：' + asset.name + ' / ' + asset.size + ' 字节');

  // 2) 自检：Release 里真有这个资产，且大小一致
  const after = await ghJson(
    `https://api.github.com/repos/${GH.owner}/${GH.repo}/releases/${release.id}/assets?per_page=100`,
    {},
    token
  );
  const found = (after || []).find((a) => a.name === assetName);
  if (!found) throw new Error('自检失败：Release 里找不到 ' + assetName + '，这首没写进歌单');
  if (found.size !== srcBytes) {
    throw new Error('自检失败：大小不一致（' + found.size + ' vs ' + srcBytes + '），这首没写进歌单');
  }

  // 2.5) 轻量版再传一份 <编号>.m4a，网页播放走它
  if (litePath) {
    const liteName = id + '.m4a';
    const liteAsset = await uploadAsset(token, release.id, liteName, litePath);
    const after2 = await ghJson(
      `https://api.github.com/repos/${GH.owner}/${GH.repo}/releases/${release.id}/assets?per_page=100`,
      {},
      token
    );
    if (!(after2 || []).some((a) => a.name === liteName)) {
      throw new Error('自检失败：轻量版 ' + liteName + ' 没传上去，这首没写进歌单');
    }
    console.log('  · 轻量版自检通过：' + liteName + ' / ' + liteAsset.size + ' 字节');
  }

  // 3) 写歌单
  const newItem = litePath
    ? { id, title, artist, src: finalSrc, hq: src, cover }
    : { id, title, artist, src, cover };
  const existingAt = playlist.findIndex((it) => String(it.id) === id);
  if (args.replace && existingAt >= 0) {
    playlist[existingAt] = newItem;
    console.log('  · 歌单已替换第 ' + id + ' 首');
  } else {
    playlist.push(newItem);
    console.log('  · 歌单已追加，共 ' + playlist.length + ' 首');
  }
  fs.writeFileSync(PLAYLIST, JSON.stringify(playlist, null, 2) + '\n', 'utf8');

  // 4) 写歌词
  if (lrc && lrc.ok) {
    fs.mkdirSync(LYRIC_DIR, { recursive: true });
    fs.writeFileSync(path.join(LYRIC_DIR, id + '.lrc'), lrc.text, 'utf8');
    console.log('  · lyrics/' + id + '.lrc 已写入');
  }

  return { id, title, artist };
}

const done = [];
for (const file of inputs) {
  try {
    const r = await addOne(file);
    if (r) done.push(r);
  } catch (e) {
    console.log('! 跳过 ' + path.basename(file) + '：' + String((e && e.message) || e));
  }
}

if (args.dry) {
  console.log('\n（--dry：' + done.length + ' 首看完了，什么都没写、没传）\n');
  process.exit(0);
}
if (!done.length) die('一首都没加成，先看上面的报错');

// 5) 整批统一提交推送一次
if (args['no-push']) {
  console.log('\n（--no-push：' + done.length + ' 首已写进歌单，记得自己 git add / commit / push）\n');
  process.exit(0);
}

function git(args2, opts = {}) {
  return execFileSync(GIT, args2, { cwd: ROOT, encoding: 'utf8', ...opts });
}

const summary = done.map((d) => d.id + ' ' + d.title).join('、');
try {
  const toAdd = ['playlist.json'];
  if (fs.existsSync(LYRIC_DIR)) toAdd.push('lyrics');
  git(['add'].concat(toAdd));
  git(['commit', '-m', '加歌：' + summary]);
  console.log('· 已提交：' + summary);

  let pushed = false;
  let rebased = false;
  for (let i = 0; i < 6 && !pushed; i++) {
    try {
      git(['push'], { stdio: 'pipe' });
      pushed = true;
    } catch (e) {
      const msg = String((e.stdout || '') + (e.stderr || '') + (e.message || ''));
      // 远端被别处改动过（网页端提交在线列表、另一台机器加歌）→ 先 rebase 再推
      if (!rebased && /fetch first|non-fast-forward|rejected|behind/i.test(msg)) {
        console.log('· 远端有新提交，先 rebase 再推…');
        try {
          git(['pull', '--rebase', '--autostash', 'origin', 'main'], { stdio: 'pipe' });
          rebased = true;
          continue;
        } catch (e2) {
          console.log('! 自动 rebase 失败（可能有冲突），先手动：git pull --rebase origin main');
          break;
        }
      }
      console.log('  推送第 ' + (i + 1) + ' 次失败，重试…');
      await sleep(5000);
    }
  }
  if (pushed) console.log('· 已推送，约 1 分钟后线上生效');
  else console.log('! 推送多次失败，请手动 git push（文件已提交在本地）');
} catch (e) {
  die('git 操作失败：' + String(e.message || e).slice(0, 300));
}

console.log('\n✓ 好了，' + done.length + ' 首已上架。打开 /music 按 Ctrl+Shift+R 就能看到。\n');
