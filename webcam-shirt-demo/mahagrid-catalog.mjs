import { colorKey, matchesCatalogProductType } from './black-product-photo.mjs';
import { datafinitiBrand, HOODIE, productColorTerms, SWEATER, SWEATSHIRT } from './datafiniti.mjs';
import { matchesPrintHint } from './product-print-hint.mjs';

const origin = 'https://mahagrid.com';
const shopWords = new Map([[HOODIE, 'HOODIE'], [SWEATSHIRT, 'SWEATSHIRT'], [SWEATER, 'KNIT']]);
const maxOffers = 24;
// The official front photo reads MAHAGRID / DESIGN / STUDIO, which is absent from the listing name.
const collegeLogo = {
  id: '1998',
  name: 'COLLEGE LOGO HOODIE',
  color: 'navy',
  print: 'MAHAGRID DESIGN STUDIO 마하그리드 디자인 스튜디오 주황색 로고',
  clue: /\b(?:design\s+studio|college\s+logo\s+studio)\b|디자인\s*스튜디오|주황색\s*로고/i,
};

function plain(value) {
  return value.replace(/&(?:amp|quot|nbsp|#39);/g, (entity) => ({
    '&amp;': '&', '&quot;': '"', '&nbsp;': ' ', '&#39;': "'",
  })[entity]).trim();
}

function titleColor(title) {
  const label = title.match(/\[([^\]]+)\]\s*$/)?.[1] || title.match(/\(([^)]+)\)\s*$/)?.[1];
  return colorKey(label);
}

async function fetchPage(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`마하그리드 공식몰 HTTP ${response.status}`);
  return response.text();
}

function productImage(html) {
  for (const [, value] of html.matchAll(/<meta\s+property="og:image"\s+content="([^"]+)"[^>]*>/gi)) {
    const url = new URL(plain(value), origin);
    if (url.origin === origin && !url.username && !url.password &&
        /^\/web\/product\/big\/[\w/-]+\.(?:jpe?g|png|webp)$/i.test(url.pathname)) return url.href;
  }
  return '';
}

async function resolveOffer(source, type, allowedColors, getPage) {
  const html = await getPage(source);
  const name = plain(html.match(/<meta\s+property="og:title"\s+content="([^"]+)"/i)?.[1] ?? '');
  const colorBlock = html.match(/<ul\b[^>]*\boption_title="(?:color|색상)"[^>]*>([\s\S]*?)<\/ul>/i)?.[1] ?? '';
  const options = [...colorBlock.matchAll(/\boption_value="([^"]+)"/gi)].map(([, value]) => plain(value));
  const variantColor = titleColor(name) || (options.length === 1 ? colorKey(options[0]) : '');
  const color = options.find((option) => variantColor && colorKey(option) === variantColor);
  const imageSource = productImage(html);
  if (!matchesCatalogProductType(name, type) || !color || (allowedColors.size && !allowedColors.has(variantColor)) || !imageSource)
    throw new Error('공식몰에서 상의 종류·색상·대표 사진을 함께 확인하지 못했습니다.');
  const itemNumber = html.match(/>\s*Code\s*<\/span>\s*<\/th>\s*<td>\s*<span\b[^>]*>\s*([A-Z0-9-]+)\s*<\/span>/i)?.[1] ?? '';
  return { color, itemNumber, primary: { source, imageSource } };
}

function searchUrl(terms) {
  const search = new URL('/product/search.html', origin);
  search.searchParams.set('keyword', terms.filter(Boolean).join(' '));
  return search.href;
}

export async function searchMahagridOffers(query, getPage = fetchPage) {
  const category = shopWords.get(query.type);
  if (!category || datafinitiBrand(query.brand).toLowerCase() !== 'mahagrid') return { offers: [] };

  const colors = productColorTerms(query.color);
  const allowedColors = new Set(colors.map(colorKey).filter(Boolean));
  const hint = (query.printHint || '').normalize('NFKC');
  const keyword = (query.keyword || '').normalize('NFKC');
  const broadSearch = searchUrl([category, colors[0]]);
  const searches = new Set();
  if (query.type === HOODIE && (!allowedColors.size || allowedColors.has(collegeLogo.color)) &&
      (collegeLogo.clue.test(hint) || collegeLogo.clue.test(keyword))) {
    searches.add(searchUrl([collegeLogo.name, colors[0]]));
  }
  const clue = keyword || hint;
  if (clue) searches.add(searchUrl([clue, colors[0]]));
  searches.add(broadSearch);
  const pages = await Promise.allSettled([...searches].map(getPage));
  if (pages.every((page) => page.status === 'rejected')) throw pages[0].reason;

  const offers = new Map();
  for (const page of pages) {
    if (page.status !== 'fulfilled') continue;
    for (const [, id, label] of page.value.matchAll(/<a href="\/product\/detail\.html\?product_no=(\d{1,10})(?:&amp;|&)[^"]*"[^>]*>\s*<span\b[^>]*>([^<]+)<\/span>\s*<\/a>/gi)) {
      const name = plain(label);
      const listedColor = titleColor(name);
      if (offers.has(id) || !matchesCatalogProductType(name, query.type) ||
          (listedColor && allowedColors.size && !allowedColors.has(listedColor))) continue;
      const source = new URL('/product/detail.html', origin);
      source.searchParams.set('product_no', id);
      let printEvidence;
      if (matchesPrintHint(hint, [name])) printEvidence = 'catalog_text';
      if (id === collegeLogo.id && collegeLogo.clue.test(hint) && matchesPrintHint(hint, [name, collegeLogo.print]))
        printEvidence = 'verified_reference';
      offers.set(id, { provider: 'official', productId: id, name, brand: '마하그리드', printEvidence,
        resolve: () => resolveOffer(source.href, query.type, allowedColors, getPage) });
      if (offers.size >= maxOffers) break;
    }
    if (offers.size >= maxOffers) break;
  }
  return { offers: [...offers.values()], officialSearch: broadSearch };
}
