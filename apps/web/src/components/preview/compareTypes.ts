import type { PreviewVersion, PreviewVersionVariantTarget } from "@t3tools/contracts";
import type { prepareFrameAnnotation } from "./previewFrame";

export type CompareMode = "swipe" | "sizes" | "pin";
export type CompareDevice = PreviewVersionVariantTarget["device"];
export type CompareRegion = "current" | PreviewVersionVariantTarget["region"];
export type CompareFrame = Pick<PreviewVersion, "id" | "width" | "height" | "scrollX" | "scrollY">;
export type CompareImage = CompareFrame & { readonly src: string };
export type CompareFeedback = NonNullable<Awaited<ReturnType<typeof prepareFrameAnnotation>>>;
