const STEPS = [
  { title: 'Write notes as you go', text: 'Ideas, lessons, things you read. No folders or tags to keep up.' },
  { title: 'Your notes come back to you', text: 'While you write, Ocreda brings up the older notes that matter to what you are working on.' },
  { title: 'See how they connect', text: 'It shows where a note supports, extends or contradicts another, in your own words.' },
];

/** The three steps, on the welcome page and on shared links. */
export default function HowItWorks() {
  return (
    <ol className="grid gap-4 sm:grid-cols-3">
      {STEPS.map((step, index) => (
        <li key={step.title}>
          <div className="flex h-6 w-6 items-center justify-center rounded-full bg-[#eef2ff] text-xs font-semibold text-[#477bea]">{index + 1}</div>
          <h3 className="mt-2 text-sm font-medium text-[#222]">{step.title}</h3>
          <p className="mt-1 text-sm leading-relaxed text-[#777]">{step.text}</p>
        </li>
      ))}
    </ol>
  );
}
