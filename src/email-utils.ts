import { addressParser, decodeWords } from '#postal-mime';
import type { Address, Header } from 'postal-mime';
import type { EmailRecipient } from './types.js';

const HEADER_NAME_PATTERN = /^[!-9;-~]+$/;
const CODE_PAGE_LABELS: Record<number, string> = {
  65001: 'utf-8',
  1200: 'utf-16le',
  20127: 'us-ascii',
  28591: 'iso-8859-1',
  936: 'gbk',
  932: 'shift_jis',
  949: 'euc-kr',
  950: 'big5',
  1250: 'windows-1250',
  1251: 'windows-1251',
  1252: 'windows-1252',
  1253: 'windows-1253',
  1254: 'windows-1254',
  1255: 'windows-1255',
  1256: 'windows-1256',
  1257: 'windows-1257',
  1258: 'windows-1258',
};

export function parseHeaderBlock(raw: string): Record<string, string> | null {
  if (!raw.trim()) return null;

  const result: Record<string, string> = Object.create(null);
  let currentKey: string | null = null;

  for (const line of raw.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && currentKey) {
      result[currentKey] += ` ${line.trim()}`;
      continue;
    }

    const separator = line.indexOf(':');
    if (separator <= 0) {
      currentKey = null;
      continue;
    }

    const key = line.slice(0, separator).trim().toLowerCase();
    if (!/^[!-9;-~]+$/.test(key)) {
      currentKey = null;
      continue;
    }

    currentKey = key;
    const value = line.slice(separator + 1).trim();
    result[key] = result[key] ? `${result[key]}, ${value}` : value;
  }

  return Object.keys(result).length > 0 ? result : null;
}

export function headersToRecord(headers: Header[]): Record<string, string> | null {
  if (headers.length === 0) return null;

  const result: Record<string, string> = Object.create(null);
  for (const header of headers) {
    if (!HEADER_NAME_PATTERN.test(header.key)) continue;
    const key = header.key.toLowerCase();
    result[key] = result[key]
      ? `${result[key]}, ${header.value}`
      : header.value;
  }
  return result;
}

export function extractRawHeaders(buffer: Buffer): string | null {
  let start = 0;
  let end = buffer.length;
  while (start < buffer.length) {
    const lf = buffer.indexOf(10, start);
    if (lf < 0) break;
    if (lf === start || (lf === start + 1 && buffer[start] === 13)) {
      end = Math.max(0, start - 1);
      if (end && buffer[end - 1] === 13) end--;
      break;
    }
    start = lf + 1;
  }
  const headers = buffer.toString('latin1', 0, end);
  return headers.trim() ? headers : null;
}

export function decodeMimeWords(value: string | null | undefined): string | null {
  if (!value) return null;
  return decodeWords(value);
}

function flattenAddresses(addresses: Address[]): EmailRecipient[] {
  const result: EmailRecipient[] = [];
  for (const item of addresses) {
    if (item.group) {
      result.push(...flattenAddresses(item.group));
    } else {
      result.push({
        name: item.name ? decodeWords(item.name) : null,
        email: item.address || null,
      });
    }
  }
  return result;
}

export function parseAddressHeader(value: string | undefined): EmailRecipient[] {
  if (!value) return [];
  try {
    return flattenAddresses(addressParser(value));
  } catch {
    return [];
  }
}

export function addressToRecipients(address: Address | Address[] | undefined): EmailRecipient[] {
  if (!address) return [];
  return flattenAddresses(Array.isArray(address) ? address : [address]);
}

export function toValidDate(value: string | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function receivedDateFromHeaders(headers: Header[]): Date | null {
  const deliveryDate = headers.find(header => header.key === 'delivery-date')?.value;
  const parsedDeliveryDate = toValidDate(deliveryDate);
  if (parsedDeliveryDate) return parsedDeliveryDate;

  const received = headers.find(header => header.key === 'received')?.value;
  if (!received) return null;
  const separator = received.lastIndexOf(';');
  return separator >= 0 ? toValidDate(received.slice(separator + 1).trim()) : null;
}

export function normalizeSubject(subject: string | null | undefined): string | null {
  if (!subject) return null;
  const normalized = subject.replace(/^\s*((re|fw|fwd)\s*:\s*)+/i, '').trim();
  return normalized || subject.trim() || null;
}

export function createPreview(text: string | null | undefined, html?: string | null): string | null {
  const source = text?.trim()
    ? text
    : html?.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
  if (!source) return null;
  const compact = source.replace(/\s+/g, ' ').trim();
  if (compact.length <= 255) return compact || null;
  const last = compact.charCodeAt(254);
  return compact.slice(0, last >= 0xd800 && last <= 0xdbff ? 254 : 255);
}

export function parseImportance(headers: Record<string, string> | null): 'low' | 'normal' | 'high' {
  if (!headers) return 'normal';
  const importance = headers.importance?.trim().toLowerCase();
  if (importance === 'high') return 'high';
  if (importance === 'low') return 'low';
  if (importance === 'normal') return 'normal';

  const priority = headers['x-priority'] || headers['x-msmail-priority'] || headers.priority;
  const token = priority?.trim().toLowerCase().replace(/\s*\([^()]*\)$/, '').trim();
  if (['high', 'highest', 'urgent', '1', '2'].includes(token ?? '')) return 'high';
  if (['low', 'lowest', 'non-urgent', '4', '5'].includes(token ?? '')) return 'low';
  return 'normal';
}

export function decodeBuffer(buffer: Buffer, codePage?: number): string {
  const label = codePage ? CODE_PAGE_LABELS[codePage] : undefined;
  try {
    return new TextDecoder(label || 'utf-8').decode(buffer).replace(/\0+$/, '');
  } catch {
    return buffer.toString('utf8').replace(/\0+$/, '');
  }
}

export function normalizeContentId(value: string | null | undefined): string | null {
  if (!value) return null;
  const normalized = value.trim().replace(/^<|>$/g, '');
  return normalized || null;
}
