"use client";
// Fan pass: anonymous room session or a verified ticket (hashed server-side). No names, no email.
import { Check, ScanLine } from "lucide-react";
import Link from "next/link";
import QRCode from "qrcode";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { Mark } from "@/components/Icons";
import { canScan, QrScanner } from "@/components/QrScanner";
import { PageHead } from "@/components/Shell";
import { Sheet, toast } from "@/components/ui";
import { api, ApiError, ensureVoter } from "@/lib/api";
import { APP_NAME } from "@/lib/copy";
import { L } from "@/lib/labels";
import { actions, useAppState, useCopy } from "@/lib/store";
import { hasTicketParam, useTicketFromUrl } from "@/lib/ticket";
import { useApi } from "@/lib/useApi";
import { BREAK_STAGE_NAMES, GENRES, type BreakStageName } from "@/shared/taxonomy";

export default function PassPage() {
  return (
    <Suspense>
      <Pass />
    </Suspense>
  );
}

function Pass() {
  const t = useCopy();
  const s = useAppState();
  const params = useSearchParams();
  const rawStage = params.get("stage");
  const returnStage: BreakStageName | null =
    rawStage && (BREAK_STAGE_NAMES as readonly string[]).includes(rawStage)
      ? (rawStage as BreakStageName)
      : null;

  const voter = useApi("voter", async () => {
    if (!hasTicketParam(params)) await ensureVoter();
    return api.voterInfo();
  });
  useTicketFromUrl(() => void voter.reload());
  const [code, setCode] = useState("");
  const [bad, setBad] = useState(false);
  const [busy, setBusy] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [scanOk, setScanOk] = useState(false);
  const [qr, setQr] = useState("");
  const v = voter.data;
  const isTicket = Boolean(v?.authenticated && v.kind === "ticket");
  const shortId = v?.authenticated ? v.voterId.slice(0, 4).toUpperCase() : "····";

  useEffect(() => setScanOk(canScan()), []);
  useEffect(() => {
    if (!v?.authenticated) return;
    QRCode.toString(`encore:fan:${v.voterId}`, { type: "svg", margin: 0, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } })
      .then(setQr)
      .catch(() => setQr(""));
  }, [v]);

  const verify = async (raw: string) => {
    const c = raw.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{4,64}$/.test(c)) {
      setBad(true);
      toast(t.fan.ticketBad, "err");
      return;
    }
    setBusy(true);
    try {
      await api.ticket(c);
      setCode("");
      setBad(false);
      setScanOpen(false);
      toast(t.fan.ticketOk);
      await voter.reload();
    } catch (e) {
      setBad(true);
      if ((e as ApiError).status === 429) toast(t.common.error, "err");
      else toast(t.fan.ticketBad, "err");
    } finally {
      setBusy(false);
    }
  };

  const claimWithToken = async (token: string) => {
    setBusy(true);
    try {
      await api.claimTicket(token);
      setBad(false);
      setScanOpen(false);
      toast(t.fan.ticketOk);
      await voter.reload();
    } catch {
      setBad(true);
      toast(t.fan.ticketBad, "err");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <PageHead title={t.fan.passTitle} />
      <div className="pass-layout">
        <div className="pass">
          <svg className="pass-tri" viewBox="0 0 24 24" aria-hidden>
            <path d="M4.6 5h14.8c1.1 0 1.8 1.2 1.2 2.1l-7.4 12.1c-.55.9-1.85.9-2.4 0L3.4 7.1C2.8 6.2 3.5 5 4.6 5Z" fill="#fff" />
          </svg>
          <div className="pass-head">
            <span style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700, fontSize: 17, letterSpacing: "-.02em" }}>
              <Mark size={26} />
              {APP_NAME}
            </span>
            <span className="eyebrow">{s.lang === "en" ? "SUMMER \u201926" : "VARA \u201926"}</span>
          </div>
          <div className="eyebrow" style={{ marginTop: 34 }}>
            {t.roles.fan}
          </div>
          <div className="pass-id num" style={{ marginTop: 6 }}>
            #{shortId}
          </div>
          <div className="pass-fields">
            <div>
              <span className="eyebrow">{t.fan.passTitle}</span>
              <b style={isTicket ? { color: "var(--green)" } : undefined}>{isTicket ? t.fan.verified : t.fan.room}</b>
            </div>
            <div>
              <span className="eyebrow">{t.fan.heard}</span>
              <b className="num">{s.fan.heard}</b>
            </div>
            <div>
              <span className="eyebrow">{t.fan.loved}</span>
              <b className="num">{s.fan.loved}</b>
            </div>
          </div>
          <div className="pass-qr">
            <div className="qr" dangerouslySetInnerHTML={{ __html: qr }} />
          </div>
        </div>

        <div className="pass-side">
          <section>
            <h2 className="title-3">{t.fan.addTicket}</h2>
            {isTicket ? (
              <>
                <div className="card ticket-ok">
                  <span className="empty-icon" style={{ width: 34, height: 34, margin: 0 }}>
                    <Check size={18} strokeWidth={3} />
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="headline">{t.fan.ticketOk}</div>
                    <div className="subhead">{t.fan.canVote}</div>
                  </div>
                </div>
                {returnStage && (
                  <Link
                    href={`/break?stage=${encodeURIComponent(returnStage)}`}
                    className="btn btn-primary"
                    style={{ marginTop: 12 }}
                  >
                    {t.fan.backToStage}
                  </Link>
                )}
              </>
            ) : (
              <>
                <form
                  className="ticket-row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void verify(code);
                  }}
                >
                  <input
                    className="field"
                    placeholder="ENCORE-2026-0001"
                    value={code}
                    aria-label={t.fan.ticketCode}
                    aria-invalid={bad}
                    onChange={(e) => {
                      setCode(e.target.value);
                      setBad(false);
                    }}
                    style={bad ? { boxShadow: "inset 0 0 0 1px var(--red)" } : undefined}
                    autoCapitalize="characters"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <button className="btn btn-primary" style={{ height: 44 }} disabled={!code.trim() || busy}>
                    {busy ? <span className="spin" /> : t.common.send}
                  </button>
                </form>
                {bad && (
                  <p className="subhead" role="alert" style={{ color: "#ff7a70", marginTop: 8 }}>
                    {t.fan.ticketBad}
                  </p>
                )}
                {scanOk && (
                  <button className="btn btn-gray" style={{ marginTop: 12 }} onClick={() => setScanOpen(true)}>
                    <ScanLine strokeWidth={2.4} />
                    {t.fan.scan}
                  </button>
                )}
              </>
            )}
          </section>

          <section>
            <div className="section-head" style={{ marginBottom: 12 }}>
              <h2 className="title-3">{t.fan.taste}</h2>
              <span className="subhead">{t.fan.tasteHint}</span>
            </div>
            <div className="chips">
              {GENRES.map((g) => (
                <button key={g} className="filter" aria-pressed={s.fan.taste.includes(g)} onClick={() => actions.toggleTaste(g)}>
                  {L.genre(g, s.lang)}
                </button>
              ))}
            </div>
          </section>
        </div>
      </div>
      <Sheet open={scanOpen} onClose={() => setScanOpen(false)} title={t.fan.scan}>
        {scanOpen && <QrScanner onCode={(c) => void verify(c)} onClaim={(token: string) => void claimWithToken(token)} />}
      </Sheet>
    </div>
  );
}
