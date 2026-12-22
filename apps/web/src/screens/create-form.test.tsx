import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { act, fireEvent, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CreateForm } from './create-form';
import { CREATE_EXAMPLES, EXAMPLE_INTERVAL_MS } from './create-examples';

const media = { maxImages: 2, maxImageBytes: 10_000_000, maxVideoSeconds: 120, maxVideoBytes: 100_000_000 };
const defaults = {
  defaultLengthMinutes: 15,
  defaultEpisodes: 3,
  maxEpisodeMinutes: 60,
  maxEpisodesPerSeries: 10,
  speakerFormat: 'mixed' as const,
  learningMode: 'explore' as const,
  visibility: 'private' as const,
  lengthChoices: [5, 10, 15, 20, 30, 45, 60],
  episodeChoices: [1, 3, 5, 10],
};

const voices = [
  { id: 'phonon:zoey', name: 'Zoey', accent: 'US' as const, gender: 'female' as const },
  { id: 'phonon:easton', name: 'Easton', accent: 'US' as const, gender: 'male' as const },
  { id: 'phonon:freya', name: 'Freya', accent: 'UK' as const, gender: 'female' as const },
  { id: 'bm_george', name: 'George', accent: 'UK' as const, gender: 'male' as const },
];

describe('CreateForm examples', () => {
  afterEach(() => vi.useRealTimers());
  const box = () => screen.getByRole('textbox', { name: /your topic/i });

  it('asks the question, explains it, and starts with the first example', () => {
    render(<CreateForm defaults={defaults} onCreate={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'What would you like to think through?' })).toBeInTheDocument();
    expect(box()).toHaveAccessibleDescription(/a challenge you're facing, a decision you're making, or something you want to understand better/i);
    expect(box()).toHaveAttribute('placeholder', 'How can I recognize opportunities that others overlook?');
  });

  it('rotates examples in the empty box, and holds still while someone is focused or has typed', () => {
    vi.useFakeTimers();
    render(<CreateForm defaults={defaults} onCreate={vi.fn()} />);
    act(() => void vi.advanceTimersByTime(EXAMPLE_INTERVAL_MS));
    expect(box()).toHaveAttribute('placeholder', CREATE_EXAMPLES[1]);
    fireEvent.focus(box());
    act(() => void vi.advanceTimersByTime(EXAMPLE_INTERVAL_MS * 3));
    expect(box()).toHaveAttribute('placeholder', CREATE_EXAMPLES[1]);
    fireEvent.blur(box());
    fireEvent.change(box(), { target: { value: 'leadership' } });
    act(() => void vi.advanceTimersByTime(EXAMPLE_INTERVAL_MS * 3));
    expect(box()).toHaveAttribute('placeholder', CREATE_EXAMPLES[1]);
  });

  it('does not rotate while recording', () => {
    vi.useFakeTimers();
    const recording = { supported: true, state: 'recording' as const, error: null, transcript: null, onDevice: false, start: vi.fn(), stop: vi.fn(), cancel: vi.fn() };
    render(<CreateForm defaults={defaults} onCreate={vi.fn()} voice={recording} />);
    act(() => void vi.advanceTimersByTime(EXAMPLE_INTERVAL_MS * 2));
    expect(box()).toHaveAttribute('placeholder', CREATE_EXAMPLES[0]);
  });

  it('keeps every example short enough for a phone', () => {
    for (const e of CREATE_EXAMPLES) expect(e.length, e).toBeLessThanOrEqual(90);
  });
});

describe('CreateForm voices', () => {
  it('gives each series its own voices unless the listener chooses', async () => {
    const onCreate = vi.fn();
    render(<CreateForm defaults={defaults} voices={voices} onCreate={onCreate} />);
    await userEvent.click(screen.getByRole('button', { name: 'Customize' }));
    expect(screen.getByRole('radio', { name: 'Any voices' })).toBeChecked();
    await userEvent.type(screen.getByRole('textbox', { name: /your topic/i }), 'Five episodes about patience');
    await userEvent.click(screen.getByRole('button', { name: 'Create My Podcasts' }));
    // Opening Customize without changing anything leaves the request's own numbers in charge.
    expect(onCreate).toHaveBeenCalledWith({ topic: 'Five episodes about patience', customization: null, attachments: [] });
  });

  it('sends the voices picked for each host, without changing the other settings', async () => {
    const onCreate = vi.fn();
    render(<CreateForm defaults={defaults} voices={voices} onCreate={onCreate} />);
    await userEvent.click(screen.getByRole('button', { name: 'Customize' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Choose voices' }));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Host 2' }), 'bm_george');
    await userEvent.click(screen.getByRole('button', { name: 'Add a host' }));
    expect(screen.getAllByRole('combobox')).toHaveLength(3);
    await userEvent.type(screen.getByRole('textbox', { name: /your topic/i }), 'Three voices');
    await userEvent.click(screen.getByRole('button', { name: 'Create My Podcasts' }));
    const req = onCreate.mock.calls[0]![0];
    expect(req.customization).toBeNull();
    expect(req.voices).toHaveLength(3);
    expect(req.voices.slice(0, 2)).toEqual(['phonon:zoey', 'bm_george']);
    expect(new Set(req.voices).size).toBe(3);
  });
});

describe('CreateForm voice choices', () => {
  afterEach(() => vi.unstubAllGlobals());
  const sampled = voices.map((v) => ({ ...v, sampleUrl: `/api/voices/${v.id}/sample` }));

  it('asks for female or male voices', async () => {
    const onCreate = vi.fn();
    render(<CreateForm defaults={defaults} voices={voices} onCreate={onCreate} />);
    await userEvent.click(screen.getByRole('button', { name: 'Customize' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Male' }));
    expect(screen.getByText(/Every host and guest will have a male voice/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hosts Mixed · Male (customized)' })).toBeInTheDocument();
    await userEvent.type(screen.getByRole('textbox', { name: /your topic/i }), 'Calm voices please');
    await userEvent.click(screen.getByRole('button', { name: 'Create My Podcasts' }));
    expect(onCreate.mock.calls[0]![0]).toMatchObject({ voiceGender: 'male', customization: null });
    expect(onCreate.mock.calls[0]![0].voices).toBeUndefined();
  });

  it('starts chosen voices from the gender asked for', async () => {
    const onCreate = vi.fn();
    render(<CreateForm defaults={defaults} voices={voices} onCreate={onCreate} />);
    await userEvent.click(screen.getByRole('button', { name: 'Customize' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Female' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Choose voices' }));
    expect(screen.getByRole('combobox', { name: 'Host 1' })).toHaveValue('phonon:zoey');
    expect(screen.getByRole('combobox', { name: 'Host 2' })).toHaveValue('phonon:freya');
    await userEvent.type(screen.getByRole('textbox', { name: /your topic/i }), 'Two women');
    await userEvent.click(screen.getByRole('button', { name: 'Create My Podcasts' }));
    const req = onCreate.mock.calls[0]![0];
    expect(req.voices).toEqual(['phonon:zoey', 'phonon:freya']);
    expect(req.voiceGender).toBeUndefined();
  });

  it('plays a sample of the chosen voice, and stops it', async () => {
    const play = vi.fn(() => Promise.resolve());
    const pause = vi.fn();
    const made: string[] = [];
    vi.stubGlobal(
      'Audio',
      vi.fn(function (this: Record<string, unknown>, url: string) {
        made.push(url);
        this.play = play;
        this.pause = pause;
      }),
    );
    render(<CreateForm defaults={defaults} voices={sampled} onCreate={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Customize' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Choose voices' }));
    expect(screen.getByText('Press play to hear a voice before you choose it.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Play a sample of Zoey' }));
    expect(made).toEqual(['/api/voices/phonon:zoey/sample']);
    expect(play).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Stop the sample of Zoey' }));
    expect(pause).toHaveBeenCalled();
    // Changing the voice offers that voice's sample.
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Host 1' }), 'bm_george');
    await userEvent.click(screen.getByRole('button', { name: 'Play a sample of George' }));
    expect(made.at(-1)).toBe('/api/voices/bm_george/sample');
  });

  it('has no play button for a voice without a sample yet', async () => {
    render(<CreateForm defaults={defaults} voices={voices} onCreate={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Customize' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Choose voices' }));
    expect(screen.queryByRole('button', { name: /Play a sample/ })).not.toBeInTheDocument();
    expect(screen.getByText('Voice samples are being prepared.')).toBeInTheDocument();
  });
});

describe('CreateForm languages', () => {
  const multilingual = [
    ...voices,
    { id: 'ef_dora', name: 'Dora', accent: 'US' as const, gender: 'female' as const, speaks: ['en', 'es'], sampleUrls: { es: '/api/voices/ef_dora/sample?lang=es' } },
    { id: 'em_alex', name: 'Alejandro', accent: 'US' as const, gender: 'male' as const, speaks: ['en', 'es'] },
    { id: 'ff_siwis', name: 'Camille', accent: 'US' as const, gender: 'female' as const, speaks: ['fr'] },
  ];

  it('offers languages that have voices, and only their voices, and sends the language', async () => {
    const onCreate = vi.fn();
    render(<CreateForm defaults={defaults} voices={multilingual} onCreate={onCreate} />);
    await userEvent.click(screen.getByRole('button', { name: 'Customize' }));
    expect(screen.getAllByRole('radio', { name: /English|Español|Français/ }).map((r) => r.getAttribute('id'))).toEqual(['language-en', 'language-es', 'language-fr']);
    expect(screen.queryByRole('radio', { name: 'Italiano' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Español' }));
    expect(screen.getByRole('button', { name: 'Language Español (customized)' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Choose voices' }));
    const host1 = screen.getByRole('combobox', { name: 'Host 1' });
    expect(Array.from(host1.querySelectorAll('option')).map((o) => o.textContent)).toEqual(['Dora', 'Alejandro']);
    expect(host1.querySelector('optgroup')!.getAttribute('label')).toBe('Spanish, female');
    expect(screen.getByRole('button', { name: 'Play a sample of Dora' })).toBeInTheDocument();
    await userEvent.type(screen.getByRole('textbox', { name: /your topic/i }), 'Decisiones');
    await userEvent.click(screen.getByRole('button', { name: 'Create My Podcasts' }));
    expect(onCreate.mock.calls[0]![0]).toMatchObject({ language: 'es', voices: ['ef_dora', 'em_alex'] });
  });

  it('hides other languages while they are switched off', async () => {
    render(<CreateForm defaults={defaults} voices={multilingual} features={{ languages: false }} onCreate={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Customize' }));
    expect(screen.queryByRole('radio', { name: 'Español' })).not.toBeInTheDocument();
  });
});

describe('CreateForm', () => {
  it('asks the core question and offers one primary action plus Customize', () => {
    render(<CreateForm defaults={defaults} onCreate={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'What would you like to think through?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create My Podcasts' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Customize' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('does not submit an empty topic', async () => {
    const onCreate = vi.fn();
    render(<CreateForm defaults={defaults} onCreate={onCreate} />);
    await userEvent.click(screen.getByRole('button', { name: 'Create My Podcasts' }));
    expect(onCreate).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/tell us what you'd like to think through/i);
  });

  it('submits the topic with admin defaults when Customize is untouched', async () => {
    const onCreate = vi.fn();
    render(<CreateForm defaults={defaults} onCreate={onCreate} />);
    await userEvent.type(screen.getByRole('textbox', { name: /your topic/i }), 'How can I become a better leader?');
    await userEvent.click(screen.getByRole('button', { name: 'Create My Podcasts' }));
    expect(onCreate).toHaveBeenCalledWith({
      topic: 'How can I become a better leader?',
      customization: null,
      attachments: [],
    });
  });

  it('Customize shows choices prefilled from defaults and submits the changes', async () => {
    const onCreate = vi.fn();
    render(<CreateForm defaults={defaults} onCreate={onCreate} />);
    await userEvent.click(screen.getByRole('button', { name: 'Customize' }));
    expect(screen.getByRole('radio', { name: '15 min' })).toBeChecked();
    expect(screen.getByRole('radio', { name: '3 episodes' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Mixed' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Explore' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Deepen' })).not.toBeChecked();
    await userEvent.click(screen.getByRole('radio', { name: '30 min' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Two Hosts' }));
    await userEvent.type(screen.getByRole('textbox', { name: /your topic/i }), 'Why do people resist change?');
    await userEvent.click(screen.getByRole('button', { name: 'Create My Podcasts' }));
    expect(onCreate).toHaveBeenCalledWith({
      topic: 'Why do people resist change?',
      customization: { lengthMinutes: 30, episodes: 3, speakerFormat: 'two_hosts', learningModes: ['explore'] },
      attachments: [],
    });
  });

  it('lets the listener choose one, two or all three learning modes, always keeping at least one', async () => {
    const onCreate = vi.fn();
    render(<CreateForm defaults={defaults} onCreate={onCreate} />);
    await userEvent.click(screen.getByRole('button', { name: 'Customize' }));
    // The only mode chosen can't be unticked.
    await userEvent.click(screen.getByRole('checkbox', { name: 'Explore' }));
    expect(screen.getByRole('checkbox', { name: 'Explore' })).toBeChecked();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Reinforce' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Deepen' }));
    const tags = screen.getByRole('list', { name: 'Podcast settings' });
    expect(within(tags).getByRole('button', { name: 'Learning Mode Explore + Deepen + Reinforce (customized)' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Explore' }));
    await userEvent.type(screen.getByRole('textbox', { name: /your topic/i }), 'How do I keep a new habit going?');
    await userEvent.click(screen.getByRole('button', { name: 'Create My Podcasts' }));
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ customization: expect.objectContaining({ learningModes: ['deepen', 'reinforce'] }) }));
  });

  it('shows the four settings as tags, marks changed ones, and opens Customize from a tag', async () => {
    render(<CreateForm defaults={defaults} onCreate={vi.fn()} />);
    const tags = screen.getByRole('list', { name: 'Podcast settings' });
    expect(within(tags).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Episode Length 15 min',
      'Episodes 3',
      'Hosts Mixed',
      'Learning Mode Explore',
    ]);
    await userEvent.click(within(tags).getByRole('button', { name: 'Hosts Mixed' }));
    expect(screen.getByRole('button', { name: 'Customize' })).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(screen.getByRole('radio', { name: 'Two Hosts' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Deepen' }));
    expect(within(tags).getByRole('button', { name: 'Hosts 2 (customized)' })).toBeInTheDocument();
    expect(within(tags).getByRole('button', { name: 'Learning Mode Explore + Deepen (customized)' })).toBeInTheDocument();
    expect(within(tags).getByRole('button', { name: 'Episode Length 15 min' })).toBeInTheDocument();
  });

  it('accepts a photo, shows it, and lets the photo stand in for typed text', async () => {
    const onCreate = vi.fn();
    render(<CreateForm defaults={defaults} media={media} onCreate={onCreate} />);
    const photo = new File([new Uint8Array(100)], 'line.jpg', { type: 'image/jpeg' });
    await userEvent.upload(screen.getByLabelText('Add a photo'), photo);
    expect(screen.getByRole('img', { name: /line\.jpg/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Create My Podcasts' }));
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ topic: '', attachments: [expect.objectContaining({ kind: 'image', file: photo })] }));
  });

  it('removes an attachment', async () => {
    render(<CreateForm defaults={defaults} media={media} onCreate={vi.fn()} />);
    await userEvent.upload(screen.getByLabelText('Add a photo'), new File([new Uint8Array(10)], 'a.png', { type: 'image/png' }));
    await userEvent.click(screen.getByRole('button', { name: /remove a\.png/i }));
    expect(screen.queryByRole('img', { name: /a\.png/ })).toBeNull();
  });

  it('enforces the photo limit and size limit before uploading', async () => {
    render(<CreateForm defaults={defaults} media={{ ...media, maxImageBytes: 50 }} onCreate={vi.fn()} />);
    await userEvent.upload(screen.getByLabelText('Add a photo'), new File([new Uint8Array(100)], 'big.png', { type: 'image/png' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/larger than/i);
    render(<CreateForm defaults={defaults} media={media} onCreate={vi.fn()} />);
    const inputs = screen.getAllByLabelText('Add a photo');
    await userEvent.upload(inputs[1]!, [1, 2, 3].map((i) => new File([new Uint8Array(10)], `p${i}.png`, { type: 'image/png' })));
    expect(screen.getAllByRole('alert').at(-1)).toHaveTextContent(/up to 2 photos/i);
  });

  it('explains when this browser cannot record voice', () => {
    render(<CreateForm defaults={defaults} onCreate={vi.fn()} />);
    const mic = screen.getByRole('button', { name: /speak/i });
    expect(mic).toBeDisabled();
    expect(mic).toHaveAccessibleDescription(/not supported in this browser/i);
  });

  it('puts a voice transcript into the editable topic box', async () => {
    render(<CreateForm defaults={defaults} onCreate={vi.fn()} voice={{ supported: true, state: 'idle', start: vi.fn(), stop: vi.fn(), cancel: vi.fn(), error: null, transcript: 'Help me understand bottlenecks', onDevice: false }} />);
    expect(screen.getByRole('textbox', { name: /your topic/i })).toHaveValue('Help me understand bottlenecks');
  });

  it('shows that recording is active and offers stop and cancel', () => {
    render(<CreateForm defaults={defaults} onCreate={vi.fn()} voice={{ supported: true, state: 'recording', start: vi.fn(), stop: vi.fn(), cancel: vi.fn(), error: null, transcript: null, onDevice: false }} />);
    expect(screen.getByRole('status')).toHaveTextContent(/recording/i);
    expect(screen.getByRole('button', { name: /stop recording/i })).toBeEnabled();
    expect(screen.getByRole('button', { name: /cancel recording/i })).toBeEnabled();
  });
});

describe('planning a podcast by conversation', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks clarifying questions, then rewrites the request and changes the settings as the listener talks', async () => {
    const sent: Array<{ messages: Array<{ role: string; content: string }>; current: Record<string, unknown> }> = [];
    const replies = [
      { reply: 'What would you like to do differently afterwards?', settings: {} },
      { reply: 'Done: three ten-minute episodes, two British hosts, going deeper.', settings: { brief: 'I want to stay calm and decide well under pressure at work.', episodes: 3, lengthMinutes: 10, speakerFormat: 'two_hosts', voiceAccent: 'british', learningModes: ['deepen'], ready: true } },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        sent.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify(replies[sent.length - 1]), { status: 200, headers: { 'content-type': 'application/json' } });
      }),
    );
    const onCreate = vi.fn();
    render(<CreateForm defaults={defaults} voices={voices} onCreate={onCreate} />);
    await userEvent.type(screen.getByRole('textbox', { name: /your topic/i }), 'I freeze on urgent decisions');
    await userEvent.click(screen.getByRole('button', { name: /plan it with me/i }));
    // What they already wrote starts the conversation.
    expect(await screen.findByText('What would you like to do differently afterwards?')).toBeInTheDocument();
    expect(sent[0]!.messages).toEqual([{ role: 'user', content: 'I freeze on urgent decisions' }]);
    expect(sent[0]!.current).toMatchObject({ topic: 'I freeze on urgent decisions', episodes: 3, lengthMinutes: 15 });

    await userEvent.type(screen.getByRole('textbox', { name: 'Your answer' }), 'Stay calm at work. Two British hosts, short episodes.{Enter}');
    expect(await screen.findByText(/three ten-minute episodes/)).toBeInTheDocument();
    expect(sent[1]!.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(screen.getByText(/Request updated · 3 episodes · 10 min · Two hosts · British voices · Deepen/)).toBeInTheDocument();
    expect(screen.getByText(/Your podcast is set up/)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /your topic/i })).toHaveValue('I want to stay calm and decide well under pressure at work.');
    const tags = within(screen.getByRole('list', { name: 'Podcast settings' }));
    expect(tags.getByText('10 min')).toBeInTheDocument();
    expect(tags.getByText('Deepen')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Create My Podcasts' }));
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        topic: 'I want to stay calm and decide well under pressure at work.',
        customization: { lengthMinutes: 10, episodes: 3, speakerFormat: 'two_hosts', learningModes: ['deepen'] },
        voices: ['phonon:freya', 'bm_george'],
      }),
    );
  });

  it('sends a planner reply with the Send button without creating the podcast', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ reply: 'Who is it for?', settings: {} }), { status: 200, headers: { 'content-type': 'application/json' } })),
    );
    const onCreate = vi.fn();
    render(<CreateForm defaults={defaults} onCreate={onCreate} />);
    await userEvent.type(screen.getByRole('textbox', { name: /your topic/i }), 'Better meetings');
    await userEvent.click(screen.getByRole('button', { name: /plan it with me/i }));
    await screen.findByText('Who is it for?');
    await userEvent.type(screen.getByRole('textbox', { name: 'Your answer' }), 'My team');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findAllByText('Who is it for?')).toHaveLength(2);
    expect(onCreate).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('offers Try again when the planner could not answer, and asks again without sending the message twice', async () => {
    const bodies: Array<{ messages: unknown[] }> = [];
    const replies = [
      new Response(JSON.stringify({ error: 'planner_busy', message: 'The planner could not answer just now. Please try again.' }), { status: 400, headers: { 'content-type': 'application/json' } }),
      new Response(JSON.stringify({ reply: 'Who is it for?', settings: {} }), { status: 200, headers: { 'content-type': 'application/json' } }),
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        return replies.shift()!;
      }),
    );
    render(<CreateForm defaults={defaults} onCreate={vi.fn()} />);
    await userEvent.type(screen.getByRole('textbox', { name: /your topic/i }), 'Better meetings');
    await userEvent.click(screen.getByRole('button', { name: /plan it with me/i }));
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await screen.findByText('Who is it for?');
    expect(bodies).toHaveLength(2);
    expect(bodies[1]!.messages).toEqual([{ role: 'user', content: 'Better meetings' }]);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    vi.unstubAllGlobals();
  });

  it('is hidden while switched off', () => {
    render(<CreateForm defaults={defaults} onCreate={vi.fn()} features={{ planner: false }} />);
    expect(screen.queryByRole('button', { name: /plan it with me/i })).toBeNull();
  });
});
