const tags = (names: string): ReadonlySet<string> => new Set(names.split(" "));

/** They belong to the element around them, or show nothing. */
const FIXED = tags(
  "html head body base link meta title style script template noscript caption colgroup col thead tbody tfoot td th legend summary option optgroup source track area br wbr rt rp",
);
/** They come first in the element that holds them. */
const FIRST = tags("caption legend summary");

const LIST = tags("li");
const ONLY: Readonly<Record<string, ReadonlySet<string>>> = {
  ul: LIST,
  ol: LIST,
  menu: LIST,
  dl: tags("dt dd"),
  tbody: tags("tr"),
};
const BOUND = tags("li dt dd tr");

const FLOW = tags(
  "body main section article aside header footer nav search address div form fieldset figure figcaption blockquote li dd td th details dialog",
);
const TEXTUAL = tags(
  "p h1 h2 h3 h4 h5 h6 dt caption legend summary a button label span strong em b i small",
);
const PHRASING = tags(
  "a abbr b bdi bdo button cite code data dfn em i img input kbd label mark meter output progress q s samp select small span strong sub sup svg textarea time u var",
);

const CONTROL = tags("a button input select textarea label details");
const PRESSED = tags("a button label");

/** Whether an element of this kind can be moved at all. */
export const isMovableTag = (tag: string) => !FIXED.has(tag);

/** An element a page can't hold inside a link, button or label. */
export const isControlTag = (tag: string) => CONTROL.has(tag);
export const isPressedTag = (tag: string) => PRESSED.has(tag);

/** Whether text leaves no space before it, as when a comma follows a moved link. */
export const closesUp = (text: string) => /^[,.;:!?)\]]/.test(text);

export interface DesignMovePlace {
  readonly tag: string;
  readonly parentTag: string;
  /** It only changes places with its siblings. */
  readonly sameParent: boolean;
  /** The element it would land right before; null at the end. */
  readonly nextTag: string | null;
  /** The parent is a line of text with no elements in it. */
  readonly parentIsText: boolean;
  /** The parent is, or is inside, a link, button or label. */
  readonly inPressed: boolean;
  /** The element is, or holds, something pressed or filled in. */
  readonly hasControl: boolean;
}

/**
 * Which moves keep a page valid. The page's bridge offers a place under these rules, and the
 * server checks them again.
 */
export const canMoveDesignElement = (move: DesignMovePlace) => {
  const { tag, parentTag } = move;
  if (!isMovableTag(tag) || (move.nextTag !== null && FIRST.has(move.nextTag))) return false;
  if (move.sameParent) return true;
  if (move.parentIsText || (move.inPressed && move.hasControl)) return false;
  if (Object.hasOwn(ONLY, parentTag)) return ONLY[parentTag]!.has(tag);
  if (BOUND.has(tag)) return false;
  return FLOW.has(parentTag) || (TEXTUAL.has(parentTag) && PHRASING.has(tag));
};
