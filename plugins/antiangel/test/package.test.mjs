import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'

for (const [name, tag, dll] of [
  ['compat1456', '版本兼容', 'Compat1456.dll'],
  ['connection-guard', '漏洞修复', 'ConnectionGuard.dll'],
  ['antiangel', '反作弊', 'antiangel.dll'],
]) {
  test(`${name}: headless market contract`, async () => {
    const root = new URL(`../../${name}/`, import.meta.url)
    const pkg = JSON.parse(await fs.readFile(new URL('package.json', root), 'utf8'))
    assert.equal(pkg.name, name)
    assert.equal(pkg.tsweb.accessApi, 1)
    assert.equal(pkg.tsweb.bundled, false)
    assert.equal(pkg.tsweb.autoload, true)
    assert.deepEqual(pkg.tsweb.tags, [tag])
    assert.deepEqual(pkg.tsweb.dll, [`./plugin/${dll}`])
    for (const key of ['client', 'clientApi', 'styles']) assert.equal(pkg.tsweb[key], undefined)
    assert.ok(pkg.releaseNotes.trim())
    const plugin = await import(new URL('index.js', root))
    assert.equal(plugin.name, name)
    assert.equal(plugin.inject, undefined)
    assert.doesNotThrow(() => plugin.apply(new Proxy({}, { get() { throw new Error('Unexpected service dependency') } })))
  })
}
