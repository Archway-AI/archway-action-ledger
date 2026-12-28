"use client";
import { Button } from "@archwayai/ui/ui";
import { useRouter } from "next/navigation";
import { requestLeave } from "./workspace";

export function RouteButton({
  href,
  children,
  size,
}: {
  href: string;
  children: string;
  size?: "sm" | "md";
}) {
  const router = useRouter();
  return (
    <Button
      size={size}
      className="whitespace-nowrap"
      onClick={() => {
        requestLeave(() => router.push(href));
      }}
    >
      {children}
    </Button>
  );
}
