import { useGT } from "gt-react";

export function TicketPatch({ patch }: { readonly patch: string }) {
  const gt = useGT();
  if (!patch) return gt`No text patch available.`;
  const spans = [];
  for (const match of patch.matchAll(/^[^\n]*\n|^[^\n]+$/gm)) {
    if (spans.length === 2000) return patch;
    const line = match[0];
    const tone =
      line.startsWith("@@") || line.startsWith("diff --git ")
        ? "text-info-foreground"
        : line.startsWith("+")
          ? "bg-diff-addition/15"
          : line.startsWith("-")
            ? "bg-diff-deletion/15"
            : undefined;
    spans.push(
      <span className={tone} key={match.index}>
        {line}
      </span>,
    );
  }
  return spans;
}
