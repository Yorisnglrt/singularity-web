/** Number of full calendar months since the membership started. */
export function getMembershipMonths(memberSince: string, now: Date = new Date()): number {
  const start = new Date(memberSince);
  let months = (now.getFullYear() - start.getFullYear()) * 12 + (now.getMonth() - start.getMonth());
  if (now.getDate() < start.getDate()) months -= 1;
  return Math.max(0, months);
}

export function formatMembershipMonths(memberSince?: string | null): string {
  if (!memberSince) return '—';
  const months = getMembershipMonths(memberSince);
  if (months < 1) return '< 1 month';
  return months === 1 ? '1 month' : `${months} months`;
}

/** Set to true to show the leaderboard on the Rave Pass page again. */
export const LEADERBOARD_ENABLED: boolean = false;
