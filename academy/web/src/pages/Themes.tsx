// Choose your look (the owner, 13 Oct 2026): six looks, each card drawn in its own colours. A pick shows at once and
// is kept with the learner. The lessons, games and progress are the same in every look.
import { useState } from "react";
import { Check } from "lucide-react";
import { THEMES, themeById, type ThemeId } from "@shared/academy-themes";
import { readTheme, saveTheme, type ThemeChoice } from "../session";
import { BackLink } from "../next";

const phoneIsDark = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-color-scheme: dark)").matches;
/** The look on screen now ("auto" shows Clear Water or Midnight Tide, as the phone is set). */
export const shownTheme = (t: ThemeChoice): ThemeId => (t === "auto" ? (phoneIsDark() ? "midnight" : "clear") : t);

export function ThemeShot({ id }: { id: ThemeId }) {
  return (
    <div className="theme-shot" data-preview={id} aria-hidden="true">
      <div className="mini">
        <div className="mini-hero" />
        <div className="mini-card">
          <i />
          <b />
        </div>
        <div className="mini-card">
          <i />
          <b />
        </div>
        <div className="mini-btn" />
      </div>
    </div>
  );
}

export function ThemeGrid({ value, onPick, words = true }: { value: ThemeChoice; onPick: (t: ThemeId) => void; words?: boolean }) {
  return (
    <div className="themes" role="radiogroup" aria-label="Themes">
      {THEMES.map((t) => {
        const on = value === t.id;
        return (
          <button key={t.id} className="theme-card" data-preview={t.id} role="radio" aria-checked={on} aria-pressed={on} onClick={() => onPick(t.id)}>
            <div className="theme-shot-wrap" style={{ position: "relative" }}>
              <ThemeShot id={t.id} />
              {on && (
                <span className="tick">
                  <Check size={17} strokeWidth={3} />
                </span>
              )}
            </div>
            <div className="words">
              <span className="kind">{t.kind}</span>
              <h3>{t.name}</h3>
              {words && <p>{t.about}</p>}
            </div>
          </button>
        );
      })}
    </div>
  );
}

export function Themes() {
  const [theme, setTheme] = useState<ThemeChoice>(readTheme());
  const pick = (t: ThemeChoice) => {
    setTheme(t);
    void saveTheme(t).catch(() => {});
  };
  return (
    <div className="stack-lg fade-in">
      <BackLink to="/me">Me</BackLink>
      <ThemeGrid value={theme} onPick={pick} />
      <section className="card theme-auto" style={{ padding: "6px 16px" }}>
        <span className="grow" id="auto-label">
          Match my phone's light or dark setting
        </span>
        <button
          className="switch"
          role="switch"
          aria-checked={theme === "auto"}
          aria-labelledby="auto-label"
          onClick={() => pick(theme === "auto" ? shownTheme("auto") : "auto")}
        />
      </section>
    </div>
  );
}

export const themeName = (t: ThemeChoice) => (t === "auto" ? "Match my phone" : (themeById(t)?.name ?? ""));
