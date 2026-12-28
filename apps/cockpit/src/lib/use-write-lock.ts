import { useRef } from "react";

// State changes only reach event handlers after the next render.
export function useWriteLock() {
  const writing = useRef(false);
  return {
    acquire() {
      if (writing.current) return false;
      writing.current = true;
      return true;
    },
    release() {
      writing.current = false;
    },
  };
}
