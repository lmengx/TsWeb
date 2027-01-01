import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
test('production C# policy, persistence, detector and plugin lifecycle regressions', async () => {
  const { stdout } = await promisify(execFile)('dotnet', ['run', '--project', 'plugins/risk-control/test/fixtures/Runtime.csproj', '-c', 'Release'], { timeout: 300000 });
  assert.match(stdout, /PASS:  /);
  console.log(stdout.trim());
});
