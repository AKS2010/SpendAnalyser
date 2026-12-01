// IndexedDB persistence: 'kv' holds app state and device settings; 'receipts' holds receipt images.
const DB = 'spendanalyser', VERSION = 1;
let dbp = null;

function open() {
  return dbp ||= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, VERSION);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
      if (!d.objectStoreNames.contains('receipts')) d.createObjectStore('receipts');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function op(store, mode, fn) {
  const d = await open();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const kvGet = k => op('kv', 'readonly', s => s.get(k));
export const kvSet = (k, v) => op('kv', 'readwrite', s => s.put(v, k));
export const kvDel = k => op('kv', 'readwrite', s => s.delete(k));
export const receiptGet = id => op('receipts', 'readonly', s => s.get(id));
export const receiptPut = (id, dataUrl) => op('receipts', 'readwrite', s => s.put(dataUrl, id));
export const receiptDel = id => op('receipts', 'readwrite', s => s.delete(id));
export const receiptClear = () => op('receipts', 'readwrite', s => s.clear());
