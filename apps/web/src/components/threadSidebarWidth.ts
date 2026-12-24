export const THREAD_SIDEBAR_WIDTH_STORAGE_KEY = "chat_thread_sidebar_width";
const THREAD_SIDEBAR_MIN_WIDTH = 224;
const THREAD_SIDEBAR_MAX_WIDTH = 436;
export const THREAD_MAIN_CONTENT_MIN_WIDTH = 440;
/** Below 1280px the list, a chat and its details card do not fit side by side, so the chat goes first. */
export const THREAD_SIDEBAR_COMPACT_QUERY = "(min-width: 768px) and (max-width: 1279px)";

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

/** Only the minimum follows the text scale. The rail and saved widths use actual CSS pixels. */
export function resolveThreadSidebarLayout(
  viewportWidth: number,
  storedWidth: number | null,
  scale: number,
) {
  const railWidth = 44;
  const minWidth = Math.round(THREAD_SIDEBAR_MIN_WIDTH * scale);
  const maxWidth = clamp(
    viewportWidth - railWidth - THREAD_MAIN_CONTENT_MIN_WIDTH,
    minWidth,
    THREAD_SIDEBAR_MAX_WIDTH,
  );
  const preferred = storedWidth ?? Math.round(clamp(viewportWidth * 0.2, 240, 264));
  return { railWidth, minWidth, maxWidth, width: clamp(preferred, minWidth, maxWidth) };
}
