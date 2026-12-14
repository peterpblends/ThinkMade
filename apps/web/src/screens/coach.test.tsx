import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { CoachView, PRACTICE } from './coach';

const idle = { supported: true, state: 'idle' as const, start: vi.fn(), stop: vi.fn(), cancel: vi.fn(), error: null, transcript: null, onDevice: false };

describe('CoachView', () => {
  it('shows the conversation and sends a question', async () => {
    const onSend = vi.fn();
    render(<CoachView episodeTitle="Opportunity cost" messages={[{ id: '1', role: 'user', content: 'Q1' }, { id: '2', role: 'coach', content: 'A1' }]} onSend={onSend} onCreatePodcast={vi.fn()} sending={false} voice={idle} />);
    expect(screen.getByRole('log')).toHaveTextContent('Q1');
    expect(screen.getByRole('log')).toHaveTextContent('A1');
    await userEvent.type(screen.getByRole('textbox', { name: /your question/i }), 'How do I apply it?');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSend).toHaveBeenCalledWith('How do I apply it?');
  });

  it('offers to make a podcast only once there is a conversation', () => {
    const { rerender } = render(<CoachView episodeTitle="T" messages={[]} onSend={vi.fn()} onCreatePodcast={vi.fn()} sending={false} voice={idle} />);
    expect(screen.queryByRole('button', { name: 'Create a Podcast About This' })).toBeNull();
    rerender(<CoachView episodeTitle="T" messages={[{ id: '1', role: 'user', content: 'Q' }, { id: '2', role: 'coach', content: 'A' }]} onSend={vi.fn()} onCreatePodcast={vi.fn()} sending={false} voice={idle} />);
    expect(screen.getByRole('button', { name: 'Create a Podcast About This' })).toBeEnabled();
  });

  it('fills the question box from a spoken question', () => {
    render(<CoachView episodeTitle="T" messages={[]} onSend={vi.fn()} onCreatePodcast={vi.fn()} sending={false} voice={{ ...idle, transcript: 'Spoken question' }} />);
    expect(screen.getByRole('textbox', { name: /your question/i })).toHaveValue('Spoken question');
  });

  it('starts a practice exercise in one tap, and leads back to the podcast', async () => {
    const onSend = vi.fn();
    render(
      <MemoryRouter>
        <CoachView episodeTitle="T" series={{ id: 's1', title: 'Better decisions' }} messages={[]} onSend={onSend} onCreatePodcast={vi.fn()} sending={false} voice={idle} />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'Back to the podcast: Better decisions' })).toHaveAttribute('href', '/series/s1');
    const practice = screen.getByRole('group', { name: 'Practise' });
    expect(practice).toHaveTextContent('Role-play');
    await userEvent.click(screen.getByRole('button', { name: 'Role-play' }));
    expect(onSend).toHaveBeenCalledWith(PRACTICE[0].prompt);
  });

  it('shows a reply as it streams in and holds the next question until it is done', () => {
    render(<CoachView episodeTitle="T" messages={[{ id: '1', role: 'user', content: 'Quiz me' }, { id: 'streaming', role: 'coach', content: 'First question:' }]} onSend={vi.fn()} onCreatePodcast={vi.fn()} sending={false} busy voice={idle} />);
    expect(screen.getByRole('log')).toHaveTextContent('First question:');
    expect(screen.getByRole('button', { name: 'Quiz me' })).toBeDisabled();
  });

  it('draws a chart or diagram the coach includes, never showing its code', () => {
    const bar = { type: 'bar', title: 'Hours lost to switching', unit: 'h', illustrative: true, data: [{ label: 'Monday', value: 3 }, { label: 'Friday', value: 1 }] };
    const flow = { type: 'flow', title: 'Second-order thinking', steps: [{ title: 'Ask: and then what?' }, { title: 'Look a year out' }] };
    render(
      <CoachView
        episodeTitle="T"
        messages={[
          { id: '1', role: 'user', content: 'Show me' },
          { id: '2', role: 'coach', content: `Here is the shape of it.\n\n\`\`\`visual\n${JSON.stringify(bar)}\n\`\`\`` },
          { id: '3', role: 'coach', content: `And the steps:\n\`\`\`visual\n${JSON.stringify(flow)}\n\`\`\`` },
          { id: 'streaming', role: 'coach', content: 'One more:\n```visual\n{"type":"pie"' },
        ]}
        onSend={vi.fn()}
        onCreatePodcast={vi.fn()}
        sending={false}
        busy
        voice={idle}
      />,
    );
    const log = screen.getByRole('log');
    expect(log).toHaveTextContent('Here is the shape of it.');
    expect(screen.getByRole('figure', { name: /Hours lost to switching/ })).toHaveTextContent('Illustrative');
    expect(screen.getByRole('table', { name: 'Hours lost to switching' })).toHaveTextContent('Monday');
    expect(screen.getByRole('figure', { name: /Second-order thinking/ })).toHaveTextContent('Look a year out');
    expect(log).not.toHaveTextContent('```');
    expect(log).not.toHaveTextContent('"type"');
    expect(screen.getByText('Making it…')).toBeInTheDocument();
  });

  it('offers a file the coach made to download, and builds it on tap', async () => {
    const deck = { format: 'pptx', title: 'Opportunity cost', slides: [{ title: 'The hidden price', bullets: ['Every yes is a no'] }, { title: 'Try it' }] };
    const saved: Blob[] = [];
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => (saved.push(b), 'blob:x'), revokeObjectURL: () => {} }));
    render(<CoachView episodeTitle="T" messages={[{ id: '1', role: 'coach', content: `Here are slides.\n\`\`\`document\n${JSON.stringify(deck)}\n\`\`\`` }]} onSend={vi.fn()} onCreatePodcast={vi.fn()} sending={false} voice={idle} />);
    expect(screen.getByRole('log')).toHaveTextContent('PowerPoint · 3 slides');
    await userEvent.click(screen.getByRole('button', { name: 'Download PowerPoint: Opportunity cost' }));
    await vi.waitFor(() => expect(saved).toHaveLength(1), { timeout: 10_000 });
    expect(saved[0]!.size).toBeGreaterThan(1000);
    vi.unstubAllGlobals();
  }, 20_000);

  it('shows what a picture shows when pictures are not available', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'image_unavailable' }), { status: 503 })));
    const image = { type: 'image', title: 'The bottleneck', prompt: 'A kitchen where every order waits at one oven', alt: 'Orders piling up at a single small oven' };
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <CoachView episodeTitle="T" messages={[{ id: '1', role: 'coach', content: `Picture this:\n\`\`\`visual\n${JSON.stringify(image)}\n\`\`\`` }]} onSend={vi.fn()} onCreatePodcast={vi.fn()} sending={false} voice={idle} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Orders piling up at a single small oven')).toBeInTheDocument();
    expect(screen.getByRole('figure', { name: 'The bottleneck' })).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('copies or shares a single question or reply, plain words only', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    const chart = { type: 'bar', title: 'Cost', data: [{ label: 'A', value: 1 }] };
    render(
      <CoachView
        episodeTitle="Opportunity cost"
        messages={[
          { id: '1', role: 'user', content: 'What is it?' },
          { id: '2', role: 'coach', content: `It is what you give up.\n\`\`\`visual\n${JSON.stringify(chart)}\n\`\`\`` },
          { id: 'streaming', role: 'coach', content: 'Still typing' },
        ]}
        onSend={vi.fn()}
        onCreatePodcast={vi.fn()}
        sending={false}
        voice={idle}
      />,
    );
    // A reply still on its way can't be copied yet.
    expect(screen.getAllByRole('button', { name: /^copy this/i })).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: 'Copy this reply' }));
    expect(writeText).toHaveBeenLastCalledWith('It is what you give up.');
    expect(await screen.findByText('Copied.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Copy this question' }));
    expect(writeText).toHaveBeenLastCalledWith('What is it?');

    await user.click(screen.getByRole('button', { name: 'Share this reply' }));
    expect(share).toHaveBeenLastCalledWith({ title: 'Coaching on Opportunity cost', text: 'It is what you give up.\n\nFrom coaching on “Opportunity cost” in ThinkMade' });

    await user.click(screen.getByRole('button', { name: 'Share this reply with my question' }));
    expect(share).toHaveBeenLastCalledWith({ title: 'Coaching on Opportunity cost', text: 'Me: What is it?\n\nCoach: It is what you give up.\n\nFrom coaching on “Opportunity cost” in ThinkMade' });

    delete (navigator as { share?: unknown }).share;
    writeText.mockRestore();
  });
});
