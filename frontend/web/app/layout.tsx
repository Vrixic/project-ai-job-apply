import { resolveProductBrand } from "@ai-job-apply/config/brand";
import type { Metadata } from "next";
import { Outfit } from "next/font/google";
import type { ReactNode } from "react";
import "./styles.css";

// Downloaded once at build time and served from this site, so no visitor request reaches a font host.
const outfit = Outfit({ subsets: ["latin"], display: "swap", variable: "--font-outfit" });

const productBrand = resolveProductBrand({
  name: process.env.NEXT_PUBLIC_PRODUCT_BRAND_NAME,
  candidateDomain: process.env.NEXT_PUBLIC_PRODUCT_BRAND_DOMAIN,
});

export const metadata: Metadata = {
  title: { default: productBrand.name, template: `%s | ${productBrand.name}` },
  description: "Find jobs, tailor your resume to each one, and apply.",
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en" className={outfit.variable}>
      <body>{children}</body>
    </html>
  );
}
