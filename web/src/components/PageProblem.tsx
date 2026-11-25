// What HR shows when a screen can't open, instead of the router's developer page. A screen whose files are gone after a
// release reloads into the new version on its own (see named() in App.tsx); this is what's left when that can't happen.
import { Component, type ReactNode } from "react";
import { AlertTriangle, RefreshCw, RotateCw, WifiOff } from "lucide-react";
import { isLoadFailure, reloadForUpdate } from "@shared/web/page-session";
import { APP_NAME } from "../update";

export function PageProblem({ error, full = false }: { error: unknown; full?: boolean }) {
  const load = isLoadFailure(error);
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  const body = (
    <div className="card card-pad empty" role="alert" style={{ maxWidth: 520, margin: "0 auto" }}>
      {offline ? <WifiOff size={30} /> : load ? <RefreshCw size={30} /> : <AlertTriangle size={30} />}
      <h3>{offline ? "No connection" : load ? "Puriflow HR has been updated" : "This page couldn't open"}</h3>
      {!load && !offline && <div className="muted">{String((error as Error)?.message ?? error).slice(0, 200)}</div>}
      <div className="row" style={{ justifyContent: "center", marginTop: 14 }}>
        {load || offline ? (
          <button type="button" className="btn btn-primary" onClick={() => reloadForUpdate(APP_NAME, true)}>
            <RotateCw size={15} /> Reload
          </button>
        ) : (
          <button type="button" className="btn" onClick={() => (history.length > 1 ? history.back() : location.assign("/"))}>
            Go back
          </button>
        )}
      </div>
    </div>
  );
  return full ? <div style={{ minHeight: "100dvh", display: "grid", placeItems: "center", padding: 16 }}>{body}</div> : <div className="content">{body}</div>;
}

/** Keeps a failing page inside the app (menu and sign-in stay); moving to another page clears it. */
export class PageBoundary extends Component<{ resetKey: string; children: ReactNode }, { error: unknown }> {
  state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  componentDidUpdate(prev: { resetKey: string }) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }
  render() {
    return this.state.error ? <PageProblem error={this.state.error} /> : this.props.children;
  }
}
