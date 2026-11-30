import { afterEach, describe, expect, it } from 'vitest';
import { schema } from '@thinkmade/db';
import { textOf, type ChatMessage } from '@thinkmade/ai';
import { runNextJob } from './index';
import { makeWorld } from './testing/fixtures';
import { fakeResponder, inputOf } from './testing/fake-responder';

let world: Awaited<ReturnType<typeof makeWorld>> | undefined;
afterEach(async () => {
  await world?.handle.close();
  world = undefined;
});

describe('several learning modes at once', () => {
  it('tells model selection and planning every mode chosen, and keeps familiar models when deepen is one of them', async () => {
    const seen: Record<string, Array<Record<string, unknown>>> = {};
    world = await makeWorld((messages: ChatMessage[]) => {
      const stage = textOf(messages[0]!.content).match(/^STAGE: (\w+)/)?.[1] ?? '';
      (seen[stage] ??= []).push(inputOf(messages));
      return fakeResponder(messages);
    });
    await world.enqueue('How do I decide under pressure?', { episodes: 2, speakerFormat: 'single' });
    await runNextJob(world.deps);
    seen.select_models = [];
    seen.plan = [];

    await world.enqueue('How do I decide under pressure at work?', { episodes: 2, speakerFormat: 'single', learningMode: 'explore', learningModes: ['explore', 'deepen'] });
    await runNextJob(world.deps);
    expect(seen.select_models![0]).toMatchObject({ learningModes: ['explore', 'deepen'] });
    expect(seen.plan![0]).toMatchObject({ learningModes: ['explore', 'deepen'] });
    // With deepen chosen too, models the listener already had may come back.
    const covered = seen.select_models![0]!.coveredModels as string[];
    expect(covered.length).toBeGreaterThan(0);
    const states = await world.db.select({ state: schema.generationJob.state }).from(schema.generationJob).orderBy(schema.generationJob.createdAt);
    const second = (states[1]!.state as { models: Array<{ slug: string }> }).models.map((m) => m.slug);
    expect(second.some((s) => covered.includes(s))).toBe(true);
  }, 180_000);

  it('never repeats a familiar model with explore alone', async () => {
    const seen: Array<Record<string, unknown>> = [];
    world = await makeWorld((messages: ChatMessage[]) => {
      if (textOf(messages[0]!.content).startsWith('STAGE: select_models')) seen.push(inputOf(messages));
      return fakeResponder(messages);
    });
    await world.enqueue('How do I decide under pressure?', { episodes: 2, speakerFormat: 'single' });
    await runNextJob(world.deps);
    await world.enqueue('How do I decide under pressure at work?', { episodes: 2, speakerFormat: 'single', learningMode: 'explore', learningModes: ['explore'] });
    await runNextJob(world.deps);
    const covered = seen[1]!.coveredModels as string[];
    expect(covered.length).toBeGreaterThan(0);
    const states = await world.db.select({ state: schema.generationJob.state }).from(schema.generationJob).orderBy(schema.generationJob.createdAt);
    const second = (states[1]!.state as { models: Array<{ slug: string }> }).models.map((m) => m.slug);
    expect(second.some((s) => covered.includes(s))).toBe(false);
  }, 180_000);
});
