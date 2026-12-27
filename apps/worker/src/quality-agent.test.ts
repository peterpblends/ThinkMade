import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@thinkmade/db';
import type { ChatMessage } from '@thinkmade/ai';
import { runNextJob, sendHeldEpisodesToEditor } from './index';
import { betterDraft, draftScore, finalDecision, mergeDirectives, scriptForEditor } from './quality-agent';
import { repetitionReport } from './repetition';
import { fakeResponder, setFakeEditor, setFakeValidation } from './testing/fake-responder';
import { makeWorld } from './testing/fixtures';

const PASS = { scores: { model: 5, thinking: 5, seeing: 5, doing: 5, flow: 5, accuracy: 5, sources: 5, repetition: 5 }, passed: true, problems: [] as string[], sectionsToRevise: [] as number[], revisionNotes: '' };
const fail = (scores: Record<string, number>, problem = 'The same example comes back three times.') => ({ scores: { ...PASS.scores, ...scores }, passed: false, problems: [problem], sectionsToRevise: [1], revisionNotes: 'Use each example once.' });

// Varied sentences with no repeated phrases, so the strict repetition check passes on a good script.
const ADJ = 'quiet bold careful rapid steady curious honest patient eager modest brisk gentle sharp clever humble lively calm keen frank vivid nimble prudent sober tidy warm loyal witty brave fair firm plain proud rare deft agile fresh noble'.split(' ');
const NOUN = 'manager teacher pilot nurse farmer writer founder coach baker driver analyst editor builder chemist doctor sailor painter tailor planner scout ranger artist auditor broker clerk dancer farmer2 grocer hunter jeweller keeper lawyer mason miner nanny officer porter'.split(' ');
const VERB = 'weighs tests sketches checks traces measures compares questions ranks maps reviews frames splits counts probes sorts plots revisits challenges notes tallies prices audits drafts rehearses predicts revises verifies charts studies'.split(' ');
const OBJ = 'the budget a deadline each option the backlog a rumour the forecast two offers the queue a hunch the shortlist the pipeline a contract the roster the timeline a request the estimate three risks the agenda a proposal the margins'.split(' and ').join(' ').split(/(?<=budget|deadline|option|backlog|rumour|forecast|offers|queue|hunch|shortlist|pipeline|contract|roster|timeline|request|estimate|risks|agenda|proposal|margins) /);
const TAIL = 'before lunch|after the meeting|on Tuesday|during the review|with a colleague|in the hallway|over coffee|at the warehouse|before the launch|after a setback|in the evening|on the train|at the clinic|in the garden|during a storm|at the market|before winter|after the audit|on a call|at the airport|in the library|near the river|on the weekend'.split('|');
let k = 0;
const sentence = () => {
  const i = k++;
  return `The ${ADJ[i % ADJ.length]} ${NOUN[(i * 7) % NOUN.length]} ${VERB[(i * 3) % VERB.length]} ${OBJ[(i * 5) % OBJ.length]} ${TAIL[(i * 11) % TAIL.length]}.`;
};
function natural(messages: ChatMessage[]) {
  const out = fakeResponder(messages);
  if (!String(messages[0]!.content).startsWith('STAGE: script')) return out;
  const parsed = JSON.parse(out) as { segments: Array<{ speaker: string; text: string }> };
  parsed.segments = parsed.segments.map((s) => ({ ...s, text: Array.from({ length: Math.max(1, Math.round(s.text.split(' ').length / 9)) }, sentence).join(' ') }));
  return JSON.stringify(parsed);
}

let world: Awaited<ReturnType<typeof makeWorld>> | undefined;
afterEach(async () => {
  await world?.handle.close();
  world = undefined;
  setFakeValidation(() => PASS);
});

describe('the automatic quality editor (feature on)', () => {
  it('rewrites an episode that keeps failing review with its own instructions, and records it with no person involved', async () => {
    let judged = 0;
    // Fails every review of the normal flow (three drafts, each reviewed three times), then passes after the editor's rewrite.
    setFakeValidation(() => (++judged <= 9 ? fail({ flow: 2 }) : PASS));
    const scriptInputs: string[] = [];
    const editorInputs: string[] = [];
    world = await makeWorld((messages) => {
      const sys = String(messages[0]!.content);
      if (sys.startsWith('STAGE: script')) scriptInputs.push(String(messages[1]!.content));
      if (sys.startsWith('STAGE: plan') && String(messages[1]!.content).includes('"editorReview"')) editorInputs.push(String(messages[1]!.content));
      return natural(messages);
    });
    const job = await world.enqueue('Edit me', { episodes: 1, speakerFormat: 'single', qualityAgent: true });
    await runNextJob(world.deps);
    const [j] = await world.db.select().from(schema.generationJob).where(eq(schema.generationJob.id, job.id));
    expect(j!.status).toBe('succeeded');
    const [ep] = await world.db.select().from(schema.episode);
    expect(ep!.status).toBe('ready');
    expect(ep!.audioKey).toMatch(/\.mp3$/);

    // The editor saw the whole script, the review, the checks and the repetition analysis.
    // (A second round may follow if the rewrite still repeats itself; the strict repetition check counts too.)
    expect(editorInputs.length).toBeGreaterThanOrEqual(1);
    const seen = JSON.parse(editorInputs[0]!.slice(editorInputs[0]!.indexOf('INPUT:') + 6));
    expect(seen.script.length).toBeGreaterThan(0);
    expect(seen.review.problems.join(' ')).toContain('The same example comes back three times.');
    expect(seen).toHaveProperty('repetition');
    expect(seen.podcast).toHaveProperty('listenerObjective');

    // The writer was given the editor's directives and banned phrases.
    const edited = scriptInputs.filter((x) => x.includes('"editorReview"'));
    expect(edited.length).toBeGreaterThan(0);
    expect(edited[0]).toContain('Use each example once.');
    expect(edited[0]).toContain('you know what');

    const checks = await world.db.select().from(schema.episodeQualityCheck).where(eq(schema.episodeQualityCheck.episodeId, ep!.id));
    const agent = checks.filter((c) => c.checkedBy === 'agent');
    expect(agent.length).toBeGreaterThanOrEqual(1);
    expect(agent[0]!.notes.join(' ')).toMatch(/Quality editor \(round 1, rewrite\)/);
    expect(checks.some((c) => c.checkedBy === 'human')).toBe(false);
    expect(new Set(checks.map((c) => c.revision)).size).toBe(checks.length);
  });

  it('marks an episode it cannot bring to standard as not made (never held for a person), so it can be made again', async () => {
    setFakeValidation(() => fail({ accuracy: 2 }, 'Cites a statistic with no source.'));
    setFakeEditor(() => ({ assessment: 'Invented statistics throughout.', approach: 'redraft', directives: ['Cite no statistics.'], bannedPhrases: [], sections: [] }));
    world = await makeWorld(natural);
    const job = await world.enqueue('Doomed', { episodes: 1, speakerFormat: 'single', qualityAgent: true });
    await runNextJob(world.deps);
    const [j] = await world.db.select().from(schema.generationJob).where(eq(schema.generationJob.id, job.id));
    expect(j!.status).toBe('failed');
    expect(j!.error).toMatch(/did not pass our quality review.*make them again/i);
    const [ep] = await world.db.select().from(schema.episode);
    expect(ep!.status).toBe('failed');
    expect(ep!.audioKey).toBeNull();
    const agent = (await world.db.select().from(schema.episodeQualityCheck)).filter((c) => c.checkedBy === 'agent');
    // Two editor rounds, then its decision.
    expect(agent).toHaveLength(3);
    expect(agent.at(-1)!.notes[0]).toMatch(/decision: It is still well below standard on accuracy/);

    // Resumed with the same progress (as after a pause for the AI services' limits): the settled episode is
    // not reviewed or rewritten again.
    let reviews = 0;
    setFakeValidation(() => (reviews++, fail({ accuracy: 2 }, 'Cites a statistic with no source.')));
    await world.db.update(schema.generationJob).set({ status: 'queued', runAfter: new Date(Date.now() - 1000) }).where(eq(schema.generationJob.id, job.id));
    await runNextJob(world.deps);
    expect(reviews).toBe(0);
    expect((await world.db.select().from(schema.episodeQualityCheck)).filter((c) => c.checkedBy === 'agent')).toHaveLength(3);
    expect((await world.db.select().from(schema.episode))[0]!.status).toBe('failed');
  });

  it('records the best draft when it is close to the standard with nothing a listener would trip over', async () => {
    setFakeValidation(() => fail({ flow: 3 }, 'Could flow a little better.'));
    world = await makeWorld(natural);
    const job = await world.enqueue('Nearly there', { episodes: 1, speakerFormat: 'single', qualityAgent: true });
    await runNextJob(world.deps);
    const [j] = await world.db.select().from(schema.generationJob).where(eq(schema.generationJob.id, job.id));
    expect(j!.status).toBe('succeeded');
    const [ep] = await world.db.select().from(schema.episode);
    expect(ep!.status).toBe('ready');
    const decision = (await world.db.select().from(schema.episodeQualityCheck)).filter((c) => c.checkedBy === 'agent').at(-1)!;
    expect(decision.passed).toBe(1);
    expect(decision.notes[0]).toMatch(/recorded without a person/);
  });

  it('leaves a good, varied script alone: it passes the strict repetition check first time', async () => {
    world = await makeWorld();
    const job = await world.enqueue('Fine as it is', { episodes: 2, qualityAgent: true });
    await runNextJob(world.deps);
    const [j] = await world.db.select().from(schema.generationJob).where(eq(schema.generationJob.id, job.id));
    expect(j!.status).toBe('succeeded');
    expect((await world.db.select().from(schema.episodeQualityCheck)).some((c) => c.checkedBy === 'agent')).toBe(false);
  });

  it('with the feature off, still holds the episode for a person as before', async () => {
    setFakeValidation(() => fail({ accuracy: 2 }));
    world = await makeWorld(natural);
    await world.enqueue('Held', { episodes: 1, speakerFormat: 'single' });
    await runNextJob(world.deps);
    const [ep] = await world.db.select().from(schema.episode);
    expect(ep!.status).toBe('needs_review');
    expect((await world.db.select().from(schema.episodeQualityCheck)).some((c) => c.checkedBy === 'agent')).toBe(false);
  });
});

describe('episodes held for a person before the editor was switched on', () => {
  let scriptCalls = 0;
  let editorCalls = 0;
  const counting = (messages: ChatMessage[]) => {
    const sys = String(messages[0]!.content);
    if (sys.startsWith('STAGE: script')) scriptCalls++;
    if (sys.startsWith('STAGE: plan') && String(messages[1]!.content).includes('"editorReview"')) editorCalls++;
    return natural(messages);
  };
  const holdOne = async () => {
    setFakeValidation(() => fail({ accuracy: 2 }));
    world = await makeWorld(counting);
    const job = await world.enqueue('Held earlier', { episodes: 1, speakerFormat: 'single' });
    await runNextJob(world.deps);
    const [held] = await world.db.select().from(schema.episode);
    expect(held!.status).toBe('needs_review');
    scriptCalls = 0;
    editorCalls = 0;
    return job;
  };

  it('are recorded from their saved draft once it passes review, with no person involved', async () => {
    const job = await holdOne();
    setFakeValidation(() => PASS);
    // The switch is on (the default): the worker's next pass resumes the podcast.
    expect(await runNextJob(world!.deps)).toBe(true);
    const [ep] = await world!.db.select().from(schema.episode);
    expect(ep!.status).toBe('ready');
    expect(ep!.audioKey).toMatch(/\.mp3$/);
    const [j] = await world!.db.select().from(schema.generationJob).where(eq(schema.generationJob.id, job.id));
    expect(j!.status).toBe('succeeded');
    expect(j!.options).toMatchObject({ qualityAgent: true });
    // Nothing was rewritten: the held draft itself passed.
    expect(scriptCalls).toBe(0);
  });

  it('go straight to the editor when their draft still fails, and are never resumed twice', async () => {
    await holdOne();
    await runNextJob(world!.deps);
    const [ep] = await world!.db.select().from(schema.episode);
    expect(ep!.status).not.toBe('needs_review');
    // The editor ran first; the rewrites and fresh drafts the episode already had were not repeated before it.
    expect(editorCalls).toBeGreaterThan(0);
    const agent = (await world!.db.select().from(schema.episodeQualityCheck)).filter((c) => c.checkedBy === 'agent');
    expect(agent[0]!.notes[0]).toMatch(/Quality editor \(round 1/);
    // Already resumed once: a later pass leaves it alone even if something were held again.
    await world!.db.update(schema.episode).set({ status: 'needs_review' });
    expect(await sendHeldEpisodesToEditor(world!.db)).toBe(0);
  });
});

describe('quality editor decisions', () => {
  const S = { ...PASS.scores, instructions: 5 };
  const clean = repetitionReport([[{ speaker: 'A', text: 'One short line.' }]]);
  it('never records a script with a problem a listener would hear', () => {
    expect(finalDecision({ scores: S, checks: [{ code: 'ai_mention', section: 1, message: 'Someone says they are AI.' }], repetition: clean }, 4).record).toBe(false);
    expect(finalDecision({ scores: { ...S, accuracy: 2 }, checks: [], repetition: clean }, 4).record).toBe(false);
    expect(finalDecision({ scores: { ...S, flow: 3 }, checks: [], repetition: clean }, 4).record).toBe(true);
  });

  it('keeps a draft it could record over a higher-scoring one it never could', () => {
    const short = { score: 60, scores: S, checks: [{ code: 'too_short' as const, section: null, message: 'The script has 643 words; about 1500 are needed for the requested length.' }], repetition: clean };
    const fine = { score: 50, scores: { ...S, flow: 3 }, checks: [], repetition: clean };
    expect(betterDraft(fine, short, 4)).toBe(true);
    expect(betterDraft(short, fine, 4)).toBe(false);
    // Of two it could record (or two it couldn't), the higher score wins.
    expect(betterDraft({ ...fine, score: 55 }, fine, 4)).toBe(true);
    expect(betterDraft({ ...short, score: 40 }, short, 4)).toBe(false);
    expect(betterDraft(short, undefined, 4)).toBe(true);
  });

  it('prefers the draft whose weakest criterion is strongest', () => {
    const even = draftScore({ ...S, flow: 4, doing: 4 }, [], clean);
    const spiky = draftScore({ ...S, flow: 2 }, [], clean);
    expect(even).toBeGreaterThan(spiky);
  });

  it("keeps earlier rounds' directives and bans every repeated phrase found", () => {
    const rep = repetitionReport([
      Array.from({ length: 6 }, (_, i) => ({ speaker: 'A', text: `At the end of the road we always find something new, said the guide on day ${i + 1} of the trip.` })),
    ]);
    const merged = mergeDirectives({ instruction: '', assessment: '', directives: ['Earlier directive.'], bannedPhrases: ['old phrase'] }, { assessment: 'New.', rootCauses: [], approach: 'rewrite_sections', directives: ['New directive.'], bannedPhrases: ['stock line'], sections: [] }, rep);
    expect(merged.directives).toEqual(['New directive.', 'Earlier directive.']);
    expect(merged.bannedPhrases).toEqual(expect.arrayContaining(['stock line', 'old phrase']));
    expect(merged.bannedPhrases.some((p) => p.includes('end of the road'))).toBe(true);
  });

  it('shortens a long script evenly for the editor, keeping every section', () => {
    const long = Array.from({ length: 3 }, (_, i) => ({ heading: `Part ${i + 1}`, segments: [{ speaker: 'A', text: Array.from({ length: 400 }, (_, w) => `w${w}`).join(' ') }] }));
    const out = scriptForEditor(long, 600, () => 'Maya');
    expect(out).toHaveLength(3);
    expect(out.every((s) => s.text.includes('left out for length'))).toBe(true);
    expect(scriptForEditor(long, 5000, () => 'Maya').some((s) => s.text.includes('left out'))).toBe(false);
  });
});
