"use client";
import { SidePanel, type SidePanelProps } from "@archwayai/ui/ui";
import { ArrowLeft } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";

const phoneQuery = "(width < 48rem)";
function subscribe(onChange: () => void) {
  const media = window.matchMedia(phoneQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

export function usePhoneLayout() {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(phoneQuery).matches,
    () => false,
  );
}

export function Panel({ phonePage, ...props }: SidePanelProps & { phonePage?: boolean }) {
  const narrow = usePhoneLayout();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (phonePage && narrow) heading.current?.focus();
  }, [phonePage, narrow, props.recordKey]);
  const { onClose } = props;
  useEffect(() => {
    // The desktop panel shares focus with the list. Nested dialogs handle Escape first.
    function escape(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        (event.target instanceof HTMLInputElement && event.target.type === "search") ||
        event.isComposing ||
        event.keyCode === 229 ||
        document.querySelector('[aria-modal="true"], [role="dialog"][data-state="open"]')
      )
        return;
      event.preventDefault();
      onClose();
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [onClose]);
  if (phonePage && narrow)
    return (
      <section className="phone-record">
        <div className="aui-side-panel__heading">
          <button onClick={onClose}>
            <ArrowLeft aria-hidden size={16} /> Back
          </button>
          <h1 ref={heading} tabIndex={-1} className="font-semibold">
            {props.title}
          </h1>
        </div>
        <div className="aui-side-panel__body">{props.children}</div>
        {props.footer && (
          <div className="aui-side-panel__footer sticky bottom-0 bg-ds-card">{props.footer}</div>
        )}
      </section>
    );
  return <SidePanel {...props} />;
}
