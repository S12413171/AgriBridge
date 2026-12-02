export function canManageFarmerInventory(
  identity: { role: string; isVerified: boolean } | null,
): boolean {
  return identity?.role === 'farmer' && identity.isVerified
}
