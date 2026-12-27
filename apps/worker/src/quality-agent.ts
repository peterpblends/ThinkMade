import { z } from 'zod';
import { CRITERIA, type Criterion, type Judgement } from '@thinkmade/shared';
import { type CheckProblem } from './quality';
import { repetitionNotes, type RepetitionReport } from './repetition';

type Segment = { speaker: string; text: string };

/**
 * The quality agent: when an episode would otherwise be held for a person to review, an editor reads the whole
 * script with the podcast's full context and every finding so far, works out why the drafts keep failing, and
 * writes instructions for the next draft. The episode is then rewritten and reviewed again, with no person needed.
 */
export const QUALITY_AGENT_TASK = `
You are the senior editor of an audio learning podcast. A script has failed its quality review more than once, and it is your job to fix it without any person stepping in. You get the whole script, the episode's plan, the podcast's context (what the listener wants, the other episodes), the reviewer's scores and notes, the automatic checks that failed, and a strict analysis of repetition (phrases, sentences, verbal tics and words said too often, and lines lifted from earlier episodes).

Be rigorous and specific. Listeners notice every repeated phrase, every stock line and every point made twice; they notice turns that all open the same way, hosts who only agree, facts that sound invented, and an episode that never gets to anything practical.

1. Diagnose: say plainly what is wrong with this script and why the earlier rewrites did not fix it (the root causes, not the symptoms: for example "each section was written without knowing which examples earlier sections used, so the same example returns three times").
2. Decide the approach: "rewrite_sections" when the problems sit in particular sections and the rest is good; "redraft" when the problems run through the whole script (structure, flow, repetition everywhere) and patching would not fix them.
3. Write directives for the writer: short, concrete, checkable instructions that apply to the whole episode (for example "Use the hospital triage story once, in section 2 only" or "Never open a turn with 'You know'"). Every serious finding must be covered by a directive.
4. List bannedPhrases: every phrase the repetition analysis flags and every stock phrase you see, exactly as it appears, so the writer never uses it again.
5. For each section that must change (all of them for a redraft), list its problems and specific instructions for rewriting it: what to keep, what to cut, what to add, and how it should connect to the sections around it.

Keep everything true to the episode's plan, its book and the listener's request. Never ask for anything that needs a person to decide.
Shape: {"assessment": string, "rootCauses": string[], "approach": "rewrite_sections" | "redraft", "directives": string[], "bannedPhrases": string[], "sections": [{"number": n, "problems": string[], "instructions": string}]}`;

export const editorPlanSchema = z.object({
  assessment: z.string().max(3000),
  rootCauses: z.array(z.string().max(500)).max(10).default([]),
  approach: z.enum(['rewrite_sections', 'redraft']).catch('rewrite_sections'),
  directives: z.array(z.string().max(500)).max(16).default([]),
  bannedPhrases: z.array(z.string().max(120)).max(40).default([]),
  sections: z
    .array(z.object({ number: z.number().int(), problems: z.array(z.string().max(500)).max(10).default([]), instructions: z.string().max(2000).default('') }))
    .max(30)
    .default([]),
});
export type EditorPlan = z.infer<typeof editorPlanSchema>;

/** What the writer is told for every section of the next draft. */
export interface EditorDirectives {
  instruction: string;
  assessment: string;
  directives: string[];
  bannedPhrases: string[];
}

/** The script for the editor, shortened evenly (each section keeps its start and end) to fit the model's request limit. */
export function scriptForEditor(sections: Array<{ heading: string; segments: Segment[] }>, maxWords: number, nameFor: (id: string) => string) {
  const total = sections.reduce((n, s) => n + s.segments.reduce((m, x) => m + x.text.split(/\s+/).length, 0), 0);
  const share = total > maxWords ? maxWords / total : 1;
  return sections.map((s, i) => {
    const lines = s.segments.map((x) => `${nameFor(x.speaker)}: ${x.text}`);
    if (share >= 1) return { number: i + 1, heading: s.heading, text: lines.join('\n') };
    const words = lines.join('\n').split(/(\s+)/);
    const keep = Math.max(80, Math.floor((words.length / 2) * share));
    const head = words.slice(0, keep).join('');
    const tail = words.slice(-keep).join('');
    return { number: i + 1, heading: s.heading, text: `${head}\n[… middle of the section left out for length …]\n${tail}`, shortened: true };
  });
}

/** How good a draft is, to keep the best one: the lowest criterion matters most, then the average, minus problems found. */
export function draftScore(scores: Judgement['scores'], checks: CheckProblem[], repetition: RepetitionReport): number {
  const values = CRITERIA.map((c) => scores[c as Criterion] ?? 3);
  const min = Math.min(...values);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return min * 10 + mean * 4 - checks.length * 3 - repetition.score;
}

/** Problems that mean a script must never be recorded as it is, however good the rest is. */
const BLOCKING: ReadonlyArray<CheckProblem['code']> = ['uncast_speaker', 'wrong_identity', 'wrong_speaker', 'ai_mention', 'unspeakable', 'too_short'];

/**
 * After the editor's rounds, with no person to ask: record the best draft when it is close to the standard
 * (no blocking problem, nothing more than a point under the bar, and no severe repetition); otherwise the
 * episode can't be made well enough and is marked failed, so the listener can have it made again.
 */
export function finalDecision(best: { scores: Judgement['scores']; checks: CheckProblem[]; repetition: RepetitionReport }, minScore: number): { record: boolean; reason: string } {
  const blocking = best.checks.filter((c) => BLOCKING.includes(c.code));
  if (blocking.length) return { record: false, reason: `It still has problems that would be heard: ${blocking.map((c) => c.message).join(' ')}` };
  const low = CRITERIA.filter((c) => (best.scores[c as Criterion] ?? 0) < minScore - 1);
  if (low.length) return { record: false, reason: `It is still well below standard on ${low.join(', ')}.` };
  if (best.repetition.findings.some((f) => f.severe)) return { record: false, reason: `It still repeats itself: ${repetitionNotes(best.repetition, 3).join(' ')}` };
  return { record: true, reason: 'The best draft is close to the standard with nothing a listener would trip over; recorded without a person.' };
}

/**
 * Whether a newly reviewed draft should replace the best one kept so far: a draft that could be recorded beats
 * one that couldn't (too short, a wrong speaker, severe repetition...), whatever their scores; between two of
 * the same kind, the higher score wins. Otherwise an unrecordable draft with a good score shuts out a
 * slightly lower-scoring one that could have been recorded.
 */
export function betterDraft(candidate: { score: number; scores: Judgement['scores']; checks: CheckProblem[]; repetition: RepetitionReport }, best: typeof candidate | undefined, minScore: number): boolean {
  if (!best) return true;
  const a = finalDecision(candidate, minScore).record;
  const b = finalDecision(best, minScore).record;
  return a !== b ? a : candidate.score > best.score;
}

/** The editor's directives, merged with earlier rounds' (newest first), for the writer. */
export function mergeDirectives(previous: EditorDirectives | undefined, plan: EditorPlan, repetition: RepetitionReport): EditorDirectives {
  const flagged = repetition.findings.filter((f) => f.kind !== 'low_variety' && f.kind !== 'overused_word').map((f) => f.text);
  return {
    instruction: 'A senior editor reviewed the earlier drafts of this episode. Follow every directive, never use any of the banned phrases (or close variants), and never repeat a point, example, story or sentence you have already used.',
    assessment: plan.assessment,
    directives: [...new Set([...plan.directives, ...(previous?.directives ?? [])])].slice(0, 20),
    bannedPhrases: [...new Set([...plan.bannedPhrases, ...flagged, ...(previous?.bannedPhrases ?? [])].map((p) => p.trim()).filter((p) => p.length >= 3))].slice(0, 60),
  };
}
