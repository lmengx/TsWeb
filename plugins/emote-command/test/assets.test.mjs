import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { EMOTE_PRESETS } from '../ui/emotes.js';

const root = new URL('../ui/assets/game-emotes/', import.meta.url);
const pngSize = async path => {
  const bytes = await fs.readFile(new URL(path, root));
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
};

test('original game emotes preserve IDs, localized labels, categories and both frames', async () => {
  const catalog = JSON.parse(await fs.readFile(new URL('catalog.json', root), 'utf8'));
  assert.equal(catalog.version, '1.4.5.8');
  assert.equal(catalog.count, 151);
  assert.deepEqual(catalog.emotes.map(e => e.id), Array.from({ length: 151 }, (_, i) => i));
  assert.equal(new Set(catalog.emotes.map(e => e.key)).size, 151);
  assert.equal(catalog.categories.length, 7);
  assert.deepEqual([...new Set(catalog.categories.flatMap(c => c.ids))].sort((a,b) => a-b), catalog.emotes.map(e => e.id));
  assert.match(catalog.source.assemblySha256, /^[a-f0-9]{64}$/);
  assert.match(catalog.source.textureSha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(await pngSize('atlas.png'), [272, 1092]);
  assert.deepEqual(await pngSize('bubble.png'), [34, 28]);
  for (const emote of catalog.emotes) {
    assert.equal(emote.name, EMOTE_PRESETS[emote.id].name);
    assert.ok(emote.englishName);
    assert.deepEqual(await pngSize(emote.strip), [68, 28]);
    assert.equal(emote.frames.length, 2);
    emote.frames.forEach((frame, index) => {
      assert.deepEqual(frame, { x:(emote.id % 4 * 2 + index) * 34, y:(1 + Math.floor(emote.id / 4)) * 28, width:34, height:28 });
      assert.ok(frame.x + frame.width <= catalog.atlas.width);
      assert.ok(frame.y + frame.height <= catalog.atlas.height);
    });
    assert.ok(emote.categories.length);
    for (const category of emote.categories) assert.ok(catalog.categories.find(c => c.key === category)?.ids.includes(emote.id));
  }
});
