import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, mkdir, writeFile, readFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import sharp from 'sharp'
import { Context } from '@deepseek-ai/cordis'
import * as plugin from '../index.js'

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="160"><rect width="320" height="160" fill="#27364a"/><text x="20" y="80" fill="white">任意插件模板</text></svg>'
async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'render-engine-')), ctx = new Context()
  ctx.provide('paths', { dataOf: name => path.join(dir, name) })
  const fork = ctx.plugin(plugin); await fork.await()
  t.after(async () => { await fork.dispose(); await ctx.fiber.dispose(); await rm(dir, { recursive: true, force: true }) })
  return { ctx, fork, renderer: ctx.qqRenderer }
}
test('engine mounts without QQ, server or game services; custom plugins own SVG and optional PNG templates', async t => {
  const { renderer } = await fixture(t)
  assert.deepEqual(renderer.listTemplates(), [])
  const off = renderer.registerTemplate('example/card', { owner: 'example', build: options => ({ pages: [svg], text: options.caption }) })
  assert.deepEqual(renderer.listTemplates(), [{ name: 'example/card', owner: 'example' }])
  const result = await renderer.render('example/card', { caption: '自定义图片' })
  assert.equal(result.text, '自定义图片')
  assert.equal((await sharp(result.images[0]).metadata()).width, 320)
  assert.throws(() => renderer.registerTemplate('example/card', { owner: 'other', build() {} }), { status: 409 })
  off()
  const newer = renderer.registerTemplate('example/card', { owner: 'example', build: () => ({ pages: result.images }) })
  off()
  assert.equal((await renderer.render('example/card')).images.length, 1, 'an old disposer cannot remove the new registration')
  newer()
  await assert.rejects(renderer.render('example/card'), { status: 404 })
})
test('engine rejects paths, external SVG resources, oversized images and excessive pages', async t => {
  const { renderer } = await fixture(t)
  for (const input of ['C:/private/file.svg', Buffer.from('not an image'), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><image href="file:///private"/></svg>', '<svg xmlns="http://www.w3.org/2000/svg" width="5000" height="10"/>']) await assert.rejects(renderer.rasterize(input))
  renderer.registerTemplate('example/large', { owner: 'example', build: () => ({ pages: Array(21).fill(svg) }) })
  await assert.rejects(renderer.render('example/large'), { status: 413 })
  assert.equal(renderer.active, 0)
})
test('bounded rendering handles cancellation, failures and template removal without returning stale images', async t => {
  const { renderer } = await fixture(t)
  let release
  const gate = new Promise(resolve => { release = resolve })
  const off = renderer.registerTemplate('example/slow', { owner: 'example', build: async () => { await gate; return { pages: [svg] } } })
  const controller = new AbortController()
  const jobs = [renderer.render('example/slow', { signal: controller.signal }), renderer.render('example/slow'), renderer.render('example/slow')]
  const settled = Promise.allSettled(jobs)
  await new Promise(resolve => setImmediate(resolve))
  await assert.rejects(renderer.render('example/slow'), { status: 429 })
  controller.abort(new Error('cancelled by caller'))
  await assert.rejects(jobs[0], /cancelled by caller/)
  off(); release()
  assert.ok((await settled).every(value => value.status === 'rejected'))
  assert.equal(renderer.active, 0)
  renderer.registerTemplate('example/failure', { owner: 'example', build: () => { throw Error('broken template') } })
  await assert.rejects(renderer.render('example/failure'), /broken template/)
  assert.equal(renderer.active, 0)
  renderer.dispose()
  await assert.rejects(renderer.render('example/failure'), { status: 503 })
})
test('engine keeps opaque provider settings in the same file and rejects corrupt configuration without rewriting it', async t => {
  const { renderer } = await fixture(t)
  await renderer.save({ theme: 'custom-plugin-theme', addresses: { a: 'play.example:7777' }, example: { layout: 'compact' } }, renderer.revision)
  const stored = JSON.parse(await readFile(renderer.file, 'utf8'))
  assert.equal(stored.config.theme, 'custom-plugin-theme', 'the engine has no hardcoded theme catalogue')
  assert.equal(stored.config.example.layout, 'compact')
  const dir = await mkdtemp(path.join(os.tmpdir(), 'render-corrupt-')), ctx = new Context()
  ctx.provide('paths', { dataOf: () => dir }); await mkdir(dir, { recursive: true })
  const file = path.join(dir, 'config.json'); await writeFile(file, '{broken')
  const fork = ctx.plugin(plugin)
  t.after(async () => { await fork.dispose(); await ctx.fiber.dispose(); await rm(dir, { recursive: true, force: true }) })
  await assert.rejects(fork.await())
  assert.equal(await readFile(file, 'utf8'), '{broken')
})
