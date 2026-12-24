import { describe, expect, it } from "vite-plus/test";

import { NETWORK_BLOCKING_HINT } from "./network.ts";
import { errorDisplayMessage, thrownErrorMessage } from "./translatable.ts";
import { isTransportConnectionErrorMessage, sanitizeThreadErrorMessage } from "./transport.ts";

describe("isTransportConnectionErrorMessage", () => {
  it("returns true for React Native disconnected socket errors", () => {
    expect(
      isTransportConnectionErrorMessage(
        "The operation couldn't be completed. Socket is not connected",
      ),
    ).toBe(true);
  });

  it("recognizes relay connection errors that carry the network hint", () => {
    for (const sentence of [
      "Relay environment disconnected.",
      "Relay environment stopped responding.",
      "Relay environment could not establish a WebSocket connection.",
    ]) {
      expect(isTransportConnectionErrorMessage(`${sentence} ${NETWORK_BLOCKING_HINT}`)).toBe(true);
    }
    expect(
      isTransportConnectionErrorMessage(
        "Your ChatGPT connection expired or was disconnected. Sign in again.",
      ),
    ).toBe(false);
  });
});

describe("sanitizeThreadErrorMessage", () => {
  it("strips transport errors", () => {
    expect(sanitizeThreadErrorMessage("SocketCloseError: oops")).toBeNull();
  });

  it("explains a stale response without exposing a runtime request ID", () => {
    const request = "Runtime request request:provider:run-123:tool-4";
    expect(sanitizeThreadErrorMessage(`${request} is resolved.`)).toBe(
      "This request was already answered.",
    );
    const error = new Error(`${request} is resolved.`);
    expect(thrownErrorMessage(error)).toBe("This request was already answered.");
    expect(errorDisplayMessage(error)).toBe("This request was already answered.");
    for (const status of ["is expired", "is cancelled", "was not found"]) {
      expect(sanitizeThreadErrorMessage(`${request} ${status}.`)).toBe(
        "This request is no longer available.",
      );
    }
    const other = "The connection was interrupted while a request was pending.";
    expect(sanitizeThreadErrorMessage(other)).toBe(other);
  });
});
