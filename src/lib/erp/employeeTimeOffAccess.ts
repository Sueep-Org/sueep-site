export function canRequestOwnEmployeeTimeOff(
  auth: { role: string; email: string },
  employee: { email: string | null; status: string },
): boolean {
  return (
    auth.role === "EMPLOYEE" &&
    employee.status === "ACTIVE" &&
    Boolean(employee.email) &&
    employee.email!.trim().toLowerCase() === auth.email.trim().toLowerCase()
  );
}