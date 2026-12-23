import type { GoalChatMessage } from '../shared/types.ts';

/**
 * Notifications through the browser's own API. In the desktop app, whose web view has none,
 * the shell's notification plugin provides the same one.
 */

const KEY = 'smith_notifications';

export type NotificationSetting = 'on' | 'off' | 'blocked' | 'unsupported';

export function notificationSetting(): NotificationSetting {
  if (typeof Notification === 'undefined') return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  try {
    if (localStorage.getItem(KEY) === 'off') return 'off';
  } catch {}
  return Notification.permission === 'granted' ? 'on' : 'off';
}

/** Must be called from a click or a key press; browsers refuse to ask otherwise. */
export async function setNotifications(on: boolean): Promise<NotificationSetting> {
  try {
    localStorage.setItem(KEY, on ? 'on' : 'off');
  } catch {}
  if (on && typeof Notification !== 'undefined' && Notification.permission !== 'granted') await Notification.requestPermission();
  return notificationSetting();
}

/** Asks once, when the user gives a team work to wait for, unless they have decided already. */
export function offerNotifications() {
  try {
    if (localStorage.getItem(KEY)) return;
  } catch {}
  if (typeof Notification !== 'undefined' && Notification.permission === 'default') void setNotifications(true);
}

const plain = (markdown: string) => markdown.replace(/[*`#>]/g, '').replace(/\s+/g, ' ').trim();

/** What a chat message has to tell a user who is not looking, or null for one that can wait. */
export function newsIn(message: GoalChatMessage): { title: string; body: string } | null {
  if (message.sender === 'user') return null;
  const title = {
    question: 'needs an answer',
    paused: 'is paused',
    waiting: 'cannot go on right now',
    plan: 'has a plan for you',
    completed: 'is finished',
    reply: `has an answer${message.peer ? ` from @${message.peer}` : ''}`
  }[message.kind as string];
  if (!title) return null;
  const body = plain(message.content);
  return { title, body: body.length > 180 ? `${body.slice(0, 179)}…` : body };
}

export function notify(title: string, body: string, tag: string, onClick: () => void) {
  if (notificationSetting() !== 'on') return;
  try {
    const shown = new Notification(title, { body, tag });
    shown.onclick = () => {
      window.focus();
      onClick();
    };
  } catch {
    // Android browsers have the API but allow it only to service workers.
  }
}
