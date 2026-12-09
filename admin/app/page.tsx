"use client";

import { useCallback, useEffect, useState } from "react";

import { nextAdminView } from "../../src/admin/view.ts";

type AdminView = {
  signedIn: boolean;
  login?: string;
  csrf?: string;
  error?: string;
  wifi?: { ssid: string; passwordSet: boolean } | null;
  pairingKeySet?: boolean;
};

export default function AdminPage() {
  const [view, setView] = useState<AdminView>({ signedIn: false });
  const [error, setError] = useState("");
  const [wifiSsid, setWifiSsid] = useState("");
  const [wifiPassword, setWifiPassword] = useState("");
  const [pairingKey, setPairingKey] = useState("");

  const apply = useCallback((next: AdminView) => {
    setView((current) => nextAdminView(current, next));
    setError(typeof next.error === "string" ? next.error : "");
  }, []);

  const load = useCallback(async () => {
    const response = await fetch("/api/admin", { credentials: "same-origin" });
    apply((await response.json()) as AdminView);
  }, [apply]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(timer);
  }, [load]);

  async function send(body: Record<string, unknown>, method = "POST"): Promise<void> {
    const response = await fetch("/api/admin", {
      method,
      credentials: "same-origin",
      headers: {
        "content-type": "application/json",
        "x-csrf-token": view.csrf ?? "",
      },
      body: method === "GET" ? undefined : JSON.stringify(body),
    });
    apply((await response.json()) as AdminView);
  }

  if (!view.signedIn) {
    return (
      <main>
        <h1>Radio Days</h1>
        <p>Sign in from a machine on your tailnet.</p>
        <button
          type="button"
          onClick={() => {
            void send({ action: "sign-in" });
          }}
        >
          Sign in
        </button>
        {error.length > 0 ? <p className="error">{error}</p> : null}
      </main>
    );
  }

  return (
    <main>
      <h1>Radio Days</h1>
      <p>Signed in as {view.login}</p>
      <button
        type="button"
        className="secondary"
        onClick={() => {
          void send({}, "DELETE");
        }}
      >
        Sign out
      </button>
      {error.length > 0 ? <p className="error">{error}</p> : null}

      <section>
        <h2>Wi-Fi and pairing</h2>
        <p>{view.wifi ? `Network ${view.wifi.ssid}. ${view.wifi.passwordSet ? "Password set." : "Password not set."}` : "Wi-Fi is not set."}</p>
        <p>{view.pairingKeySet ? "Pairing key set." : "Pairing key not set."}</p>
        <label htmlFor="ssid">Network name</label>
        <input id="ssid" value={wifiSsid} onChange={(event) => setWifiSsid(event.target.value)} autoComplete="off" />
        <label htmlFor="wifi-password">Wi-Fi password</label>
        <input
          id="wifi-password"
          type="password"
          value={wifiPassword}
          onChange={(event) => setWifiPassword(event.target.value)}
          autoComplete="off"
        />
        <button
          type="button"
          onClick={() => {
            void send({ action: "save-wifi", ssid: wifiSsid, password: wifiPassword }).then(() => setWifiPassword(""));
          }}
        >
          Save Wi-Fi
        </button>
        <label htmlFor="pairing-key">Pairing key</label>
        <input
          id="pairing-key"
          type="password"
          value={pairingKey}
          onChange={(event) => setPairingKey(event.target.value)}
          autoComplete="off"
        />
        <button
          type="button"
          onClick={() => {
            void send({ action: "save-pairing", pairingKey }).then(() => setPairingKey(""));
          }}
        >
          Save pairing key
        </button>
      </section>
    </main>
  );
}
