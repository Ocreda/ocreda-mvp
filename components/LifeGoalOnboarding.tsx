'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { EMPTY_LIFE_GOAL_ANSWERS, lifeGoalOnboardingDue, saveLifeGoalProfile } from '@/lib/life-goal-profile';
import { clearPendingAnswers, pendingAnswers } from '@/lib/onboarding-start';
import LifeGoalForm from './LifeGoalForm';

const NewPersonContext = createContext(false);
/** Whether this person's goal and background were first asked for on this visit: they have just signed up. */
export const useIsNewPerson = () => useContext(NewPersonContext);

/** Asks new people their goal and background, unless they answered on the welcome page before signing in. */
export default function LifeGoalOnboarding({ userId, children }: { userId: string; children: ReactNode }) {
  const [state, setState] = useState<'checking' | 'ready' | 'onboarding'>('checking');
  const [isNew, setIsNew] = useState(false);

  useEffect(() => {
    let active = true;
    lifeGoalOnboardingDue(userId).then(async (due) => {
      const answered = pendingAnswers();
      if (active) setIsNew(due);
      if (due && answered) {
        // If this fails, the form opens with their answers in it.
        try { await saveLifeGoalProfile(userId, answered); }
        catch { if (active) setState('onboarding'); return; }
      }
      clearPendingAnswers();
      if (active) setState(due && !answered ? 'onboarding' : 'ready');
    }).catch(() => {
      // A settings read failure must never block access to the workspace.
      if (active) setState('ready');
    });
    return () => { active = false; };
  }, [userId]);

  if (state === 'ready') return <NewPersonContext.Provider value={isNew}>{children}</NewPersonContext.Provider>;
  if (state === 'checking') return (
    <div role="status" className="grid min-h-screen place-items-center bg-background">
      <span className="sr-only">Loading your workspace</span>
      <div aria-hidden="true" className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
    </div>
  );

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-10 text-foreground">
      <section aria-labelledby="life-goal-heading" className="w-full max-w-lg rounded-2xl border border-border bg-card p-6 shadow-sm sm:p-8">
        <h1 id="life-goal-heading" className="text-2xl font-semibold tracking-tight">What matters to you?</h1>
        <p className="mb-6 mt-2 text-sm text-muted-foreground">Think about the bigger picture. You can change these answers in Profile anytime.</p>
        <LifeGoalForm required submitLabel="Save and continue" initial={pendingAnswers() ?? EMPTY_LIFE_GOAL_ANSWERS} onSave={async (answers) => {
          await saveLifeGoalProfile(userId, answers);
          clearPendingAnswers();
          setState('ready');
        }} onGiveUp={() => setState('ready')} />
      </section>
    </main>
  );
}
