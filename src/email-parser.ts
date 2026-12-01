import CFB from 'cfb';
import EmlParser from './eml-parser.js';
import MsgParser, { MissingMapiStreamError, msgRoot } from './msg-parser.js';
import { checkSize, DEFAULT_EML_SIZE, hasCfbSignature, readEmailFile, sizeLimit } from './input.js';
import { parseError } from './errors.js';
import type {
  EmailFormat,
  EmailFormatHint,
  EmailParserOptions,
  ParseOptions,
  ParsedEmail,
} from './types.js';

const KNOWN_EML_HEADERS = new Set([
  'bcc', 'cc', 'content-transfer-encoding', 'content-type', 'date', 'from',
  'message-id', 'mime-version', 'received', 'reply-to', 'sender', 'subject', 'to',
]);

export function detectEmailFormat(buffer: Buffer): EmailFormat | null {
  if (!Buffer.isBuffer(buffer)) {
    throw new TypeError('Input must be a Buffer.');
  }
  if (hasCfbSignature(buffer)) {
    try {
      const cfb = CFB.read(buffer, { type: 'buffer' });
      const target = (msgRoot(cfb) + '__properties_version1.0').toLowerCase();
      return cfb.FullPaths.some(path => path.toLowerCase() === target) ? 'msg' : null;
    } catch {
      return 'msg';
    }
  }
  return looksLikeEml(buffer) ? 'eml' : null;
}

function looksLikeEml(buffer: Buffer): boolean {
  let knownHeader = false;
  let hasHeader = false;
  let start = 0;
  while (start < buffer.length) {
    const lf = buffer.indexOf(10, start);
    let end = lf < 0 ? buffer.length : lf;
    if (end > start && buffer[end - 1] === 13) end--;
    if (end === start) break;
    const first = start === 0;
    const lineBytes = buffer.subarray(start, end);
    start = lf < 0 ? buffer.length : lf + 1;
    if (lineBytes[0] === 32 || lineBytes[0] === 9) {
      if (!hasHeader) return false;
      continue;
    }
    if (first && /^From[ \t]/.test(lineBytes.toString('latin1', 0, 5)) &&
        /^From\s+\S/.test(lineBytes.toString('latin1'))) continue;
    const colon = lineBytes.indexOf(58);
    if (colon <= 0) return false;
    const name = lineBytes.toString('latin1', 0, colon).trimEnd();
    if (!/^[!-9;-~]+$/.test(name)) return false;
    hasHeader = true;
    if (KNOWN_EML_HEADERS.has(name.toLowerCase())) knownHeader = true;
  }
  return knownHeader;
}

function formatHint(options: ParseOptions): EmailFormatHint {
  const hint = options.format ?? 'auto';
  if (hint !== 'auto' && hint !== 'eml' && hint !== 'msg') {
    throw Object.assign(new RangeError(`Unsupported format option: ${String(hint)}.`), { code: 'UNSUPPORTED_FORMAT' });
  }
  return hint;
}

function unsupportedFormat() {
  return parseError('UNSUPPORTED_FORMAT', 'Unsupported email format: expected an Outlook .msg or RFC/MIME .eml file.');
}

/** Auto-detecting parser for both Outlook MSG and RFC/MIME EML files. */
class EmailParser {
  private readonly msgParser: MsgParser;
  private readonly emlParser: EmlParser;
  private readonly emlLimit: number;
  private readonly msgLimit: number;

  public constructor(options: EmailParserOptions = {}) {
    const ceiling = sizeLimit(options.maxInputSize);
    this.emlLimit = Math.min(ceiling, sizeLimit(options.eml?.maxInputSize, DEFAULT_EML_SIZE));
    this.msgLimit = Math.min(ceiling, sizeLimit(options.msg?.maxInputSize));
    this.msgParser = new MsgParser({ ...options.msg, maxInputSize: Number.isFinite(this.msgLimit) ? this.msgLimit : undefined });
    this.emlParser = new EmlParser({ ...options.eml, maxInputSize: this.emlLimit });
  }

  public async parse(buffer: Buffer, options: ParseOptions = {}): Promise<ParsedEmail> {
    if (!Buffer.isBuffer(buffer)) {
      throw new TypeError('Input must be a Buffer. Use parseFile() for file paths.');
    }

    const hint = formatHint(options);
    if (hint === 'msg' || (hint === 'auto' && hasCfbSignature(buffer))) {
      try {
        return this.msgParser.parse(buffer);
      } catch (error) {
        if (hint === 'auto' && error instanceof MissingMapiStreamError) throw unsupportedFormat();
        throw error;
      }
    }
    checkSize(buffer.length, this.emlLimit, 'eml');
    if (hint === 'auto' && !looksLikeEml(buffer)) throw unsupportedFormat();
    return this.emlParser.parse(buffer);
  }

  public async parseFile(filePath: string, options: ParseOptions = {}): Promise<ParsedEmail> {
    const hint = formatHint(options);
    const buffer = await readEmailFile(filePath, hint, this.emlLimit, this.msgLimit);
    return this.parse(buffer, { format: hint });
  }
}

export default EmailParser;
