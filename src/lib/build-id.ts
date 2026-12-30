/**
 * The build identifier this bundle was compiled from.
 *
 * The service worker holds the currently required build. A device whose running
 * bundle reports a different value than the worker requires is executing an
 * outdated build, which matters here because the previous release re-read the
 * whole database every 30 seconds and pushed the Supabase project over its
 * egress quota. Bumping this on release is what makes that impossible to
 * miss; the constant in public/sw.js must be updated to match.
 *
 * v2 (2026-10-08): the incremental sync shipped without the line-item tables —
 * sale_items and purchase_items have no timestamp column, so they were still
 * read in full on every 30 second poll, about 200MB a day per till. A device
 * left on the v1 bundle keeps burning that, so this release is forced onto
 * every till the same way v1 was.
 *
 * v3 (2026-10-16): product images moved to R2. A till still on the older bundle
 * holds Supabase URLs in IndexedDB and re-pushes them to the server on every
 * reconcile, undoing the migration; this release rewrites image URLs to R2
 * before they are displayed or pushed.
 */
export const BUILD_ID = '2026-10-16-r2-images-v3';