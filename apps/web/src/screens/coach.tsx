import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { AudioLines, Check, ChevronLeft, Copy, Share2, Dumbbell, HelpCircle, Mic, RotateCcw, Send, Sparkles, Square, Swords, Theater, UserRound, Volume2, VolumeX } from 'lucide-react';
import { api, ApiError, streamApi, transcribeTurn, warmServer } from '../lib/api';
import { createCoachSpeaker } from '../lib/coach-voice';
import { useVoiceConversation, type ConversationTurn, type VoiceConversation } from '../lib/conversation';
import { useFeatures } from '../lib/features';
import { useVoiceInput, type VoiceInput } from '../lib/voice';
import { Button, Notice } from '../components/ui';
import { VisualView } from '../components/visual';
import { DocumentCard } from '../components/document-card';
import { copyText, shareText } from '../lib/share';
import { splitVisuals, withoutVisuals } from '@thinkmade/shared';

interface CoachMessage {
  id: string;
  role: 'user' | 'coach';
  content: string;
}

const SPEAK_KEY = 'tm-coach-speak';

/** Ways to practise the episode's thinking with the coach, each started with one tap (or by saying it). */
export const PRACTICE = [
  { label: 'Role-play', icon: Theater, prompt: "Let's role-play a realistic situation where this episode's thinking matters. You play the other person; set the scene briefly, then let me respond." },
  { label: 'Scenario', icon: Dumbbell, prompt: 'Give me a short, concrete scenario to work through with this thinking. Ask me what I would do, then challenge my reasoning.' },
  { label: 'Quiz me', icon: HelpCircle, prompt: 'Quiz me on this episode, one question at a time. Wait for my answer before the next one.' },
  { label: 'Apply it to me', icon: UserRound, prompt: 'Help me apply this to a real situation in my life. Ask me about it first, one question at a time.' },
  { label: 'Challenge me', icon: Swords, prompt: "Play devil's advocate: argue against how I'm thinking about this so I can test it. Start by asking what my view is." },
] as const;

/** Reads text aloud with the device's own voice (free and private; nothing leaves the device). */
function speak(text: string) {
  if (!('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.rate = 1;
  window.speechSynthesis.speak(u);
}

/** A coach reply: its words, then any chart or diagram it drew (a placeholder while one is being drawn). */
function CoachReply({ content }: { content: string }) {
  const { text, visuals, documents, drawing } = splitVisuals(content);
  return (
    <>
      {text && <p className="whitespace-pre-line text-[0.98rem] leading-relaxed">{text}</p>}
      {visuals.map((v, i) => (
        <VisualView key={i} v={v} />
      ))}
      {documents.map((d, i) => (
        <DocumentCard key={i} d={d} />
      ))}
      {drawing && (
        <p role="status" className="mt-3 rounded-xl border border-dashed border-line px-3 py-4 text-center text-sm text-muted">
          Making it…
        </p>
      )}
    </>
  );
}

/** Plain words of a message, without charts or files, for copying and sharing. */
export function messageText(m: CoachMessage): string {
  return m.role === 'coach' ? splitVisuals(m.content).text.trim() : m.content.trim();
}

/** What a shared message looks like: the words, then where they came from. */
export function sharedMessage(m: CoachMessage, episodeTitle: string, question?: CoachMessage): string {
  const words = messageText(m);
  const body = question ? `Me: ${messageText(question)}\n\nCoach: ${words}` : words;
  return `${body}\n\nFrom coaching on “${episodeTitle}” in ThinkMade`;
}

const ACTION = 'inline-flex min-h-9 items-center gap-1.5 rounded-full px-2.5 text-[0.85rem] font-semibold text-muted hover:bg-surface-2 hover:text-ink';

/** Copy and share for one message; a coach reply can also be shared with the question it answers. */
function MessageActions({ m, question, episodeTitle }: { m: CoachMessage; question?: CoachMessage | undefined; episodeTitle: string }) {
  const [note, setNote] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const show = (n: string | null) => {
    setNote(n);
    clearTimeout(timer.current);
    if (n) timer.current = setTimeout(() => setNote(null), 2500);
  };
  const who = m.role === 'user' ? 'question' : 'reply';
  const share = async (withQuestion: boolean) => {
    const r = await shareText(sharedMessage(m, episodeTitle, withQuestion ? question : undefined), `Coaching on ${episodeTitle}`);
    show(r === 'copied' ? 'Copied to share.' : r === 'failed' ? 'Could not share.' : null);
  };
  return (
    <div className={`flex flex-wrap items-center gap-1 ${m.role === 'user' ? 'justify-end self-end' : 'self-start'}`}>
      <button type="button" className={ACTION} aria-label={`Copy this ${who}`} onClick={async () => show((await copyText(messageText(m))) === 'copied' ? 'Copied.' : 'Could not copy.')}>
        <Copy aria-hidden size={15} /> Copy
      </button>
      <button type="button" className={ACTION} aria-label={`Share this ${who}`} onClick={() => void share(false)}>
        <Share2 aria-hidden size={15} /> Share
      </button>
      {question && (
        <button type="button" className={ACTION} aria-label="Share this reply with my question" onClick={() => void share(true)}>
          <Share2 aria-hidden size={15} /> Share with question
        </button>
      )}
      <span role="status" className="inline-flex items-center gap-1 text-[0.85rem] text-muted">
        {note && (
          <>
            {!note.startsWith('Could') && <Check aria-hidden size={14} />} {note}
          </>
        )}
      </span>
    </div>
  );
}

const PHASE_LABEL = { listening: 'Listening…', thinking: 'Thinking…', speaking: 'Speaking…', error: 'Stopped', off: '' } as const;

/** The hands-free conversation: one tap to start, then just talk. */
function TalkPanel({ talk }: { talk: VoiceConversation }) {
  if (talk.phase === 'off' || talk.phase === 'error') {
    return (
      <div className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-card">
        <Button onClick={talk.start} className="self-start">
          <AudioLines aria-hidden size={20} /> Talk with your coach
        </Button>
        <p className="text-sm text-muted">Hands-free: just talk, and your coach talks back. Interrupt any time, or ask several things at once.</p>
        {talk.error && <p role="alert" className="text-sm text-danger">{talk.error}</p>}
      </div>
    );
  }
  const ring =
    talk.phase === 'listening' ? 'border-sage bg-sage-soft animate-pulse' : talk.phase === 'speaking' ? 'border-accent-strong bg-accent-strong/15' : 'border-line bg-surface-2';
  return (
    <section aria-label="Spoken conversation" className="flex flex-col items-center gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 text-center shadow-card">
      <div aria-hidden className={`flex h-24 w-24 items-center justify-center rounded-full border-4 transition-colors ${ring}`}>
        {talk.phase === 'thinking' ? (
          <span className="flex gap-1.5">
            {[0, 150, 300].map((d) => (
              <span key={d} className="h-2.5 w-2.5 animate-bounce rounded-full bg-muted" style={{ animationDelay: `${d}ms` }} />
            ))}
          </span>
        ) : talk.phase === 'speaking' ? (
          <AudioLines size={36} className="text-accent-ink" />
        ) : (
          <Mic size={34} className="text-sage-ink" />
        )}
      </div>
      <p role="status" className="font-semibold">
        {PHASE_LABEL[talk.phase]}
      </p>
      <p aria-live="off" className="min-h-[3rem] max-w-prose text-[0.98rem] text-muted [overflow-wrap:anywhere]">
        {talk.phase === 'speaking' ? talk.coachLine : talk.caption ? `“${talk.caption}”` : talk.phase === 'listening' ? 'Go ahead, I’m listening.' : ''}
      </p>
      {talk.error && <p role="alert" className="text-sm text-danger">{talk.error}</p>}
      <Button variant="secondary" onClick={talk.stop}>
        <Square aria-hidden size={16} /> End conversation
      </Button>
    </section>
  );
}

export function CoachView({
  episodeTitle,
  series,
  messages,
  onSend,
  onCreatePodcast,
  sending,
  busy = sending,
  creating = false,
  error,
  onRetry,
  slow = false,
  voice,
  talk,
  allowVoiceInput = true,
}: {
  episodeTitle: string;
  /** The podcast this episode is from, to go back to. */
  series?: { id: string; title: string } | undefined;
  messages: CoachMessage[];
  onSend: (text: string) => void;
  onCreatePodcast: () => void;
  /** The coach is thinking: shows the thinking note. */
  sending: boolean;
  /** A reply is still on its way (thinking or streaming): no new question yet. */
  busy?: boolean;
  creating?: boolean;
  error?: string | null;
  /** Asks again for the reply that didn't come, when there is one to ask for. */
  onRetry?: (() => void) | undefined;
  /** The first try didn't answer and the app is trying again. */
  slow?: boolean;
  voice: VoiceInput;
  /** The hands-free conversation, when switched on. */
  talk?: VoiceConversation | null;
  allowVoiceInput?: boolean;
}) {
  const talking = !!talk && talk.phase !== 'off' && talk.phase !== 'error';
  const [text, setText] = useState('');
  const [speakReplies, setSpeakReplies] = useState(() => {
    try {
      return localStorage.getItem(SPEAK_KEY) === '1';
    } catch {
      return false;
    }
  });
  const endRef = useRef<HTMLDivElement>(null);
  const lastSpoken = useRef<string | null>(null);

  useEffect(() => {
    if (voice.transcript) setText((t) => (t.trim() ? `${t.trim()} ${voice.transcript}` : voice.transcript!));
  }, [voice.transcript]);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
    const last = messages.at(-1);
    // In a spoken conversation the coach already says its replies.
    if (speakReplies && !talking && last?.role === 'coach' && last.id !== 'streaming' && last.id !== lastSpoken.current) {
      lastSpoken.current = last.id;
      speak(withoutVisuals(last.content));
    }
  }, [messages, speakReplies, talking]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const q = text.trim();
    if (!q || busy) return;
    onSend(q);
    setText('');
  };

  const canSpeak = typeof window !== 'undefined' && 'speechSynthesis' in window;

  return (
    <div className="flex flex-col gap-4">
      <header>
        {series && (
          <Link to={`/series/${series.id}`} aria-label={`Back to the podcast: ${series.title}`} className="-ml-1 mb-1 inline-flex min-h-11 max-w-full items-center gap-1 rounded-full pr-3 text-[0.95rem] font-semibold text-accent-ink hover:bg-surface-2">
            <ChevronLeft aria-hidden size={20} className="shrink-0" />
            <span className="truncate">
              {series.title}
            </span>
          </Link>
        )}
        <p className="text-sm font-semibold text-muted">Coach Me</p>
        <h1 className="text-2xl">{episodeTitle}</h1>
        <p className="mt-1 text-[0.95rem] text-muted">Ask anything about this episode, or practise the thinking: role-play a situation, work through a scenario, or get quizzed.</p>
      </header>

      {talk?.supported && <TalkPanel talk={talk} />}

      <div role="log" aria-live="polite" aria-label="Coaching conversation" className="flex flex-col gap-3">
        {messages.length === 0 && <p className="text-muted">Your conversation is private and saved with this episode, so you can come back to it.</p>}
        {messages.map((m, i) => {
          const before = messages[i - 1];
          const done = m.id !== 'streaming' && !!messageText(m);
          return (
            <div key={m.id} className="flex flex-col gap-1">
              <div className={m.role === 'user' ? 'self-end max-w-[85%] rounded-2xl rounded-br-md bg-accent-strong px-4 py-3 text-on-accent' : 'self-start max-w-[90%] rounded-2xl rounded-bl-md border border-line bg-surface px-4 py-3 shadow-card'}>
                <span className="sr-only">{m.role === 'user' ? 'You: ' : 'Coach: '}</span>
                {m.role === 'user' ? <p className="whitespace-pre-line text-[0.98rem] leading-relaxed">{m.content}</p> : <CoachReply content={m.content} />}
              </div>
              {done && <MessageActions m={m} question={m.role === 'coach' && before?.role === 'user' ? before : undefined} episodeTitle={episodeTitle} />}
            </div>
          );
        })}
        {sending && (
          <p role="status" className="self-start text-sm text-muted">
            {slow ? 'Taking a little longer than usual. Still working on it…' : 'The coach is thinking…'}
          </p>
        )}
        <div ref={endRef} />
      </div>

      {error && (
        <Notice tone="error" role="alert">
          <span className="flex items-center justify-between gap-3">
            <span>{error}</span>
            {onRetry && !busy && (
              <button type="button" onClick={onRetry} className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-sm font-semibold text-ink">
                <RotateCcw aria-hidden size={14} /> Try again
              </button>
            )}
          </span>
        </Notice>
      )}
      {voice.error && <p role="alert" className="text-sm text-danger">{voice.error}</p>}

      {!talking && (
        <div role="group" aria-label="Practise" className="-mx-1 flex flex-wrap gap-2 px-1">
          {PRACTICE.map(({ label, icon: Icon, prompt }) => (
            <button
              key={label}
              type="button"
              disabled={busy}
              onClick={() => onSend(prompt)}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 text-sm font-semibold text-ink hover:bg-surface-2 disabled:opacity-50"
            >
              <Icon aria-hidden size={16} className="text-accent-ink" /> {label}
            </button>
          ))}
        </div>
      )}

      {!talking && <form onSubmit={submit} className="flex items-end gap-2 rounded-[var(--radius-card)] border border-line bg-surface p-2 shadow-card">
        <label htmlFor="coach-q" className="sr-only">Your question</label>
        <textarea
          id="coach-q"
          rows={2}
          value={text}
          maxLength={2000}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) submit(e);
          }}
          placeholder="Ask your coach…"
          className="min-h-12 flex-1 resize-none bg-transparent px-2 py-2 text-[1rem] text-ink placeholder:text-muted focus:outline-none"
        />
        {!allowVoiceInput ? null : voice.state === 'recording' ? (
          <button type="button" onClick={voice.stop} aria-label="Stop recording" className="flex h-11 w-11 items-center justify-center rounded-full bg-danger text-white">
            <Square aria-hidden size={18} />
          </button>
        ) : (
          <button type="button" onClick={voice.start} disabled={!voice.supported || voice.state === 'transcribing'} aria-label="Ask by voice" className="flex h-11 w-11 items-center justify-center rounded-full text-ink hover:bg-surface-2 disabled:opacity-50">
            <Mic aria-hidden size={20} />
          </button>
        )}
        <button type="submit" disabled={busy || !text.trim()} aria-label="Send" className="flex h-11 w-11 items-center justify-center rounded-full bg-accent-strong text-on-accent disabled:opacity-50">
          <Send aria-hidden size={18} />
        </button>
      </form>}

      <div className="flex flex-wrap items-center gap-2">
        {canSpeak && (
          <button
            type="button"
            aria-pressed={speakReplies}
            onClick={() => {
              const v = !speakReplies;
              setSpeakReplies(v);
              if (!v) window.speechSynthesis.cancel();
              try {
                localStorage.setItem(SPEAK_KEY, v ? '1' : '0');
              } catch {
                /* ignore */
              }
            }}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line px-4 text-sm font-semibold"
          >
            {speakReplies ? <Volume2 aria-hidden size={18} /> : <VolumeX aria-hidden size={18} />} Read answers aloud
          </button>
        )}
        {messages.some((m) => m.role === 'coach') && (
          <Button variant="secondary" onClick={onCreatePodcast} busy={creating}>
            <Sparkles aria-hidden size={18} /> Create a Podcast About This
          </Button>
        )}
      </div>
    </div>
  );
}

export function CoachScreen() {
  const { episodeId = '' } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const voice = useVoiceInput();
  const features = useFeatures();
  const [error, setError] = useState<string | null>(null);
  const [optimistic, setOptimistic] = useState<CoachMessage | null>(null);
  const q = useQuery({
    queryKey: ['coach', episodeId],
    queryFn: () =>
      api<{ session: { id: string } | null; episode: { id: string; title: string; seriesId?: string; seriesTitle: string }; language?: string; speechLang?: string; messages: CoachMessage[] }>(`/api/coach/${episodeId}`),
  });
  // Spoken turns go straight to the coach, in the podcast's language; the conversation log refreshes after each reply.
  const talk = useVoiceConversation(
    async (turn: ConversationTurn, signal: AbortSignal, onText: (soFar: string) => void) => {
      try {
        const res = await streamApi<{ reply: CoachMessage }>(
          `/api/coach/${episodeId}/messages`,
          { content: turn.text, spoken: true, ...(turn.interruptedAfter ? { interruptedAfter: turn.interruptedAfter } : {}) },
          onText,
          signal,
        );
        void qc.invalidateQueries({ queryKey: ['coach', episodeId] });
        return withoutVisuals(res.reply.content);
      } catch (err) {
        const body = err instanceof ApiError ? (err.body as { message?: string } | null) : null;
        throw new Error(body?.message ?? 'The coach could not answer just now. Please try again.');
      }
    },
    createCoachSpeaker,
    q.data?.speechLang ?? 'en-US',
    {
      // Names from the episode help the transcript spell them right.
      warm: warmServer,
      transcribe: (audio, signal) => transcribeTurn(audio, { language: q.data?.speechLang ?? 'en-US', hint: q.data ? `${q.data.episode.seriesTitle}. ${q.data.episode.title}.` : '' }, signal),
    },
  );
  // The reply streams in as the coach writes it.
  const [streaming, setStreaming] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  /** The question whose answer didn't come, to ask again with one tap. */
  const [unanswered, setUnanswered] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: (content: string) =>
      streamApi<{ message: CoachMessage; reply: CoachMessage }>(`/api/coach/${episodeId}/messages`, { content }, (soFar) => setStreaming(soFar || null), undefined, {
        onRetry: () => setSlow(true),
      }),
    onMutate: (content) => {
      setError(null);
      setUnanswered(null);
      setSlow(false);
      setStreaming(null);
      setOptimistic({ id: 'pending', role: 'user', content });
    },
    onSuccess: async (res) => {
      // Show the finished exchange straight away (in place of the streamed copy), then refresh from the server.
      setOptimistic(null);
      setStreaming(null);
      qc.setQueryData<{ messages: CoachMessage[] }>(['coach', episodeId], (old) => (old ? { ...old, messages: [...old.messages, res.message, res.reply] } : old));
      await qc.invalidateQueries({ queryKey: ['coach', episodeId] });
    },
    onError: (err, content) => {
      const body = err instanceof ApiError ? (err.body as { message?: string } | null) : null;
      setError(body?.message ?? 'You seem to be offline. Coaching needs a connection.');
      setUnanswered(content);
    },
    onSettled: () => {
      setOptimistic(null);
      setStreaming(null);
      setSlow(false);
    },
  });
  const create = useMutation({
    mutationFn: () => api<{ id: string }>('/api/generations', { method: 'POST', body: JSON.stringify({ topic: '', coachingSessionId: q.data?.session?.id }) }),
    onSuccess: ({ id }) => navigate(`/generations/${id}`),
    onError: (err) => {
      const body = err instanceof ApiError ? (err.body as { message?: string } | null) : null;
      setError(body?.message ?? 'We could not start a new podcast. Please try again.');
    },
  });

  if (q.isError) {
    const off = q.error instanceof ApiError && q.error.code === 'feature_off';
    return (
      <Notice tone="error" role="alert">
        {off ? 'Coach Me is turned off right now.' : navigator.onLine ? "This episode isn't available for coaching." : 'Coaching needs a connection.'}{' '}
        <Link className="underline" to="/library">Back to My Library</Link>
      </Notice>
    );
  }
  if (!q.data) return <p role="status" className="text-muted">Loading…</p>;
  const messages = [...q.data.messages, ...(optimistic ? [optimistic] : []), ...(optimistic && streaming ? [{ id: 'streaming', role: 'coach' as const, content: streaming }] : [])];
  return (
    <CoachView
      episodeTitle={q.data.episode.title}
      series={q.data.episode.seriesId ? { id: q.data.episode.seriesId, title: q.data.episode.seriesTitle } : undefined}
      messages={messages}
      onSend={(t) => send.mutate(t)}
      onCreatePodcast={() => create.mutate()}
      sending={send.isPending && !streaming}
      busy={send.isPending}
      creating={create.isPending}
      error={error}
      onRetry={unanswered ? () => send.mutate(unanswered) : undefined}
      slow={slow}
      voice={voice}
      talk={features.voiceCoaching ? talk : null}
      allowVoiceInput={features.voiceInput}
    />
  );
}
