/** The scope of an upload registration's stored answer, which also records the resume it replaces. */
export const RESUME_UPLOAD_SCOPE = "documents.resume-upload.create.v1";

/** The advisory lock name that orders everything which takes or frees one candidate's resume slots. */
export const resumeSlotLock = (userId: string): string => `${userId}:documents.resume-slot`;
