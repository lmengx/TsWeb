import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'

for (const name of ['compat1456', 'no-update-check']) {
  test(`${name}: headless Cordis lifecycle and metadata`, async () => {
    const root = new URL(`../../${name}/`, import.meta.url)
    const pkg = JSON.parse(await fs.readFile(new URL('package.json', root), 'utf8'))
    assert.equal(pkg.name, name)
    assert.equal(pkg.tsweb.accessApi, 1)
    assert.equal(pkg.tsweb.bundled, false)
    assert.equal(pkg.tsweb.autoload, true)
    assert.deepEqual(pkg.tsweb.tags, ['版本兼容'])
    for (const field of ['client', 'clientApi', 'styles']) assert.equal(pkg.tsweb[field], undefined)
    assert.ok(pkg.releaseNotes.trim())
    const plugin = await import(new URL('index.js', root))
    assert.equal(plugin.name, name)
    assert.equal(plugin.inject, undefined)
    assert.doesNotThrow(() => plugin.apply(new Proxy({}, { get() { throw new Error('unexpected service access') } })))
  })
}
