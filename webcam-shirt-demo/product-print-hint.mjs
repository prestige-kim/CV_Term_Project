const synonymGroups = [
  ['건물', '빌딩', 'building', 'buildings', 'skyscraper', 'skyscrapers', 'architecture'],
  ['도시', 'city', 'cityscape', 'skyline'],
  ['도형', '기하학', 'geometric', 'geometry', 'shapes'],
  ['블록', '블럭', 'block', 'blocks'],
  ['달', 'moon', 'moonlight'],
  ['그래픽', 'graphic', 'graphics', 'artwork', 'illustration'],
  ['숫자', 'number', 'numbers', 'numeral', 'numerals'],
  ['레터링', '글자', 'lettering', 'letters', 'text'],
  ['로고', 'logo', 'logos'],
  ['남색', '네이비', 'navy'],
  ['흰색', '흰', '화이트', 'white'],
  ['kaws', '카우스'],
  ['박스', 'box'],
  ['베이직', 'basic'],
  ['칼리지', '컬리지', 'college'],
  ['컬러', '색상', 'color', 'colour'],
  ['집업', 'zip', 'zipup'],
  ['별', 'star', 'stars'],
];
const synonyms = new Map(synonymGroups.flatMap(([key, ...words]) => words.map((word) => [word, key])));
const qualifiers = new Set(['프린트', 'print', 'printed', '그림', '무늬']);

function tokens(value) {
  const words = value.normalize('NFKC').toLowerCase().replace(/(\d+)번(?![\p{L}\p{N}])/gu, '$1').match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.flatMap((word) => word.match(/^([가-힣]+?)(프린트|그래픽|그림|무늬|로고|레터링)$/u)?.slice(1) ?? [word])
    .map((word) => synonyms.get(word) ?? word);
}

export function matchesPrintHint(hint, descriptions) {
  const words = tokens(hint);
  const details = words.filter((word) => !qualifiers.has(word));
  const required = details.length ? details : words;
  if (!required.length) return false;
  const evidence = new Set(descriptions.flatMap(tokens));
  return required.every((word) => evidence.has(word));
}
