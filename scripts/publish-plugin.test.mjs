import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { findMissingReleaseNotes } from './publish-plugin.mjs'

test('release notes are required for new versions but not existing packages', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tsweb-release-notes-'))
  const packages = path.join(dir, 'packages')
  await mkdir(packages)
  await writeFile(path.join(packages, 'legacy-1.0.0.tgz'), '')
  try {
    assert.deepEqual(findMissingReleaseNotes([
      { name: 'legacy', version: '1.0.0' },
      { name: 'legacy', version: '1.1.0' },
      { name: 'new-plugin', version: '0.1.0', releaseNotes: '首次发布' },
    ], packages), ['legacy@1.1.0'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
