import { useEffect, useState } from "react";
import { base, type Session } from "./auth";

export type PushUiState =
  | "checking"
  | "unsupported"
  | "disabled"
  | "denied"
  | "signed-out"
  | "ready"
  | "subscribed";

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const output = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}

export function PushAlertsView({
  state,
  busy,
  message,
  onEnable,
  onDisable,
}: {
  state: PushUiState;
  busy: boolean;
  message: string;
  onEnable: () => void;
  onDisable: () => void;
}) {
  return (
    <div className="push-alerts" role="region" aria-label="Wicket push alerts">
      <div className="push-alerts-main">
        <span className="push-bell" data-active={state === "subscribed" || undefined} aria-hidden="true">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
            <path d="M13.73 21a2 2 0 0 1-3.46 0" />
          </svg>
        </span>
        {state === "subscribed" ? (
          <button type="button" className="push-btn" disabled={busy} onClick={onDisable}>
            {busy ? "Updating…" : "Disable Wicket Alerts"}
          </button>
        ) : state === "ready" ? (
          <button type="button" className="push-btn push-btn-primary" disabled={busy} onClick={onEnable}>
            {busy ? "Enabling…" : "Enable Wicket Alerts"}
          </button>
        ) : state === "signed-out" ? (
          <a className="push-note-link" href="#login">Log in for wicket alerts</a>
        ) : state === "denied" ? (
          <span className="push-note">Wicket alerts blocked in browser settings</span>
        ) : state === "unsupported" ? (
          <span className="push-note">Push alerts unsupported in this browser</span>
        ) : state === "disabled" ? (
          <span className="push-note">Wicket alerts unavailable</span>
        ) : (
          <span className="push-note">Checking alert support…</span>
        )}
      </div>
      {message && <p className="push-status" role="status">{message}</p>}
    </div>
  );
}

export default function PushAlerts({
  matchId,
  session,
}: {
  matchId: string;
  session: Session | null;
}) {
  const [state, setState] = useState<PushUiState>("checking");
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    const supported =
      typeof window !== "undefined" &&
      "serviceWorker" in navigator &&
      "PushManager" in window &&
      "Notification" in window;

    if (!supported) {
      setState("unsupported");
      return;
    }
    if (Notification.permission === "denied") {
      setState("denied");
      return;
    }

    fetch(`${base}/api/push/config`, { cache: "no-store", signal: AbortSignal.timeout(6000) })
      .then((res) => res.json() as Promise<{ enabled: boolean; publicKey: string | null }>)
      .then(async (cfg) => {
        if (!active) return;
        if (!cfg.enabled || !cfg.publicKey) {
          setState("disabled");
          return;
        }
        setPublicKey(cfg.publicKey);
        if (!session) {
          setState("signed-out");
          return;
        }
        const statusRes = await fetch(`${base}/api/push/matches/${encodeURIComponent(matchId)}/status`, {
          headers: { Authorization: `Bearer ${session.token}` },
          cache: "no-store",
          signal: AbortSignal.timeout(6000),
        });
        if (!active) return;
        if (!statusRes.ok) {
          setState("ready");
          return;
        }
        const status = (await statusRes.json()) as { subscribed: boolean };
        setState(status.subscribed && Notification.permission === "granted" ? "subscribed" : "ready");
      })
      .catch(() => {
        if (active) setState("disabled");
      });

    return () => {
      active = false;
    };
  }, [matchId, session]);

  async function enable() {
    if (!session || !publicKey) return;
    setBusy(true);
    setMessage("");
    try {
      // Request permission strictly in response to the explicit button click.
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setState(permission === "denied" ? "denied" : "ready");
        setMessage(permission === "denied" ? "Permission denied." : "Permission not granted.");
        return;
      }
      const registration = await navigator.serviceWorker.register("/sw.js");
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
      }
      const json = subscription.toJSON();
      const res = await fetch(`${base}/api/push/matches/${encodeURIComponent(matchId)}/subscribe`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({
          endpoint: json.endpoint,
          keys: json.keys,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error("Failed to save subscription.");
      setState("subscribed");
      setMessage("Wicket alerts enabled.");
    } catch {
      setMessage("Could not enable wicket alerts.");
    } finally {
      setBusy(false);
    }
  }

  async function disable() {
    if (!session) return;
    setBusy(true);
    setMessage("");
    try {
      const registration = await navigator.serviceWorker.getRegistration("/sw.js");
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        await fetch(`${base}/api/push/matches/${encodeURIComponent(matchId)}/unsubscribe`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${session.token}`,
          },
          body: JSON.stringify({ endpoint: subscription.endpoint }),
          signal: AbortSignal.timeout(8000),
        });
        await subscription.unsubscribe().catch(() => {});
      }
      setState("ready");
      setMessage("Wicket alerts disabled.");
    } catch {
      setMessage("Could not disable wicket alerts.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <PushAlertsView
      state={state}
      busy={busy}
      message={message}
      onEnable={enable}
      onDisable={disable}
    />
  );
}
