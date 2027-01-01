import { getLazyAuth0Session } from "../../../../../lib/auth0";
import { rejectJobDetailInput, validateJobDetailResponse } from "../../../../../lib/job-detail-bff";
import { forwardPlatformRequest } from "../../../../../lib/platform-api";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ jobId: string }> },
): Promise<Response> {
  const { jobId } = await context.params;
  const rejected = rejectJobDetailInput(request, jobId);
  if (rejected) return rejected;
  const read = (include: string) =>
    forwardPlatformRequest(
      `/v1/jobs/${jobId}?include=${include}`,
      { method: "GET", signal: request.signal },
      {
        auth0: getLazyAuth0Session(),
        baseUrl: process.env.PLATFORM_API_BASE_URL ?? "http://localhost:4000",
        fetch,
      },
    );
  let response = await read("suggestedDepartment,skills");
  // A Gateway from before skills (ADR-075) refuses that query. It still opens the job without them,
  // so the website may be released before the Gateway. One from before 7c4ebc41 opens no job.
  if (response.status === 400) response = await read("suggestedDepartment");
  return validateJobDetailResponse(response, request.signal);
}
