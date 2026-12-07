'use client';

import { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import type { VersionOption } from '@/lib/docs';

function VersionBadge({ badge }: { badge: VersionOption['badge'] }) {
  if (!badge) return null;
  const style =
    badge === 'latest'
      ? 'bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300'
      : 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300';
  return (
    <span
      className={`rounded px-1.5 py-0.5 font-sans text-[10px] font-semibold tracking-wide uppercase ${style}`}
    >
      {badge}
    </span>
  );
}

/**
 * Docs version switcher. The options are links to the current page in each version
 * (or its closest parent there), so they also work as ordinary links.
 */
export default function VersionPicker({
  options,
  current,
}: {
  options: VersionOption[];
  current: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();
  const selected = options.find((o) => o.version === current);

  useEffect(() => {
    if (!open) return;
    const links = () => [...(listRef.current?.querySelectorAll<HTMLAnchorElement>('a') ?? [])];
    // Focus the current version, so arrow keys start from it.
    (
      listRef.current?.querySelector<HTMLAnchorElement>('[aria-current="page"]') ?? links()[0]
    )?.focus();

    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
        return;
      }
      const all = links();
      const i = all.indexOf(document.activeElement as HTMLAnchorElement);
      const next =
        e.key === 'ArrowDown'
          ? all[Math.min(i + 1, all.length - 1)]
          : e.key === 'ArrowUp'
            ? all[Math.max(i - 1, 0)]
            : e.key === 'Home'
              ? all[0]
              : e.key === 'End'
                ? all.at(-1)
                : undefined;
      if (next) {
        e.preventDefault();
        next.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        id="version-select"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className="flex w-full items-center justify-between gap-2 rounded-md bg-slate-100 px-2.5 py-1.5 font-mono text-sm text-slate-700 ring-1 ring-slate-200 transition-colors hover:ring-slate-300 focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none dark:bg-slate-800/80 dark:text-slate-200 dark:ring-slate-700 dark:hover:ring-slate-500"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate">{current}</span>
          <VersionBadge badge={selected?.badge} />
        </span>
        <svg
          viewBox="0 0 20 20"
          width="14"
          height="14"
          fill="currentColor"
          aria-hidden="true"
          className={`shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`}
        >
          <path
            fillRule="evenodd"
            d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
            clipRule="evenodd"
          />
        </svg>
      </button>

      {open && (
        <ul
          ref={listRef}
          id={listId}
          aria-label="Documentation versions"
          className="absolute z-30 mt-1.5 max-h-80 w-full overflow-y-auto rounded-lg bg-white py-1 shadow-lg ring-1 shadow-slate-900/10 ring-slate-200 dark:bg-slate-900 dark:shadow-black/50 dark:ring-slate-700"
        >
          {options.map((o) => {
            const isCurrent = o.version === current;
            return (
              <li key={o.version}>
                <Link
                  href={o.href}
                  aria-current={isCurrent ? 'page' : undefined}
                  onClick={() => setOpen(false)}
                  className={`flex items-center justify-between gap-2 px-2.5 py-1.5 font-mono text-sm outline-none focus:bg-slate-100 dark:focus:bg-slate-800 ${
                    isCurrent
                      ? 'text-blue-600 dark:text-blue-400'
                      : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    {o.version}
                    <VersionBadge badge={o.badge} />
                  </span>
                  {isCurrent && (
                    <svg
                      viewBox="0 0 20 20"
                      width="14"
                      height="14"
                      fill="currentColor"
                      aria-hidden="true"
                    >
                      <path
                        fillRule="evenodd"
                        d="M16.704 4.153a.75.75 0 01.143 1.052l-8 10.5a.75.75 0 01-1.127.075l-4.5-4.5a.75.75 0 011.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 011.05-.143z"
                        clipRule="evenodd"
                      />
                    </svg>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
