"use client";

import type { ResumeDocumentCollection } from "@ai-job-apply/api-contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import type { OwnResume } from "../lib/apply-flow";

/**
 * The candidate's own resumes that could be read, newest first, which is how the server picks one
 * when no other is named. `resumes` is left out while unknown, and never turned into an empty list
 * by a failed read.
 */
export function useOwnResumes(): {
  resumes: readonly OwnResume[] | undefined;
  loading: boolean;
  reload: () => void;
} {
  const [resumes, setResumes] = useState<readonly OwnResume[]>();
  const [loading, setLoading] = useState(true);
  const mounted = useRef(true);
  const reads = useRef(0);
  const reload = useCallback(() => {
    reads.current += 1;
    const read = reads.current;
    void (async () => {
      try {
        const response = await fetch("/api/platform/resumes", { cache: "no-store" });
        if (!response.ok) return;
        const { documents } = (await response.json()) as Partial<ResumeDocumentCollection>;
        if (!mounted.current || read !== reads.current || !Array.isArray(documents)) return;
        setResumes(
          documents
            .filter((document) => document.status === "parsed")
            .sort(
              (left, right) =>
                String(right.updatedAt).localeCompare(String(left.updatedAt)) ||
                String(right.id).localeCompare(String(left.id)),
            )
            .map(({ id, fileName, createdAt, sha256 }) => ({ id, fileName, createdAt, sha256 })),
        );
      } catch {
        // The choice still says it is the candidate's own resume.
      } finally {
        if (mounted.current && read === reads.current) setLoading(false);
      }
    })();
  }, []);
  useEffect(() => {
    mounted.current = true;
    reload();
    window.addEventListener("focus", reload);
    return () => {
      mounted.current = false;
      window.removeEventListener("focus", reload);
    };
  }, [reload]);
  return { resumes, loading, reload };
}
