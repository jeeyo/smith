import { useEffect, useRef, useState } from 'react';

/** The server sends something at least every 20 seconds; silence for longer means a dead connection. */
const SILENCE_MS = 45_000;
const RETRY_MS = [300, 1000, 2000, 5000];

/**
 * The server's events, over one connection for as long as the page is open. It is made again
 * whenever it breaks; `onBack` then has to load what was missed. Returns whether it is broken.
 */
export function useServerEvents(onEvent: (type: string, payload: any) => void, onBack: () => void): boolean {
  const [isLost, setIsLost] = useState(false);
  const handlers = useRef({ onEvent, onBack });
  handlers.current = { onEvent, onBack };

  useEffect(() => {
    let socket: WebSocket;
    let retry: number | undefined;
    let silence: number | undefined;
    let failures = 0;
    let wasOpen = false;
    let done = false;

    const again = () => {
      clearTimeout(silence);
      if (done) return;
      failures++;
      // One quick failure is not worth telling anyone about.
      if (failures > 1) setIsLost(true);
      clearTimeout(retry);
      retry = window.setTimeout(connect, RETRY_MS[Math.min(failures, RETRY_MS.length) - 1]);
    };
    /** Drops the connection without waiting for the browser to agree that it is gone. */
    const drop = () => {
      socket.onopen = socket.onmessage = socket.onclose = null;
      socket.close();
    };
    const listen = () => {
      clearTimeout(silence);
      silence = window.setTimeout(() => { drop(); again(); }, SILENCE_MS);
    };
    function connect() {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new WebSocket(`${protocol}//${window.location.host}/ws/events`);
      socket.onopen = () => {
        failures = 0;
        setIsLost(false);
        listen();
        if (wasOpen) handlers.current.onBack();
        wasOpen = true;
      };
      socket.onmessage = event => {
        listen();
        try {
          const { type, payload } = JSON.parse(event.data);
          if (type !== 'ping') handlers.current.onEvent(type, payload);
        } catch (err) {
          console.error('Could not handle an event', err);
        }
      };
      socket.onclose = again;
    }
    /** Back from sleep or from another app: no reason to wait for the next try. */
    const hurry = () => {
      if (document.visibilityState !== 'visible' || socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) return;
      clearTimeout(retry);
      connect();
    };

    connect();
    document.addEventListener('visibilitychange', hurry);
    window.addEventListener('online', hurry);
    return () => {
      done = true;
      clearTimeout(retry);
      clearTimeout(silence);
      document.removeEventListener('visibilitychange', hurry);
      window.removeEventListener('online', hurry);
      drop();
    };
  }, []);

  return isLost;
}
