import { getAuth0Client, isAuth0Configured } from "../../../lib/auth0";
import { setupAccountKey } from "../../../lib/setup-account-key";
import { GetReadyClient } from "./get-ready-client";

export const metadata = { title: "Get ready to apply" };

export const dynamic = "force-dynamic";

export default async function GetReadyPage() {
  const session = isAuth0Configured() ? await getAuth0Client().getSession() : null;
  return <GetReadyClient accountKey={session ? setupAccountKey(session.user.sub) : ""} />;
}
