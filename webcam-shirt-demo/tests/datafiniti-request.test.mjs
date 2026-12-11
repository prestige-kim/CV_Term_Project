import assert from 'node:assert/strict';
import test from 'node:test';
import { datafinitiRequest, HOODIE } from '../datafiniti.mjs';

test('uses official pagination above the search limit without changing the query', () => {
  const query = { brand: '마하그리드', color: '네이비', keyword: '', type: HOODIE };
  const preview = datafinitiRequest(query, 10);
  const expanded = datafinitiRequest(query, 35);
  assert.equal(preview.url.href, 'https://api.datafiniti.co/v4/products/search');
  assert.equal(preview.body.num_records, 10);
  assert.equal(preview.body.download, false);
  assert.equal(expanded.url.href, 'https://api.datafiniti.co/v4/products/paginate?page=1&limit=35');
  assert.deepEqual(expanded.body, { query: preview.body.query });
});
