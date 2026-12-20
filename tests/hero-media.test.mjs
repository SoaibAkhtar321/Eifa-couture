import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_HERO_POSTER, MAX_HERO_VIDEO_BYTES, isHeroVideoUrl, isHeroImageUrl, resolveHeroMedia, validateHeroVideoFile, findActiveHeroBanner } from '../src/lib/hero-media.ts';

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


test('admin hero entry selects the same active banner as storefront ordering', () => {
  const now = Date.parse('2026-12-21T00:00:00Z');
  const root = { is_active: true, starts_at: null, ends_at: null, sort_order: 2, created_at: '2026-12-01T00:00:00Z' };
  const newest = { ...root, id: 'current', created_at: '2026-12-10T00:00:00Z' };
  const candidates = [
    { ...root, id: 'older' },
    { ...root, id: 'inactive', is_active: false, sort_order: 0 },
    { ...root, id: 'scheduled', starts_at: '2026-12-22T00:00:00Z', sort_order: 0 },
    { ...root, id: 'expired', ends_at: '2026-12-20T00:00:00Z', sort_order: 0 },
    { ...root, id: 'lower-priority', sort_order: 3 },
    newest,
  ];
  assert.equal(findActiveHeroBanner(candidates, now)?.id, 'current');
  assert.equal(findActiveHeroBanner([...candidates, { ...root, id: 'priority', sort_order: 1 }], now)?.id, 'priority');
  assert.equal(findActiveHeroBanner(candidates.slice(1, 4), now), null);
  assert.equal(findActiveHeroBanner([], now), null);
});
