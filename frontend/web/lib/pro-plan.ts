/**
 * What Pro costs and adds, for the words next to the Upgrade button. Keep both in step with the
 * price in Stripe and with the plan limits in `backend/services/billing/src/types.ts`: the payment
 * page and the server decide, and this only says it.
 */
export const PRO_PLAN = { monthlyPrice: "$25", storedResumes: 2 } as const;
