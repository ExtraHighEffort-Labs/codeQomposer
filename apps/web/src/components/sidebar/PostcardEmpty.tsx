import "./Postcard.css";

/** Decoration only: the words beside it say that nothing is waiting or nothing is running. */
export function PostcardEmpty({ kind }: { kind: "attention" | "working" }) {
  return <span aria-hidden="true" data-postcard-empty={kind} />;
}
