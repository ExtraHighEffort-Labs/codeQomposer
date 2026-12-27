import { canMoveDesignElement, closesUp, isControlTag, isMovableTag } from "./designMove.ts";

const ID = "[data-od-id]";
const PICTURE = "img, picture, video, canvas";
const FIELD = "input, select, textarea";
/** Clicking beside their text still means the text. */
const TEXT_BOX =
  "a, button, caption, dd, dt, figcaption, h1, h2, h3, h4, h5, h6, label, p, summary, td, th";
/** In a table cell, these move by themselves; anything else moves its row. */
const OWN_THING = `a, button, label, article, div, dl, fieldset, figure, form, ol, section, svg, table, ul, ${PICTURE}, ${FIELD}`;

/** The closest element with an id. A drawing is one element, whatever its parts are called. */
export const stamped = (element) => {
  const found = element?.closest?.(ID);
  return found?.ownerSVGElement?.closest(ID) ?? found ?? null;
};

const isShown = (element) => element.getClientRects().length > 0;

const ownTexts = (element) =>
  [...element.childNodes].filter(
    (node) => node.nodeType === Node.TEXT_NODE && /\S/.test(node.data),
  );

const contains = ({ left, right, top, bottom }, x, y) =>
  x >= left - 1 && x <= right + 1 && y >= top - 1 && y <= bottom + 1;

const distance = ({ left, right, top, bottom }, x, y) =>
  Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom));

const hasTextAt = (element, x, y) => {
  const range = document.createRange();
  return ownTexts(element).some((text) => {
    range.selectNodeContents(text);
    return [...range.getClientRects()].some((rect) => contains(rect, x, y));
  });
};

/** Whether what is under it can't be seen at this point. */
const covers = (element, x, y) => {
  if (!contains(element.getBoundingClientRect(), x, y)) return false;
  if (element.matches(PICTURE)) return true;
  const { backgroundColor, backgroundImage } = getComputedStyle(element);
  return backgroundImage !== "none" || !/^(?:transparent|rgba\(.*, 0\))$/.test(backgroundColor);
};

const hitsAt = (x, y, ignored) => document.elementsFromPoint(x, y).filter((hit) => hit !== ignored);

/** The element whose text shows at a point. */
export const textAt = (x, y, ignored) => {
  for (const hit of hitsAt(x, y, ignored)) {
    if (hasTextAt(hit, x, y)) return stamped(hit);
    if (covers(hit, x, y)) break;
  }
  return null;
};

/**
 * What a click at a point means: the text that shows there, even below an invisible layer such as
 * a button stretched over its whole row, or else the closest element.
 */
export const elementAt = (x, y, ignored) => {
  const text = textAt(x, y, ignored);
  if (text) return text;
  const hits = hitsAt(x, y, ignored);
  const box = stamped(hits.find((hit) => contains(hit.getBoundingClientRect(), x, y)) ?? hits[0]);
  if (!box?.matches(TEXT_BOX) || ownTexts(box).length > 0) return box;
  let closest = box;
  let least = Infinity;
  for (const inner of box.querySelectorAll(ID)) {
    if (ownTexts(inner).length !== 1 || !isShown(inner)) continue;
    const away = distance(inner.getBoundingClientRect(), x, y);
    if (away < least) [closest, least] = [inner, away];
  }
  return closest;
};

const showsStyledText = (element) =>
  ["::before", "::after"].some(
    (part) => !/^(?:none|normal|""|'')$/.test(getComputedStyle(element, part).content),
  );

/** Why an element's text can't be typed over; null when it can. The server has the same limits. */
const blockedText = (element) => {
  if (element.matches(PICTURE)) return "picture";
  if (element.matches(FIELD)) return "field";
  if (element.localName === "svg") return /\S/.test(element.textContent) ? "drawing" : "picture";
  const texts = ownTexts(element).length;
  if (texts === 1) return null;
  if (texts > 1) return "mixed";
  if (element.children.length > 0 || element.localName === "hr") return "container";
  return showsStyledText(element) ? "styled" : null;
};

/** The element that moves when this one is dragged: a whole link, list item or table row. */
export const movedBy = (element) => {
  let unit = element?.closest("a, button, label") ?? element;
  const cell = unit?.closest("td, th");
  if (cell && (cell === unit || !unit.matches(OWN_THING))) unit = cell.closest("tr");
  const item = unit?.parentElement;
  if (item?.localName === "li" && item.children.length === 1 && ownTexts(item).length === 0) {
    unit = item;
  }
  while (unit && !(unit.matches(ID) && isMovableTag(unit.localName))) unit = unit.parentElement;
  return unit ?? null;
};

const fits = (unit, parent, next) =>
  !unit.contains(parent) &&
  canMoveDesignElement({
    tag: unit.localName,
    parentTag: parent.localName,
    sameParent: unit.parentElement === parent,
    nextTag: next?.localName ?? null,
    parentIsText: parent.childElementCount === 0 && ownTexts(parent).length > 0,
    inPressed: parent.closest("a, button, label") !== null,
    hasControl: [unit, ...unit.querySelectorAll("*")].some(({ localName }) =>
      isControlTag(localName),
    ),
  });

/** What a dropped element can land beside. */
export const neighborsOf = (unit, parent) =>
  [...parent.children].filter(
    (child) =>
      child !== unit && child.matches(ID) && isMovableTag(child.localName) && isShown(child),
  );

/** One place earlier or later among its siblings; null at the end. */
export const stepOf = (unit, later) => {
  const parent = unit?.parentElement;
  if (!parent) return null;
  const siblings = neighborsOf(unit, parent);
  const follows = (sibling) =>
    Boolean(unit.compareDocumentPosition(sibling) & Node.DOCUMENT_POSITION_FOLLOWING);
  const target = later ? siblings.find(follows) : siblings.findLast((one) => !follows(one));
  return target ? { place: later ? "after" : "before", target } : null;
};

/** Moves it on the page as the server will in the file, with the space that keeps words apart. */
export const applyMove = (unit, { place, target }) => {
  const { previousSibling: earlier, nextSibling: following } = unit;
  if (
    earlier?.nodeType === Node.TEXT_NODE &&
    following?.nodeType === Node.TEXT_NODE &&
    closesUp(following.data)
  ) {
    earlier.data = earlier.data.trimEnd();
  }
  if (place === "inside") {
    target.append(unit);
    return;
  }
  const before = target.previousSibling;
  const space = before?.nodeType === Node.TEXT_NODE ? (/\s+$/.exec(before.data)?.[0] ?? "") : "";
  if (place === "before") target.before(unit, space);
  else target.after(space, unit);
};

export const describe = (element) => {
  if (!element) return null;
  const { left, top, width, height } = element.getBoundingClientRect();
  const blocked = blockedText(element);
  const unit = movedBy(element);
  return {
    designId: element.dataset.odId,
    tag: element.localName,
    text: blocked === null ? (ownTexts(element)[0]?.data.trim() ?? "") : null,
    href: element.localName === "a" ? (element.getAttribute("href") ?? "") : null,
    rect: { x: left, y: top, width, height },
    blocked,
    outer: stamped(element.parentElement)?.dataset.odId ?? null,
    earlier: stepOf(unit, false) !== null,
    later: stepOf(unit, true) !== null,
  };
};

const EDGE = 14;

const isRow = (container, children, child) => {
  const { display, flexDirection, gridTemplateColumns } = getComputedStyle(container);
  if (display.includes("flex")) {
    if (!flexDirection.startsWith("row")) return false;
  } else if (display.includes("grid")) {
    if (gridTemplateColumns.split(" ").length < 2) return false;
  } else {
    const style = getComputedStyle(child);
    if (!style.display.startsWith("inline") && style.float === "none") return false;
  }
  // A card that fills its line has its neighbors above and below.
  return (
    children.length < 2 ||
    child.getBoundingClientRect().width < container.getBoundingClientRect().width * 0.9
  );
};

const runsBackward = (container, row) => {
  const { direction, display, flexDirection } = getComputedStyle(container);
  const reversed = display.includes("flex") && flexDirection.endsWith("-reverse");
  return row ? reversed !== (direction === "rtl") : reversed;
};

const sameLine = (one, other, row) =>
  row
    ? one.top < other.bottom && other.top < one.bottom
    : one.left < other.right && other.left < one.right;

/** The gap in a container that is closest to a point, with the line that marks it. */
const gapIn = (container, unit, x, y) => {
  const children = neighborsOf(unit, container);
  if (children.length === 0) {
    if (!container.matches(ID) || unit.parentElement === container || !fits(unit, container, null))
      return null;
    const { left, top, width, height } = container.getBoundingClientRect();
    return {
      place: "inside",
      target: container,
      line: { row: false, x: left + 4, y: top + Math.min(height / 2, 8), length: width - 8 },
    };
  }
  let nearest = children[0];
  let least = Infinity;
  for (const child of children) {
    const away = distance(child.getBoundingClientRect(), x, y);
    if (away < least) [nearest, least] = [child, away];
  }
  const rect = nearest.getBoundingClientRect();
  const row = isRow(container, children, nearest);
  const backward = runsBackward(container, row);
  let end = row ? x > (rect.left + rect.right) / 2 : y > (rect.top + rect.bottom) / 2;
  let after = end !== backward;
  if (!after && !fits(unit, container, nearest)) [after, end] = [true, !end];
  const beside = after ? nearest.nextElementSibling : nearest.previousElementSibling;
  if (beside === unit || !fits(unit, container, after ? nearest.nextElementSibling : nearest)) {
    return null;
  }
  const side = row ? (end ? rect.right : rect.left) : end ? rect.bottom : rect.top;
  const other = beside?.getBoundingClientRect();
  let at = side + (end ? 2 : -2);
  if (other && other.width > 0 && sameLine(rect, other, row)) {
    const facing = row ? (end ? other.left : other.right) : end ? other.top : other.bottom;
    if (end ? facing >= side : facing <= side) at = (side + facing) / 2;
  }
  return {
    place: after ? "after" : "before",
    target: nearest,
    line: row
      ? { row, x: at, y: rect.top, length: rect.height }
      : { row, x: rect.left, y: at, length: rect.width },
  };
};

/** One of a set, such as another card: things go beside it, not into it. */
const isLike = (unit, node) =>
  node.localName === unit.localName && node.className === unit.className;

/** The space around a lone wrapper, such as a centered column, belongs to the wrapper. */
const columnOf = (unit, node) => {
  const [only, ...others] = neighborsOf(unit, node);
  return node !== unit.parentElement &&
    others.length === 0 &&
    only?.localName === "div" &&
    !isLike(unit, only) &&
    neighborsOf(unit, only).length > 0 &&
    fits(unit, only, null)
    ? columnOf(unit, only)
    : node;
};

/** Where an element would land when dropped at a point; null when nothing would change. */
export const placeAt = (unit, x, y, scale, ignored) => {
  const hit = document.elementsFromPoint(x, y).find((one) => one !== ignored);
  if (hit && unit.contains(hit)) return null;
  for (let node = hit; node && node !== document.documentElement; node = node.parentElement) {
    if (node === document.body) break;
    if (unit.contains(node) || isLike(unit, node) || !fits(unit, node, null)) continue;
    if (!node.matches(ID) && neighborsOf(unit, node).length === 0) continue;
    const { left, right, top, bottom } = node.getBoundingClientRect();
    const parent = node.parentElement;
    // Close to its edge means beside it, not inside it.
    if (
      parent &&
      node !== unit.parentElement &&
      node.matches(ID) &&
      isMovableTag(node.localName) &&
      fits(unit, parent, node)
    ) {
      const row = isRow(parent, neighborsOf(unit, parent), node);
      const [low, high, at] = row ? [left, right, x] : [top, bottom, y];
      const edge = Math.min(EDGE * scale, (high - low) / 4);
      if (at < low + edge || at > high - edge) continue;
    }
    return gapIn(columnOf(unit, node), unit, x, y);
  }
  return fits(unit, document.body, null) ? gapIn(document.body, unit, x, y) : null;
};
