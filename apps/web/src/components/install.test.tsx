import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15',
  chrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  firefox: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.7; rv:133.0) Gecko/20100101 Firefox/133.0',
};

function device(ua: string, { touch = 0, standalone = false }: { touch?: number; standalone?: boolean } = {}) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua);
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, get: () => touch });
  window.matchMedia = ((q: string) => ({ matches: standalone && q.includes('standalone'), media: q, addEventListener() {}, removeEventListener() {} })) as never;
}

/** A fresh copy of the install modules (the browser's install event is held at module level). */
async function load() {
  vi.resetModules();
  return import('./install');
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'share');
});

describe('install banner', () => {
  it('installs in one tap where the browser can install (Chrome, Edge, Android)', async () => {
    device(UA.chrome);
    const { InstallBanner } = await load();
    render(<InstallBanner delayMs={0} />);
    expect(screen.queryByRole('region', { name: 'Install ThinkMade' })).toBeNull();

    const prompt = vi.fn(async () => {});
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt, userChoice: Promise.resolve({ outcome: 'accepted' as const }) });
    act(() => void window.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);

    await userEvent.click(await screen.findByRole('button', { name: 'Install app' }));
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('region', { name: 'Install ThinkMade' })).toBeNull();
    expect(localStorage.getItem('tm-installed')).not.toBeNull();
  });

  it("on iPhone, one tap opens Apple's share menu (where Add to Home Screen is), with no instructions to read", async () => {
    device(UA.iphone, { touch: 5 });
    const share = vi.fn(async () => {});
    Object.defineProperty(navigator, 'share', { configurable: true, value: share });
    const { InstallBanner } = await load();
    render(<InstallBanner delayMs={0} />);
    await userEvent.click(screen.getByRole('button', { name: 'Add to Home Screen' }));
    expect(share).toHaveBeenCalledWith({ title: 'ThinkMade', url: `${location.origin}/` });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Install ThinkMade' })).toBeNull();
  });

  it('keeps the offer when the share menu is closed without choosing anything', async () => {
    device(UA.iphone, { touch: 5 });
    Object.defineProperty(navigator, 'share', { configurable: true, value: vi.fn(async () => Promise.reject(new DOMException('cancelled', 'AbortError'))) });
    const { InstallBanner } = await load();
    render(<InstallBanner delayMs={0} />);
    await userEvent.click(screen.getByRole('button', { name: 'Add to Home Screen' }));
    expect(screen.getByRole('region', { name: 'Install ThinkMade' })).toBeTruthy();
  });

  it('on a Mac in Safari, offers Add to Dock from the same one tap', async () => {
    device(UA.macSafari);
    const share = vi.fn(async () => {});
    Object.defineProperty(navigator, 'share', { configurable: true, value: share });
    const { InstallBanner } = await load();
    render(<InstallBanner delayMs={0} />);
    await userEvent.click(screen.getByRole('button', { name: 'Add to Dock' }));
    expect(share).toHaveBeenCalled();
  });

  it('is not shown when already opened as the installed app, in browsers that cannot install, or after Not now', async () => {
    device(UA.iphone, { touch: 5, standalone: true });
    Object.defineProperty(navigator, 'share', { configurable: true, value: vi.fn() });
    let mod = await load();
    const { unmount } = render(<mod.InstallBanner delayMs={0} />);
    expect(screen.queryByRole('region', { name: 'Install ThinkMade' })).toBeNull();
    unmount();

    device(UA.firefox);
    mod = await load();
    const second = render(<mod.InstallBanner delayMs={0} />);
    expect(screen.queryByRole('region', { name: 'Install ThinkMade' })).toBeNull();
    second.unmount();

    device(UA.iphone, { touch: 5 });
    localStorage.clear();
    mod = await load();
    const third = render(<mod.InstallBanner delayMs={0} />);
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.queryByRole('region', { name: 'Install ThinkMade' })).toBeNull();
    third.unmount();
    render(<mod.InstallBanner delayMs={0} />);
    expect(screen.queryByRole('region', { name: 'Install ThinkMade' })).toBeNull();
  });
});
