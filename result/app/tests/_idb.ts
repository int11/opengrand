// A small in-memory IndexedDB: only the calls state/idbkept.ts makes, with the real order of things (requests answer
// later, the transaction completes after its last request). Not a test file itself.
import assert from "node:assert/strict";

/** `fail` names an error every write transaction ends with. */
export function fakeIdb(opt: { fail?: string } = {}) {
  const stores = new Map<string, Map<string, unknown>>();
  const later = (f: () => void) => setImmediate(f);
  const db = {
    createObjectStore: (n: string) => void stores.set(n, new Map()),
    transaction(names: string[], mode: string) {
      let open = 0;
      const x: Record<string, any> = {
        error: null,
        objectStore(n: string) {
          assert.ok(names.includes(n));
          const m = stores.get(n)!;
          const req = (f: () => unknown) => {
            open++;
            const r: Record<string, any> = {};
            later(() => {
              r.result = f();
              r.onsuccess?.();
              open--;
              done();
            });
            return r;
          };
          return {
            getAll: () => req(() => [...m.values()].map((v) => structuredClone(v))),
            get: (id: string) => req(() => structuredClone(m.get(id))),
            put: (v: { id: string }) => req(() => (assert.equal(mode, "readwrite"), opt.fail || m.set(v.id, structuredClone(v)))),
            delete: (id: string) => req(() => void m.delete(id)),
          };
        },
      };
      const done = () => later(() => {
        if (open) return;
        if (opt.fail && mode === "readwrite") {
          x.error = { name: opt.fail, message: "no" };
          return x.onabort?.();
        }
        x.oncomplete?.();
      });
      return x;
    },
  };
  return {
    opens: 0,
    stores,
    open() {
      this.opens++;
      const r: Record<string, any> = { result: db };
      later(() => {
        if (!stores.size) r.onupgradeneeded?.();
        r.onsuccess?.();
      });
      return r;
    },
  };
}
