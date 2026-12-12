"use client";
// "+" menu: add a full song (or a platform release) to Favorites or any playlist, or start a new one.
import { Check, Heart, ListPlus, Plus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { enc, libChanged, type Ref } from "@/lib/encore";
import { useAppState } from "@/lib/store";
import { useApi } from "@/lib/useApi";
import { Menu, toast } from "./ui";

const T = {
  ro: { add: "Adaugă în playlist", fav: "Favorite", new: "Playlist nou", name: "Nume playlist", added: "Adăugată în", already: "Era deja în", err: "Nu a mers. Încearcă iar." },
  en: { add: "Add to playlist", fav: "Favorites", new: "New playlist", name: "Playlist name", added: "Added to", already: "Already in", err: "That didn't work. Try again." },
};

export function AddToPlaylist({
  item,
  align = "right",
  up = false,
  trigger,
}: {
  item: Ref;
  align?: "left" | "right";
  up?: boolean;
  trigger?: (open: () => void, isOpen: boolean) => ReactNode;
}) {
  const { lang } = useAppState();
  const t = T[lang];
  return (
    <Menu
      align={align}
      up={up}
      trigger={
        trigger ??
        ((open, isOpen) => (
          <button className="icon-btn add-btn" onClick={(e) => (e.stopPropagation(), open())} aria-expanded={isOpen} aria-label={t.add} title={t.add}>
            <Plus strokeWidth={2.4} />
          </button>
        ))
      }
    >
      {(close) => <Body item={item} close={close} t={t} />}
    </Menu>
  );
}

function Body({ item, close, t }: { item: Ref; close: () => void; t: (typeof T)["ro"] }) {
  const lib = useApi("library", () => enc.library());
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const add = async (id: string, label: string) => {
    close();
    try {
      const r = await enc.add(id, item);
      toast(`${r.added ? t.added : t.already} ${label}`);
      libChanged();
      void lib.reload();
    } catch {
      toast(t.err);
    }
  };
  return (
    <div className="pl-menu" onClick={(e) => e.stopPropagation()}>
      <div className="menu-label">{t.add}</div>
      {(lib.data?.playlists ?? [{ id: "favorites", name: t.fav, isFavorites: true, items: [] }]).map((p) => {
        const has = p.items.some((i) => ("trackId" in item ? i.kind === "track" && i.id === item.trackId : i.kind === "link" && i.id === item.linkId));
        return (
          <button key={p.id} onClick={() => void add(p.isFavorites ? "favorites" : p.id, p.isFavorites ? t.fav : p.name)}>
            {p.isFavorites ? <Heart strokeWidth={2.2} /> : <ListPlus strokeWidth={2.2} />}
            <span className="ellipsis">{p.isFavorites ? t.fav : p.name}</span>
            {has && <Check className="pl-has" strokeWidth={2.6} />}
          </button>
        );
      })}
      <hr />
      {naming ? (
        <form
          className="pl-new"
          onSubmit={async (e) => {
            e.preventDefault();
            const n = name.trim();
            if (!n) return;
            close();
            try {
              await enc.createPlaylist(n, item);
              toast(`${t.added} ${n}`);
              libChanged();
            } catch {
              toast(t.err);
            }
          }}
        >
          <input autoFocus maxLength={60} placeholder={t.name} value={name} onChange={(e) => setName(e.target.value)} />
          <button type="submit" className="pl-go" aria-label={t.new} disabled={!name.trim()}>
            <Check strokeWidth={2.6} />
          </button>
        </form>
      ) : (
        <button onClick={() => setNaming(true)}>
          <Plus strokeWidth={2.4} />
          {t.new}
        </button>
      )}
    </div>
  );
}
