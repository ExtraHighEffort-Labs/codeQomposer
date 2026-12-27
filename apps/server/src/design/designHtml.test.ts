import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { buildDesignDocument } from "./designDocument.ts";
import {
  locateDesignText,
  moveDesignElement,
  prepareDesignHtml,
  setDesignLink,
  setDesignText,
} from "./designHtml.ts";

const page = (body: string) => `<!doctype html><html><head></head><body>${body}</body></html>`;
const prepared = (body: string) => prepareDesignHtml(page(body));

describe("prepareDesignHtml", () => {
  it.effect("refuses markup that could run, leave the page or reach the network", () =>
    Effect.gen(function* () {
      for (const body of [
        "<script>1</script>",
        "<svg><script>1</script></svg>",
        "<template><script>1</script></template>",
        '<base href="https://example.com">',
        '<meta http-equiv="refresh" content="0;url=https://example.com">',
        '<META HTTP-EQUIV=refresh content="0;url=https://example.com">',
        '<link rel="preconnect" href="https://example.com">',
        '<iframe srcdoc="<script>1</script>"></iframe>',
        '<object data="https://example.com"></object>',
        '<embed src="https://example.com">',
        '<div><template shadowrootmode="open"><a href="https://example.com">Go</a></template></div>',
        // parse5 drops these from the tree; browsers don't.
        '<select><meta http-equiv="refresh" content="0;url=https://example.com"></select>',
        '<select><link rel="stylesheet" href="https://example.com"></select>',
        "<select><option><iframe></iframe></select>",
        // Browsers end this title before the refresh, which parse5 reads as a comment.
        '<select><title><!--</title><meta http-equiv="refresh" content="0;url=https://example.com">--></select>',
      ]) {
        const error = yield* Effect.flip(prepared(body));
        expect(error.reason, body).toBe("invalid");
      }
      // Inert text that only looks like the markup above.
      yield* prepared("<!-- <script> --><p>&lt;script&gt;</p><textarea><script></textarea>");
      yield* prepared(
        "<select><optgroup label=a><option>1</optgroup><hr><option>2</select><p>x</p>",
      );
    }),
  );

  it.effect("stops at a page that would build far more elements than it has tags", () =>
    Effect.gen(function* () {
      const formatting = Array.from({ length: 300 }, (_, index) => `<b id=${index}>`).join("");
      const error = yield* Effect.flip(prepared(`<p>${formatting}</p>${"<p>x</p>".repeat(300)}`));
      expect(error.reason).toBe("too-large");
    }),
  );

  it.effect("stops at attributes that would take the parser seconds to compare", () =>
    Effect.gen(function* () {
      const names = Array.from({ length: 2_000 }, (_, index) => `a${index}`);
      for (const body of [
        `<div ${names.join(" ")}>x</div>`,
        names.map((name) => `<body ${name}>`).join(""),
      ]) {
        const error = yield* Effect.flip(prepared(body));
        expect(error.reason).toBe("too-large");
      }
    }),
  );

  it.effect("gives editable elements ids, keeps valid ones and replaces repeats", () =>
    Effect.gen(function* () {
      const html = yield* prepared(
        [
          '<section data-od-id="hero"><h1>Hi</h1><p data-od-id="p-1">One</p><p>Two</p></section>',
          '<section data-od-id="hero"><a href="#x">Go</a><div>Text</div><div><img src="data:,"></div></section>',
          "<p data-od-id='not valid!'>Three</p><image src='data:,'><svg><g><text>x</text></g></svg>",
        ].join("\r\n"),
      );
      expect(html).toBe(
        page(
          [
            '<section data-od-id="hero"><h1 data-od-id="h1-1">Hi</h1><p data-od-id="p-1">One</p><p data-od-id="p-2">Two</p></section>',
            '<section data-od-id="section-1"><a data-od-id="a-1" href="#x">Go</a><div data-od-id="div-1">Text</div><div data-od-id="div-2"><img data-od-id="img-1" src="data:,"></div></section>',
            '<p data-od-id="p-3">Three</p><image data-od-id="img-2" src=\'data:,\'><svg data-od-id="svg-1"><g><text>x</text></g></svg>',
          ].join("\r\n"),
        ),
      );
      expect(yield* prepareDesignHtml(html)).toBe(html);
    }),
  );

  it.effect("keeps a page near the size limit, with ids for as many elements as fit", () =>
    Effect.gen(function* () {
      const page = `<!doctype html>${"<p>x</p>".repeat(19_000)}`.padEnd(255_990, " ");
      const html = yield* prepareDesignHtml(page);
      expect(html.length).toBeLessThanOrEqual(256_000);
      expect(html.replace(/ data-od-id="[^"]*"/g, "")).toBe(page);
      // Ids never use up the room an edit needs.
      const roomy = yield* prepareDesignHtml(page.trimEnd().padEnd(202_000, " "));
      expect(roomy).toContain('data-od-id="p-1"');
      expect(roomy.length).toBeLessThanOrEqual(229_000);
      expect(yield* prepareDesignHtml(roomy)).toBe(roomy);
    }),
  );

  it.effect("keeps each id on its element when an edit drops the ids", () =>
    Effect.gen(function* () {
      const p = (id: string, text: string) => `<p data-od-id="${id}">${text}</p>`;
      const before = page(p("p-1", "Alpha") + p("p-2", "Beta") + p("p-3", "Gamma"));
      for (const [written, kept] of [
        [
          `<p>Intro</p><p>Alpha</p><p>Beta</p>${p("p-3", "Gamma")}`,
          [p("p-4", "Intro"), p("p-1", "Alpha"), p("p-2", "Beta"), p("p-3", "Gamma")],
        ],
        [
          `<p>Beta</p><p class="x">Alpha</p>${p("p-3", "Gamma")}`,
          [p("p-2", "Beta"), '<p data-od-id="p-1" class="x">Alpha</p>', p("p-3", "Gamma")],
        ],
        [
          `${p("p-1", "Alpha")}<p>Better</p>${p("p-3", "Gamma")}`,
          [p("p-1", "Alpha"), p("p-2", "Better"), p("p-3", "Gamma")],
        ],
        // Nothing tells which of the new ones Beta became.
        [
          `${p("p-1", "Alpha")}<p>One</p><p>Two</p>${p("p-3", "Gamma")}`,
          [p("p-1", "Alpha"), p("p-4", "One"), p("p-5", "Two"), p("p-3", "Gamma")],
        ],
      ] as const) {
        expect(yield* prepareDesignHtml(page(written), before)).toBe(page(kept.join("")));
      }
      // Equal links go by the card around them.
      const card = (name: string, id = "", link = "") =>
        `<section${id}><h2 data-od-id="${name}">${name}</h2><a${link} href="#">More</a></section>`;
      const ids = (number: number) =>
        [` data-od-id="section-${number}"`, ` data-od-id="a-${number}"`] as const;
      const cards = page(card("A", ...ids(1)) + card("B", ...ids(2)));
      expect(yield* prepareDesignHtml(page(card("B")), cards)).toBe(page(card("B", ...ids(2))));
    }),
  );

  it.effect("adds a missing doctype, so the page never renders in quirks mode", () =>
    Effect.gen(function* () {
      expect(yield* prepareDesignHtml("\uFEFF<p>Hi</p>")).toBe(
        '<!doctype html>\n<p data-od-id="p-1">Hi</p>',
      );
    }),
  );
});

describe("setDesignText", () => {
  it.effect("changes one run of text as text and leaves the rest of the page alone", () =>
    Effect.gen(function* () {
      const button = (text: string) =>
        page(`<!-- 😀 -->\r\n<button data-od-id="buy">\r\n  <svg></svg> ${text}\r\n</button>`);
      expect(yield* setDesignText(button("Buy &amp; go"), "buy", "<b>Now</b> & $& $1")).toBe(
        button("&lt;b&gt;Now&lt;/b&gt; &amp; $&amp; $1"),
      );
      expect(yield* setDesignText(page('<p data-od-id="p"></p>'), "p", "Back")).toBe(
        page('<p data-od-id="p">Back</p>'),
      );
    }),
  );

  it.effect("refuses text it cannot replace without losing something", () =>
    Effect.gen(function* () {
      for (const element of [
        '<p data-od-id="x">One <em>two</em> three</p>',
        '<p data-od-id="x"><em>two</em></p>',
        '<h1 data-od-id="x">foo<table>bar</table></h1>',
        '<img data-od-id="x">',
        '<style data-od-id="x">p{}</style>',
      ]) {
        const error = yield* Effect.flip(setDesignText(page(element), "x", "New"));
        expect(error.reason, element).toBe("invalid");
      }
      const gone = yield* Effect.flip(setDesignText(page("<p>One</p>"), "x", "New"));
      expect(gone.reason).toBe("not-found");
    }),
  );
});

describe("moveDesignElement", () => {
  const id = (name: string) => `data-od-id="${name}"`;
  const cards = page(
    `\n<main ${id("main")}>\n  <p ${id("a")}>A</p>\n  <p ${id("b")}>B <b>b</b></p>\n  <p ${id("c")}>C</p>\n</main>\n<div ${id("empty")}></div>\n`,
  );
  const move = (html: string, designId: string, place: "before" | "after" | "inside", to: string) =>
    moveDesignElement(html, { designId, place, targetId: to });

  it.effect("moves an element with its line and changes nothing else", () =>
    Effect.gen(function* () {
      const line = (name: string, body = name.toUpperCase()) => `  <p ${id(name)}>${body}</p>\n`;
      const main = (...lines: Array<string>) =>
        page(`\n<main ${id("main")}>\n${lines.join("")}</main>\n<div ${id("empty")}></div>\n`);
      const b = line("b", "B <b>b</b>");
      expect(yield* move(cards, "c", "before", "a")).toBe(main(line("c"), line("a"), b));
      const moved = yield* move(cards, "a", "after", "c");
      expect(moved).toBe(main(b, line("c"), line("a")));
      expect(yield* move(moved, "a", "before", "b")).toBe(cards);
      expect(yield* move(cards, "a", "before", "b")).toBe(cards);
      expect(yield* move(cards, "b", "inside", "empty")).toContain(
        `<div ${id("empty")}><p ${id("b")}>B <b>b</b></p></div>`,
      );
      const links = page(`<nav><a ${id("x")}>X</a> <a ${id("y")}>Y</a></nav>`);
      expect(yield* move(links, "x", "after", "y")).toBe(
        page(`<nav><a ${id("y")}>Y</a> <a ${id("x")}>X</a></nav>`),
      );
    }),
  );

  it.effect("moves a link or emphasis inside a sentence", () =>
    Effect.gen(function* () {
      const a = (name: string) => `<a ${id(name)}>${name}</a>`;
      const [x, y, z] = [a("x"), a("y"), a("z")];
      for (const [before, designId, place, targetId, after] of [
        [`See ${x}, ${y}, and ${z}.`, "x", "after", "y", `See, ${y} ${x}, and ${z}.`],
        [`See ${x}, ${y}.`, "y", "before", "x", `See ${y} ${x},.`],
        [`See ${x}er or ${y} now`, "x", "after", "y", `See er or ${y} ${x} now`],
        [`"${x} or ${y}"`, "x", "after", "y", `" or ${y} ${x}"`],
      ] as const) {
        expect(yield* move(page(`<p>${before}</p>`), designId, place, targetId), before).toBe(
          page(`<p>${after}</p>`),
        );
      }
    }),
  );

  it.effect("closes an element whose end tag was left out", () =>
    Effect.gen(function* () {
      const list = page(`<ul><li ${id("one")}>One<li ${id("two")}>Two</ul><p>after</p>`);
      const html = yield* move(list, "one", "after", "two");
      expect(html).toBe(page(`<ul><li ${id("two")}>Two<li ${id("one")}>One</li></ul><p>after</p>`));
    }),
  );

  it.effect("refuses places that would break the page", () =>
    Effect.gen(function* () {
      const html = page(
        [
          `<div ${id("outer")}><div ${id("inner")}></div></div>`,
          `<ul ${id("list")}><li ${id("item")}>Item</li></ul>`,
          `<table><caption ${id("caption")}>T</caption><thead><tr ${id("head")}><th ${id("th")}>H</th></tr></thead><tbody ${id("body")}><tr ${id("row")}><td ${id("cell")}>1</td></tr></tbody></table>`,
          `<p ${id("words")}>Words</p><img ${id("picture")}><a ${id("link")}><span ${id("label")}></span></a>`,
          `<button ${id("button")}>Go</button><svg ${id("drawing")}></svg>`,
        ].join(""),
      );
      for (const [designId, place, targetId] of [
        ["outer", "inside", "inner"],
        ["outer", "inside", "outer"],
        ["outer", "before", "inner"],
        ["words", "inside", "picture"],
        ["button", "inside", "words"],
        ["button", "after", "label"],
        ["words", "inside", "drawing"],
        ["words", "after", "item"],
        ["words", "after", "row"],
        ["words", "after", "cell"],
        ["item", "after", "outer"],
        ["row", "after", "outer"],
        ["row", "after", "head"],
        ["cell", "after", "words"],
        ["body", "after", "words"],
      ] as const) {
        const outcome = yield* Effect.exit(move(html, designId, place, targetId));
        expect(
          outcome._tag === "Failure" || outcome.value === html,
          `${designId} ${place} ${targetId}`,
        ).toBe(true);
      }
      const gone = yield* Effect.flip(move(html, "words", "after", "nothing"));
      expect(gone.reason).toBe("not-found");
      // Read back, this source would put the block after the paragraph, not in it.
      const badly = page(
        `<p ${id("p")}><b ${id("b")}><i>x</i></b></p><b ${id("block")}><div>y</div></b>`,
      );
      expect((yield* Effect.flip(move(badly, "block", "after", "b"))).reason).toBe("invalid");
    }),
  );
});

describe("locateDesignText", () => {
  it.effect("finds what an agent wrote before the page got its ids", () =>
    Effect.gen(function* () {
      const written = page(
        '<ul class="x"><li>Lite</li><li data-od-id="own">Pro</li></ul><p>Lite</p>',
      );
      const saved = yield* prepareDesignHtml(written);
      const swap = (oldText: string, newText: string) => {
        const found = locateDesignText(saved, oldText);
        return found && saved.slice(0, found.start) + newText + saved.slice(found.end);
      };
      const next = swap(
        '<li>Lite</li><li data-od-id="own">Pro',
        '<li>Light</li><li data-od-id="own">Pro',
      );
      expect(next && (yield* prepareDesignHtml(next))).toBe(saved.replace("Lite", "Light"));
      expect(swap('<ul class="x">', '<ul class="y">')).not.toBeNull();
      expect(swap("Lite", "Light")).toBeNull();
      expect(swap('<li data-od-id="gone">Lite', "")).toBeNull();
    }),
  );
});

describe("setDesignLink", () => {
  it.effect("escapes the address and refuses ones that run code", () =>
    Effect.gen(function* () {
      const link = (attributes: string) => page(`<a data-od-id="a"${attributes}>Go</a>`);
      expect(yield* setDesignLink(link(" href='/old' class=x"), "a", '/a?b="1"&c')).toBe(
        link(' href="/a?b=&quot;1&quot;&amp;c" class=x'),
      );
      for (const href of ["javascript:alert(1)", " java\nscript:alert(1)", "data:text/html,x"]) {
        const error = yield* Effect.flip(setDesignLink(link(""), "a", href));
        expect(error.reason, href).toBe("invalid");
      }
    }),
  );
});

describe("buildDesignDocument", () => {
  it("puts the bridge first and keeps tokens inside their style element", () => {
    const build = (html: string) =>
      buildDesignDocument({ html, tokensCss: "a{}</style><script>", scriptNonce: "n" })
        .replace(/<script nonce="n">[^]*?<\/script>/, "[bridge]")
        .replace("<style>a{}<\\/style><script></style>", "[tokens]");
    expect(build("<!doctype html><!-- <head> --><html><head lang=x><style>b{}</style>")).toBe(
      "<!doctype html><!-- <head> --><html><head lang=x>[bridge][tokens]<style>b{}</style>",
    );
    expect(build("<!doctype html><html lang=en><title>T</title>")).toBe(
      "<!doctype html><html lang=en>[bridge][tokens]<title>T</title>",
    );
  });
});
