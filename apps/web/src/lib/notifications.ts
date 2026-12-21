import { api } from './api';

export interface NotificationSettings {
  publicKey: string;
  emailWhenReady: boolean;
  /** Devices of this account with notifications on. */
  devices: number;
}

/** Why this device can't show notifications, if it can't. */
export type DeviceSupport = 'supported' | 'install-first' | 'unsupported' | 'blocked';

function isIos(): boolean {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function isStandalone(): boolean {
  return window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function deviceSupport(): DeviceSupport {
  const capable = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  // iPhone and iPad show web notifications only for apps added to the Home Screen.
  if (isIos() && !isStandalone()) return 'install-first';
  if (!capable) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  return 'supported';
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ?? null;
}

/** This device's push subscription, if notifications are on here. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await registration();
  return (await reg?.pushManager.getSubscription()) ?? null;
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const padded = (base64url + '='.repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export type EnableResult = 'on' | 'denied' | 'update-first' | 'unavailable';

/** Asks permission, signs this device up with the browser's push service, and tells the server. */
export async function enableDevice(publicKey: string): Promise<EnableResult> {
  // Asked first, straight from the tap: Safari only shows the question in response to one.
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return 'denied';
  const reg = await registration();
  if (!reg) return 'unavailable';
  // A newer app version waiting to start knows how to show notifications; the running one may not.
  await reg.update().catch(() => {});
  if (reg.waiting || (reg.installing && reg.active)) return 'update-first';
  if (!reg.active) await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
  const json = sub.toJSON();
  await api('/api/notifications/devices', { method: 'POST', body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys }) });
  return 'on';
}

export async function disableDevice(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  await api('/api/notifications/devices', { method: 'DELETE', body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}

export async function sendTest(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) throw new Error('Notifications are not on for this device.');
  await api('/api/notifications/test', { method: 'POST', body: JSON.stringify({ endpoint: sub.endpoint }) });
}

export const ENABLE_NOTE: Record<Exclude<EnableResult, 'on'>, string> = {
  denied: 'Notifications are blocked for ThinkMade. Allow them in your browser or phone settings, then try again.',
  'update-first': 'A new version of ThinkMade is ready. Tap Update, then turn notifications on.',
  unavailable: "This browser can't show notifications from ThinkMade.",
};
