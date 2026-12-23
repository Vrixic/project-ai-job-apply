"use client";

/** Shown in place of a page that failed to load, instead of a blank screen. */
export default function ErrorPage({ reset }: { reset(): void }) {
  return (
    <main className="container">
      <h1>Something went wrong</h1>
      <p role="alert">This page could not be shown. Nothing you saved is lost.</p>
      <button type="button" onClick={reset}>
        Try again
      </button>
    </main>
  );
}
