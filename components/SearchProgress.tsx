'use client';

import { useEffect, useRef, useState } from 'react';
import type { RelevanceProgress } from '@/lib/types';

/**
 * How a running search looks: a constellation that draws itself clockwise
 * around the note being searched. It moves only on what the server reports
 * (the note read, each reader finishing, suggestions being written), and never
 * says how many notes or readers there are (PDF item 16, Dec 21).
 */

const READ_NOTE = 0.1;
const READERS_DONE = 0.82;

/** How far the search has really got, 0 to 1. Writing the suggestions is the last stretch. */
function searchFraction(progress: RelevanceProgress | null): number {
  if (!progress) return 0.03;
  if (!progress.agents_total) return READ_NOTE;
  return READ_NOTE + (READERS_DONE - READ_NOTE) * Math.min(1, progress.agents_done / progress.agents_total);
}

function searchStage(progress: RelevanceProgress | null): string {
  if (!progress) return 'Reading your note';
  if (progress.agents_total > 0 && progress.agents_done >= progress.agents_total) return 'Working out what helps';
  return 'Looking through your notes';
}

/** Glides to each new value, so several readers finishing at once still draw one point after another. */
function useGlide(target: number): number {
  const [value, setValue] = useState(target);
  const shown = useRef(target);
  useEffect(() => {
    const show = (next: number) => { shown.current = next; setValue(next); };
    // A new search starts over rather than winding back.
    if (target <= shown.current || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { show(target); return; }
    let last = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const gap = target - shown.current;
      if (gap < 0.002) { show(target); return; }
      show(shown.current + gap * (1 - Math.exp(-Math.max(0, now - last) / 420)));
      last = now;
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return value;
}

/** The small ring beside "Searching your notes", for the button and the phone's bar. */
export function SearchRing({ progress, className = 'h-4 w-4' }: { progress: RelevanceProgress | null; className?: string }) {
  const value = useGlide(searchFraction(progress));
  return <svg viewBox="0 0 20 20" className={className} fill="none" stroke="currentColor" strokeWidth="2.6" aria-hidden="true">
    <circle cx="10" cy="10" r="8" opacity="0.32" />
    <circle cx="10" cy="10" r="8" strokeLinecap="round" pathLength={1} strokeDasharray={`${value} 1`} transform="rotate(-90 10 10)" />
  </svg>;
}

// Points clockwise from the top. Their number is the drawing's own; it says
// nothing about how many notes are read.
const CENTER = { x: 120, y: 106 };
const POINTS = [[0, 80, 3.2], [27, 92, 2.4], [56, 78, 3.6], [84, 96, 2.6], [112, 80, 3], [141, 90, 2.4], [172, 76, 3.6], [203, 92, 2.6], [232, 78, 3], [262, 96, 2.4], [291, 80, 3.4], [326, 93, 2.6]]
  .map(([degrees, radius, size]) => {
    const angle = (degrees - 90) * Math.PI / 180;
    // Rounded, so the server and the browser print the same numbers.
    return { x: +(CENTER.x + radius * Math.cos(angle)).toFixed(1), y: +(CENTER.y + radius * Math.sin(angle)).toFixed(1), size };
  });
/** The points that link to the note as related notes turn up, one each, up to these five. */
const LINKED = [2, 0, 4, 6, 8];

/** The panel while a search runs. */
export function SearchConstellation({ progress, compact = false }: { progress: RelevanceProgress | null; compact?: boolean }) {
  const target = searchFraction(progress);
  const value = useGlide(target);
  const drawn = value * POINTS.length;
  const reached = Math.floor(drawn);
  const lit = (index: number) => index <= drawn;
  const links = LINKED.slice(0, progress?.matches ?? 0).filter(lit);
  const stage = searchStage(progress);

  return <div className={`flex flex-col items-center justify-center text-center ${compact ? 'min-h-[260px]' : 'min-h-[420px]'}`}>
    <div role="progressbar" aria-label="Searching your notes" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(target * 100)} aria-valuetext={stage}>
      <svg viewBox="0 0 240 212" className={compact ? 'h-[190px] w-[215px]' : 'h-[265px] w-[300px]'} aria-hidden="true">
        {POINTS.map((point, index) => {
          const next = POINTS[(index + 1) % POINTS.length];
          const part = Math.min(1, Math.max(0, drawn - index));
          return <g key={index} strokeLinecap="round">
            <line x1={point.x} y1={point.y} x2={next.x} y2={next.y} stroke="#E1E1E6" strokeWidth="1.2" />
            {part > 0 && <line x1={point.x} y1={point.y} x2={point.x + (next.x - point.x) * part} y2={point.y + (next.y - point.y) * part} stroke="#477BEA" strokeWidth="1.8" />}
          </g>;
        })}
        {links.map((index) => <line key={index} x1={POINTS[index].x} y1={POINTS[index].y} x2={CENTER.x} y2={CENTER.y} pathLength={1} stroke="#A9C3FF" strokeWidth="1.4" className="ocreda-link-in" />)}
        {POINTS.map((point, index) => <g key={index}>
          {index === reached && <circle cx={point.x} cy={point.y} r={point.size + 1.5} fill="#477BEA" className="ocreda-star-pulse" />}
          {links.includes(index) && <circle cx={point.x} cy={point.y} r={point.size + 5} fill="#477BEA" opacity="0.16" />}
          <circle cx={point.x} cy={point.y} r={lit(index) ? point.size + 1 : point.size} fill={lit(index) ? '#477BEA' : '#CDCDD4'} className="transition-[fill,r] duration-500" />
        </g>)}
        {/* The note being searched. */}
        <circle cx={CENTER.x} cy={CENTER.y} r="30" fill="#477BEA" className="ocreda-note-breathe" />
        <rect x={CENTER.x - 15} y={CENTER.y - 18} width="30" height="36" rx="6" fill="#fff" stroke="#477BEA" strokeWidth="1.8" />
        <path d={`M${CENTER.x - 8} ${CENTER.y - 8}h16M${CENTER.x - 8} ${CENTER.y}h16M${CENTER.x - 8} ${CENTER.y + 8}h9`} stroke="#A9C3FF" strokeWidth="2.2" strokeLinecap="round" />
      </svg>
    </div>
    <p key={stage} role="status" className="animate-ocreda-fade-up mt-3 text-[14px] text-[#55555B]">{stage}</p>
  </div>;
}
