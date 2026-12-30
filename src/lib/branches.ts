export const BRANCHES = [
  { id: 'munuki', name: 'Munuki link Bar', short: 'Munuki' },
] as const;

export type BranchId = (typeof BRANCHES)[number]['id'];

export const DEFAULT_BRANCH: BranchId = 'munuki';

export function isBranchId(value: unknown): value is BranchId {
  return BRANCHES.some((b) => b.id === value);
}

export function normalizeBranch(value: unknown): BranchId {
  return isBranchId(value) ? value : DEFAULT_BRANCH;
}

export function branchLabel(id: BranchId | 'all'): string {
  if (id === 'all') return 'Munuki link Bar';
  return BRANCHES.find((b) => b.id === id)?.name ?? 'Munuki link Bar';
}

/** Options for a branch `<select>`, optionally including the shared "both" value. */
export function branchOptions(includeBoth = false): { value: string; label: string }[] {
  const options = BRANCHES.map((b) => ({ value: b.id, label: b.name }));
  return includeBoth ? [...options, { value: 'both', label: 'All Branches' }] : options;
}

export function staffAllowedInBranch(staffBranch: unknown, branch: BranchId): boolean {
  if (staffBranch === 'both') return true;
  if (staffBranch === branch) return true;
  // Legacy/unset staff defaults to munuki so existing installs keep working.
  if ((staffBranch === null || staffBranch === undefined || staffBranch === '') && branch === 'munuki') return true;
  return false;
}
