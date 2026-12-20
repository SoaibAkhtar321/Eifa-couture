'use client';

import { useRef } from 'react';
import { isHeroVideoUrl, type HeroMediaMode } from '@/lib/hero-media';

const FORMATS: { mode: HeroMediaMode; label: string; description: string }[] = [
  { mode: 'slideshow', label: 'Original photos', description: 'Keep the original slideshow.' },
  { mode: 'image', label: 'Single photo', description: 'Upload your own banner photo.' },
  { mode: 'video', label: 'Video / reel', description: 'Use a vertical 9:16 video.' },
];

interface HeroMediaControlsProps {
  mode: HeroMediaMode;
  videoUrl: string | null;
  disabled: boolean;
  uploading: boolean;
  uploadError?: string | null;
  videoUrlError?: string;
  onModeChange: (mode: HeroMediaMode) => void;
  onUpload: (file: File | undefined) => void;
}

export default function HeroMediaControls({ mode, videoUrl, disabled, uploading, uploadError, videoUrlError, onModeChange, onUpload }: HeroMediaControlsProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const hasVideo = isHeroVideoUrl(videoUrl);

  return (
    <div className="space-y-4">
      <fieldset disabled={disabled} className="space-y-3">
        <legend className="text-sm font-semibold text-ink">What should visitors see first?</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {FORMATS.map((format) => (
            <label key={format.mode} className={`flex cursor-pointer gap-2 rounded-lg border p-3 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-maroon ${mode === format.mode ? 'border-maroon bg-maroon/5' : 'border-charcoal/25 hover:border-maroon/70'} ${disabled ? 'cursor-not-allowed opacity-70' : ''}`}>
              <input type="radio" name="hero_media_mode" value={format.mode} checked={mode === format.mode}
                onChange={() => onModeChange(format.mode)} className="mt-1 h-4 w-4 shrink-0 accent-maroon" />
              <span>
                <span className="block text-sm font-semibold text-ink">{format.label}</span>
                <span className="mt-1 block text-xs leading-relaxed text-ink-muted">{format.description}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {mode === 'video' && (
        <div className="space-y-3 rounded-lg border-2 border-dashed border-maroon/35 bg-white/70 p-5">
          <div>
            <h3 className="text-base font-semibold text-ink">Upload your video</h3>
            <p id="hero-video-upload-hint" className="mt-1 text-sm text-ink-muted">Choose a vertical 9:16 MP4 or WebM video, up to 20 MB. It will play automatically without sound when supported by the browser.</p>
          </div>
          <button type="button" onClick={() => fileRef.current?.click()} disabled={disabled}
            aria-describedby="hero-video-upload-hint"
            className="block min-h-12 w-full rounded-lg bg-maroon px-4 py-2 text-center text-sm font-semibold text-ivory hover:bg-maroon-dark disabled:opacity-50">
            {uploading ? 'Uploading video…' : hasVideo ? 'Replace video' : 'Upload video'}
          </button>
          <input ref={fileRef} type="file" accept="video/mp4,video/webm" className="hidden"
            aria-label="Choose video file" disabled={disabled}
            onChange={(event) => {
              onUpload(event.target.files?.[0]);
              if (fileRef.current) fileRef.current.value = '';
            }} />
          {(uploadError || videoUrlError) && <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800">{uploadError || videoUrlError}</p>}
          {hasVideo && <p aria-live="polite" className="text-sm font-medium text-green-800">Video ready. Check the preview, then save the banner.</p>}
        </div>
      )}
    </div>
  );
}
