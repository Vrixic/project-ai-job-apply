import { getLazyAuth0Session } from "../../../../lib/auth0";
import { validateFoundationResponse } from "../../../../lib/foundation-response-bff";
import { readFoundationWriteRequest } from "../../../../lib/foundation-write-bff";
import { forwardPlatformRequest } from "../../../../lib/platform-api";
import {
  RESUME_ACTIONS_HEADER,
  readResumeActions,
  resumeActionsHeader,
} from "../../../../lib/resume-actions";

export const dynamic = "force-dynamic";

function dependencies() {
  return {
    auth0: getLazyAuth0Session(),
    baseUrl: process.env.PLATFORM_API_BASE_URL ?? "http://localhost:4000",
    fetch,
  };
}

export async function GET(request?: Request): Promise<Response> {
  const response = await forwardPlatformRequest("/v1/resumes", { method: "GET" }, dependencies());
  const offered = resumeActionsHeader(
    readResumeActions(response.headers.get(RESUME_ACTIONS_HEADER)),
  );
  const validated = await validateFoundationResponse(
    response,
    200,
    "ResumeDocumentCollection",
    request?.signal,
  );
  if (validated.ok && offered) validated.headers.set(RESUME_ACTIONS_HEADER, offered);
  return validated;
}

export async function POST(request: Request): Promise<Response> {
  const decoded = await readFoundationWriteRequest(request, "CreateResumeUploadRequest");
  if ("failure" in decoded) return decoded.failure;
  const response = await forwardPlatformRequest(
    "/v1/resumes/uploads",
    {
      method: "POST",
      body: decoded.body,
      signal: request.signal,
      headers: {
        "content-type": "application/json",
        "idempotency-key": decoded.idempotencyKey,
      },
    },
    dependencies(),
  );
  return validateFoundationResponse(response, 201, "CreateResumeUploadResponse", request.signal);
}
