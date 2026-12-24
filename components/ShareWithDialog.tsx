'use client';

import { FormEvent, useEffect, useState } from 'react';
import { ArrowLeft, Loader as Loader2, X } from 'lucide-react';
import { GROUP_NAME_LIMIT, ShareGroup } from '@/lib/sharing-api';

/**
 * Says who gets the picked notes: one of the person's groups, or a new one.
 * It is also the last stop before anything is sent, since a shared note cannot
 * be taken back from people who added it.
 */

export type ShareTarget = { kind: 'group'; group: ShareGroup } | { kind: 'new'; name: string };

const SUGGESTED = ['Friends', 'Family', 'Coworkers'];

export default function ShareWithDialog({ noteCount, groups, target, onBack, onClose, onShare }: {
  noteCount: number;
  /** The groups that are on. */
  groups: ShareGroup[];
  /** Already chosen, when sharing started from a group: this then only confirms. */
  target: ShareTarget | null;
  onBack: () => void;
  onClose: () => void;
  /** Shares the notes. Throws, with a message to show, when it fails. */
  onShare: (target: ShareTarget) => Promise<void>;
}) {
  const [groupId, setGroupId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !sharing) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, sharing]);

  // Typing the name of a group they have means that group, not a second one.
  const sameName = groups.find((group) => group.name.toLowerCase() === name.trim().toLowerCase());
  const picked = groupId ? groups.find((group) => group.id === groupId) : sameName;
  const chosen: ShareTarget | null = target ?? (picked ? { kind: 'group', group: picked } : name.trim() ? { kind: 'new', name: name.trim() } : null);
  const chosenName = chosen?.kind === 'group' ? chosen.group.name : chosen?.name ?? '';
  const notes = `${noteCount} ${noteCount === 1 ? 'note' : 'notes'}`;
  const suggestions = SUGGESTED.filter((item) => !groups.some((group) => group.name.toLowerCase() === item.toLowerCase()));

  const share = async (event: FormEvent) => {
    event.preventDefault();
    if (!chosen || sharing) return;
    setSharing(true); setError('');
    try { await onShare(chosen); }
    catch (err) { setError(err && typeof err === 'object' && 'message' in err && err.message ? String(err.message) : 'These notes could not be shared. Please try again.'); setSharing(false); }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/30 backdrop-blur-[4px] sm:items-center sm:p-5" role="dialog" aria-modal="true" aria-label="Who to share with" onMouseDown={(event) => { if (event.target === event.currentTarget && !sharing) onClose(); }}>
      <form onSubmit={share} className="flex max-h-[92dvh] w-full max-w-md flex-col overflow-hidden rounded-t-2xl bg-white text-[#252525] shadow-2xl sm:rounded-2xl">
        <div className="flex items-center gap-2 border-b border-[#ececef] px-4 py-4">
          <button type="button" disabled={sharing} onClick={onBack} aria-label="Back to the notes" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md hover:bg-[#f5f5f5]"><ArrowLeft className="h-4 w-4" /></button>
          <h2 data-clarity-mask="True" className="min-w-0 flex-1 truncate text-base font-semibold text-[#222]">{target ? `Share ${notes} with ${chosenName}?` : `Share ${notes} with…`}</h2>
          <button type="button" disabled={sharing} onClick={onClose} aria-label="Close" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md hover:bg-[#f5f5f5]"><X className="h-4 w-4" /></button>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {!target && groups.length > 0 && (
            <fieldset>
              <legend className="mb-2 text-sm font-medium text-[#333]">Your groups</legend>
              <div className="space-y-1.5">
                {groups.map((group) => (
                  <label key={group.id} className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 ${chosen?.kind === 'group' && chosen.group.id === group.id ? 'border-[#477bea] bg-[#f3f6ff]' : 'border-[#e6e7eb] hover:border-[#adc3ff]'}`}>
                    <input type="radio" name="share-group" checked={chosen?.kind === 'group' && chosen.group.id === group.id} onChange={() => { setGroupId(group.id); setName(''); }} className="h-4 w-4 accent-[#477bea]" />
                    <span data-clarity-mask="True" className="min-w-0 flex-1 truncate text-sm font-medium text-[#222]">{group.name}</span>
                    <span className="shrink-0 text-xs text-[#777]">{group.noteCount} {group.noteCount === 1 ? 'note' : 'notes'}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          {!target && (
            <div>
              <label htmlFor="new-group" className="mb-2 block text-sm font-medium text-[#333]">{groups.length ? 'Or a new group' : 'Name this group'}</label>
              <input id="new-group" data-clarity-mask="True" autoFocus={!groups.length} value={name} maxLength={GROUP_NAME_LIMIT} onChange={(event) => { setName(event.target.value); setGroupId(null); }} placeholder="Friends" className="w-full rounded-md border border-[#dedede] px-3 py-2 text-base outline-none placeholder:text-[#9a9aa3] focus:border-[#477bea] sm:text-sm" />
              {suggestions.length > 0 && <div className="mt-2 flex flex-wrap gap-2">{suggestions.map((item) => <button key={item} type="button" onClick={() => { setName(item); setGroupId(null); }} className="rounded-full border border-[#dedede] bg-white px-3 py-1 text-xs text-[#555] hover:border-[#adc3ff]">{item}</button>)}</div>}
              <p className="mt-2 text-xs text-[#777]">Only you see this name.</p>
            </div>
          )}
          <p className="text-sm leading-relaxed text-[#555]">They are shared as they are now. You can’t take a note back from people who have already added it.{chosen?.kind === 'group' && ' People already in this group are asked before anything is added.'}</p>
          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        </div>

        <div className="border-t border-[#ececef] px-5 py-4">
          <button type="submit" disabled={!chosen || sharing} className="flex w-full items-center justify-center gap-2 rounded-md bg-[#477bea] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#3d6ed7] disabled:cursor-not-allowed disabled:opacity-50">
            {sharing && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}<span data-clarity-mask="True" className="min-w-0 truncate">{chosen ? `Share ${notes} with ${chosenName}` : `Share ${notes}`}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
