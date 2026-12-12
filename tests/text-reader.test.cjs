import { describe, expect, it, vi } from 'vitest';
import { Readable, PassThrough } from 'node:stream';
import { TextReader, CHUNK, MAX_TEXT, range, digest } from '../electron/text-reader.cjs';
import { PAGE, processChunk } from '../src/log-reader.ts';

const file = { id: 'host', path: '/log' };
function fixture(data) {
  const storage = { bytes: Buffer.from(data), mtime: 1, mode: 0o100644 };
  const createReadStream = vi.fn((_path, { start, end }) => Readable.from([storage.bytes.subarray(start, end + 1)]));
  const reader = new TextReader({ getConnection: async () => ({
    sftp: async () => ({ createReadStream }),
    statRemote: async () => ({ size: storage.bytes.length, mtime: storage.mtime, mode: storage.mode }),
  }) });
  return { storage, reader, createReadStream };
}
describe('SFTP text ranges and off-thread search', () => {
  it('limits image previews to 2 MiB and ignores special files before opening a stream', async () => {
    const cap = 2 * 1024 * 1024;
    const { reader, storage, createReadStream } = fixture(Buffer.alloc(cap + 1, 254));
    const image = { ...file, path: '/img.JPEG' };
    const result = await reader.binary(image);
    expect(result).toMatchObject({ mime: 'image/jpeg', truncated: true, size: cap + 1 });
    expect(Buffer.from(result.data, 'base64').equals(storage.bytes.subarray(0, cap))).toBe(true);
    expect(createReadStream).toHaveBeenCalledWith(image.path, { start: 0, end: cap - 1 });
    storage.mode = 0o010600;
    await expect(reader.binary(image)).rejects.toThrow('ordinary');
    expect(createReadStream).toHaveBeenCalledTimes(1);
  });
  it('rejects early image stream close and refuses invalid ranges, including empty offsets', async () => {
    const { reader, createReadStream } = fixture('image');
    createReadStream.mockImplementationOnce(() => {
      const stream = new PassThrough();
      queueMicrotask(() => stream.destroy());
      return stream;
    });
    await expect(reader.binary(file)).rejects.toThrow('interrupted');
    for (const [start, length] of [[0, NaN], [-1, 0], [0, 2097153]]) expect(() => range({}, '', start, length)).toThrow('Invalid read range');
  });
  it('fingerprints exact bytes including BOM and CRLF, rejects invalid encodings and special files', async () => {
    const data = '\ufeff你好\r\nline\r\n', { reader, storage } = fixture(data);
    expect(await reader.read(file)).toMatchObject({ text: data, contentHash: digest(storage.bytes), truncated: false });
    storage.bytes = Buffer.from([255, 255]); await expect(reader.read(file)).rejects.toMatchObject({ code: 'TEXT_ENCODING' });
    storage.bytes = Buffer.from([0]); await expect(reader.read(file)).rejects.toThrow();
    storage.mode = 0o010600; await expect(reader.read(file)).rejects.toThrow('ordinary');
  });
  it('sets an upper bound for a giant line and never runs a remote shell for tails', async () => {
    const { reader, storage } = fixture('a'.repeat(MAX_TEXT - 2) + '汉'.repeat(MAX_TEXT));
    const head = await reader.read(file);
    expect(head.truncated).toBe(true); expect(head.contentHash).toBeUndefined(); expect(head.text.endsWith('a')).toBe(true);
    const tail = await reader.read({ ...file, tail: true });
    expect(tail.text).toMatch(/^汉+$/); expect(Buffer.byteLength(tail.text)).toBeLessThanOrEqual(MAX_TEXT);
    storage.bytes = Buffer.from(Array.from({ length: 501 }, (_, i) => i + '\n').join(''));
    expect((await reader.read({ ...file, tail: true })).text.startsWith('1\n')).toBe(true);
  });
  it('supports empty files, refuses non-aligned and unsafe offsets, short reads and stalled streams', async () => {
    const { reader } = fixture('');
    expect((await reader.read(file)).contentHash).toEqual(digest(Buffer.alloc(0)));
    expect((await reader.chunk(file)).end).toEqual(0);
    for (const offset of [1, -1, Infinity, Number.MAX_SAFE_INTEGER + 1]) await expect(reader.chunk({ ...file, offset })).rejects.toThrow();
    await expect(range({ createReadStream: () => Readable.from([Buffer.from('a')]) }, '', 0, 10)).rejects.toMatchObject({ code: 'TEXT_CHANGED' });
    const stream = new PassThrough();
    await expect(range({ createReadStream: () => stream }, '', 0, 10, 20)).rejects.toThrow('timed out');
    expect(stream.destroyed).toBe(true);
  });
  it.each([1, 2, 3])('matches across byte boundaries without duplicating split UTF-8 characters (%i)', async (bytes) => {
    expect(PAGE).toEqual(CHUNK);
    const text = 'x'.repeat(PAGE - bytes) + '🧪汉abc\n还有一行';
    const { reader } = fixture(text);
    const a = await reader.chunk(file), b = await reader.chunk({ ...file, offset: PAGE, snapshot: a.snapshot });
    const joined = [a, b].flatMap((chunk) => processChunk({ id: 0, chunk }).rows.map((row) => row.text)).join('');
    expect(joined).toBe(text.replace('\n', ''));
    const hits = [a, b].flatMap((chunk) => processChunk({ id: 1, chunk, needle: '🧪汉abc' }).hits);
    expect(hits).toEqual([PAGE - bytes]);
    const marked = processChunk({ id: 2, chunk: a, select: hits[0], needle: '🧪汉abc' }).rows.find((row) => row.marked != null);
    expect(marked.text.slice(marked.marked)).toBe('🧪汉abc');
    expect(processChunk({ id: 2, chunk: a, select: hits[0], needle: 'old' }).error).toBe('TEXT_CHANGED');
    expect(processChunk({ id: 2, chunk: b, needle: '还有' }).hits).toEqual([Buffer.byteLength(text.split('\n')[0]) + 1]);
  });
  it('keeps a selected match intact across the long-line display boundary', async () => {
    const { reader } = fixture('x'.repeat(4095) + 'abcde');
    const chunk = await reader.chunk(file);
    const result = processChunk({ id: 5, chunk, needle: 'abcde', select: 4095 });
    expect(result.rows[0].text.slice(result.rows[0].marked)).toBe('abcde');
  });
  it('limits results but counts every overlapping literal match', async () => {
    const { reader } = fixture('a'.repeat(1000) + '(a+)+$');
    const chunk = await reader.chunk(file);
    const found = processChunk({ id: 2, chunk, needle: 'aa' });
    expect(found.count).toBe(999); expect(found.hits.length).toBe(250);
    expect(processChunk({ id: 3, chunk, needle: '(a+)+$' }).hits).toEqual([1000]);
    expect(() => processChunk({ id: 4, chunk, needle: '汉'.repeat(200) })).toThrow();
  });
  it('keeps one upper bound across appends and detects rotation, rewrites and truncation', async () => {
    const { storage, reader, createReadStream } = fixture('x'.repeat(PAGE) + 'end');
    const { snapshot } = await reader.chunk(file);
    const more = () => reader.chunk({ ...file, offset: PAGE, snapshot });
    storage.bytes = Buffer.concat([storage.bytes, Buffer.from('abc')]); storage.mtime++;
    const next = await more();
    expect(next.currentSize).toBe(snapshot.size + 3); expect(next.end).toBe(snapshot.size);
    expect(processChunk({ id: 0, chunk: next, needle: 'abc' }).count).toBe(0);
    storage.bytes[0] = 66; await expect(more()).rejects.toMatchObject({ code: 'TEXT_CHANGED' });
    storage.bytes[0] = 120; storage.bytes = storage.bytes.subarray(0, snapshot.size);
    await expect(more()).rejects.toMatchObject({ code: 'TEXT_CHANGED' });
    storage.bytes = Buffer.alloc(0); await expect(more()).rejects.toMatchObject({ code: 'TEXT_CHANGED' });
    for (const [, { start, end }] of createReadStream.mock.calls) expect(end - start).toBeLessThan(CHUNK + 520);
  });
});
