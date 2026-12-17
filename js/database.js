/** IndexedDB برای تاریخچه و تنظیمات. محتوای فایل‌ها هرگز ذخیره نمی‌شود. */
const NAME = 'tabdilyar';
const VERSION = 1;
let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('history')) db.createObjectStore('history', { keyPath: 'id', autoIncrement: true });
      if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings');
    };
    request.onsuccess = () => {
      const db = request.result;
      // اگر داده‌های سایت پاک شود، دفعه‌ی بعد دوباره باز می‌شود
      db.onversionchange = () => { db.close(); dbPromise = null; };
      db.onclose = () => { dbPromise = null; };
      resolve(db);
    };
    request.onerror = () => { dbPromise = null; reject(request.error); };
  });
  return dbPromise;
}

async function run(store, mode, action) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const request = action(tx.objectStore(store));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

const listeners = new Set();
const changed = () => listeners.forEach((f) => f());
export const onHistoryChange = (f) => listeners.add(f);

export async function addHistory(entry) {
  try {
    await run('history', 'readwrite', (s) => s.add({ ...entry, date: Date.now() }));
    changed();
  } catch (error) {
    console.warn('ذخیره‌ی تاریخچه ممکن نشد', error);
  }
}
export const listHistory = () => run('history', 'readonly', (s) => s.getAll()).then((all) => all.reverse().slice(0, 100));
export const deleteHistory = async (id) => { await run('history', 'readwrite', (s) => s.delete(id)); changed(); };
export const clearHistory = async () => { await run('history', 'readwrite', (s) => s.clear()); changed(); };
export const saveSetting = (key, value) => run('settings', 'readwrite', (s) => s.put(value, key)).catch(() => {});
export const loadSetting = (key) => run('settings', 'readonly', (s) => s.get(key)).catch(() => undefined);
