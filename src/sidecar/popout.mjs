// Standalone HD pop-out window launcher (`src/sidecar/popout.mjs`).

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const MAC_CHROMIUM_BINS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Arc.app/Contents/MacOS/Arc',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
];

/**
 * Open the standalone HD viewer URL in a compact chromeless `--app=` window when a
 * Chromium browser is present on macOS, falling back cleanly to the OS default browser.
 * Always passes array args (zero shell interpolation).
 */
export function launchPopoutWindow(
  url,
  {
    platform = process.platform,
    width = 1120,
    height = 740,
    existsFn = existsSync,
    spawnFn = spawn,
  } = {},
) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Invalid pop-out URL');
  }
  if (
    parsed.protocol !== 'http:' ||
    (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost')
  ) {
    throw new Error('Pop-out URL must point to loopback http://127.0.0.1 or localhost');
  }

  const safeW = Math.max(480, Math.min(2560, Math.round(Number(width) || 1120)));
  const safeH = Math.max(360, Math.min(1600, Math.round(Number(height) || 740)));

  const spawnDetached = (cmd, args, extra = {}) => {
    const child = spawnFn(cmd, args, { detached: true, stdio: 'ignore', ...extra });
    child.on?.('error', () => {
      // Non-fatal spawn error handled cleanly so the sidecar never crashes.
    });
    child.unref?.();
    return child;
  };

  if (platform === 'darwin') {
    const chromiumBin = MAC_CHROMIUM_BINS.find((bin) => existsFn(bin));
    if (chromiumBin) {
      spawnDetached(chromiumBin, [
        `--app=${parsed.toString()}`,
        `--window-size=${safeW},${safeH}`,
        '--new-window',
      ]);
      return { launched: true, mode: 'chromium-app', url: parsed.toString() };
    }
    spawnDetached('open', [parsed.toString()]);
    return { launched: true, mode: 'macos-open', url: parsed.toString() };
  }

  if (platform === 'win32') {
    spawnDetached('rundll32', ['url.dll,FileProtocolHandler', parsed.toString()], {
      windowsHide: true,
    });
    return { launched: true, mode: 'windows-default', url: parsed.toString() };
  }

  spawnDetached('xdg-open', [parsed.toString()]);
  return { launched: true, mode: 'linux-xdg-open', url: parsed.toString() };
}
