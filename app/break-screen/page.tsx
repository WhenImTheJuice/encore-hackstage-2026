"use client";
// 1920×1080 Stage LED Display: supports auto / vote / queue / sponsor / qr modes via SSE,
// always keeps QR (/q/scena-...) + short readable URL + 'Cu bilet de festival' visible,
// largest-remainder % summing to 100%, zero 0% stubs, never shows 0-vote fake winner,
// SSR hydration-safe (zero React #418), pure Romanian sponsor copy (zero '(fictiv)').
import { Crown, Ticket } from "lucide-react";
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
import {
  BREAK_SCREEN_MODES,
  BREAK_STAGE_NAMES,
  type BreakScreenMode,
  type BreakStageName,
} from "@/shared/taxonomy";

const STAGE_SLUGS: Record<BreakStageName, string> = {
  "Scena Principala": "scena-principala",
  "Scena Apus": "scena-apus",
  "Scena Noapte": "scena-noapte",
};

const DEFAULT_SPONSOR_NAME = "Partener Encore";

function cleanSponsorLabel(raw: string | null | undefined): string {
  const cleaned = (raw ?? "")
    .replace(/\s*\(fictiv\)\s*/gi, " ")
    .replace(/^break\s+oferit\s+de\s+/i, "")
    .replace(/^pauz[aă]\s+oferit[aă]\s+de\s+/i, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned || DEFAULT_SPONSOR_NAME;
}

function roundPercentages(options: { id: string; votes: number }[]): Map<string, number> {
  const total = options.reduce((sum, o) => sum + o.votes, 0);
  const out = new Map<string, number>();
  if (total <= 0) {
    for (const o of options) out.set(o.id, 0);
    return out;
  }
  const rows = options.map((o) => {
    const exact = (o.votes / total) * 100;
    const floor = Math.floor(exact);
    return { id: o.id, floor, rem: exact - floor, votes: o.votes };
  });
  let leftover = 100 - rows.reduce((s, r) => s + r.floor, 0);
  const byRem = [...rows].sort((a, b) => b.rem - a.rem || b.votes - a.votes);
  for (let i = 0; i < byRem.length && leftover > 0; i += 1) {
    byRem[i]!.floor += 1;
    leftover -= 1;
  }
  for (const r of rows) out.set(r.id, r.floor);
  return out;
}

function formatMs(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export default function BreakScreenPage() {
  return (
    <Suspense>
      <Screen />
    </Suspense>
  );
}

function LedQrBlock({
  qr,
  shortUrl,
  scanLabel,
  ticketHint,
  votesLabel,
  panel = false,
  giant = false,
}: {
  qr: string;
  shortUrl: string;
  scanLabel: string;
  ticketHint: string;
  votesLabel?: string | null;
  panel?: boolean;
  giant?: boolean;
}) {
  const qrBoxStyle: React.CSSProperties = giant
    ? {
        width: "min(34vw, 50vh)",
        height: "min(34vw, 50vh)",
        padding: 20,
        borderRadius: 28,
        background: "#ffffff",
        flexShrink: 0,
        display: "grid",
        placeItems: "center",
      }
    : panel
      ? {
          width: 260,
          height: 260,
          padding: 16,
          borderRadius: 22,
          background: "#ffffff",
          flexShrink: 0,
          display: "grid",
          placeItems: "center",
        }
      : {
          width: "min(20vw, 34vh)",
          height: "min(20vw, 34vh)",
          padding: 16,
          borderRadius: 22,
          background: "#ffffff",
          flexShrink: 0,
          display: "grid",
          placeItems: "center",
        };

  return (
    <aside
      className="led-qr"
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        textAlign: "center",
        gap: 14,
        ...(panel
          ? {
              width: 380,
              flexShrink: 0,
              padding: "24px 22px",
              borderRadius: 24,
              background: "rgba(255, 255, 255, 0.05)",
              boxShadow: "inset 0 0 0 1px rgba(255, 255, 255, 0.12)",
            }
          : undefined),
      }}
    >
      <div className="qr" style={qrBoxStyle} dangerouslySetInnerHTML={{ __html: qr }} />
      <div
        className="led-scan"
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 8,
          fontSize: giant
            ? "clamp(24px, min(2.6vw, 4.2vh), 50px)"
            : panel
              ? 22
              : "clamp(16px, min(1.8vw, 3vh), 32px)",
          lineHeight: 1.15,
        }}
      >
        <Tri color="var(--pink)" size={giant ? 26 : 18} />
        <span>{scanLabel}</span>
      </div>
      {shortUrl && (
        <div
          className="num"
          style={{
            fontSize: panel ? 16 : "clamp(13px, min(1.25vw, 2.1vh), 22px)",
            fontWeight: 700,
            color: "rgba(255,255,255,0.9)",
            letterSpacing: "-0.01em",
            wordBreak: "break-all",
            maxWidth: "100%",
          }}
        >
          {shortUrl}
        </div>
      )}
      <div
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          padding: "5px 13px",
          borderRadius: 999,
          background: "rgba(255,255,255,0.08)",
          fontSize: panel ? 14 : "clamp(11px, min(1.05vw, 1.8vh), 18px)",
          fontWeight: 600,
          color: "var(--label-2)",
        }}
      >
        <Ticket size={15} strokeWidth={2.2} color="var(--green)" />
        <span>{ticketHint}</span>
      </div>
      {votesLabel && (
        <div className="led-votes num" style={{ fontSize: panel ? 16 : "clamp(14px, min(1.35vw, 2.2vh), 24px)" }}>
          {votesLabel}
        </div>
      )}
    </aside>
  );
}

function Screen() {
  const t = useCopy();
  const { lang } = useAppState();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const ro = mounted ? lang === "ro" : true;
  const params = useSearchParams();
  const rawStage = params.get("stage") ?? "";
  const stage: BreakStageName = (BREAK_STAGE_NAMES as readonly string[]).includes(rawStage)
    ? (rawStage as BreakStageName)
    : "Scena Principala";
  const rawMode = params.get("mode") ?? "";
  const urlMode: BreakScreenMode | null = (BREAK_SCREEN_MODES as readonly string[]).includes(rawMode)
    ? (rawMode as BreakScreenMode)
    : null;

  const { data } = useStagePoll(stage);
  const origin = usePublicOrigin();
  const [qr, setQr] = useState("");

  const poll = mounted ? (data?.poll ?? null) : null;
  const last = mounted ? (data?.lastClosedPoll ?? null) : null;
  const cd = useCountdown(poll);

  const stageSlug = STAGE_SLUGS[stage];
  const baseOrigin = mounted
    ? (origin || window.location.origin).replace(/\/+$/, "")
    : "";
  const qrUrl = baseOrigin ? `${baseOrigin}/q/${stageSlug}` : "";
  const shortUrl = mounted && qrUrl ? qrUrl.replace(/^https?:\/\//i, "") : "";

  useEffect(() => {
    if (!mounted || !qrUrl) return;
    let alive = true;
    QRCode.toString(qrUrl, {
      type: "svg",
      margin: 0,
      errorCorrectionLevel: "M",
      color: { dark: "#000000", light: "#ffffff" },
    })
      .then((svg) => {
        if (alive) setQr(svg);
      })
      .catch(() => {
        if (alive) setQr("");
      });
    return () => {
      alive = false;
    };
  }, [mounted, qrUrl]);

  // Valid winner ONLY if closed cleanly with > 0 votes (never blast 0% · 0 voturi!)
  const validWinner = useMemo(() => {
    if (!last || last.status !== "closed" || last.totalVotes <= 0 || !last.winnerTrackId) return null;
    return last.options.find((o) => o.trackId === last.winnerTrackId) ?? null;
  }, [last]);

  const votePoll = poll ?? (last && last.status === "closed" && last.totalVotes > 0 ? last : null);
  const voteOptions = useMemo(
    () => [...(votePoll?.options ?? [])].sort((a, b) => b.votes - a.votes || a.slotOrder - b.slotOrder),
    [votePoll],
  );
  const pctMap = useMemo(() => roundPercentages(voteOptions), [voteOptions]);

  const queueSource = poll ?? (last && last.status !== "cancelled" ? last : null);
  const nowPlaying =
    queueSource?.nowPlaying ??
    queueSource?.queue?.find((q) => q.status === "playing") ??
    null;
  const upNext = useMemo(() => {
    if (!queueSource) return [];
    if (queueSource.queue && queueSource.queue.length > 0) {
      return queueSource.queue.filter((q) => q.status === "queued" && q.trackId !== nowPlaying?.trackId);
    }
    return [...queueSource.options]
      .sort((a, b) => b.votes - a.votes || a.slotOrder - b.slotOrder)
      .map((o, idx) => ({
        id: o.id,
        trackId: o.trackId,
        title: o.title,
        artistName: o.artistName,
        position: idx,
        votes: o.votes,
        status: "queued" as const,
        source: "vote" as const,
      }));
  }, [queueSource, nowPlaying]);

  const configuredMode: BreakScreenMode =
    urlMode ?? poll?.screenMode ?? last?.screenMode ?? "auto";

  const sponsorEnabled = Boolean(poll?.sponsorOn ?? last?.sponsorOn);
  const sponsorText = cleanSponsorLabel(poll?.sponsorLabel ?? last?.sponsorLabel);

  // Resolve effective screen mode
  const effectiveView: "vote" | "winner" | "queue" | "sponsor" | "qr" | "standby" = useMemo(() => {
    if (!mounted) return "standby";
    if (configuredMode === "qr") return "qr";
    if (configuredMode === "sponsor") return "sponsor";
    if (configuredMode === "queue") return nowPlaying || upNext.length > 0 ? "queue" : "standby";
    if (configuredMode === "vote") return votePoll ? "vote" : "standby";
    // auto
    if (poll) return "vote";
    if (last?.mode === "playlist" && nowPlaying) return "queue";
    if (validWinner) return "winner";
    if (nowPlaying || upNext.length > 0) return "queue";
    if (sponsorEnabled) return "sponsor";
    return "standby";
  }, [mounted, configuredMode, poll, last?.mode, validWinner, nowPlaying, upNext.length, sponsorEnabled, votePoll]);

  const ticketHint = ro ? "Cu bilet de festival" : "Festival pass required";
  const timerLabel = mounted && poll ? (poll.paused ? formatMs(poll.remainingMs) : cd.label) : "0:00";
  const twoColBars = voteOptions.length > 5;
  const uiLang = mounted ? lang : "ro";

  return (
    <div
      className="led"
      style={{
        padding: "clamp(18px, min(2.8vw, 4.2vh), 52px) clamp(22px, min(3.4vw, 5.2vh), 64px)",
      }}
    >
      <div className="led-glow" aria-hidden />

      <header className="led-top" style={{ flex: "none", marginBottom: "min(1.6vw, 2.4vh)" }}>
        <span
          className="led-brand"
          style={{ fontSize: "clamp(20px, min(1.9vw, 3.2vh), 38px)", gap: "min(0.9vw, 1.4vh)" }}
        >
          <Mark size={36} />
          {APP_NAME}
        </span>
        <span
          className="led-stage"
          style={{ fontSize: "clamp(13px, min(1.3vw, 2.2vh), 26px)" }}
        >
          {`${t.dj.stage} ${L.stage(stage, uiLang)}`}
        </span>
      </header>

      {/* MODE: LIVE VOTE */}
      {effectiveView === "vote" && votePoll && (
        <main
          className="led-main"
          style={{
            display: "flex",
            alignItems: "center",
            gap: "min(3.2vw, 4.8vh)",
            flex: 1,
            minHeight: 0,
            width: "100%",
          }}
        >
          <section className="led-left" style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: "min(1.4vw, 2.2vh)", flexWrap: "wrap" }}>
              <div
                className="led-count num"
                style={{ fontSize: "clamp(48px, min(7.6vw, 12.5vh), 148px)" }}
              >
                {poll ? timerLabel : t.fan.closed}
              </div>
              {poll?.paused && (
                <span
                  style={{
                    padding: "4px 14px",
                    borderRadius: 999,
                    background: "rgba(255, 201, 77, 0.2)",
                    color: "var(--gold)",
                    fontSize: "clamp(14px, min(1.3vw, 2.2vh), 24px)",
                    fontWeight: 700,
                  }}
                >
                  {ro ? "ÎN PAUZĂ" : "PAUSED"}
                </span>
              )}
              {votePoll.mode === "playlist" && (votePoll.picksMax ?? 1) > 1 && (
                <span
                  style={{
                    padding: "6px 16px",
                    borderRadius: 999,
                    background: "rgba(255, 79, 203, 0.18)",
                    boxShadow: "inset 0 0 0 1px rgba(255, 79, 203, 0.45)",
                    color: "#ffd6f2",
                    fontSize: "clamp(14px, min(1.35vw, 2.2vh), 24px)",
                    fontWeight: 700,
                  }}
                >
                  {ro
                    ? `Alege până la ${votePoll.picksMax} piese`
                    : `Pick up to ${votePoll.picksMax} songs`}
                </span>
              )}
            </div>

            <h1
              className="led-q"
              style={{
                marginTop: "min(1vw, 1.5vh)",
                fontSize: "clamp(22px, min(2.8vw, 4.4vh), 54px)",
              }}
            >
              {votePoll.question}
            </h1>

            {votePoll.aiGeneratedRationale && (
              <span
                className="led-ai"
                style={{
                  marginTop: "min(0.7vw, 1.1vh)",
                  fontSize: "clamp(11px, min(0.95vw, 1.6vh), 18px)",
                }}
              >
                {t.common.aiLabel}
              </span>
            )}

            <div
              className="led-bars"
              style={{
                marginTop: "min(1.8vw, 2.8vh)",
                gap: "min(0.75vw, 1.2vh)",
                gridTemplateColumns: twoColBars ? "repeat(2, minmax(0, 1fr))" : "1fr",
              }}
            >
              {voteOptions.map((o, i) => {
                const pct = pctMap.get(o.id) ?? 0;
                return (
                  <div
                    key={o.id}
                    className="led-bar"
                    style={{
                      height: twoColBars
                        ? "clamp(38px, min(3.4vw, 5.8vh), 64px)"
                        : "clamp(44px, min(4.2vw, 7vh), 82px)",
                      padding: "0 clamp(12px, min(1.3vw, 2vh), 26px)",
                      fontSize: twoColBars
                        ? "clamp(13px, min(1.25vw, 2.1vh), 24px)"
                        : "clamp(15px, min(1.55vw, 2.6vh), 30px)",
                    }}
                  >
                    {pct > 0 && (
                      <i
                        style={{
                          transform: `scaleX(${pct / 100})`,
                          background: i % 2 ? "var(--green)" : "var(--pink)",
                        }}
                        aria-hidden
                      />
                    )}
                    <span className="ellipsis" style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                      <span className="ellipsis">
                        <b>{o.title}</b> · {o.artistName}
                      </span>
                      {o.isWildcard && (
                        <span
                          style={{
                            flex: "none",
                            padding: "2px 9px",
                            borderRadius: 999,
                            border: "1px dashed rgba(255,255,255,0.4)",
                            fontSize: "0.72em",
                            fontWeight: 600,
                            color: "rgba(255,255,255,0.88)",
                          }}
                        >
                          {t.label.wildcard}
                        </span>
                      )}
                    </span>
                    <b className="num" style={{ flex: "none", whiteSpace: "nowrap" }}>
                      {`${pct}%`}
                    </b>
                  </div>
                );
              })}
            </div>
          </section>

          <LedQrBlock
            qr={qr}
            shortUrl={shortUrl}
            scanLabel={t.screen.scan}
            ticketHint={ticketHint}
            votesLabel={count(votePoll.totalVotes, "votes", uiLang)}
            panel
          />
        </main>
      )}

      {/* MODE: WINNER (strictly guarded: only when closed with > 0 votes!) */}
      {effectiveView === "winner" && validWinner && last && (
        <main
          style={{
            flex: 1,
            display: "flex",
            alignItems: "center",
            gap: "min(3vw, 4.5vh)",
            minHeight: 0,
            width: "100%",
          }}
        >
          <div
            style={{
              flex: 1,
              minWidth: 0,
              display: "flex",
              alignItems: "center",
              gap: "min(2.6vw, 4vh)",
            }}
          >
            <div className="led-sphere" style={{ width: "min(24vw, 40vh)", height: "min(24vw, 40vh)", flexShrink: 0 }}>
              <SphereViz playing={false} tone="green" body={0.7} />
            </div>
            <div className="led-winner-text" style={{ flex: 1, minWidth: 0 }}>
              <div
                className="led-eyebrow"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 8,
                  fontSize: "clamp(13px, min(1.3vw, 2.2vh), 26px)",
                }}
              >
                <Crown size={22} strokeWidth={2.4} />
                <span>{t.screen.winner}</span>
              </div>
              <div
                className="led-title"
                style={{ fontSize: "clamp(32px, min(4.6vw, 7.6vh), 88px)" }}
              >
                {validWinner.title}
              </div>
              <div
                className="led-artist"
                style={{ fontSize: "clamp(20px, min(2.3vw, 3.8vh), 44px)" }}
              >
                {validWinner.artistName}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginTop: "min(1.4vw, 2.4vh)" }}>
                <span className="led-votes num" style={{ fontSize: "clamp(16px, min(1.5vw, 2.6vh), 30px)" }}>
                  {`${roundPercentages(last.options).get(validWinner.id) ?? Math.round(validWinner.percentage)}% · ${count(last.totalVotes, "votes", uiLang)}`}
                </span>
                {validWinner.isWildcard && (
                  <span
                    style={{
                      padding: "4px 12px",
                      borderRadius: 999,
                      border: "1px dashed rgba(255,255,255,0.45)",
                      fontSize: "clamp(12px, min(1.1vw, 1.9vh), 20px)",
                      fontWeight: 600,
                    }}
                  >
                    {t.label.wildcard}
                  </span>
                )}
              </div>
            </div>
          </div>

          <LedQrBlock
            qr={qr}
            shortUrl={shortUrl}
            scanLabel={ro ? "Scanează pentru runda următoare" : "Scan for the next round"}
            ticketHint={ticketHint}
            panel
          />
        </main>
      )}

      {/* MODE: QUEUE BOARD ('Acum' + 'Urmează') */}
      {effectiveView === "queue" && (
        <main
          style={{
            flex: 1,
            display: "flex",
            alignItems: "center",
            gap: "min(3vw, 4.5vh)",
            minHeight: 0,
            width: "100%",
          }}
        >
          <section style={{ flex: 1, minWidth: 0, display: "grid", gap: "min(1.6vw, 2.6vh)" }}>
            {nowPlaying && (
              <div
                style={{
                  padding: "clamp(16px, min(2vw, 3.2vh), 36px)",
                  borderRadius: "min(1.8vw, 2.8vh)",
                  background: "rgba(116, 249, 77, 0.14)",
                  boxShadow: "inset 0 0 0 2px var(--green)",
                  minWidth: 0,
                }}
              >
                <div
                  className="led-eyebrow"
                  style={{ fontSize: "clamp(13px, min(1.25vw, 2.1vh), 24px)" }}
                >
                  {ro ? "Acum pe scenă" : "Now playing"}
                </div>
                <div
                  className="led-title ellipsis"
                  style={{ fontSize: "clamp(28px, min(4vw, 6.8vh), 78px)", marginTop: "min(0.6vw, 1vh)" }}
                >
                  {nowPlaying.title}
                </div>
                <div
                  className="led-artist ellipsis"
                  style={{ fontSize: "clamp(18px, min(2vw, 3.4vh), 38px)", marginTop: "min(0.4vw, 0.7vh)" }}
                >
                  {nowPlaying.artistName}
                </div>
              </div>
            )}

            {upNext.length > 0 && (
              <div style={{ display: "grid", gap: "min(0.8vw, 1.3vh)", minWidth: 0 }}>
                <div
                  className="led-stage"
                  style={{ fontSize: "clamp(12px, min(1.15vw, 2vh), 22px)" }}
                >
                  {ro ? "Urmează în pauză" : "Up next in the break"}
                </div>
                {upNext.slice(0, 5).map((item, i) => (
                  <div
                    key={item.id}
                    className="led-bar"
                    style={{
                      height: "clamp(42px, min(3.8vw, 6.2vh), 72px)",
                      padding: "0 clamp(14px, min(1.4vw, 2.2vh), 28px)",
                      fontSize: "clamp(15px, min(1.5vw, 2.5vh), 28px)",
                      minWidth: 0,
                      gap: 16,
                    }}
                  >
                    <span className="ellipsis" style={{ flex: 1, minWidth: 0 }}>
                      <span className="num" style={{ color: "var(--pink)", marginRight: 12 }}>
                        {i + 1}.
                      </span>
                      <b>{item.title}</b> · {item.artistName}
                    </span>
                    {typeof item.votes === "number" && item.votes > 0 && (
                      <span className="num" style={{ color: "var(--label-2)", flexShrink: 0, whiteSpace: "nowrap" }}>
                        {count(item.votes, "votes", uiLang)}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          <LedQrBlock
            qr={qr}
            shortUrl={shortUrl}
            scanLabel={t.screen.scan}
            ticketHint={ticketHint}
            votesLabel={queueSource ? count(queueSource.totalVotes, "votes", uiLang) : null}
            panel
          />
        </main>
      )}

      {/* MODE: SPONSOR SLIDE (pure Romanian copy, zero '(fictiv)') */}
      {effectiveView === "sponsor" && (
        <main
          style={{
            flex: 1,
            display: "flex",
            alignItems: "center",
            gap: "min(3.5vw, 5vh)",
            minHeight: 0,
            width: "100%",
          }}
        >
          <section
            style={{
              flex: 1,
              minWidth: 0,
              padding: "clamp(28px, 4.5vh, 64px)",
              borderRadius: 28,
              background:
                "radial-gradient(80% 80% at 50% 0%, rgba(255, 79, 203, 0.24), transparent 70%), radial-gradient(80% 80% at 50% 100%, rgba(116, 249, 77, 0.16), transparent 70%), rgba(255, 255, 255, 0.04)",
              boxShadow: "inset 0 0 0 1px rgba(255, 255, 255, 0.14)",
            }}
          >
            <div
              className="led-eyebrow"
              style={{ color: "var(--pink)", fontSize: "clamp(14px, min(1.4vw, 2.3vh), 26px)" }}
            >
              {ro ? "Pauză oferită de" : "Break presented by"}
            </div>
            <h1
              className="led-title"
              style={{ fontSize: "clamp(34px, min(5vw, 8.2vh), 92px)", marginTop: "min(1vw, 1.6vh)" }}
            >
              {sponsorText}
            </h1>
            <p
              className="led-votes"
              style={{ marginTop: "min(1.4vw, 2.4vh)", fontSize: "clamp(16px, min(1.6vw, 2.7vh), 32px)" }}
            >
              {ro
                ? "Tu alegi muzica în pauza dintre concerte."
                : "You pick the music in the break between sets."}
            </p>
          </section>

          <LedQrBlock
            qr={qr}
            shortUrl={shortUrl}
            scanLabel={t.screen.scan}
            ticketHint={ticketHint}
            panel
          />
        </main>
      )}

      {/* MODE: GIANT QR FOCUS */}
      {effectiveView === "qr" && (
        <main
          className="led-wait"
          style={{ flexDirection: "column", gap: "min(1.8vw, 2.8vh)", textAlign: "center" }}
        >
          <LedQrBlock
            qr={qr}
            shortUrl={shortUrl}
            scanLabel={t.screen.scan}
            ticketHint={ticketHint}
            votesLabel={poll ? `${t.screen.closesIn} ${timerLabel} · ${count(poll.totalVotes, "votes", uiLang)}` : null}
            giant
          />
        </main>
      )}

      {/* MODE: STANDBY */}
      {effectiveView === "standby" && (
        <main
          className="led-wait"
          style={{ gap: "min(4vw, 6vh)" }}
        >
          <LedQrBlock
            qr={qr}
            shortUrl={shortUrl}
            scanLabel={t.screen.scan}
            ticketHint={ticketHint}
            panel
          />
          <div style={{ maxWidth: "44vw" }}>
            <div
              className="led-title"
              style={{ fontSize: "clamp(32px, min(5vw, 8.4vh), 96px)" }}
            >
              {t.screen.waiting}
            </div>
            <p
              className="led-votes"
              style={{ marginTop: "min(1.2vw, 2vh)", fontSize: "clamp(16px, min(1.6vw, 2.7vh), 30px)" }}
            >
              {ro
                ? "Scanează acum ca să fii pregătit când se deschide votul."
                : "Scan now so you’re ready when voting opens."}
            </p>
          </div>
        </main>
      )}
    </div>
  );
}
