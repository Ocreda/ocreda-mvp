'use client';

import { FormEvent, useState } from 'react';
import { Loader as Loader2 } from 'lucide-react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { MIN_RELEVANCE_DRAFT_CHARS } from '@/lib/notes-api';

/**
 * The end of onboarding: one question, whose answer becomes the person's first
 * note and is searched at once, so they see Ocreda bring something back
 * before anything else (Dec 28). Shown as a quick tutorial, and only when
 * there are notes to search. Passing on it asks once more first (Dec 30).
 */
export default function FirstThought({ examples, from, titles, onSubmit, onSkip }: {
  /** Thoughts known to bring something up in these notes. Tapping one fills the box. */
  examples: string[];
  /** The notes that will be searched, as in "look in your notes". */
  from: string;
  /** A few of those notes, as a hint of what to write about when there are no examples. */
  titles: string[];
  /** Saves and opens the note. Rejects with a message when it could not be saved. */
  onSubmit: (text: string) => Promise<void>;
  onSkip: () => void;
}) {
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [skipping, setSkipping] = useState(false);
  const length = text.trim().length;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (length < MIN_RELEVANCE_DRAFT_CHARS) { setError('Write a little more, so there is enough to search with.'); return; }
    setSaving(true); setError('');
    try { await onSubmit(text.trim()); }
    catch (err) { setError(err instanceof Error && err.message ? err.message : 'This could not be saved. Please try again.'); setSaving(false); }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-white px-5 py-10">
      <form onSubmit={(event) => void submit(event)} className="m-auto w-full max-w-[560px]">
        <h1 className="text-[28px] font-semibold tracking-[-0.02em] text-[#1b1b1f] sm:text-[34px]">Quick tutorial</h1>
        <p id="first-thought-help" data-clarity-mask="True" className="mt-2 text-base leading-relaxed text-[#5d5d66]">Write a sentence or two about something you’re working through. Ocreda will look in {from} for what can help.</p>
        <textarea id="first-thought" aria-label="What’s on your mind?" data-clarity-mask="True" autoFocus value={text} disabled={saving} onChange={(event) => { setText(event.target.value); setError(''); }} rows={4} aria-describedby="first-thought-help" aria-invalid={Boolean(error)}
          className="mt-12 w-full resize-none rounded-xl border border-[#d9dbe1] bg-white p-4 text-base leading-relaxed text-[#222] outline-none focus:border-[#477bea] focus:ring-2 focus:ring-[#477bea]/25 disabled:opacity-60" />
        {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
        <div className="mt-3 flex items-center justify-between gap-3">
          <button type="button" onClick={() => setSkipping(true)} disabled={saving} className="-ml-2 min-h-[44px] rounded-md px-2 text-sm text-[#6b6b73] hover:text-[#222]">Not now</button>
          <button type="submit" disabled={saving || !length} className="inline-flex h-11 items-center gap-2 rounded-md bg-[#477bea] px-5 text-[15px] font-medium text-white hover:bg-[#3d6ed7] disabled:opacity-50">{saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}Show me what comes up</button>
        </div>
        {examples.length > 0 ? (
          <div className="mt-7">
            <p className="text-sm text-[#6b6b73]">Or try one of these</p>
            <div className="mt-2 space-y-2">
              {examples.map((example) => <button key={example} type="button" disabled={saving} onClick={() => { setText(example); setError(''); document.getElementById('first-thought')?.focus(); }} className="block w-full rounded-xl border border-[#e6e7eb] px-4 py-3 text-left text-[15px] leading-relaxed text-[#333] hover:border-[#8fb1ff] hover:bg-[#f7f9ff]">“{example}”</button>)}
            </div>
          </div>
        ) : titles.length > 0 && (
          <p data-clarity-mask="True" className="mt-7 text-sm leading-relaxed text-[#6b6b73]">Not sure what to write? There’s something in {from} about {titles.map((title) => `“${title}”`).join(', ')}.</p>
        )}
      </form>
      <AlertDialog open={skipping} onOpenChange={setSkipping}>
        <AlertDialogContent className="light w-[calc(100%-2.5rem)] max-w-md rounded-2xl bg-white text-[#222]" onCloseAutoFocus={(event) => { event.preventDefault(); document.getElementById('first-thought')?.focus(); }}>
          <AlertDialogHeader>
            <AlertDialogTitle>Skip the best part?</AlertDialogTitle>
            <AlertDialogDescription data-clarity-mask="True" className="text-[15px] leading-relaxed text-[#5d5d66]">Ocreda makes sense once you see a note come back to you just when you need it. Write one sentence{examples.length > 0 && ', or tap an example,'} and watch it look through {from}. It takes less than a minute.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={onSkip} className="border-0 bg-transparent font-normal text-[#6b6b73] hover:bg-[#f4f4f6] hover:text-[#222]">Skip anyway</AlertDialogCancel>
            <AlertDialogAction className="bg-[#477bea] text-white hover:bg-[#3d6ed7]">Try it out</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
