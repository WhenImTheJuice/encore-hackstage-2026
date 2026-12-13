"use client";
// Line-up: YOUR festival poster. The artists whose songs you liked or saved, and their next concerts.
// New fans see the crowd's top 5 until they like something.
import { CalendarDays, Headphones, Shuffle } from "lucide-react";
import Link from "next/link";
import { Fragment, useEffect, useState } from "react";
import { Mark, Tri } from "@/components/Icons";
import { PageHead } from "@/components/Shell";
import { ShowRow } from "@/components/Shows";
import { nf } from "@/components/ui";
import { api } from "@/lib/api";
import { APP_NAME } from "@/lib/copy";
import { enc, LIB_EVENT } from "@/lib/encore";
import { engine, usePlayer } from "@/lib/player";
import { useAppState, useCopy } from "@/lib/store";
import { useApi } from "@/lib/useApi";
import { coverSeed } from "@/lib/util";

const T = {
  ro: {
    yours: "Line-up-ul tău",
    crowd: "Preferatele publicului",
    shows: "Concerte",
    noShows: "Artiștii tăi n-au anunțat concerte încă.",
    start: "Apasă inima în Ascultă: artiștii acelor piese și concertele lor apar aici.",
    listen: "Ascultă",
    artists: (n: number) => (n === 1 ? "1 artist" : `${n} artiști`),
    crowdSub: "Top 5 al publicului, în ordine aleatorie.",
    more: (n: number) => `+${n} în Bibliotecă`,
  },
  en: {
    yours: "Your lineup",
    crowd: "Crowd favourites",
    shows: "Concerts",
    noShows: "Your artists haven't announced concerts yet.",
    start: "Like songs in Listen: their artists and concerts show up here.",
    listen: "Listen",
    artists: (n: number) => (n === 1 ? "1 artist" : `${n} artists`),
    crowdSub: "Crowd's top 5, in random order.",
    more: (n: number) => `+${n} in Library`,
  },
};

function chunk<T>(xs: T[], sizes: number[]) {
  const out: T[][] = [];
  let i = 0;
  for (const n of sizes) {
    if (i >= xs.length) break;
    out.push(xs.slice(i, i + n));
    i += n;
  }
  return out;
}

export default function LineupPage() {
  const t = useCopy();
  const { lang } = useAppState();
  const tt = T[lang];
  const p = usePlayer();
  const mine = useApi("lineup", () => enc.lineup());
  const crowd = useApi("shortlist", api.shortlist);
  const [round, setRound] = useState(0);
  useEffect(() => {
    const on = () => void mine.reload();
    window.addEventListener(LIB_EVENT, on);
    return () => window.removeEventListener(LIB_EVENT, on);
  }, [mine.reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const artists = mine.data?.artists ?? [];
  const personal = artists.length > 0;
  const extraArtists = personal ? Math.max(0, artists.length - 8) : 0;
  const list = crowd.data?.items ?? [];
  const nowId = p.key?.startsWith("lineup:") ? p.key.slice(7) : null;
  const now = list.find((x) => x.trackId === nowId);

  const partner = crowd.data?.partner;
  const showPartner = Boolean(
    partner &&
      partner.name &&
      !/fictiv|demo|locul tău/i.test(partner.badge) &&
      !/fictiv|demo|locul tău/i.test(partner.name),
  );

  const playHook = (x: (typeof list)[number]) => {
    if (nowId === x.trackId) engine.toggle();
    else if (x.audioUrl)
      engine.play(`lineup:${x.trackId}`, { url: x.audioUrl, startS: x.hookStartS, endS: x.hookEndS }, { title: x.trackTitle, subtitle: x.artistName, cover: coverSeed(x.trackId) });
  };

  const names = personal
    ? artists.slice(0, 8).map((a) => ({ key: a.id, label: a.name, href: `/a/${a.id}` as string | null, on: false, onClick: undefined as undefined | (() => void) }))
    : list.map((x) => ({ key: x.trackId, label: x.artistName, href: null, on: nowId === x.trackId, onClick: () => playHook(x) }));
  // Two names per row (festival-poster rhythm); more names = smaller type, never cut.
  const rows = chunk(names, personal ? [2, 2, 2, 2] : [2, 2, 1]);
  const posterClass = ["poster-names", now && p.playing && "dimmed", names.length > 5 && "many"].filter(Boolean).join(" ");

  return (
    <div className="page">
      <PageHead
        eyebrow={personal ? tt.artists(artists.length) : t.fan.lineupEyebrow}
        title={t.nav.shortlist}
        actions={
          !personal ? (
            <button
              className="btn btn-gray"
              aria-label={t.fan.shuffle}
              title={t.fan.shuffle}
              onClick={() => {
                engine.stop();
                void crowd.reload().then(() => setRound((r) => r + 1));
              }}
            >
              <Shuffle strokeWidth={2.4} />
              <span className="btn-label">{t.fan.shuffle}</span>
            </button>
          ) : undefined
        }
      />

      <section className="poster">
        <div className="poster-top">
          <span className="brandline">
            <Mark size={24} />
            {APP_NAME}
          </span>
          <span className="eyebrow">{personal ? tt.yours : tt.crowd}</span>
        </div>

        <div className={posterClass} key={`${personal}-${round}`}>
          {!mine.data && !crowd.data && (
            <div className="poster-row">
              <span className="pname" style={{ opacity: 0.25 }}>· · ·</span>
            </div>
          )}
          {rows.map((row, r) => (
            <div className="poster-row" key={r}>
              {row.map((x, i) => (
                <Fragment key={x.key}>
                  {i > 0 && <Tri color={(r + i) % 2 ? "var(--green)" : "var(--pink)"} size={18} />}
                  {x.href ? (
                    <Link href={x.href} className="pname">
                      {x.label}
                    </Link>
                  ) : (
                    <button className={`pname ${x.on ? "on" : ""}`} onClick={x.onClick}>
                      {x.label}
                    </button>
                  )}
                </Fragment>
              ))}
            </div>
          ))}
          {extraArtists > 0 && (
            <div className="poster-row" style={{ marginTop: 8 }}>
              <Link href="/library" className="chip">
                {tt.more(extraArtists)}
              </Link>
            </div>
          )}
        </div>

        <div className="poster-np" aria-live="polite">
          {now && !personal && (
            <>
              <span className={`eq ${p.playing ? "" : "paused"}`} aria-hidden>
                <i />
                <i />
                <i />
              </span>
              <span className="ellipsis">{now.trackTitle}</span>
            </>
          )}
        </div>

        {showPartner && partner && (
          <div className="poster-foot">
            <span className="eyebrow">{t.fan.partner}</span>
            <span className="partner-slot" title={partner.description}>
              {partner.name}
            </span>
          </div>
        )}
      </section>

      {mine.data && !personal && (
        <div className="lineup-start card">
          <Headphones strokeWidth={2.2} />
          <p className="subhead">{tt.start}</p>
          <Link href="/vote" className="btn btn-primary btn-sm">
            {tt.listen}
          </Link>
        </div>
      )}

      {personal && (
        <section style={{ marginTop: 30 }}>
          <div className="section-head">
            <h2 className="title-2">{tt.shows}</h2>
          </div>
          {mine.data!.shows.length === 0 ? (
            <div className="lineup-start card">
              <CalendarDays strokeWidth={2.2} />
              <p className="subhead">{tt.noShows}</p>
            </div>
          ) : (
            <div className="show-list show-cols">
              {mine.data!.shows.map((s) => (
                <ShowRow key={s.id} s={s} withArtist />
              ))}
            </div>
          )}
        </section>
      )}

      {personal && list.length > 0 && (
        <section style={{ marginTop: 30 }}>
          <div className="section-head">
            <h2 className="title-2">{tt.crowd}</h2>
            <span className="subhead">{tt.crowdSub}</span>
          </div>
          <div className="crowd-row">
            {list.map((x) => (
              <button key={x.trackId} className={`filter ${nowId === x.trackId ? "is-on" : ""}`} onClick={() => playHook(x)} disabled={!x.audioUrl}>
                {x.artistName}
              </button>
            ))}
          </div>
        </section>
      )}

      <div className="stats3" style={{ marginTop: 30 }}>
        <div className="card stat">
          <b>{nf(crowd.data?.aggregateStats.totalListens ?? 0, lang)}</b>
          <span>{t.common.listens}</span>
        </div>
        <div className="card stat">
          <b>{Math.round(crowd.data?.aggregateStats.completionRatePct ?? 0)}%</b>
          <span>{t.fan.completion}</span>
        </div>
        <div className="card stat">
          <b>{crowd.data?.aggregateStats.totalApprovedTracks ?? 0}</b>
          <span>{t.common.tracks}</span>
        </div>
      </div>
    </div>
  );
}
