// Shared constants and bounds (`src/shared/constants.mjs`).

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');

function loadPackageVersion() {
  try {
    const pkg = JSON.parse(readFileSync(resolve(REPO_ROOT, 'package.json'), 'utf8'));
    if (typeof pkg.version === 'string' && pkg.version.trim()) {
      return pkg.version.trim();
    }
  } catch {
    // Fall back to default version if package.json cannot be read.
  }
  return '0.3.12';
}

export const PLUGIN_ID = 'agy-computer-use';
export const PLUGIN_DISPLAY_NAME = 'AGY Computer Use';
export const PLUGIN_VERSION = loadPackageVersion();
export const SIDECAR_ID = 'live_pane';
export const SIDECAR_URI = 'sidecar://agy-computer-use/live_pane/';
export const CUSTOMIZATION_URI = 'customization://agy-computer-use';

export const SESSION_LABEL = 'agy-cu-monitor';

export const MIN_FRAME_DIMENSION = 240;
export const DEFAULT_COMPACT_DIMENSION = 680;
export const DEFAULT_EXPANDED_DIMENSION = 1600;
export const MAX_FRAME_DIMENSION = 2560;

export const DEFAULT_STREAM_FORMAT = 'jpeg';
export const DEFAULT_JPEG_QUALITY = 82;
export const MIN_JPEG_QUALITY = 30;
export const MAX_JPEG_QUALITY = 95;
export const FRAME_MICRO_CACHE_TTL_MS = 20;

export const RPC_INIT_TIMEOUT_MS = 10_000;
export const RPC_CALL_TIMEOUT_MS = 8_000;
export const CAPTURE_TIMEOUT_MS = 5_000;
export const STATE_CACHE_TTL_MS = 1_000;
export const CHILD_KILL_GRACE_MS = 1_500;

export const DEFAULT_VIRTUAL_DISPLAY = Object.freeze({
  name: 'Agent Desktop',
  width: 1280,
  height: 800,
});

export const MAX_JSON_BODY_BYTES = 64 * 1024;
export const MAX_FRAME_CACHE_ENTRIES = 8;
export const MAX_RPC_LINE_BYTES = 32 * 1024 * 1024;
