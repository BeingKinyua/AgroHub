/**
 * Phase 3F migration inventory. These routes still depend on the seeded
 * business-state provider and must not be presented as authoritative records.
 * Remove entries only after persistent read/write paths are verified.
 */
export const LEGACY_DATA_ROUTES = [
  '/dashboard',
  '/customers',
  '/crm',
  '/procurement',
  '/fleet',
  '/reports',
  '/approvals',
  '/documents',
  '/administration',
] as const;

export function usesLegacyBusinessData(pathname: string): boolean {
  return LEGACY_DATA_ROUTES.some(
    (route) => pathname === route || pathname.startsWith(`${route}/`),
  );
}
