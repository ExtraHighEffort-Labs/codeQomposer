import { codeQomposer } from "@t3tools/shared/releaseResource";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Electron from "electron";

import { LEGACY_PROFILE_DIRECTORY } from "./brandedProfile.ts";
import type * as DesktopEnvironment from "./DesktopEnvironment.ts";
import {
  DesktopLegacyProfileMigrationError,
  INDEXED_DB_PENDING,
  usesDefaultProfile,
} from "./DesktopLegacyProfileMigration.ts";

interface Store {
  name: string;
  keyPath: string | string[] | null;
  autoIncrement: boolean;
  indexes: Array<{
    name: string;
    keyPath: string | string[];
    unique: boolean;
    multiEntry: boolean;
  }>;
}

type Packet =
  | { type: "open"; name: string; version: number; stores: Store[] }
  | { type: "copy"; store: string; keys: IDBValidKey[]; values: unknown[] }
  | { type: "done" };

// These two self-contained functions run in separate sandboxed renderers. A MessagePort carries
// structured clones (including recordings and non-exportable keys) without JSON or a preload.
async function readDatabases(destination: string) {
  const { port1, port2 } = new MessageChannel();
  window.opener.postMessage(null, destination, [port2]);
  const send = (packet: Packet) =>
    new Promise<void>((resolve) => {
      port1.onmessage = () => resolve();
      port1.postMessage(packet);
    });
  const read = <T>(op: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      op.onsuccess = () => resolve(op.result);
      op.onerror = () => reject(op.error);
    });
  for (const { name } of await indexedDB.databases()) {
    if (name === undefined) continue;
    const db = await read(indexedDB.open(name));
    try {
      const stores = Array.from(db.objectStoreNames, (storeName) => {
        const store = db.transaction(storeName).objectStore(storeName);
        const indexes = Array.from(store.indexNames, (indexName) => {
          const { keyPath, multiEntry, unique } = store.index(indexName);
          return { name: indexName, keyPath, multiEntry, unique };
        });
        return {
          name: storeName,
          keyPath: store.keyPath,
          autoIncrement: store.autoIncrement,
          indexes,
        };
      });
      await send({ type: "open", name, version: db.version, stores });
      for (const store of stores) {
        let range: IDBKeyRange | undefined;
        for (;;) {
          const source = db.transaction(store.name).objectStore(store.name);
          const [keys, values] = await Promise.all([
            read(source.getAllKeys(range, 64)),
            read(source.getAll(range, 64)),
          ]);
          if (!keys.length) break;
          await send({ type: "copy", store: store.name, keys, values });
          if (keys.length < 64) break;
          range = IDBKeyRange.lowerBound(keys.at(-1), true);
        }
      }
    } finally {
      db.close();
    }
  }
  port1.postMessage({ type: "done" });
}

async function writeDatabases(source: string) {
  const child = window.open(source + "/");
  if (!child) throw new Error("Could not open the copied browser profile");
  const port = await new Promise<MessagePort>((resolve) => {
    window.onmessage = (event) => {
      if (event.source === child && event.origin === source && event.ports[0])
        resolve(event.ports[0]);
    };
  });
  let db: IDBDatabase | undefined;
  await new Promise<void>((resolve, reject) => {
    port.onmessageerror = () => reject(new Error("Could not read a browser record"));
    port.onmessage = ({ data }: MessageEvent<Packet>) => {
      if (data.type === "done") {
        db?.close();
        resolve();
        return;
      }
      if (data.type === "open") {
        db?.close();
        const op = indexedDB.open(data.name, data.version);
        op.onupgradeneeded = () => {
          for (const store of data.stores) {
            const created = op.result.createObjectStore(store.name, {
              keyPath: store.keyPath,
              autoIncrement: store.autoIncrement,
            });
            for (const index of store.indexes)
              created.createIndex(index.name, index.keyPath, index);
          }
        };
        op.onerror = () => reject(op.error);
        op.onsuccess = () => {
          db = op.result;
          port.postMessage(null);
        };
        return;
      }
      try {
        if (!db) throw new Error("Missing database");
        const tx = db.transaction(data.store, "readwrite", { durability: "strict" });
        const store = tx.objectStore(data.store);
        tx.onabort = () => reject(tx.error);
        tx.oncomplete = () => port.postMessage(null);
        for (const [index, key] of data.keys.entries()) {
          // On a retry, only fill gaps. Never replace a committed record.
          const existing = store.getKey(key);
          existing.onsuccess = () => {
            if (existing.result === undefined)
              store.add(data.values[index], store.keyPath === null ? key : undefined);
          };
        }
      } catch (error) {
        reject(error);
      }
    };
  });
}

// A folder rename cannot change the origin embedded inside a Chromium database. Both views
// use only our copied profile, before the regular desktop protocol or any app window exists.
async function transfer() {
  const current = codeQomposer.packageName;
  const previous = LEGACY_PROFILE_DIRECTORY;
  const target = new Electron.WebContentsView({
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  const reader = Promise.withResolvers<void>();
  let source: Electron.WebContentsView | undefined;
  const registered: string[] = [];
  const timeout = AbortSignal.timeout(300_000);
  const stopped = Promise.withResolvers<never>();
  const fail = () => stopped.reject(timeout.reason);
  timeout.addEventListener("abort", fail);
  try {
    for (const scheme of [current, previous]) {
      Electron.protocol.handle(scheme, (request) =>
        request.url === scheme + "://app/"
          ? new Response("<!doctype html>", {
              headers: {
                "Content-Type": "text/html",
                "Content-Security-Policy": "default-src 'none'",
              },
            })
          : new Response(null, { status: 404 }),
      );
      registered.push(scheme);
    }
    target.webContents.setWindowOpenHandler(({ url }) => {
      if (source || url !== previous + "://app/") return { action: "deny" };
      return {
        action: "allow",
        createWindow(options) {
          source = new Electron.WebContentsView(options);
          const page = source.webContents;
          page.setWindowOpenHandler(() => ({ action: "deny" }));
          page.once("did-finish-load", () => {
            void page
              .executeJavaScript(`(${readDatabases.toString()})("${current}://app")`)
              .then(reader.resolve, reader.reject);
          });
          return page;
        },
      };
    });
    await Promise.race([stopped.promise, target.webContents.loadURL(current + "://app/")]);
    await Promise.race([
      stopped.promise,
      Promise.all([
        reader.promise,
        target.webContents.executeJavaScript(`(${writeDatabases.toString()})("${previous}://app")`),
      ]),
    ]);
  } finally {
    timeout.removeEventListener("abort", fail);
    source?.webContents.close();
    target.webContents.close();
    for (const scheme of registered) Electron.protocol.unhandle(scheme);
  }
}

export const importLegacyIndexedDB = Effect.fn("desktop.importLegacyIndexedDB")(function* (
  environment: DesktopEnvironment.DesktopEnvironment["Service"],
  profile: string,
) {
  if (!usesDefaultProfile(environment)) return;
  const fs = yield* FileSystem.FileSystem;
  const pending = environment.path.join(profile, INDEXED_DB_PENDING);
  if (!(yield* fs.exists(pending))) return;
  yield* Effect.tryPromise({
    try: transfer,
    catch: (cause) =>
      new DesktopLegacyProfileMigrationError({ reason: "browser", folder: profile, cause }),
  });
  yield* fs.remove(pending);
});
