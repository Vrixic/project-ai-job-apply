export const dynamic = "force-dynamic";

export default async function SignedOutPage({
  searchParams,
}: {
  searchParams: Promise<{ cleanup?: string; reason?: string }>;
}) {
  const query = await searchParams;
  const requested = query.cleanup === "requested";
  const expired = query.reason === "session_expired";
  return (
    <main className="container">
      <MaterialSignOutSignal />
      <h1>You are signed out</h1>
      {expired ? (
        <p role="status">
          Your session expired, so you were signed out. <a href="/auth/login">Sign in</a> to
          continue.
        </p>
      ) : null}
      <p>
        {requested
          ? "We asked for your temporary application documents to be deleted. This may still be in progress."
          : "We could not confirm that your temporary application documents were deleted. They still expire as usual."}
      </p>
      <p>This does not delete files you downloaded or copies held by another service.</p>
      <p>
        <a href="/">Go to the home page</a>
      </p>
    </main>
  );
}

import { MaterialSignOutSignal } from "./material-sign-out-signal";
