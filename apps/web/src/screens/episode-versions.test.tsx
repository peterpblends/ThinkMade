import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EpisodeSummary, SeriesDetail } from '../lib/types';
import { EpisodeVersions, RemakeEpisodes } from './series';

const ep = (over: Partial<EpisodeSummary> = {}): EpisodeSummary =>
  ({ id: 'e1', seriesId: 's1', number: 2, title: 'Patience', description: '', status: 'ready', learningObjective: null, speakerFormat: 'single', hosts: [], plannedMinutes: 10, durationSeconds: 600, outcomes: null, keyTakeaways: [], examples: [], primaryModel: null, supportingModels: [], sources: [], audioUrl: '/api/episodes/e1/audio?v=2', ...over }) as EpisodeSummary;

function show(e: EpisodeSummary) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/series/s1']}>
        <Routes>
          <Route path="/series/s1" element={<EpisodeVersions ep={e} disabled={false} />} />
          <Route path="/generations/:id" element={<p>Progress page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('making an episode again', () => {
  it('asks first, then starts a new version and shows its progress', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'job9', status: 'queued' }), { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    show(ep());
    expect(screen.queryByRole('button', { name: /go back to the earlier version/i })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Make a new version' }));
    expect(screen.getByText(/switch back to it afterwards/i)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getAllByRole('button', { name: 'Make a new version' }).at(-1)!);
    expect(fetchMock).toHaveBeenCalledWith('/api/episodes/e1/regenerate', expect.objectContaining({ method: 'POST' }));
    expect(await screen.findByText('Progress page')).toBeTruthy();
  });

  it('offers to go back to the earlier version once there is one', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    show(ep({ previousVersion: { replacedAt: '2026-11-20T10:00:00Z', durationSeconds: 590 } }));
    await userEvent.click(screen.getByRole('button', { name: /go back to the earlier version/i }));
    await userEvent.click(screen.getByRole('button', { name: 'Switch back' }));
    expect(fetchMock).toHaveBeenCalledWith('/api/episodes/e1/revert', expect.objectContaining({ method: 'POST' }));
  });

  it('shows nothing to do while a new version is being made', () => {
    show(ep({ remaking: true }));
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('making several episodes again', () => {
  const series = {
    id: 's1',
    title: 'Dating with Scripture',
    episodes: [ep({ id: 'e1', number: 1, title: 'Ruth' }), ep({ id: 'e2', number: 2, title: 'Patience' }), ep({ id: 'e3', number: 3, title: 'Boundaries' })],
  } as unknown as SeriesDetail;

  it('lets the owner choose episodes and starts them together', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'job7', status: 'queued' }), { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/series/s1']}>
          <Routes>
            <Route path="/series/s1" element={<RemakeEpisodes s={series} />} />
            <Route path="/generations/:id" element={<p>Progress page</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Choose episodes' }));
    const start = screen.getByRole('button', { name: 'Make a new version' });
    expect(start).toBeDisabled();
    await userEvent.click(screen.getByRole('checkbox', { name: /Episode 1: Ruth/ }));
    await userEvent.click(screen.getByRole('checkbox', { name: /Episode 3: Boundaries/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Make 2 new versions' }));
    expect(fetchMock).toHaveBeenCalledWith('/api/series/s1/regenerate', expect.objectContaining({ method: 'POST', body: JSON.stringify({ episodeIds: ['e1', 'e3'] }) }));
    expect(await screen.findByText('Progress page')).toBeTruthy();
  });

  it('can choose every episode at once', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 202 })));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <RemakeEpisodes s={series} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Choose episodes' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'All episodes' }));
    expect(screen.getByRole('button', { name: 'Make 3 new versions' })).toBeEnabled();
  });
});
