import fs from 'fs';
import path from 'path';
import type { Route } from 'next';

export interface DocPage {
  slug: string[];
  title: string;
  file: string;
  description?: string;
  subtitle?: string;
  section?: string;
  subsection?: string;
  order?: number;
}

export interface SectionMeta {
  label: string;
  order: number;
}

export interface VersionDocs {
  pages: DocPage[];
  sections: Record<string, SectionMeta>;
  subsections: Record<string, SectionMeta>;
}

export interface DocsManifest {
  versions: string[];
  defaultVersion: string;
  latestRelease?: LatestRelease | null;
  /**
   * Latest released versions of the client SDKs and the console (e.g. "v0.3.0"); each is null when
   * the build could not read it.
   */
  clients?: {
    go: string | null;
    java: string | null;
    python?: string | null;
    rust?: string | null;
    console?: string | null;
  } | null;
  byVersion: Record<string, VersionDocs>;
}

/** The newest release tag, summarised from its changelog entry by scripts/sync-docs.mjs. */
export interface LatestRelease {
  version: string;
  date: string | null;
  /** False between tagging and merging the release notes into the changelog. */
  notesPublished: boolean;
  /** The release's changelog entry, or its GitHub release while the notes are pending. */
  href: string;
  summary: string | null;
  highlights: string[];
}

/** An entry of the docs version switcher. */
export interface VersionOption {
  version: string;
  /** 'latest' for the newest release, 'unreleased' for the default branch. */
  badge?: 'latest' | 'unreleased';
  /** The current page in that version, or its closest existing parent page. */
  href: Route;
}

export interface SidebarSubsection {
  title: string;
  indexPage?: DocPage;
  pages: DocPage[];
}

export interface SidebarSection {
  title: string;
  indexPage?: DocPage;
  pages: DocPage[];
  subsections?: SidebarSubsection[];
}

let _manifest: DocsManifest | null = null;

export function getManifest(): DocsManifest {
  if (_manifest) return _manifest;
  const filePath = path.join(
    /*turbopackIgnore: true*/ process.cwd(),
    'src/generated/docs-manifest.json',
  );
  _manifest = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as DocsManifest;
  return _manifest;
}

export function getDocPage(
  version: string,
  slug: string[],
): { content: string; page: DocPage } | null {
  const manifest = getManifest();
  const versionDocs = manifest.byVersion[version];
  if (!versionDocs || !versionDocs.pages?.length) return null;

  const candidates = getSlugCandidates(slug);
  const page = versionDocs.pages.find((p) => candidates.includes(p.slug.join('/')));
  if (!page) return null;

  const filePath = path.join(/*turbopackIgnore: true*/ process.cwd(), page.file);
  if (!fs.existsSync(filePath)) return null;

  const content = fs.readFileSync(filePath, 'utf-8');
  return { content, page };
}

function getSlugCandidates(slug: string[]): string[] {
  const normalized = [...slug];
  const lastIndex = normalized.length - 1;
  normalized[lastIndex] = normalized[lastIndex].replace(/\.md$/, '');
  const exact = normalized.join('/');
  const candidates = [exact];

  if (normalized.at(-1) !== 'index') {
    candidates.push([...normalized, 'index'].join('/'));
  }

  return candidates;
}

/** Drop a trailing 'index' segment from a slug. */
function stripIndex(slug: string[]): string[] {
  return slug.at(-1) === 'index' ? slug.slice(0, -1) : slug;
}

/**
 * Where switching to `version` from the page `slug` leads: the same page if that
 * version has it, else its closest parent page that exists there, else the root of
 * that version's docs. Pages come and go between versions, so the same slug often
 * does not exist in another version.
 */
function versionHref(manifest: DocsManifest, version: string, slug: string[]): Route {
  const pages = manifest.byVersion[version]?.pages ?? [];
  const existing = new Set(pages.map((p) => stripIndex(p.slug).join('/')));
  const parts = stripIndex(slug);
  for (let n = parts.length; n > 0; n--) {
    const key = parts.slice(0, n).join('/');
    if (existing.has(key)) return `/docs/${version}/${key}` as Route;
  }
  return `/docs/${version}` as Route;
}

/** The version switcher entries for the page `slug`. */
export function getVersionOptions(slug: string[]): VersionOption[] {
  const manifest = getManifest();
  return manifest.versions.map((version) => ({
    version,
    badge:
      version === 'main'
        ? ('unreleased' as const)
        : version === manifest.defaultVersion
          ? ('latest' as const)
          : undefined,
    href: versionHref(manifest, version, slug),
  }));
}

/** A docs path in the latest released version, e.g. latestDocsHref('quickstart'). */
export function latestDocsHref(path = ''): Route {
  const { defaultVersion } = getManifest();
  return path ? (`/docs/${defaultVersion}/${path}` as Route) : (`/docs/${defaultVersion}` as Route);
}

/** Resolve section from frontmatter, falling back to slug-based heuristic for older docs. */
function resolveSection(page: DocPage): string {
  if (page.section) return page.section;
  const first = page.slug[0];
  if (first === 'user_guide') return 'user_guide';
  if (first === 'operations_guide') return 'operations_guide';
  if (first === 'proposals') return 'proposals';
  return 'overview';
}

export function getSidebarSections(version: string): SidebarSection[] {
  const manifest = getManifest();
  const versionDocs = manifest.byVersion[version];
  if (!versionDocs || !versionDocs.pages?.length) return [];

  const sectionRegistry = versionDocs.sections ?? {};
  const subsectionRegistry = versionDocs.subsections ?? {};

  // Group pages by section, then by subsection
  const bySection: Record<string, DocPage[]> = {};
  for (const page of versionDocs.pages) {
    const section = resolveSection(page);
    if (!bySection[section]) bySection[section] = [];
    bySection[section].push(page);
  }

  // Sort pages within each section by order, then alphabetically by title
  const sortPages = (pages: DocPage[]) =>
    [...pages].sort((a, b) => {
      const ao = a.order ?? 999;
      const bo = b.order ?? 999;
      if (ao !== bo) return ao - bo;
      return a.title.localeCompare(b.title);
    });

  // Determine section order: use registry order, fall back to alphabetical for unknowns
  const sectionKeys = Object.keys(bySection).sort((a, b) => {
    const ao = sectionRegistry[a]?.order ?? 999;
    const bo = sectionRegistry[b]?.order ?? 999;
    return ao - bo;
  });

  const result: SidebarSection[] = [];

  for (const sectionKey of sectionKeys) {
    const pages = bySection[sectionKey];
    if (!pages?.length) continue;

    const label = sectionRegistry[sectionKey]?.label ?? sectionKey;

    // Separate flat pages from subsection pages, and pull out the index page
    const allFlat: DocPage[] = [];
    const bySubsection: Record<string, DocPage[]> = {};

    for (const page of pages) {
      if (page.subsection) {
        if (!bySubsection[page.subsection]) bySubsection[page.subsection] = [];
        bySubsection[page.subsection].push(page);
      } else {
        allFlat.push(page);
      }
    }

    const sorted = sortPages(allFlat);
    const indexPage = sorted.find((p) => p.slug[p.slug.length - 1] === 'index');
    const flatPages = sorted.filter((p) => p.slug[p.slug.length - 1] !== 'index');

    // Sort subsections by their registry order
    const subsectionKeys = Object.keys(bySubsection).sort((a, b) => {
      const ao = subsectionRegistry[a]?.order ?? 999;
      const bo = subsectionRegistry[b]?.order ?? 999;
      return ao - bo;
    });

    const subsections: SidebarSubsection[] = subsectionKeys.map((key) => {
      const subSorted = sortPages(bySubsection[key]);
      const subIndex = subSorted.find((p) => p.slug[p.slug.length - 1] === 'index');
      const subPages = subSorted.filter((p) => p.slug[p.slug.length - 1] !== 'index');
      return {
        title: subsectionRegistry[key]?.label ?? key,
        indexPage: subIndex,
        pages: subPages,
      };
    });

    result.push({
      title: label,
      indexPage,
      pages: flatPages,
      subsections: subsections.length > 0 ? subsections : undefined,
    });
  }

  return result;
}

export function getAdjacentPages(
  version: string,
  slug: string[],
): { prev: DocPage | null; next: DocPage | null } {
  const manifest = getManifest();
  const versionDocs = manifest.byVersion[version];
  if (!versionDocs || !versionDocs.pages?.length) {
    return { prev: null, next: null };
  }

  const slugKey = slug.join('/');
  const pages = versionDocs.pages;
  const idx = pages.findIndex((p) => p.slug.join('/') === slugKey);
  if (idx === -1) return { prev: null, next: null };

  return {
    prev: idx > 0 ? pages[idx - 1] : null,
    next: idx < pages.length - 1 ? pages[idx + 1] : null,
  };
}
