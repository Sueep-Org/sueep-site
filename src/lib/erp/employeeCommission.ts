export type EmployeeCommissionSetting = {
  effectiveFrom: string;
  commissionEligible: boolean;
  commissionRateBps: number | null;
};

export type CompensationType =
  | "HOURLY"
  | "SALARY_ONLY"
  | "COMMISSION_ONLY"
  | "SALARY_AND_COMMISSION"
  | "OFFSHORE"
  | "JANITORIAL";

export function parseCommissionRateBps(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const rate = typeof value === "number" ? value : Number(String(value).trim());
  const basisPoints = Math.round(rate * 100);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100 || Math.abs(rate * 100 - basisPoints) > 1e-8) return undefined;
  return basisPoints;
}

export function commissionSettingOn(
  history: EmployeeCommissionSetting[],
  dateKey: string,
  fallbackEligible = false,
): Pick<EmployeeCommissionSetting, "commissionEligible" | "commissionRateBps"> {
  let setting: EmployeeCommissionSetting | undefined;
  for (const candidate of history) {
    if (candidate.effectiveFrom > dateKey) break;
    setting = candidate;
  }
  return setting
    ? { commissionEligible: setting.commissionEligible, commissionRateBps: setting.commissionRateBps }
    : { commissionEligible: fallbackEligible, commissionRateBps: null };
}

export function commissionAtEmployeeRate(amountCents: number, commissionRateBps: number | null): number | null {
  return commissionRateBps === null ? null : Math.round((amountCents * commissionRateBps) / 10_000);
}

export function commissionAmountForDisplay(
  calculatedAmountCents: number,
  payoutSnapshot: { amountCents: number } | null,
): number {
  return payoutSnapshot?.amountCents ?? calculatedAmountCents;
}

export function compensationTypeOf(employee: {
  payType: string;
  isOffshore: boolean;
  isJanitorialContract: boolean;
  annualSalaryCents: number | null;
  commissionEligible: boolean;
}): CompensationType {
  if (employee.isOffshore) return "OFFSHORE";
  if (employee.isJanitorialContract) return "JANITORIAL";
  if (employee.payType !== "SALARY") return "HOURLY";
  if (!employee.commissionEligible) return "SALARY_ONLY";
  return (employee.annualSalaryCents ?? 0) <= 0 ? "COMMISSION_ONLY" : "SALARY_AND_COMMISSION";
}