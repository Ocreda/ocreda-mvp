/**
 * The ready-made vaults a new person can start with, so nobody opens an empty
 * app (PDF item 2). Their notes ship with the app: no account or share link
 * is behind them (Dec 29). To add or change one:
 *   1. Put its notes in vaults/<name>/, one Markdown file per note.
 *   2. List it below. The folder is found by `name`.
 *   3. Run `npm run build:vaults`.
 *
 * Whoever picks one gets a copy in a vault of that name. People who have it
 * already keep the notes they got.
 */
export type StarterVault = {
  /** Never change it: it tells whether someone has this vault. Must begin with STARTER_ID_PREFIX. */
  id: string;
  slug: string; name: string; description: string;
  /** Example answers to "What's on your mind?" that reliably bring up this vault's notes. Try each one before adding it. */
  thoughts: string[];
};

/** Stands where a sharer's account id would be. The database checks it too (add_starter_vault). */
const STARTER_ID_PREFIX = '00000000-0000-4000-9000-';
export const isStarterVaultId = (sharerId: string | null | undefined): boolean => Boolean(sharerId?.startsWith(STARTER_ID_PREFIX));

/** Every example thought was tried against its vault (Dec 29). */
export const STARTER_VAULTS: StarterVault[] = [
  {
    id: '00000000-0000-4000-9000-000000000001', slug: 'marcus-aurelius', name: 'Marcus Aurelius',
    description: 'Roman emperor. 100 notes on staying calm, difficult people and doing your duty.',
    thoughts: [
      'Someone at work took credit for my idea in front of everyone, and I can’t stop being angry about it.',
      'I keep hitting snooze. I know what I should do in the morning, but I can’t make myself get out of bed.',
      'I worry all the time about what other people think of me, even people I don’t respect.',
    ],
  },
  {
    id: '00000000-0000-4000-9000-000000000002', slug: 'benjamin-franklin', name: 'Benjamin Franklin',
    description: 'Printer and inventor. 100 notes on habits, money, persuasion and learning.',
    thoughts: [
      'Every time I try to convince my friends of something, it turns into an argument and nobody changes their mind.',
      'I have a big decision to make and I keep going back and forth, because both sides have good reasons.',
      'I want to build better habits, but I try to change everything at once and give up after a week.',
    ],
  },
  {
    id: '00000000-0000-4000-9000-000000000003', slug: 'leonardo-da-vinci', name: 'Leonardo da Vinci',
    description: 'Painter and inventor. 100 notes on curiosity, observation and unfinished work.',
    thoughts: [
      'I start so many projects and hardly finish any of them. I get curious about the next thing and move on.',
      'I’ve been staring at the same piece of work for days and I can’t tell anymore what’s wrong with it.',
      'I’m over forty and want to learn something completely new, but I feel like it’s too late for me.',
    ],
  },
  {
    id: '00000000-0000-4000-9000-000000000004', slug: 'charles-darwin', name: 'Charles Darwin',
    description: 'Naturalist. 100 notes on patient work, doubt and changing your mind.',
    thoughts: [
      'I’ve been working on an idea for years, but I’m scared to show anyone because they’ll tear it apart.',
      'I work ten hours a day and feel busy the whole time, but I’m not getting much real work done.',
      'I found something that goes against what I believe, and I’m tempted to ignore it.',
    ],
  },
  {
    id: '00000000-0000-4000-9000-000000000005', slug: 'kat', name: 'Kat',
    description: '100 notes from the founder of a restaurant software startup, on customers, money, hiring and doubt.',
    thoughts: [
      'Everyone I show my product to says they love it, but nobody has actually paid for it yet.',
      'I need to let someone on my team go, and I keep putting off the conversation.',
      'I think my price is too low, but I’m afraid I’ll lose customers if I raise it.',
    ],
  },
  {
    id: '00000000-0000-4000-9000-000000000006', slug: 'jason', name: 'Jason',
    description: '100 notes from a marketer with a small studio, on clear messages, ads and clients.',
    thoughts: [
      'We’re spending money on ads for my small business, but hardly anyone is buying.',
      'I can’t decide what to put on our homepage, because we do so many things well.',
      'I feel awkward posting about my own work online. It feels like bragging.',
    ],
  },
  {
    id: '00000000-0000-4000-9000-000000000007', slug: 'jose-viteri', name: 'Jose Viteri',
    description: '124 notes in Spanish on great traders and the psychology of trading.',
    thoughts: [
      'Hoy perdí dinero en una operación y enseguida abrí otra más grande para recuperarlo.',
      'Tengo un plan de trading, pero cuando llega el momento de entrar me da miedo y no hago nada.',
      'Cada vez que pierdo en una operación siento que no valgo nada como persona.',
    ],
  },
];

export const starterVaultById = (id: string): StarterVault | undefined => STARTER_VAULTS.find((vault) => vault.id === id);

/** The same, for the sample notes. Each was tried against them (Dec 28). */
export const SAMPLE_THOUGHTS = [
  'I keep putting off a big project. Every time I sit down to start, I end up doing something else.',
  'I want to quit my job and start something of my own, but I’m scared I’ll regret it.',
  'We’re behind at work, so my plan is to add two more people to the project to catch up.',
];
