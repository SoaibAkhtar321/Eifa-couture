import { ImageResponse } from 'next/og';
import { playfairBase64, interBase64, logoBase64 } from './assets.generated';

/**
 * Shared renderer for the dynamic share images (opengraph-image.tsx files).
 * Maroon / gold / ivory, logo on the left, page name large on the right.
 * Fonts and the logo are bundled next to this file (OFL-licensed Playfair
 * Display + Inter, static instances) so rendering never needs the network.
 */
export const OG_SIZE = { width: 1200, height: 630 } as const;
export const OG_CONTENT_TYPE = 'image/png';

const MAROON = '#5A0B22';
const MAROON_DARK = '#3D0717';
const GOLD = '#C8A548';
const GOLD_LIGHT = '#D4B96A';
const IVORY = '#FBF5EA';

// Embed the existing local binary assets at build time. Cloudflare's Worker
// cannot read arbitrary paths from Next's standalone filesystem at runtime.
function decodeAsset(base64: string): ArrayBuffer {
  const bytes = Buffer.from(base64, 'base64');
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export async function renderBrandOg({
  eyebrow,
  title,
  subtitle,
}: {
  eyebrow: string;
  title: string;
  subtitle?: string;
}) {
  const playfair = decodeAsset(playfairBase64);
  const inter = decodeAsset(interBase64);
  const logoSrc = `data:image/png;base64,${logoBase64}`;

  // Long collection names shrink so they never overflow the card.
  const titleSize = title.length > 34 ? 54 : title.length > 22 ? 66 : 80;

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          background: `linear-gradient(135deg, ${MAROON_DARK} 0%, ${MAROON} 100%)`,
          padding: 28,
        }}
      >
        <div
          style={{
            flex: 1,
            display: 'flex',
            border: `2px solid ${GOLD}`,
            padding: 14,
          }}
        >
          <div
            style={{
              flex: 1,
              display: 'flex',
              alignItems: 'center',
              border: `1px solid ${GOLD}66`,
              padding: '0 56px',
            }}
          >
            <div
              style={{
                display: 'flex',
                width: 360,
                height: 360,
                background: IVORY,
                borderRadius: 8,
                border: `3px solid ${GOLD}`,
                flexShrink: 0,
              }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- next/og renders <img> via satori */}
              <img src={logoSrc} width={354} height={354} alt="" />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', marginLeft: 56, flex: 1 }}>
              <div
                style={{
                  display: 'flex',
                  fontFamily: 'Inter',
                  fontSize: 24,
                  letterSpacing: 6,
                  textTransform: 'uppercase',
                  color: GOLD_LIGHT,
                }}
              >
                {eyebrow}
              </div>
              <div
                style={{
                  display: 'flex',
                  marginTop: 22,
                  fontFamily: 'Playfair',
                  fontSize: titleSize,
                  lineHeight: 1.1,
                  color: '#FFFFFF',
                }}
              >
                {title}
              </div>
              <div style={{ display: 'flex', width: 120, height: 3, background: GOLD, marginTop: 30 }} />
              <div
                style={{
                  display: 'flex',
                  marginTop: 26,
                  fontFamily: 'Inter',
                  fontSize: 28,
                  lineHeight: 1.4,
                  color: IVORY,
                }}
              >
                {subtitle ?? 'Luxury Lucknowi Chikankari'}
              </div>
              <div
                style={{
                  display: 'flex',
                  marginTop: 34,
                  fontFamily: 'Inter',
                  fontSize: 22,
                  letterSpacing: 4,
                  color: GOLD_LIGHT,
                }}
              >
                EIFACOUTURE.COM
              </div>
            </div>
          </div>
        </div>
      </div>
    ),
    {
      ...OG_SIZE,
      fonts: [
        { name: 'Playfair', data: playfair, weight: 600, style: 'normal' },
        { name: 'Inter', data: inter, weight: 500, style: 'normal' },
      ],
    }
  );
}
