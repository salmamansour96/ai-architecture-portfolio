import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { createSession } from './bonod.mjs';
import { createLocalGateway } from './gateway.mjs';
import { contractByteLimit, ingestContract } from './ingest.mjs';

const { values } = parseArgs({ options: { extractive: { type: 'boolean' } } });
const generate = values.extractive ? undefined : createLocalGateway();
const page = await readFile(new URL('./web.html', import.meta.url));
const port = 4173;
const host = `127.0.0.1:${port}`;
const origin = `http://${host}`;
const sessions = new Map();
const execute = promisify(execFile);
const evaluationScript = fileURLToPath(new URL('./eval.mjs', import.meta.url));
const evaluationArgs = [evaluationScript, '--pdf', ...(generate ? ['--llm'] : [])];
let evaluationRunning = false;

function reply(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(data));
}

async function body(request, limit) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) {
      request.resume();
      throw new Error('File or request exceeds the size limit.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

const server = createServer(async (request, response) => {
  if (request.headers.host !== host || (request.headers.origin && request.headers.origin !== origin)) {
    return reply(response, 403, { error: 'Open the local address printed in the terminal.' });
  }
  if (request.method === 'GET' && request.url === '/') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return response.end(page);
  }
  try {
    if (request.method === 'POST' && request.url === '/evaluation') {
      if (evaluationRunning) return reply(response, 409, { error: 'An evaluation is already running.' });
      evaluationRunning = true;
      try {
        const result = await execute(process.execPath, evaluationArgs, { windowsHide: true, timeout: 480_000 });
        return reply(response, 200, { passed: true, mode: generate ? 'local LLM' : 'extractive', output: result.stdout });
      } catch (error) {
        if (error.killed) return reply(response, 504, { error: 'The evaluation timed out.' });
        if (typeof error.code !== 'number') throw error;
        return reply(response, 200, {
          passed: false, mode: generate ? 'local LLM' : 'extractive', output: [error.stdout, error.stderr].filter(Boolean).join('\n'),
        });
      } finally {
        evaluationRunning = false;
      }
    }
    if (request.method === 'POST' && request.url === '/upload') {
      if (sessions.size >= 32) return reply(response, 503, { error: 'Restart Bonod to clear demo uploads.' });
      const name = decodeURIComponent(request.headers['x-contract-name'] ?? '');
      const contract = await ingestContract(await body(request, contractByteLimit(name)), { name, tenantId: 'local-demo' });
      if (sessions.size >= 32) return reply(response, 503, { error: 'Restart Bonod to clear demo uploads.' });
      sessions.set(contract.id, {
        ask: createSession({ tenantId: contract.tenantId, contractId: contract.id, contracts: [contract], generate }),
        pending: false,
      });
      return reply(response, 201, {
        id: contract.id, clauses: contract.clauses.length, pages: contract.pageCount,
        ocrPages: contract.ocrPages, reviewPages: contract.reviewPages,
      });
    }
    if (request.method === 'POST' && request.url === '/question') {
      const { id, question } = JSON.parse((await body(request, 4096)).toString('utf8'));
      if (typeof question !== 'string' || !question.trim() || question.length > 500) {
        return reply(response, 400, { error: 'Enter a question up to 500 characters.' });
      }
      const session = sessions.get(id);
      if (!session) return reply(response, 404, { error: 'Upload a contract in this session first.' });
      if (session.pending) return reply(response, 409, { error: 'Wait for the current answer.' });
      session.pending = true;
      try {
        return reply(response, 200, await session.ask(question.trim()));
      } finally {
        session.pending = false;
      }
    }
    return reply(response, 404, { error: 'Page unavailable.' });
  } catch (error) {
    return reply(response, 400, { error: error.message });
  }
});

server.listen(port, '127.0.0.1', () => console.log(`Bonod ${generate ? 'local LLM' : 'extractive'} demo: ${origin}`));
