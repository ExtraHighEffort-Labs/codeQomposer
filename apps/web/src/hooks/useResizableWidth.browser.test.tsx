import * as Schema from "effect/Schema";
import { writeLocalStorageValue } from "./useLocalStorage";
import { describe, expect, it } from "vite-plus/test";

import { act, render } from "../../test/render";
import { useResizableWidth } from "./useResizableWidth";

const STORAGE_KEY = "test:responsive-panel-width";

function Panel({ defaultWidth, maxWidth = 560 }: { defaultWidth: number; maxWidth?: number }) {
  const { width, setWidth, resetWidth, handlers } = useResizableWidth({
    storageKey: STORAGE_KEY,
    defaultWidth,
    minWidth: 160,
    maxWidth,
    edge: "left",
  });
  return (
    <>
      <button onClick={() => setWidth(350)}>{width}</button>
      <button aria-label="Reset width" onClick={resetWidth} />
      <div role="separator" style={{ width: 8, height: 40 }} {...handlers} />
    </>
  );
}

describe("useResizableWidth", () => {
  it("follows a responsive default until the user saves a width", async () => {
    const previous = localStorage.getItem(STORAGE_KEY);
    localStorage.removeItem(STORAGE_KEY);
    try {
      // This hook only needs browser storage and React; no navigation is involved.
      await using screen = await render(<Panel defaultWidth={320} />, { router: false });
      expect(screen.container.textContent).toBe("320");
      await screen.rerender(<Panel defaultWidth={200} />);
      expect(screen.container.textContent).toBe("200");

      await act(() => screen.container.querySelector("button")!.click());
      await screen.rerender(<Panel defaultWidth={180} />);
      expect(screen.container.textContent).toBe("350");

      await screen.unmount();
      // Reload on a smaller display, then return to the original size.
      await using restored = await render(<Panel defaultWidth={200} maxWidth={280} />, {
        router: false,
      });
      expect(restored.container.textContent).toBe("280");
      await restored.rerender(<Panel defaultWidth={200} />);
      expect(restored.container.textContent).toBe("350");
      await act(() => {
        writeLocalStorageValue(STORAGE_KEY, 410, null, Schema.NullOr(Schema.Finite));
      });
      expect(restored.container.textContent).toBe("410");
      await restored.getByRole("button", { name: "Reset width" }).click();
      expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
      await restored.rerender(<Panel defaultWidth={260} />);
      expect(restored.container.textContent).toBe("260");
    } finally {
      if (previous === null) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, previous);
    }
  });
});
