"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function Controls() {
  const router = useRouter();
  useEffect(() => {
    const path = location.hash === "#keys" ? "/agents" : "/stops";
    router.replace(path + location.search);
  }, [router]);
  return <p role="status">Opening controls...</p>;
}
