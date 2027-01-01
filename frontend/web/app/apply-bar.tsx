"use client";

import { type RefObject, useEffect, useState } from "react";

/**
 * On a phone, a small bar above the dock while the card is out of view. Its button only goes back to
 * the card and puts focus there: nothing is applied from here.
 */
export function ApplyBar({
  card,
  jobTitle,
}: {
  card: RefObject<HTMLElement | null>;
  jobTitle: string | undefined;
}) {
  const [away, setAway] = useState(false);
  useEffect(() => {
    const element = card.current;
    if (!element || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver((entries) => {
      const last = entries.at(-1);
      if (last) setAway(!last.isIntersecting);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [card]);

  function goToCard() {
    const element = card.current;
    if (!element) return;
    const still =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    element.scrollIntoView?.({ block: "start", behavior: still ? "auto" : "smooth" });
    element.focus({ preventScroll: true });
  }

  return (
    <div className="apply-bar" hidden={!away}>
      <span className="apply-bar-job">{jobTitle ?? "This job"}</span>
      <button type="button" onClick={goToCard}>
        Apply<span className="visually-hidden">: go to the apply step</span>
      </button>
    </div>
  );
}
