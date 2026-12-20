'use client';

import { useRef } from 'react';
import { TextField } from '@/components/admin/FormField';
import type { HeroMediaMode } from '@/lib/hero-media';

const FORMATS: { mode: HeroMediaMode; label: string; description: string }[] = [
  { mode: 'slideshow', label: 'Current slideshow', description: 'Keep the original hero photographs.' },
  { mode: 'image', label: 'Custom image', description: 'Show your uploaded desktop/mobile photos.' },
  { mode: 'video', label: 'Reel / video', description: 'Portrait 9:16 video with image fallback.' },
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
  onVideoUrlChange: (url: string | null) => void;
}

export default function HeroMediaControls({ mode, videoUrl, disabled, uploading, uploadError, videoUrlError, onModeChange, onUpload, onVideoUrlChange }: HeroMediaControlsProps) {
  const fileRef = useRef<HTMLInputElement>(null);

  return (
    <div className="space-y-5">
      <fieldset disabled={disabled} className="space-y-3">
        <legend className="text-sm font-medium text-charcoal">Hero media format</legend>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {FORMATS.map((format) => (
            <label key={format.mode} className={`cursor-pointer rounded-lg border p-3 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-maroon ${mode === format.mode ? 'border-maroon bg-maroon/5' : 'border-charcoal/15 hover:border-maroon/50'} ${disabled ? 'cursor-not-allowed opacity-70' : ''}`}>
              <input type="radio" name="hero_media_mode" value={format.mode} checked={mode === format.mode}
                onChange={() => onModeChange(format.mode)} className="sr-only" />
              <span className="block text-sm font-semibold text-charcoal">{format.label}</span>
              <span className="mt-1 block text-xs leading-relaxed text-ink-muted">{format.description}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="space-y-3 rounded-lg border border-maroon/20 bg-white/60 p-4">
        <div>
          <h3 className="text-sm font-semibold text-charcoal">Upload reel or motion video</h3>
          <p id="hero-video-upload-hint" className="mt-1 text-xs text-ink-muted">9:16 portrait · MP4 or WebM · maximum 20 MB. A successful upload selects video mode; save to publish.</p>
        </div>
        <button type="button" onClick={() => fileRef.current?.click()} disabled={disabled}
          aria-describedby="hero-video-upload-hint"
          className="block min-h-11 w-full rounded-md bg-maroon px-4 py-2 text-center text-sm font-medium text-ivory transition hover:bg-maroon/90 disabled:opacity-50">
          {uploading ? 'Uploading video…' : videoUrl ? 'Replace video' : 'Upload video'}
        </button>
        <input ref={fileRef} type="file" accept="video/mp4,video/webm" className="hidden"
          aria-label="Select hero video" disabled={disabled}
          onChange={(event) => {
            onUpload(event.target.files?.[0]);
            if (fileRef.current) fileRef.current.value = '';
          }} />
        {uploadError && <p role="alert" className="rounded-md bg-red-50 p-3 text-xs text-red-700">{uploadError}</p>}
        {mode === 'video' && (
          <TextField
            label="Or use a public Supabase video URL"
            value={videoUrl ?? ''}
            onChange={(event) => onVideoUrlChange(event.target.value || null)}
            disabled={disabled}
            error={videoUrlError}
            hint="Direct public MP4/WebM file from this project's storage. Playback is muted."
          />
        )}
        {videoUrl && <p aria-live="polite" className="text-xs text-ink-soft">{mode === 'video' ? 'Video selected. Preview it below and save your changes.' : 'Video retained. Select Reel / video when you want to use it.'}</p>}
      </div>
    </div>
  );
}
