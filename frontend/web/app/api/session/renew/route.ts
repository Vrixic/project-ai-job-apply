import { getLazyAuth0Session } from "../../../../lib/auth0";
import { renewSession } from "../../../../lib/session-renewal";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return renewSession(request, getLazyAuth0Session());
}
