import { expect, it, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../../test/render";
import { toastManager } from "../ui/toast";
import { LOCAL_SERVER_READY_ACTION, LocalServerNotice } from "./LocalServerNotice";

/** A window bridge that says whether this window loaded without this computer's server. */
function bridge(unavailable: boolean) {
  const listeners: Array<(action: string) => void> = [];
  const stub = stubGlobal("desktopBridge", {
    getLocalEnvironmentEnabled: () => true,
    getLocalEnvironmentUnavailable: () => unavailable,
    onMenuAction: (listener: (action: string) => void) => {
      listeners.push(listener);
      return () => listeners.splice(listeners.indexOf(listener), 1);
    },
  });
  return {
    send: (action: string) => listeners.forEach((listener) => listener(action)),
    listeners,
    [Symbol.dispose]: () => stub[Symbol.dispose](),
  };
}

it("says the window works without this computer's server, then offers to load it once ready", async () => {
  const toasts = vi.spyOn(toastManager, "add");
  using desktop = bridge(true);
  await using _screen = await render(<LocalServerNotice />);
  await vi.waitFor(() =>
    expect(toasts).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Working without this computer's server" }),
    ),
  );
  // Nothing reloads on its own; the person chooses when.
  desktop.send(LOCAL_SERVER_READY_ACTION);
  const ready = toasts.mock.calls.at(-1)![0] as {
    title: string;
    timeout: number;
    actionProps: { children: string };
  };
  expect(ready).toMatchObject({
    title: "This computer's server is ready",
    timeout: 0,
    actionProps: { children: "Reload" },
  });
  toasts.mockRestore();
});

it("stays quiet in a window that loaded with this computer's server", async () => {
  const toasts = vi.spyOn(toastManager, "add");
  using desktop = bridge(false);
  await using _screen = await render(<LocalServerNotice />);
  desktop.send(LOCAL_SERVER_READY_ACTION);
  expect(toasts).not.toHaveBeenCalled();
  expect(desktop.listeners).toHaveLength(0);
  toasts.mockRestore();
});
