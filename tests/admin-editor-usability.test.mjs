import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const control = read('src/components/admin/banners/HeroMediaControls.tsx');
const banner = read('src/components/admin/banners/BannerForm.tsx');
const product = read('src/components/admin/products/ProductForm.tsx');
const css = read('src/app/globals.css');

test('hero editor is file-first and displays only the relevant video picker', () => {
  assert.match(control, /mode === 'video' &&/);
  assert.match(control, /accept="video\/mp4,video\/webm"/);
  assert.match(control, /Upload video/);
  assert.doesNotMatch(control, /onVideoUrlChange|Supabase video URL|<TextField/);
  assert.match(banner, /video_url: url, hero_media_mode: 'video'/);
  assert.match(banner, /disabled=\{busy\}/);
  assert.match(banner, /Optional backup photos/);
  assert.match(banner, /<BannerPreview/);
});

test('product editor keeps visible product status and optional advanced settings', () => {
  assert.match(product, /label="Show product on website"/);
  assert.match(product, /<details ref=\{optionalRef\}/);
  assert.match(product, /<details ref=\{advancedRef\}/);
  assert.match(product, /photos.length < MIN_PRODUCT_IMAGES/);
  assert.match(product, /<ImageDropzone/);
});

function luminance(hex) {
  const rgb = hex.match(/\w{2}/g).map((pair) => parseInt(pair, 16) / 255)
    .map((c) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
}
function token(name) {
  const match = css.match(new RegExp('--color-' + name + ': #([0-9a-f]{6});', 'i'));
  assert.ok(match, name);
  return match[1];
}
function contrast(a, b) {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + 0.05) / (values[1] + 0.05);
}
test('normal text tokens meet 4.5:1 on core light surfaces; light text works on maroon', () => {
  for (const text of ['ink', 'ink-soft', 'ink-muted', 'gold-deep']) {
    for (const background of ['ivory', 'cream', 'beige', 'parchment']) {
      assert.ok(contrast(token(text), token(background)) >= 4.5, text + ' on ' + background);
    }
  }
  assert.ok(contrast(token('ivory'), token('maroon')) >= 4.5);
  assert.ok(contrast(token('espresso'), token('gold')) >= 4.5);
});

test('homepage uses a true portrait reel and native accessible playback', () => {
  const hero = read('src/components/home/HeroSection.tsx');
  const media = read('src/components/home/HeroMedia.tsx');
  assert.match(hero, /aspect-\[9\/16\]/);
  assert.match(hero, /<HeroVideo/);
  assert.match(media, /muted playsInline loop/);
  assert.match(media, /object-contain/);
  assert.match(media, /Pause hero video/);
  assert.match(media, /prefers-reduced-motion/);
  assert.doesNotMatch(hero, /bg-gradient|eifa-marquee|Karigar inset|Scroll cue/);
});

test('homepage and dedicated collection pages share a single banner layout', () => {
  const homepage = read('src/components/home/AudienceSection.tsx');
  const page = read('src/components/audience/AudiencePage.tsx');
  const panel = read('src/components/audience/AudienceBanner.tsx');
  assert.match(homepage, /<AudienceBanner content=\{content\}/);
  assert.match(page, /<AudienceBanner content=\{content\}/);
  assert.match(panel, /object-contain/);
  assert.doesNotMatch(panel, /hasProducts|bg-gradient/);
});

test('photo gallery preserves the full product and keyboard navigation', () => {
  const gallery = read('src/components/product/ProductImageGallery.tsx');
  assert.match(gallery, /max-h-\[54svh\]/);
  assert.match(gallery, /snap-mandatory/);
  assert.match(gallery, /object-contain/);
  assert.doesNotMatch(gallery, /object-cover/);
  assert.match(gallery, /aria-pressed=\{position === current\}/);
  assert.match(gallery, /event.key === 'Escape'/);
  assert.match(gallery, /event.key === 'Tab'/);
});
