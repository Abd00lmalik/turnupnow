/**
 * Browser polyfill: the @stellar/stellar-sdk dependency chain (notably the
 * @scure/* codec libraries) references Node's `Buffer` global at module
 * top level — e.g. `typeof Buffer.from < "u"` inside @scure/base's base64
 * codec. In a browser `Buffer` is undeclared, so evaluating `Buffer.from`
 * throws a ReferenceError at import time, which kills the entire bundle
 * before React mounts (blank page). The vitest suite runs in Node, where
 * Buffer exists, so tests pass while the browser crashes.
 *
 * The `buffer` package is the standard browser implementation. Install it
 * as a global before the app boots: this module must be the FIRST import
 * in main.tsx so it executes before any stellar-sdk module-level code
 * (Rollup preserves module execution order).
 */
import { Buffer } from "buffer";

const g = globalThis as { Buffer?: unknown };

if (typeof g.Buffer === "undefined") {
  g.Buffer = Buffer;
}

export {};
