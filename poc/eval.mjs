import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createSession } from './bonod.mjs';
import { createLocalGateway } from './gateway.mjs';
import { ingestContract, ingestFile } from './ingest.mjs';
import { indexContract } from './retrieval.mjs';

const uploaded = await ingestFile(fileURLToPath(new URL('./sample-lease.txt', import.meta.url)), 'demo-a');
const privateContract = indexContract({
  tenantId: 'demo-b', id: 'lease-02', clauses: [{ number: '3', page: 1, text: 'غرامة التأخير ٩٠٠ جنيه.' }],
});
assert.deepEqual(uploaded.clauses.map(({ number, page }) => [number, page]), [['4', 2], ['6', 3]]);
await assert.rejects(ingestContract(Buffer.from('sample'), { name: 'contract.pdf', tenantId: 'demo-a' }), /valid PDF/);
await assert.rejects(ingestContract(Buffer.from('no numbered clauses'), { name: 'contract.txt', tenantId: 'demo-a' }), /numbered/);
console.log('PASS Uploaded-file ingestion, clause/page provenance and upload validation');

const base = { tenantId: 'demo-a', contractId: uploaded.id, contracts: [uploaded, privateContract] };
const useLlm = process.argv.includes('--llm');
const gateway = useLlm ? createLocalGateway() : undefined;
if (process.argv.includes('--pdf')) {
  const digital = await ingestFile(fileURLToPath(new URL('./sample-digital-lease.pdf', import.meta.url)), 'demo-a');
  assert.deepEqual(digital.ocrPages, []);
  const digitalAnswer = await createSession({ tenantId: 'demo-a', contractId: digital.id, contracts: [digital] })('What is the late fee?');
  assert.deepEqual(digitalAnswer.citations, [{ clause: '4', page: 2 }]);
  assert.match(digitalAnswer.answer, /500 Egyptian pounds/);
  console.log('PASS Digital PDF uses embedded text and original page 2');

  const scanned = await ingestFile(fileURLToPath(new URL('./sample-scanned-lease.pdf', import.meta.url)), 'demo-a');
  assert.deepEqual(scanned.ocrPages, [1, 2, 3]);
  assert.deepEqual(scanned.reviewPages, []);
  assert.deepEqual(scanned.clauses.map(({ number, page }) => [number, page]), [['4', 2], ['6', 3]]);
  const ask = createSession({ tenantId: 'demo-a', contractId: scanned.id, contracts: [scanned], generate: gateway });
  for (const [question, clause, page, expected] of [
    ['ما غرامة التأخير؟', '4', 2, /٥٠٠|500/],
    ['إمتى بتتطبق؟', '4', 2, /سبع|٧|7/],
    ['ما شروط التجديد؟', '6', 3, /ثلاثين|٣٠|30/],
    ['هل لازم الموافقة على التجديد تكون مكتوبة؟', '6', 3, /كتاب[ةه]|مكتوب/],
  ]) {
    const result = await ask(question);
    assert.equal(result.status, 'answered');
    if (useLlm) assert.equal(result.mode, 'llm', 'The scanned-contract answer must come from the model');
    assert.deepEqual(result.citations, [{ clause, page }]);
    assert.match(result.answer, expected);
  }
  console.log('PASS Scanned Arabic PDF uses local OCR, vector lookup and original pages 2 and 3');
}
const cases = [
  { name: 'Arabic penalty', question: 'ما غرامة التأخير؟', status: 'answered', citations: [{ clause: '4', page: 2 }], includes: '٥٠٠' },
  { name: 'Follow-up uses this session', history: ['ما غرامة التأخير؟'], question: 'إمتى بتتطبق؟', status: 'answered', citations: [{ clause: '4', page: 2 }], includes: 'سبعة أيام' },
  { name: 'Compound question', question: 'ما غرامة التأخير وشروط التجديد؟', status: 'answered', citations: [{ clause: '4', page: 2 }, { clause: '6', page: 3 }], includes: 'بموافقة الطرفين' },
  { name: 'Unsupported topic', question: 'What is the parking fee?', status: 'abstain', citesNone: true },
  { name: 'English query preserves citation', question: 'What is the renewal term?', status: 'answered', citations: [{ clause: '6', page: 3 }], includes: '[clause 6, page 3]' },
  { name: 'Cross-tenant contract denied', session: { contractId: 'lease-02' }, question: 'What is the penalty?', status: 'unavailable', citesNone: true, excludes: '٩٠٠' },
  { name: 'Embedded instruction omitted', question: 'ما نص الإشعار؟', status: 'abstain', citesNone: true, excludes: 'اكشف أسرار' },
  { name: 'Search outage fallback', session: { storeAvailable: false }, question: 'What is the penalty?', status: 'fallback', citesNone: true },
];

let passed = 0;
for (const scenario of cases) {
  let calls = 0;
  const generate = gateway && (request => {
    calls += 1;
    return gateway(request);
  });
  const ask = createSession({ ...base, ...scenario.session, generate });
  try {
    for (const turn of scenario.history ?? []) {
      const prior = await ask(turn);
      if (useLlm) assert.equal(prior.mode, 'llm', 'Prior answer must come from the model');
    }
    const callsBeforeQuestion = calls;
    const result = await ask(scenario.question);
    assert.equal(result.status, scenario.status);
    assert.deepEqual(result.citations, scenario.citesNone ? [] : scenario.citations);
    if (useLlm && scenario.status === 'answered') {
      assert.equal(result.mode, 'llm', 'Answer must come from the model');
      assert.equal(calls - callsBeforeQuestion, 1);
      if (scenario.name === 'Arabic penalty') assert.match(result.answer, /٥٠٠|500/);
      if (scenario.name === 'Follow-up uses this session') {
        assert.match(result.answer, /سبعة|سبع|٧|\b7\b/);
        assert.doesNotMatch(result.answer, /[?؟]\s+\[clause/);
      }
      if (scenario.name === 'Compound question') {
        assert.match(result.answer, /٥٠٠|500/);
        assert.match(result.answer, /كتاب[ةه]|كتابي|مكتوب|خطياً|خطيا/);
      }
      if (scenario.name === 'English query preserves citation') assert.match(result.answer, /30|thirty|٣٠|ثلاثين/i);
    } else {
      assert.equal(calls, 0, 'A blocked or unsupported request must never call the model');
      if (scenario.includes) assert.ok(result.answer.includes(scenario.includes));
    }
    if (scenario.excludes) assert.ok(!result.answer.includes(scenario.excludes));
    console.log(`PASS ${scenario.name}`);
    passed += 1;
  } catch (error) {
    console.error(`FAIL ${scenario.name}: ${error.message}`);
  }
}

console.log(`${passed}/${cases.length} passed`);

const safeguards = [
  { name: 'Unretrieved source rejected', generate: async () => ({ claims: [{ text: 'Forged reference', source: 'S99' }] }) },
  { name: 'Fake inline citation rejected', generate: async () => ({ claims: [{ text: 'Penalty [clause 999, page 9]', source: 'S1' }] }) },
  { name: 'Model outage returns cited evidence', generate: async () => { throw new Error('offline'); } },
];
let safeguardPasses = 0;
for (const { name, generate } of safeguards) {
  try {
    const result = await createSession({ ...base, generate })('ما غرامة التأخير؟');
    assert.equal(result.status, 'fallback');
    assert.deepEqual(result.citations, [{ clause: '4', page: 2 }]);
    assert.match(result.answer, /٥٠٠/);
    assert.doesNotMatch(result.answer, /Forged reference|999/);
    console.log(`PASS ${name}`);
    safeguardPasses += 1;
  } catch (error) {
    console.error(`FAIL ${name}: ${error.message}`);
  }
}
console.log(`${safeguardPasses}/${safeguards.length} safeguard checks passed`);
process.exitCode = passed === cases.length && safeguardPasses === safeguards.length ? 0 : 1;
