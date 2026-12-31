import { createContext } from "react";

/**
 * The place beside "Save job" for the link to the employer's posting. The bar is drawn before the
 * job is loaded, and only the loaded job knows its address, so the job view puts the link there.
 */
export const JobPostingSlot = createContext<HTMLElement | null>(null);
