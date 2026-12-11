'use client';

import { useId, useState } from 'react';
import { LIFE_BACKGROUND_MAX_LENGTH, LIFE_GOAL_MAX_LENGTH, type LifeGoalAnswers } from '@/lib/life-goal-profile';

export default function LifeGoalForm({ initial, onSave, onSkip }: {
  initial: LifeGoalAnswers;
  onSave: (answers: LifeGoalAnswers) => Promise<void>;
  onSkip?: () => Promise<void>;
}) {
  const id = useId();
  const [answers, setAnswers] = useState(initial);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const saving = status === 'saving';
  const changed = answers.goal.trim() !== initial.goal || answers.background.trim() !== initial.background;

  const submit = async (action: () => Promise<void>) => {
    setStatus('saving');
    try {
      await action();
      setStatus('saved');
    } catch {
      setStatus('error');
    }
  };

  const fieldClass = 'w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm text-foreground outline-none focus:border-primary focus:ring-2 focus:ring-primary/20';

  return (
    <form className="space-y-4" onSubmit={(event) => {
      event.preventDefault();
      if (!saving && changed) void submit(() => onSave(answers));
    }}>
      <div className="space-y-1.5">
        <label htmlFor={`${id}-goal`} className="block text-sm font-medium">What do you want in life?</label>
        <textarea data-clarity-mask="True" id={`${id}-goal`} className={fieldClass} rows={3} maxLength={LIFE_GOAL_MAX_LENGTH}
          value={answers.goal} disabled={saving} placeholder="What are you working toward over the next few years?"
          onChange={(event) => { setAnswers({ ...answers, goal: event.target.value }); setStatus('idle'); }} />
      </div>
      <div className="space-y-1.5">
        <label htmlFor={`${id}-background`} className="block text-sm font-medium">What should Ocreda know about you?</label>
        <textarea data-clarity-mask="True" id={`${id}-background`} className={fieldClass} rows={3} maxLength={LIFE_BACKGROUND_MAX_LENGTH}
          value={answers.background} disabled={saving} placeholder="Share any background that feels relevant to your goal."
          onChange={(event) => { setAnswers({ ...answers, background: event.target.value }); setStatus('idle'); }} />
      </div>
      <div className="flex flex-wrap items-center justify-end gap-3">
        {status === 'error' && <p role="alert" className="mr-auto text-sm text-destructive">Couldn’t save your answers. Try again.</p>}
        {status === 'saved' && <p role="status" className="mr-auto text-sm text-muted-foreground">Saved</p>}
        {onSkip && <button type="button" disabled={saving} onClick={() => void submit(onSkip)} className="rounded-xl px-4 py-2.5 text-sm font-medium text-muted-foreground hover:text-foreground disabled:opacity-60">Skip for now</button>}
        <button type="submit" disabled={saving || !changed} className="rounded-xl bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-60">
          {saving ? 'Saving…' : onSkip ? 'Save and continue' : 'Save changes'}
        </button>
      </div>
    </form>
  );
}
