'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Loader as Loader2 } from 'lucide-react';
import { track } from '@/lib/analytics';
import { acceptSharedLink, describeUpdate, dismissShareUpdates, listShareUpdates, ShareUpdate } from '@/lib/sharing-api';

/**
 * On the home page: what people shared since you joined one of their groups.
 * Nothing is added until you say so, and saying no keeps your vault as it is.
 */
export default function ShareUpdates({ onAdded }: { onAdded: () => void }) {
  const [updates, setUpdates] = useState<ShareUpdate[]>([]);
  const [busyToken, setBusyToken] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try { setUpdates(await listShareUpdates()); } catch { /* Asked again next time. */ }
  }, []);
  useEffect(() => {
    void load();
    const onVisible = () => { if (document.visibilityState === 'visible') void load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [load]);

  const answer = async (update: ShareUpdate, action: () => Promise<void>, failed: string) => {
    setBusyToken(update.token); setError('');
    try {
      await action();
      setUpdates((current) => current.filter((item) => item.token !== update.token));
    } catch { setError(failed); }
    finally { setBusyToken(null); }
  };

  const add = (update: ShareUpdate) => answer(update, async () => {
    const accepted = await acceptSharedLink(update.token);
    track('shared_notes_added', { notes: accepted.added + accepted.updated, updated: accepted.updated, status: accepted.status });
    onAdded();
  }, 'Those notes could not be added. Please try again.');

  const dismiss = (update: ShareUpdate) => answer(update, () => dismissShareUpdates(update.token), 'That could not be saved. Please try again.');

  if (!updates.length) return null;
  return (
    <section aria-label="Newly shared with you" className="mb-6 space-y-2">
      {updates.map((update) => (
        <div key={update.token} className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-[14px] border border-[#dfd6f0] bg-[#f7f5fb] px-4 py-3">
          <p data-clarity-mask="True" className="min-w-[200px] flex-1 text-sm text-[#333]"><strong className="font-semibold text-[#5c4a85]">{update.sharerName}</strong> shared {describeUpdate(update.added, update.updated)}</p>
          <div className="flex items-center gap-1">
            <button type="button" disabled={busyToken !== null} onClick={() => void add(update)} className="inline-flex min-h-[36px] items-center gap-2 rounded-md bg-[#477bea] px-4 py-1.5 text-sm font-medium text-white hover:bg-[#3d6ed7] disabled:opacity-60">{busyToken === update.token && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}{update.added ? 'Add' : 'Update'}</button>
            <Link href={`/s/${update.token}`} className="flex min-h-[36px] items-center rounded-md px-3 text-sm text-[#555] hover:bg-white hover:text-[#477bea]">Look first</Link>
            <button type="button" disabled={busyToken !== null} onClick={() => void dismiss(update)} className="min-h-[36px] rounded-md px-3 text-sm text-[#555] hover:bg-white disabled:opacity-60">Not now</button>
          </div>
        </div>
      ))}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </section>
  );
}
