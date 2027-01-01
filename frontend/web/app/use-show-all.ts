import { useEffect, useRef, useState } from "react";

// A list longer than this shows its first items and a button for the rest.
const longList = 10;
const shownItems = 8;

/** Shortens a long list until its button is pressed. */
export function useShowAll<Item extends HTMLElement>(count: number) {
  const [all, setAll] = useState(count <= longList);
  const firstNew = useRef<Item>(null);
  const pressed = useRef(false);
  useEffect(() => {
    // The button is gone after a press, so reading goes on from the first item it added.
    if (all && pressed.current) firstNew.current?.focus({ preventScroll: true });
  }, [all]);
  return {
    all,
    firstNew,
    shownItems,
    showAll: () => {
      pressed.current = true;
      setAll(true);
    },
  };
}
