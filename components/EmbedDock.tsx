"use client";
// The platform's own player, docked above the tab bar: the listen counts for the artist on that platform.
import { ExternalLink, X } from "lucide-react";
import { PLATFORM_NAME } from "@/lib/encore";
import { hasNext, openEmbed, playNext, useEmbed } from "@/lib/music";
import { NextGlyph } from "./Icons";
import { useAppState } from "@/lib/store";
import { PlatformGlyph } from "./Platform";

const HEIGHT = { youtube: 0, soundcloud: 166, spotify: 152, apple_music: 175 } as const;

export function EmbedDock() {
  const e = useEmbed();
  const { lang } = useAppState();
  if (!e) return null;
  const video = e.platform === "youtube";
  return (
    <div className={`embed-dock glass${video ? " is-video" : ""}`} role="region" aria-label={PLATFORM_NAME[e.platform]}>
      <div className="embed-head">
        <PlatformGlyph p={e.platform} />
        <span className="ellipsis embed-title">
          {e.title}
          {e.artistName ? <small> · {e.artistName}</small> : null}
        </span>
        {hasNext() && (
          <button className="icon-btn" onClick={() => playNext()} aria-label={lang === "ro" ? "Următoarea" : "Next"}>
            <NextGlyph />
          </button>
        )}
        <a className="icon-btn" href={e.url} target="_blank" rel="noreferrer" aria-label={`${lang === "ro" ? "Deschide în" : "Open in"} ${PLATFORM_NAME[e.platform]}`}>
          <ExternalLink size={16} strokeWidth={2.2} />
        </a>
        <button className="icon-btn" onClick={() => openEmbed(null)} aria-label={lang === "ro" ? "Închide" : "Close"}>
          <X size={18} strokeWidth={2.4} />
        </button>
      </div>
      <iframe
        key={e.embedUrl}
        src={video ? `${e.embedUrl}&autoplay=1` : e.embedUrl.replace("auto_play=false", "auto_play=true")}
        title={`${PLATFORM_NAME[e.platform]}: ${e.title}`}
        style={video ? undefined : { height: HEIGHT[e.platform] }}
        allow="autoplay; encrypted-media; clipboard-write; fullscreen; picture-in-picture"
        loading="eager"
        referrerPolicy="strict-origin-when-cross-origin"
      />
    </div>
  );
}
