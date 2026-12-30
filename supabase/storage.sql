-- Product image storage for the POS (single source of truth for the storefront too).
-- Run in the Supabase SQL Editor (or via psql with the service role).

-- Public bucket for product photos (jpeg/png/webp/gif/avif, max 5 MB).
INSERT INTO storage.buckets (id, name, public, allowed_mime_types, file_size_limit, avif_autodetection)
VALUES (
  'product-images',
  'product-images',
  true,
  ARRAY['image/jpeg','image/png','image/webp','image/gif','image/avif'],
  5242880,
  true
)
ON CONFLICT (id) DO UPDATE SET public = true;

-- Allow the anon key (used by the POS client) to read/upload/manage product photos.
CREATE POLICY "product-images public read"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'product-images');

CREATE POLICY "product-images anon insert"
  ON storage.objects FOR INSERT
  TO anon, authenticated
  WITH CHECK (bucket_id = 'product-images');

CREATE POLICY "product-images anon update"
  ON storage.objects FOR UPDATE
  TO anon, authenticated
  USING (bucket_id = 'product-images');

CREATE POLICY "product-images anon delete"
  ON storage.objects FOR DELETE
  TO anon, authenticated
  USING (bucket_id = 'product-images');