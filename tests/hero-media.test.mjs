import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_HERO_POSTER, MAX_HERO_VIDEO_BYTES, isHeroVideoUrl, isHeroImageUrl, resolveHeroMedia, validateHeroVideoFile } from '../src/lib/hero-media.ts';

const publicVideo = 'https://uipdsrgzqvwezkghxdih.supabase.co/storage/v1/object/public/hero-videos/banner/reel.mp4';
const desktop = '/images/hero/hero-2.png';
const mobile = '/images/hero/hero-1.png';

test('existing and absent banners retain the original slideshow', () => {
  for (const source of [undefined, null, { image_url: desktop, video_url: publicVideo }, { hero_media_mode: 'slideshow', video_url: publicVideo }]) {
    assert.deepEqual(resolveHeroMedia(source), { mode: 'slideshow', image: DEFAULT_HERO_POSTER, mobileImage: DEFAULT_HERO_POSTER, video: null });
  }
});

test('image mode supports separate mobile image and fallback', () => {
  assert.deepEqual(resolveHeroMedia({ hero_media_mode: 'image', image_url: desktop, mobile_image_url: mobile }), { mode: 'image', image: desktop, mobileImage: mobile, video: null });
  assert.equal(resolveHeroMedia({ hero_media_mode: 'image', image_url: desktop }).mobileImage, desktop);
  assert.equal(resolveHeroMedia({ hero_media_mode: 'image', image_url: 'https://unapproved.example/a.png' }).image, DEFAULT_HERO_POSTER);
});

test('video mode requires a direct approved public HTTPS video', () => {
  assert.deepEqual(resolveHeroMedia({ hero_media_mode: 'video', video_url: publicVideo, image_url: desktop }), { mode: 'video', image: desktop, mobileImage: desktop, video: publicVideo });
  for (const url of [null, 'http://example.org/a.mp4', 'https://example.org/a.mp4', 'https://uipdsrgzqvwezkghxdih.supabase.co/storage/v1/object/sign/hero-videos/file.mp4', 'javascript:alert(1)', publicVideo.replace('reel.mp4', 'reel.html')]) {
    assert.equal(isHeroVideoUrl(url), false);
    assert.equal(resolveHeroMedia({ hero_media_mode: 'video', video_url: url }).mode, 'image');
  }
  assert.ok(isHeroVideoUrl(publicVideo.replace('.mp4', '.webm')));
  assert.ok(isHeroImageUrl(desktop));
  assert.ok(!isHeroImageUrl('//unknown.example/bad.png'));
});

test('upload rejects empty, oversized and unsupported files', () => {
  assert.equal(validateHeroVideoFile({ type: 'video/mp4', size: MAX_HERO_VIDEO_BYTES }), null);
  assert.equal(validateHeroVideoFile({ type: 'video/webm', size: 1 }), null);
  assert.ok(validateHeroVideoFile({ type: 'video/mp4', size: MAX_HERO_VIDEO_BYTES + 1 }));
  assert.ok(validateHeroVideoFile({ type: 'video/mp4', size: 0 }));
  assert.ok(validateHeroVideoFile({ type: 'text/html', size: 100 }));
});
