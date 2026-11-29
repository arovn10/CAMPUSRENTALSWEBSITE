/**
 * Instagram-safe images.
 *
 * Instagram rejects feed images outside 4:5 (0.8) to 1.91:1, and the listing
 * library holds plenty of both: 3024×4032 phone portraits (0.75) and
 * 4000×1848 panoramas (2.16). On 2026-11-23 a whole carousel failed on one
 * panorama. So every image is sent through /api/social/media, which returns a
 * 1080×1080 JPEG: a centre-of-interest crop when the crop loses ≤30% of the
 * picture, otherwise the whole picture fitted onto a blurred copy of itself.
 * Square also keeps a carousel uniform — Instagram crops every slide to the
 * first slide's ratio.
 */

/** Hosts the media route will fetch from — never an open proxy. */
export const MEDIA_SOURCE_HOSTS = new Set([
  'd1m1syk7iv23tg.cloudfront.net',
  'campusrentalsllc.com',
  'www.campusrentalsllc.com',
])

export const MEDIA_SIDE = 1080
/** Crop when it keeps at least this share of the picture; letterbox on blur otherwise. */
export const MAX_CROP_LOSS = 0.3

function siteBase(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL || 'https://campusrentalsllc.com').replace(/\/+$/, '')
}

/** The URL Instagram should fetch for `src`. Unknown hosts pass through unchanged. */
export function publishableImageUrl(src: string): string {
  try {
    const u = new URL(src)
    if (!MEDIA_SOURCE_HOSTS.has(u.hostname)) return src
    if (u.pathname.startsWith('/api/social/media')) return src
  } catch {
    return src
  }
  return `${siteBase()}/api/social/media?src=${encodeURIComponent(src)}`
}
