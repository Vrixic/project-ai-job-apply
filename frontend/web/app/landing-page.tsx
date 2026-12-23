import { resolveProductBrand } from "@ai-job-apply/config/brand";

const productBrand = resolveProductBrand({
  name: process.env.NEXT_PUBLIC_PRODUCT_BRAND_NAME,
  candidateDomain: process.env.NEXT_PUBLIC_PRODUCT_BRAND_DOMAIN,
});

const CAPABILITIES = [
  {
    title: "Tailored applications",
    body: "Your resume and cover letter are written for the specific job, using only what is in your own resume and profile.",
  },
  {
    title: "Honest matching",
    body: "See how a job compares with your preferences, in plain words. No inflated match scores.",
  },
  {
    title: "Works where you already apply",
    body: "Our Chrome extension fills in application forms on Greenhouse, Lever, Ashby and Workday.",
  },
  {
    title: "You stay in control",
    body: "Nothing is submitted until you say so. You can download or delete your data at any time.",
  },
] as const;

const STEPS = [
  {
    title: "Tell us what fits you",
    body: "Share your resume and preferences once.",
  },
  {
    title: "We tailor the application",
    body: "Each draft is built for the specific job posting.",
  },
  {
    title: "You review and submit",
    body: "Nothing goes out without your confirmation.",
  },
] as const;

const NOTICES = {
  expired: "Your session ended, so you were signed out.",
  sign_in: "You need to sign in to see that page.",
} as const;

export function LandingPage({
  authenticationFailed,
  notice,
}: {
  authenticationFailed: boolean;
  /** Why someone who expected a signed-in page is here instead. */
  notice?: keyof typeof NOTICES | undefined;
}) {
  return (
    <main className="landing-page">
      <header className="landing-header">
        <div className="landing-header-inner">
          <a className="landing-logo" href="#landing-top">
            {productBrand.name}
          </a>
          <nav className="landing-nav" aria-label="Primary">
            <a href="#capabilities">What you get</a>
            <a href="#how-it-works">How it works</a>
          </nav>
          <div className="landing-header-actions">
            <a className="landing-link-button" href="/auth/login">
              Sign in
            </a>
            <a className="landing-cta-button" href="/auth/login?screen_hint=signup">
              Join now
            </a>
          </div>
        </div>
      </header>

      {authenticationFailed && (
        <p className="landing-auth-error" role="alert">
          We couldn&apos;t sign you in. Please try again.
        </p>
      )}
      {notice && !authenticationFailed && (
        <p className="landing-notice" role="status">
          {NOTICES[notice]} <a href="/auth/login">Sign in</a>
        </p>
      )}

      <section id="landing-top" className="landing-hero">
        <div className="landing-hero-copy">
          <h1>No more solo job hunting. Do it with AI.</h1>
          <p className="lede">
            {productBrand.name} helps you find jobs, tailors your resume and cover letter to each
            one, and fills in the application form for you.
          </p>
          <a className="landing-cta-button landing-cta-large" href="/auth/login?screen_hint=signup">
            Try it free
          </a>
        </div>
        <section id="how-it-works" className="landing-how" aria-labelledby="landing-how-heading">
          <h2 id="landing-how-heading">One home for every application</h2>
          <ol className="landing-steps">
            {STEPS.map((step) => (
              <li key={step.title}>
                <h3>{step.title}</h3>
                <p>{step.body}</p>
              </li>
            ))}
          </ol>
        </section>
      </section>

      <section id="capabilities" className="landing-capabilities">
        <h2>Built to keep you moving, not guessing</h2>
        <div className="landing-capability-grid">
          {CAPABILITIES.map((capability) => (
            <article key={capability.title}>
              <h3>{capability.title}</h3>
              <p>{capability.body}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="landing-final-cta">
        <h2>Ready to apply smarter?</h2>
        <a className="landing-cta-button landing-cta-large" href="/auth/login?screen_hint=signup">
          Create your free account
        </a>
      </section>

      <footer className="landing-footer">
        <span>{productBrand.name}</span>
        <a href="/auth/login">Sign in</a>
      </footer>
    </main>
  );
}
