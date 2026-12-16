import { useEffect, useRef, useState } from 'react';

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      action?: string;
      theme?: 'light' | 'dark' | 'auto';
      size?: 'normal' | 'compact' | 'flexible';
      callback?: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
    },
  ) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let scriptPromise: Promise<TurnstileApi> | null = null;

function loadTurnstileApi(): Promise<TurnstileApi> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Turnstile requires browser environment'));
  }
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${TURNSTILE_SCRIPT_SRC}"]`,
    );
    const finish = () => {
      if (window.turnstile) resolve(window.turnstile);
      else {
        scriptPromise = null;
        reject(new Error('Turnstile script loaded without global API'));
      }
    };
    const fail = () => {
      scriptPromise = null;
      reject(new Error('Failed to load Turnstile script'));
    };

    if (existing) {
      existing.addEventListener('load', finish, { once: true });
      existing.addEventListener('error', fail, { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.addEventListener('load', finish, { once: true });
    script.addEventListener('error', fail, { once: true });
    document.head.appendChild(script);
  });

  return scriptPromise;
}

interface TurnstileWidgetProps {
  sitekey: string;
  action: string;
  resetNonce: number;
  onToken: (token: string) => void;
  onLoadError?: () => void;
}

export function TurnstileWidget({
  sitekey,
  action,
  resetNonce,
  onToken,
  onLoadError,
}: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;
  const onLoadErrorRef = useRef(onLoadError);
  onLoadErrorRef.current = onLoadError;
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    let active = true;
    const el = containerRef.current;
    if (!el || !sitekey) return;

    setLoading(true);
    setLoadFailed(false);
    loadTurnstileApi()
      .then((api) => {
        if (!active || !containerRef.current) return;
        const id = api.render(containerRef.current, {
          sitekey,
          action,
          theme: 'dark',
          size: 'flexible',
          callback: (tok) => onTokenRef.current(tok),
          'expired-callback': () => onTokenRef.current(''),
          'error-callback': () => onTokenRef.current(''),
        });
        widgetIdRef.current = id;
        setLoading(false);
      })
      .catch(() => {
        if (active) {
          setLoading(false);
          setLoadFailed(true);
          onTokenRef.current('');
          onLoadErrorRef.current?.();
        }
      });

    return () => {
      active = false;
      const id = widgetIdRef.current;
      widgetIdRef.current = null;
      if (id && window.turnstile) {
        try {
          window.turnstile.remove(id);
        } catch {
          // ignore
        }
      }
    };
  }, [sitekey, action]);

  useEffect(() => {
    if (resetNonce === 0) return;
    onTokenRef.current('');
    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
      } catch {
        // ignore
      }
    }
  }, [resetNonce]);

  return (
    <div className="turnstile-box">
      {loading && !loadFailed && (
        <div className="turnstile-box__loading">正在加载安全验证…</div>
      )}
      <div ref={containerRef} />
      {loadFailed && (
        <div className="turnstile-box__fallback">人机验证组件加载失败，请关闭广告拦截器或刷新页面重试。</div>
      )}
    </div>
  );
}
