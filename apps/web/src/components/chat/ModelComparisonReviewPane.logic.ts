export function comparisonDiffLines(diff: string) {
  let before = 0;
  let after = 0;
  let inHunk = false;
  return diff.split("\n").map((text, index) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (match) {
      before = Number(match[1]);
      after = Number(match[2]);
      inHunk = true;
    }
    const marker = inHunk ? text[0] : undefined;
    return {
      text,
      index,
      before: marker === "-" || marker === " " ? before++ : null,
      after: marker === "+" || marker === " " ? after++ : null,
      kind: match ? "hunk" : marker === "-" ? "removed" : marker === "+" ? "added" : "plain",
    };
  });
}
