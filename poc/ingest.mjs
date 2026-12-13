import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import { indexContract } from './retrieval.mjs';
import { readPdfPages } from './pdf.mjs';

const maxTextBytes = 128 * 1024;
const maxPdfBytes = 8 * 1024 * 1024;
const headingLabel = /^(?:clause|article|البند|المادة|الماده)(?=\s|[0-9٠-٩۰-۹])/i;
const clauseHeading = /^(?:clause|article|البند|المادة|الماده)\s*([0-9٠-٩۰-۹]+(?:\.[0-9٠-٩۰-۹]+)*)(?=\s|[.:-]|$)\s*[.:-]?\s*(.*)$/i;

export function contractByteLimit(name) {
  const extension = extname(name).toLowerCase();
  if (extension === '.pdf') return maxPdfBytes;
  if (extension === '.txt') return maxTextBytes;
  throw new Error('Upload a .pdf or UTF-8 .txt contract.');
}

export async function ingestContract(bytes, { name, tenantId }) {
  const limit = contractByteLimit(name);
  if (!bytes.length || bytes.length > limit) throw new Error('Contract is empty or exceeds the file size limit.');
  let pages;
  if (extname(name).toLowerCase() === '.pdf') {
    if (bytes.subarray(0, 5).toString('ascii') !== '%PDF-') throw new Error('Upload a valid PDF file.');
    pages = await readPdfPages(bytes);
  } else {
    const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (source.includes('\0')) throw new Error('Contract contains binary data.');
    pages = source.replaceAll('\r\n', '\n').split(/\f|^--- page ---[ \t]*$/mi)
      .map(text => ({ text, source: 'text' }));
  }

  const clauses = [];
  const ocrPages = [];
  const reviewPages = new Set();
  let previousHeading;
  for (const [index, page] of pages.entries()) {
    const pageNumber = index + 1;
    if (page.source === 'ocr') ocrPages.push(pageNumber);
    const text = page.text.normalize('NFKC').replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '').trim();
    if (!text) {
      if (page.source === 'ocr') reviewPages.add(pageNumber);
      previousHeading = undefined;
      continue;
    }
    let current;
    const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
    if (previousHeading && !headingLabel.test(lines[0])) {
      current = { ...previousHeading, page: pageNumber, text: '' };
      clauses.push(current);
    }
    for (const line of lines) {
      const match = clauseHeading.exec(line);
      if (match) {
        const number = match[1].replace(/[٠-٩۰-۹]/g, digit => String('٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹'.indexOf(digit) % 10));
        previousHeading = { number, heading: match[2] };
        current = { ...previousHeading, page: pageNumber, text: '' };
        clauses.push(current);
      } else if (page.source === 'ocr' && headingLabel.test(line)) {
        reviewPages.add(pageNumber);
        current = previousHeading = undefined;
      } else if (current) {
        current.text += `${current.text ? ' ' : ''}${line}`;
      }
    }
  }
  const chunks = clauses.flatMap(clause => {
    const text = clause.text || clause.heading;
    const heading = clause.text ? clause.heading : '';
    return (text.match(/.{1,520}(?=\s|$)|.{1,520}/gu) ?? [])
      .map(chunk => ({ ...clause, heading, text: chunk.trim() })).filter(chunk => chunk.text);
  });
  if (!chunks.length) throw new Error('Add numbered Clause or البند headings with text below them.');
  const indexed = indexContract({ tenantId, id: randomUUID(), clauses: chunks, pageCount: pages.length, ocrPages, reviewPages: [...reviewPages] });
  if (!indexed.clauses.length) throw new Error('No usable clauses remain after the content scan.');
  return indexed;
}

export async function ingestFile(path, tenantId) {
  const file = await open(path);
  try {
    if (!(await file.stat()).isFile()) throw new Error('Choose a contract file.');
    const buffer = Buffer.alloc(contractByteLimit(path) + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    return ingestContract(buffer.subarray(0, length), { name: path, tenantId });
  } finally {
    await file.close();
  }
}
