// Connecting HR to the Puriflow Forms inbox on this device: its passphrase once, then this browser stays connected
// (the key is kept here so it can be used but not read out). Shared by Send for signing and the Inbox.
import { useEffect, useState } from "react";
import { Loader2, PlugZap } from "lucide-react";
import { connect, loadSession, onSessionChange, type Session } from "../forms/inbox";

export function useFormsSession() {
  const [value, setValue] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    const read = () =>
      void loadSession().then((s) => {
        if (!live) return;
        setValue(s ?? null);
        setLoading(false);
      });
    read();
    const off = onSessionChange(read);
    return () => {
      live = false;
      off();
    };
  }, []);
  return { value, loading, set: (s: Session) => setValue(s) };
}

export function FormsConnect({ onConnected }: { onConnected: (s: Session) => void }) {
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      onConnected(await connect(pass));
      setPass("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="forms-connect"
      onSubmit={(ev) => {
        ev.preventDefault();
        if (pass && !busy) void go();
      }}
    >
      <label className="label" htmlFor="forms-pass">
        Puriflow Forms inbox passphrase
      </label>
      <div className="row" style={{ gap: 8 }}>
        <input id="forms-pass" className="input" type="password" autoComplete="current-password" value={pass} onChange={(ev) => setPass(ev.target.value)} />
        <button className="btn btn-primary" type="submit" disabled={!pass || busy}>
          {busy ? <Loader2 size={16} className="spin" /> : <PlugZap size={16} />} {busy ? "Connecting…" : "Connect"}
        </button>
      </div>
      {error && <div className="callout t-bad">{error}</div>}
    </form>
  );
}
