import * as UI from "@archwayai/ui/ui";
import { usePhoneLayout } from "./panel";
import { useId, useRef, useState, type ReactNode } from "react";
import { Check, Filter, Users, X } from "lucide-react";

export function ListFilter({
  children,
  label,
  query,
  onSearch,
  menu,
  selectedLabel = menu.options.find((o) => o.value === menu.value)?.label,
}: {
  children?: ReactNode;
  label: string;
  selectedLabel?: string;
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
  const inline = usePhoneLayout();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const choices = (
    <>
      <p className="border-b border-ds-line px-4 py-3 text-sm font-medium text-ds-foreground">
        {menu.label}
      </p>
      <UI.FilterChips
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
          trigger.current?.focus();
        }}
      />
    </>
  );
  const button = (
    <UI.Button
      ref={trigger}
      size="sm"
      {...(inline
        ? {
            "aria-expanded": open,
            "aria-controls": id,
            onClick: () => setOpen(!open),
          }
        : {})}
    >
      <Filter aria-hidden="true" className="size-3.5" />
      Filter
    </UI.Button>
  );
  return (
    <div
      onKeyDown={(e) => {
        if (inline && open && e.key === "Escape") {
          e.preventDefault();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
      className="flex min-w-0 flex-wrap items-center justify-between gap-2"
    >
      {children}
      <div className="ml-auto flex min-w-0 flex-1 basis-64 items-center gap-2 sm:max-w-96">
        <div className="min-w-0 flex-1">
          <UI.ListControls label={label} placeholder={label} query={query} onSearch={onSearch} />
        </div>
        {inline ? (
          button
        ) : (
          <UI.Popover open={open} onOpenChange={setOpen}>
            <UI.PopoverTrigger asChild>{button}</UI.PopoverTrigger>
            <UI.PopoverContent
              align="end"
              aria-label={menu.label}
              className="max-h-[min(60dvh,var(--radix-popover-content-available-height))] w-[calc(100vw-2rem)] sm:w-[13.5rem] overflow-y-auto p-0"
            >
              {choices}
            </UI.PopoverContent>
          </UI.Popover>
        )}
      </div>
      {inline && open && (
        <div
          id={id}
          className="w-full max-h-[50dvh] overflow-y-auto rounded-lg border border-ds-line"
        >
          {choices}
        </div>
      )}
      {menu.value && (
        <div className="w-full">
          <UI.Button
            size="sm"
            className="max-w-full"
            aria-label={"Remove " + menu.label + " filter"}
            onClick={() => menu.onValueChange("")}
          >
            <X aria-hidden="true" className="size-3.5" />
            <span className="truncate">{selectedLabel ?? menu.value}</span>
          </UI.Button>
        </div>
      )}
    </div>
  );
}
