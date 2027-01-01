import { getAuth0Client, isAuth0Configured } from "../../../lib/auth0";
import { linkedJob } from "../../../lib/linked-job";
import { setupAccountKey } from "../../../lib/setup-account-key";
import { JobsPageClient } from "./jobs-page-client";

export const metadata = { title: "Jobs" };

export const dynamic = "force-dynamic";

export default async function JobsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const job = linkedJob(await searchParams);
  const session = isAuth0Configured() ? await getAuth0Client().getSession() : null;
  const accountKey = session ? setupAccountKey(session.user.sub) : "";
  return (
    <JobsPageClient authenticated accountKey={accountKey} {...(job ? { initialJob: job } : {})} />
  );
}
