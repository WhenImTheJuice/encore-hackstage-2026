"use client";
// Genres the fan wants more of (max 3). Sent with every Listen request; never hides anything.
import { L } from "@/lib/labels";
import { actions, useAppState } from "@/lib/store";
import { GENRES } from "@/shared/taxonomy";

export function GenrePicker() {
  const s = useAppState();
  return (
    <div className="chips">
      {GENRES.map((g) => (
        <button key={g} className="filter" aria-pressed={s.fan.taste.includes(g)} onClick={() => actions.toggleTaste(g)}>
          {L.genre(g, s.lang)}
        </button>
      ))}
    </div>
  );
}
