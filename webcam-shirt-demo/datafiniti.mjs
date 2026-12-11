const brandAliases = new Map([
  ['유니클로', 'UNIQLO'], ['나이키', 'Nike'], ['아디다스', 'adidas'], ['스파오', 'SPAO'], ['마하그리드', 'MAHAGRID'],
]);
export const SHORT_SLEEVE_TEE = '반팔 티셔츠';
export const LONG_SLEEVE_TEE = '긴팔 티셔츠';
export const SWEATSHIRT = '맨투맨';
export const HOODIE = '후드티';
export const SWEATER = '니트 스웨터';
const catalogTypeClauses = new Map([
  [SHORT_SLEEVE_TEE, ['(categories:"T-Shirts" OR name:"T-shirt" OR name:"short sleeve tee")']],
  [LONG_SLEEVE_TEE, [
    '(categories:"T-Shirts" OR categories:"Long Sleeve T-Shirts" OR name:"T-shirt" OR name:"tee" OR name:"긴팔티" OR name:"長袖Tシャツ")',
    '(categories:"Long Sleeve T-Shirts" OR name:"long sleeve" OR name:"long-sleeved" OR name:"긴팔" OR name:"長袖")',
  ]],
  [SWEATSHIRT, ['(categories:"Sweatshirts" OR name:"sweatshirt" OR name:"sweat shirt" OR name:"맨투맨" OR name:"スウェット")']],
  [HOODIE, ['(categories:"Hoodies" OR name:"hoodie" OR name:"hooded sweatshirt" OR name:"후드" OR name:"パーカ")']],
  [SWEATER, ['(categories:"Sweaters" OR name:"sweater" OR name:"knit pullover" OR name:"니트" OR name:"セーター")']],
]);
export const productTypes = new Set(catalogTypeClauses.keys());
const darkGray = ['Dark Gray', 'Dark Grey', 'Charcoal', 'Charcoal Gray', 'Charcoal Grey'];
const colorGroups = [
  [['검정', '검정색', '검은색', '블랙', 'Black'], ['Black', 'Core Black']],
  [['흰색', '화이트', 'White'], ['White', 'Cloud White', 'Core White', 'Crystal White']],
  [['회색', '그레이', 'Gray', 'Grey'], ['Gray', 'Grey', 'Light Gray', 'Light Grey', 'Heather Gray', 'Heather Grey',
    'Gray Heather', 'Grey Heather', ...darkGray]],
  [['다크그레이', '다크 그레이', '진회색', ...darkGray], darkGray],
  [['네이비', 'Navy'], ['Navy', 'Navy Blue']],
  [['파랑', '블루', 'Blue'], ['Blue', 'Light Blue', 'Dark Blue', 'Royal Blue']],
  [['베이지', 'Beige'], ['Beige']],
  [['빨강', '레드', 'Red'], ['Red']],
  [['초록', '그린', 'Green'], ['Green']],
  [['분홍', '분홍색', '핑크', 'Pink'], ['Pink']],
];
const colorAliases = new Map(colorGroups.flatMap(([labels, terms]) =>
  labels.map((label) => [label.toLowerCase(), terms])));

const list = (value) => Array.isArray(value) ? value : [];
const str = (value) => typeof value === 'string' ? value.trim() : '';
const strings = (value) => [...new Set(list(value).map(str).filter(Boolean))];
const printFeature = /graphic|letter|logo|pattern|print|design|artwork|그래픽|로고|프린트|패턴|디자인/i;

function urls(value) {
  return strings(value).filter((item) => {
    if (!URL.canParse(item)) return false;
    const url = new URL(item);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
  });
}

function providerError(message, status = 502) {
  return Object.assign(new Error(message), { status });
}

export function datafinitiBrand(brand) {
  return brandAliases.get(brand) ?? brand;
}

export function productColorTerms(color) {
  return color ? colorAliases.get(color.toLowerCase()) ?? [color] : [];
}

export function datafinitiRequest({ brand, color, keyword, type = SHORT_SLEEVE_TEE }, limit) {
  const quotedBrand = JSON.stringify(datafinitiBrand(brand));
  const clauses = [`(brand:${quotedBrand} OR canonicalBrand:${quotedBrand})`];
  const colors = productColorTerms(color).map((color) => JSON.stringify(color));
  if (colors.length) {
    const alternatives = colors.join(' OR ');
    clauses.push(`(colors:(${alternatives}) OR prices.color:(${alternatives}))`);
  }
  clauses.push(...catalogTypeClauses.get(type));
  if (keyword) {
    const uniqloNumber = datafinitiBrand(brand).toLowerCase() === 'uniqlo'
      ? keyword.match(/^E?(\d{6})(?:[-_]\d{2,3})?(?:\/\d{2})?$/i)?.[1] : undefined;
    const terms = uniqloNumber ? [uniqloNumber, `E${uniqloNumber}`, keyword] : [keyword];
    clauses.push(`(${strings(terms).flatMap((term) => {
      const quoted = JSON.stringify(term);
      return [`name:${quoted}`, `manufacturerNumber:${quoted}`];
    }).join(' OR ')})`);
  }
  const query = clauses.join(' AND ');
  if (limit > 10) {
    const url = new URL('https://api.datafiniti.co/v4/products/paginate');
    url.searchParams.set('page', '1');
    url.searchParams.set('limit', String(limit));
    return { url, body: { query } };
  }
  return {
    url: new URL('https://api.datafiniti.co/v4/products/search'),
    body: {
      query,
      num_records: limit,
      format: 'json',
      download: false,
    },
  };
}

export function datafinitiRows(data) {
  const noRecords = data?.num_found === 0 && data.records === undefined;
  if (!data || typeof data !== 'object' || Array.isArray(data)
      || data.error || !Number.isInteger(data.num_found) || data.num_found < 0
      || (!noRecords && !Array.isArray(data.records))) {
    throw providerError('Datafiniti 검색 응답 형식을 확인해 주세요.');
  }
  return list(data.records).map((item) => ({
    id: str(item?.id), name: str(item?.name), brand: str(item?.brand), canonicalBrand: str(item?.canonicalBrand),
    categories: strings(item?.categories), colors: strings(item?.colors), updated: str(item?.dateUpdated),
    modelNumber: str(item?.manufacturerNumber), gtins: strings(item?.gtins), retailerIds: strings(item?.websiteIDs),
    printText: strings([
      ...list(item?.descriptions).map((description) => description?.value),
      ...list(item?.features).flatMap((feature) => printFeature.test(str(feature?.key))
        ? [...list(feature.value), str(feature.value)] : []),
    ]),
    images: urls([...list(item?.primaryImageURLs), ...list(item?.imageURLs)]),
    links: urls(item?.sourceURLs),
    colorOffers: list(item?.prices).flatMap((offer) => {
      const color = str(offer?.color);
      const links = urls(offer?.sourceURLs);
      return color && links.length ? [{ color, links }] : [];
    }),
  }));
}

export async function fetchDatafiniti(input, limit) {
  const key = str(process.env.DATAFINITI_API_KEY);
  if (!key) throw providerError('DATAFINITI_API_KEY 환경 변수에 API 키를 설정해 주세요.', 503);

  const { url, body } = datafinitiRequest(input, limit);
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  }).catch(() => {
    throw providerError('datafiniti에 연결하지 못했습니다. 네트워크 연결이나 요청 시간 제한을 확인해 주세요.');
  });
  if (!response.ok) throw providerError(`datafiniti HTTP ${response.status}`);
  return response.json().catch(() => { throw providerError('datafiniti의 JSON 응답을 읽지 못했습니다.'); });
}

export async function searchDatafiniti(input, limit = 8) {
  const data = await fetchDatafiniti(input, limit);
  const rows = datafinitiRows(data);
  return { reportedMatches: data.num_found, returnedRecords: rows.length, records: rows.slice(0, limit) };
}
