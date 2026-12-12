"use client";
import { Heart } from "lucide-react";
import { useEffect } from "react";
import { enc, LIB_EVENT, type Playlist } from "@/lib/encore";
import { useApi } from "@/lib/useApi";
import { hashString } from "@/lib/util";
import { Cover } from "./Cover";

export function useLibrary() {
  const lib = useApi("library", () => enc.library());
  useEffect(() => {
    const on = () => void lib.reload();
    window.addEventListener(LIB_EVENT, on);
    return () => window.removeEventListener(LIB_EVENT, on);
  }, [lib.reload]); // eslint-disable-line react-hooks/exhaustive-deps
  return lib;
}

export function Mosaic({ p, size }: { p: Playlist; size: number }) {
  if (p.isFavorites)
    return (
      <div className="pl-art fav" style={{ width: size, height: size }}>
        <Heart strokeWidth={2} fill="currentColor" />
      </div>
    );
  const arts = p.items.slice(0, 4);
  if (arts.length < 4)
    return <Cover seed={hashString(p.id)} src={arts[0] ? (arts[0].kind === "link" ? arts[0].artworkUrl : arts[0].coverUrl) : null} size={size} radius={10} />;
  return (
    <div className="pl-art grid" style={{ width: size, height: size }}>
      {arts.map((a) => (
        <Cover key={a.itemId} seed={hashString(a.id)} src={a.kind === "link" ? a.artworkUrl : a.coverUrl} radius={0} />
      ))}
    </div>
  );
}

