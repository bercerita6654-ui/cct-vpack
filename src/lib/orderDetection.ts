export type MarketplaceSource = 'Shopee' | 'Tokopedia / TikTok Shop' | 'Reguler';

/**
 * Deteksi otomatis jenis resi berdasarkan pola nomor:
 * - Kombinasi huruf + angka (mis. 2612162XYBSFNN) -> Resi Shopee
 * - Kombinasi angka panjang murni (mis. 587840055885989858) -> Resi Tokopedia / TikTok Shop
 */
export function detectMarketplaceFromCode(code: string): MarketplaceSource {
  const cleaned = (code || '').trim();
  if (!cleaned) return 'Reguler';

  if (/^\d{8,}$/.test(cleaned)) {
    return 'Tokopedia / TikTok Shop';
  }

  if (
    !cleaned.toUpperCase().startsWith('ORD-') &&
    /[a-zA-Z]/.test(cleaned) &&
    /\d/.test(cleaned)
  ) {
    return 'Shopee';
  }

  return 'Reguler';
}

export function getMarketplaceBadgeText(code: string): string {
  const detected = detectMarketplaceFromCode(code);
  if (detected === 'Shopee') return 'Resi Shopee';
  if (detected === 'Tokopedia / TikTok Shop') return 'Resi Tokopedia / TikTok Shop';
  return 'Pesanan Umum';
}
