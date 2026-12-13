import { createInterface } from 'node:readline';
import { createSession } from './bonod.mjs';
import { createLocalGateway } from './gateway.mjs';
import { ingestFile } from './ingest.mjs';

const extractive = process.argv.includes('--extractive');
const uploadPosition = process.argv.indexOf('--upload');
let contract;
if (uploadPosition !== -1) {
  const path = process.argv[uploadPosition + 1];
  if (!path || path.startsWith('--')) throw new Error('Usage: node poc/run.mjs --upload <contract.pdf or contract.txt>');
  contract = await ingestFile(path, 'demo-a');
  console.log(`Contract ready. Indexed ${contract.clauses.length} clauses in the local vector index.`);
  if (contract.ocrPages.length) console.log(`Local OCR pages: ${contract.ocrPages.join(', ')}.`);
  if (contract.reviewPages.length) console.log(`Unreadable pages for review: ${contract.reviewPages.join(', ')}.`);
}
const ask = createSession({
  tenantId: 'demo-a',
  contractId: contract?.id ?? 'lease-01',
  contracts: contract ? [contract] : undefined,
  generate: extractive ? undefined : createLocalGateway(),
});
const input = createInterface({ input: process.stdin, output: process.stdout });
const interactive = Boolean(process.stdin.isTTY);

if (interactive) {
  console.log(`Bonod · ${contract ? 'uploaded contract' : 'synthetic lease-01'} · ${extractive ? 'extractive' : 'local LLM'} · Ctrl+C to exit`);
  input.setPrompt('Question> ');
  input.prompt();
}

for await (const line of input) {
  const question = line.trim();
  if (question) console.log((await ask(question)).answer);
  if (interactive) input.prompt();
}
