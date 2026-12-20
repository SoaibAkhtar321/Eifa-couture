import Link from 'next/link';
import CategoryImage from '@/components/ui/CategoryImage';
import type { AudienceContent } from '@/lib/audience-content';

interface AudienceBannerProps {
  content: AudienceContent;
  headingId: string;
  headingLevel?: 'h1' | 'h2';
  priority?: boolean;
}

/** Shared collection panel. Identical frame dimensions independent of product count or audience. */
export default function AudienceBanner({ content, headingId, headingLevel: Heading = 'h2', priority = false }: AudienceBannerProps) {
  return (
    <div className="grid overflow-hidden rounded-xl border border-gold-deep/25 bg-cream md:grid-cols-2">
      <div className="relative aspect-[5/4] min-w-0 overflow-hidden bg-beige md:aspect-auto md:min-h-[340px] lg:min-h-[380px]">
        <CategoryImage src={content.image} name={content.imageAlt} priority={priority}
          sizes="(max-width: 767px) 100vw, 50vw"
          className="object-contain" />
      </div>
      <div className="flex min-w-0 flex-col items-start justify-center gap-3 border-t border-gold-deep/20 bg-espresso p-5 text-ivory sm:p-7 md:border-t-0 md:p-8 lg:p-12">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-gold-light">{content.eyebrow}</p>
        <Heading id={headingId} className="break-words font-heading text-3xl leading-tight text-ivory md:text-4xl lg:text-5xl">{content.title}</Heading>
        <p className="max-w-md text-sm leading-relaxed text-ivory sm:text-base">{Heading === 'h1' ? content.intro : content.tagline}</p>
        {Heading === 'h2' && (
          <Link href={content.path} className="mt-2 inline-flex min-h-11 items-center gap-2 rounded-md bg-gold px-5 py-2.5 text-sm font-semibold text-espresso hover:bg-gold-light">
            {content.cta}<span aria-hidden="true">→</span>
          </Link>
        )}
      </div>
    </div>
  );
}
