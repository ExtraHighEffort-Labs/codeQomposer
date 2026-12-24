import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../test/render";
import { useConnectionNotice } from "./useEnvironmentDisconnectDelay";

const first = EnvironmentId.make("env-first");
const second = EnvironmentId.make("env-second");

function Notice(props: { phase: EnvironmentConnectionPhase; environmentId?: EnvironmentId }) {
  const notice = useConnectionNotice({
    environmentId: props.environmentId ?? first,
    connection: { phase: props.phase, error: null, traceId: null },
  });
  return <output>{notice}</output>;
}

describe("useConnectionNotice", () => {
  it("tells a lost connection until it is back, and skips blips and first connections", async () => {
    // A bare hook probe; nothing here navigates.
    await using screen = await render(<Notice phase="connecting" />, { router: false });
    using _timers = fakeTimers();
    const output = screen.getByRole("status");
    const show = (phase: EnvironmentConnectionPhase) => screen.rerender(<Notice phase={phase} />);
    const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

    await show("connected");
    await expect.element(output).toHaveTextContent("none");

    await show("reconnecting");
    await wait(999);
    await expect.element(output).toHaveTextContent("none");
    await show("connected");
    await expect.element(output).toHaveTextContent("none");

    await show("reconnecting");
    await wait(1_000);
    await expect.element(output).toHaveTextContent("lost");
    // A new attempt belongs to the same loss, so it gets no new grace period.
    await show("offline");
    await show("connecting");
    await expect.element(output).toHaveTextContent("lost");

    await show("connected");
    await expect.element(output).toHaveTextContent("back");
    await wait(4_000);
    await expect.element(output).toHaveTextContent("none");

    await show("offline");
    await screen.rerender(<Notice phase="connected" environmentId={second} />);
    await expect.element(output).toHaveTextContent("none");
  });
});
