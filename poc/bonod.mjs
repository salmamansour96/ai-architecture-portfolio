import { readFileSync } from 'node:fs';
import { indexContract, searchContract } from './retrieval.mjs';

const sampleContracts = JSON.parse(readFileSync(new URL('./contracts.json', import.meta.url), 'utf8')).map(indexContract);
const followUp = /بتتطبق|تطبق|\bwhen\b/i;

export function createSession({ tenantId, contractId, storeAvailable = true, generate, contracts = sampleContracts }) {
  let previousQuestion;
  let retrievalQuestion;

  return async function ask(question) {
    const contract = contracts.find(item => item.tenantId === tenantId && item.id === contractId);
    if (!contract) {
      return { status: 'unavailable', answer: 'Contract unavailable.', citations: [] };
    }
    if (!storeAvailable) {
      return { status: 'fallback', answer: 'Contract search is temporarily unavailable.', citations: [] };
    }

    let query = question;
    let clauses = searchContract(contract, query);
    if (!clauses.length && retrievalQuestion && followUp.test(question)) {
      query = retrievalQuestion;
      clauses = searchContract(contract, query);
    }
    if (clauses.length === 0) {
      return { status: 'abstain', answer: 'The contract does not mention it.', citations: [] };
    }

    const extractive = {
      status: 'answered',
      answer: clauses.map(clause => `${clause.text} [clause ${clause.number}, page ${clause.page}]`).join('\n'),
      citations: clauses.map(({ number, page }) => ({ clause: number, page })),
    };
    const priorQuestion = previousQuestion;
    previousQuestion = question;
    retrievalQuestion = clauses.length === 1 ? query : undefined;
    if (!generate) return extractive;

    const sources = new Map(clauses.map((clause, index) => [`S${index + 1}`, clause]));
    try {
      const result = await generate({
        question,
        previousQuestion: priorQuestion,
        evidence: Array.from(sources, ([id, clause]) => ({ id, text: clause.text })),
      });
      if (!Array.isArray(result?.claims) || result.claims.length > 5) throw new Error('Invalid claims.');
      if (result.claims.length === 0) {
        return { status: 'abstain', answer: 'The retrieved clauses do not support an answer.', citations: [] };
      }

      const usedSources = new Set();
      const answer = result.claims.flatMap(claim => {
        const clause = sources.get(claim?.source);
        if (!clause || typeof claim.text !== 'string' || !claim.text.trim() || /[\[\]]/.test(claim.text)) {
          throw new Error('Invalid claim or source.');
        }
        usedSources.add(clause);
        const text = claim.text.trim();
        if (/[?؟]$/.test(text)) return [];
        return [`${text} [clause ${clause.number}, page ${clause.page}]`];
      }).join('\n');
      const evidence = clauses.filter(clause => usedSources.has(clause));
      const quotations = evidence.map(clause => `${clause.text} [clause ${clause.number}, page ${clause.page}]`).join('\n');
      return {
        status: 'answered',
        mode: 'llm',
        answer: answer && answer !== quotations ? `${answer}\n\nSupporting clauses:\n${quotations}` : quotations,
        citations: evidence.map(({ number, page }) => ({ clause: number, page })),
      };
    } catch {
      return {
        ...extractive,
        status: 'fallback',
        answer: `Local generation unavailable or invalid. Retrieved evidence:\n${extractive.answer}`,
      };
    }
  };
}
