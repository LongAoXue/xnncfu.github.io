// tools/make-gate.mjs
// 生成 / 更换音乐站通行口令：把口令变成 gate.json 里的 PBKDF2 加盐哈希
//
// 用法：
//   node tools/make-gate.mjs "新的口令"
//   node tools/make-gate.mjs            # 不给参数就随机生成一个强口令
//
// 生成后 gate.json 会被覆盖，口令本身只打印在终端里，不会再写进仓库。

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Cloudflare Workers 的 PBKDF2 上限是 10 万次，超过会直接抛错（实测 502/1101）
const ITER = 100000;
const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
const WORDS = ['listen', 'music', 'vinyl', 'echo', 'pulse', 'amber', 'lunar', 'cobalt'];

function randomPass() {
  const w1 = WORDS[crypto.randomInt(WORDS.length)];
  const w2 = WORDS[crypto.randomInt(WORDS.length)];
  let tail = '';
  for (let i = 0; i < 4; i++) tail += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return `${w1}-${w2}-${tail}${crypto.randomInt(10, 99)}`;
}

const pass = process.argv[2] || randomPass();
if (pass.length < 12) {
  console.error('口令太短了，至少 12 个字符。');
  process.exit(1);
}

const salt = crypto.randomBytes(16);
const hash = crypto.pbkdf2Sync(pass, salt, ITER, 32, 'sha256');

const out = {
  algo: 'PBKDF2-SHA256',
  iterations: ITER,
  salt: salt.toString('base64'),
  hash: hash.toString('hex'),
  note: '口令只在你手里，本文件只有加盐哈希。换口令：node tools/make-gate.mjs "新口令"'
};

const file = path.resolve('gate.json');
fs.writeFileSync(file, JSON.stringify(out, null, 2) + '\n', 'utf8');

console.log('已写入 ' + file);
console.log('通行口令：' + pass);
console.log('（记下来，只在这次显示；忘了就用本脚本重新生成）');
