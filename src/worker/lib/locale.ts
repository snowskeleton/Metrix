const SPECIAL: Record<string, string> = { 'en-001': 'en', 'en-150': 'en', 'en-us-posix': 'en' };

/** Returns '' for empty or "C", null for invalid values, otherwise the lowercase locale. */
export function formatLocale(input: string | null | undefined): string | null {
  if (!input || input === 'C') return '';
  const l = input.replace(/_/g, '-').toLowerCase();
  if (SPECIAL[l]) return SPECIAL[l];
  switch (l.length) {
    case 2:
      return l;
    case 5:
    case 6:
    case 7:
      return l[2] === '-' ? l : null;
    case 10:
      return l[2] === '-' && l[7] === '-' ? l : null;
    default:
      return null;
  }
}
