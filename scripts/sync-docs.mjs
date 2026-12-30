#!/usr/bin/env node
/**
 * sync-docs.mjs
 *
 * Syncs versioned docs from the armada repository into:
 *   src/generated/docs/<version>/   — processed markdown (image paths rewritten)
 *   src/generated/docs-manifest.json — version + page index
 *   public/docs-static/<version>/   — static assets (images, etc.)
 *
 * Local dev:   reads from ../armada (sibling checkout), or from ARMADA_REPO_PATH if set
 * CI/Netlify:  clones https://github.com/armadakv/armada.git into a temp dir
 *
 * Release notes are merged into docs/changelog.md on the default branch only after
 * the release is tagged, so a tag's own changelog never contains its own notes.
 * Every version's changelog page is therefore built from the default branch's
 * changelog, cut off at that version. The latest release's summary is written to
 * the manifest for the home page.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SITE_ROOT = path.resolve(__dirname, '..');
const ARMADA_LOCAL = process.env.ARMADA_REPO_PATH
  ? path.resolve(process.env.ARMADA_REPO_PATH)
  : path.resolve(SITE_ROOT, '..', 'armada');
const ARMADA_REMOTE = 'https://github.com/armadakv/armada.git';
const GITHUB_URL = 'https://github.com/armadakv/armada';
// Released versions only: pre-release tags (v1.0.0-rc.1) get no docs version.
const SEMVER_RE = /^v\d+\.\d+\.\d+$/;
const DEFAULT_BRANCH_REFS = [
  'main',
  'master',
  'origin/main',
  'origin/master',
  'v2',
  'origin/v2',
  'HEAD',
];
const CHANGELOG_FILE = 'docs/changelog.md';
const CLIENT_REMOTE = process.env.CLIENT_REPO_URL ?? 'https://github.com/armadakv/client.git';
const CONSOLE_REMOTE = process.env.CONSOLE_REPO_URL ?? 'https://github.com/armadakv/console.git';
// A generated release entry heading: "## v0.5.1 - 2026-12-04".
const RELEASE_HEADING_RE = /^## (v\d+\.\d+\.\d+)[ \t]+-[ \t]+(\d{4}-\d{2}-\d{2})[ \t]*$/;

function run(cmd, opts = {}) {
  return execSync(cmd, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...opts }).trim();
}

function runBinary(cmd) {
  return execSync(cmd, { stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 50 * 1024 * 1024 });
}

/** Returns the path to a usable armada git repo, plus a cleanup function. */
function getRepoPath() {
  if (fs.existsSync(path.join(ARMADA_LOCAL, '.git'))) {
    console.log('Using local armada repo:', ARMADA_LOCAL);
    return { repoPath: ARMADA_LOCAL, cleanup: () => {} };
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'armada-docs-'));
  console.log('Cloning armada repo (shallow) to:', tempDir);
  // Partial clone without checkout for speed on CI while remaining compatible
  // with Git safe.bareRepository defaults in hosted environments.
  run(`git clone --filter=blob:none --no-checkout ${ARMADA_REMOTE} ${tempDir}`);
  // Fetch all semver tags
  run(`git -C ${tempDir} fetch --tags`);
  return {
    repoPath: tempDir,
    cleanup: () => fs.rmSync(tempDir, { recursive: true, force: true }),
  };
}

/** Compare two vX.Y.Z versions; negative when a is older than b. */
function compareVersions(a, b) {
  const pa = a.replace(/^v/, '').split('.').map(Number);
  const pb = b.replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** List all release tags, newest first, preceded by 'main'. */
function getVersions(repoPath) {
  let raw = '';
  try {
    raw = run(`git -C ${repoPath} tag`);
  } catch {
    // no tags is fine
  }
  const tags = raw
    .split('\n')
    .map((t) => t.trim())
    .filter((t) => SEMVER_RE.test(t))
    .sort((a, b) => compareVersions(b, a));
  return ['main', ...tags];
}

/** List all files inside docs/ at the given git ref. */
function listDocsFiles(repoPath, ref) {
  try {
    const out = run(`git -C ${repoPath} ls-tree -r --name-only "${ref}" -- docs/`);
    return out.split('\n').filter((f) => f.length > 0);
  } catch {
    return [];
  }
}

/** Read a text file from git at the given ref. Returns null on error. */
function readTextAtRef(repoPath, ref, filePath) {
  try {
    return run(`git -C ${repoPath} show "${ref}:${filePath}"`, { maxBuffer: 10 * 1024 * 1024 });
  } catch {
    return null;
  }
}

/** Read a binary file from git at the given ref. Returns null on error. */
function readBinaryAtRef(repoPath, ref, filePath) {
  try {
    return runBinary(`git -C ${repoPath} show "${ref}:${filePath}"`);
  } catch {
    return null;
  }
}

/**
 * Parse YAML front-matter from markdown content.
 * Returns { data, content } where content is UNCHANGED (frontmatter is not stripped).
 * Handles simple scalar values (string/number) and simple key names; nested objects are ignored.
 */
function parseFrontmatter(content) {
  const openMatch = content.match(/^---[ \t]*(?:\r?\n)/);
  if (!openMatch) {
    return { data: {}, content };
  }
  const afterOpen = openMatch[0].length;
  const rest = content.slice(afterOpen);
  const closeMatch = rest.match(/^---[ \t]*$/m);
  if (!closeMatch) return { data: {}, content };

  const yaml = rest.slice(0, closeMatch.index);
  const data = {};
  for (const line of yaml.split('\n')) {
    const m = line.match(/^([\w-]+):\s*(.*)$/);
    if (m) {
      const raw = (m[2] ?? '').trim();
      // Strip matching surrounding quotes (" or ') for simple scalar values only.
      const quoted = raw.match(/^(['"])(.*)\1$/);
      data[m[1]] = quoted ? quoted[2] : raw;
    }
  }
  return { data, content };
}

/** Strip YAML front-matter from markdown content, returning only the body. */
function stripFrontmatter(content) {
  const openMatch = content.match(/^---[ \t]*(?:\r?\n)/);
  if (!openMatch) return content;
  const rest = content.slice(openMatch[0].length);
  const closeMatch = rest.match(/^---[ \t]*$/m);
  if (!closeMatch) return content;
  return rest.slice(closeMatch.index + closeMatch[0].length).replace(/^\r?\n/, '');
}

/** Extract the first H1 heading from markdown content. */
function extractTitle(content) {
  const m = content.match(/^#\s+(.+)$/m);
  return m ? m[1].trim() : null;
}

/** Convert a docs-relative file path to a slug array (without .md). */
function fileToSlug(relPath) {
  return relPath.replace(/\.md$/, '').split('/');
}

/** Heading anchor, computed exactly as slugifyHeading in src/components/DocsContent.tsx. */
function headingAnchor(text) {
  return text
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .trim();
}

/**
 * Split a changelog into the text before the first release (front matter, title,
 * intro), the leading run of generated "## vX.Y.Z - YYYY-MM-DD" entries (newest
 * first), and the tail from the first other "## " heading on ("Earlier releases",
 * the Regatta history, whose undated version headings are not Armada releases).
 */
function parseChangelog(content) {
  const headings = [...content.matchAll(/^## .*$/gm)];
  const releases = [];
  let tailStart = content.length;
  for (const [i, h] of headings.entries()) {
    const m = h[0].match(RELEASE_HEADING_RE);
    if (!m) {
      tailStart = h.index;
      break;
    }
    const end = i + 1 < headings.length ? headings[i + 1].index : content.length;
    releases.push({
      version: m[1],
      date: m[2],
      heading: h[0].slice(3).trim(),
      text: content.slice(h.index, end),
    });
  }
  const firstStart = headings.length > 0 ? headings[0].index : content.length;
  return {
    preamble: content.slice(0, firstStart),
    releases,
    tail: content.slice(releases.length > 0 ? tailStart : firstStart),
  };
}

/** Entry shown for a tagged release whose notes are not merged into the changelog yet. */
function pendingEntry(version, previous) {
  const compare = previous
    ? ` and the [changes since ${previous}](${GITHUB_URL}/compare/${previous}...${version})`
    : '';
  return (
    `## ${version}\n\n` +
    `The release notes for ${version} are not in the documentation yet. Until they are, see ` +
    `the [${version} release on GitHub](${GITHUB_URL}/releases/tag/${version})${compare}.\n\n`
  );
}

/**
 * The changelog page for `version`: the default branch's changelog without the
 * releases newer than `version`. Tags newer than every entry (tagged, notes not
 * merged yet) get a pending entry each. `main` shows every release.
 */
function changelogFor(version, changelog, tags) {
  const upTo = version === 'main' ? tags[0] : version;
  const entries =
    version === 'main'
      ? changelog.releases
      : changelog.releases.filter((r) => compareVersions(r.version, version) <= 0);
  const newest = changelog.releases[0]?.version;
  const pending = upTo
    ? tags
        .filter((t) => compareVersions(t, upTo) <= 0 && (!newest || compareVersions(t, newest) > 0))
        .map((t) => pendingEntry(t, tags[tags.indexOf(t) + 1]))
        .join('')
    : '';
  return changelog.preamble + pending + entries.map((r) => r.text).join('') + changelog.tail;
}

/** Plain text of an inline markdown fragment: links, emphasis and code marks removed. */
function plainText(markdown) {
  return markdown
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Body of a "### <title>" subsection of a release entry, or ''. */
function subsection(entryText, title) {
  const lines = entryText.split('\n');
  const start = lines.findIndex((l) => l.trim().toLowerCase() === `### ${title}`.toLowerCase());
  if (start === -1) return '';
  const end = lines.findIndex((l, i) => i > start && /^#{2,3} /.test(l));
  return lines.slice(start + 1, end === -1 ? undefined : end).join('\n');
}

/** Home page summary of the latest release, from its changelog entry if merged. */
function latestReleaseSummary(version, date, changelog) {
  const entry = changelog.releases.find((r) => r.version === version);
  if (!entry) {
    return {
      version,
      date,
      notesPublished: false,
      href: `${GITHUB_URL}/releases/tag/${version}`,
      summary: null,
      highlights: [],
    };
  }
  const about =
    subsection(entry.text, 'About this release')
      .trim()
      .split(/\n\s*\n/)[0] ?? '';
  const highlights = [...subsection(entry.text, 'Highlights').matchAll(/^[-*] \*\*(.+?)\*\*/gm)]
    .map((m) => plainText(m[1]).replace(/\.$/, ''))
    .slice(0, 4);
  return {
    version,
    date: entry.date ?? date,
    notesPublished: true,
    href: `/docs/${version}/changelog#${headingAnchor(entry.heading)}`,
    summary: about ? plainText(about) : null,
    highlights,
  };
}

const RELEASE_TAG_RE = /^v(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/**
 * Compare two release tags by semver precedence, pre-releases included: a release sorts after its
 * pre-releases, and pre-release identifiers compare numerically when both are numbers (rc.10 > rc.9).
 */
function compareReleaseTags(a, b) {
  const [, ...pa] = a.match(RELEASE_TAG_RE);
  const [, ...pb] = b.match(RELEASE_TAG_RE);
  for (let i = 0; i < 3; i++) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d !== 0) return d;
  }
  if (!pa[3] || !pb[3]) return (pa[3] ? -1 : 0) - (pb[3] ? -1 : 0);
  const ia = pa[3].split('.');
  const ib = pb[3].split('.');
  for (let i = 0; i < Math.max(ia.length, ib.length); i++) {
    if (ia[i] === undefined) return -1;
    if (ib[i] === undefined) return 1;
    const na = /^\d+$/.test(ia[i]);
    const nb = /^\d+$/.test(ib[i]);
    const d =
      na && nb
        ? Number(ia[i]) - Number(ib[i])
        : na !== nb
          ? na
            ? -1
            : 1
          : ia[i].localeCompare(ib[i]);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * Release tags of a repository (`git ls-remote`, no clone), or null when they cannot be read, so
 * the ecosystem page falls back to unversioned entries instead of failing the build.
 */
function remoteTags(remote, name) {
  try {
    return run(`git ls-remote --tags ${remote}`)
      .split('\n')
      .map((line) => (line.split('\t')[1] ?? '').replace(/^refs\/tags\//, ''))
      .filter((tag) => tag && !tag.endsWith('^{}'));
  } catch (err) {
    console.warn(
      `Could not list ${name} tags (${err.message.split('\n')[0]}); ${name} version left out`,
    );
    return null;
  }
}

/**
 * Latest release tag with the given prefix, e.g. "go/" for "go/v0.3.0" -> "v0.3.0". Stable releases
 * win; pre-releases count only when there is no stable release yet.
 */
function latestTag(tags, prefix = '') {
  const candidates = (tags ?? [])
    .filter((tag) => tag.startsWith(prefix) && RELEASE_TAG_RE.test(tag.slice(prefix.length)))
    .map((tag) => tag.slice(prefix.length));
  const stable = candidates.filter((tag) => !tag.includes('-'));
  const pool = stable.length > 0 ? stable : candidates;
  return pool.sort((a, b) => compareReleaseTags(b, a))[0] ?? null;
}

/**
 * Latest released versions for the ecosystem page: the client SDKs from the client monorepo's tags
 * (`vX.Y.Z` releases the Java artifacts, `go/vX.Y.Z` the Go module, both from the same commit) and
 * the console from its tags.
 */
function ecosystemVersions() {
  const clientTags = remoteTags(CLIENT_REMOTE, 'client');
  const consoleTags = remoteTags(CONSOLE_REMOTE, 'console');
  // The repo-wide vX.Y.Z tag publishes the Java artifacts, the Python package and the Rust crate.
  const release = latestTag(clientTags);
  return {
    java: release,
    python: release,
    rust: release,
    go: latestTag(clientTags, 'go/'),
    console: latestTag(consoleTags),
  };
}

/** Creation date (YYYY-MM-DD) of a tag's commit, or null. */
function tagDate(repoPath, tag) {
  try {
    return run(`git -C ${repoPath} log -1 --format=%cs "refs/tags/${tag}"`) || null;
  } catch {
    return null;
  }
}

/**
 * Rewrite image references and relative markdown links in a doc's content.
 *
 * @param {string} content    - Raw markdown text
 * @param {string} relPath    - Path relative to docs/ root, e.g. "user_guide/index.md"
 * @param {string} version    - Version string, e.g. "v0.10.0" or "main"
 */
function rewriteContent(content, relPath, version) {
  const fileDir = path.posix.dirname(relPath); // e.g. "user_guide" or "."

  // --- Rewrite static asset references (images) ---
  // Handles: static/foo.png  ./static/foo.png  ../static/foo.png  ../../static/foo.png
  content = content.replace(
    /!\[([^\]]*)\]\(((?:\.\.\/)*(?:\.\/)?static\/([^)"'\s]+))((?:\s+"[^"]*")?)\)/g,
    (_match, alt, _href, imgFile, title) => {
      return `![${alt}](/docs-static/${version}/${imgFile}${title})`;
    },
  );

  // --- Rewrite relative markdown/page links ---
  content = content.replace(/\[([^\]]*)\]\(([^)]+)\)/g, (match, text, href) => {
    // Leave absolute URLs, anchors, mailto, and already-absolute paths alone
    if (/^(https?:|mailto:|#|\/)/.test(href)) return match;

    const hashIdx = href.indexOf('#');
    const hrefPath = hashIdx >= 0 ? href.slice(0, hashIdx) : href;
    const anchor = hashIdx >= 0 ? href.slice(hashIdx) : '';

    if (!hrefPath) return match; // anchor-only link

    // Leave links to image/binary files alone (already handled by img regex above)
    if (/\.(png|jpg|jpeg|gif|svg|webp|ico|pdf)$/i.test(hrefPath)) return match;

    // Resolve the href relative to the current file's directory within docs/
    let resolved;
    if (fileDir === '.') {
      resolved = hrefPath;
    } else {
      resolved = path.posix.normalize(path.posix.join(fileDir, hrefPath));
    }

    // If it resolves outside docs/ root, leave it unchanged
    if (resolved.startsWith('..')) return match;

    // Normalize markdown-style targets to site routes, e.g. "page.md/",
    // "page.md/#anchor", and "dir/".
    resolved = resolved.replace(/\.md(?=\/|$)|\/$/g, '');

    return `[${text}](/docs/${version}/${resolved}${anchor})`;
  });

  return content;
}

async function main() {
  const { repoPath, cleanup } = getRepoPath();

  try {
    const versions = getVersions(repoPath);
    const tags = versions.filter((v) => v !== 'main');
    console.log('Versions found:', versions.join(', '));

    // The default branch's changelog is the only one holding every release's notes.
    const defaultRef = DEFAULT_BRANCH_REFS.find((ref) => listDocsFiles(repoPath, ref).length > 0);
    const changelogText = defaultRef ? readTextAtRef(repoPath, defaultRef, CHANGELOG_FILE) : null;
    const changelog = changelogText ? parseChangelog(changelogText) : null;
    if (changelog) {
      console.log(
        `Changelog from ${defaultRef}: ${changelog.releases.map((r) => r.version).join(', ') || 'no releases'}`,
      );
    } else {
      console.warn('No changelog on the default branch; each version keeps its own');
    }

    const manifest = {
      versions,
      defaultVersion: 'main', // resolved below after processing
      latestRelease: null,
      byVersion: {},
    };

    for (const version of versions) {
      const refs = version === 'main' ? DEFAULT_BRANCH_REFS : [version, `refs/tags/${version}`];

      let allFiles = [];
      let usedRef = null;
      for (const ref of refs) {
        allFiles = listDocsFiles(repoPath, ref);
        if (allFiles.length > 0) {
          usedRef = ref;
          break;
        }
      }

      if (allFiles.length === 0) {
        console.warn(`No docs files found for ${version}, skipping`);
        continue;
      }

      const mdFiles = allFiles.filter((f) => f.endsWith('.md'));
      if (changelog && !mdFiles.includes(CHANGELOG_FILE)) mdFiles.push(CHANGELOG_FILE);
      const staticFiles = allFiles.filter((f) => f.startsWith('docs/static/'));

      console.log(
        `Processing ${version} (ref: ${usedRef}): ${mdFiles.length} md files, ${staticFiles.length} static files`,
      );

      const pages = [];
      /** @type {Record<string, { label: string, order: number }>} */
      const sections = {};
      /** @type {Record<string, { label: string, order: number }>} */
      const subsections = {};

      // Process and write markdown files
      for (const fullPath of mdFiles) {
        const relPath = fullPath.slice('docs/'.length); // e.g. "quickstart.md"
        const content =
          fullPath === CHANGELOG_FILE && changelog
            ? changelogFor(version, changelog, tags)
            : readTextAtRef(repoPath, usedRef, fullPath);
        if (content === null) {
          console.warn(`  Could not read ${fullPath}, skipping`);
          continue;
        }

        const { data: fm } = parseFrontmatter(content);
        const body = stripFrontmatter(content);
        const rewritten = rewriteContent(body, relPath, version);
        const title =
          fm.title || fm.sidebar_label || extractTitle(content) || relPath.replace(/\.md$/, '');
        const slug = fileToSlug(relPath);

        const outPath = path.join(SITE_ROOT, 'src', 'generated', 'docs', version, relPath);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, rewritten, 'utf8');

        /** @type {{ slug: string[], title: string, file: string, description?: string, subtitle?: string, section?: string, subsection?: string, order?: number }} */
        const pageEntry = {
          slug,
          title,
          file: path.posix.join('src', 'generated', 'docs', version, relPath),
        };
        if (fm.description) pageEntry.description = fm.description;
        if (fm.subtitle) pageEntry.subtitle = fm.subtitle;
        if (fm.section) pageEntry.section = fm.section;
        if (fm.subsection) pageEntry.subsection = fm.subsection;
        if (fm.order !== undefined && fm.order !== '') pageEntry.order = Number(fm.order);
        pages.push(pageEntry);

        // Collect section/subsection registry metadata from index pages
        if (fm.section_label && fm.section) {
          sections[fm.section] = {
            label: fm.section_label,
            order: fm.section_order !== undefined ? Number(fm.section_order) : 999,
          };
        }
        if (fm.subsection_label && fm.subsection) {
          subsections[fm.subsection] = {
            label: fm.subsection_label,
            order: fm.subsection_order !== undefined ? Number(fm.subsection_order) : 999,
          };
        }
      }

      // Copy binary static assets
      for (const fullPath of staticFiles) {
        const relPath = fullPath.slice('docs/static/'.length); // e.g. "topology.png"
        const data = readBinaryAtRef(repoPath, usedRef, fullPath);
        if (data === null) {
          console.warn(`  Could not read ${fullPath}, skipping`);
          continue;
        }
        const outPath = path.join(SITE_ROOT, 'public', 'docs-static', version, relPath);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, data);
      }

      manifest.byVersion[version] = { pages, sections, subsections };
    }

    // Resolve defaultVersion: latest semver tag with pages, falling back to 'main'
    const versionsWithPages = versions.filter((v) => manifest.byVersion[v]?.pages?.length > 0);
    manifest.versions = versionsWithPages;
    const latestTag = versionsWithPages.find((v) => v !== 'main');
    manifest.defaultVersion = latestTag ?? 'main';
    if (latestTag) {
      manifest.latestRelease = latestReleaseSummary(
        latestTag,
        tagDate(repoPath, latestTag),
        changelog ?? { releases: [] },
      );
      const { notesPublished, href } = manifest.latestRelease;
      console.log(
        `Latest release: ${latestTag} (notes ${notesPublished ? 'published' : 'pending'}, ${href})`,
      );
    }

    manifest.clients = ecosystemVersions();
    const { go, java, python, rust, console: consoleVersion } = manifest.clients;
    console.log(
      `Ecosystem versions: Go ${go}, Java ${java}, Python ${python}, Rust ${rust}, console ${consoleVersion}`,
    );

    // Write manifest
    const manifestPath = path.join(SITE_ROOT, 'src', 'generated', 'docs-manifest.json');
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    console.log('\nManifest written to:', path.relative(SITE_ROOT, manifestPath));
    console.log('Versions in manifest:', Object.keys(manifest.byVersion).join(', '));
    for (const [v, { pages }] of Object.entries(manifest.byVersion)) {
      console.log(`  ${v}: ${pages.length} pages`);
    }
  } finally {
    cleanup();
  }
}

main().catch((err) => {
  console.error('sync-docs failed:', err.message || err);
  process.exit(1);
});
