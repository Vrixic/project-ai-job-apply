"use client";

export default function PublicJobError({ reset }: Readonly<{ reset: () => void }>) {
  return (
    <main className="public-job-page">
      <section className="public-job-card" aria-labelledby="job-error-heading">
        <h1 id="job-error-heading">This job could not be loaded</h1>
        <p>Something went wrong on our side. Try again in a moment.</p>
        <button type="button" onClick={reset}>
          Try again
        </button>
        <p>
          <a href="/">Go to the home page</a>
        </p>
      </section>
    </main>
  );
}
