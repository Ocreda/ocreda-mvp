'use client';

import { useEffect, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import { X } from 'lucide-react';
import { LATEST_POLICY_UPDATE, markPolicyNoticeSeen, policyNoticeDue } from '@/lib/policy-updates';

/**
 * A small card in the corner after the Terms or Privacy Notice change. It asks
 * for nothing: the app works the same around it, and one click closes it for
 * good. It sits under open notes and dialogs (z-50 and up), and on narrow
 * screens above the "All topics" tab.
 *
 * Not role="status": Topic pages ignore Escape while one is on screen.
 */
export default function PolicyNotice({ user }: { user: User }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let active = true;
    policyNoticeDue(user).then((due) => { if (active) setOpen(due); }).catch(() => undefined);
    return () => { active = false; };
    // Once per person: the user object is replaced every time the session refreshes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.id]);

  if (!open) return null;

  const close = () => {
    setOpen(false);
    markPolicyNoticeSeen(user.id).catch(() => undefined);
  };
  const link = 'font-medium text-[#477bea] underline-offset-2 hover:underline';

  return (
    <aside aria-label="Policy update" className="fixed bottom-[4.5rem] right-4 z-40 lg:bottom-4 w-[min(20rem,calc(100vw-2rem))] rounded-lg border border-[#dfe3ea] bg-white py-3 pl-4 pr-11 text-[13px] leading-snug text-[#55555B] shadow-lg">
      <p className="font-medium text-[#252525]">We updated our policies</p>
      <p className="mt-1">{LATEST_POLICY_UPDATE.summary}</p>
      <p className="mt-2 flex gap-4">
        <a href="/terms" target="_blank" rel="noopener" className={link}>Terms</a>
        <a href="/privacy" target="_blank" rel="noopener" className={link}>Privacy</a>
      </p>
      <button type="button" onClick={close} aria-label="Dismiss policy update" className="absolute right-1 top-1 flex h-9 w-9 items-center justify-center rounded-md text-[#777] hover:bg-[#f5f7fb] hover:text-[#252525] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#477bea]"><X className="h-4 w-4" /></button>
    </aside>
  );
}
