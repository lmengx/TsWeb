import test from 'node:test'
import assert from 'node:assert/strict'
import { constants, generateKeyPairSync, privateDecrypt, webcrypto } from 'node:crypto'
import { encryptLoginPassword } from '../core/login-crypto.js'

const { publicKey, privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
})
const decrypt = ciphertext => privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(ciphertext, 'base64')).toString('utf8')

test('secure-context WebCrypto ciphertext is compatible with the login backend', async () => {
  const password = '登录测试 🔑 Pässw0rd!'
  assert.equal(decrypt(await encryptLoginPassword(publicKey, password, webcrypto)), password)
})

test('HTTP fallback uses OAEP SHA-256 and fresh secure randomness, including UTF-8 passwords', async () => {
  let randomCalls = 0
  const provider = { getRandomValues(bytes) { randomCalls++; assert.equal(bytes.length, 32); return webcrypto.getRandomValues(bytes) } }
  const password = '局域网密码 🔑 Pässw0rd!'
  const first = await encryptLoginPassword(publicKey, password, provider)
  const second = await encryptLoginPassword(publicKey, password, provider)
  assert.equal(randomCalls, 2)
  assert.notEqual(first, second)
  assert.equal(Buffer.from(first, 'base64').length, 256)
  assert.equal(decrypt(first), password)
  assert.equal(decrypt(second), password)
})

test('missing secure randomness fails clearly instead of downgrading to plaintext or weak randomness', async () => {
  await assert.rejects(encryptLoginPassword(publicKey, 'password', {}), /不支持安全随机数/)
  await assert.rejects(encryptLoginPassword(publicKey, 'password', null), /不支持安全随机数/)
})

test('an available WebCrypto error is propagated instead of silently changing encryption paths', async () => {
  const expected = new Error('Invalid public key')
  const provider = { subtle: { importKey: async () => { throw expected }, encrypt() {} }, getRandomValues() { assert.fail('must not fall back') } }
  await assert.rejects(encryptLoginPassword(publicKey, 'password', provider), error => error === expected)
})
