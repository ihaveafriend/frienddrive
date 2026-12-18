import assert from 'node:assert/strict';
import test from 'node:test';
import { api, startApp } from './helpers.js';

test('batch trash moves selected demo files to trash and reports partial failures', async () => {
  const app = await startApp();
  try {
    const before = await api(app.base, '/api/library');
    const ids = before.data.files.slice(0, 5).map((file) => file.id);
    assert.equal(ids.length, 5);

    const empty = await api(app.base, '/api/trash', { method: 'POST', body: JSON.stringify({ ids: [] }) });
    assert.equal(empty.response.status, 400);

    const result = await api(app.base, '/api/trash', {
      method: 'POST',
      body: JSON.stringify({ ids: [...ids, 'does-not-exist', ids[0]] }),
    });
    assert.equal(result.response.status, 200);
    assert.deepEqual([...result.data.trashed].sort(), [...ids].sort());
    assert.equal(result.data.failed.length, 1);
    assert.equal(result.data.failed[0].id, 'does-not-exist');

    const after = await api(app.base, '/api/library');
    const remaining = new Set(after.data.files.map((file) => file.id));
    for (const id of ids) assert.equal(remaining.has(id), false);
    assert.equal(after.data.files.length, before.data.files.length - 5);

    const again = await api(app.base, '/api/trash', { method: 'POST', body: JSON.stringify({ ids }) });
    assert.equal(again.data.trashed.length, 0);
    assert.equal(again.data.failed.length, 5);
  } finally {
    await app.close();
  }
});
