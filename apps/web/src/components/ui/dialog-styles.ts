const DIALOG_BACKDROP_BASE_CLASS = "fixed inset-0 z-50 motion-backdrop";

const DIALOG_BACKDROP_CLASS = `dialog-backdrop ${DIALOG_BACKDROP_BASE_CLASS}`;
const DIALOG_MEDIA_BACKDROP_CLASS = `${DIALOG_BACKDROP_BASE_CLASS} bg-black/75 backdrop-blur-none`;

// Placement only, without the open and close motion.
const DIALOG_POPUP_LAYOUT_CLASS =
  "relative flex min-h-0 w-full min-w-0 flex-col outline-none [-webkit-app-region:no-drag]";

const DIALOG_POPUP_BASE_CLASS = `-translate-y-[calc(1.25rem*var(--nested-dialogs))] ${DIALOG_POPUP_LAYOUT_CLASS} scale-[calc(1-0.1*var(--nested-dialogs))] opacity-[calc(1-0.1*var(--nested-dialogs))] motion-dialog will-change-transform data-nested:data-ending-style:translate-y-(--motion-sheet) data-nested:data-starting-style:translate-y-(--motion-sheet) data-nested-dialog-open:origin-top`;

const DIALOG_SURFACE_CLASS = "dialog-glass rounded-2xl border";
const DIALOG_POPUP_CLASS = `${DIALOG_SURFACE_CLASS} ${DIALOG_POPUP_BASE_CLASS}`;
const DIALOG_MEDIA_POPUP_CLASS = `${DIALOG_POPUP_BASE_CLASS} max-h-[92vh] w-auto max-w-[92vw] overflow-visible rounded-none border border-transparent bg-transparent p-0 shadow-none`;

const DIALOG_MOBILE_SHEET_CLASS =
  "max-sm:max-w-none max-sm:rounded-none max-sm:border-x-0 max-sm:border-t max-sm:border-b-0 max-sm:opacity-[calc(1-min(var(--nested-dialogs),1))] max-sm:data-ending-style:translate-y-(--motion-sheet) max-sm:data-starting-style:translate-y-(--motion-sheet)";

export {
  DIALOG_BACKDROP_CLASS,
  DIALOG_MEDIA_BACKDROP_CLASS,
  DIALOG_MOBILE_SHEET_CLASS,
  DIALOG_POPUP_CLASS,
  DIALOG_POPUP_LAYOUT_CLASS,
  DIALOG_MEDIA_POPUP_CLASS,
  DIALOG_SURFACE_CLASS,
};
