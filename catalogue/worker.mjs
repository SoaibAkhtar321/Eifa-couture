// Independent public catalogue only. Does not import the Next.js commerce app.
import { catalogueOrigin } from './.generated/site-config.mjs';
import { createCatalogueWorker } from './handler.mjs';

export default createCatalogueWorker(catalogueOrigin);
