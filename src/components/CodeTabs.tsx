'use client';

import { useId, useRef, useState, useSyncExternalStore } from 'react';
import type { CodeTab } from '@/lib/codeTabs';

// The chosen tab label is shared by every tab group on every docs page: picking
// "Java" once shows the Java tab wherever there is one.
const STORAGE_KEY = 'armada-docs-code-tab';
const CHANGE_EVENT = 'armada-docs-code-tab';
let memoryChoice: string | null = null; // used when storage is unavailable

function subscribe(onChange: () => void) {
  window.addEventListener('storage', onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener('storage', onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

function getChoice(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? memoryChoice;
  } catch {
    return memoryChoice;
  }
}

function setChoice(label: string) {
  memoryChoice = label;
  try {
    localStorage.setItem(STORAGE_KEY, label);
  } catch {
    // private mode or blocked storage: keep the choice for this page view only
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export default function CodeTabs({ tabs }: { tabs: CodeTab[] }) {
  const choice = useSyncExternalStore(subscribe, getChoice, () => null);
  const active = Math.max(
    0,
    tabs.findIndex((t) => t.label === choice),
  );
  const id = useId();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [copied, setCopied] = useState(false);

  function select(index: number) {
    const button = tabRefs.current[index];
    // Other groups on the page switch too and may change height; keep the
    // clicked tab where it is on screen.
    const before = button?.getBoundingClientRect().top;
    setChoice(tabs[index].label);
    requestAnimationFrame(() => {
      if (button && before !== undefined) {
        window.scrollBy(0, button.getBoundingClientRect().top - before);
      }
    });
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    const next =
      e.key === 'ArrowRight'
        ? (index + 1) % tabs.length
        : e.key === 'ArrowLeft'
          ? (index - 1 + tabs.length) % tabs.length
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? tabs.length - 1
              : -1;
    if (next === -1) return;
    e.preventDefault();
    select(next);
    tabRefs.current[next]?.focus();
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(tabs[active].code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard not available (insecure context, permissions)
    }
  }

  return (
    <div className="mb-4 overflow-hidden rounded-lg border border-slate-700 bg-slate-900 dark:bg-slate-950">
      <div className="flex items-center justify-between gap-2 border-b border-slate-700 bg-slate-800/40 pr-2">
        <div
          role="tablist"
          aria-label="Code examples"
          className="flex min-w-0 [scrollbar-width:none] overflow-x-auto overflow-y-hidden [&::-webkit-scrollbar]:hidden"
        >
          {tabs.map((tab, i) => (
            <button
              key={tab.label}
              ref={(el) => {
                tabRefs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`${id}-tab-${i}`}
              aria-selected={i === active}
              aria-controls={`${id}-panel-${i}`}
              tabIndex={i === active ? 0 : -1}
              onClick={() => select(i)}
              onKeyDown={(e) => onKeyDown(e, i)}
              className={`-mb-px shrink-0 border-b-2 px-3.5 py-2 text-xs font-medium whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none focus-visible:ring-inset ${
                i === active
                  ? 'border-blue-500 text-slate-100'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={copy}
          aria-label="Copy code"
          className="shrink-0 rounded px-2 py-1 text-xs text-slate-400 transition-colors hover:bg-slate-700/60 hover:text-slate-200 focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      {tabs.map((tab, i) => (
        <div
          key={tab.label}
          role="tabpanel"
          id={`${id}-panel-${i}`}
          aria-labelledby={`${id}-tab-${i}`}
          hidden={i !== active}
        >
          <pre className="overflow-x-auto p-4 font-mono text-sm text-slate-100">
            <code className={tab.language ? `language-${tab.language}` : undefined}>
              {tab.code}
            </code>
          </pre>
        </div>
      ))}
    </div>
  );
}
