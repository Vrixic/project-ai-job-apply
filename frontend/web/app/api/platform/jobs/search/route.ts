import { getLazyAuth0Session } from "../../../../../lib/auth0";
import { readJobSearchBffBody } from "../../../../../lib/job-search-bff";
import {
  markOlderPlatform,
  notUnderstood,
  olderJobSearchBody,
} from "../../../../../lib/job-search-older-platform";
import { validateJobSearchResponse } from "../../../../../lib/job-search-response-bff";
import { forwardPlatformRequest } from "../../../../../lib/platform-api";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const decoded = await readJobSearchBffBody(request);
  if ("failure" in decoded) {
    return decoded.failure;
  }
  const search = (body: string) =>
    forwardPlatformRequest(
      "/v1/jobs/search",
      {
        method: "POST",
        body,
        signal: request.signal,
        headers: { "content-type": "application/json" },
      },
      {
        auth0: getLazyAuth0Session(),
        baseUrl: process.env.PLATFORM_API_BASE_URL ?? "http://localhost:4000",
        fetch,
      },
    );
  const response = await search(decoded.body);
  if (await notUnderstood(response)) {
    const older = olderJobSearchBody(decoded.body);
    if (older !== undefined)
      return markOlderPlatform(
        await validateJobSearchResponse(await search(older), request.signal),
      );
  }
  return validateJobSearchResponse(response, request.signal);
}
