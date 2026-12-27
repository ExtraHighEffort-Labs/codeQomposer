import { T } from "gt-react";
import { useState } from "react";

import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import { SelectButton } from "../ui/select";

export function KnowledgePicker<Value extends string>({
  items,
  value,
  label,
  placeholder,
  search,
  empty,
  disabled,
  onOpenChange,
  onSearch,
  onSelect,
}: {
  items: readonly { value: Value; label: string; detail?: string }[];
  value: Value | null;
  label: string;
  placeholder: string;
  search: string;
  empty: string;
  disabled?: boolean;
  onOpenChange?: (open: boolean) => void;
  onSearch?: (query: string) => void;
  onSelect: (value: Value) => void;
}) {
  const [query, setQuery] = useState("");
  const updateQuery = (value: string) => {
    setQuery(value);
    onSearch?.(value);
  };
  const needle = query.trim().toLowerCase();
  const matches = needle
    ? items.filter(
        (item) =>
          item.label.toLowerCase().includes(needle) || item.detail?.toLowerCase().includes(needle),
      )
    : items;
  const rows = matches.slice(0, 80);
  const values = rows.map((item) => item.value);
  const current = items.find((item) => item.value === value)?.label ?? placeholder;
  return (
    <Combobox<Value>
      items={values}
      filteredItems={values}
      filter={null}
      autoHighlight
      value={value}
      onOpenChange={(open) => {
        if (!open) updateQuery("");
        onOpenChange?.(open);
      }}
      onValueChange={(next) => {
        if (next !== null) onSelect(next);
      }}
    >
      <ComboboxTrigger
        aria-label={`${label}: ${current}`}
        disabled={disabled}
        render={<SelectButton size="compact" />}
      >
        <bdi dir="ltr">{current}</bdi>
      </ComboboxTrigger>
      <ComboboxPopup align="start" className="w-96">
        <ComboboxSearchInput
          dir="ltr"
          aria-label={search}
          placeholder={search}
          value={query}
          onChange={(event) => updateQuery(event.target.value.replaceAll("\\", "/"))}
        />
        <ComboboxEmpty>{empty}</ComboboxEmpty>
        <ComboboxList scrollAreaClassName="max-h-64">
          {rows.map((item, index) => (
            <ComboboxItem key={item.value} index={index} value={item.value}>
              <span className="grid min-w-0">
                <span className="wrap-anywhere" dir="ltr">
                  {item.label}
                </span>
                {item.detail && (
                  <span className="text-xs wrap-anywhere text-muted-foreground" dir="ltr">
                    {item.detail}
                  </span>
                )}
              </span>
            </ComboboxItem>
          ))}
        </ComboboxList>
        {matches.length > rows.length && (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            <T>Showing the first 80 matches. Type more to narrow the list.</T>
          </p>
        )}
      </ComboboxPopup>
    </Combobox>
  );
}
