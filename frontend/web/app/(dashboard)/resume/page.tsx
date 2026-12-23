import { ResumePageClient } from "./resume-page-client";

export const metadata = { title: "Resume" };

export const dynamic = "force-dynamic";

export default function ResumePage() {
  return <ResumePageClient authenticated />;
}
