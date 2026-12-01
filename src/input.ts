import fs from 'node:fs';
import { open } from 'node:fs/promises';
import { parseError } from './errors.js';
import type { EmailFormat, EmailFormatHint } from './types.js';

export const DEFAULT_EML_SIZE = 100 * 1024 * 1024;
const signature = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

export function hasCfbSignature(buffer: Buffer): boolean {
  return buffer.subarray(0, signature.length).equals(signature);
}

export function sizeLimit(value: number | undefined, fallback = Infinity): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError('maxInputSize must be a positive safe integer.');
  }
  return value;
}

export function checkSize(bytes: number, limit: number, format: EmailFormat): void {
  if (bytes > limit) {
    throw parseError('INPUT_TOO_LARGE', `${format.toUpperCase()} input exceeds the configured ${limit}-byte limit.`);
  }
}

// Use the same descriptor for the size hint and the actual reads. Probe for one
// more byte at the limit, including for growing files and files reporting size 0.
function* fileBuffers(size: number, limit: number, format: EmailFormat, prefix: Buffer):
    Generator<Buffer, Buffer, number> {
  checkSize(Math.max(size, prefix.length), limit, format);
  const expected = Buffer.allocUnsafe(Math.max(size, prefix.length));
  prefix.copy(expected);
  let total = prefix.length;
  while (total < expected.length) {
    const count = yield expected.subarray(total, total + 256 * 1024);
    if (!count) return Buffer.from(expected.subarray(0, total));
    total += count;
  }
  const chunks = [expected];
  while (true) {
    const blockSize = size && chunks.length === 1 ? 1 : 64 * 1024;
    const chunk = Buffer.allocUnsafe(Math.min(blockSize, limit - total + 1));
    const count = yield chunk;
    if (!count) break;
    total += count;
    checkSize(total, limit, format);
    chunks.push(chunk.subarray(0, count));
  }
  return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total);
}

export async function readEmailFile(path: string, hint: EmailFormatHint, emlLimit: number, msgLimit: number): Promise<Buffer> {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    let prefix = Buffer.alloc(0);
    let format = hint;
    if (format === 'auto') {
      const probe = Buffer.alloc(signature.length);
      let length = 0;
      while (length < probe.length) {
        const { bytesRead } = await file.read(probe, length, probe.length - length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      prefix = probe.subarray(0, length);
      format = hasCfbSignature(prefix) ? 'msg' : 'eml';
    }
    const buffers = fileBuffers(size, format === 'msg' ? msgLimit : emlLimit, format, prefix);
    let step = buffers.next();
    while (!step.done) {
      const { bytesRead } = await file.read(step.value, 0, step.value.length);
      step = buffers.next(bytesRead);
    }
    return step.value;
  } finally {
    await file.close();
  }
}

export function readMsgFileSync(path: string, limit: number): Buffer {
  if (limit === Infinity) return fs.readFileSync(path);
  const fd = fs.openSync(path, 'r');
  try {
    const buffers = fileBuffers(fs.fstatSync(fd).size, limit, 'msg', Buffer.alloc(0));
    let step = buffers.next();
    while (!step.done) step = buffers.next(fs.readSync(fd, step.value, 0, step.value.length, null));
    return step.value;
  } finally {
    fs.closeSync(fd);
  }
}
