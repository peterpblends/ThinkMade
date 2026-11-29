import { afterEach, describe, expect, it } from 'vitest';
import { schema } from '@thinkmade/db';
import type { ChatMessage } from '@thinkmade/ai';
import { runNextJob } from './index';
import { makeWorld } from './testing/fixtures';
import { fakeResponder, inputOf } from './testing/fake-responder';

let world: Awaited<ReturnType<typeof makeWorld>> | undefined;
afterEach(async () => {
  await world?.handle.close();
  world = undefined;
});

const stageOf = (m: ChatMessage[]) => {
  const sys = m.find((x) => x.role === 'system')?.content;
  return (typeof sys === 'string' ? sys : '').match(/^STAGE: (\w+)/)?.[1];
};

describe('a script reaches the audio only as the cast, opening once', () => {
  it('rewrites a section that acts out a character in another voice, and takes out a second welcome', async () => {
    const recastRequests: unknown[] = [];
    // A writer that, in the second section, gives a character her own lines (speaker B in a one-host show) and
    // opens the show again; asked again with the problem named, it writes the section properly.
    const responder = (messages: ChatMessage[]) => {
      const out = fakeResponder(messages);
      if (stageOf(messages) !== 'script') return out;
      const inp = inputOf(messages);
      if (inp.castProblems) recastRequests.push(inp.castProblems);
      if (inp.section?.index !== 2 || inp.continueFrom) return out;
      const parsed = JSON.parse(out) as { segments: Array<{ speaker: string; text: string }>; summary: string };
      parsed.segments.unshift({ speaker: 'A', text: 'Welcome back to the show, everyone. So, where were we?' });
      if (!inp.castProblems) parsed.segments.push({ speaker: 'B', text: "I'm Sarah, and honestly I said no to him the first time." });
      return JSON.stringify(parsed);
    };
    world = await makeWorld(responder);
    await world.enqueue('How should I think about dating with faith?', { episodes: 1, speakerFormat: 'single', lengthMinutes: 8 });
    expect(await runNextJob(world.deps)).toBe(true);
    const [ep] = await world.db.select().from(schema.episode);
    expect(ep!.status).toBe('ready');
    const script = ep!.script!;
    expect(script.every((s) => s.speaker === 'A')).toBe(true);
    expect(script.some((s) => /sarah/i.test(s.text))).toBe(false);
    expect(script.some((s) => /welcome back/i.test(s.text))).toBe(false);
    expect(script.some((s) => s.text.includes('So, where were we?'))).toBe(true);
    expect(recastRequests.length).toBeGreaterThan(0);
  }, 120_000);
});
