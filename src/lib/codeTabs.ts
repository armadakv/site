/**
 * Tabbed code blocks in docs markdown.
 *
 * A group of fenced code blocks between `<!-- tabs -->` and `<!-- /tabs -->` renders
 * as one block with a tab per fence. The tab label is the fence's `title` attribute,
 * else a name for its language:
 *
 *     <!-- tabs -->
 *     ```bash title="arq"
 *     arq --table armada-test get key_1
 *     ```
 *     ```go
 *     resp, err := table.Get(ctx, "key_1")
 *     ```
 *     <!-- /tabs -->
 *
 * GitHub hides the comments and ignores the fence attributes, so the same file reads
 * as consecutive code blocks there.
 */

export interface CodeTab {
  label: string;
  language: string;
  code: string;
}

export type DocSegment = { kind: 'markdown'; text: string } | { kind: 'tabs'; tabs: CodeTab[] };

const OPEN_MARKER = /^<!--\s*tabs\s*-->$/;
const CLOSE_MARKER = /^<!--\s*\/tabs\s*-->$/;
const FENCE = /^(\s*)(`{3,}|~{3,})(.*)$/;

const LANGUAGE_LABELS: Record<string, string> = {
  bash: 'Shell',
  console: 'Shell',
  sh: 'Shell',
  shell: 'Shell',
  go: 'Go',
  java: 'Java',
  kotlin: 'Kotlin',
  python: 'Python',
  rust: 'Rust',
  json: 'JSON',
  yaml: 'YAML',
};

/** True when `line` closes a fence opened with `marker` (same character, at least as long). */
function closesFence(line: string, marker: string): boolean {
  const trimmed = line.trim();
  return /^(`+|~+)$/.test(trimmed) && trimmed[0] === marker[0] && trimmed.length >= marker.length;
}

function tabLabel(info: string, language: string): string {
  const title = info.match(/\btitle=(?:"([^"]*)"|'([^']*)'|(\S+))/);
  const explicit = title?.[1] ?? title?.[2] ?? title?.[3];
  if (explicit) return explicit;
  return LANGUAGE_LABELS[language.toLowerCase()] ?? (language || 'Code');
}

/**
 * The fenced blocks of a tab group, or null if the group holds anything other than
 * fences and blank lines (then it is rendered as plain markdown instead).
 */
function parseTabs(lines: string[]): CodeTab[] | null {
  const tabs: CodeTab[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === '') continue;
    const open = lines[i].match(FENCE);
    if (!open) return null;
    const [, indent, marker, rest] = open;
    const info = rest.trim();
    const language = info.split(/\s+/)[0] ?? '';
    const body: string[] = [];
    let j = i + 1;
    while (j < lines.length && !closesFence(lines[j], marker)) {
      body.push(lines[j].startsWith(indent) ? lines[j].slice(indent.length) : lines[j]);
      j++;
    }
    if (j >= lines.length) return null; // unclosed fence
    tabs.push({ label: tabLabel(info, language), language, code: body.join('\n') });
    i = j;
  }
  return tabs.length > 0 ? tabs : null;
}

/** Split docs markdown into plain markdown and tabbed code groups, in order. */
export function splitCodeTabs(markdown: string): DocSegment[] {
  const segments: DocSegment[] = [];
  const lines = markdown.split('\n');
  let text: string[] = [];
  let fence: string | null = null; // open fence marker outside tab groups
  let group: string[] | null = null; // lines of the open tab group
  let groupFence: string | null = null;

  const flushText = () => {
    if (text.some((l) => l.trim() !== ''))
      segments.push({ kind: 'markdown', text: text.join('\n') });
    text = [];
  };

  for (const line of lines) {
    if (group) {
      if (groupFence) {
        if (closesFence(line, groupFence)) groupFence = null;
      } else if (CLOSE_MARKER.test(line.trim())) {
        const tabs = parseTabs(group);
        if (tabs) {
          flushText();
          segments.push({ kind: 'tabs', tabs });
        } else {
          text.push(...group);
        }
        group = null;
        continue;
      } else {
        const open = line.match(FENCE);
        if (open) groupFence = open[2];
      }
      group.push(line);
      continue;
    }

    if (fence) {
      if (closesFence(line, fence)) fence = null;
      text.push(line);
      continue;
    }
    const open = line.match(FENCE);
    if (open) {
      fence = open[2];
      text.push(line);
      continue;
    }
    if (OPEN_MARKER.test(line.trim())) {
      group = [];
      groupFence = null;
      continue;
    }
    text.push(line);
  }

  // An unclosed group is kept as written.
  if (group) text.push('<!-- tabs -->', ...group);
  flushText();
  return segments;
}
