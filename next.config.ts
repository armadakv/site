import fs from 'fs';
import path from 'path';
import type { NextConfig } from 'next';

/** Unversioned docs URLs (/docs/quickstart) lead to the same page of the latest release. */
function unversionedDocsRedirects() {
  const file = path.join(process.cwd(), 'src/generated/docs-manifest.json');
  if (!fs.existsSync(file)) return [];
  const manifest = JSON.parse(fs.readFileSync(file, 'utf-8'));
  const latest: string = manifest.defaultVersion;
  const pages: { slug: string[] }[] = manifest.byVersion?.[latest]?.pages ?? [];
  const paths = new Set(
    pages
      .map((p) => (p.slug.at(-1) === 'index' ? p.slug.slice(0, -1) : p.slug).join('/'))
      .filter(Boolean),
  );
  return [...paths].map((p) => ({
    source: `/docs/${p}`,
    destination: `/docs/${latest}/${p}`,
    permanent: false,
  }));
}

const nextConfig: NextConfig = {
  reactStrictMode: true,
  typedRoutes: true,
  reactCompiler: true,
  experimental: {
    turbopackRustReactCompiler: true,
  },
  // Images from docs static assets served from /public
  images: {
    unoptimized: true,
  },
  async redirects() {
    return unversionedDocsRedirects();
  },
  async headers() {
    return [
      {
        source: '/docs-static/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
    ];
  },
};

export default nextConfig;
