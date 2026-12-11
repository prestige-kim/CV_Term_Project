import assert from 'node:assert/strict';
import test from 'node:test';
import { HOODIE } from '../datafiniti.mjs';
import { searchMahagridOffers } from '../mahagrid-catalog.mjs';

function listing(id, name) {
  return `<a href="/product/detail.html?product_no=${id}&amp;cate_no=24"><span>${name}</span></a>`;
}

for (const printHint of ['DESIGN STUDIO', 'COLLEGE LOGO STUDIO']) {
  test(`prioritizes the navy hoodie beyond the broad cap for ${printHint}`, async () => {
    const exact = listing(1998, 'COLLEGE LOGO HOODIE[NAVY]');
    const broad = Array.from({ length: 24 }, (_, i) => listing(3000 + i, `HOODIE ${i} [NAVY]`)).join('') + exact;
    const searchTerms = [];
    const { offers } = await searchMahagridOffers({ brand: '마하그리드', type: HOODIE, color: '네이비', printHint },
      async (url) => {
        const { searchParams } = new URL(url);
        const term = searchParams.get('keyword');
        if (term) searchTerms.push(term);
        if (term === 'COLLEGE LOGO HOODIE Navy') return exact;
        if (term === `${printHint} Navy`) return listing(4870, 'DESIGN STUDIO HOODIE [BLACK]');
        if (term === 'HOODIE Navy') return broad;
        assert.equal(searchParams.get('product_no'), '1998');
        return `<meta property="og:title" content="COLLEGE LOGO HOODIE[NAVY]">
          <meta property="og:image" content="https://mahagrid.com/web/product/big/202108/front.jpg">
          <ul option_title="COLOR"><li option_value="네이비"></li></ul>
          <tr><th><span>Code</span></th><td><span>MG2ESMM401A</span></td></tr>`;
      });

    assert.deepEqual(searchTerms, ['COLLEGE LOGO HOODIE Navy', `${printHint} Navy`, 'HOODIE Navy']);
    assert.equal(offers.length, 24);
    assert.equal(offers[0].productId, '1998');
    assert.equal(offers[0].printEvidence, 'verified_reference');
    assert.equal(offers.filter((offer) => offer.productId === '1998').length, 1);
    assert.ok(offers.every((offer) => offer.productId !== '4870'));
    const { color, itemNumber, primary } = await offers[0].resolve();
    assert.equal(color, '네이비');
    assert.equal(itemNumber, 'MG2ESMM401A');
    assert.equal(primary.imageSource, 'https://mahagrid.com/web/product/big/202108/front.jpg');
  });
}
