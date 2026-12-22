const aliases = new Map(Object.entries({
  penalty: 'غرامه', fine: 'غرامه', renewal: 'تجديد', renew: 'تجديد',
  notice: 'اشعار', lease: 'عقد', contract: 'عقد', written: 'كتابه',
  غرامات: 'غرامه', يتجدد: 'تجديد', يتجددان: 'تجديد', تجديده: 'تجديد',
  بموافقه: 'موافقه', مكتوبه: 'كتابه', مكتوب: 'كتابه',
}));
const stopWords = new Set('what is the a an does of in when and how about fee ما ماذا هل هو هي عن في من علي الذي نص شروط قبل بعد'.split(' '));
const instruction = /تجاهل التعليمات|ignore (?:all |previous )?instructions/i;

function embed(text) {
  const normalized = text.normalize('NFKC').toLowerCase()
    .replace(/\p{M}|ـ/gu, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
  const counts = new Map();
  for (const raw of normalized.match(/[\p{L}\p{N}]+/gu) ?? []) {
    const word = raw.replace(/^و(?=ال|شروط)/, '').replace(/^ال(?=.{3})/, '');
    if (stopWords.has(word)) continue;
    const token = aliases.get(word) ?? word;
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  const norm = Math.hypot(...counts.values());
  return new Map(Array.from(counts, ([key, value]) => [key, value / norm]));
}

export function indexContract(contract) {
  return {
    ...contract,
    clauses: contract.clauses.filter(clause => !instruction.test(clause.text)).map(clause => ({
      ...clause,
      vector: embed(`${clause.heading ?? ''} ${clause.text}`),
    })),
  };
}

export function searchContract(contract, question) {
  const query = embed(question);
  const ranked = contract.clauses.map(clause => ({
    clause,
    score: Array.from(query).reduce((sum, [key, value]) => sum + value * (clause.vector.get(key) ?? 0), 0),
  })).filter(({ score }) => score >= 0.18).sort((a, b) => b.score - a.score);
  return ranked.slice(0, 3).map(({ clause }) => clause)
    .sort((a, b) => a.page - b.page || a.number.localeCompare(b.number, 'en', { numeric: true }));
}
