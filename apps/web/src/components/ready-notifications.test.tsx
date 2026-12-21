import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationsSettings, NotifyWhenReady } from './ready-notifications';

const KEY = 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM';
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/device-1';

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
let emailWhenReady: boolean;
let subscription: { endpoint: string; toJSON: () => unknown; unsubscribe: () => Promise<boolean> } | null;
let registration: Record<string, unknown>;

function wrap(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  calls = [];
  emailWhenReady = false;
  subscription = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      if (method === 'PATCH') emailWhenReady = (body as { emailWhenReady: boolean }).emailWhenReady;
      const json = url.endsWith('/api/notifications') ? { publicKey: KEY, emailWhenReady, devices: subscription ? 1 : 0 } : { ok: true };
      return new Response(JSON.stringify(json), { status: 200, headers: { 'content-type': 'application/json' } });
    }),
  );
  const pushManager = {
    getSubscription: async () => subscription,
    subscribe: vi.fn(async () => {
      subscription = { endpoint: ENDPOINT, toJSON: () => ({ endpoint: ENDPOINT, keys: { p256dh: 'p256', auth: 'auth' } }), unsubscribe: async () => ((subscription = null), true) };
      return subscription;
    }),
  };
  registration = { pushManager, update: async () => {}, active: {}, waiting: null, installing: null };
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistration: async () => registration, ready: Promise.resolve(registration), addEventListener: vi.fn(), removeEventListener: vi.fn() } });
  vi.stubGlobal('PushManager', function PushManager() {});
  vi.stubGlobal('Notification', { permission: 'default', requestPermission: vi.fn(async () => 'granted') });
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
  vi.restoreAllMocks();
});

describe('notify when ready', () => {
  it('turns on notifications for this device with one tap', async () => {
    wrap(<NotifyWhenReady />);
    await userEvent.click(await screen.findByRole('button', { name: 'Notify me' }));
    expect(await screen.findByText("We'll send a notification to this device when it's ready.")).toBeInTheDocument();
    const signUp = calls.find((c) => c.url === '/api/notifications/devices' && c.method === 'POST');
    expect(signUp?.body).toEqual({ endpoint: ENDPOINT, keys: { p256dh: 'p256', auth: 'auth' } });
  });

  it('on an iPhone browser tab, explains Add to Home Screen and offers email instead', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1');
    wrap(<NotifyWhenReady />);
    expect(await screen.findByText(/add to home screen/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Notify me' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Email me' }));
    expect(await screen.findByText("We'll email you when it's ready.")).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ emailWhenReady: true });
  });

  it('asks for the app update first when the running version cannot show notifications yet', async () => {
    registration.waiting = {};
    wrap(<NotifyWhenReady />);
    await userEvent.click(await screen.findByRole('button', { name: 'Notify me' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('A new version of ThinkMade is ready. Tap Update');
    expect(calls.some((c) => c.url === '/api/notifications/devices')).toBe(false);
  });

  it('settings turn this device and email on and off, and send a test', async () => {
    wrap(<NotificationsSettings />);
    const device = await screen.findByRole('checkbox', { name: /notifications on this device/i });
    await userEvent.click(device);
    expect(await screen.findByRole('button', { name: 'Send a test notification' })).toBeInTheDocument();
    expect(device).toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: 'Send a test notification' }));
    expect(await screen.findByText(/Sent\./)).toBeInTheDocument();
    expect(calls.find((c) => c.url === '/api/notifications/test')?.body).toEqual({ endpoint: ENDPOINT });

    await userEvent.click(screen.getByRole('checkbox', { name: /email me when a podcast is ready/i }));
    expect(await screen.findByRole('checkbox', { name: /email me/i })).toBeChecked();

    await userEvent.click(device);
    expect(calls.find((c) => c.url === '/api/notifications/devices' && c.method === 'DELETE')?.body).toEqual({ endpoint: ENDPOINT });
    expect(screen.getByRole('checkbox', { name: /notifications on this device/i })).not.toBeChecked();
  });
});
