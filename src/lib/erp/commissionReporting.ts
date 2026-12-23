export type CommissionRepresentative = {
  id: string;
  name: string;
};

export type CommissionEmployee = CommissionRepresentative & {
  commissionEligible: boolean;
};

export function eligibleCommissionRepresentatives(employees: CommissionEmployee[]): CommissionRepresentative[] {
  return employees
    .filter((employee) => employee.commissionEligible)
    .map(({ id, name }) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export type CommissionRepGroup<TDeal, TRecurring> = {
  ownerId: string | null;
  ownerName: string;
  yearRevenueCents: number;
  totalCommissionCents: number;
  paidCommissionCents: number;
  deals: TDeal[];
  recurringRows: TRecurring[];
};

export function includeEligibleCommissionReps<TDeal, TRecurring>(
  groups: CommissionRepGroup<TDeal, TRecurring>[],
  representatives: CommissionRepresentative[],
): CommissionRepGroup<TDeal, TRecurring>[] {
  const byOwner = new Map(groups.map((group) => [group.ownerId ?? "unassigned", group]));
  for (const representative of representatives) {
    if (byOwner.has(representative.id)) continue;
    byOwner.set(representative.id, {
      ownerId: representative.id,
      ownerName: representative.name,
      yearRevenueCents: 0,
      totalCommissionCents: 0,
      paidCommissionCents: 0,
      deals: [],
      recurringRows: [],
    });
  }
  return [...byOwner.values()].sort((a, b) => b.totalCommissionCents - a.totalCommissionCents);
}

export type CommissionSummaryItem = {
  personId: string | null;
  personName: string | null;
  cents: number;
};

export type CommissionPersonTotal = {
  key: string;
  name: string;
  unassigned: boolean;
  earned: number;
  paid: number;
  owed: number;
};

export function summarizeCommissionPeople(
  earned: CommissionSummaryItem[],
  paid: CommissionSummaryItem[],
  owedAll: CommissionSummaryItem[],
  representatives: CommissionRepresentative[],
): CommissionPersonTotal[] {
  const people = new Map<string, CommissionPersonTotal>();
  const personOf = (personId: string | null, personName: string | null) => {
    const key = personId ?? "unassigned";
    let person = people.get(key);
    if (!person) {
      person = {
        key,
        name: personName ?? "No salesperson set",
        unassigned: !personId,
        earned: 0,
        paid: 0,
        owed: 0,
      };
      people.set(key, person);
    }
    return person;
  };

  for (const representative of representatives) personOf(representative.id, representative.name);
  for (const item of earned) personOf(item.personId, item.personName).earned += item.cents;
  for (const item of paid) personOf(item.personId, item.personName).paid += item.cents;
  for (const item of owedAll) personOf(item.personId, item.personName).owed += item.cents;

  return [...people.values()].sort((a, b) => b.owed - a.owed || b.earned - a.earned);
}
