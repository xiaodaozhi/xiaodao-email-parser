import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import CFB from 'cfb';
import EmailParser, { detectEmailFormat, EmlParser, MsgParser } from '../index.js';

type Stream = [string, Buffer];
type Property = [number, number];
const unicode = (value: string) => Buffer.from(value, 'utf16le');
const recip = (index: number) => '/__recip_version1.0_#' + index.toString(16).padStart(8, '0');
const attach = (index: number) => '/__attach_version1.0_#' + index.toString(16).padStart(8, '0');
const stream = (parent: string, tag: string, data: Buffer): Stream => [parent + '/__substg1.0_' + tag, data];

function properties(headerLength: number, values: Property[] = []) {
  const result = Buffer.alloc(headerLength + 16 * values.length);
  for (const [index, [tag, value]] of values.entries()) {
    result.writeUInt32LE(tag, headerLength + 16 * index);
    result.writeInt32LE(value, headerLength + 16 * index + 8);
  }
  return result;
}

function msg(streams: Stream[], rootProperties: Property[] = []) {
  const cfb = CFB.utils.cfb_new();
  CFB.utils.cfb_add(cfb, '/__properties_version1.0', properties(32, rootProperties));
  for (const [name, bytes] of streams) CFB.utils.cfb_add(cfb, name, bytes);
  return CFB.write(cfb, { type: 'buffer' }) as Buffer;
}

function recipient(parent: string, name: string, email: string): Stream[] {
  return [
    [parent + '/__properties_version1.0', properties(8, [[0x0c150003, 1]])],
    stream(parent, '3001001F', unicode(name)),
    stream(parent, '3003001F', unicode(email)),
  ];
}

test('embedded MSG storages stay separate and auto parsing reads each container once', async t => {
  const inner = attach(0) + '/__substg1.0_3701000D';
  const source = msg([
    ...recipient(recip(0), 'Outer', 'outer@example.org'),
    [attach(0) + '/__properties_version1.0', properties(8, [[0x37050003, 5]])],
    stream(attach(0), '3707001F', unicode('forwarded.msg')),
    [inner + '/__properties_version1.0', properties(24)],
    ...recipient(inner + recip(0), 'Inner', 'inner@example.org'),
    ...recipient(inner + recip(1), 'Other', 'other@example.org'),
    stream(inner + attach(0), '3707001F', unicode('inner.txt')),
    stream(inner + attach(1), '37010102', Buffer.from('inner content')),
  ]);
  const read = t.mock.method(CFB, 'read');
  const parser = new EmailParser();
  const email = await parser.parse(source);
  assert.equal(read.mock.callCount(), 1);
  assert.deepEqual(email.to, [{ name: 'Outer', email: 'outer@example.org' }]);
  assert.deepEqual(email.attachments.map(a => [a.filename, a.content]), [['forwarded.msg', null]]);
  assert.deepEqual((await parser.parse(msg([]))).attachments, []);
});

test('recipient enrichment uses unique identities, including when headers are reordered', async () => {
  const source = msg([
    ...recipient(recip(0), 'Alice', '/o=Example/cn=Alice'),
    ...recipient(recip(1), 'Bob', '/o=Example/cn=Bob'),
    ...recipient(recip(2), 'Pat', '/o=Example/cn=Pat'),
    stream('', '007D001F', unicode('To: Bob <bob@example.org>, Pat <p1@example.org>, Alice <alice@example.org>, Pat <p2@example.org>')),
  ]);
  assert.deepEqual((await new EmailParser().parse(source)).to, [
    { name: 'Alice', email: 'alice@example.org' }, { name: 'Bob', email: 'bob@example.org' },
    { name: 'Pat', email: '/o=Example/cn=Pat' },
  ]);
});

test('body inference is opt-in through both MSG entry points', async () => {
  const source = msg([stream('', '1000001F', unicode('Forwarded message\r\nTo: old@example.org\r\n\r\nold body'))]);
  assert.deepEqual(new MsgParser().parse(source).to, []);
  const email = await new EmailParser({ msg: { inferRecipientsFromBody: true } }).parse(source);
  assert.equal(email.to[0].email, 'old@example.org');
});

test('MSG message code page reaches subobjects and stays distinct from the HTML code page', () => {
  const gbk = Buffer.from([0xb2, 0xe2, 0xca, 0xd4, 0]);
  const fields: Stream[] = [
    stream('', '0037001E', gbk),
    stream('', '10130102', Buffer.from('正文', 'utf8')),
    stream(recip(0), '3001001E', gbk),
    [recip(0) + '/__properties_version1.0', properties(8, [[0x0c150003, 1]])],
    stream(attach(0), '3707001E', gbk),
  ];
  const email = new MsgParser().parse(msg(fields, [[0x3ffd0003, 936], [0x3fde0003, 65001]]));
  assert.deepEqual([email.subject, email.to[0].name, email.attachments[0].filename, email.bodyHtml],
    ['测试', '测试', '测试', '正文']);
  const fallback = new MsgParser().parse(msg(fields, [[0x3fde0003, 936]]));
  assert.equal(fallback.attachments[0].filename, '测试');
  const preferred = new MsgParser().parse(msg([...fields, stream('', '0037001F', unicode('Unicode'))]));
  assert.equal(preferred.subject, 'Unicode');
});

test('MSG prefers the stored Internet Message-ID and falls back to the transport header', () => {
  const header = stream('', '007D001F', unicode('Message-ID: <header@example.org>'));
  const stored = stream('', '1035001F', unicode('<stored@example.org>'));
  const parser = new MsgParser();
  assert.equal(parser.parse(msg([stored])).messageId, '<stored@example.org>');
  assert.equal(parser.parse(msg([stored, header])).messageId, '<stored@example.org>');
  assert.equal(parser.parse(msg([header])).messageId, '<header@example.org>');
});

test('long folded headers are detected and MIME limit errors keep their cause', async () => {
  const raw = 'From: sender@example.org\r\nSubject: valid\r\nX-Trace: start' + ('\r\n ' + 'a'.repeat(900)).repeat(310);
  const source = Buffer.from(raw + '\r\n\r\nhello');
  assert.equal(detectEmailFormat(source), 'eml');
  assert.equal((await new EmailParser().parse(source)).headers, raw);
  await assert.rejects(new EmailParser({ eml: { maxHeadersSize: 1024 } }).parse(source), (error: Error) => {
    assert.equal((error as NodeJS.ErrnoException).code, 'MIME_LIMIT');
    assert.ok(error.cause instanceof Error);
    assert.equal((error.cause as NodeJS.ErrnoException).code, 'EMAXHEADERSIZE');
    return true;
  });
});

test('headers, priorities, preview boundaries and mixed line endings are preserved', async () => {
  for (const [priority, expected] of [['non-urgent', 'low'], ['urgent', 'high'], ['normal', 'normal'], ['5 (Lowest)', 'low']]) {
    const raw = 'From: x@example.org\r\nConstructor: one\nConstructor: two\r\nPriority: ' + priority +
      '\r\nContent-Type: text/plain; charset=utf-8';
    const email = await new EmailParser().parse(Buffer.from(raw + '\n\r\n' + 'a'.repeat(254) + '🙂x'));
    assert.equal(email.parsedHeaders?.constructor, 'one, two');
    assert.equal(email.headers, raw);
    assert.equal(email.importance, expected);
    assert.equal(email.preview, 'a'.repeat(254));
  }
  const result = new MsgParser().parse(msg([stream('', '007D001F', unicode('Constructor: ok\r\nPriority: non-urgent'))]));
  assert.equal(result.parsedHeaders?.constructor, 'ok');
  assert.equal(result.importance, 'low');
});

test('Content-Location belongs to its MIME part across inline forwarded mail and duplicate filenames', async () => {
  const image = (location: string) => ['Content-Type: image/png', 'Content-Disposition: inline; filename="logo.png"',
    'Content-Location: ' + location, 'Content-Transfer-Encoding: base64', '', 'AQID'];
  const source = Buffer.from(['From: a@example.org', 'Content-Type: multipart/mixed; boundary=p', '',
    '--p', ...image('outer/logo.png'), '--p', 'Content-Type: message/rfc822', 'Content-Disposition: inline', '',
    'From: inner@example.org', 'Content-Type: multipart/related; boundary=q', '',
    '--q', 'Content-Type: text/html', '', '<img src="inner/logo.png">', '--q', ...image('inner/logo.png'),
    '--q--', '--p--', ''].join('\r\n'));
  const [outer, inner] = (await new EmailParser().parse(source)).attachments;
  assert.deepEqual([outer.contentLocation, inner.contentLocation], ['outer/logo.png', 'inner/logo.png']);
  assert.equal(inner.disposition, 'inline');
  assert.equal(inner.rfc822DepthExceeded, false);
  assert.deepEqual(inner.content, Buffer.from([1, 2, 3]));
  const capped = await new EmlParser({ maxRfc822NestingDepth: 0 }).parse(source);
  assert.equal(capped.attachments[1].rfc822DepthExceeded, true);
});

test('file and Buffer limits apply through auto, explicit and dedicated parsers', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'email-parser-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = msg([]);
  const filename = path.join(dir, 'no-extension');
  await writeFile(filename, source);
  const msgParser = new MsgParser({ maxInputSize: source.length - 1 });
  assert.throws(() => msgParser.parseFile(filename), { code: 'INPUT_TOO_LARGE' });
  assert.throws(() => msgParser.parse(source), { code: 'INPUT_TOO_LARGE' });
  const limited = new EmailParser({ maxInputSize: source.length - 1 });
  await assert.rejects(limited.parseFile(filename), { code: 'INPUT_TOO_LARGE' });
  await assert.rejects(limited.parseFile(filename, { format: 'msg' }), { code: 'INPUT_TOO_LARGE' });
  const exact = new EmailParser({ eml: { maxInputSize: 4 }, msg: { maxInputSize: source.length } });
  assert.equal((await exact.parseFile(filename)).format, 'msg');
  const eml = Buffer.from('Subject: limit\r\n\r\nHello');
  await writeFile(filename, eml);
  await assert.rejects(exact.parseFile(filename), { code: 'INPUT_TOO_LARGE' });
  await assert.rejects(new EmlParser({ maxInputSize: 4 }).parseFile(filename), { code: 'INPUT_TOO_LARGE' });
  assert.equal((await new EmlParser({ maxInputSize: eml.length }).parseFile(filename)).subject, 'limit');
  // Simulate a file growing after stat. Both readers must enforce the actual bytes read.
  const handle = await open(filename);
  const prototype = Object.getPrototypeOf(handle);
  await handle.close();
  t.mock.method(prototype, 'stat', async () => ({ size: 4 }));
  await assert.rejects(new EmlParser({ maxInputSize: 12 }).parseFile(filename), { code: 'INPUT_TOO_LARGE' });
  t.mock.method(fs, 'fstatSync', () => ({ size: 4 }));
  assert.throws(() => new MsgParser({ maxInputSize: 12 }).parseFile(filename), { code: 'INPUT_TOO_LARGE' });
});

test('unsupported input, corrupt MSG and file system errors remain distinguishable', async () => {
  const parser = new EmailParser();
  await assert.rejects(parser.parse(Buffer.from('plain text')), { code: 'UNSUPPORTED_FORMAT' });
  await assert.rejects(parser.parse(Buffer.from('d0cf11e0a1b11ae1', 'hex')), { code: 'INVALID_MSG' });
  await assert.rejects(parser.parseFile(path.join(os.tmpdir(), 'missing-directory-for-parser-test', 'missing.msg')), { code: 'ENOENT' });
});

test('the CLI prints bare addresses and identifies an RTF-only body', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'email-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'message.msg');
  const rtf = Buffer.from('{\\rtf1 hello}');
  const header = Buffer.alloc(16);
  header.writeUInt32LE(12 + rtf.length);
  header.writeUInt32LE(rtf.length, 4);
  header.writeUInt32LE(0x414c454d, 8);
  await writeFile(filename, msg([stream('', '007D001F', unicode('From: sender@example.org')),
    stream('', '10090102', Buffer.concat([header, rtf]))]));
  const output = execFileSync(process.execPath, ['--import', 'tsx', 'examples/parse.ts', filename], { encoding: 'utf8' });
  assert.match(output, /From:\s+sender@example.org/);
  assert.match(output, /\(RTF body\)/);
  assert.doesNotMatch(output, /null <|no body content/);
});
