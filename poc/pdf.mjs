import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const helper = fileURLToPath(new URL('./read-pdf.py', import.meta.url));
const nodeDirectory = dirname(process.execPath);
const locate = (override, bundled, fallback) => override || bundled.find(path => existsSync(path)) || fallback;

export async function readPdfPages(bytes) {
  const python = locate(process.env.BONOD_PYTHON, [join(nodeDirectory, '../../python/python.exe')], 'python');
  const renderer = locate(process.env.BONOD_PDFTOPPM,
    [join(nodeDirectory, '../../native/poppler/Library/bin/pdftoppm.exe')], 'pdftoppm');
  const ocr = locate(process.env.BONOD_TESSERACT, [
    ...[process.env.LOCALAPPDATA, process.env.ProgramFiles].filter(Boolean).map(root => join(root,
      root === process.env.LOCALAPPDATA ? 'Bonod/OCR/tesseract.exe' : 'Tesseract-OCR/tesseract.exe')),
  ], 'tesseract');
  const directory = await mkdtemp(join(tmpdir(), 'bonod-pdf-'));
  const file = join(directory, 'contract.pdf');
  try {
    await writeFile(file, bytes);
    const result = await execute(python, [helper, file, renderer, ocr], {
      windowsHide: true,
      timeout: 180_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    return JSON.parse(result.stdout);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Configure a local Python runtime with pypdf in BONOD_PYTHON.');
    throw new Error(error.stderr?.trim().slice(0, 300) || 'PDF processing did not finish.');
  } finally {
    await rm(file, { force: true });
    await rmdir(directory);
  }
}
