import { getLazyAuth0Session } from "../../../../../../lib/auth0";
import { validateFoundationResponse } from "../../../../../../lib/foundation-response-bff";
import { forwardPlatformRequest } from "../../../../../../lib/platform-api";

export const dynamic = "force-dynamic";

const RESUME_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fileTimeoutMilliseconds = 20_000;

function invalidRequest(): Response {
  return Response.json(
    {
      type: "urn:ai-job-apply:problem:invalid_request",
      title: "Invalid request",
      status: 400,
      code: "invalid_request",
    },
    { status: 400, headers: { "cache-control": "no-store" } },
  );
}

/** The signed-in person's own original file (ADR-033 amendment). The platform decides whose it is. */
export async function GET(
  request: Request,
  context: { params: Promise<{ documentId: string }> },
): Promise<Response> {
  if (new URL(request.url).search.length > 0) return invalidRequest();
  const documentId = (await context.params).documentId;
  if (!RESUME_ID_PATTERN.test(documentId)) return invalidRequest();
  const response = await forwardPlatformRequest(
    `/v1/resumes/${documentId}/file`,
    { method: "GET", signal: request.signal },
    {
      auth0: getLazyAuth0Session(),
      baseUrl: process.env.PLATFORM_API_BASE_URL ?? "http://localhost:4000",
      fetch,
      timeoutMilliseconds: fileTimeoutMilliseconds,
    },
  );
  return validateFoundationResponse(
    response,
    200,
    "ApplicationUploadedResumeFile",
    request.signal,
    fileTimeoutMilliseconds,
  );
}
