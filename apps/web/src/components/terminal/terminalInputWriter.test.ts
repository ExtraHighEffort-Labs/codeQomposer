import { TerminalWriteInput } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  clearInterruptedTerminalInput,
  createTerminalInputWriter,
  recheckInterruptedTerminalInput,
  terminalInputWriter,
  terminalInputWriterKey,
} from "./terminalInputWriter";

const isWriteInput = Schema.is(TerminalWriteInput);
const fitsWrite = (data: string) => isWriteInput({ threadId: "t", terminalId: "default", data });

/** A `send` whose calls stay pending until the test settles them. */
function heldSend() {
  type Framing = Pick<TerminalWriteInput, "bracketedPaste" | "plainWrite">;
  const sent: Array<{
    readonly chunk: string;
    readonly framing: Framing | undefined;
    readonly settle: (ok: boolean) => void;
  }> = [];
  const waiters: Array<{ readonly count: number; readonly resolve: () => void }> = [];
  return {
    sent,
    chunks: () => sent.map(({ chunk }) => chunk),
    /** Resolves once `count` chunks have been sent. */
    sends: (count: number) =>
      new Promise<void>((resolve) => {
        if (sent.length >= count) resolve();
        else waiters.push({ count, resolve });
      }),
    send: (chunk: string, framing?: Framing) =>
      new Promise<boolean>((settle) => {
        sent.push({ chunk, framing, settle });
        for (const waiter of waiters) if (sent.length >= waiter.count) waiter.resolve();
      }),
  };
}

describe("createTerminalInputWriter", () => {
  const line = '  {"file":"src/日本語.ts","message":"Review 🧑🏽‍💻 café changes"},\n';
  const paste = (length: number) =>
    line.repeat(Math.ceil(length / line.length)).slice(0, length - 1) + "\n";

  it("delivers a bracketed paste over the limit as writes the server accepts", async () => {
    const data = `\x1b[200~${paste(100_000)}\x1b[201~`;
    const sent: string[] = [];
    await createTerminalInputWriter()(data, async (chunk) => {
      sent.push(chunk);
      return true;
    });

    expect(sent).toHaveLength(2);
    expect(sent.every(fitsWrite)).toBe(true);
    expect(sent.join("")).toBe(data);
  });

  it("sends one chunk per round trip and holds later input behind a split write", async () => {
    const write = createTerminalInputWriter();
    const { sent, chunks, sends, send } = heldSend();
    const large = `\x1b[200~${"p".repeat(70_000)}\x1b[201~`;
    const [first, second] = [large.slice(0, 65_536), large.slice(65_536)];

    void write("a", send);
    const pasted = write(large, send);
    void write("b", send);
    void write("c", send);
    expect(chunks()).toEqual(["a"]);
    sent[0]!.settle(true);
    await sends(2);
    expect(chunks()).toEqual(["a", first]);

    sent[1]!.settle(true);
    await sends(3);
    expect(chunks()).toEqual(["a", first, second]);
    sent[2]!.settle(true);
    await pasted;
    await sends(4);
    expect(chunks()).toEqual(["a", first, second, "b"]);
    sent[3]!.settle(true);
    await sends(5);
    expect(chunks()).toEqual(["a", first, second, "b", "c"]);
  });

  it("dispatches small writes without waiting for acknowledgements and queues a paste behind them", async () => {
    const write = createTerminalInputWriter();
    const { sent, chunks, sends, send } = heldSend();
    const inputs = Array.from({ length: 32 }, (_, index) => `key-${index}`);
    const smallWrites = inputs.map((data) => write(data, send));
    expect(chunks()).toEqual(inputs);

    const large = "p".repeat(70_000);
    const pasted = write(large, send);
    const after = write("after", send);
    // Finishing newer sends first must not let queued input overtake the oldest write.
    for (let index = inputs.length - 1; index > 0; index--) sent[index]!.settle(true);
    await Promise.all(smallWrites.slice(1));
    expect(sent).toHaveLength(32);
    sent[0]!.settle(true);
    await sends(33);
    expect(sent[32]!.chunk).toBe(large.slice(0, 65_536));
    sent[32]!.settle(true);
    await sends(34);
    expect(sent[33]!.chunk).toBe(large.slice(65_536));
    sent[33]!.settle(true);
    await pasted;
    await sends(35);
    expect(sent[34]!.chunk).toBe("after");
    sent[34]!.settle(true);
    await after;
  });

  it.each(["\x03", "\x1b[99;5u"])(
    "sends %j past a split write and cancels the rest of it",
    async (control) => {
      const write = createTerminalInputWriter();
      const { sent, chunks, sends, send } = heldSend();
      const large = "p".repeat(140_000);

      const pasted = write(large, send);
      const enter = write("\r", send);
      const interrupt = write(control, send);
      void write("next", send);
      expect(chunks()).toEqual([large.slice(0, 65_536), control]);
      sent[1]!.settle(true);
      await interrupt;
      sent[0]!.settle(true);
      await sends(3);
      expect(sent[2]).toMatchObject({ chunk: "", framing: { plainWrite: "abort" } });
      sent[2]!.settle(true);
      await pasted;
      await enter;
      await sends(4);
      // The Enter queued for the cancelled paste never follows the interrupt.
      expect(chunks().slice(3)).toEqual(["next"]);
    },
  );

  it("drops the rest of a split write after a failed chunk and keeps later input", async () => {
    const write = createTerminalInputWriter();
    const { sent, chunks, sends, send } = heldSend();

    const pasted = write("q".repeat(140_000), send);
    void write("next", send);
    sent[0]!.settle(false);
    await sends(2);
    sent[1]!.settle(true);
    await pasted;
    await sends(3);

    expect(chunks()).toEqual(["q".repeat(65_536), "", "next"]);
    expect(sent.map(({ framing }) => framing)).toEqual([
      { plainWrite: "start" },
      { plainWrite: "abort" },
      undefined,
    ]);
  });

  it.each([
    { settledBy: "a recheck after the shell ended", close: false },
    { settledBy: "a confirmed close", close: true },
  ])("forgets a terminal's interrupted paste after $settledBy", async ({ close }) => {
    const large = `\x1b[200~${"p".repeat(70_000)}\x1b[201~`;
    const key = terminalInputWriterKey("env-1", "thread-1", close ? "closed" : "ended");
    let ended = false;
    const recover = vi.fn(async () => ended);
    const writer = terminalInputWriter(key);
    const results = [true, false];
    await writer(large, async () => results.shift() ?? true, recover);
    expect(terminalInputWriter(key)).toBe(writer);

    if (close) {
      clearInterruptedTerminalInput(key);
      expect(recover).toHaveBeenCalledTimes(1);
    } else {
      ended = true;
      recheckInterruptedTerminalInput(key);
      await writer("next", async () => true, recover);
      expect(recover).toHaveBeenCalledTimes(2);
    }
    expect(terminalInputWriter(key)).not.toBe(writer);
  });

  it("does not arm recovery for a chunk that fails after the terminal closed", async () => {
    const large = `\x1b[200~${"p".repeat(70_000)}\x1b[201~`;
    const key = terminalInputWriterKey("env-1", "thread-1", "late");
    const late = heldSend();
    const recover = vi.fn(async () => false);
    const writer = terminalInputWriter(key);
    const paste = writer(large, late.send, recover);
    late.sent[0]!.settle(true);
    await late.sends(2);
    clearInterruptedTerminalInput(key);
    late.sent[1]!.settle(false);
    await paste;
    expect(recover).not.toHaveBeenCalled();
    expect(terminalInputWriter(key)).not.toBe(writer);
  });

  it("rechecks recovery queued while an interrupted-paste attempt is still settling", async () => {
    const large = `\x1b[200~${"p".repeat(70_000)}\x1b[201~`;
    const attempts: Array<(ok: boolean) => void> = [];
    const firstAttemptStarted = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const onIdle = vi.fn(() => released.resolve());
    const writer = createTerminalInputWriter(onIdle);
    let ended = false;
    const recover = vi.fn(() => {
      if (ended) return Promise.resolve(true);
      firstAttemptStarted.resolve();
      return new Promise<boolean>((resolve) => {
        attempts.push(resolve);
      });
    });
    let chunkIndex = 0;
    const paste = writer(large, async () => chunkIndex++ === 0, recover);
    await firstAttemptStarted.promise;
    expect(attempts).toHaveLength(1);
    ended = true;
    writer.recheckInterruptedPaste();
    attempts[0]!(false);
    await paste;
    await released.promise;
    expect(recover).toHaveBeenCalledTimes(2);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it("only reports an interrupted split write once a chunk was dispatched", async () => {
    const write = createTerminalInputWriter();
    const { sent, sends, send } = heldSend();
    const interrupted = vi.fn();
    const recover = vi.fn(async () => true);

    void write("first", send);
    const unstarted = write("p".repeat(70_000), async () => "not-dispatched", recover, interrupted);
    sent[0]!.settle(true);
    await unstarted;
    expect(interrupted).not.toHaveBeenCalled();
    expect(recover).not.toHaveBeenCalled();

    let chunkIndex = 0;
    const partial = write(
      "q".repeat(70_000),
      async () => (chunkIndex++ === 0 ? true : "not-dispatched"),
      recover,
      interrupted,
    );
    await partial;
    expect(interrupted).toHaveBeenCalledTimes(1);
    expect(recover).toHaveBeenCalledTimes(1);
    expect(recover).toHaveBeenCalledWith(false);
    await sends(1);
  });
});
