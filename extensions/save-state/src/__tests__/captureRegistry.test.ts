import { CaptureRegistry } from '../registry/captureRegistry';

describe('CaptureRegistry', () => {
  it('registers and unregisters modules', () => {
    const registry = new CaptureRegistry();
    const mod = { id: 'grid', capture: () => ({}), restore: () => {} };

    registry.register(mod);
    expect(registry.get('grid')).toBe(mod);
    expect(registry.list()).toHaveLength(1);

    expect(registry.unregister('grid')).toBe(true);
    expect(registry.get('grid')).toBeUndefined();
  });

  it('rejects modules without an id', () => {
    const registry = new CaptureRegistry();
    expect(() =>
      registry.register({ id: '', capture: () => ({}), restore: () => {} })
    ).toThrow();
  });

  it('captures and restores each module', async () => {
    const registry = new CaptureRegistry();
    const restored: unknown[] = [];

    registry.register({ id: 'a', capture: () => 'value-a', restore: v => restored.push(v) });
    registry.register({ id: 'b', capture: async () => 42, restore: v => restored.push(v) });

    const record = await registry.capture({ servicesManager: {} });
    expect(record).toEqual({ a: 'value-a', b: 42 });

    await registry.restore(record, { servicesManager: {} });
    expect(restored).toEqual(['value-a', 42]);
  });

  it('skips restore when the record has no entry for a module', async () => {
    const registry = new CaptureRegistry();
    const restore = jest.fn();
    registry.register({ id: 'a', capture: () => 1, restore });

    await registry.restore({}, { servicesManager: {} });
    expect(restore).not.toHaveBeenCalled();
  });
});
