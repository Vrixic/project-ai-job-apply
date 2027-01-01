"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { setupReturn } from "../lib/setup-steps";

/** The way back to the steps, or to the job, for someone who opened this page from there. */
export function SetupReturnLink() {
  const [back, setBack] = useState<ReturnType<typeof setupReturn>>();
  useEffect(() => setBack(setupReturn()), []);
  if (!back) return null;
  return (
    <p className="setup-return">
      <Link href={back.href}>{back.label}</Link>
    </p>
  );
}
