#!/usr/bin/env node
// 生成 Rattle 实现要对照的参考向量。
// 输出 tests/vectors/crypto.json；算法与 hex-ci/smzdm_script（bot.js / smzdm_checkin.js）一致。
//
//   node --openssl-legacy-provider tools/gen-crypto-vectors.mjs [--with-cryptojs]
//
// Node 24 的 OpenSSL 3 默认不含单 DES，必须加 --openssl-legacy-provider。
// --with-cryptojs 会用 CryptoJS（hex-ci 脚本所用库）重新计算 sk/sign，交叉验证两套实现一致。
// crypto-js 需能被解析（例如临时 `npm i crypto-js` 或软链接到 node_modules）。

import { createHash, createCipheriv, createDecipheriv, getCiphers, randomBytes } from 'node:crypto';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'tests', 'vectors', 'crypto.json');
const outRs = join(here, '..', 'src', 'vectors.rt');

export const SMZDM = {
  APP_VERSION: '11.1.98',
  APP_VERSION_REV: '1198',
  SIGN_KEY: 'apr1$AwP!wRRT$gJ/q.X24poeBInlUJC',
  SK_KEY: 'geZm53XAspb02exN', // CryptoJS 的 DES 只用前 8 字节
  DES_KEY: 'geZm53XA',
  DEVICE_SALT: 'smzdm_script_device_v1',
  DEVICE_ALPHABET: '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ',
};

export const md5Hex = (s) => createHash('md5').update(s, 'utf8').digest('hex');
export const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest();
export const hexUpper = (buf) => Buffer.from(buf).toString('hex').toUpperCase();

// 与 bot.js 的 signFormData 相同：空值不参与签名；按 key 排序；去空格；末尾拼 key；MD5 大写。
export function signFormData(form, serverTimeMs) {
  const data = {
    weixin: 1,
    basic_v: 0,
    f: 'android',
    v: SMZDM.APP_VERSION,
    time: `${Math.round(serverTimeMs / 1000)}000`,
    zhuanzai_ab: '',
    ...form,
  };
  const keys = Object.keys(data).filter((k) => data[k] !== '').sort();
  const signData = keys.map((k) => `${k}=${data[k]}`).join('&');
  return { data, signData, sign: md5Hex(`${signData.replace(/ /g, '')}&key=${SMZDM.SIGN_KEY}`).toUpperCase() };
}

// 与 smzdm_checkin.js 相同：按账号派生 32 位设备串。
export function makeDeviceId(userId) {
  const digest = sha256(`${SMZDM.DEVICE_SALT}:${userId}`);
  let result = '';
  for (let i = 0; i < 32; i++) {
    result += SMZDM.DEVICE_ALPHABET.charAt(digest[i] % SMZDM.DEVICE_ALPHABET.length);
  }
  return result;
}

export function makeSk(userId, deviceId) {
  const cipher = createCipheriv('des-ecb', Buffer.from(SMZDM.DES_KEY, 'utf8'), null);
  return Buffer.concat([cipher.update(`${userId}${deviceId}`, 'utf8'), cipher.final()]).toString('base64');
}

export function decodeSkDevice(sk, userId) {
  const decipher = createDecipheriv('des-ecb', Buffer.from(SMZDM.DES_KEY, 'utf8'), null);
  const plain = Buffer.concat([decipher.update(Buffer.from(sk, 'base64')), decipher.final()]).toString('utf8');
  return plain.startsWith(userId) ? plain.slice(userId.length) : '';
}

const vectors = {
  note: 'Rattle 的 md5/sha256/des-ecb/base64/hex 实现必须与这些向量逐字节一致。生成：node tools/gen-crypto-vectors.mjs',
  md5: ['', 'abc', 'The quick brown fox jumps over the lazy dog', 'a'.repeat(1000)].map((s) => ({
    input: s,
    hex: md5Hex(s),
  })),
  sha256: ['', 'abc', 'The quick brown fox jumps over the lazy dog', 'a'.repeat(1000)].map((s) => ({
    input: s,
    hex: createHash('sha256').update(s, 'utf8').digest('hex'),
  })),
  base64: ['', 'f', 'fo', 'foo', 'foob', 'fooba', 'foobar', '中文测试'].map((s) => ({
    input_utf8: s,
    b64: Buffer.from(s, 'utf8').toString('base64'),
  })),
  des_ecb_pkcs7: [
    // RFC 举不起 DES 的标准向量，这里用固定明文/密文对作为锚点（Node/OpenSSL 生成）。
    { key: 'geZm53XA', plain: '12345678' + 'x'.repeat(0) },
    { key: 'geZm53XA', plain: '12345678' + 'y'.repeat(7) },
    { key: 'geZm53XA', plain: '12345678' + 'z'.repeat(8) },
    { key: 'geZm53XA', plain: '12345678' + 'w'.repeat(24) },
  ].map(({ key, plain }) => {
    const cipher = createCipheriv('des-ecb', Buffer.from(key, 'utf8'), null);
    const cipherText = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const decipher = createCipheriv('des-ecb', Buffer.from(key, 'utf8'), null);
    const roundTrip = Buffer.concat([decipher.update(cipherText), decipher.final()]).toString('utf8');
    return { key, plain, cipher_hex: cipherText.toString('hex'), round_trip_ok: roundTrip === plain };
  }),
  device: ['12345678', '10000001', '1'].map((userId) => {
    const deviceId = makeDeviceId(userId);
    const sk = makeSk(userId, deviceId);
    return {
      userId,
      deviceId,
      device_rid_md5: md5Hex(deviceId),
      sk,
      sk_decodes_device: decodeSkDevice(sk, userId) === deviceId,
    };
  }),
  form_sign: [
    { label: 'checkin', form: { touchstone_event: '', sk: 'SK_PLACEHOLDER', token: 'TOKEN_PLACEHOLDER', captcha: '' }, time_ms: 1767500000000 },
    { label: 'show_view_v2', form: {}, time_ms: 1767500000000 },
    { label: 'vip', form: { token: 'TOKEN_PLACEHOLDER', create_center_view: '' }, time_ms: 1734931200000 },
  ].map(({ label, form, time_ms }) => ({ label, ...signFormData(form, time_ms) })),
  random: (() => {
    // 几组随机输入，避免只对固定向量调参。
    const rows = [];
    for (let i = 0; i < 5; i++) {
      const bytes = randomBytes(16 + i * 7);
      rows.push({
        len: bytes.length,
        hex: bytes.toString('hex'),
        md5: createHash('md5').update(bytes).digest('hex'),
        sha256: createHash('sha256').update(bytes).digest('hex'),
        b64: bytes.toString('base64'),
      });
    }
    return rows;
  })(),
};

if (process.argv.includes('--with-cryptojs')) {
  const CryptoJS = (await import('crypto-js')).default;
  for (const row of vectors.device) {
    const key = CryptoJS.enc.Utf8.parse(SMZDM.SK_KEY);
    const cipherText = CryptoJS.DES.encrypt(row.userId + row.deviceId, key, {
      mode: CryptoJS.mode.ECB,
      padding: CryptoJS.pad.Pkcs7,
    });
    row.cryptojs_sk_matches = cipherText.toString() === row.sk;
  }
  for (const row of vectors.form_sign) {
    const bytes = CryptoJS.MD5(`${row.signData.replace(/ /g, '')}&key=${SMZDM.SIGN_KEY}`);
    row.cryptojs_sign_matches = bytes.toString(CryptoJS.enc.Hex).toUpperCase() === row.sign;
  }
}

mkdirSync(dirname(out), { recursive: true });
const jsonText = JSON.stringify(vectors, null, 2) + '\n';
writeFileSync(out, jsonText);
// 同一份向量作为 crate 内常量，供 Rattle 的 #[test]（经我们的 json 解析器）读取。
writeFileSync(
  outRs,
  `//! 由 tools/gen-crypto-vectors.mjs 生成，勿手改。\n\n/// 测试向量（JSON），内容与 tests/vectors/crypto.json 相同。\npub const CRYPTO_VECTORS_JSON: &str = r#"${jsonText.trimEnd()}"#;\n`,
);
console.log(`wrote ${out} and ${outRs}`);
console.log(`des-ecb available: ${getCiphers().includes('des-ecb')}`);
for (const row of vectors.device) {
  console.log(`user=${row.userId} device=${row.deviceId} rid=${row.device_rid_md5} sk=${row.sk} decode_ok=${row.sk_decodes_device}${row.cryptojs_sk_matches === undefined ? '' : ` cryptojs_match=${row.cryptojs_sk_matches}`}`);
}
for (const row of vectors.form_sign) {
  console.log(`sign[${row.label}] ${row.sign} time=${row.data.time}${row.cryptojs_sign_matches === undefined ? '' : ` cryptojs_match=${row.cryptojs_sign_matches}`}`);
}
