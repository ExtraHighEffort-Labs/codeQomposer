import { create } from "zustand";
import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";
import {
  Comparisons,
  comparisonKey,
  rememberComparison,
  type Comparison,
} from "./modelComparison.logic";

const storageKey = "t3code:comparisons:v1";
const empty: readonly Comparison[] = [];
export const useOpenComparison = create<string | null>(() => null);

export function showComparison(key: string) {
  useOpenComparison.setState(key);
}

export function closeComparison() {
  useOpenComparison.setState(null);
}

export function saveComparison(group: Comparison) {
  writeLocalStorageValue(
    storageKey,
    (groups) => rememberComparison(groups, group),
    empty,
    Comparisons,
  );
  const key = comparisonKey(group);
  return readLocalStorageValue(storageKey, empty, Comparisons).some(
    (entry) => comparisonKey(entry) === key,
  )
    ? key
    : null;
}

export function useComparisons() {
  return useLocalStorage(storageKey, empty, Comparisons);
}
