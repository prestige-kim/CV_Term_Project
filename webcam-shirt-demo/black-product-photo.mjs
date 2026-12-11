import { HOODIE, LONG_SLEEVE_TEE, SHORT_SLEEVE_TEE, SWEATER, SWEATSHIRT } from './datafiniti.mjs';

const retailers = [
  {
    host: 'haruyama365.com', alias: 'www.haruyama365.com', account: '1/0253/0381/0145',
    // These listings omit sleeve length from their titles. The reference photos show short sleeves.
    verifiedShortSleeveIds: new Set(['9994534093097', '9993625665833', '9991677542697']),
  },
  { host: 'www.solenve.com', alias: 'solenve.com', account: '1/2084/2155' },
];
const sixtyPercent = {
  host: 'www.sixty-percent.com',
  legacyHost: 'sixtypercent.com',
  catalog: 'https://mcp.sixty-percent.com/mcp',
};
const sixtyPercentHosts = new Set([
  sixtyPercent.host, sixtyPercent.legacyHost, 'sixty-percent.com', 'global.sixty-percent.com', 'www.sixtypercent.com',
]);
const sixtyPercentProductPath = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?products\/([a-z0-9][a-z0-9_-]{0,199})\/?$/i;

const colorAliases = new Map([
  ['black', ['검정', '검정색', '검은색', '블랙', '黒', 'ブラック', 'core black']],
  ['washed black', ['워시드 블랙', 'ウォッシュドブラック']],
  ['off black', ['오프블랙', 'オフブラック']],
  ['white', ['흰색', '화이트', '白', 'ホワイト', 'cloud white', 'core white', 'crystal white']],
  ['off white', ['오프화이트', 'オフホワイト']],
  ['gray', ['grey', '회색', '그레이', 'グレー']],
  ['light gray', ['light grey', '라이트그레이', '연회색', 'ライトグレー']],
  ['dark gray', ['dark grey', '다크그레이', '진회색', 'ダークグレー']],
  ['charcoal', ['charcoal gray', 'charcoal grey', '차콜', 'チャコール']],
  ['heather gray', ['heather grey', 'grey heather', 'gray heather', '헤더그레이']],
  ['navy', ['navy blue', '네이비', '남색', 'ネイビー']],
  ['blue', ['파랑', '파란색', '블루', '青', 'ブルー']],
  ['royal blue', ['로열블루', 'ロイヤルブルー']],
  ['beige', ['베이지', 'ベージュ']],
  ['red', ['빨강', '빨간색', '레드', '赤', 'レッド']],
  ['green', ['초록', '초록색', '그린', '緑', 'グリーン']],
  ['pink', ['분홍', '분홍색', '핑크', 'ピンク']],
  ['cream', ['크림', 'クリーム']],
  ['ivory', ['아이보리', 'アイボリー']],
  ['natural', ['내추럴', 'ナチュラル']],
  ['brown', ['갈색', '브라운', '茶', 'ブラウン']],
  ['yellow', ['노랑', '노란색', '옐로우', '黄色', 'イエロー']],
  ['orange', ['주황', '주황색', '오렌지', 'オレンジ']],
  ['purple', ['보라', '보라색', '퍼플', '紫', 'パープル']],
  ['olive', ['olive green', '올리브', 'オリーブ']],
  ['khaki', ['카키', 'カーキ']],
  ['burgundy', ['버건디', 'バーガンディ']],
  ['maroon', ['마룬', 'マルーン']],
  ['lavender', ['라벤더', 'ラベンダー']],
  ['mint', ['mint green', '민트', 'ミント']],
  ['teal', ['틸', 'ティール']],
].flatMap(([color, aliases]) => [[color, color], ...aliases.map((alias) => [alias, color])]));
const brands = new Map([['유니클로', 'uniqlo'], ['나이키', 'nike'], ['아디다스', 'adidas'], ['마하그리드', 'mahagrid']]);
const colorOption = /^(?:colou?r|색상|カラー)$/i;
const sizeOption = /^(?:size|사이즈|サイズ)$/i;
const longSleeve = /\blong[\s-]*sleeve(?:s|d)?\b|긴\s*팔|長袖/iu;
const sleeveless = /\bsleeveless\b|\btank[\s-]*top\b|민소매|ノースリーブ/iu;
const shortSleeve = /\b(?:short|half)[\s-]*sleeve(?:s|d)?\b|반\s*팔|半袖/iu;
const tShirt = /\bt[\s-]*shirts?\b|\btees?\b|티\s*셔츠|(?:반|긴)\s*팔\s*티|tシャツ/iu;
const hoodie = /\bhoodies?\b|\bhooded[\s-]*sweatshirts?\b|후드|パーカ|フーディ/iu;
const sweatshirt = /\bsweat[\s-]*shirts?\b|스웨트\s*셔츠|스웻\s*셔츠|맨투맨|スウェット/iu;
const sweater = /\bsweaters?\b|\bknit(?:ted)?\b|니트|스웨터|ニット|セーター/iu;
const otherGarment = /\bsweat[\s-]*pants?\b|\bjoggers?\b|\bcardigans?\b|바지|팬츠|카디건|가디건|パンツ|カーディガン/iu;
const resizeSuffix = /_(?:pico|icon|thumb|small|compact|medium|large|grande|master|\d{1,4}x\d{0,4}|x\d{1,4})(?:_crop_(?:top|center|bottom|left|right))?(?:@[23]x)?(?=\.[^.]+$)/i;

const list = (value) => Array.isArray(value) ? value : [];
const normalize = (value) => typeof value === 'string'
  ? value.normalize('NFKC').replace(/[‐‑–—]/g, '-').trim()
  : '';

export function matchesCatalogProductType(kind, type, knownShortSleeve = false) {
  if (sleeveless.test(kind) || otherGarment.test(kind)) return false;
  if (type === HOODIE) return hoodie.test(kind);
  if (type === SWEATSHIRT) return sweatshirt.test(kind) && !hoodie.test(kind);
  if (type === SWEATER) return sweater.test(kind) && !tShirt.test(kind) && !hoodie.test(kind) && !shortSleeve.test(kind);
  if (!tShirt.test(kind)) return false;
  return type === LONG_SLEEVE_TEE ? longSleeve.test(kind) && !shortSleeve.test(kind)
    : (knownShortSleeve || shortSleeve.test(kind)) && !longSleeve.test(kind);
}

export function colorKey(value) {
  const label = normalize(value).toLowerCase().replace(/^\d{1,3}[\s_-]*/, '').replace(/[\s_-]+/g, ' ');
  if (colorAliases.has(label)) return colorAliases.get(label);
  const shade = label.match(/^(light|dark|pale|deep|bright|soft|dusty) (.+)$/);
  if (!shade) return '';
  const root = colorAliases.get(shade[2]);
  return root ? `${shade[1]} ${root}` : '';
}

function httpsUrl(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  const absolute = raw.startsWith('//') ? `https:${raw}` : raw;
  if (!URL.canParse(absolute)) return null;
  const url = new URL(absolute);
  return url.protocol === 'https:' && !url.username && !url.password && !url.port ? url : null;
}

function retailerProductLinks(record, allowedColor) {
  const result = new Map();
  const offerLinks = list(record.colorOffers).flatMap((offer) =>
    allowedColor(offer?.color) ? list(offer.links) : []);
  for (const link of [...offerLinks, ...list(record.links)]) {
    const url = httpsUrl(link);
    if (!url) continue;
    const retailer = sixtyPercentHosts.has(url.hostname) ? sixtyPercent
      : retailers.find(({ host, alias }) => url.hostname === host || url.hostname === alias);
    const path = retailer === sixtyPercent ? sixtyPercentProductPath
      : /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?products\/([a-z0-9][a-z0-9-]{0,199})\/?$/i;
    const handle = url.pathname.match(path)?.[1];
    if (!retailer || !handle) continue;
    const productUrl = new URL(`/products/${handle}`, `https://${retailer.host}`);
    if (!result.has(productUrl.href)) {
      result.set(productUrl.href, { retailer, handle, productUrl, variantId: url.searchParams.get('variant') });
    }
  }
  return [...result.values()];
}

function sellerAsset(value, retailer) {
  const url = httpsUrl(value);
  if (!url) return null;
  let assetPath;
  if (url.hostname === 'cdn.shopify.com') {
    const prefix = `/s/files/${retailer.account}/`;
    if (url.pathname.startsWith(prefix)) assetPath = url.pathname.slice(prefix.length);
  } else if (url.hostname === retailer.host || url.hostname === retailer.alias) {
    const prefix = '/cdn/shop/';
    if (url.pathname.startsWith(prefix)) assetPath = url.pathname.slice(prefix.length);
  }
  if (!/^(?:files|products)\/[a-z0-9][a-z0-9._-]*\.(?:jpe?g|png|webp|avif)$/i.test(assetPath ?? '')) return null;

  const version = url.searchParams.get('v');
  const imageUrl = new URL(`/s/files/${retailer.account}/${assetPath}`, 'https://cdn.shopify.com');
  if (/^\d{1,20}$/.test(version ?? '')) imageUrl.searchParams.set('v', version);
  return {
    path: assetPath, version: imageUrl.searchParams.get('v'), imageUrl: imageUrl.href,
    fromShopifyCdn: url.hostname === 'cdn.shopify.com',
  };
}

function sameAsset(recordAsset, featuredAsset) {
  return (!recordAsset.version || !featuredAsset.version || recordAsset.version === featuredAsset.version)
    && recordAsset.path.replace(resizeSuffix, '') === featuredAsset.path.replace(resizeSuffix, '');
}

function brandKey(value) {
  const brand = normalize(value).toLowerCase();
  return brands.get(brand) ?? brand.replace(/[^\p{L}\p{N}]/gu, '');
}

function uniqloItemNumber(value) {
  return normalize(value).match(/^(?:E|NY-UNIQ-)?(\d{6})(?:[-_]\d{2,3}(?:[-_][a-z0-9]+)?)?(?:\/\d{2})?$/i)?.[1] ?? '';
}

function itemNumber(record, product, variant, brand) {
  if (brand !== 'uniqlo') return normalize(record.modelNumber) || normalize(variant.sku);
  const title = normalize(product.title);
  const description = normalize(product.description).replace(/<[^>]*>/g, ' ');
  return uniqloItemNumber(variant.sku)
    || title.match(/\b(?:style|item(?:\s+no\.?|\s+number)?)\s*[:#]?\s*E?(\d{6})\b/i)?.[1]
    || title.match(/\bE(\d{6})(?:-\d{3})?\b/i)?.[1]
    || description.match(/\b(?:item|product)\s+(?:numbers?|ids?)\s*:\s*E?(\d{6})\b/i)?.[1]
    || uniqloItemNumber(record.modelNumber);
}

function productKey(retailer, product, handle, brand, model, color) {
  if (brand === 'uniqlo' && model) return `uniqlo:${model}:${color}`;
  const identity = /^\d{1,20}$/.test(String(product.id)) ? product.id : handle;
  return `${retailer.host}:${identity}:${color}`;
}

function matchesKeyword(keyword, model, record, product, variant, brand) {
  if (!keyword) return true;
  const uniqloKeyword = brand === 'uniqlo' ? uniqloItemNumber(keyword) : '';
  if (uniqloKeyword) return uniqloKeyword === model;
  if ([model, variant.sku, record.modelNumber].some((value) => normalize(value).toLowerCase() === keyword.toLowerCase()))
    return true;
  const words = (value) => normalize(value).toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(' ') ?? '';
  const phrase = words(keyword);
  return Boolean(phrase) && [product.title, record.name].some((title) => ` ${words(title)} `.includes(` ${phrase} `));
}

function sixtyPercentImage(value) {
  const url = httpsUrl(value);
  if (url?.hostname !== 'img.sixty-percent.com') return null;
  const path = /^\/_\/w\d{2,4}\/plain\/gs(?::|%3a)\/{1,2}forty-percent_uploads\/image\/\d{4}\/\d{2}\/[a-f\d-]{36}\.(?:jpe?g|png|webp)$/i;
  return path.test(url.pathname) ? url.href : null;
}

async function fetchSixtyPercentProduct(lookup, fetchCatalog) {
  const response = await fetchCatalog(sixtyPercent.catalog, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(17000),
    headers: { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json',
      'MCP-Protocol-Version': '2025-06-18' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'get_product', arguments: { ...lookup, language: 'en' } } }),
  }).catch(() => { throw new Error('Sixtypercent 카탈로그에 연결하지 못했습니다.'); });
  if (!response.ok) throw new Error(`Sixtypercent 카탈로그 조회에 실패했습니다 (HTTP ${response.status}).`);
  const reply = await response.json().catch(() => null);
  if (reply?.jsonrpc !== '2.0' || reply.id !== 1 || !reply.result) {
    throw new Error('Sixtypercent 카탈로그 응답을 읽지 못했습니다.');
  }
  if (reply.result.isError) {
    const message = list(reply.result.content).find((entry) => entry.type === 'text')?.text;
    if (/^Product not found\b/i.test(message ?? '')) throw new Error('Sixtypercent 현행 카탈로그에 상품이 없습니다.');
    throw new Error('Sixtypercent 카탈로그에서 상품 상세를 가져오지 못했습니다.');
  }
  return reply.result.structuredContent;
}

function sixtyPercentVariantColor(variant) {
  const option = Object.entries(variant?.options ?? {}).find(([name]) => colorOption.test(name))?.[1];
  const label = normalize(option ?? variant?.color);
  const key = colorKey(label);
  return key && (variant.color == null || colorKey(variant.color) === key) ? label : '';
}

async function resolveAtSixtyPercent(record, handle, requestedBrand, allowedColor, keyword, type, fetchCatalog) {
  const retailerIds = new Set(list(record.retailerIds).flatMap((value) => {
    const match = /^([\w.-]+)-(\d{1,20})$/.exec(value);
    return match && sixtyPercentHosts.has(match[1]) ? [match[2]] : [];
  }));
  if (!retailerIds.size) throw new Error('Datafiniti 기록에 대조할 Sixtypercent 상품번호가 없습니다.');
  const lookup = retailerIds.size === 1 ? { product_id: retailerIds.values().next().value } : { handle };
  const product = await fetchSixtyPercentProduct(lookup, fetchCatalog);
  const sku = normalize(product?.id);
  if (!retailerIds.has(sku)) {
    throw new Error('Sixtypercent 상품번호가 Datafiniti 기록과 일치하지 않습니다.');
  }
  const source = httpsUrl(product.url);
  if (source?.hostname !== sixtyPercent.host || !sixtyPercentProductPath.test(source.pathname)) {
    throw new Error('Sixtypercent 상품 상세 주소를 확인하지 못했습니다.');
  }
  const brand = brandKey(product.brand?.name ?? product.brand);
  if (requestedBrand && brand !== requestedBrand) throw new Error('Sixtypercent 상품의 브랜드가 검색 응답과 다릅니다.');
  const kind = [product.title, product.category, product.sub_category].map(normalize).join(' ');
  if (!matchesCatalogProductType(kind, type)) throw new Error(`Sixtypercent 상품이 ${type}로 확인되지 않았습니다.`);
  const variants = list(product.variants).map(sixtyPercentVariantColor);
  const variantColors = new Set(variants.map(colorKey));
  const recordColors = list(record.colors).map(colorKey).filter(Boolean);
  const colors = [...new Set(variants)].filter((color) => allowedColor(color) &&
    (!recordColors.length || recordColors.includes(colorKey(color))));
  if (!colors.length) throw new Error('Sixtypercent에서 검색 조건과 일치하는 색상 옵션을 확인하지 못했습니다.');
  const model = normalize(record.modelNumber);
  if (!matchesKeyword(keyword, model, record, product, { sku }, brand)) {
    throw new Error('상품명 또는 품번이 검색 조건과 일치하지 않습니다.');
  }
  const images = list(product.images);
  for (const color of colors) {
    const key = colorKey(color);
    const tagged = images.filter((image) => colorKey(image?.color) === key);
    const singleColor = variantColors.size === 1 && images.every((image) => image?.color == null || colorKey(image.color) === key);
    const candidates = singleColor ? [...tagged, ...images.filter((image) => image?.color == null)] : tagged;
    const imageSource = candidates.map((image) => sixtyPercentImage(image?.url)).find(Boolean);
    if (imageSource) return { color, imageSource, source: source.href, itemNumber: model, retailer: 'Sixtypercent',
      productKey: `${sixtyPercent.host}:${sku}:${key}` };
  }
  throw new Error('Sixtypercent에 색상 옵션이 확인된 대표 사진이 없습니다.');
}

async function fetchProduct(productUrl) {
  const endpoint = new URL(productUrl);
  endpoint.pathname += '.js';
  const response = await fetch(endpoint, {
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  }).catch(() => { throw new Error('판매처 상품 정보 조회에 실패했습니다.'); });
  if (!response.ok) throw new Error(`판매처 상품 정보 조회에 실패했습니다 (HTTP ${response.status}).`);
  return response.json().catch(() => { throw new Error('판매처 상품 응답을 읽지 못했습니다.'); });
}

async function resolveAtRetailer(record, { retailer, handle, productUrl, variantId }, requestedBrand, allowedColor, keyword, type) {
  const recordImages = list(record.images).map((value) => sellerAsset(value, retailer)).filter(Boolean);
  if (recordImages.length === 0) throw new Error('검색 응답에서 이 판매처의 사진을 찾지 못했습니다.');

  const product = await fetchProduct(productUrl);
  if (product?.handle !== handle) throw new Error('판매처 상품 식별자가 검색 응답과 다릅니다.');
  const kind = [product.title, product.type, handle].map(normalize).join(' ');
  if (!matchesCatalogProductType(kind, type, retailer.verifiedShortSleeveIds?.has(String(product.id)))) {
    throw new Error(`판매처에서 ${type}로 확인되지 않았습니다.`);
  }
  const brand = brandKey(product.vendor);
  if (requestedBrand && brand !== requestedBrand) throw new Error('판매처 상품의 브랜드가 검색 응답과 다릅니다.');

  const options = list(product.options).map((option) => normalize(option?.name ?? option));
  const optionValue = (variant, index) => normalize(variant?.options?.[index] ?? variant?.[`option${index + 1}`]);
  const colorIndex = options.findIndex((option) => colorOption.test(option));
  if (colorIndex < 0) throw new Error('판매처 상품에서 색상 옵션을 확인할 수 없습니다.');
  const variants = list(product.variants).filter((variant) => allowedColor(optionValue(variant, colorIndex)));
  if (variants.length === 0) throw new Error('판매처 상품에 조건에 맞는 색상 옵션이 없습니다.');

  const selected = variants.find((variant) => String(variant.id) === variantId);
  const candidates = selected ? [selected, ...variants.filter((variant) => variant !== selected)] : variants;
  let primary;
  let primaryPath;
  let primaryVariant;
  let matchedKeyword = false;
  for (const variant of candidates) {
    const model = itemNumber(record, product, variant, brand);
    if (!matchesKeyword(keyword, model, record, product, variant, brand)) continue;
    matchedKeyword = true;
    const featured = sellerAsset(variant.featured_image?.src, retailer);
    if (!featured) continue;
    const matches = recordImages.filter((asset) => sameAsset(asset, featured));
    if (matches.length === 0) continue;
    const original = matches.find((asset) => asset.fromShopifyCdn && asset.path === featured.path);
    const source = new URL(productUrl);
    if (/^\d{1,20}$/.test(String(variant.id))) source.searchParams.set('variant', String(variant.id));
    const photo = {
      imageSource: original?.imageUrl ?? featured.imageUrl,
      source: source.href,
    };
    const color = optionValue(variant, colorIndex);
    const key = productKey(retailer, product, handle, brand, model, colorKey(color));
    const path = featured.path.replace(resizeSuffix, '');
    if (!primary) {
      primary = { ...photo, productKey: key, color, itemNumber: model || '' };
      primaryPath = path;
      primaryVariant = variant;
    } else if (path !== primaryPath && key === primary.productKey && color.toLowerCase() === primary.color.toLowerCase() &&
      options.every((option, index) => index === colorIndex || sizeOption.test(option)
        || (optionValue(primaryVariant, index) !== '' && optionValue(primaryVariant, index) === optionValue(variant, index)))) {
      return { ...primary, alternate: photo };
    }
  }
  if (primary) return primary;
  if (keyword && !matchedKeyword) throw new Error('상품명 또는 품번이 검색 조건과 일치하지 않습니다.');
  throw new Error('검색 응답에서 판매처가 해당 색상 옵션에 연결한 대표 사진을 찾지 못했습니다.');
}

export async function resolveProductPhoto(record, requestedBrand, { colors = [], keyword = '', type = SHORT_SLEEVE_TEE, fetchCatalog = fetch } = {}) {
  const kind = [record?.name, ...list(record?.categories)].map(normalize).join(' ');
  if (type === SHORT_SLEEVE_TEE && longSleeve.test(kind)) throw new Error('긴팔 상품은 제외했습니다.');
  if (type === LONG_SLEEVE_TEE && !longSleeve.test(kind) && shortSleeve.test(kind)) throw new Error('반팔 상품은 제외했습니다.');
  if (sleeveless.test(kind)) throw new Error('민소매 상품은 제외했습니다.');
  if (!record || !list(record.images).length) throw new Error('검색 응답에 검증할 상품 사진이 없습니다.');

  const requestedColors = new Set(colors.map(colorKey).filter(Boolean));
  const allowedColor = (label) => {
    const key = colorKey(label);
    return Boolean(key) && (colors.length === 0 || requestedColors.has(key));
  };
  const links = retailerProductLinks(record, allowedColor);
  if (links.length === 0) throw new Error('색상 옵션을 대조할 수 있는 판매처 상품 링크가 없습니다.');
  const sourceBrand = brandKey(record.canonicalBrand) || brandKey(record.brand);
  const expectedBrand = brandKey(requestedBrand) || sourceBrand;
  if (sourceBrand && sourceBrand !== expectedBrand) throw new Error('검색 결과의 브랜드가 요청한 브랜드와 다릅니다.');
  let failure;
  for (const link of links) {
    try {
      if (link.retailer === sixtyPercent) {
        return await resolveAtSixtyPercent(record, link.handle, expectedBrand, allowedColor, normalize(keyword), type, fetchCatalog);
      }
      return await resolveAtRetailer(record, link, expectedBrand, allowedColor, normalize(keyword), type);
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

export function resolveBlackProductPhoto(record, requestedBrand) {
  return resolveProductPhoto(record, requestedBrand, { colors: ['Black'] });
}
