// Shared app-name / bundle-ID / localized macOS alias normalization (`src/pip/app-match.mjs`).

export const APP_NAME_ALIASES = Object.freeze({
  calculator: ['calculator', '计算器'],
  notes: ['notes', '备忘录'],
  finder: ['finder', '访达'],
  terminal: ['terminal', '终端'],
  textedit: ['textedit', '文本编辑'],
  calendar: ['calendar', '日历'],
  reminders: ['reminders', '提醒事项'],
  messages: ['messages', '信息'],
  music: ['music', '音乐'],
  photos: ['photos', '照片'],
  preview: ['preview', '预览'],
  safari: ['safari'],
  chrome: ['chrome', 'google chrome'],
  googlechrome: ['chrome', 'google chrome'],
  wechat: ['wechat', '微信'],
  systempreferences: ['system settings', 'system preferences', '系统设置', '系统偏好设置'],
  systemsettings: ['system settings', 'system preferences', '系统设置', '系统偏好设置'],
  activitymonitor: ['activity monitor', '活动监视器'],
});

export function buildAppMatchTokens(rawApp) {
  const clean = String(rawApp || '').trim().toLowerCase();
  if (!clean) return [];
  const tokens = new Set([clean]);
  const fromPath = clean.replace(/\/+$/, '').split('/').pop().replace(/\.app$/i, '');
  if (fromPath) tokens.add(fromPath);
  if (clean.includes('.')) {
    const tail = clean.split('.').pop();
    if (tail && tail.length >= 2) tokens.add(tail);
  }
  for (const tok of [...tokens]) {
    const key = tok.replace(/[\s_-]+/g, '');
    const aliases = APP_NAME_ALIASES[key];
    if (aliases) {
      for (const a of aliases) tokens.add(a);
    }
  }
  return [...tokens];
}
