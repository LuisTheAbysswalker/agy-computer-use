// Byte-exact NDJSON stream line framer (`src/shared/ndjson.mjs`).
// Avoids repeated multi-MB string concatenation when streaming base64 image frames over JSON-RPC stdio.

import { MAX_RPC_LINE_BYTES } from './constants.mjs';

const NEWLINE = 0x0a;

export class NdjsonLineFramer {
  #maxLineBytes;
  #onLine;
  #onOverflow;
  #chunks = [];
  #bufferedBytes = 0;

  constructor({ maxLineBytes = MAX_RPC_LINE_BYTES, onLine, onOverflow } = {}) {
    if (typeof onLine !== 'function') {
      throw new TypeError('NdjsonLineFramer requires an onLine callback');
    }
    this.#maxLineBytes = maxLineBytes;
    this.#onLine = onLine;
    this.#onOverflow = typeof onOverflow === 'function' ? onOverflow : null;
  }

  /**
   * Feed a raw Buffer or UTF-8 string chunk into the framer.
   * Returns `false` if the line byte limit was exceeded and the overflow handler fired.
   */
  push(chunk) {
    if (chunk === null || chunk === undefined) return true;
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    if (buf.length === 0) return true;

    let offset = 0;
    while (offset < buf.length) {
      const nlIndex = buf.indexOf(NEWLINE, offset);
      if (nlIndex === -1) {
        const tail = offset === 0 ? buf : buf.subarray(offset);
        this.#bufferedBytes += tail.length;
        if (this.#bufferedBytes > this.#maxLineBytes) {
          this.reset();
          this.#onOverflow?.(this.#maxLineBytes);
          return false;
        }
        this.#chunks.push(tail);
        return true;
      }

      const segment = buf.subarray(offset, nlIndex);
      const lineBytes = this.#bufferedBytes + segment.length;
      if (lineBytes > this.#maxLineBytes) {
        this.reset();
        this.#onOverflow?.(this.#maxLineBytes);
        return false;
      }

      let rawLine;
      if (this.#chunks.length === 0) {
        rawLine = segment.toString('utf8');
      } else {
        if (segment.length > 0) this.#chunks.push(segment);
        rawLine = Buffer.concat(this.#chunks, lineBytes).toString('utf8');
        this.#chunks = [];
        this.#bufferedBytes = 0;
      }

      offset = nlIndex + 1;
      const trimmed = rawLine.trim();
      if (trimmed) {
        this.#onLine(trimmed);
      }
    }
    return true;
  }

  get bufferedBytes() {
    return this.#bufferedBytes;
  }

  reset() {
    this.#chunks = [];
    this.#bufferedBytes = 0;
  }
}
