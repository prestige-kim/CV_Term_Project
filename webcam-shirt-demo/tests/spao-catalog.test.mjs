import assert from 'node:assert/strict';
import test from 'node:test';
import { SHORT_SLEEVE_TEE } from '../datafiniti.mjs';
import { searchSpaoOffers } from '../spao-catalog.mjs';

const whiteTee = { brand: '스파오', color: '흰색', type: SHORT_SLEEVE_TEE };
const originalNumber = '2605001125';
const whiteWearing = 'r/image/item/2026-05-20/a0eceac5-567d-4fea-9c97-0fa83b6d4170.jpg';
const whiteFlat = 'r/image/item/2026-05-12/white.jpg';
const navyFlat = 'r/image/item/2026-05-12/navy.jpg';

function listing(itemNo, itemName) {
  return { itemNo, itemName, lowerVendNo: 'LV26000002' };
}

function listings(items) {
  return Response.json({ resultCode: '200', data: { srchOutCome: { item: { list: items } } } });
}

function detail(item, modelNo, withWhitePhoto) {
  const images = [
    { imageOptionRelNo: 'navy', imagePath: navyFlat, representYn: 'Y' },
    ...(withWhitePhoto ? [{ imageOptionRelNo: 'white', imagePath: whiteFlat, representYn: 'N' }] : []),
  ];
  return new Response(`<script>\n_state.itemDetail = ${JSON.stringify({
    itemMain: {
      ...item, modelNo, colorOptions: [
        { itemOptionName: '(59)Navy', itemOptionNo: 'navy' },
        { itemOptionName: '(10)White', itemOptionNo: 'white' },
      ],
    },
    category: { smallClassDispCategoryName: '반팔티' },
    images: { uitemImages: images, itemImages: [{ imagePath: whiteWearing, representYn: 'Y' }] },
  })};\n</script>`);
}

test('preserves original SPAO model, ranks by printed text, and keeps separate white tee alternatives', async (t) => {
  const original = listing(originalNumber, 'NANTUCKET 74 반팔티_SPRPG24C62');
  const relaunch = listing('2606006637', 'NANTUCKET 74 반팔티 (SPRPG24C62 RE)_SPRPG37C62');
  const alternative = listing('2606010219', '부산투어 반팔티_SPRPGA9C74');
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input);
    if (url.pathname === '/v1/search/keyword/item/api') {
      assert.equal(url.searchParams.get('colorMgmt'), '0000001');
      return listings(url.searchParams.get('q') === '74' ? [relaunch, alternative] : [alternative]);
    }
    assert.equal(url.searchParams.get('itemNo'), originalNumber);
    return detail(original, 'SPRPG24C62', true);
  });

  const { offers, officialSearch } = await searchSpaoOffers({ ...whiteTee, printHint: '74' });
  assert.deepEqual(offers.map(({ productId, printEvidence }) => [productId, printEvidence]), [
    [alternative.itemNo, undefined], [original.itemNo, 'catalog_text'],
  ]);
  assert.equal(new URL(officialSearch).searchParams.get('color'), '0000001');
  const originalReference = await offers[1].resolve();
  assert.equal(originalReference.itemNumber, 'SPRPG24C62');
  assert.equal(originalReference.color, '10 WHITE');
  assert.equal(new URL(originalReference.primary.imageSource).pathname, '/' + whiteWearing);
  assert.equal(new URL(originalReference.alternate.imageSource).pathname, '/' + whiteFlat);
});

test('rejects a multi-color listing when its requested color has no linked photo', async (t) => {
  const alternative = listing('2606010219', '부산투어 반팔티_SPRPGA9C74');
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input);
    if (url.pathname === '/v1/search/keyword/item/api') return listings([alternative]);
    if (url.searchParams.get('itemNo') === originalNumber) return new Response(null, { status: 404 });
    return detail(alternative, 'SPRPGA9C74', false);
  });

  const { offers } = await searchSpaoOffers(whiteTee);
  assert.equal(offers.length, 1);
  await assert.rejects(offers[0].resolve(), /색상에 연결된 상품 사진/);
});
