import 'fake-indexeddb/auto';
import { IndexedDbAdapter } from '../services/storage/IndexedDbAdapter';

let dbCounter = 0;
const uniqueDbName = () => `test-db-${dbCounter++}-${Date.now()}`;

describe('IndexedDbAdapter', () => {
  it('round-trips a plain object and a Uint8Array', async () => {
    const adapter = new IndexedDbAdapter({ dbName: uniqueDbName() });

    const plainObject = { hello: 'world', count: 42, nested: { a: [1, 2, 3] } };
    await adapter.set('obj', plainObject);
    await expect(adapter.get('obj')).resolves.toEqual(plainObject);

    const bytes = new Uint8Array([1, 2, 3, 255, 0]);
    await adapter.set('bytes', bytes);
    const restored = await adapter.get<Uint8Array>('bytes');
    // Realm-agnostic typed-array check: the injected Node structuredClone returns
    // a Uint8Array from Node's realm, so `instanceof Uint8Array` would fail
    // against the jsdom-realm constructor. In a real browser the realms match.
    expect(ArrayBuffer.isView(restored)).toBe(true);
    expect(Array.from(restored)).toEqual([1, 2, 3, 255, 0]);

    await expect(adapter.get('missing')).resolves.toBeUndefined();
  });

  it('lists, deletes and clears keys', async () => {
    const adapter = new IndexedDbAdapter({ dbName: uniqueDbName() });

    await adapter.set('1:a', 1);
    await adapter.set('2:b', 2);

    await expect(adapter.getKeys()).resolves.toEqual(expect.arrayContaining(['1:a', '2:b']));
    await expect(adapter.getKeys('2:')).resolves.toEqual(['2:b']);

    await adapter.delete('1:a');
    await expect(adapter.get('1:a')).resolves.toBeUndefined();

    await adapter.clear();
    await expect(adapter.getKeys()).resolves.toEqual([]);
  });
});
