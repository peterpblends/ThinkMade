import { useQuery } from '@tanstack/react-query';
import { Star } from 'lucide-react';
import { api } from '../../lib/api';
import { Card, PageHeader } from '../../components/ui';

interface Feedback { id: string; rating: number; comment: string; createdAt: string; email: string | null; name: string | null }

/** What listeners have said about ThinkMade (asked for after their first podcast). */
export function AdminFeedback() {
  const q = useQuery({ queryKey: ['admin', 'feedback'], queryFn: () => api<{ feedback: Feedback[]; count: number; average: number | null }>('/api/admin/feedback') });
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Feedback" subtitle="Listeners are asked for feedback after their first podcast, before they make another one or add episodes. Administrators aren't asked." />
      {q.data && (
        <p className="text-sm text-muted">
          {q.data.count === 0 ? 'No feedback yet.' : `${q.data.count} response${q.data.count === 1 ? '' : 's'} · average rating ${q.data.average ?? '–'} out of 5`}
        </p>
      )}
      {q.isError && <p role="alert" className="text-danger">Feedback could not be loaded. Please try again.</p>}
      <ul className="flex flex-col gap-3">
        {q.data?.feedback.map((f) => (
          <li key={f.id}>
            <Card className="flex flex-col gap-2">
              <p className="flex items-center gap-0.5" aria-label={`Rated ${f.rating} out of 5`}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <Star key={n} aria-hidden size={18} className={n <= f.rating ? 'fill-[var(--color-accent-strong)] text-accent-strong' : 'text-muted'} />
                ))}
              </p>
              <p className="whitespace-pre-line">{f.comment}</p>
              <p className="text-xs text-muted">
                {new Date(f.createdAt).toLocaleString()} · {f.name ? `${f.name} (${f.email ?? 'no email'})` : (f.email ?? 'Deleted account')}
              </p>
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}
