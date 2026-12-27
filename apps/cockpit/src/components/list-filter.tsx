import { useState, type ReactNode } from "react";
import { Check, Filter, Users, X } from "lucide-react";
import {
  Button,
  ListControls,
  Popover,
  PopoverContent,
  PopoverTrigger,
  FilterChips,
} from "@archwayai/ui/ui";

export function ListFilter({
  children,
  label,
  query,
  onSearch,
  menu,
}: {
  children?: ReactNode;
  label: string;
  query: string;
  onSearch: (value: string) => void;
  menu: {
    label: string;
    value: string;
    onValueChange: (value: string) => void;
    options: { value: string; label: string }[];
  };
}) {
  const [open, setOpen] = useState(false);
  const selected = menu.options.find((o) => o.value === menu.value);
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
      {children}
      <div className="ml-auto flex min-w-0 flex-1 basis-64 items-center gap-2 sm:max-w-96">
        <div className="min-w-0 flex-1">
          <ListControls label={label} placeholder={label} query={query} onSearch={onSearch} />
        </div>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button size="sm">
              <Filter aria-hidden="true" className="size-3.5" />
              Filter
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            aria-label={menu.label}
            className="max-h-[min(60dvh,var(--radix-popover-content-available-height))] w-[calc(100vw-2rem)] sm:w-[13.5rem] overflow-y-auto p-0"
          >
            <p className="border-b border-ds-line px-4 py-3 text-sm font-medium text-ds-foreground">
              {menu.label}
            </p>
            <FilterChips
              {...menu}
              options={menu.options.map(({ value, label: optionLabel }) => {
                const Icon = menu.value === value ? Check : Users;
                return {
                  value,
                  label: (
                    <>
                      <Icon aria-hidden size={14} className="shrink-0" />
                      {optionLabel}
                    </>
                  ),
                };
              })}
              className="grid grid-cols-1 gap-0 p-2 [&_button]:min-h-8 [&_button]:justify-start [&_button]:gap-2 [&_button]:text-left [&_button]:text-sm"
              onValueChange={(v) => {
                menu.onValueChange(v);
                setOpen(false);
              }}
            />
          </PopoverContent>
        </Popover>
      </div>
      {menu.value && (
        <div className="w-full">
          <Button
            size="sm"
            className="max-w-full"
            aria-label={"Remove " + menu.label + " filter"}
            onClick={() => menu.onValueChange("")}
          >
            <X aria-hidden="true" className="size-3.5" />
            <span className="truncate">{selected?.label ?? menu.value}</span>
          </Button>
        </div>
      )}
    </div>
  );
}
