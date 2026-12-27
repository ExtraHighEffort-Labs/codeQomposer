import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { CompareSwipe } from "./CompareSwipe";

function Comparison({ design }: { design?: string }) {
  const [position, setPosition] = useState(50);
  const image = {
    scrollX: 0,
    scrollY: 0,
    src: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='5' height='3'/%3E",
  };
  return (
    <div className="relative h-[400px] w-full">
      <CompareSwipe
        before={{ ...image, id: "before", width: 559, height: 466 }}
        after={{ ...image, id: "after", width: 960, height: 540 }}
        beforeVersion={1}
        afterVersion={2}
        beforeName={design}
        aligned={false}
        position={position}
        onPosition={setPosition}
      />
    </div>
  );
}

it("keeps the scaled divider position across single-frame views", async () => {
  await using _screen = await render(<Comparison />);
  const slider = page.getByRole("slider", { name: /Scaled divider/ });
  await expect.element(slider).toBeVisible();
  (slider.element() as HTMLInputElement).focus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(slider).toHaveValue("51");
  await userEvent.click(page.getByText("Before", { exact: true }).last());
  await expect.element(page.getByRole("img", { name: "Before, Version 1" })).toBeVisible();
  await expect.element(slider).not.toBeInTheDocument();
  await userEvent.click(page.getByText("Scaled slider"));
  await expect.element(slider).toHaveValue("51");
});

it("names a design as a design wherever a version would be named", async () => {
  await using screen = await render(<Comparison design="D1" />);
  await expect
    .element(page.getByRole("slider", { name: /Before is D1, After is Version 2$/ }))
    .toBeVisible();
  await expect.element(page.getByRole("img", { name: "Before, D1" })).toBeInTheDocument();
  expect(screen.container.textContent).not.toContain("Version 1");
});
