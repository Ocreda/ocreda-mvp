'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * What a retrieval looks like, on the welcome page: one invented example of
 * each kind of card, about things anyone has been through. Names and colors
 * follow the app's own cards (DESIGN_TONES in app/page.tsx). They change by
 * themselves, and the dots or a swipe move between them. The clock starts over
 * after every move, and stops while someone points at or tabs into an example,
 * or has asked their device for less motion.
 */
type Example = {
  kind: string; ink: string; soft: string; tint: string;
  /** What the dot is about, for screen readers. */
  topic: string;
  title: string; writing: string;
  /** Where the older words come from. */
  from: string; quotes: string[]; why: string;
};

const EXAMPLES: Example[] = [
  {
    kind: 'Contradiction', ink: '#B42318', soft: '#F2B8B5', tint: '#FCE9E8', topic: 'a job offer',
    title: 'The offer', writing: 'I’m going to say yes to the manager job. It’s a lot more money.',
    from: 'Ocreda brings up your note from March',
    quotes: ['I never want to manage people again. I miss making things.'],
    why: 'You’re about to say yes to the thing you wanted to get away from.',
  },
  {
    kind: 'Pattern', ink: '#8A6800', soft: '#EBD58A', tint: '#FDF7DE', topic: 'a relationship',
    title: 'Another fight', writing: 'Sam and I argued about the dishes again tonight.',
    from: 'Ocreda brings up two notes from this year',
    quotes: ['Got home at nine, then snapped at Sam over nothing.', 'Long week. We fought about the laundry.'],
    why: 'Your arguments tend to come after long days at work. It may not be about the dishes.',
  },
  {
    kind: 'Solution', ink: '#3B66D6', soft: '#B9CBF5', tint: '#E9EFFD', topic: 'sleep',
    title: 'Awake again', writing: 'It’s 2am and I can’t sleep. My head won’t stop going over tomorrow.',
    from: 'Ocreda brings up your note from last winter',
    quotes: ['Wrote tomorrow’s list before bed and was asleep in ten minutes.'],
    why: 'You’ve had this problem before, and you already found what works.',
  },
  {
    kind: 'Helps', ink: '#2E7D4F', soft: '#A8D5BA', tint: '#E5F2EA', topic: 'a friend who is grieving',
    title: 'Ana’s mom', writing: 'Ana’s mom died and I have no idea what to say to her.',
    from: 'Ocreda brings up your note from two years ago',
    quotes: ['When Grandpa died, nobody’s words helped much. The people who showed up with food did.'],
    why: 'You’ve been where Ana is. You know what helped.',
  },
  {
    kind: 'Extension', ink: '#7B4FC9', soft: '#D8CBF4', tint: '#F4EFFC', topic: 'a new habit',
    title: 'Running', writing: 'This time I’m going to stick with running, three mornings a week.',
    from: 'Ocreda brings up your note from June',
    quotes: ['I only keep a habit when someone is waiting for me.'],
    why: 'It adds the missing piece to your plan: find someone to run with.',
  },
];

const SWITCH_AFTER_MS = 7000;

export default function WelcomeExamples() {
  const trackRef = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(0);

  const show = (index: number) => {
    const track = trackRef.current;
    if (!track) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    track.scrollTo({ left: index * track.clientWidth, behavior: still ? 'auto' : 'smooth' });
  };

  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (held || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timer = window.setInterval(() => { if (!document.hidden) show((current + 1) % EXAMPLES.length); }, SWITCH_AFTER_MS);
    return () => window.clearInterval(timer);
  }, [current, held]);

  return (
    <section onFocus={(event) => { if (event.target.matches(':focus-visible')) setHeld(true); }} onBlur={() => setHeld(false)} aria-label="Examples of what Ocreda brings up">
      <div onPointerEnter={(event) => { if (event.pointerType === 'mouse') setHeld(true); }} onPointerLeave={() => setHeld(false)} className="overflow-hidden rounded-2xl border border-[#e6e7eb] bg-white shadow-[0_12px_40px_rgba(20,20,30,0.08)]">
        <div ref={trackRef} onScroll={(event) => setCurrent(Math.round(event.currentTarget.scrollLeft / event.currentTarget.clientWidth))}
          className="flex snap-x snap-mandatory overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {EXAMPLES.map((example) => (
            <figure key={example.kind} aria-label={`${example.kind}: ${example.topic}`} className="flex w-full shrink-0 snap-center snap-always flex-col md:grid md:grid-cols-2">
              <div className="p-6">
                <p className="text-xs text-[#6b6b73]">You’re writing today</p>
                <p className="mt-3 text-[17px] font-semibold text-[#222]">{example.title}</p>
                <p className="mt-2 rounded px-2 py-1.5 text-[15px] leading-relaxed text-[#333]" style={{ background: example.tint }}>{example.writing}</p>
              </div>
              <div className="flex-1 border-t border-[#ececef] bg-[#f6f6f8] p-6 md:border-l md:border-t-0">
                <p className="text-xs text-[#6b6b73]">{example.from}</p>
                <div className="mt-3 rounded-xl border bg-white p-4" style={{ borderColor: example.soft }}>
                  <p className="text-xs font-semibold" style={{ color: example.ink }}>{example.kind}</p>
                  {example.quotes.map((quote) => <p key={quote} className="mt-1.5 text-[15px] font-medium leading-relaxed text-[#222]">“{quote}”</p>)}
                  <p className="mt-2 text-sm leading-relaxed text-[#5d5d66]">{example.why}</p>
                </div>
              </div>
            </figure>
          ))}
        </div>
      </div>
      <div className="mt-3 flex justify-center">
        {EXAMPLES.map((example, index) => (
          <button key={example.kind} type="button" onClick={() => show(index)} aria-label={`Example ${index + 1} of ${EXAMPLES.length}: ${example.kind}, ${example.topic}`} aria-current={index === current}
            className="group flex h-10 w-9 items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#477bea]">
            <span className={`h-2.5 rounded-full transition-all ${index === current ? 'w-6 bg-[#477bea]' : 'w-2.5 bg-[#c3c6ce] group-hover:bg-[#8f939d]'}`} />
          </button>
        ))}
      </div>
    </section>
  );
}
