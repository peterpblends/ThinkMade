import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/auth-client', () => ({
  useSession: () => ({ user: { id: 'u1' }, isPending: false, refetch: vi.fn() }),
}));

const { FeedbackGate } = await import('./feedback-gate');
const { ApiError } = await import('../lib/api');

afterEach(() => vi.unstubAllGlobals());

describe('the feedback form', () => {
  it('opens when the server needs feedback first, and sends a rating with a few words', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => new Response(JSON.stringify(init?.method === 'POST' ? { required: false, given: true } : { required: true, given: false }), { status: init?.method === 'POST' ? 201 : 200 }));
    vi.stubGlobal('fetch', fetchMock);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FeedbackGate />
      </QueryClientProvider>,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    // A request was refused until feedback is given.
    act(() => void new ApiError(403, 'feedback_required', null));
    const dialog = await screen.findByRole('dialog', { name: 'How is ThinkMade working for you?' });
    expect(dialog).toBeTruthy();
    const send = screen.getByRole('button', { name: 'Send feedback' });
    expect(send).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: /4 out of 5/ }));
    await userEvent.type(screen.getByRole('textbox', { name: /what do you like/i }), 'Great stories, but episodes could be longer.');
    expect(send).toBeEnabled();
    await userEvent.click(send);
    expect(fetchMock).toHaveBeenCalledWith('/api/me/feedback', expect.objectContaining({ method: 'POST', body: JSON.stringify({ rating: 4, comment: 'Great stories, but episodes could be longer.' }) }));
    expect(await screen.findByText('Thank you!')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
