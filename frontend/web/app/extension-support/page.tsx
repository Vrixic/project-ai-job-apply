import { resolveProductBrand } from "@ai-job-apply/config/brand";
import type { Metadata } from "next";

const productBrand = resolveProductBrand({
  name: process.env.NEXT_PUBLIC_PRODUCT_BRAND_NAME,
  candidateDomain: process.env.NEXT_PUBLIC_PRODUCT_BRAND_DOMAIN,
});

export const metadata: Metadata = {
  title: "Extension help",
  description: `How to add a job with the ${productBrand.name} browser extension.`,
};

export default function ExtensionSupportPage() {
  return (
    <main className="extension-support-page">
      <header className="extension-support-header">
        <a className="extension-support-brand" href="/">
          {productBrand.name}
        </a>
        <h1>Browser extension help</h1>
      </header>

      <section className="extension-support-section" aria-labelledby="add-heading">
        <h2 id="add-heading">Add a job</h2>
        <ol>
          <li>Open a public job page.</li>
          <li>In the extension, press Inspect current tab and check the details it found.</li>
          <li>Press Add job to shared database once. Sign in if it asks you to.</li>
        </ol>
        <p>We check every job before it appears, so it may take a while to show up.</p>
      </section>

      <section className="extension-support-section" aria-labelledby="privacy-heading">
        <h2 id="privacy-heading">Protect your information</h2>
        <p>
          Never send anyone your passwords, access tokens or private documents to get help. The
          extension sends only the public job details it shows you, and only after you press add.
        </p>
      </section>
    </main>
  );
}
