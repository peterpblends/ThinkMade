import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Bell, BellRing, Mail } from 'lucide-react';
import { api } from '../lib/api';
import { currentSubscription, deviceSupport, disableDevice, enableDevice, ENABLE_NOTE, sendTest, type DeviceSupport, type NotificationSettings } from '../lib/notifications';
import { Button } from './ui';

const INSTALL_HINT = 'On iPhone and iPad, notifications work once ThinkMade is on your Home Screen: tap Share, then Add to Home Screen, and open it from there.';

/** Whether this device has notifications on, and the account's notification settings. */
function useReadyNotifications() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['notifications'], queryFn: () => api<NotificationSettings>('/api/notifications'), staleTime: 60_000 });
  const [support, setSupport] = useState<DeviceSupport>(() => (typeof window === 'undefined' ? 'unsupported' : deviceSupport()));
  const [deviceOn, setDeviceOn] = useState<boolean | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    if (support !== 'supported') {
      setDeviceOn(false);
      return;
    }
    currentSubscription()
      .then((s) => live && setDeviceOn(!!s))
      .catch(() => live && setDeviceOn(false));
    return () => {
      live = false;
    };
  }, [support]);

  const turnOn = useMutation({
    mutationFn: () => enableDevice(settings.data!.publicKey),
    onSuccess: (r) => {
      setSupport(deviceSupport());
      if (r === 'on') {
        setDeviceOn(true);
        setNote(null);
      } else setNote(ENABLE_NOTE[r]);
      void qc.invalidateQueries({ queryKey: ['notifications'] });
    },
    onError: () => setNote("Notifications couldn't be turned on just now. Please try again."),
  });
  const turnOff = useMutation({
    mutationFn: disableDevice,
    onSuccess: () => {
      setDeviceOn(false);
      void qc.invalidateQueries({ queryKey: ['notifications'] });
    },
  });
  const setEmail = useMutation({
    mutationFn: (on: boolean) => api<{ emailWhenReady: boolean }>('/api/notifications', { method: 'PATCH', body: JSON.stringify({ emailWhenReady: on }) }),
    onSuccess: (r) => qc.setQueryData<NotificationSettings>(['notifications'], (old) => (old ? { ...old, emailWhenReady: r.emailWhenReady } : old)),
    onError: () => setNote("That couldn't be saved just now. Please try again."),
  });
  return { settings, support, deviceOn, note, setNote, turnOn, turnOff, setEmail };
}

/** On the progress screen: one tap to hear when the podcast is ready, instead of waiting on the page. */
export function NotifyWhenReady() {
  const n = useReadyNotifications();
  if (!n.settings.data || n.deviceOn === null) return null;
  const email = n.settings.data.emailWhenReady;
  if (n.deviceOn || (email && n.support !== 'supported')) {
    return (
      <p role="status" className="flex items-center gap-2 text-[0.95rem] text-muted">
        <BellRing aria-hidden size={18} className="shrink-0 text-accent-ink" />
        {n.deviceOn ? "We'll send a notification to this device when it's ready." : "We'll email you when it's ready."}
      </p>
    );
  }
  return (
    <section aria-labelledby="notify-ready" className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-card">
      <h2 id="notify-ready" className="flex items-center gap-2 text-lg">
        <Bell aria-hidden size={20} className="text-accent-ink" /> Get told when it's ready
      </h2>
      {n.support === 'install-first' && <p className="text-[0.95rem] text-muted">{INSTALL_HINT}</p>}
      {n.support === 'blocked' && <p className="text-[0.95rem] text-muted">{ENABLE_NOTE.denied}</p>}
      <div className="flex flex-wrap gap-2">
        {n.support === 'supported' && (
          <Button className="min-h-11" busy={n.turnOn.isPending} onClick={() => n.turnOn.mutate()}>
            <Bell aria-hidden size={18} /> Notify me
          </Button>
        )}
        {!email && (
          <Button variant={n.support === 'supported' ? 'ghost' : 'primary'} className="min-h-11" busy={n.setEmail.isPending} onClick={() => n.setEmail.mutate(true)}>
            <Mail aria-hidden size={18} /> Email me
          </Button>
        )}
      </div>
      {email && <p className="text-sm text-muted">We'll also email you when it's ready.</p>}
      {n.note && (
        <p role="alert" className="text-sm text-danger">
          {n.note}
        </p>
      )}
    </section>
  );
}

/** In Settings: notifications on this device, and email. */
export function NotificationsSettings() {
  const n = useReadyNotifications();
  const [tested, setTested] = useState<string | null>(null);
  const test = useMutation({
    mutationFn: sendTest,
    onSuccess: () => setTested('Sent. It should appear in a moment.'),
    onError: () => setTested("The test couldn't be sent. Try turning notifications off and on again."),
  });
  if (n.settings.isError) return <p className="text-[0.95rem] text-muted">Notification settings couldn't be loaded just now.</p>;
  if (!n.settings.data) return <p className="text-muted">Loading…</p>;
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[0.95rem] text-muted">Hear when a podcast you made is ready to listen, so you don't have to wait on the page.</p>
      {n.support === 'supported' ? (
        <label className="flex min-h-11 cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            className="mt-1 h-5 w-5 accent-[var(--color-accent-strong)]"
            checked={!!n.deviceOn}
            disabled={n.deviceOn === null || n.turnOn.isPending || n.turnOff.isPending}
            onChange={(e) => (e.target.checked ? n.turnOn.mutate() : n.turnOff.mutate())}
          />
          <span className="flex flex-col gap-1">
            <span className="font-semibold">Notifications on this device</span>
            <span className="text-sm text-muted">Turn this on on each phone or computer where you want them.</span>
          </span>
        </label>
      ) : (
        <p className="text-[0.95rem]">{n.support === 'install-first' ? INSTALL_HINT : n.support === 'blocked' ? ENABLE_NOTE.denied : ENABLE_NOTE.unavailable}</p>
      )}
      {n.deviceOn && (
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" className="min-h-11" busy={test.isPending} onClick={() => test.mutate()}>
            Send a test notification
          </Button>
          {tested && (
            <span role="status" className="text-sm text-muted">
              {tested}
            </span>
          )}
        </div>
      )}
      <label className="flex min-h-11 cursor-pointer items-start gap-3">
        <input
          type="checkbox"
          className="mt-1 h-5 w-5 accent-[var(--color-accent-strong)]"
          checked={n.settings.data.emailWhenReady}
          disabled={n.setEmail.isPending}
          onChange={(e) => n.setEmail.mutate(e.target.checked)}
        />
        <span className="flex flex-col gap-1">
          <span className="font-semibold">Email me when a podcast is ready</span>
          <span className="text-sm text-muted">Sent to the email address you sign in with.</span>
        </span>
      </label>
      {n.note && (
        <p role="alert" className="text-sm text-danger">
          {n.note}
        </p>
      )}
    </div>
  );
}
