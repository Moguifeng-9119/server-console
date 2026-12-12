import type { LogChunk } from './types';

export const PAGE = 256 * 1024;
export type LogRow = { byte: number; text: string; marked?: number };
export type LogRequest = { id: number; chunk: LogChunk; needle?: string; select?: number };
export type LogResult = { id: number; rows: LogRow[]; hits: number[]; count: number; error?: string };

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const encoder = new TextEncoder();
const continuation = (byte: number) => (byte & 0xc0) === 0x80;

// A character or match belongs to the block containing its first byte.
// Extend the right edge by up to three bytes and skip a partial character
// at the left edge, including when splitting a single very long line.
export function decodeRows(chunk: LogChunk, select = -1, matchBytes = 0) {
  const { raw, start, offset, end } = chunk;
  let left = offset - start;
  if (offset) while (left < raw.length && continuation(raw[left])) left++;
  const matchStart = select - start;
  const matchEnd = matchStart + matchBytes;
  let right = end - start;
  if (matchStart >= left && matchStart < right && matchEnd <= raw.length) right = Math.max(right, matchEnd);
  while (right < raw.length && continuation(raw[right])) right++;
  const rows: LogRow[] = [];
  while (left < right) {
    let stop = left;
    let limit = Math.min(right, left + 4096);
    if (matchStart >= left && matchStart < limit && matchEnd > limit) limit = Math.min(right, matchEnd);
    while (stop < limit && raw[stop] !== 10) stop++;
    while (stop < right && continuation(raw[stop])) stop++;
    const line = raw[stop] === 10 && stop < right;
    const textEnd = line && stop > left && raw[stop - 1] === 13 ? stop - 1 : stop;
    const text = decoder.decode(raw.subarray(left, textEnd));
    const row: LogRow = { byte: left + start, text };
    const local = select - start;
    if (matchBytes && local >= left && local < stop) {
      row.marked = decoder.decode(raw.subarray(left, local)).length;
    }
    rows.push(row);
    left = stop + Number(line);
  }
  return rows;
}

export function processChunk({ id, chunk, needle = '', select = -1 }: LogRequest): LogResult {
  const { raw, offset, start, end } = chunk;
  if (end - offset > PAGE || raw.length > PAGE + 520) throw new Error('Invalid chunk');
  const query = encoder.encode(needle);
  if (query.length > 512) throw new Error('Invalid search length');
  if (query.length && select >= 0 && (select < offset || select >= end || query.some((b, i) => raw[select - start + i] !== b))) {
    return { id, rows: [], hits: [], count: 0, error: 'TEXT_CHANGED' };
  }
  const hits: number[] = [];
  const rows = !needle || select >= 0 ? decodeRows(chunk, select, query.length) : [];
  let count = 0;
  if (query.length && select < 0) {
    let index = offset - start;
    const last = Math.min(end - start, raw.length - query.length + 1);
    const skip = new Uint16Array(256).fill(query.length);
    for (let i = 0; i < query.length - 1; ++i) skip[query[i]] = query.length - 1 - i;
    while (index < last) {
      let i = query.length - 1;
      while (i >= 0 && raw[index + i] === query[i]) --i;
      if (i < 0) {
        if (hits.length < 250) hits.push(index + start);
        count++;
      }
      index += skip[raw[index + query.length - 1]];
    }
  }
  return { id, rows, hits, count };
}
