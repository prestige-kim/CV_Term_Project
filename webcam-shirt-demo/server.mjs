import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { colorKey, resolveProductPhoto } from './black-product-photo.mjs';
import { datafinitiBrand, productColorTerms, searchDatafiniti, productTypes, SHORT_SLEEVE_TEE } from './datafiniti.mjs';
import { matchesPrintHint } from './product-print-hint.mjs';
import { searchMahagridOffers } from './mahagrid-catalog.mjs';
import { searchSpaoOffers } from './spao-catalog.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const assets = resolve(root, '../data/UNIQLO');
const store = resolve(process.env.SHIRT_STORE || join(root, 'store'));
const photos = join(store, 'photos');
const catalogPath = join(store, 'catalog.json');
const productStore = join(store, 'product-search');
const productSearchPath = join(productStore, 'current.json');
const productRecordLimit = Number(process.env.DATAFINITI_RECORD_LIMIT || 10);
if (!Number.isInteger(productRecordLimit) || productRecordLimit < 1 || productRecordLimit > 50) {
  throw new Error('DATAFINITI_RECORD_LIMIT should be an integer between 1 and 50.');
}
const productImageLimit = 8;
const port = Number(process.env.PORT || 4173);
const maximumImageBytes = 6 * 1024 * 1024;
const photoExtensions = new Map([['image/jpeg', '.jpg'], ['image/png', '.png'], ['image/webp', '.webp']]);
const userAgent = process.env.SHIRT_WIKIMEDIA_USER_AGENT || 'ShirtReferenceDemo/1.0 (local university computer vision demo)';
const catalog = new Map();
const searches = new Map();

const tetraland = {
  id: 'tetraland-481514-08',
  productId: '481514',
  name: '유니클로 UTGP2025 × Tate Modern · TETRALAND',
  brand: '유니클로',
  color: '08 DARK GRAY',
  type: '반팔 티셔츠',
  source: 'https://www.uniqlo.com/au/en/products/E481514-000/00',
  imageSource: 'https://image.uniqlo.com/UQ/ST3/WesternCommon/imagesgoods/481514/sub/goods_481514_sub14_3x4.jpg?width=1200',
  image: '/api/photo/tetraland-front',
};
const tetralandScope = 'demo-tetraland';
const liveScope = 'demo-live';
const yaleId = 'yale-2517087-navy';
const spaoId = 'spao-sprpg24c62-white';
const yalePhotoId = yaleId + '-captured';
const liveReferenceDirectory = join(store, 'demo-reference');
const yalePhotoPath = join(liveReferenceDirectory, yalePhotoId + '.png');
const liveProducts = [
  {
    id: spaoId, productId: 'SPRPG24C62', brand: '스파오',
    name: '스파오 NANTUCKET 74 반팔티', color: '화이트',
    source: 'https://www.musinsa.com/products/6149970',
    officialSource: 'https://www.spao.com/i/item?itemNo=2605001125&lowerVendNo=LV26000002',
    imageSource: 'https://image.msscdn.net/thumbnails/images/goods_img/20260318/6149970/6149970_17751951159202_big.jpg?w=1200',
    wornSource: 'https://spao-item.elandrs.com/r/image/item/2026-05-20/a0eceac5-567d-4fea-9c97-0fa83b6d4170.jpg',
  },
  {
    id: yaleId, productId: '2517087', brand: 'YALE',
    name: 'YALE 유니버시티 댄 반팔 티셔츠', color: '네이비/레드',
    source: 'https://www.29cm.co.kr/products/2517087',
    imageSource: 'https://image.msscdn.net/thumbnails/images/goods_img/20210304/1827196/1827196_17424346502921_big.jpg?w=1200',
  },
];

const sampleCatalog = [
  { id: 'sample-black', name: '유니클로 U 크루넥 · 블랙', title: 'UNIQLO U 465186', photo: 'front_465186_09_black.jpg', group: 'UQ_CREW_SS', item: '465186', color: '09' },
  { id: 'sample-white', name: '유니클로 AIRism · 화이트', title: 'UNIQLO U 465185', photo: 'front_465185_00_white.jpg', group: 'UQ_AIRISM_OS', item: '465185', color: '00' },
  { id: 'sample-gray', name: '유니클로 AIRism · 그레이', title: 'UNIQLO U 471620', photo: 'front_471620_07_gray.jpg', group: 'UQ_AIRISM_OS', photoSource: 'https://image.uniqlo.com/UQ/ST3/AsianCommon/imagesgoods/471620/item/goods_07_471620_3x4.jpg?width=900' },
  { id: 'sample-pink', name: '유니클로 U 크루넥 · 핑크', title: 'UNIQLO U 465186', photo: 'front_465186_11_pink.jpg', group: 'UQ_CREW_SS', item: '465186', color: '11' },
];

const samples = {
  black: 'videos/test/test_07.mp4',
  white: 'videos/evaluation/airism_465185_white_m_sophie.mp4',
  gray: 'videos/supplemental/gray_fit_01.mp4',
  striped: 'videos/acquisition/airism_461914_black_m_wamu.mp4',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function bootWorker() {
  const env = { ...process.env, OPENCV_IO_MAX_IMAGE_PIXELS: '24000000' };
  delete env.DATAFINITI_API_KEY;
  const child = spawn(resolve(process.env.SHIRT_WORKER || join(root, 'build/shirt-worker')),
    [], { stdio: ['pipe', 'pipe', 'inherit'], env });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  child.on('error', (error) => console.error('CV worker:', error.message));
  child.stdin.on('error', (error) => console.error('CV worker input:', error.message));
  async function read() {
    const line = await lines.next();
    if (line.done) throw new Error('CV worker exited.');
    return JSON.parse(line.value);
  }
  await read();
  return {
    child,
    async send(...fields) {
      if (fields.some((field) => /[\t\r\n]/.test(field))) throw new Error('Invalid worker path.');
      child.stdin.write(fields.join('\t') + '\n');
      const response = await read();
      if (response.error) throw new HttpError(response.error === 'invalid_frame' ? 400 : 500,
        response.error === 'invalid_frame' ? '영상 프레임을 읽을 수 없습니다.' : '영상 분석에 실패했습니다.');
      return response;
    },
  };
}

let queued = Promise.resolve();
function withWorker(task) {
  const pending = queued.then(task);
  queued = pending.catch(() => {});
  return pending;
}

async function requestBody(request, maxBytes) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= maxBytes) chunks.push(chunk);
  }
  if (size > maxBytes) throw new HttpError(413, '파일 용량이 너무 큽니다.');
  return Buffer.concat(chunks);
}

function commonsImage(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !['upload.wikimedia.org', 'thumb.wikimedia.org'].includes(url.host)
        || !url.pathname.startsWith('/wikipedia/commons/') || url.username || url.password) return null;
    for (const key of ['utm_source', 'utm_campaign', 'utm_content']) url.searchParams.delete(key);
    return url.href;
  } catch {
    return null;
  }
}

function safeSource(value) {
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* field is optional */ }
  return '';
}

function text(value, max = 160) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function plainMetadata(value) {
  return text(value?.value?.replace(/<[^>]*>/g, '').replace(/\s+/g, ' '), 240);
}

async function searchCommons(query) {
  const url = new URL('https://commons.wikimedia.org/w/api.php');
  url.search = new URLSearchParams({
    action: 'query', generator: 'search', gsrsearch: query, gsrnamespace: '6', gsrlimit: '18',
    prop: 'imageinfo', iiprop: 'url|mime|extmetadata', iiurlwidth: '640',
    iiextmetadatafilter: 'LicenseShortName|LicenseUrl|Artist', format: 'json', formatversion: '2',
  });
  const response = await fetch(url, { headers: { 'User-Agent': userAgent }, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error('Commons HTTP ' + response.status);
  const data = await response.json();
  if (data.error) throw new Error('Commons returned an API error.');
  for (const [key, value] of searches)
    if (value.expires < Date.now()) searches.delete(key);
  return (data.query?.pages || [])
    .sort((a, b) => a.index - b.index)
    .flatMap((page) => {
      const info = page.imageinfo?.[0];
      if (!info || !['image/jpeg', 'image/png', 'image/webp'].includes(info.mime)) return [];
      const url = commonsImage(info.thumburl) || commonsImage(info.url);
      const license = plainMetadata(info.extmetadata?.LicenseShortName);
      const source = safeSource(info.descriptionurl);
      if (!url || !source || !license) return [];
      const key = randomUUID();
      if (searches.size >= 120) searches.delete(searches.keys().next().value);
      const item = { key, title: page.title.replace(/^File:/, ''), query, source,
        license, licenseUrl: safeSource(info.extmetadata?.LicenseUrl?.value),
        author: plainMetadata(info.extmetadata?.Artist), url, expires: Date.now() + 25 * 60 * 1000 };
      searches.set(key, item);
      return [{ key, title: item.title, source, license, author: item.author, preview: '/api/preview/' + key }];
    });
}

async function downloadPhoto(url, headers = { 'User-Agent': userAgent }) {
  const response = await fetch(url, {
    redirect: 'error', signal: AbortSignal.timeout(12000), headers,
  });
  const mime = response.headers.get('content-type')?.split(';')[0];
  if (!response.ok || !photoExtensions.has(mime) || !response.body)
    throw new HttpError(502, '참조 사진을 내려받지 못했습니다.');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maximumImageBytes) throw new HttpError(413, '참조 사진이 6 MB를 초과했습니다.');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return { mime, bytes: Buffer.concat(chunks) };
}

const productBatchName = /^batch-[a-zA-Z0-9]+$/;
const productFileName = /^[a-f0-9-]{36}\.(jpg|png|webp)$/;

async function readProductBatch() {
  try {
    const batch = JSON.parse(await readFile(productSearchPath, 'utf8'));
    return productBatchName.test(batch?.directory ?? '') && Array.isArray(batch.report?.candidates) ? batch : null;
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

function publicProductReport(batch) {
  if (!batch) return null;
  return { ...batch.report, searchId: batch.directory,
    candidates: batch.report.candidates.map(({ filename, alternate, ...candidate }) => {
      if (!alternate) return candidate;
      const { filename: alternateFilename, ...publicPhoto } = alternate;
      return { ...candidate, alternate: publicPhoto };
    }) };
}

function productPhotoPath(batch, photo) {
  if (!photo || typeof photo.filename !== 'string' || !productFileName.test(photo.filename)
      || basename(photo.filename, extname(photo.filename)) !== photo.id) return '';
  return join(productStore, batch.directory, photo.filename);
}

async function indexProductBatch(batch) {
  for (const candidate of batch.report.candidates) {
    candidate.matchable = false;
    delete candidate.matchIssue;
    for (const photo of [candidate, candidate.alternate].filter(Boolean)) {
      const file = productPhotoPath(batch, photo);
      const result = file ? await worker.send('add', candidate.id, photo.id, '', file) : null;
      if (photo === candidate) {
        if (!result?.ok) candidate.matchIssue = result?.reason === 'no_reference_shirt'
          ? '사진에서 비교할 상의 영역을 분리하지 못했습니다.' : '저장한 사진을 분석할 수 없습니다.';
      } else {
        photo.matchable = Boolean(result?.ok);
      }
      candidate.matchable ||= Boolean(result?.ok);
    }
    if (candidate.matchable) delete candidate.matchIssue;
  }
}

async function unindexProductBatch(batch) {
  for (const candidate of batch.report.candidates) {
    if (candidate.matchable) await worker.send('remove', candidate.id);
  }
}

function productQuery(input) {
  const brand = typeof input?.brand === 'string' ? input.brand.trim() : '';
  if (!brand || brand.length > 80 || /\p{Cc}/u.test(brand))
    throw new HttpError(400, '브랜드 이름을 80자 이내로 입력해 주세요.');
  const color = text(input.color, 80);
  const keyword = text(input.keyword, 160);
  const printHint = text(input.printHint, 100);
  if ((input.color != null && (typeof input.color !== 'string' || input.color.trim().length > 80 || /\p{Cc}/u.test(input.color)))
      || (input.keyword != null && (typeof input.keyword !== 'string' || input.keyword.trim().length > 160 || /\p{Cc}/u.test(input.keyword))))
    throw new HttpError(400, '색상 또는 상품명·품번을 확인해 주세요.');
  if (input.printHint != null && (typeof input.printHint !== 'string' || input.printHint.trim().length > 100 || /\p{Cc}/u.test(input.printHint)))
    throw new HttpError(400, '프린트 단서를 100자 이내로 입력해 주세요.');
  const type = input.type ?? SHORT_SLEEVE_TEE;
  if (!productTypes.has(type)) throw new HttpError(400, '지원하는 상의 종류를 선택해 주세요.');
  return { brand, color, keyword, printHint, type };
}

function hasImageSignature({ mime, bytes }) {
  if (mime === 'image/jpeg') return bytes.length > 4 && bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))
    && bytes.subarray(-2).equals(Buffer.from([0xff, 0xd9]));
  if (mime === 'image/png') return bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    && bytes.toString('ascii', bytes.length - 8, bytes.length - 4) === 'IEND';
  return bytes.length >= 20 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
    && bytes.readUInt32LE(4) + 8 === bytes.length;
}

async function storeProductPhoto(directory, { imageSource, source, localFile }) {
  const photo = localFile ? { mime: 'image/jpeg', bytes: await readFile(localFile) } : await downloadPhoto(imageSource, {});
  if (photo.bytes.length > maximumImageBytes) throw new HttpError(413, '참조 사진이 6 MB를 초과했습니다.');
  if (!hasImageSignature(photo)) throw new HttpError(502, '사진 파일 형식이 올바르지 않습니다.');
  const id = randomUUID();
  const filename = id + photoExtensions.get(photo.mime);
  const file = join(directory, filename);
  try {
    await writeFile(file, photo.bytes, { mode: 0o600 });
  } catch (error) {
    await rm(file, { force: true });
    throw error;
  }
  return { id, filename, image: '/api/product-photo/' + id, source, imageSource };
}

function searchVerifiedProducts(query) {
  if (query.type !== SHORT_SLEEVE_TEE) return [];
  const brand = datafinitiBrand(query.brand).toLowerCase();
  const colors = productColorTerms(query.color).map((color) => color.toLowerCase());
  const keyword = query.keyword.toLowerCase();
  const references = [
    {
      id: tetraland.id, colorTerm: 'dark gray', label: '08 DARK GRAY', keywords: ['E481514', '481514-08', 'TETRALAND'],
      print: 'TETRALAND 테트라랜드 건물 도시 도형 블록 달 흰색 가슴 전면 그래픽 레터링 프린트',
    },
    {
      id: spaoId, colorTerm: 'white', label: '10 WHITE', keywords: ['6149970', '낸터킷'],
      print: 'NANTUCKET 낸터킷 74 NORTH ST 남색 레터링 숫자 가슴 전면 프린트',
    },
  ];
  return references.flatMap(({ id, colorTerm, label, keywords, print }) => {
    const candidate = liveCandidates.find((entry) => entry.id === id && entry.matchable);
    if (!candidate || datafinitiBrand(candidate.brand).toLowerCase() !== brand) return [];
    if (colors.length && !colors.includes(colorTerm)) return [];
    const description = [candidate.name, candidate.productId, ...keywords].join(' ').toLowerCase();
    if (keyword && !keyword.split(/\s+/).every((term) => description.includes(term))) return [];
    const source = candidate.officialSource || candidate.source;
    const [primary, alternate] = catalog.get(id).photos.map((photo) => ({ source, imageSource: photo.source, localFile: photo.file }));
    const printEvidence = matchesPrintHint(query.printHint, [print]) ? 'verified_reference' : undefined;
    return [{ provider: 'verified', productId: candidate.id, itemNumber: candidate.productId,
      name: candidate.name, brand: candidate.brand, color: label, primary, alternate, printEvidence }];
  });
}

function exactVariantKey({ brand, itemNumber, color }) {
  const number = itemNumber?.trim().toLowerCase().replace(/^e(?=\d)/, '');
  const option = colorKey(color) || color.trim().toLowerCase().replace(/^\d{2}\s+/, '').replace(/grey/g, 'gray');
  if (!number || !option) return null;
  return [datafinitiBrand(brand).toLowerCase(), number, option].join(':');
}

function datafinitiOffers(records, query) {
  const brand = datafinitiBrand(query.brand);
  const colors = productColorTerms(query.color);
  return records.map((record) => ({
    provider: 'datafiniti', productId: record.id, name: record.name,
    brand: record.brand || record.canonicalBrand || query.brand,
    printEvidence: matchesPrintHint(query.printHint, [record.name, ...record.printText]) ? 'catalog_text' : undefined,
    async resolve() {
      if (!record.id || !record.name) throw new Error('상품 ID나 이름이 없습니다.');
      const { itemNumber, color, alternate, productKey, imageSource, source, retailer } = await resolveProductPhoto(record, brand,
        { colors, keyword: query.keyword, type: query.type });
      return { itemNumber, color, alternate, productKey, retailer, primary: { imageSource, source } };
    },
  }));
}

async function saveSearchOffers(report, offers, directory, keepAlternatives) {
  const savedKeys = new Set();
  const savedImageSources = new Set();
  const alternatePhotos = [];
  const matching = report.query.printHint ? offers.filter((offer) => offer.printEvidence) : [];
  const pools = matching.length ? [matching, offers.filter((offer) => !offer.printEvidence)] : [offers];
  for (const pool of pools) {
    for (const offer of pool) {
      if (report.savedImages >= productImageLimit) break;
      const { provider, productId, brand, printEvidence } = offer;
      const name = offer.name || '이름 없는 상품';
      const recordKey = `record:${provider}:${productId}`;
      if (savedKeys.has(recordKey)) continue;
      if (provider === 'datafiniti') report.datafinitiCheckedRecords++;
      try {
        const { primary, alternate, itemNumber, color, productKey, retailer } = offer.resolve ? await offer.resolve() : offer;
        const variantKey = exactVariantKey({ brand: report.query.brand, itemNumber, color });
        const keys = [recordKey, ...(variantKey ? [`variant:${variantKey}`] : []),
          ...(productKey ? [`store:${productKey}`] : [])];
        if (keys.some((key) => savedKeys.has(key)) || savedImageSources.has(primary.imageSource)) {
          report.skipped.push({ provider, name, reason: '같은 상품 또는 사진의 중복 결과입니다.' });
          continue;
        }
        const photo = await storeProductPhoto(directory, primary).catch((error) => {
          if (error instanceof HttpError) throw error;
          throw new Error('확인한 색상 옵션의 사진을 저장하지 못했습니다.');
        });
        const candidate = { ...photo, provider, retailer, productId, itemNumber, name, brand, color, type: report.query.type, printEvidence };
        report.candidates.push(candidate);
        report.savedImages++;
        for (const key of keys) savedKeys.add(key);
        savedImageSources.add(photo.imageSource);
        if (alternate) alternatePhotos.push({ candidate, photo: alternate });
      } catch (error) {
        report.skipped.push({ provider, name, reason: error.message });
      }
    }
    if (!keepAlternatives && report.candidates.length) break;
  }
  for (const { candidate, photo } of alternatePhotos) {
    if (report.savedImages >= productImageLimit) break;
    if (savedImageSources.has(photo.imageSource)) continue;
    try {
      candidate.alternate = await storeProductPhoto(directory, photo);
      savedImageSources.add(photo.imageSource);
      report.savedImages++;
    } catch (error) {
      console.warn('Optional product reference could not be saved:', error.message);
    }
  }
  if (report.query.printHint) {
    report.printHintStatus = report.candidates.some((candidate) => candidate.printEvidence) ? 'matched' : 'unverified';
  }
}

let activeProductBatch = null;
let productSearchPending = false;
async function prepareProductSearch(query) {
  if (productSearchPending) throw new HttpError(409, '이전 상품 검색을 처리 중입니다.');
  const startedAt = performance.now();
  productSearchPending = true;
  const previous = activeProductBatch;
  activeProductBatch = null;
  let directory;
  let stagedManifest;
  let stagedBatch;
  try {
    await rm(productSearchPath, { force: true });
    if (previous) {
      await withWorker(() => unindexProductBatch(previous)).finally(() =>
        rm(join(productStore, previous.directory), { recursive: true, force: true }).catch(console.error));
    }
    const verified = searchVerifiedProducts(query);
    const searchOfficial = datafinitiBrand(query.brand).toLowerCase() === 'spao' ? searchSpaoOffers : searchMahagridOffers;
    const [remote, official] = await Promise.allSettled([searchDatafiniti(query, productRecordLimit), searchOfficial(query)]);
    const { offers: officialOffers = [], officialSearch } = official.value ?? {};
    if (remote.status === 'rejected' && !verified.length && !officialSearch) throw remote.reason;
    const { records = [], reportedMatches, returnedRecords } = remote.value ?? {};
    const datafinitiIssue = remote.reason?.message;
    const officialIssue = official.reason?.message;
    await mkdir(productStore, { recursive: true, mode: 0o700 });
    directory = await mkdtemp(join(productStore, 'batch-'));
    stagedManifest = join(productStore, basename(directory) + '.json');
    const report = { provider: 'datafiniti', query, searchedAt: new Date().toISOString(),
      reportedMatches, returnedRecords, datafinitiIssue, officialIssue, officialSearch,
      officialOffers: officialSearch ? officialOffers.length : undefined, recordLimit: productRecordLimit,
      imageLimit: productImageLimit, datafinitiCheckedRecords: 0, savedImages: 0, candidates: [], skipped: [] };
    const offers = [...officialOffers, ...verified, ...datafinitiOffers(records, query)];
    await saveSearchOffers(report, offers, directory, Boolean(officialSearch));
    stagedBatch = { directory: basename(directory), report };
    await withWorker(() => indexProductBatch(stagedBatch));
    report.preparationMs = Math.round(performance.now() - startedAt);
    await writeFile(stagedManifest, JSON.stringify(stagedBatch, null, 2) + '\n', { mode: 0o600 });
    await rename(stagedManifest, productSearchPath);
    activeProductBatch = stagedBatch;
    directory = undefined;
    stagedManifest = undefined;
    stagedBatch = undefined;
    return publicProductReport(activeProductBatch);
  } finally {
    if (stagedBatch) await withWorker(() => unindexProductBatch(stagedBatch)).catch(console.error);
    if (stagedManifest) await rm(stagedManifest, { force: true }).catch(console.error);
    if (directory) await rm(directory, { recursive: true, force: true }).catch(console.error);
    productSearchPending = false;
  }
}

async function isLocalFile(file) {
  try {
    return (await stat(file)).isFile();
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

const worker = await bootWorker();
await mkdir(photos, { recursive: true });
const availableSamples = new Map();
for (const [key, relativePath] of Object.entries(samples)) {
  const file = join(assets, relativePath);
  if (await isLocalFile(file)) availableSamples.set(key, file);
}
for (const sample of sampleCatalog) {
  const id = sample.id + '-1';
  const file = join(assets, 'db', sample.group, sample.photo);
  if (!(await isLocalFile(file))) continue;
  const url = sample.item ? 'https://www.uniqlo.com/jp/ja/products/E' + sample.item + '-000/00?colorDisplayCode=' + sample.color : '';
  const result = await worker.send('add', sample.id, id, '', file);
  if (!result.ok) throw new Error('Sample photo could not be indexed: ' + sample.photo);
  catalog.set(sample.id, { id: sample.id, name: sample.name, kind: url ? 'product' : 'reference', source: url, sample: true,
    photos: [{ id, image: '/api/photo/' + id, title: sample.title, source: sample.photoSource || url, file }] });
}

let saved = [];
try {
  saved = JSON.parse(await readFile(catalogPath, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
for (const entry of saved) {
  for (const photo of entry.photos) {
    photo.file = join(photos, photo.id + '.jpg');
    const reply = await worker.send('add', entry.id, photo.id, '', photo.file);
    if (!reply.ok) throw new Error('Saved reference cannot be indexed: ' + photo.id);
  }
  catalog.set(entry.id, entry);
}

activeProductBatch = await readProductBatch();
if (activeProductBatch) await indexProductBatch(activeProductBatch);

async function indexTetraland() {
  const file = join(store, 'demo-reference', 'tetraland-481514-08-front.jpg');
  try {
    if (!(await stat(file)).isFile()) return null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const indexed = await worker.send('add_demo_primary', tetraland.id, 'tetraland-front', '', file);
  if (!indexed.ok) {
    console.error('TETRALAND reference photo could not be indexed:', indexed.reason);
    return null;
  }
  const wornFile = join(store, 'demo-reference', 'tetraland-481514-08-worn.jpg');
  const wornSource = 'https://image.uniqlo.com/UQ/ST3/au/imagesgoods/481514/item/augoods_08_481514_3x4.jpg?width=1200';
  const referencePhotos = [{ id: 'tetraland-front', image: tetraland.image, title: 'UNIQLO 481514 · 08 DARK GRAY',
    source: tetraland.imageSource, file }];
  if (await stat(wornFile).then((entry) => entry.isFile()).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return false;
  })) {
    const worn = await worker.send('add', tetraland.id, 'tetraland-worn', '', wornFile);
    if (worn.ok) referencePhotos.push({ id: 'tetraland-worn', image: '/api/photo/tetraland-worn',
      title: 'UNIQLO 481514 · 착용 사진', source: wornSource, file: wornFile });
    else console.error('TETRALAND worn photo could not be indexed:', worn.reason);
  }
  catalog.set(tetraland.id, {
    id: tetraland.id, name: tetraland.name, kind: 'product', source: tetraland.source, sample: true, demo: true,
    photos: referencePhotos,
  });
  return { searchId: tetralandScope, demo: true,
    candidates: [{ ...tetraland, matchable: true, wornSource: referencePhotos[1]?.source }] };
}

const tetralandReport = await indexTetraland();

async function indexLiveProduct(product) {
  const referencePhotos = [];
  for (const [variant, source] of [['front', product.imageSource], ['worn', product.wornSource]]) {
    if (!source) continue;
    const id = product.id + '-' + variant;
    const file = join(store, 'demo-reference', id + '.jpg');
    try {
      if (!(await stat(file)).isFile()) continue;
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    const indexed = await worker.send('add', product.id, id, '', file);
    if (!indexed.ok) {
      console.error('Live reference could not be indexed:', id, indexed.reason);
      continue;
    }
    referencePhotos.push({ id, image: '/api/photo/' + id, title: product.name, source, file });
  }
  const [primary, secondary] = referencePhotos;
  if (!primary) return { ...product, matchable: false };
  catalog.set(product.id, { id: product.id, name: product.name, kind: 'product', source: product.source,
    photos: referencePhotos, sample: true, demo: true });
  const alternate = secondary && { id: secondary.id, source: product.source,
    image: secondary.image, imageSource: secondary.source };
  return { ...product, type: '반팔 티셔츠', image: primary.image, imageSource: primary.source, alternate, matchable: true };
}

const liveCandidates = [];
if (tetralandReport) {
  const [primary, worn] = catalog.get(tetraland.id).photos;
  const alternate = worn && { id: worn.id, source: tetraland.source, image: worn.image, imageSource: worn.source };
  liveCandidates.push({ ...tetraland, image: primary.image, alternate, matchable: true });
}
for (const product of liveProducts) liveCandidates.push(await indexLiveProduct(product));
const liveReport = { searchId: liveScope, demo: true, live: true, candidates: liveCandidates };
const yaleCandidate = liveCandidates.find(({ id }) => id === yaleId);

function publishYaleReference() {
  const image = '/api/photo/' + yalePhotoId;
  const title = 'YALE · 직접 촬영한 상의';
  const entry = catalog.get(yaleId);
  entry.photos = [...entry.photos.filter(({ id }) => id !== yalePhotoId),
    { id: yalePhotoId, title, image, file: yalePhotoPath }];
  yaleCandidate.alternate = { id: yalePhotoId, title, image, source: yaleCandidate.source, local: true };
}

if (yaleCandidate?.matchable && await stat(yalePhotoPath).then((entry) => entry.isFile()).catch((error) => {
  if (error.code === 'ENOENT') return false;
  throw error;
})) {
  const indexed = await worker.send('add_masked_reference', yaleId, yalePhotoId, '', yalePhotoPath);
  if (indexed.ok) publishYaleReference();
  else console.error('Captured YALE reference could not be indexed:', indexed.reason);
}

async function saveYaleReference(bytes) {
  if (!yaleCandidate?.matchable) throw new HttpError(409, 'YALE 공식 기준 사진을 불러오지 못했습니다.');
  return withWorker(async () => {
    const staging = await mkdtemp(join(liveReferenceDirectory, 'yale-'));
    const output = join(staging, 'shirt.png');
    try {
      const indexed = await analyzeFile(bytes, (file) => worker.send('add_live_reference', yaleId, yalePhotoId, output, file));
      if (!indexed.ok) throw new HttpError(422, '상의의 가슴 전체가 선명하게 보이도록 정면에서 다시 촬영해 주세요.');
      try {
        await rename(output, yalePhotoPath);
      } catch (error) {
        await worker.send('remove_photo', yaleId, yalePhotoId);
        if (yaleCandidate.alternate?.local) await worker.send('add_masked_reference', yaleId, yalePhotoId, '', yalePhotoPath);
        throw error;
      }
      publishYaleReference();
      currentTrackingScope = '';
      return liveReport;
    } finally {
      await rm(staging, { force: true, recursive: true });
    }
  });
}

function publicEntry(entry) {
  return { ...entry, photos: entry.photos.map(({ file, ...photo }) => photo) };
}

async function saveCatalog(newEntry) {
  const savedEntries = [...catalog.values()].filter((entry) => !entry.sample).concat(newEntry);
  const staged = catalogPath + '.next';
  await writeFile(staged, JSON.stringify(savedEntries.map(publicEntry), null, 2) + '\n');
  await rename(staged, catalogPath);
}

async function addReference(form) {
  const name = text(form.get('name'));
  const sourceInput = text(form.get('source'), 2000);
  const source = safeSource(sourceInput);
  if (!name) throw new HttpError(400, '등록 이름을 입력해 주세요.');
  if (sourceInput && !source) throw new HttpError(400, '올바른 상품 페이지 주소를 입력해 주세요.');
  const keys = [...new Set(form.getAll('key').map(String))];
  const files = form.getAll('upload').filter((file) => typeof file !== 'string' && file.size);
  if ((!keys.length && !files.length) || keys.length + files.length > 3)
    throw new HttpError(400, '참조 사진을 한 장에서 세 장까지 선택해 주세요.');
  const inputs = [];
  for (const key of keys) {
    const item = searches.get(key);
    if (!item || item.expires < Date.now()) throw new HttpError(400, '이미지를 다시 검색해 주세요.');
    const { bytes } = await downloadPhoto(item.url);
    inputs.push({ bytes, title: item.title, source: item.source,
      author: item.author, license: item.license, licenseUrl: item.licenseUrl, query: item.query });
  }
  for (const file of files) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > maximumImageBytes)
      throw new HttpError(400, '6 MB 이하인 JPG, PNG, WebP 파일을 선택해 주세요.');
    inputs.push({ bytes: Buffer.from(await file.arrayBuffer()), title: text(file.name), source });
  }
  return withWorker(async () => {
    const entry = { id: randomUUID(), name, kind: source ? 'product' : 'reference', source, photos: [] };
    const outputs = [];
    try {
      for (const { bytes, ...metadata } of inputs) {
        const id = randomUUID();
        const file = join(photos, id + '.jpg');
        outputs.push(file);
        const result = await analyzeFile(bytes, (temp) => worker.send('add', entry.id, id, file, temp));
        if (!result.ok)
          throw new HttpError(422, '사진에서 상의 한 벌을 분리하지 못했습니다. 착용자 한 명이나 배경이 단순한 사진을 골라 주세요.');
        entry.photos.push({ ...metadata, id, image: '/api/photo/' + id, file });
      }
      await saveCatalog(entry);
      catalog.set(entry.id, entry);
      return publicEntry(entry);
    } catch (error) {
      await worker.send('remove', entry.id).catch(console.error);
      await Promise.allSettled(outputs.map((file) => rm(file, { force: true })));
      throw error;
    }
  });
}

async function analyzeFile(bytes, analyze) {
  const file = join(tmpdir(), 'shirt-frame-' + randomUUID() + '.img');
  try {
    await writeFile(file, bytes, { mode: 0o600 });
    return await analyze(file);
  } finally {
    await rm(file, { force: true });
  }
}

function json(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify(value));
}

async function serveFile(request, response, file) {
  const size = (await stat(file)).size;
  const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8',
    '.jpg': 'image/jpeg', '.png': 'image/png',
    '.webp': 'image/webp', '.mp4': 'video/mp4' };
  const headers = { 'content-type': types[extname(file)], 'cache-control': 'no-store' };
  if (extname(file) === '.mp4') headers['accept-ranges'] = 'bytes';
  const range = extname(file) === '.mp4' && request.headers.range;
  if (range) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(range);
    const start = Number(match?.[1]);
    const end = Math.min(size - 1, match?.[2] ? Number(match[2]) : size - 1);
    if (!match || start > end) {
      response.writeHead(416, { 'content-range': 'bytes */' + size }).end();
      return;
    }
    response.writeHead(206, { ...headers, 'content-range': 'bytes ' + start + '-' + end + '/' + size,
      'content-length': end - start + 1 });
    if (request.method === 'HEAD') response.end();
    else streamFile(file, response, { start, end });
    return;
  }
  response.writeHead(200, { ...headers, 'content-length': size });
  if (request.method === 'HEAD') response.end();
  else streamFile(file, response);
}

function streamFile(file, response, options) {
  const stream = createReadStream(file, options);
  stream.on('error', () => response.destroy());
  response.on('close', () => stream.destroy());
  stream.pipe(response);
}

function activeSearchId() {
  return activeProductBatch?.directory ?? '';
}

function frameProductBatch(searchId) {
  if (!searchId) return null;
  if (searchId !== activeSearchId()) {
    const error = new HttpError(409, '검색 후보가 변경되었습니다.');
    error.searchId = activeSearchId();
    throw error;
  }
  return activeProductBatch;
}

function frameCandidates(searchId, demo) {
  if (demo === undefined) return frameProductBatch(searchId)?.report.candidates ?? [];
  if (demo === 'registered') {
    const prefix = 'registered-';
    const entry = searchId.startsWith(prefix) && catalog.get(searchId.slice(prefix.length));
    if (!entry || entry.sample || !entry.photos.length) throw new HttpError(404, '등록한 상의를 찾을 수 없습니다.');
    return [{ id: entry.id, matchable: true }];
  }
  if (demo === 'live') {
    if (searchId === liveScope) return liveReport.candidates;
    const prefix = liveScope + '-without-';
    const excluded = searchId.startsWith(prefix) && searchId.slice(prefix.length);
    if (excluded && liveReport.candidates.some((candidate) => candidate.id === excluded && candidate.matchable))
      return liveReport.candidates.filter((candidate) => candidate.id !== excluded);
    throw new HttpError(400, '실측 후보를 확인해 주세요.');
  }
  if (demo !== 'tetraland' || searchId !== tetralandScope)
    throw new HttpError(400, '시연 후보를 확인해 주세요.');
  if (!tetralandReport) throw new HttpError(404, 'TETRALAND 기준 사진을 사용할 수 없습니다.');
  return tetralandReport.candidates;
}

let currentTrackingScope = '';
let analyzing = false;
const server = createServer(async (request, response) => {
  try {
    const hostname = request.headers.host;
    if (!['127.0.0.1:' + port, 'localhost:' + port].includes(hostname))
      throw new HttpError(403, '로컬 주소로 접속해 주세요.');
    const url = new URL(request.url, 'http://' + hostname);
    if (request.method === 'POST' && request.headers.origin
        && request.headers.origin !== url.origin)
      throw new HttpError(403, '요청 출처가 일치하지 않습니다.');
    const path = url.pathname;
    if (request.method === 'POST') {
      if (path === '/api/live-reference/yale') {
        if (request.headers['content-type'] !== 'image/jpeg') throw new HttpError(415, 'JPEG 사진이 필요합니다.');
        json(response, 201, await saveYaleReference(await requestBody(request, 900 * 1024)));
        return;
      }
      if (path === '/api/product-search') {
        if (request.headers['content-type']?.split(';')[0] !== 'application/json')
          throw new HttpError(415, '상품 검색 조건을 JSON으로 보내 주세요.');
        const body = await requestBody(request, 2048);
        let input;
        try { input = JSON.parse(body.toString('utf8')); }
        catch { throw new HttpError(400, '상품 검색 조건을 읽을 수 없습니다.'); }
        json(response, 200, await prepareProductSearch(productQuery(input)));
        return;
      }
      if (path === '/api/frame') {
        if (request.headers['content-type'] !== 'image/jpeg')
          throw new HttpError(415, 'JPEG 프레임이 필요합니다.');
        const stream = request.headers['x-shirt-stream'];
        if (typeof stream !== 'string' || !/^[a-z0-9-]{1,80}$/.test(stream))
          throw new HttpError(400, '영상 세션이 필요합니다.');
        const demo = request.headers['x-shirt-demo'];
        const searchId = request.headers['x-shirt-search'] ?? activeSearchId();
        frameCandidates(searchId, demo);
        if (analyzing) throw new HttpError(429, '이전 프레임을 처리 중입니다.');
        analyzing = true;
        try {
          const bytes = await requestBody(request, 900 * 1024);
          const result = await withWorker(async () => {
            const candidates = frameCandidates(searchId, demo);
            const trackingScope = stream + ':' + searchId;
            if (trackingScope !== currentTrackingScope) {
              await worker.send('reset');
              currentTrackingScope = trackingScope;
            }
            const candidateIds = candidates.filter((candidate) => candidate.matchable).map((candidate) => candidate.id);
            return analyzeFile(bytes, (file) => {
              frameCandidates(searchId, demo);
              const command = demo === 'live' ? 'frame_live' : demo === 'tetraland' ? 'frame_demo' : 'frame_products';
              return worker.send(command, file, ...candidateIds);
            });
          });
          frameCandidates(searchId, demo);
          json(response, 200, { ...result, searchId, activeSearchId: demo ? searchId : activeSearchId() });
        } finally {
          analyzing = false;
        }
        return;
      }
      if (path === '/api/catalog') {
        const contentType = request.headers['content-type'] || '';
        if (!contentType.startsWith('multipart/form-data;'))
          throw new HttpError(415, '참조 사진 폼이 필요합니다.');
        const bytes = await requestBody(request, maximumImageBytes * 3 + 256 * 1024);
        const form = await new Response(bytes, { headers: { 'content-type': contentType } }).formData()
          .catch(() => { throw new HttpError(400, '등록 폼을 읽을 수 없습니다.'); });
        json(response, 201, await addReference(form));
        return;
      }
      throw new HttpError(404, '페이지를 찾을 수 없습니다.');
    }
    if (!['GET', 'HEAD'].includes(request.method))
      throw new HttpError(405, '지원하지 않는 요청입니다.');
    if (path === '/api/product-search') {
      json(response, 200, publicProductReport(activeProductBatch));
      return;
    }
    if (path === '/api/demo-reference') {
      json(response, 200, tetralandReport);
      return;
    }
    if (path === '/api/live-reference') {
      json(response, 200, liveReport);
      return;
    }
    if (path.startsWith('/api/product-photo/')) {
      const batch = activeProductBatch;
      const photo = batch?.report.candidates.flatMap((entry) => [entry, entry.alternate])
        .find((entry) => entry?.image === path);
      const file = productPhotoPath(batch, photo);
      if (!file) throw new HttpError(404, '임시 상품 사진을 찾을 수 없습니다.');
      try {
        await serveFile(request, response, file);
      } catch (error) {
        if (error.code === 'ENOENT') throw new HttpError(404, '임시 상품 사진을 찾을 수 없습니다.');
        throw error;
      }
      return;
    }
    if (path === '/api/catalog') {
      json(response, 200, Array.from(catalog.values(), publicEntry));
      return;
    }
    if (path === '/api/search') {
      const query = text(url.searchParams.get('q'), 120);
      if (query.length < 2) throw new HttpError(400, '검색어를 두 글자 이상 입력해 주세요.');
      const results = await searchCommons(query).catch((error) => {
        console.error('Commons search:', error.message);
        throw new HttpError(502, 'Wikimedia Commons에 연결하지 못했습니다. 잠시 후 다시 검색하거나 사진을 올려 주세요.');
      });
      json(response, 200, results);
      return;
    }
    if (path.startsWith('/api/preview/')) {
      const item = searches.get(path.split('/').at(-1));
      if (!item || item.expires < Date.now()) throw new HttpError(404, '이미지를 다시 검색해 주세요.');
      // The page loads Commons previews directly. The server downloads only selected entries.
      response.writeHead(302, { location: item.url, 'cache-control': 'private, max-age=300' }).end();
      return;
    }
    if (path.startsWith('/api/photo/')) {
      const id = path.split('/').at(-1);
      const photo = [...catalog.values()].flatMap((entry) => entry.photos).find((item) => item.id === id);
      if (photo) return await serveFile(request, response, photo.file);
    }
    if (path === '/api/samples') {
      json(response, 200, Array.from(availableSamples.keys()));
      return;
    }
    if (path.startsWith('/api/sample/')) {
      const file = availableSamples.get(path.slice('/api/sample/'.length));
      if (!file) throw new HttpError(404, '예제 영상을 찾을 수 없습니다.');
      try {
        await serveFile(request, response, file);
      } catch (error) {
        if (error.code === 'ENOENT') throw new HttpError(404, '예제 영상을 찾을 수 없습니다.');
        throw error;
      }
      return;
    }
    const pages = { '/': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css',
      '/match-continuity.mjs': 'match-continuity.mjs', '/live-evaluation.js': 'live-evaluation.js',
      '/yale-capture.js': 'yale-capture.js' };
    if (Object.hasOwn(pages, path)) return await serveFile(request, response, join(root, 'public', pages[path]));
    throw new HttpError(404, '페이지를 찾을 수 없습니다.');
  } catch (error) {
    if (!error.status) console.error(error);
    if (!response.headersSent) json(response, error.status || 500,
      { error: error.status ? error.message : '요청을 처리하지 못했습니다.', searchId: error.searchId });
  }
});

server.listen(port, '127.0.0.1', () => console.log('Shirt demo http://127.0.0.1:' + port));
function shutdown() {
  server.close();
  worker.child.stdin.end();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
