/**
 * Takes the screenshots of the README and the manual from the demo server:
 *
 *   npm run build && node --import tsx scripts/demo-server.ts      (keep it running, freshly started; SHELL=/bin/sh gives a plain prompt)
 *   CHROME=/path/to/chrome node --import tsx scripts/screenshots.ts
 */
import path from 'node:path';
import puppeteer, { Page } from 'puppeteer-core';

const url = process.env.DEMO_URL || 'http://127.0.0.1:4199';
const chrome = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const out = path.resolve('docs/images');

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** Clicks the first visible element of `selector` holding `text`. */
async function click(page: Page, selector: string, text: string) {
  await page.waitForFunction((s, t) => [...document.querySelectorAll<HTMLElement>(s)].some(e => e.offsetParent && e.textContent?.includes(t)), { timeout: 10_000 }, selector, text);
  await page.evaluate((s, t) => [...document.querySelectorAll<HTMLElement>(s)].find(e => e.offsetParent && e.textContent?.includes(t))!.click(), selector, text);
  await wait(500);
}
async function shot(page: Page, name: string) {
  await wait(400);
  await page.screenshot({ path: path.join(out, `${name}.png`) });
  console.log(name);
}
async function open(page: Page, session: string) {
  await page.evaluateOnNewDocument(id => {
    localStorage.clear();
    localStorage.setItem('smith_active_session_id', id);
  }, session);
  await page.goto(url, { waitUntil: 'load' });
  // The startup dialog leaves by itself.
  await wait(4500);
}

const browser = await puppeteer.launch({ executablePath: chrome, headless: true });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });

  await open(page, 'demo-auth');
  await shot(page, 'board');
  await click(page, 'button', 'Plan changes');
  await shot(page, 'plan-changes');
  await click(page, 'button', 'Board');
  await click(page, 'main button', 'Refresh token lifetime');
  await shot(page, 'card-question');

  const finished = await browser.newPage();
  await finished.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
  await open(finished, 'demo-greeting');
  await shot(finished, 'goal-complete');
  await click(finished, 'button', 'View changes');
  await finished.waitForSelector('[aria-label="Comment on line 3"]');
  await finished.click('[aria-label="Comment on line 3"]');
  await finished.keyboard.type('Say "Welcome" instead of "Hello"');
  await finished.keyboard.press('Enter');
  await shot(finished, 'diff-comment');
  await finished.click('[aria-label="Close files"]');
  await click(finished, 'button', 'New session');
  await shot(finished, 'new-session');

  const settings = await browser.newPage();
  await settings.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
  await open(settings, 'demo-greeting');
  await click(settings, 'aside button', 'Settings');
  await shot(settings, 'settings');

  const terminal = await browser.newPage();
  await terminal.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
  await open(terminal, 'demo-auth');
  await terminal.click('header [title*="erminal"], header [aria-label*="erminal"]');
  await wait(1500);
  await terminal.keyboard.type('git log --oneline --all | head -5');
  await terminal.keyboard.press('Enter');
  await wait(800);
  await shot(terminal, 'terminal');

  const phone = await browser.newPage();
  await phone.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await open(phone, 'demo-auth');
  await shot(phone, 'mobile-chat');
  await click(phone, 'main button', 'Board');
  await shot(phone, 'mobile-board');
} finally {
  await browser.close();
}
