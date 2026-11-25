// How to play (owner, 18 Oct 2026: every game says what the player must do). The card is open until it's been read
// once ("Got it", kept in this browser); after that it opens from the game's page or the "?" in a stage's header.
import { useState } from "react";
import { CircleHelp, Hand, Star, Target } from "lucide-react";
import { clearRule, gameById, HOW_TO } from "@shared/arcade-games";

const key = (game: string) => `pf-howto-${game}`;

function seen(game: string) {
  try {
    return localStorage.getItem(key(game)) === "1";
  } catch {
    return false;
  }
}

/** Whether the card is showing, and the two ways to change that. */
export function useHowTo(game: string) {
  const [open, setOpen] = useState(() => !seen(game));
  return {
    open,
    show: () => setOpen(true),
    close: () => {
      try {
        localStorage.setItem(key(game), "1");
      } catch {
        /* a private window: it simply shows again next time */
      }
      setOpen(false);
    },
  };
}

export function HowToCard({ game, onClose }: { game: string; onClose: () => void }) {
  const g = gameById(game);
  const how = HOW_TO[game];
  if (!g || !how) return null;
  return (
    <section className="card howto fade-in" aria-label="How to play">
      <b>How to play</b>
      <ul>
        <li>
          <Target size={18} aria-hidden="true" />
          <span>{how.goal}</span>
        </li>
        <li>
          <Hand size={18} aria-hidden="true" />
          <span>{how.play}</span>
        </li>
        <li>
          <Star size={18} aria-hidden="true" />
          <span>{clearRule(g.engine)}</span>
        </li>
      </ul>
      <button className="btn block" onClick={onClose}>
        Got it
      </button>
    </section>
  );
}

/** The "?" that opens the card again from a stage's header. */
export function HowToButton({ onClick }: { onClick: () => void }) {
  return (
    <button className="icon-btn" onClick={onClick} aria-label="How to play" title="How to play">
      <CircleHelp size={20} />
    </button>
  );
}
