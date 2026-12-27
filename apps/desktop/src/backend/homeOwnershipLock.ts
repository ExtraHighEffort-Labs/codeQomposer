import * as NodeSqlite from "node:sqlite";

/**
 * Whether a server holds this ownership lock (an exclusive transaction on `server-owner.sqlite`).
 * A read-only read is refused with SQLITE_BUSY only while it is held, and never writes.
 */
export const isHomeOwnershipLockHeld = (lockPath: string): boolean => {
  try {
    const db = new NodeSqlite.DatabaseSync(lockPath, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout = 0");
      db.prepare("SELECT count(*) FROM sqlite_master").get();
      return false;
    } finally {
      db.close();
    }
  } catch (cause) {
    // Anything but SQLITE_BUSY (a missing file included) leaves the decision to the caller.
    return cause instanceof Error && "errcode" in cause && cause.errcode === 5;
  }
};
