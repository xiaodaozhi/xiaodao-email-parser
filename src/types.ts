// ---------------------------------------------------------------------------
//  Public API types
// ---------------------------------------------------------------------------

export type EmailFormat = 'msg' | 'eml';

export type EmailFormatHint = EmailFormat | 'auto';

export interface ParseOptions {
  /** Force a format, or use signature/header based detection (default). */
  format?: EmailFormatHint;
}

export interface EmlParserOptions {
  /** Maximum accepted source size. Defaults to 100 MiB. */
  maxInputSize?: number;
  rfc822Attachments?: boolean;
  forceRfc822Attachments?: boolean;
  maxNestingDepth?: number;
  maxHeadersSize?: number;
  maxRfc822NestingDepth?: number;
}

export interface EmailParserOptions {
  /** Optional shared ceiling, in addition to the per-format limits. */
  maxInputSize?: number;
  eml?: EmlParserOptions;
  msg?: MsgParserOptions;
}

export interface MsgParserOptions {
  maxInputSize?: number;
  /** Opt in to the legacy fallback that reads recipient headers from body text. */
  inferRecipientsFromBody?: boolean;
}

export interface EmailRecipient {
  name: string | null;
  email: string | null;
}

export interface EmailAttachment {
  filename: string | null;
  content: Buffer | null;
  contentType: string;
  contentId: string | null;
  contentLocation: string | null;
  disposition?: string | null;
  rfc822DepthExceeded?: boolean;
  size: number;
}

export interface ParsedEmail {
  format: EmailFormat;
  subject: string | null;
  from: EmailRecipient | null;
  replyTo: EmailRecipient[];
  to: EmailRecipient[];
  cc: EmailRecipient[];
  bcc: EmailRecipient[];
  body: string | null;
  bodyHtml: string | null;
  bodyRtf: string | null;
  attachments: EmailAttachment[];
  sentDate: Date | null;
  receivedDate: Date | null;
  createdDate: Date | null;
  modifiedDate: Date | null;
  messageClass: string | null;
  importance: 'low' | 'normal' | 'high' | null;
  messageSize: number | null;
  conversationTopic: string | null;
  normalizedSubject: string | null;
  messageId: string | null;
  headers: string | null;
  parsedHeaders: Record<string, string> | null;
  preview: string | null;
  _rawProperties: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
//  Internal types
// ---------------------------------------------------------------------------

export interface RecipientInfo {
  name: string | null;
  email: string | null;
  type: string | null;
}

export type EmailAttachmentInfo = EmailAttachment;

export interface RawEmailData {
  properties: Record<string, unknown>;
  recipients: RecipientInfo[];
  attachments: EmailAttachmentInfo[];
  size?: number;
}

export interface SubStorageBucket {
  props: Buffer | null;
  substg: Record<string, Buffer>;
}

export interface EntryStore {
  topPropsStream: Buffer | null;
  topSubstg: Record<string, Buffer>;
  recipients: Record<string, SubStorageBucket>;
  attachments: Record<string, SubStorageBucket>;
}

export interface PropertyTypeInfo {
  name: string;
  fixedSize: number;
}
