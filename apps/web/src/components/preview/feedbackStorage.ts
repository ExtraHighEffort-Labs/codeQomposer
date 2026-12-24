import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";

import {
  createFeedbackStorage,
  type FeedbackBackend,
  type FeedbackWrite,
} from "./feedbackStorage.logic";

const DATABASE_NAME = "t3code:preview-feedback";
const DATABASE_VERSION = 1;
const DRAFTS = "drafts";
const IMAGES = "images";
const RECEIPTS = "receipts";
const STORES = [DRAFTS, IMAGES, RECEIPTS];
let database: Promise<IDBDatabase> | undefined;

function openDatabase() {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("Preview feedback storage is unavailable."));
  }
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.addEventListener("upgradeneeded", () => {
      for (const name of STORES) {
        if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name);
      }
    });
    request.addEventListener("success", () => {
      const opened = request.result;
      const forget = () => {
        opened.close();
        database = undefined;
      };
      opened.addEventListener("versionchange", forget);
      opened.addEventListener("close", forget);
      resolve(opened);
    });
    request.addEventListener("error", () => reject(request.error));
    request.addEventListener("blocked", () =>
      reject(new Error("Preview feedback storage is blocked.")),
    );
  });
  database.catch(() => {
    database = undefined;
  });
  return database;
}

// Runs body in one transaction and settles only once it commits, so a resolved write is durable.
async function transact(
  mode: IDBTransactionMode,
  body: (transaction: IDBTransaction, fail: (cause: unknown) => void) => void,
) {
  const transaction = (await openDatabase()).transaction(STORES, mode, { durability: "strict" });
  let failure: { cause: unknown } | null = null;
  const fail = (cause: unknown) => {
    failure ??= { cause };
    transaction.abort();
  };
  const done = new Promise<void>((resolve, reject) => {
    transaction.addEventListener("complete", () => resolve());
    transaction.addEventListener("abort", () =>
      reject(failure ? failure.cause : (transaction.error ?? new Error("Feedback write aborted."))),
    );
  });
  try {
    body(transaction, fail);
  } catch (cause) {
    fail(cause);
  }
  return done;
}

function afterAll(requests: readonly IDBRequest[], then: () => void, fail: (c: unknown) => void) {
  let pending = requests.length;
  for (const request of requests) {
    request.addEventListener("success", () => {
      pending -= 1;
      if (pending > 0) return;
      try {
        then();
      } catch (cause) {
        fail(cause);
      }
    });
  }
}

function apply(store: IDBObjectStore, key: string, value: unknown) {
  if (value === undefined) return;
  if (value === null) store.delete(key);
  else store.put(value, key);
}

const indexedDbBackend: FeedbackBackend = {
  async read(key) {
    let result = {
      draft: undefined as unknown,
      image: undefined as unknown,
      receipts: undefined as unknown,
    };
    await transact("readonly", (transaction, fail) => {
      const draft = transaction.objectStore(DRAFTS).get(key);
      const image = transaction.objectStore(IMAGES).get(key);
      const receipts = transaction.objectStore(RECEIPTS).get(key);
      afterAll(
        [draft, image, receipts],
        () => {
          result = { draft: draft.result, image: image.result, receipts: receipts.result };
        },
        fail,
      );
    });
    return result;
  },
  update(key, decide) {
    return transact("readwrite", (transaction, fail) => {
      const draft = transaction.objectStore(DRAFTS).get(key);
      const receipts = transaction.objectStore(RECEIPTS).get(key);
      afterAll(
        [draft, receipts],
        () => {
          const write: FeedbackWrite = decide({ draft: draft.result, receipts: receipts.result });
          apply(transaction.objectStore(DRAFTS), key, write.draft);
          apply(transaction.objectStore(IMAGES), key, write.image);
          apply(transaction.objectStore(RECEIPTS), key, write.receipts);
        },
        fail,
      );
    });
  },
  sweep(decide) {
    return transact("readwrite", (transaction, fail) => {
      const drafts = transaction.objectStore(DRAFTS);
      const receipts = transaction.objectStore(RECEIPTS);
      const draftKeys = drafts.getAllKeys();
      const draftValues = drafts.getAll();
      const receiptKeys = receipts.getAllKeys();
      const receiptValues = receipts.getAll();
      afterAll(
        [draftKeys, draftValues, receiptKeys, receiptValues],
        () => {
          const zip = (keys: IDBValidKey[], values: unknown[]) =>
            new Map(keys.map((key, index) => [String(key), values[index]]));
          const drop = decide(
            zip(draftKeys.result, draftValues.result),
            zip(receiptKeys.result, receiptValues.result),
          );
          for (const key of drop.drafts) {
            drafts.delete(key);
            transaction.objectStore(IMAGES).delete(key);
          }
          for (const key of drop.receipts) receipts.delete(key);
        },
        fail,
      );
    });
  },
};

const storage = createFeedbackStorage(indexedDbBackend);

export const {
  loadFeedbackDraft,
  saveFeedbackDraft,
  removeFeedbackDraft,
  loadFeedbackReceipts,
  saveFeedbackReceipt,
} = storage;

export function clearFeedbackThread(ref: ScopedThreadRef): Promise<void> {
  const target = scopedThreadKey(ref);
  return storage.clearFeedback((key) => key === target);
}

export function clearFeedbackEnvironment(environmentId: EnvironmentId): Promise<void> {
  return storage.clearFeedback((key) => parseScopedThreadKey(key)?.environmentId === environmentId);
}
