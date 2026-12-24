'use client';

import { useEffect, useMemo, useState } from 'react';
import { Loader as Loader2, Search, X } from 'lucide-react';
import { getNotes } from '@/lib/notes-api';
import { loadDomains } from '@/lib/domains-api';
import { Note } from '@/lib/types';

/**
 * Picks the person's own notes to share: search, narrow to one Domain, select
 * everything shown, then go on to who gets them. Notes can arrive already
 * selected, when sharing started from a note or a Domain. When a group is
 * already chosen, the notes it has are shown as shared and cannot be picked,
 * except those edited since, which would be shared as a new version.
 */

const UNSORTED = 'No Topic';

function titleOf(text: string): string {
  return text.trim().split('\n')[0].trim() || 'Untitled note';
}

export default function ShareNotePicker({ userId, initialSelected, groupName, alreadyShared, onClose, onContinue }: {
  userId: string;
  /** Ids of notes to start with selected, from wherever sharing was asked for. */
  initialSelected?: readonly string[];
  /** Who the notes are for, once known. */
  groupName?: string;
  /** The notes that group has, by note id: whether each was edited since. */
  alreadyShared?: ReadonlyMap<string, boolean>;
  onClose: () => void;
  onContinue: (notes: Note[], topicOf: Record<string, string>) => void;
}) {
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [domainOf, setDomainOf] = useState<Record<string, string>>({});
  const [loadError, setLoadError] = useState('');
  const [query, setQuery] = useState('');
  const [domain, setDomain] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initialSelected ?? []));

  useEffect(() => {
    let current = true;
    Promise.all([getNotes(), loadDomains(userId, false)])
      .then(([loaded, domains]) => {
        if (!current) return;
        // Sample notes are not the person's own, so they are not offered.
        setNotes(loaded.filter((note) => !note.is_sample));
        setDomainOf(domains.assignments);
      })
      .catch(() => { if (current) setLoadError('Unable to load your notes.'); });
    return () => { current = false; };
  }, [userId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const domains = useMemo(() => {
    const counts = new Map<string, number>();
    (notes ?? []).forEach((note) => {
      const name = domainOf[note.id] ?? UNSORTED;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    });
    return Array.from(counts.entries()).sort((left, right) => (left[0] === UNSORTED ? 1 : right[0] === UNSORTED ? -1 : left[0].localeCompare(right[0])));
  }, [domainOf, notes]);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (notes ?? []).filter((note) =>
      (!domain || (domainOf[note.id] ?? UNSORTED) === domain) && (!needle || note.raw_text.toLowerCase().includes(needle)));
  }, [domain, domainOf, notes, query]);

  const isShared = (id: string) => alreadyShared?.get(id) === false;
  const pickable = shown.filter((note) => !isShared(note.id));
  const allShownSelected = pickable.length > 0 && pickable.every((note) => selected.has(note.id));
  // Counted from the notes themselves: ids that arrived selected may be gone, or shared already.
  const picked = (notes ?? []).filter((note) => selected.has(note.id) && !isShared(note.id));

  const toggle = (id: string) => setSelected((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const toggleAllShown = () => setSelected((current) => {
    const next = new Set(current);
    pickable.forEach((note) => { if (allShownSelected) next.delete(note.id); else next.add(note.id); });
    return next;
  });

  const chip = (active: boolean) => `shrink-0 rounded-full border px-3 py-1 text-xs ${active ? 'border-[#477bea] bg-[#eef2ff] text-[#2f5fd0]' : 'border-[#dedede] bg-white text-[#555] hover:border-[#adc3ff]'}`;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/30 backdrop-blur-[4px] sm:items-center sm:p-5" role="dialog" aria-modal="true" aria-label="Select notes to share" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl bg-white text-[#252525] shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-[#ececef] px-5 py-4">
          <h2 data-clarity-mask="True" className="min-w-0 truncate text-base font-semibold text-[#222]">{groupName ? `Share notes with ${groupName}` : 'Select notes to share'}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="flex h-8 w-8 items-center justify-center rounded-md hover:bg-[#f5f5f5]"><X className="h-4 w-4" /></button>
        </div>

        <div className="space-y-3 border-b border-[#ececef] px-5 py-3">
          <label className="flex items-center gap-2 rounded-md border border-[#dedede] px-3 py-2 focus-within:border-[#adc3ff]">
            <Search className="h-4 w-4 shrink-0 text-[#9a9aa3]" aria-hidden />
            <input data-clarity-mask="True" autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search your notes" aria-label="Search your notes" className="w-full bg-transparent text-sm outline-none placeholder:text-[#9a9aa3]" />
          </label>
          {domains.length > 1 && (
            <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Show notes from">
              <button type="button" aria-pressed={!domain} onClick={() => setDomain(null)} className={chip(!domain)}>All · {notes?.length ?? 0}</button>
              {domains.map(([name, count]) => <button key={name} type="button" aria-pressed={domain === name} onClick={() => setDomain(name)} className={chip(domain === name)}>{name} · {count}</button>)}
            </div>
          )}
          <label className="flex cursor-pointer items-center gap-3 text-sm text-[#333]">
            <input type="checkbox" checked={allShownSelected} disabled={!pickable.length} onChange={toggleAllShown} className="h-4 w-4 accent-[#477bea]" />
            Select all {pickable.length} shown
          </label>
        </div>

        <div className="min-h-[160px] flex-1 overflow-y-auto px-2 py-2">
          {loadError ? <p role="alert" className="px-3 py-6 text-center text-sm text-red-600">{loadError}</p>
            : !notes ? <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-[#477bea]" /></div>
            : !notes.length ? <p className="px-3 py-10 text-center text-sm text-[#777]">You have no notes of your own yet. If you are exploring the sample notes, go back to your notes first.</p>
            : !shown.length ? <p className="px-3 py-10 text-center text-sm text-[#777]">No notes match.</p>
            : (
              <ul>
                {shown.map((note) => (
                  <li key={note.id}>
                    <label className={`flex items-start gap-3 rounded-lg px-3 py-2.5 ${isShared(note.id) ? 'cursor-default opacity-60' : 'cursor-pointer hover:bg-[#f7f7f9]'}`}>
                      <input type="checkbox" checked={isShared(note.id) || selected.has(note.id)} disabled={isShared(note.id)} onChange={() => toggle(note.id)} className="mt-0.5 h-4 w-4 shrink-0 accent-[#477bea]" />
                      <span className="min-w-0 flex-1">
                        <span data-clarity-mask="True" className="block truncate text-sm font-medium text-[#222]">{titleOf(note.raw_text)}</span>
                        <span data-clarity-mask="True" className="block truncate text-xs text-[#777]">{domainOf[note.id] ?? UNSORTED}</span>
                      </span>
                      {alreadyShared?.has(note.id) && <span className={`shrink-0 text-xs ${isShared(note.id) ? 'text-[#777]' : 'text-[#96610c]'}`}>{isShared(note.id) ? 'Already shared' : 'Changed since shared'}</span>}
                    </label>
                  </li>
                ))}
              </ul>
            )}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-[#ececef] px-5 py-4">
          <p className="text-sm text-[#777]" aria-live="polite">{picked.length} selected<span className="mt-0.5 block text-xs text-[#9a9aa3]">People see the names of the Topics, and sign in to read the notes.</span></p>
          <div className="flex shrink-0 gap-2">
            <button type="button" onClick={onClose} className="rounded-md border border-[#dedede] px-4 py-2 text-sm hover:bg-[#f5f5f5]">Cancel</button>
            <button type="button" disabled={!picked.length} onClick={() => onContinue(picked, domainOf)} className="inline-flex shrink-0 items-center whitespace-nowrap gap-2 rounded-md bg-[#477bea] px-4 py-2 text-sm font-medium text-white hover:bg-[#3d6ed7] disabled:cursor-not-allowed disabled:opacity-50">
              Next
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
