import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@archwayai/ui/ui";
import { useState } from "react";

export function TableName({ children, agent }: { children: string; agent?: boolean }) {
  const [clipped, setClipped] = useState(false);
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            className={`inline-block max-w-full truncate align-middle ${agent ? "text-[0.8125rem] leading-[1.125rem]" : ""}`}
            onFocus={(e) => setClipped(e.currentTarget.scrollWidth > e.currentTarget.clientWidth)}
            onPointerEnter={(e) =>
              setClipped(e.currentTarget.scrollWidth > e.currentTarget.clientWidth)
            }
          >
            {children}
          </span>
        </TooltipTrigger>
        {clipped && (
          <TooltipContent className="max-w-[min(24rem,85vw)] break-all">{children}</TooltipContent>
        )}
      </Tooltip>
    </TooltipProvider>
  );
}
