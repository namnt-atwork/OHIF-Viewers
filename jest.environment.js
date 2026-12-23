// jsdom has no TextEncoder or TextDecoder. dcmjs 1.0 makes a TextEncoder when
// its module loads, so each test that imports dcmjs needs them before the import.
// jsdom also lacks `structuredClone` (a Node >=17 global), which fake-indexeddb
// needs to clone values into its object stores.
const { TestEnvironment } = require('jest-environment-jsdom');
const { TextEncoder, TextDecoder } = require('util');

// Captured at module load (Node context, before the jsdom sandbox replaces the
// global object) so we can re-inject Node's own implementation into the sandbox.
const nodeStructuredClone = globalThis.structuredClone;

class JsdomWithTextEncoder extends TestEnvironment {
  constructor(config, context) {
    super(config, context);
    this.global.TextEncoder ??= TextEncoder;
    this.global.TextDecoder ??= TextDecoder;
    if (typeof nodeStructuredClone === 'function') {
      this.global.structuredClone ??= nodeStructuredClone;
    }
  }
}

module.exports = JsdomWithTextEncoder;

