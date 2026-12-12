"use client";
// 16:9 LED stage screen (1920×1080): giant countdown, live bars (SSE), QR to vote, winner reveal.
import QRCode from "qrcode";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { Mark, Tri } from "@/components/Icons";
import { SphereViz } from "@/components/SphereViz";
import { APP_NAME } from "@/lib/copy";
import { count, L } from "@/lib/labels";
import { usePublicOrigin } from "@/lib/origin";
import { useCountdown, useStagePoll } from "@/lib/stage";
import { useAppState, useCopy } from "@/lib/store";
import { BREAK_STAGE_NAMES, type BreakStageName } from "@/shared/taxonomy";

export default function BreakScreenPage() {
  return (
    <Suspense>
      <Screen />
    </Suspense>
  );
}

function Screen() {
  const t = useCopy();
  const { lang } = useAppState();
  const params = useSearchParams();
  const raw = params.get("stage") ?? "";
  const stage: BreakStageName = (BREAK_STAGE_NAMES as readonly string[]).includes(raw) ? (raw as BreakStageName) : "Scena Principala";
  const { data } = useStagePoll(stage);
  const origin = usePublicOrigin();
  const [qr, setQr] = useState("");
  const poll = data?.poll ?? null;
  const last = data?.lastClosedPoll ?? null;
  const cd = useCountdown(poll);
  const url = origin ? `${origin}/break?stage=${encodeURIComponent(stage)}` : "";

  useEffect(() => {
    if (!url) return;
    QRCode.toString(url, { type: "svg", margin: 0, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } })
      .then(setQr)
      .catch(() => setQr(""));
  }, [url]);

  const winner = !poll && last ? last.options.find((o) => o.trackId === last.winnerTrackId) ?? null : null;
  const options = useMemo(() => [...(poll?.options ?? [])].sort((a, b) => a.slotOrder - b.slotOrder), [poll]);

  return (
    <div className="led">
      <div className="led-glow" aria-hidden />
      <header className="led-top">
        <span className="led-brand">
          <Mark size={40} />
          {APP_NAME}
        </span>
        <span className="led-stage">{`${t.dj.stage} ${L.stage(stage, lang)}`}</span>
      </header>

      {poll ? (
        <main className="led-main">
          <section className="led-left">
            <div className="led-count num">{cd.label}</div>
            <h1 className="led-q">{poll.question}</h1>
            <span className="led-ai">{t.common.aiLabel}</span>
            <div className="led-bars">
              {options.map((o, i) => (
                <div key={o.id} className="led-bar">
                  <i style={{ transform: `scaleX(${Math.max(0.02, o.percentage / 100)})`, background: i % 2 ? "var(--green)" : "var(--pink)" }} aria-hidden />
                  <span className="ellipsis">
                    <b>{o.title}</b> · {o.artistName}
                  </span>
                  <b className="num">{`${Math.round(o.percentage)}%`}</b>
                </div>
              ))}
            </div>
          </section>
          <aside className="led-qr">
            <div className="qr" dangerouslySetInnerHTML={{ __html: qr }} />
            <div className="led-scan">{t.screen.scan}</div>
            <div className="led-votes num">{count(poll.totalVotes, "votes", lang)}</div>
          </aside>
        </main>
      ) : winner ? (
        <main className="led-winner">
          <div className="led-sphere">
            <SphereViz playing={false} tone="green" body={0.7} />
          </div>
          <div className="led-winner-text">
            <div className="led-eyebrow">{t.screen.winner}</div>
            <div className="led-title">{winner.title}</div>
            <div className="led-artist">{winner.artistName}</div>
            <div className="led-votes num" style={{ marginTop: 24 }}>{`${Math.round(winner.percentage)}% · ${count(last?.totalVotes ?? 0, "votes", lang)}`}</div>
          </div>
        </main>
      ) : (
        <main className="led-wait">
          <div className="qr" dangerouslySetInnerHTML={{ __html: qr }} />
          <div>
            <div className="led-title">{t.screen.waiting}</div>
            <div className="led-scan" style={{ marginTop: 18 }}>
              <Tri color="var(--pink)" size={26} /> {t.screen.scan}
            </div>
          </div>
        </main>
      )}
    </div>
  );
}
