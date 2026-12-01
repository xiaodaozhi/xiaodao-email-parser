import PostalMime from '#postal-mime';
import { checkSize, DEFAULT_EML_SIZE, readEmailFile, sizeLimit } from './input.js';
import { parseError } from './errors.js';
import type { PostalMimeOptions } from 'postal-mime';
import {
  addressToRecipients,
  createPreview,
  decodeMimeWords,
  extractRawHeaders,
  headersToRecord,
  normalizeContentId,
  normalizeSubject,
  parseImportance,
  receivedDateFromHeaders,
  toValidDate,
} from './email-utils.js';
import type { EmlParserOptions, ParsedEmail } from './types.js';

/** Parser for RFC 5322 / MIME `.eml` messages. */
class EmlParser {
  private readonly maxInputSize: number;
  private readonly postalOptions: PostalMimeOptions;

  public constructor(options: EmlParserOptions = {}) {
    const { maxInputSize, ...postalOptions } = options;
    this.maxInputSize = sizeLimit(maxInputSize, DEFAULT_EML_SIZE);
    this.postalOptions = { ...postalOptions, attachmentEncoding: 'arraybuffer' };
  }

  public async parse(buffer: Buffer): Promise<ParsedEmail> {
    if (!Buffer.isBuffer(buffer)) {
      throw new TypeError('Input must be a Buffer. Use parseFile() for file paths.');
    }
    checkSize(buffer.length, this.maxInputSize, 'eml');

    let email;
    try {
      email = await PostalMime.parse(buffer, this.postalOptions);
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      const isLimit = error instanceof Error && 'code' in error && String(error.code).startsWith('EMAX');
      throw parseError(isLimit ? 'MIME_LIMIT' : 'INVALID_EML', `Invalid .eml file: ${detail}`, error);
    }

    const parsedHeaders = headersToRecord(email.headers);
    const from = addressToRecipients(email.from)[0] ?? null;
    const body = email.text || null;
    const bodyHtml = email.html || null;

    return {
      format: 'eml',
      subject: email.subject || null,
      from,
      replyTo: addressToRecipients(email.replyTo),
      to: addressToRecipients(email.to),
      cc: addressToRecipients(email.cc),
      bcc: addressToRecipients(email.bcc),
      body,
      bodyHtml,
      bodyRtf: null,
      attachments: email.attachments.map(attachment => {
        const content = typeof attachment.content === 'string'
          ? Buffer.from(attachment.content, attachment.encoding === 'base64' ? 'base64' : 'utf8')
          : attachment.content instanceof ArrayBuffer
            ? Buffer.from(attachment.content)
            : Buffer.from(attachment.content.buffer, attachment.content.byteOffset, attachment.content.byteLength);
        return {
          filename: attachment.filename || null,
          content,
          contentType: attachment.mimeType || 'application/octet-stream',
          contentId: normalizeContentId(attachment.contentId),
          contentLocation: 'contentLocation' in attachment && typeof attachment.contentLocation === 'string'
            ? attachment.contentLocation.trim() || null : null,
          disposition: attachment.disposition,
          rfc822DepthExceeded: attachment.rfc822DepthExceeded ?? false,
          size: content.length,
        };
      }),
      sentDate: toValidDate(email.date),
      receivedDate: receivedDateFromHeaders(email.headers),
      createdDate: null,
      modifiedDate: null,
      messageClass: null,
      importance: parseImportance(parsedHeaders),
      messageSize: buffer.length,
      conversationTopic: decodeMimeWords(parsedHeaders?.['thread-topic']),
      normalizedSubject: normalizeSubject(email.subject),
      messageId: email.messageId || null,
      headers: extractRawHeaders(buffer),
      parsedHeaders,
      preview: createPreview(body, bodyHtml),
      _rawProperties: {
        sender: email.sender ?? null,
        deliveredTo: email.deliveredTo ?? null,
        returnPath: email.returnPath ?? null,
        inReplyTo: email.inReplyTo ?? null,
        references: email.references ?? null,
        headers: email.headers,
      },
    };
  }

  public async parseFile(filePath: string): Promise<ParsedEmail> {
    return this.parse(await readEmailFile(filePath, 'eml', this.maxInputSize, Infinity));
  }
}

export default EmlParser;
