import { resolveProductBrand } from "@ai-job-apply/config/brand";
import type { Metadata } from "next";

const productBrand = resolveProductBrand({
  name: process.env.NEXT_PUBLIC_PRODUCT_BRAND_NAME,
  candidateDomain: process.env.NEXT_PUBLIC_PRODUCT_BRAND_DOMAIN,
});

export const metadata: Metadata = {
  title: "Extension help",
  description: `How to fill in an application form and share a job with the ${productBrand.name} browser extension.`,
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

      <section className="extension-support-section" aria-labelledby="fill-heading">
        <h2 id="fill-heading">Fill in an application form</h2>
        <p>
          The extension fills in the employer&apos;s form with what you checked in{" "}
          {productBrand.name}. Filling works in Chrome on a computer, not on a phone.
        </p>
        <ol>
          <li>
            In {productBrand.name}, open a job, pick the resume to send and press Apply. The
            employer&apos;s page opens in a new tab.
          </li>
          <li>Go to the employer&apos;s form and keep the {productBrand.name} tab open.</li>
          <li>
            On the employer&apos;s page, press the {productBrand.name} icon in Chrome&apos;s toolbar
            to open the extension.
          </li>
          <li>
            Press Fill only, I will submit, then check the form and submit it yourself. Or press
            Fill and submit my application: it fills in the form and sends it.
          </li>
          <li>Read the result. It says what was filled and what is left for you.</li>
        </ol>
        <p>
          Nothing is filled in or sent until you press one of those two buttons. Without the
          extension you can still apply: copy your answers into the employer&apos;s form.
        </p>
      </section>

      <section className="extension-support-section" aria-labelledby="add-heading">
        <h2 id="add-heading">Share a job</h2>
        <ol>
          <li>Open a public job page and press the {productBrand.name} icon.</li>
          <li>If the extension was already open, press Read this page. Check what it found.</li>
          <li>Press Share this job once. Sign in if it asks you to.</li>
        </ol>
        <p>We check every job before it appears, so it may take a while to show up.</p>
      </section>

      <section className="extension-support-section" aria-labelledby="privacy-heading">
        <h2 id="privacy-heading">Protect your information</h2>
        <p>
          Never send anyone your passwords, access tokens or private documents to get help. When you
          share a job, the extension sends only the public job details it shows you, and only after
          you press Share this job.
        </p>
      </section>
    </main>
  );
}
