import { designBridge } from "@t3tools/shared/htmlRender";
import { defaultTreeAdapter, parse } from "parse5";

/** Where markup can go so that it is the first thing in the head. */
const headStart = (html: string) => {
  const document = parse(html, { sourceCodeLocationInfo: true });
  const root = document.childNodes.find(defaultTreeAdapter.isElementNode);
  const head = root?.childNodes.find(defaultTreeAdapter.isElementNode);
  const doctype = document.childNodes.find(defaultTreeAdapter.isDocumentTypeNode);
  return (
    head?.sourceCodeLocation?.startTag?.endOffset ??
    root?.sourceCodeLocation?.startTag?.endOffset ??
    doctype?.sourceCodeLocation?.endOffset ??
    0
  );
};

/** The only page the frame and the capture browser are given. Send `designCsp` with it. */
export const buildDesignDocument = (input: {
  readonly html: string;
  readonly tokensCss: string;
  readonly scriptNonce: string;
}) => {
  const at = headStart(input.html);
  // An escaped slash means the same in CSS and cannot close the style element.
  const tokens = input.tokensCss.replaceAll("</", "<\\/");
  return `${input.html.slice(0, at)}<script nonce="${input.scriptNonce}">${designBridge}</script><style>${tokens}</style>${input.html.slice(at)}`;
};

export const designCsp = (scriptNonce: string) =>
  [
    "sandbox allow-scripts",
    "default-src 'none'",
    `script-src 'nonce-${scriptNonce}'`,
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "font-src data:",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");

export const designDocumentHeaders = (scriptNonce: string) => ({
  "Content-Security-Policy": designCsp(scriptNonce),
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
});
