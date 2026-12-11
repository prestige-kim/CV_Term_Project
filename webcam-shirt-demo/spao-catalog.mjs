import { colorKey, matchesCatalogProductType } from './black-product-photo.mjs';
import { datafinitiBrand, productColorTerms, SHORT_SLEEVE_TEE } from './datafiniti.mjs';
import { matchesPrintHint } from './product-print-hint.mjs';

const origin = 'https://www.spao.com';
const imageOrigin = 'https://spao-item.elandrs.com';
const originalNantucket = {
  itemNo: '2605001125', lowerVendNo: 'LV26000002', modelNo: 'SPRPG24C62',
  itemName: 'NANTUCKET 74 반팔티_SPRPG24C62',
  whiteWearingPhoto: 'r/image/item/2026-05-20/a0eceac5-567d-4fea-9c97-0fa83b6d4170.jpg',
};

async function fetchSpao(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`스파오 공식몰 HTTP ${response.status}`);
  return response;
}

function titleWithoutModel(name) {
  return name.replace(/_[A-Z0-9]+$/i, '').trim();
}

function officialImage(path) {
  if (typeof path !== 'string' || !/^r\/image\/(?:item|oa)\/[\w/-]+\.(?:jpe?g|png|webp)$/i.test(path)) return '';
  return new URL('/' + path, imageOrigin).href;
}

async function searchListings(term, onlyWhite) {
  const url = new URL('/v1/search/keyword/item/api', origin);
  url.search = new URLSearchParams({ q: term, page: '1', size: '20', infinity: 'true' });
  if (onlyWhite) url.searchParams.set('colorMgmt', '0000001');
  const payload = await (await fetchSpao(url)).json();
  const items = payload?.data?.srchOutCome?.item?.list;
  if (payload?.resultCode !== '200' || !Array.isArray(items)) throw new Error('스파오 공식몰 검색 응답 형식을 확인하지 못했습니다.');
  return items;
}

function productPage(item) {
  if (!/^\d{10}$/.test(item.itemNo) || !/^LV\d{8}$/.test(item.lowerVendNo)) return '';
  const url = new URL('/i/item', origin);
  url.search = new URLSearchParams({ itemNo: item.itemNo, lowerVendNo: item.lowerVendNo });
  return url.href;
}

async function resolveOffer(source, item, allowedColors) {
  const html = await (await fetchSpao(source)).text();
  const encoded = html.match(/^\s*_state\.itemDetail\s*=\s*(\{[^\r\n]+\});/m)?.[1];
  if (!encoded) throw new Error('공식 상품 상세의 옵션 정보를 확인하지 못했습니다.');
  const detail = JSON.parse(encoded);
  const main = detail.itemMain;
  if (main?.itemNo !== item.itemNo || !/^[A-Z0-9-]+$/i.test(main.modelNo ?? '')
      || (item.modelNo && main.modelNo !== item.modelNo)
      || !matchesCatalogProductType(`${titleWithoutModel(main.itemName ?? '')} ${detail.category?.smallClassDispCategoryName ?? ''}`, SHORT_SLEEVE_TEE)) {
    throw new Error('공식 상품 상세의 품번과 반팔 티셔츠 종류를 확인하지 못했습니다.');
  }

  // 공식몰이 색상칩을 바꿀 때 사용하는 옵션 번호와 사진의 관계를 그대로 적용한다.
  const options = main.colorOptions ?? [];
  const images = detail.images?.uitemImages ?? [];
  const gallery = detail.images?.itemImages ?? [];
  for (const option of options) {
    const label = option.itemOptionName?.match(/^\(([A-Z0-9]{2})\)\s*(.+)$/i);
    if (!label) continue;
    const color = colorKey(label[2]);
    if (!color || (allowedColors.size && !allowedColors.has(color))) continue;
    const linked = images.filter((image) => image.imageOptionRelNo === option.itemOptionNo);
    const primaryImage = linked.find((image) => image.representYn === 'Y') ?? linked[0]
      ?? (options.length === 1 ? gallery.find((image) => image.representYn === 'Y') : undefined);
    const imageSource = officialImage(primaryImage?.imagePath);
    if (!imageSource) continue;

    const flat = { source, imageSource };
    const wearingPath = color === 'white' && item.whiteWearingPhoto
      && gallery.find((image) => image.imagePath === item.whiteWearingPhoto)?.imagePath;
    const wearing = officialImage(wearingPath);
    return { itemNumber: main.modelNo, color: `${label[1]} ${label[2].toUpperCase()}`,
      primary: wearing ? { source, imageSource: wearing } : flat, alternate: wearing ? flat : undefined };
  }
  throw new Error('선택한 공식 색상에 연결된 상품 사진을 확인하지 못했습니다.');
}

function offerFor(item, query, allowedColors) {
  const source = productPage(item);
  const name = titleWithoutModel(item.itemName ?? '');
  if (!source || !matchesCatalogProductType(name, SHORT_SLEEVE_TEE)) return null;
  return { provider: 'official', productId: item.itemNo, name, brand: '스파오',
    printEvidence: matchesPrintHint(query.printHint ?? '', [name]) ? 'catalog_text' : undefined,
    resolve: () => resolveOffer(source, item, allowedColors) };
}

export async function searchSpaoOffers(query) {
  if (datafinitiBrand(query.brand).toLowerCase() !== 'spao' || query.type !== SHORT_SLEEVE_TEE) return { offers: [] };
  const allowedColors = new Set(productColorTerms(query.color).map(colorKey).filter(Boolean));
  if (query.color && !allowedColors.size) return { offers: [] };
  const onlyWhite = allowedColors.size === 1 && allowedColors.has('white');
  const keyword = query.keyword?.trim() ?? '';
  const printHint = query.printHint?.trim() ?? '';
  const term = keyword || '반팔티';
  const home = new URL('/s/srch', origin);
  home.searchParams.set('q', term);
  if (onlyWhite) home.searchParams.set('color', '0000001');

  // 품절된 구형 품번은 공식 검색에서 재출시 품번으로 대체된다. 원품 상세를 직접 대조한다.
  const canUseOriginal = (!allowedColors.size || allowedColors.has('white'))
    && (!keyword || originalNantucket.itemName.toLowerCase().includes(keyword.toLowerCase()));
  const originalOffer = canUseOriginal ? offerFor(originalNantucket, query, allowedColors) : null;
  const [general, focused, original] = await Promise.allSettled([
    searchListings(term, onlyWhite),
    printHint && printHint !== term ? searchListings(printHint, onlyWhite) : [],
    originalOffer?.resolve(),
  ]);
  const originalResolved = original.value;
  const focusedMatches = (focused.value ?? []).filter((item) =>
    matchesPrintHint(printHint, [titleWithoutModel(item.itemName ?? '')]));
  const offers = new Map();
  for (const item of [...(general.value ?? []), ...focusedMatches]) {
    if (item.itemNo === originalNantucket.itemNo && originalResolved) continue;
    if (originalResolved && item.itemName?.includes(`(${originalNantucket.modelNo} RE)`)) continue;
    if (offers.has(item.itemNo)) continue;
    const offer = offerFor(item, query, allowedColors);
    if (offer) offers.set(item.itemNo, offer);
  }
  const results = [...offers.values()];
  if (originalResolved) results.splice(3, 0, { ...originalOffer, resolve: () => originalResolved });
  if (general.status === 'rejected' && !results.length) throw general.reason;
  return { offers: results, officialSearch: home.href };
}
