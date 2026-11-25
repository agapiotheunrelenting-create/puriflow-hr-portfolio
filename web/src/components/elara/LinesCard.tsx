// AI features → Elara's tutorial voice (Senior Manager and Directors). Every line Elara says in the tutorials and her
// short prompts: the owner's recordings (named after their line), or her ElevenLabs voice, made as each line is first
// played or all at once here.
import { useEffect, useRef, useState } from "react";
import { Download, Loader2, Pause, Play, Trash2, Upload, Wand2 } from "lucide-react";
import { api } from "../../api";
import { Badge, useToast } from "../../ui";
import { clipPath } from "@shared/elara-tutorials";

type Clip = { key: string; label: string; text: string; source: "none" | "recorded" | "generated"; current: boolean; updatedAt: string | null; by: string | null };
type Data = { clips: Clip[]; voiceEnabled: boolean; voiceReason: string | null };

const csvCell = (s: string) => `"${s.replace(/"/g, '""')}"`;

export function ElaraLinesCard() {
  const toast = useToast();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [showAll, setShowAll] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  // one player for the list: a line plays once, its button becomes Stop, and starting another line stops the first
  const player = useRef<HTMLAudioElement | null>(null);
  const turn = useRef(0);
  const [playing, setPlaying] = useState<string | null>(null);
  useEffect(() => () => player.current?.pause(), []);

  const load = () =>
    api.get<Data>("/api/elara/clips").then(
      (d) => {
        setData(d);
        setError("");
      },
      (e) => setError((e as Error).message),
    );
  useEffect(() => {
    void load();
  }, []);

  if (error) return <div className="card card-pad"><div className="callout t-bad">{error}</div></div>;
  if (!data) return null;
  const c = data.clips;
  const recorded = c.filter((x) => x.source === "recorded").length;
  const voiced = c.filter((x) => x.source === "generated" && x.current).length;
  const missing = c.filter((x) => !x.current);
  const stale = c.filter((x) => x.source === "recorded" && !x.current).length;

  const prepare = async () => {
    setBusy("Preparing…");
    try {
      let left = missing.length;
      let made = 0;
      while (left > 0) {
        const r = await api.post<{ made: number; left: number }>("/api/elara/clips/prepare");
        made += r.made;
        left = r.left;
        setBusy(`Preparing… ${made} of ${made + left}`);
        if (!r.made) break;
      }
      toast(`${made} line${made === 1 ? "" : "s"} prepared in Elara's voice.`);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy("");
      void load();
    }
  };

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    const form = new FormData();
    for (const f of Array.from(files)) form.append("files", f, f.name);
    setBusy("Uploading…");
    try {
      const r = await api.post<{ saved: string[]; refused: { file: string; why: string }[] }>("/api/elara/clips/upload", form);
      if (r.saved.length) toast(`${r.saved.length} recording${r.saved.length === 1 ? "" : "s"} saved.`);
      for (const x of r.refused.slice(0, 3)) toast(x.why, true);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy("");
      if (fileRef.current) fileRef.current.value = "";
      void load();
    }
  };

  const script = () => {
    const rows = [["file name", "line", "words"], ...c.map((x) => [`${x.key}.mp3`, x.label, x.text])];
    const blob = new Blob([rows.map((r) => r.map(csvCell).join(",")).join("\r\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "elara-tutorial-script.csv";
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const stop = () => {
    turn.current++;
    player.current?.pause();
    setPlaying(null);
  };
  const play = (key: string) => {
    if (playing === key) return stop();
    stop();
    const me = turn.current;
    const a = (player.current ??= new Audio());
    a.onended = () => me === turn.current && setPlaying(null);
    a.onerror = () => me === turn.current && (setPlaying(null), toast("That line couldn't be played.", true));
    a.src = clipPath(key);
    setPlaying(key);
    a.play().catch((e: Error) => {
      if (me !== turn.current || e?.name === "AbortError") return;
      setPlaying(null);
      toast("That line couldn't be played.", true);
    });
  };

  const remove = async (key: string) => {
    if (playing === key) stop();
    try {
      await api.del(`/api/elara/clips/${encodeURIComponent(key)}`);
      void load();
    } catch (e) {
      toast((e as Error).message, true);
    }
  };

  const tone = (x: Clip) => (x.source === "recorded" ? (x.current ? "good" : "warn") : x.source === "generated" && x.current ? "info" : "dim");
  const word = (x: Clip) => (x.source === "recorded" ? (x.current ? "Your recording" : "Recording, words changed") : x.source === "generated" && x.current ? "Elara's voice" : "No audio");

  return (
    <div className="card card-pad stack" style={{ gap: 12 }} data-testid="elara-lines">
      <div>
        <h3 style={{ margin: 0 }}>Elara's tutorial voice</h3>
        <p className="muted" style={{ marginTop: 4 }}>
          {c.length} lines · {recorded} recorded by you · {voiced} in Elara's voice · {missing.length} without audio
          {stale ? ` · ${stale} recording${stale === 1 ? "" : "s"} out of date` : ""}
        </p>
      </div>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <button type="button" className="btn btn-sm btn-primary" onClick={prepare} disabled={!!busy || !missing.length || !data.voiceEnabled} title={data.voiceEnabled ? undefined : data.voiceReason ?? undefined}>
          <Wand2 size={15} /> Prepare Elara's voice{missing.length ? ` (${missing.length})` : ""}
        </button>
        <button type="button" className="btn btn-sm" onClick={() => fileRef.current?.click()} disabled={!!busy}>
          <Upload size={15} /> Upload recordings
        </button>
        <button type="button" className="btn btn-sm" onClick={script}>
          <Download size={15} /> Script
        </button>
        <input ref={fileRef} type="file" accept="audio/*,.mp3,.m4a,.wav,.ogg,.webm" multiple hidden onChange={(e) => void upload(e.target.files)} />
        {busy && (
          <span className="muted row" style={{ gap: 6 }}>
            <Loader2 size={14} className="elara-spin" /> {busy}
          </span>
        )}
      </div>
      <p className="dim" style={{ margin: 0, fontSize: 12.5 }}>
        Name each file after its line, e.g. tut-vacancies-2.mp3.
      </p>
      <button type="button" className="btn btn-sm btn-ghost" style={{ alignSelf: "flex-start" }} onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
        {showAll ? "Hide the lines" : "Show the lines"}
      </button>
      {showAll && (
        <ul className="stack" style={{ listStyle: "none", margin: 0, padding: 0, gap: 8 }}>
          {c.map((x) => (
            <li key={x.key} className="row" style={{ gap: 10, alignItems: "flex-start", flexWrap: "nowrap", borderTop: "1px solid var(--line-soft)", paddingTop: 8 }}>
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                  <code style={{ fontSize: 11.5 }}>{x.key}</code>
                  <Badge tone={tone(x)}>{word(x)}</Badge>
                </div>
                <div className="dim" style={{ fontSize: 12 }}>{x.label}</div>
                <div style={{ fontSize: 13 }}>{x.text}</div>
              </div>
              {x.source !== "none" && (
                <>
                  <button type="button" className="icon-btn" onClick={() => play(x.key)} aria-label={playing === x.key ? `Stop ${x.key}` : `Play ${x.key}`} aria-pressed={playing === x.key}>
                    {playing === x.key ? <Pause size={15} /> : <Play size={15} />}
                  </button>
                  <button type="button" className="icon-btn" onClick={() => void remove(x.key)} aria-label={`Remove the audio for ${x.key}`}>
                    <Trash2 size={15} />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
