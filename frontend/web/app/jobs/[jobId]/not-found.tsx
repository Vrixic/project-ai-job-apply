export default function PublicJobNotFound() {
  return (
    <main className="public-job-page">
      <section className="public-job-card" aria-labelledby="missing-job-heading">
        <h1 id="missing-job-heading">Job not found</h1>
        <p>This job has closed or is no longer listed.</p>
        <p>
          <a href="/">Go to the home page</a>
        </p>
      </section>
    </main>
  );
}
