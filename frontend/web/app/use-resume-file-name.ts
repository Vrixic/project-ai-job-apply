"use client";

import type { ResumeDocumentCollection } from "@ai-job-apply/api-contracts";
import { useEffect, useState } from "react";

/**
 * The name of the resume an application uses when it is not tailored: the candidate's newest one
 * that could be read, which is how the server chooses it. Left out while unknown.
 */
export function useResumeFileName(enabled: boolean): string | undefined {
  const [name, setName] = useState<string>();
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    const read = async () => {
      try {
        const response = await fetch("/api/platform/resumes", { cache: "no-store" });
        if (!response.ok) return;
        const { documents } = (await response.json()) as Partial<ResumeDocumentCollection>;
        if (!current || !Array.isArray(documents)) return;
        const [newest] = documents
          .filter((document) => document.status === "parsed")
          .sort(
            (left, right) =>
              String(right.updatedAt).localeCompare(String(left.updatedAt)) ||
              String(right.id).localeCompare(String(left.id)),
          );
        setName(typeof newest?.fileName === "string" ? newest.fileName : undefined);
      } catch {
        // The choice still says it is the candidate's own resume.
      }
    };
    const check = () => void read();
    check();
    window.addEventListener("focus", check);
    return () => {
      current = false;
      window.removeEventListener("focus", check);
    };
  }, [enabled]);
  return name;
}
