"use client";

import { useCallback, useEffect, useState } from "react";

import { nextAdminView } from "../../src/admin/view.ts";

type Memory = { id: string; text: string };
type Reminder = { id: string; text: string; urgent: boolean };
type Station = { id: string; name: string; url: string };

type AdminView = {
  signedIn: boolean;
  login?: string;
  csrf?: string;
  error?: string;
  wifi?: { ssid: string; passwordSet: boolean } | null;
  pairingKeySet?: boolean;
  calendarConfigured?: boolean;
  calendarAddressSet?: boolean;
  memories?: Memory[];
  habits?: Memory[];
  autonomy?: boolean;
  watches?: Memory[];
  reminders?: Reminder[];
  stations?: Station[];
  morningBroadcast?: string | null;
  eveningBroadcast?: string | null;
};

export default function AdminPage() {
  const [view, setView] = useState<AdminView>({ signedIn: false });
  const [error, setError] = useState("");
  const [wifiSsid, setWifiSsid] = useState("");
  const [wifiPassword, setWifiPassword] = useState("");
  const [pairingKey, setPairingKey] = useState("");
  const [calendarToken, setCalendarToken] = useState("");
  const [calendarUrl, setCalendarUrl] = useState("");
  const [memoryText, setMemoryText] = useState("");
  const [habitText, setHabitText] = useState("");
  const [habitConsent, setHabitConsent] = useState(false);
  const [watchText, setWatchText] = useState("");
  const [reminderText, setReminderText] = useState("");
  const [reminderUrgent, setReminderUrgent] = useState(false);
  const [stationName, setStationName] = useState("");
  const [stationUrl, setStationUrl] = useState("");
  const [morning, setMorning] = useState("07:00");
  const [evening, setEvening] = useState("21:00");

  const apply = useCallback((next: AdminView) => {
    setView((current) => nextAdminView(current, next));
    setError(typeof next.error === "string" ? next.error : "");
    if (typeof next.morningBroadcast === "string") setMorning(next.morningBroadcast);
    if (typeof next.eveningBroadcast === "string") setEvening(next.eveningBroadcast);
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

      <section>
        <h2>Google Calendar</h2>
        <p>{view.calendarConfigured ? "Configured." : "Not configured."}</p>
        <p>{view.calendarAddressSet ? "Home address set." : "Home address not set."}</p>
        <label htmlFor="calendar-url">Home address</label>
        <input
          id="calendar-url"
          type="url"
          value={calendarUrl}
          onChange={(event) => setCalendarUrl(event.target.value)}
          autoComplete="off"
        />
        <label htmlFor="calendar-token">Connection secret</label>
        <input
          id="calendar-token"
          type="password"
          value={calendarToken}
          onChange={(event) => setCalendarToken(event.target.value)}
          autoComplete="off"
        />
        <button
          type="button"
          onClick={() => {
            const body: Record<string, unknown> = { action: "save-calendar", token: calendarToken };
            if (calendarUrl.trim().length > 0) body.url = calendarUrl.trim();
            void send(body).then(() => {
              setCalendarToken("");
              setCalendarUrl("");
            });
          }}
        >
          Save calendar
        </button>
      </section>

      <section>
        <h2>Memory</h2>
        <p>{view.autonomy ? "Autonomy is on." : "Autonomy is off."}</p>
        <label className="check">
          <input
            type="checkbox"
            checked={view.autonomy === true}
            onChange={(event) => {
              void send({ action: "set-autonomy", enabled: event.target.checked });
            }}
          />
          Let the radio act on habits it learns
        </label>
        <List
          items={view.memories ?? []}
          onSave={(id, text) => void send({ action: "save-memory", id, text })}
          onDelete={(id) => void send({ action: "delete-memory", id })}
        />
        <label htmlFor="memory-text">Memory</label>
        <input id="memory-text" value={memoryText} onChange={(event) => setMemoryText(event.target.value)} />
        <button
          type="button"
          onClick={() => {
            void send({ action: "save-memory", text: memoryText }).then(() => setMemoryText(""));
          }}
        >
          Save memory
        </button>
        <List
          items={view.habits ?? []}
          onSave={(id, text) => void send({ action: "save-habit", id, text, consent: true })}
          onDelete={(id) => void send({ action: "delete-habit", id })}
        />
        <label htmlFor="habit-text">Habit</label>
        <input id="habit-text" value={habitText} onChange={(event) => setHabitText(event.target.value)} />
        <label className="check">
          <input
            type="checkbox"
            checked={habitConsent}
            onChange={(event) => setHabitConsent(event.target.checked)}
          />
          I agree to store this habit
        </label>
        <button
          type="button"
          onClick={() => {
            void send({ action: "save-habit", text: habitText, consent: habitConsent }).then(() => {
              setHabitText("");
              setHabitConsent(false);
            });
          }}
        >
          Save habit
        </button>
      </section>

      <section>
        <h2>Watches</h2>
        <List
          items={view.watches ?? []}
          onSave={(id, text) => void send({ action: "save-watch", id, text })}
          onDelete={(id) => void send({ action: "delete-watch", id })}
        />
        <label htmlFor="watch-text">Watch</label>
        <input id="watch-text" value={watchText} onChange={(event) => setWatchText(event.target.value)} />
        <button
          type="button"
          onClick={() => {
            void send({ action: "save-watch", text: watchText }).then(() => setWatchText(""));
          }}
        >
          Save watch
        </button>
      </section>

      <section>
        <h2>Reminders</h2>
        {(view.reminders ?? []).map((item) => (
          <div className="row" key={item.id}>
            <p>
              {item.text}
              {item.urgent ? " Urgent." : ""}
            </p>
            <button type="button" className="secondary" onClick={() => void send({ action: "delete-reminder", id: item.id })}>
              Delete
            </button>
          </div>
        ))}
        <label htmlFor="reminder-text">Reminder</label>
        <input id="reminder-text" value={reminderText} onChange={(event) => setReminderText(event.target.value)} />
        <label className="check">
          <input
            type="checkbox"
            checked={reminderUrgent}
            onChange={(event) => setReminderUrgent(event.target.checked)}
          />
          Urgent
        </label>
        <button
          type="button"
          onClick={() => {
            void send({ action: "save-reminder", text: reminderText, urgent: reminderUrgent }).then(() => {
              setReminderText("");
              setReminderUrgent(false);
            });
          }}
        >
          Save reminder
        </button>
      </section>

      <section>
        <h2>Favourite stations</h2>
        {(view.stations ?? []).map((item) => (
          <div className="row" key={item.id}>
            <p>
              {item.name} — {item.url}
            </p>
            <button type="button" className="secondary" onClick={() => void send({ action: "delete-station", id: item.id })}>
              Delete
            </button>
          </div>
        ))}
        <label htmlFor="station-name">Station name</label>
        <input id="station-name" value={stationName} onChange={(event) => setStationName(event.target.value)} />
        <label htmlFor="station-url">Stream URL</label>
        <input id="station-url" type="url" value={stationUrl} onChange={(event) => setStationUrl(event.target.value)} />
        <button
          type="button"
          onClick={() => {
            void send({ action: "save-station", name: stationName, url: stationUrl }).then(() => {
              setStationName("");
              setStationUrl("");
            });
          }}
        >
          Save station
        </button>
      </section>

      <section>
        <h2>Broadcast times</h2>
        <p>Morning and evening times cannot fall in quiet hours, 22:00–07:00.</p>
        <label htmlFor="morning">Morning broadcast</label>
        <input id="morning" type="time" value={morning} onChange={(event) => setMorning(event.target.value)} />
        <label htmlFor="evening">Evening broadcast</label>
        <input id="evening" type="time" value={evening} onChange={(event) => setEvening(event.target.value)} />
        <button
          type="button"
          onClick={() => {
            void send({ action: "save-broadcast", morning, evening });
          }}
        >
          Save broadcast times
        </button>
      </section>
    </main>
  );
}

function List({
  items,
  onSave,
  onDelete,
}: {
  items: Memory[];
  onSave: (id: string, text: string) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <>
      {items.map((item) => (
        <EditableRow key={item.id} item={item} onSave={onSave} onDelete={onDelete} />
      ))}
    </>
  );
}

function EditableRow({
  item,
  onSave,
  onDelete,
}: {
  item: Memory;
  onSave: (id: string, text: string) => void;
  onDelete: (id: string) => void;
}) {
  const [text, setText] = useState(item.text);
  useEffect(() => {
    setText(item.text);
  }, [item.text]);
  return (
    <div className="row">
      <input value={text} onChange={(event) => setText(event.target.value)} />
      <button type="button" onClick={() => onSave(item.id, text)}>
        Save
      </button>
      <button type="button" className="secondary" onClick={() => onDelete(item.id)}>
        Delete
      </button>
    </div>
  );
}
