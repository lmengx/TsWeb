import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { verifyPassword } from '../../accounts/index.js';

test('installer accepts six characters and keeps password validation boundaries', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tsweb-password-policy-'));
  try {
    await fs.mkdir(path.join(directory, 'plugins/accounts'), { recursive: true });
    await fs.copyFile(new URL('../runtime/account-tool.mjs', import.meta.url), path.join(directory, 'account-tool.mjs'));
    await fs.writeFile(path.join(directory, 'package.json'), '{"type":"module"}');
    await fs.writeFile(path.join(directory, 'plugins/accounts/index.js'), `export { hashPassword } from ${JSON.stringify(new URL('../../accounts/index.js', import.meta.url).href)};`);
    const invoke = request => spawnSync(process.execPath, ['account-tool.mjs'], {
      cwd: directory, encoding: 'utf8', input: JSON.stringify(request),
    });
    for (const password of ['abc12', 'a'.repeat(129), 'abc\n123', 'abc\r123', 'abc\0xyz']) {
      const result = invoke({ action: 'seed', password });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /Password must be 6-128 characters/);
    }
    const created = invoke({ action: 'seed', password: 'Terra6', serverId: 'test', restPort: 7879, restToken: 'test-only' });
    assert.equal(created.status, 0, created.stderr);
    const accountFile = path.join(directory, 'data/accounts/accounts.json');
    const initial = JSON.parse(await fs.readFile(accountFile, 'utf8')).admin;
    assert.equal(verifyPassword('Terra6', initial.passwordHash), true);
    const changed = invoke({ action: 'password', password: 'a'.repeat(128) });
    assert.equal(changed.status, 0, changed.stderr);
    const updated = JSON.parse(await fs.readFile(accountFile, 'utf8')).admin;
    assert.notEqual(updated.sessionVersion, initial.sessionVersion);
    assert.equal(verifyPassword('a'.repeat(128), updated.passwordHash), true);
    const sixAgain = invoke({ action: 'password', password: 'Moon42' });
    assert.equal(sixAgain.status, 0, sixAgain.stderr);
    assert.equal(JSON.parse(await fs.readFile(path.join(directory, 'credentials.json'), 'utf8')).password, 'Moon42');
    const plugin = await fs.readFile(new URL('../plugin/InstallerPlugin.cs', import.meta.url), 'utf8');
    assert.match(plugin, /password\.Length is < 6 or > 128/);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
