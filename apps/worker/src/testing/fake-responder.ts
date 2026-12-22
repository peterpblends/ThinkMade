import { textOf, type ChatMessage } from '@thinkmade/ai';

const POOL = [
  ['opportunity-cost', 'Opportunity Cost', 'The value of the best alternative you give up when you choose.'],
  ['second-order-thinking', 'Second-Order Thinking', 'Asking what happens after the obvious first consequence.'],
  ['theory-of-constraints', 'Theory of Constraints', 'A system’s output is limited by its tightest bottleneck.'],
  ['inversion', 'Inversion', 'Solve a problem by asking how to guarantee failure, then avoid that.'],
  ['circle-of-competence', 'Circle of Competence', 'Know the boundaries of what you genuinely understand.'],
  ['first-principles', 'First Principles Thinking', 'Rebuild a problem from its fundamental truths.'],
  ['margin-of-safety', 'Margin of Safety', 'Leave room for error between plan and reality.'],
  ['feedback-loops', 'Feedback Loops', 'Outputs that circle back to amplify or dampen a system.'],
  ['incentives', 'Incentives', 'People respond to how they are rewarded and penalised.'],
  ['map-is-not-the-territory', 'The Map Is Not the Territory', 'Models simplify reality and can mislead.'],
  ['hanlons-razor', 'Hanlon’s Razor', 'Do not attribute to malice what is explained by error.'],
  ['regression-to-the-mean', 'Regression to the Mean', 'Extreme results tend to be followed by ordinary ones.'],
] as const;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test fixture reads arbitrary stage input
export function inputOf(messages: ChatMessage[]): Record<string, any> {
  const content = messages.find((m) => m.role === 'user')?.content ?? '';
  const text = typeof content === 'string' ? content : (content.find((p) => p.type === 'text') as { text: string } | undefined)?.text ?? '';
  const i = text.indexOf('INPUT:');
  return i >= 0 ? JSON.parse(text.slice(i + 6)) : {};
}

// Word lists of different prime lengths, combined so no phrase of four or more words comes back and no word is
// leaned on: the scripted podcast passes the strict repetition check the way a well-written one does.
const OPENERS = 'Picture|Consider|Remember|Take|Notice|Think about|Look at|Imagine|Recall|Watch|Ask about|Start with|Compare|Follow|Weigh|Revisit|Question|Describe|Sketch'.split('|');
const WHO = 'a nurse|my neighbour|one founder|a pilot|our editor|a teacher|some farmer|that baker|a surveyor|my cousin|a chemist|one ranger|a tailor|our auditor|a sailor|one painter|a mechanic|that broker|a librarian|one dancer|a jeweller|our plumber|a referee|one gardener|a translator|that potter|a courier|our curator|a geologist|one violinist|a carpenter'.split('|');
const DOING = 'pricing|delaying|splitting|testing|ranking|mapping|trimming|doubling|pausing|funding|staffing|rescheduling|declining|bundling|outsourcing|scaling|piloting|merging|renaming|automating|shelving|reviewing|auditing|sequencing|hedging|forecasting|budgeting|drafting|negotiating|prototyping|simplifying|tracking|chunking|pruning|batching|swapping|reframing'.split('|');
const WHAT = 'two offers|a shipment|three bids|spare capacity|an orchard|weekend shifts|its roadmap|old inventory|a lease|holiday cover|their pricing|a backlog|new hires|one supplier|loose ends|a renovation|seasonal demand|a festival|night routes|software licences|grant money'.split('|');
const WHEN = 'before winter|after lunch|during harvest|on Tuesday|at dawn|mid-season|by Friday|last spring|in March|overnight|this quarter|next month|at closing|on deadline|around payday|after inspection|during audits|before launch|at midnight|in autumn|on weekends|after storms|during exams'.split('|');
const WHY = 'because cash ran short|since rain arrived early|when prices jumped|as rivals moved first|once costs doubled|after customers complained|while staff were away|though nobody asked|so margins held|until demand settled|whenever trucks stalled|unless partners agreed|because rules changed'.split('|');

let sentenceCounter = 0;
/** Distinct, varied sentences (so the repetition check passes) of roughly `target` words. */
function words(target: number): string {
  const out: string[] = [];
  let n = 0;
  while (n < target) {
    const k = sentenceCounter++;
    const pick = (list: string[], stride: number) => list[(k * stride) % list.length]!;
    const s = `${pick(OPENERS, 1)} ${pick(WHO, 7)} ${pick(DOING, 5)} ${pick(WHAT, 11)} ${pick(WHEN, 3)} ${pick(WHY, 4)}.`;
    out.push(s);
    n += s.split(' ').length;
  }
  return out.join(' ');
}

const STOPWORDS = new Set(['why', 'do', 'does', 'my', 'our', 'the', 'a', 'an', 'how', 'i', 'can', 'to', 'in', 'of', 'and', 'is', 'me', 'help', 'with', 'what', 'about']);
/** A lower-case keyword paraphrase, as a real model would summarise rather than quote. */
function keywords(q: string): string {
  return q.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w && !STOPWORDS.has(w)).slice(0, 8).join(' ') || 'this question';
}

/**
 * Deterministic model for tests and offline demos. It reads the STAGE marker and INPUT block and returns
 * well-formed JSON for that stage, including one unverifiable book per model so verification is exercised.
 */
export function fakeResponder(messages: ChatMessage[]): string {
  const system = textOf(messages.find((m) => m.role === 'system')?.content ?? '');
  const stage = system.match(/^STAGE: (\w+)/)?.[1];
  const inp = inputOf(messages);
  switch (stage) {
    case 'understand':
      return JSON.stringify({
        objective: `Learn to think clearly about: ${String(inp.question || 'the topic').slice(0, 200)}`,
        context: 'Asked in their own words.',
        audience: 'A thoughtful professional',
        keyQuestions: ['What am I missing?', 'What should I do first?'],
        evidence: inp.question ? [String(inp.question).slice(0, 200)] : [],
        assumptions: ['They want practical steps they can use this week.'],
        seriesTitle: 'Thinking It Through',
        seriesDescription: `A short series on the mental models behind ${keywords(String(inp.question ?? ''))}, drawn from the best books on each.`,
      });
    case 'select_models': {
      const covered: string[] = inp.coveredModels ?? [];
      // Explore alone means only models the listener hasn't covered; with deepen or reinforce, covered ones too.
      const modes: string[] = inp.learningModes ?? [inp.learningMode ?? 'explore'];
      const pool = modes.every((m) => m === 'explore') ? POOL.filter(([s]) => !covered.includes(s)) : POOL;
      return JSON.stringify({
        models: pool.slice(0, inp.count ?? 3).map(([slug, name, summary], i) => ({ name, slug, summary, category: 'decision-making', relevance: 'Directly useful for the objective.', score: 0.95 - i * 0.05 })),
      });
    }
    case 'translate': {
      // Marks text as translated, keeping the structure, so tests can tell a translation from the original.
      const tag = `[${String(inp.targetLanguage ?? '?').split(' ')[0]}]`;
      if (Array.isArray(inp.segments)) return JSON.stringify({ segments: inp.segments.map((s: { speaker: string; text: string }) => ({ speaker: s.speaker, text: `${tag} ${s.text}` })) });
      return JSON.stringify({
        series: { title: `${tag} ${inp.series?.title ?? ''}`, description: `${tag} ${inp.series?.description ?? ''}` },
        episodes: (inp.episodes ?? []).map((e: Record<string, unknown>) => ({ ...e, title: `${tag} ${String(e.title)}`, description: `${tag} ${String(e.description)}` })),
      });
    }
    case 'research':
      return JSON.stringify({
        models: (inp.models ?? []).map((m: { slug: string; name: string }) => ({
          slug: m.slug,
          books: [
            { title: `The Book of ${m.name}`, author: 'Ada Author', why: 'The standard introduction.' },
            { title: 'Totally Invented Title', author: 'Nobody Real', why: 'Should be rejected by verification.' },
          ],
          related: [{ name: 'Inversion', relation: 'complementary' }],
        })),
      });
    case 'plan':
      // The automatic quality editor (it runs on the plan stage's model).
      if (inp.editorReview) return JSON.stringify(fakeEditor(inp));
      return JSON.stringify({
        episodes: (inp.episodes ?? []).map((e: { number: number; primaryModelSlug: string; sections: number }) => ({
          number: e.number,
          title: `Episode ${e.number}: ${e.primaryModelSlug.replace(/-/g, ' ')}`,
          description: `How ${e.primaryModelSlug.replace(/-/g, ' ')} helps with the question.`,
          primaryModelSlug: e.primaryModelSlug,
          supportingModelSlugs: [],
          learningObjective: 'Understand the model, notice when it applies, and use it on a real decision.',
          outcomes: {
            thinking: 'Explain the model and why it works, including its limits.',
            seeing: 'Spot the signals that this model is relevant.',
            doing: 'Apply it step by step to a current decision.',
          },
          keyTakeaways: ['Name the real alternative.', 'Put a rough value on it.'],
          examples: [{ title: 'Two projects, one budget', kind: 'hypothetical', summary: 'A team weighs two projects.' }],
          sections: Array.from({ length: e.sections }, (_, i) => ({ heading: `Part ${i + 1}`, goal: 'Teach, show and practise the model.' })),
        })),
      });
    case 'script': {
      const ids: string[] = inp.format === 'single' ? ['A'] : (inp.hosts ?? [{ speaker: 'A' }, { speaker: 'B' }]).map((h: { speaker: string }) => h.speaker);
      const total = Number(inp.targetWords ?? 100);
      const turns = Math.max(2, Math.round(total / 40));
      const per = Math.max(8, Math.round(total / turns));
      // Like a real conversation, turns vary: longer stories between quick reactions (same total length).
      const segments = Array.from({ length: Math.max(turns, ids.length) }, (_, i) => ({ speaker: ids[i % ids.length], text: words(Math.max(4, Math.round(per * [1.5, 0.5, 1.2, 0.8][i % 4]!))) }));
      // The app's name in the welcome and the goodbye, when asked for.
      if (inp.brand && inp.isFirstSection && !inp.continueFrom) segments.unshift({ speaker: ids[0], text: `Welcome to ${inp.brand}.` });
      if (inp.brand && inp.isLastSection) segments.push({ speaker: ids[0], text: `Thanks for listening to ${inp.brand}.` });
      return JSON.stringify({
        segments,
        summary: `Covered ${inp.section?.heading ?? 'a section'}.`,
      });
    }
    case 'validate':
      return JSON.stringify(fakeValidation(inp));
    case 'vision':
      return JSON.stringify({
        summary: 'A workstation with materials stacked beside it.',
        visibleEvidence: ['Boxes are queued at one station', 'Two people are working'],
        assumptions: ['The queue may mean this station is the bottleneck'],
        visibleText: '',
      });
    case 'planner': {
      // Asks one clarifying question, then (once the listener has answered) sets up the podcast.
      const turns = messages.filter((m) => m.role === 'user').length;
      return turns < 2
        ? 'Got it. What would you most like to be able to do differently once you have listened?\nSETTINGS: {}'
        : 'Great, I have set up three short episodes with two hosts to help you decide with more confidence.\nSETTINGS: {"brief": "I want to make better decisions under pressure at work.", "episodes": 3, "lengthMinutes": 10, "speakerFormat": "two_hosts", "learningMode": "deepen", "ready": true}';
    }
    case 'coach':
      return 'Start by naming the alternative you are giving up, then estimate its value. What would you be giving up here?';
    default:
      return '{}';
  }
}

/** The quality editor's plan; overridable by tests. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test fixture reads arbitrary stage input
export let fakeEditor = (_inp: any): Record<string, unknown> => ({
  assessment: 'The same phrases come back in every section and the examples repeat.',
  rootCauses: ['Each section was written without knowing which examples the others used.'],
  approach: 'rewrite_sections',
  directives: ['Use each example once.', 'Never open a turn with "You know".'],
  bannedPhrases: ['you know what'],
  sections: [{ number: 1, problems: ['Repeats the opening example.'], instructions: 'Replace the repeated example with a new one.' }],
});
export function setFakeEditor(fn: typeof fakeEditor) {
  fakeEditor = fn;
}

/** Overridable by tests that need a failing quality check. */
export let fakeValidation = (_inp: unknown) => ({
  scores: { model: 5, thinking: 5, seeing: 5, doing: 5, flow: 5, accuracy: 5, sources: 5, repetition: 5 },
  passed: true,
  problems: [] as string[],
  revisionNotes: '',
});
export function setFakeValidation(fn: typeof fakeValidation) {
  fakeValidation = fn;
}

/** Book verifier for tests: anything except the deliberately invented title verifies. */
export async function fakeVerifyBook(claim: { title: string; author: string }) {
  if (/invented/i.test(claim.title)) return { verified: false as const, reason: 'no_match' as const };
  return { verified: true as const, via: 'openlibrary' as const, title: claim.title, authors: [claim.author], year: 2001, openLibraryId: `/works/OL${claim.title.length}${claim.author.length}W` };
}
