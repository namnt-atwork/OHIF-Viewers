/**
 * Registry of per-domain capture/restore modules.
 *
 * Each module owns one slice of viewer state (grid, presentations, measurements,
 * …). `capture()` snapshots every registered slice into a single record object
 * keyed by module id; `restore()` hands each slice back to its owning module.
 */

export interface CaptureRestoreContext {
  servicesManager: unknown;
}

export interface CaptureModule {
  /** Unique, stable id — used as the key in the captured record. */
  id: string;
  capture: (context: CaptureRestoreContext) => unknown;
  restore: (saved: unknown, context: CaptureRestoreContext) => void | Promise<void>;
}

export class CaptureRegistry {
  private modules = new Map<string, CaptureModule>();

  register(module: CaptureModule): void {
    if (!module || !module.id) {
      throw new Error('captureRegistry: cannot register a module without an id');
    }
    this.modules.set(module.id, module);
  }

  unregister(id: string): boolean {
    return this.modules.delete(id);
  }

  get(id: string): CaptureModule | undefined {
    return this.modules.get(id);
  }

  list(): CaptureModule[] {
    return Array.from(this.modules.values());
  }

  clear(): void {
    this.modules.clear();
  }

  async capture(context: CaptureRestoreContext): Promise<Record<string, unknown>> {
    const record: Record<string, unknown> = {};
    for (const module of this.modules.values()) {
      record[module.id] = await module.capture(context);
    }
    return record;
  }

  async restore(
    record: Record<string, unknown>,
    context: CaptureRestoreContext
  ): Promise<void> {
    for (const module of this.modules.values()) {
      if (Object.prototype.hasOwnProperty.call(record, module.id)) {
        await module.restore(record[module.id], context);
      }
    }
  }
}
