import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Context } from '@deepseek-ai/cordis';
import { TshockService } from '../index.js';

async function fixture(run) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    setTimeout(() => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ itemId: url.searchParams.get('itemId'), scope: url.searchParams.get('scope') }));
    }, url.pathname === '/slow' ? 200 : 0);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await run(new TshockService(new Context()), { host: '127.0.0.1', port: server.address().port, token: 'test' });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

test('REST GET enforces its per-request timeout and a retry can use a longer budget', async () => {
  await fixture(async (service, server) => {
    await assert.rejects(service.fetchFor(server, '/slow', {}, { timeoutMs: 30 }), error => {
      assert.equal(error.type, 'timeout');
      assert.match(error.message, /0\.03秒/);
      return true;
    });
    const result = await service.fetchFor(server, '/slow', { itemId: 42, scope: 'all' }, { timeoutMs: 2000 });
    assert.equal(result.ok, true);
    assert.equal(result.data.itemId, '42');
    assert.equal(result.data.scope, 'all');
  });
});

test('REST GET retains the default request contract without timeout options', async () => {
  await fixture(async (service, server) => {
    const result = await service.fetchFor(server, '/fast', { itemId: 42, scope: 'online' });
    assert.equal(result.status, 200);
    assert.equal(result.data.scope, 'online');
  });
});
