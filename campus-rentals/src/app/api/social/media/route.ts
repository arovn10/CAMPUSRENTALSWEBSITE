import { NextRequest, NextResponse } from 'next/server'
import sharp from 'sharp'
import { MEDIA_SOURCE_HOSTS, MEDIA_SIDE, MAX_CROP_LOSS } from '@/lib/social/media'

// Prisma talks to Accelerate over fetch; keep Next's data cache out of it so
// route handlers never serve stale DB reads.
export const fetchCache = 'force-no-store'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * GET /api/social/media?src=<image url>
 *
 * Public on purpose: Meta's servers fetch the image, not a signed-in browser.
 * Only allow-listed hosts are fetched (see MEDIA_SOURCE_HOSTS). Returns a
 * square 1080px JPEG Instagram will accept — see src/lib/social/media.ts.
 */
export async function GET(request: NextRequest) {
  const src = request.nextUrl.searchParams.get('src') ?? ''
  let url: URL
  try {
    url = new URL(src)
  } catch {
    return NextResponse.json({ error: 'bad src' }, { status: 400 })
  }
  if (url.protocol !== 'https:' || !MEDIA_SOURCE_HOSTS.has(url.hostname)) {
    return NextResponse.json({ error: 'host not allowed' }, { status: 400 })
  }

  const upstream = await fetch(url, { redirect: 'error' }).catch(() => null)
  if (!upstream || !upstream.ok) {
    return NextResponse.json({ error: 'source unavailable' }, { status: 502 })
  }
  const input = Buffer.from(await upstream.arrayBuffer())
  if (input.length > 40 * 1024 * 1024) {
    return NextResponse.json({ error: 'source too large' }, { status: 413 })
  }

  try {
    const out = await squareJpeg(input)
    return new NextResponse(new Uint8Array(out), {
      headers: {
        'Content-Type': 'image/jpeg',
        'Content-Length': String(out.length),
        'Cache-Control': 'public, max-age=86400, s-maxage=604800, immutable',
      },
    })
  } catch {
    return NextResponse.json({ error: 'not an image' }, { status: 415 })
  }
}

async function squareJpeg(input: Buffer): Promise<Buffer> {
  // rotate() applies EXIF orientation so phone portraits are measured upright.
  const upright = await sharp(input, { failOn: 'none' }).rotate().toBuffer()
  const { width = 0, height = 0 } = await sharp(upright).metadata()
  if (!width || !height) throw new Error('no dimensions')

  const ratio = width / height
  const loss = 1 - Math.min(ratio, 1 / ratio)

  if (loss <= MAX_CROP_LOSS) {
    return sharp(upright)
      .resize(MEDIA_SIDE, MEDIA_SIDE, { fit: 'cover', position: sharp.strategy.attention })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 88, mozjpeg: true })
      .toBuffer()
  }

  const background = await sharp(upright)
    .resize(MEDIA_SIDE, MEDIA_SIDE, { fit: 'cover' })
    .blur(40)
    .modulate({ brightness: 0.85 })
    .toBuffer()
  const fitted = await sharp(upright)
    .resize(MEDIA_SIDE, MEDIA_SIDE, { fit: 'inside' })
    .toBuffer()
  return sharp(background)
    .composite([{ input: fitted, gravity: 'centre' }])
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer()
}
