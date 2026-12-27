/**
 * Browser polyfill: the stellar-sdk XDR/ScVal codec chain (and parts of
 * the wallet adapter) use Node's Buffer API (Buffer.from(...).toString
 * ("base64") and friends). Browsers have no global Buffer, so without
 * this shim every live-mode chain read would throw a ReferenceError.
 * The `buffer` package is the standard browser implementation; install
 * it as a global before the app boots (and before any lazy import of
 * the stellar layer).
 *
 * Found during live-mode verification against the first production
 * deployment: the vitest suite runs in Node (Buffer exists) and
 * passed, while the browser threw.
 */
import { Buffer } from "buffer";

const g = globalThis as { Buffer?: unknown };

if (typeof g.Buffer === "undefined") {
  g.Buffer = Buffer;
}

export {};
