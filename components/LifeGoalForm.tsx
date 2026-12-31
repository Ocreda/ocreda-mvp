'use client';

import { useId, useState } from 'react';
import { LIFE_BACKGROUND_MAX_LENGTH, LIFE_GOAL_MAX_LENGTH, type LifeGoalAnswers } from '@/lib/life-goal-profile';

export default function LifeGoalForm({ initial, onSave, required = false, submitLabel = 'Save changes', onGiveUp, onCancel }: {
  initial: LifeGoalAnswers;
  onSave: (answers: LifeGoalAnswers) => Promise<void>;
  /** Both answers are needed (onboarding). In the profile either may be emptied. */
  required?: boolean;
  submitLabel?: string;
  /** Offered only after saving failed, so a fault on our side never locks anyone out. */
  onGiveUp?: () => void;
  /** Shows a Cancel button (the profile, where the form opens from Edit). */
  onCancel?: () => void;
}) {
  const id = useId();
  const [answers, setAnswers] = useState(initial);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const saving = status === 'saving';
  const changed = answers.goal.trim() !== initial.goal || answers.background.trim() !== initial.background;

  const ready = required ? Boolean(answers.goal.trim() && answers.background.trim()) : changed;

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
      if (!saving && ready) void submit(() => onSave(answers));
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
        {onCancel && <button type="button" disabled={saving} onClick={onCancel} className="rounded-xl px-4 py-2.5 text-sm font-medium text-muted-foreground hover:text-foreground disabled:opacity-60">Cancel</button>}
        {onGiveUp && status === 'error' && <button type="button" onClick={onGiveUp} className="rounded-xl px-4 py-2.5 text-sm font-medium text-muted-foreground hover:text-foreground">Continue without saving</button>}
        <button type="submit" disabled={saving || !ready} className="rounded-xl bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-60">
          {saving ? 'Saving…' : submitLabel}
        </button>
      </div>
    </form>
  );
}
