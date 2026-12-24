import { isAbsolutePath } from "@t3tools/shared/path";

import type { ChangeGrouping } from "./changesTypes";

const layers = new Set([
  "apps",
  "packages",
  "features",
  "modules",
  "components",
  "hooks",
  "pages",
  "routes",
]);

export function featureName(path: string): string {
  const parts = path
    .replaceAll("\\", "/")
    .split("/")
    .filter((part) => part && part !== "." && part !== "..");
  const file = parts.pop();
  if (!file || !parts.length) return "";
  const src = parts.lastIndexOf("src");
  const folders = parts.slice(src + 1);
  // A provider may return absolute paths without the repository root. Prefer a nearby directory over a drive or home directory.
  if (src < 0 && isAbsolutePath(path)) folders.reverse();
  const folder = folders.find((part) => !layers.has(part) && !/^[A-Za-z]:$/.test(part));
  const name = folder ?? file.split(".")[0]?.replace(/^use(?=[A-Z])/, "") ?? "";
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .split(/[_\s-]+/)
    .filter(Boolean);
  return words
    .map((word, i) => {
      if (word === word.toUpperCase()) return word;
      return i === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word.toLowerCase();
    })
    .join(" ");
}

export function featureGroups(paths: readonly string[]) {
  const result = new Map<string, string>();
  const components = new Map<string, string[]>();
  const hooks = new Map<string, string[]>();
  for (const path of paths) {
    result.set(path, featureName(path));
    const match = /^(.*\/)?(components|hooks)\/([^/]+)$/.exec(path.replaceAll("\\", "/"));
    if (!match) continue;
    const family = match[2] === "hooks" ? hooks : components;
    const root = match[1] ?? "";
    const files = family.get(root);
    if (files) files.push(path);
    else family.set(root, [path]);
  }
  // Match a shared concept across sibling layers only when it identifies a single component.
  for (const [root, files] of components) {
    const related = hooks.get(root);
    if (!related) continue;
    const suffixes = new Map<string, string | null>();
    for (const path of files) {
      const name = result.get(path) ?? "";
      const words = name.toLowerCase().split(" ");
      for (let i = 0; i < words.length; i++) {
        const suffix = words.slice(i).join(" ");
        suffixes.set(suffix, suffixes.has(suffix) ? null : name);
      }
    }
    const found = new Set<string>();
    for (const path of related) {
      const label = suffixes.get((result.get(path) ?? "").toLowerCase());
      if (label) {
        result.set(path, label);
        found.add(label);
      }
    }
    const primary = found.size === 1 ? Array.from(found)[0] : null;
    if (!primary) continue;
    for (const path of files) {
      const label = result.get(path) ?? "";
      if (/(?:^| )(?:row|item|header|footer|divider|empty state)$/i.test(label))
        result.set(path, primary);
    }
  }
  return result;
}

export function groupName(path: string, feature: string, group: ChangeGrouping): string {
  if (group === "flat") return "";
  if (group === "feature") return feature;
  const normalized = path.replaceAll("\\", "/");
  const split = normalized.lastIndexOf("/");
  return split < 0 ? "." : normalized.slice(0, split) || "/";
}
