/**
 * LogicWhileLiRE — IndexedDB Offline Answer Store & Buffer
 * Ensures zero-loss answer persistence even during network drops, tab crashes, or unexpected reloads.
 */

export interface BufferedAnswer {
  id: string; // `${examCode}_${hallTicket}_${questionId}`
  examCode: string;
  hallTicket: string;
  questionId: string;
  answer: number | string | null;
  type?: 'mcq' | 'code' | 'aptitude' | 'essay';
  synced: boolean;
  updatedAt: number;
}

const DB_NAME = 'LogicWhileLiREOfflineDB';
const DB_VERSION = 1;
const STORE_NAME = 'pending_answers';

function getIndexedDB(): IDBFactory | null {
  if (typeof window === 'undefined') return null;
  return window.indexedDB || (window as unknown as { mozIndexedDB?: IDBFactory; webkitIndexedDB?: IDBFactory }).webkitIndexedDB || null;
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const idb = getIndexedDB();
    if (!idb) {
      return reject(new Error('IndexedDB not supported in this environment'));
    }

    const request = idb.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('exam_candidate', ['examCode', 'hallTicket'], { unique: false });
        store.createIndex('synced', 'synced', { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

const LS_ANS_PREFIX = 'logicwhilelire_ans_';

function readLocalStorageRecords(cleanCode: string, cleanHt: string): BufferedAnswer[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  const items: BufferedAnswer[] = [];
  const prefix = `${LS_ANS_PREFIX}${cleanCode}_${cleanHt}_`;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(prefix)) continue;
      const raw = localStorage.getItem(k);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as BufferedAnswer;
      if (parsed && parsed.questionId) items.push(parsed);
    }
  } catch { /* ignore storage errors */ }
  return items;
}

/**
 * Buffers an answer in IndexedDB immediately upon user interaction,
 * always mirroring a lightweight fallback in localStorage for dual-layer durability.
 */
export async function bufferAnswer(
  examCode: string,
  hallTicket: string,
  questionId: string,
  answer: number | string | null,
  type: 'mcq' | 'code' | 'aptitude' | 'essay' = 'mcq'
): Promise<void> {
  const cleanCode = String(examCode).trim().toUpperCase();
  const cleanHt = String(hallTicket).trim().toUpperCase();
  const id = `${cleanCode}_${cleanHt}_${questionId}`;

  const record: BufferedAnswer = {
    id,
    examCode: cleanCode,
    hallTicket: cleanHt,
    questionId: String(questionId),
    answer,
    type,
    synced: false,
    updatedAt: Date.now(),
  };

  try {
    localStorage.setItem(`${LS_ANS_PREFIX}${id}`, JSON.stringify(record));
  } catch {
    /* storage limit reached */
  }

  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const putReq = store.put(record);
      putReq.onsuccess = () => resolve();
      putReq.onerror = () => reject(putReq.error);
    });
  } catch (err) {
    console.warn('[OfflineDB] IndexedDB unavailable, using localStorage fallback:', err);
  }
}

/**
 * Returns all un-synced answers across IndexedDB and localStorage fallback.
 */
export async function getPendingAnswers(
  examCode: string,
  hallTicket: string
): Promise<BufferedAnswer[]> {
  const cleanCode = String(examCode).trim().toUpperCase();
  const cleanHt = String(hallTicket).trim().toUpperCase();
  const merged = new Map<string, BufferedAnswer>();

  for (const lsItem of readLocalStorageRecords(cleanCode, cleanHt)) {
    if (lsItem.synced === false) merged.set(lsItem.id, lsItem);
  }

  try {
    const db = await openDB();
    const idbItems = await new Promise<BufferedAnswer[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const getAllReq = store.getAll();

      getAllReq.onsuccess = () => {
        const all: BufferedAnswer[] = getAllReq.result || [];
        resolve(
          all.filter(
            (item) =>
              item.examCode === cleanCode &&
              item.hallTicket === cleanHt &&
              item.synced === false
          )
        );
      };
      getAllReq.onerror = () => reject(getAllReq.error);
    });
    for (const item of idbItems) {
      const prev = merged.get(item.id);
      if (!prev || item.updatedAt >= prev.updatedAt) merged.set(item.id, item);
    }
  } catch {
    /* localStorage fallback already collected */
  }

  return Array.from(merged.values());
}

/**
 * Returns all cached answers (synced and un-synced) from IndexedDB + localStorage fallback.
 */
export async function getAllCachedAnswers(
  examCode: string,
  hallTicket: string
): Promise<Record<string, { answer: number | string | null; type?: string }>> {
  const cleanCode = String(examCode).trim().toUpperCase();
  const cleanHt = String(hallTicket).trim().toUpperCase();
  const result: Record<string, { answer: number | string | null; type?: string }> = {};

  for (const lsItem of readLocalStorageRecords(cleanCode, cleanHt)) {
    result[lsItem.questionId] = { answer: lsItem.answer, type: lsItem.type };
  }

  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const getAllReq = store.getAll();

      getAllReq.onsuccess = () => {
        const all: BufferedAnswer[] = getAllReq.result || [];
        for (const item of all) {
          if (item.examCode === cleanCode && item.hallTicket === cleanHt) {
            result[item.questionId] = { answer: item.answer, type: item.type };
          }
        }
        resolve();
      };
      getAllReq.onerror = () => reject(getAllReq.error);
    });
  } catch (err) {
    console.warn('[OfflineDB] Could not load cached answers from IndexedDB:', err);
  }

  return result;
}

/**
 * Marks specified buffered answers as synced in both IndexedDB and localStorage.
 */
export async function markAnswersSynced(ids: string[]): Promise<void> {
  if (!ids || ids.length === 0) return;

  for (const id of ids) {
    try {
      const raw = localStorage.getItem(`${LS_ANS_PREFIX}${id}`);
      if (raw) {
        const parsed = JSON.parse(raw) as BufferedAnswer;
        parsed.synced = true;
        localStorage.setItem(`${LS_ANS_PREFIX}${id}`, JSON.stringify(parsed));
      }
    } catch { /* ignore */ }
  }

  try {
    const db = await openDB();
    return new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);

      let completed = 0;
      for (const id of ids) {
        const getReq = store.get(id);
        getReq.onsuccess = () => {
          if (getReq.result) {
            const item: BufferedAnswer = getReq.result;
            item.synced = true;
            store.put(item);
          }
          completed++;
          if (completed === ids.length) resolve();
        };
        getReq.onerror = () => {
          completed++;
          if (completed === ids.length) resolve();
        };
      }
    });
  } catch {
    /* non-blocking */
  }
}

/**
 * Clears buffered answers upon final exam submission across both stores.
 */
export async function clearAnswerBuffer(
  examCode: string,
  hallTicket: string
): Promise<void> {
  const cleanCode = String(examCode).trim().toUpperCase();
  const cleanHt = String(hallTicket).trim().toUpperCase();

  try {
    const prefix = `${LS_ANS_PREFIX}${cleanCode}_${cleanHt}_`;
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) toRemove.push(k);
    }
    for (const k of toRemove) localStorage.removeItem(k);
  } catch { /* ignore */ }

  try {
    const db = await openDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const getAllReq = store.getAll();

      getAllReq.onsuccess = () => {
        const all: BufferedAnswer[] = getAllReq.result || [];
        for (const item of all) {
          if (item.examCode === cleanCode && item.hallTicket === cleanHt) {
            store.delete(item.id);
          }
        }
        resolve();
      };
      getAllReq.onerror = () => resolve();
    });
  } catch {
    /* non-blocking */
  }
}
