import { forwardTrust } from "../../../../../lib/trust-bff";
import { trustDependencies } from "../../../../../lib/trust-route";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return forwardTrust(
    request,
    {
      path: "/v1/admin/trust/automated-acceptances/undo",
      method: "POST",
      requestKind: "undo",
      responseKind: "undoResult",
    },
    trustDependencies(),
  );
}
