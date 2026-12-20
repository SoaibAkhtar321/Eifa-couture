# Eifa Couture — independent public catalogue

This is a separate, deployable read-only catalogue using Cloudflare Workers Static Assets. It is not a replacement for the live Next.js e-commerce application. It shares only the existing public brand imagery, fonts, and public catalogue URL structure. It has no shopping cart, checkout, order functions, customer accounts, admin functions, payment APIs, database credentials, or integration with merchant services.

## Build data and domain

Use a separate public catalogue hostname; the existing live Eifa Couture domain is explicitly rejected. This prevents accidental replacement of the complete e-commerce website. The catalogue does not change DNS or other hosting settings.

Provide a **public, manually curated JSON catalogue snapshot** with approved real product/collection descriptions, photos and optional display prices. There are no example products in production. The build fails if data is missing, empty or malformed.

```json
{
  "products": [
    {
      "slug": "actual-public-product-slug",
      "name": "Actual product name",
      "audience": "women",
      "description": "Approved public description",
      "images": ["/images/categories/sarees.png"],
      "price": 1200
    }
  ],
  "collections": [
    {
      "slug": "actual-collection-slug",
      "name": "Actual collection name",
      "description": "Approved public collection description",
      "products": ["actual-public-product-slug"]
    }
  ]
}
```

This JSON illustrates the schema only; replace all illustrative values before building. Products have a unique lowercase URL slug, a nonempty name and description, a women's/men's/accessories audience, and at least one reviewed public HTTPS or bundled local image. `price` (INR, display only) is optional. Do not put credentials or personal customer data into the snapshot.

Run in a clean Node.js checkout with existing dependencies installed:

```sh
node --test catalogue/catalogue.test.mjs
node catalogue/build.mjs --data path/to/public-catalogue.json --origin https://YOUR-INDEPENDENT-CATALOGUE-HOST
```

For local review only:

```sh
npx --no-install wrangler dev --config wrangler.catalogue.jsonc --local --ip 127.0.0.1 --port 8788
```

The build creates ignored static files and a generated origin module in `catalogue/.generated/`. The local runtime adds noindex/no-store. No deployment, DNS change or production secrets are included. The package can be reviewed and operated as an independent public catalogue and not as a merchant-enabled site.

## SEO and security

- Server-rendered static HTML and per-page canonical URLs, sitemap, robots, Open Graph and Product JSON-LD without transactional offers.
- Genuine 404 status and noindex for missing pages; no route for checkout, account, API or admin.
- Explicit hostname matching, GET/HEAD-only asset delivery, strict CSP, no scripts or forms, no backend requests.
- Existing brand visuals and local font files; responsive CSS without JS. Product images supplied by the snapshot are not fetched or optimized remotely.
- Source Next.js commerce app, existing Vercel site, order routes, and live domain remain untouched.

This is intentionally a static standalone catalogue that requires regeneration for content updates. Actual public catalogue records and the independent hostname must be supplied and reviewed before publishing. It is not a production certification of the existing Next.js commerce application.

## Verification

- Node unit tests: 8 passed (validation, escaping, SEO, pagination, strict request policy, hostname isolation, true 404, HEAD).
- Targeted ESLint: passed.
- Local test build with temporary fictitious data: 11 public pages generated. Fixture is not included in this delivery.
- Wrangler offline bundle: 2.45 KiB uncompressed, 1.29 KiB gzip; 48 static assets in the fixture build.
- Local Wrangler runtime: 11 public page/asset GET requests returned 200; unknown product, checkout, admin and merchant API routes returned 404; HEAD of shop returned 200 with restrictive security and no-index headers. The restricted executor required a local-only loopback interface-enumeration shim, not included here.
- GitHub denied remote write access with HTTP 403; the patch can be applied without changing the existing commerce application.

No real public data snapshot or independent hostname was provided or verified, so publishing remains pending those inputs. The existing live site is unchanged.
