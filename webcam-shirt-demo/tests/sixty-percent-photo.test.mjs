import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveProductPhoto } from '../black-product-photo.mjs';
import { HOODIE } from '../datafiniti.mjs';

const detail = 'https://www.sixty-percent.com/products/example-hoodie_navy';
const photo = 'https://img.sixty-percent.com/_/w1200/plain/gs://forty-percent_uploads/image/2026/09/5d65194a-3416-4d7c-b0af-72e27ec39615.jpg';
const otherPhoto = photo.replace('5d65194a-3416-4d7c-b0af-72e27ec39615', 'cbddda8b-dc52-4bb5-983c-2975d732c800');
const record = {
  brand: 'MAHAGRID', name: 'EXAMPLE HOODIE', colors: ['NAVY'],
  links: ['https://sixtypercent.com/products/example-hoodie_navy'],
  retailerIds: ['sixtypercent.com-123456'], images: ['https://cdn.shopify.com/old.jpg'],
};
const product = {
  id: '123456', url: detail, title: 'EXAMPLE HOODIE', brand: { name: 'mahagrid' },
  images: [{ url: photo, color: null }],
  variants: [{ color: 'navy', options: { Size: 'S', Color: 'NAVY' } },
    { color: 'navy', options: { Size: 'M', Color: 'NAVY' }, stock: 'sold_out' }],
};

function resolveWith(response, colors = ['네이비']) {
  return resolveProductPhoto(record, '마하그리드', {
    colors, type: HOODIE,
    async fetchCatalog(url, options) {
      assert.equal(url, 'https://mcp.sixty-percent.com/mcp');
      assert.equal(options.method, 'POST');
      assert.equal(options.redirect, 'error');
      const { method, params } = JSON.parse(options.body);
      assert.equal(method, 'tools/call');
      assert.deepEqual(params, { name: 'get_product', arguments: { product_id: '123456', language: 'en' } });
      return response;
    },
  });
}

function catalogResult(result) {
  return Response.json({ jsonrpc: '2.0', id: 1, result });
}

function catalogProduct(structuredContent) {
  return catalogResult({ structuredContent });
}

test('looks up the legacy ID and uses the current retailer photo when every option is navy', async () => {
  const result = await resolveWith(catalogProduct(product));
  assert.equal(result.retailer, 'Sixtypercent');
  assert.equal(result.source, detail);
  assert.equal(result.color, 'NAVY');
  assert.equal(result.imageSource, photo);
});

test('requires an explicitly navy photo when the listing has more than one option color', async () => {
  const mixed = { ...product, variants: [...product.variants, { color: 'black', options: { Color: 'BLACK' }, stock: 'sold_out' }] };
  await assert.rejects(resolveWith(catalogProduct(mixed)), /대표 사진/);
  const tagged = { ...mixed, images: [...mixed.images, { url: otherPhoto, color: 'navy' }] };
  assert.equal((await resolveWith(catalogProduct(tagged))).imageSource, otherPhoto);
});

test('rejects mismatched retailer IDs, unsupported source URLs and different option colors', async () => {
  await assert.rejects(resolveWith(catalogProduct({ ...product, id: '222222' })), /상품번호/);
  await assert.rejects(resolveWith(catalogProduct({ ...product, url: 'https://www.sixty-percent.com/' })), /상세 주소/);
  await assert.rejects(resolveWith(catalogProduct(product), ['검정']), /색상 옵션/);
  const conflicting = { ...product, variants: [{ color: 'black', options: { Color: 'NAVY' } }] };
  await assert.rejects(resolveWith(catalogProduct(conflicting)), /색상 옵션/);
});

test('leaves out missing catalog products and blocking or unrelated responses', async () => {
  await assert.rejects(resolveWith(new Response('', { status: 403 })), /HTTP 403/);
  const missing = catalogResult({ isError: true, content: [{ type: 'text', text: 'Product not found.' }] });
  await assert.rejects(resolveWith(missing), /현행 카탈로그/);
  const externalImage = { ...product, images: [{ url: 'https://example.org/hoodie.jpg', color: 'navy' }] };
  await assert.rejects(resolveWith(catalogProduct(externalImage)), /대표 사진/);
});
