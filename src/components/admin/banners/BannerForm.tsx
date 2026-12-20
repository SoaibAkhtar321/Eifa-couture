'use client';

import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';

import { TextField, TextareaField, NumberField, ToggleField, DateTimeField, SelectField } from '@/components/admin/FormField';
import { bannerFormSchema, type BannerFormValues } from '@/lib/admin/validation';
import { createBanner, updateBanner, type BannerInput } from '@/lib/admin/banners-write';
import { uploadBannerImage, type BannerImageVariant } from '@/lib/admin/banners-storage';
import BannerPreview from './BannerPreview';
import type { DbBanner } from '@/types/database';
import { DEFAULT_HERO_POSTER } from '@/lib/hero-media';
import HeroMediaControls from './HeroMediaControls';
import { uploadHeroVideo } from '@/lib/admin/hero-video-storage';

interface BannerFormProps {
  banner?: DbBanner;
}

const destinations = [
  { value: '', label: 'Use the default page' },
  { value: '/shop?collection=new-arrivals', label: 'New arrivals' },
  { value: '/shop', label: 'All products' },
  { value: '/women', label: 'Women' },
  { value: '/men', label: 'Men' },
  { value: '/accessories', label: 'Accessories' },
  { value: '/about', label: 'About us' },
];

const emptyValues: BannerFormValues = {
  title: '',
  subtitle: '',
  hero_media_mode: 'slideshow',
  image_url: DEFAULT_HERO_POSTER,
  mobile_image_url: null,
  link_url: null,
  cta_label: null,
  video_url: null,
  secondary_cta_label: null,
  secondary_link_url: null,
  sort_order: 0,
  is_active: true,
  starts_at: '',
  ends_at: '',
};

/** ISO (as stored) → `datetime-local` input value, in the browser's local time zone. */
function isoToDatetimeLocal(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const offsetMs = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offsetMs).toISOString().slice(0, 16);
}

/** `datetime-local` input value → ISO, or null for an empty field. */
function datetimeLocalToIso(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export default function BannerForm({ banner }: BannerFormProps) {
  const router = useRouter();
  const isEditing = Boolean(banner);

  // A banner's `image_url` is NOT NULL, so the id is minted up front —
  // for a new banner this becomes the Storage folder *and* the row's
  // primary key once saved (see lib/admin/banners-storage.ts).
  const [bannerId] = useState(() => banner?.id ?? crypto.randomUUID());

  const [values, setValues] = useState<BannerFormValues>(
    banner
      ? {
          hero_media_mode: banner.hero_media_mode ?? 'slideshow',
          title: banner.title,
          subtitle: banner.subtitle,
          image_url: banner.image_url,
          mobile_image_url: banner.mobile_image_url,
          link_url: banner.link_url,
          cta_label: banner.cta_label,
          video_url: banner.video_url,
          secondary_cta_label: banner.secondary_cta_label,
          secondary_link_url: banner.secondary_link_url,
          sort_order: banner.sort_order,
          is_active: banner.is_active,
          starts_at: isoToDatetimeLocal(banner.starts_at),
          ends_at: isoToDatetimeLocal(banner.ends_at),
        }
      : emptyValues
  );

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [uploading, setUploading] = useState<BannerImageVariant | 'video' | null>(null);
  const desktopInputRef = useRef<HTMLInputElement>(null);
  const mobileInputRef = useRef<HTMLInputElement>(null);
  const [customDestination, setCustomDestination] = useState(
    Boolean(banner?.link_url && !destinations.some((item) => item.value === banner.link_url))
  );
  const [videoUploadError, setVideoUploadError] = useState<string | null>(null);

  function setField<K extends keyof BannerFormValues>(key: K, value: BannerFormValues[K]) {
    setValues((prev) => ({ ...prev, [key]: value }));
    setFieldErrors((prev) => ({ ...prev, [key]: '' }));
  }

  async function handleImageSelected(file: File | undefined, variant: BannerImageVariant) {
    if (!file) return;
    setUploading(variant);
    setFormError(null);

    try {
      const { url, error } = await uploadBannerImage(bannerId, file, variant);
      if (error || !url) {
        setFormError(error ?? 'Image upload failed.');
        return;
      }

      if (variant === 'desktop') {
        setField('image_url', url);
        setFieldErrors((prev) => ({ ...prev, image_url: '' }));
      } else {
        setField('mobile_image_url', url);
        setFieldErrors((prev) => ({ ...prev, mobile_image_url: '' }));
      }
    } catch {
      setFormError('Photo upload failed. Please try again.');
    } finally {
      setUploading(null);
    }
  }

  async function handleVideoSelected(file: File | undefined) {
    if (!file) return;
    setUploading('video');
    setVideoUploadError(null);
    try {
      const { url, error } = await uploadHeroVideo(bannerId, file);
      if (error || !url) {
        setVideoUploadError(error ?? 'Video upload failed.');
        return;
      }
      setValues((prev) => ({ ...prev, video_url: url, hero_media_mode: 'video' }));
      setFieldErrors((prev) => ({ ...prev, video_url: '' }));
    } catch {
      setVideoUploadError('Video upload failed. Please try again.');
    } finally {
      setUploading(null);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (isSaving || uploading !== null) return;
    setFormError(null);

    const result = bannerFormSchema.safeParse(values);
    if (!result.success) {
      const errors: Record<string, string> = {};
      result.error.issues.forEach((issue) => {
        errors[String(issue.path[0])] = issue.path[0] === 'video_url' ? 'Upload a valid MP4 or WebM video first.' : issue.message;
      });
      setFieldErrors(errors);
      setFormError('Please check the highlighted fields before saving.');
      if (errors.starts_at || errors.ends_at || errors.sort_order || errors.secondary_cta_label || errors.secondary_link_url) {
        const settings = document.getElementById('banner-schedule');
        if (settings instanceof HTMLDetailsElement) settings.open = true;
      }
      if (errors.image_url || errors.mobile_image_url) {
        const photos = document.getElementById('banner-optional-photos');
        if (photos instanceof HTMLDetailsElement) photos.open = true;
      }
      return;
    }
    setFieldErrors({});
    setIsSaving(true);

    const input: BannerInput = {
      hero_media_mode: result.data.hero_media_mode,
      title: result.data.title,
      subtitle: result.data.subtitle,
      image_url: result.data.image_url,
      mobile_image_url: result.data.mobile_image_url,
      link_url: result.data.link_url,
      cta_label: result.data.cta_label,
      video_url: result.data.video_url,
      secondary_cta_label: result.data.secondary_cta_label,
      secondary_link_url: result.data.secondary_link_url,
      sort_order: result.data.sort_order,
      is_active: result.data.is_active,
      starts_at: datetimeLocalToIso(result.data.starts_at),
      ends_at: datetimeLocalToIso(result.data.ends_at),
    };

    if (isEditing && banner) {
      const { data, error } = await updateBanner(banner.id, input);
      setIsSaving(false);
      if (error || !data) {
        setFormError(error ?? 'Failed to save banner.');
        return;
      }
    } else {
      const { data, error } = await createBanner({ ...input, id: bannerId });
      setIsSaving(false);
      if (error || !data) {
        setFormError(error ?? 'Failed to create banner.');
        return;
      }
    }

    router.push('/admin/banners');
    router.refresh();
  }

  const busy = isSaving || uploading !== null;
  const photoFields = (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-2">
        <p className="text-sm font-semibold text-ink">{values.hero_media_mode === 'video' ? 'Backup photo' : 'Main banner photo'}</p>
        {values.image_url && (
          <div className="relative aspect-[4/5] max-h-56 overflow-hidden rounded-lg border border-charcoal/15 bg-cream">
            <Image src={values.image_url} alt="Main banner photo" fill sizes="240px" className="object-contain" />
          </div>
        )}
        <button type="button" disabled={busy} onClick={() => desktopInputRef.current?.click()}
          className="min-h-11 w-full rounded-lg border border-maroon px-4 py-2 text-sm font-semibold text-maroon hover:bg-maroon/5 disabled:opacity-50">
          {uploading === 'desktop' ? 'Uploading photo…' : values.image_url && values.image_url !== DEFAULT_HERO_POSTER ? 'Replace photo' : 'Upload photo'}
        </button>
        <input ref={desktopInputRef} type="file" accept="image/jpeg,image/png,image/webp" disabled={busy}
          aria-label="Choose main banner photo" className="hidden"
          onChange={(e) => {
            void handleImageSelected(e.target.files?.[0], 'desktop');
            e.target.value = '';
          }} />
        <p className="text-xs text-ink-muted">JPG, PNG or WebP. Portrait photos work best.</p>
        {fieldErrors.image_url && <p role="alert" className="text-sm text-red-800">{fieldErrors.image_url}</p>}
      </div>
      <div className="space-y-2">
        <p className="text-sm font-semibold text-ink">Different photo for phones (optional)</p>
        {values.mobile_image_url ? (
          <div className="relative aspect-[4/5] max-h-56 overflow-hidden rounded-lg border border-charcoal/15 bg-cream">
            <Image src={values.mobile_image_url} alt="Mobile banner photo" fill sizes="240px" className="object-contain" />
          </div>
        ) : <p className="rounded-lg bg-cream p-3 text-sm text-ink-muted">Phones will use the main photo.</p>}
        <button type="button" disabled={busy} onClick={() => mobileInputRef.current?.click()}
          className="min-h-11 w-full rounded-lg border border-charcoal/30 px-4 py-2 text-sm font-semibold text-ink hover:bg-cream disabled:opacity-50">
          {uploading === 'mobile' ? 'Uploading photo…' : values.mobile_image_url ? 'Replace phone photo' : 'Upload phone photo'}
        </button>
        <input ref={mobileInputRef} type="file" accept="image/jpeg,image/png,image/webp" disabled={busy}
          aria-label="Choose mobile banner photo" className="hidden"
          onChange={(e) => {
            void handleImageSelected(e.target.files?.[0], 'mobile');
            e.target.value = '';
          }} />
        {values.mobile_image_url && <button type="button" disabled={busy}
          className="min-h-10 text-sm font-medium text-maroon underline underline-offset-4"
          onClick={() => { setField('mobile_image_url', null); setFieldErrors((prev) => ({ ...prev, mobile_image_url: '' })); }}>Use main photo instead</button>}
        {fieldErrors.mobile_image_url && <p role="alert" className="text-sm text-red-800">{fieldErrors.mobile_image_url}</p>}
      </div>
    </div>
  );

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(340px,0.85fr)]">
        <div className="min-w-0 space-y-5">
          <section id="hero-media" aria-labelledby="hero-media-title" className="scroll-mt-24 space-y-5 rounded-xl border border-charcoal/15 bg-ivory p-4 sm:p-6">
            <h2 id="hero-media-title" className="font-heading text-xl text-maroon">Homepage banner media</h2>
            <HeroMediaControls
              mode={values.hero_media_mode}
              videoUrl={values.video_url}
              disabled={busy}
              uploading={uploading === 'video'}
              uploadError={videoUploadError}
              videoUrlError={fieldErrors.video_url}
              onModeChange={(mode) => { setField('hero_media_mode', mode); setFieldErrors((prev) => ({ ...prev, video_url: '' })); }}
              onUpload={(file) => { void handleVideoSelected(file); }}
            />
            {(values.hero_media_mode === 'image' || (values.hero_media_mode === 'slideshow' && (fieldErrors.image_url || fieldErrors.mobile_image_url))) && photoFields}
            {values.hero_media_mode === 'video' && (
              <details id="banner-optional-photos" className="rounded-lg border border-charcoal/20 p-3">
                <summary className="cursor-pointer text-sm font-semibold text-ink">Optional backup photos</summary>
                <p className="my-3 text-sm text-ink-muted">The existing photos stay in place and appear if the video cannot play.</p>
                {photoFields}
              </details>
            )}
          </section>

          <section className="space-y-4 rounded-xl border border-charcoal/15 bg-ivory p-4 sm:p-6">
            <h2 className="font-heading text-xl text-maroon">Text and button</h2>
            <TextField label="Main headline" value={values.title} onChange={(e) => setField('title', e.target.value)}
              error={fieldErrors.title} placeholder="e.g. Discover our new collection" required />
            <TextareaField label="Text below the headline (optional)" value={values.subtitle}
              onChange={(e) => setField('subtitle', e.target.value)} error={fieldErrors.subtitle} rows={3}
              placeholder="A short introduction to the collection" />
            <TextField label="Button text" value={values.cta_label ?? ''} onChange={(e) => setField('cta_label', e.target.value || null)}
              error={fieldErrors.cta_label} placeholder="Shop New Arrivals" hint="Leave blank to keep the default button text." />
            <SelectField label="Where should the button go?"
              value={customDestination ? '__custom' : values.link_url ?? ''}
              options={[...destinations, { value: '__custom', label: 'Another page (custom link)' }]}
              onChange={(e) => {
                if (e.target.value === '__custom') { setCustomDestination(true); return; }
                setCustomDestination(false);
                setField('link_url', e.target.value || null);
              }} error={customDestination ? undefined : fieldErrors.link_url} />
            {customDestination && <TextField label="Custom page link" value={values.link_url ?? ''}
              onChange={(e) => setField('link_url', e.target.value || null)} error={fieldErrors.link_url}
              placeholder="/collections/summer" hint="Use a page address from your website." />}
          </section>

          <details id="banner-schedule" className="rounded-xl border border-charcoal/15 bg-ivory p-4 sm:p-6">
            <summary className="cursor-pointer font-semibold text-ink">Optional scheduling and banner order</summary>
            <div className="mt-4 space-y-4">
              <NumberField label="Display priority" value={values.sort_order} onChange={(e) => setField('sort_order', Number(e.target.value))}
                error={fieldErrors.sort_order} hint="Lower numbers appear first. Only the first eligible banner is shown." />
              <DateTimeField label="Show from" value={values.starts_at} onChange={(e) => setField('starts_at', e.target.value)}
                error={fieldErrors.starts_at} hint="Leave blank to start immediately." />
              <DateTimeField label="Show until" value={values.ends_at} onChange={(e) => setField('ends_at', e.target.value)}
                error={fieldErrors.ends_at} hint="Leave blank to keep showing it." />
              {(fieldErrors.secondary_cta_label || fieldErrors.secondary_link_url) && (
                <div className="space-y-3">
                  <p className="text-sm text-ink-muted">Correct these older saved button settings. The current homepage uses only the main button.</p>
                  <TextField label="Older secondary button label" value={values.secondary_cta_label ?? ''}
                    onChange={(e) => setField('secondary_cta_label', e.target.value || null)} error={fieldErrors.secondary_cta_label} />
                  <TextField label="Older secondary button link" value={values.secondary_link_url ?? ''}
                    onChange={(e) => setField('secondary_link_url', e.target.value || null)} error={fieldErrors.secondary_link_url} />
                </div>
              )}
            </div>
          </details>
        </div>

        <div className="min-w-0 space-y-5 xl:sticky xl:top-24 xl:self-start">
          <section className="space-y-3 rounded-xl border border-charcoal/15 bg-ivory p-4 sm:p-5">
            <h2 className="font-heading text-xl text-maroon">Preview banner</h2>
            <p className="text-sm text-ink-muted">Switch between desktop and phone previews before saving.</p>
            <BannerPreview mediaMode={values.hero_media_mode} videoUrl={values.video_url}
              title={values.title} subtitle={values.subtitle} imageUrl={values.image_url || null}
              mobileImageUrl={values.mobile_image_url} ctaLabel={values.cta_label} />
          </section>
          <section className="space-y-4 rounded-xl border border-charcoal/15 bg-ivory p-4 sm:p-5">
            <ToggleField label="Show on homepage" checked={values.is_active} onChange={(v) => setField('is_active', v)}
              hint="Turn off to keep it hidden. Schedule and priority still apply." disabled={busy} />
            {formError && <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">{formError}</div>}
            <button type="submit" disabled={busy}
              className="min-h-12 w-full rounded-lg bg-maroon px-5 py-3 text-sm font-semibold text-ivory hover:bg-maroon-dark disabled:opacity-50">
              {isSaving ? 'Saving…' : uploading ? 'Uploading…' : 'Save banner'}
            </button>
          </section>
        </div>
      </div>
    </form>
  );
}
