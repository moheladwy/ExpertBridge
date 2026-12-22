import type { Metadata } from "next";

type Open = {
  type?: string;
  title?: string;
  description?: string;
  url?: string | URL;
  siteName?: string;
};
const text = (v: unknown) => (typeof v === "string" && v ? v : null);

/**
 * Content metadata for a post or job document, split from the route metadata so it lives inside
 * the visibility gate (features/visibility ProvenDocument). React hoists these tags into <head> on
 * the server and in the browser; when a restored document is withheld they are not rendered, so
 * no cached title, description or Open Graph text outlives a revocation. The route keeps only
 * content-free metadata: its canonical URL and no title of its own.
 */
export function routeMetadata(meta: Metadata): Metadata {
  return { title: null, alternates: meta.alternates };
}

export function DocumentHead({ meta }: { meta: Metadata }) {
  const title = text(meta.title);
  const description = text(meta.description);
  const og = (meta.openGraph ?? {}) as Open;
  const tags: [string, string | null][] = [
    ["og:title", text(og.title)],
    ["og:description", text(og.description)],
    ["og:url", og.url ? String(og.url) : null],
    ["og:site_name", text(og.siteName)],
    ["og:type", text(og.type)],
  ];
  return (
    <>
      {title && <title>{title}</title>}
      {description && <meta name="description" content={description} />}
      {tags.map(([property, content]) =>
        content ? (
          <meta key={property} property={property} content={content} />
        ) : null,
      )}
    </>
  );
}
