import { redirect } from 'next/navigation';
import { latestDocsHref } from '@/lib/docs';

/** /docs opens the latest released version; `main` holds unreleased changes. */
export default function DocsIndexPage() {
  redirect(latestDocsHref());
}
