import { useEffect, useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Star } from 'lucide-react';
import { api, ApiError, FEEDBACK_REQUIRED_EVENT, OPEN_FEEDBACK_EVENT } from '../lib/api';
import { useSession } from '../lib/auth-client';
import { Button, Notice } from './ui';

/** Whether this person owes feedback before making more podcasts or episodes. */
export function useFeedbackStatus() {
  const { user } = useSession();
  return useQuery({
    queryKey: ['feedback', user?.id],
    queryFn: () => api<{ required: boolean; given: boolean }>('/api/me/feedback'),
    enabled: !!user,
    staleTime: 5 * 60_000,
  });
}

/** Opens the feedback form. */
export function openFeedback() {
  window.dispatchEvent(new Event(OPEN_FEEDBACK_EVENT));
}

const LABELS = ['Poor', 'Fair', 'Good', 'Very good', 'Excellent'];

/**
 * Asks for feedback on ThinkMade. It opens when the server says feedback is needed before making more
 * podcasts or episodes (after a listener's first podcast), or when the app asks for it.
 */
export function FeedbackGate() {
  const { user } = useSession();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [thanks, setThanks] = useState(false);
  const titleId = useId();
  const commentId = useId();

  useEffect(() => {
    const show = () => {
      setThanks(false);
      setError(null);
      setOpen(true);
      void qc.invalidateQueries({ queryKey: ['feedback'] });
    };
    window.addEventListener(FEEDBACK_REQUIRED_EVENT, show);
    window.addEventListener(OPEN_FEEDBACK_EVENT, show);
    return () => {
      window.removeEventListener(FEEDBACK_REQUIRED_EVENT, show);
      window.removeEventListener(OPEN_FEEDBACK_EVENT, show);
    };
  }, [qc]);

  if (!user || !open) return null;
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('/api/me/feedback', { method: 'POST', body: JSON.stringify({ rating, comment }) });
      await qc.invalidateQueries({ queryKey: ['feedback'] });
      setThanks(true);
    } catch (err) {
      setError((err instanceof ApiError && (err.body as { message?: string } | null)?.message) || 'Could not send your feedback. Please try again.');
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    setOpen(false);
    if (thanks) {
      setRating(0);
      setComment('');
    }
  };
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 sm:items-center">
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-md rounded-[var(--radius-card)] bg-surface p-5 shadow-card">
        {thanks ? (
          <>
            <h2 id={titleId} className="font-serif text-xl font-semibold">
              Thank you!
            </h2>
            <p className="mt-2 text-[0.95rem] text-muted">Your feedback helps us make ThinkMade better. You can carry on making podcasts and episodes now.</p>
            <div className="mt-4">
              <Button block onClick={close}>
                Continue
              </Button>
            </div>
          </>
        ) : (
          <>
            <h2 id={titleId} className="font-serif text-xl font-semibold">
              How is ThinkMade working for you?
            </h2>
            <p className="mt-2 text-[0.95rem] text-muted">Before you make more, please tell us what you think. It takes a minute, and we read every answer.</p>
            <fieldset className="mt-4">
              <legend className="text-sm font-semibold">Your rating</legend>
              <div className="mt-1 flex gap-1">
                {LABELS.map((label, i) => (
                  <button
                    key={label}
                    type="button"
                    aria-label={`${i + 1} out of 5: ${label}`}
                    aria-pressed={rating === i + 1}
                    onClick={() => setRating(i + 1)}
                    className="flex size-11 items-center justify-center rounded-full"
                  >
                    <Star aria-hidden size={28} className={i < rating ? 'fill-[var(--color-accent-strong)] text-accent-strong' : 'text-muted'} />
                  </button>
                ))}
              </div>
              {rating > 0 && <p className="text-sm text-muted">{LABELS[rating - 1]}</p>}
            </fieldset>
            <label htmlFor={commentId} className="mt-4 block text-sm font-semibold">
              What do you like, and what should we improve?
            </label>
            <textarea id={commentId} value={comment} onChange={(e) => setComment(e.target.value)} rows={4} maxLength={4000} className="mt-1 w-full rounded-xl border border-line bg-surface p-3" />
            {error && (
              <Notice tone="error" role="alert">
                {error}
              </Notice>
            )}
            <div className="mt-4 flex flex-col gap-2">
              <Button block disabled={rating === 0 || comment.trim().length < 10} busy={busy} onClick={() => void send()}>
                Send feedback
              </Button>
              <button type="button" onClick={close} className="min-h-11 text-sm font-semibold text-muted underline-offset-4 hover:underline">
                Not now
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
