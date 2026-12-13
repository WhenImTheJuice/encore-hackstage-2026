"use client";
// Label Access & QR Manager ('Bilete & QR'): ticket CSV import/deactivation + printable QR codes for booth & stages.
import { AlertCircle, Ban, Download, Plus, Printer, QrCode, Ticket, Upload } from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useRef, useState } from "react";
import { PageHead } from "@/components/Shell";
import { Empty, nf, Segmented, Sheet, Switch, toast } from "@/components/ui";
import { api, type QrCodeMetricItem, type QrTarget } from "@/lib/api";
import { L } from "@/lib/labels";
import { usePublicOrigin } from "@/lib/origin";
import { useAppState, useCopy } from "@/lib/store";
import { useApi } from "@/lib/useApi";
import type { TicketsImportResponse } from "@/shared/contracts";
import { BREAK_STAGE_NAMES, type BreakStageName } from "@/shared/taxonomy";

const T = {
  ro: {
    title: "Bilete & QR",
    sub: "Importă bilete de festival, dezactivează coduri și tipărește coduri QR pentru stand și scene.",
    secTickets: "Bilete de festival",
    activeTickets: "Bilete active",
    scansToday: "Scanări QR azi",
    uniqueSub: (n: number) => `${nf(n, "ro")} oameni unici`,
    importTitle: "Importă coduri CSV",
    importSub: "Un cod de bilet pe fiecare rând (format 1 coloană, fără date personale).",
    importExample: "Exemplu format:",
    importPh: "ENCORE-2026-0001\nENCORE-2026-0002\nENCORE-2026-0003",
    importBtn: "Importă codurile",
    uploadFile: "Alege fișier .csv / .txt",
    importResult: (r: TicketsImportResponse) =>
      `${nf(r.imported, "ro")} importate · ${nf(r.duplicates, "ro")} duplicate · ${nf(r.invalid, "ro")} invalide`,
    deactTitle: "Dezactivează un cod",
    deactSub: "Anulează imediat un bilet pierdut sau invalid.",
    deactPh: "ENCORE-2026-0001",
    deactBtn: "Dezactivează",
    deactOk: "Codul a fost dezactivat",
    secQr: "Coduri QR pentru stand și scene",
    newQr: "Cod QR nou",
    qrLabel: "Nume loc",
    qrLabelPh: "ex. Intrare Nord, Bar Principal…",
    qrTarget: "Unde duce scanarea",
    qrStage: "Scena",
    targets: {
      vote: "Ascultă",
      break: "Scenă",
      pass: "Bilet",
      demo_claim: "Bilet rapid",
    } as Record<QrTarget, string>,
    createQrBtn: "Creează cod QR",
    qrCreated: "Cod QR creat",
    qrUpdated: "Cod QR actualizat",
    downloadPng: "Descarcă PNG",
    print: "Tipărește",
    printNow: "Tipărește acum",
    printTitle: "Previzualizare afiș QR",
    printHint: "Scanează cu camera telefonului",
    active: "Activ",
    inactive: "Oprit",
    scansLabel: (s: number, u: number) => `${nf(s, "ro")} scanări azi · ${nf(u, "ro")} unici`,
  },
  en: {
    title: "Tickets & QR",
    sub: "Import festival tickets, deactivate codes, and print QR posters for booths and stages.",
    secTickets: "Festival tickets",
    activeTickets: "Active tickets",
    scansToday: "QR scans today",
    uniqueSub: (n: number) => `${nf(n, "en")} unique visitors`,
    importTitle: "Import CSV codes",
    importSub: "One ticket code per line (1-column format, zero personal data).",
    importExample: "Expected format:",
    importPh: "ENCORE-2026-0001\nENCORE-2026-0002\nENCORE-2026-0003",
    importBtn: "Import codes",
    uploadFile: "Upload .csv / .txt",
    importResult: (r: TicketsImportResponse) =>
      `${nf(r.imported, "en")} imported · ${nf(r.duplicates, "en")} duplicates · ${nf(r.invalid, "en")} invalid`,
    deactTitle: "Deactivate a code",
    deactSub: "Immediately revoke a lost or invalid ticket code.",
    deactPh: "ENCORE-2026-0001",
    deactBtn: "Deactivate",
    deactOk: "Ticket code deactivated",
    secQr: "QR codes for booth & stages",
    newQr: "New QR code",
    qrLabel: "Location name",
    qrLabelPh: "e.g. North Gate, Main Bar…",
    qrTarget: "Destination",
    qrStage: "Stage",
    targets: {
      vote: "Listen",
      break: "Stage",
      pass: "Pass",
      demo_claim: "Quick ticket",
    } as Record<QrTarget, string>,
    createQrBtn: "Create QR code",
    qrCreated: "QR code created",
    qrUpdated: "QR code updated",
    downloadPng: "Download PNG",
    print: "Print",
    printNow: "Print now",
    printTitle: "QR poster preview",
    printHint: "Scan with your phone camera",
    active: "Active",
    inactive: "Paused",
    scansLabel: (s: number, u: number) => `${nf(s, "en")} scans today · ${nf(u, "en")} unique`,
  },
};

export default function AccessPage() {
  const { lang } = useAppState();
  const copy = useCopy();
  const t = T[lang];
  const origin = usePublicOrigin();

  const q = useApi("label:qr", api.dashboardQrList, { refreshMs: 10000 });
  const fileRef = useRef<HTMLInputElement>(null);

  const [csvText, setCsvText] = useState("");
  const [importing, setImporting] = useState(false);
  const [importRes, setImportRes] = useState<TicketsImportResponse | null>(null);

  const [deactCode, setDeactCode] = useState("");
  const [deacting, setDeacting] = useState(false);

  const [newOpen, setNewOpen] = useState(false);
  const [newLabel, setNewLabel] = useState("");
  const [newTarget, setNewTarget] = useState<"vote" | "break" | "pass">("vote");
  const [newStage, setNewStage] = useState<BreakStageName>("Scena Principala");
  const [creating, setCreating] = useState(false);

  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [printItem, setPrintItem] = useState<QrCodeMetricItem | null>(null);
  const [printDataUrl, setPrintDataUrl] = useState<string>("");

  const codes = q.data?.codes ?? [];

  useEffect(() => {
    if (!origin || codes.length === 0) return;
    let alive = true;
    void Promise.all(
      codes.map(async (c) => {
        const url = `${origin}/q/${c.code}`;
        const dataUrl = await QRCode.toDataURL(url, {
          width: 240,
          margin: 1,
          errorCorrectionLevel: "M",
          color: { dark: "#000000", light: "#ffffff" },
        }).catch(() => "");
        return [c.id, dataUrl] as const;
      }),
    ).then((entries) => {
      if (!alive) return;
      setThumbs(Object.fromEntries(entries.filter(([, u]) => Boolean(u))));
    });
    return () => {
      alive = false;
    };
  }, [origin, codes]);

  useEffect(() => {
    if (!printItem || !origin) {
      setPrintDataUrl("");
      return;
    }
    let alive = true;
    const url = `${origin}/q/${printItem.code}`;
    QRCode.toDataURL(url, {
      width: 960,
      margin: 2,
      errorCorrectionLevel: "H",
      color: { dark: "#000000", light: "#ffffff" },
    })
      .then((u) => alive && setPrintDataUrl(u))
      .catch(() => alive && setPrintDataUrl(""));
    return () => {
      alive = false;
    };
  }, [printItem, origin]);

  const runImport = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed || importing) return;
    setImporting(true);
    try {
      const res = await api.importTickets(trimmed);
      setImportRes(res);
      setCsvText("");
      toast(t.importResult(res));
      void q.reload();
    } catch (err) {
      toast((err as Error).message || copy.common.error, "err");
    } finally {
      setImporting(false);
    }
  };

  const runDeactivate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = deactCode.trim().toUpperCase();
    if (!cleaned || deacting) return;
    setDeacting(true);
    try {
      await api.deactivateTicket(cleaned);
      setDeactCode("");
      toast(t.deactOk);
      void q.reload();
    } catch (err) {
      toast((err as Error).message || copy.common.error, "err");
    } finally {
      setDeacting(false);
    }
  };

  const runCreateQr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating || newLabel.trim().length < 2) return;
    setCreating(true);
    try {
      await api.createDashboardQr({
        label: newLabel.trim(),
        target: newTarget,
        stageName: newTarget === "break" ? newStage : null,
      });
      setNewLabel("");
      setNewTarget("vote");
      setNewStage("Scena Principala");
      setNewOpen(false);
      toast(t.qrCreated);
      void q.reload();
    } catch (err) {
      toast((err as Error).message || copy.common.error, "err");
    } finally {
      setCreating(false);
    }
  };

  const toggleActive = async (item: QrCodeMetricItem) => {
    if (togglingId === item.id) return;
    setTogglingId(item.id);
    try {
      await api.updateDashboardQr(item.id, { active: !item.active });
      toast(t.qrUpdated);
      void q.reload();
    } catch (err) {
      toast((err as Error).message || copy.common.error, "err");
    } finally {
      setTogglingId(null);
    }
  };

  const downloadPng = async (item: QrCodeMetricItem) => {
    const url = `${origin || window.location.origin}/q/${item.code}`;
    try {
      const dataUrl = await QRCode.toDataURL(url, {
        width: 1024,
        margin: 2,
        errorCorrectionLevel: "H",
        color: { dark: "#000000", light: "#ffffff" },
      });
      const a = document.createElement("a");
      a.href = dataUrl;
      a.download = `encore-qr-${item.code}.png`;
      a.click();
    } catch {
      toast(copy.common.error, "err");
    }
  };

  const printUrl = printItem && origin ? `${origin}/q/${printItem.code}` : "";

  return (
    <div className="page access-page">
      <PageHead title={t.title} />
      <p className="subhead" style={{ marginTop: -12, marginBottom: 22 }}>
        {t.sub}
      </p>

      {q.error && !q.data ? (
        <Empty icon={<AlertCircle strokeWidth={2.2} />} title={copy.common.error} sub={q.error.message}>
          <button type="button" className="btn btn-gray" onClick={() => void q.reload()}>
            {copy.common.retry}
          </button>
        </Empty>
      ) : (
        <>
          {/* Section 1: Festival tickets */}
          <section className="access-sec">
            <h2 className="title-2 sec-title">{t.secTickets}</h2>

            <div className="access-kpis">
              <div className="card kpi-card">
                <div className="kpi-head">
                  <span>{t.activeTickets}</span>
                  <Ticket size={15} strokeWidth={2.2} />
                </div>
                <b className="num">{nf(q.data?.activeTickets ?? 0, lang)}</b>
              </div>
              <div className="card kpi-card">
                <div className="kpi-head">
                  <span>{t.scansToday}</span>
                  <QrCode size={15} strokeWidth={2.2} />
                </div>
                <b className="num">{nf(q.data?.scansToday ?? 0, lang)}</b>
                <small className="kpi-sub">{t.uniqueSub(q.data?.uniqueToday ?? 0)}</small>
              </div>
            </div>

            <div className="access-ticket-grid">
              <div className="card" style={{ padding: 20 }}>
                <h3 className="title-3">{t.importTitle}</h3>
                <p className="subhead" style={{ marginTop: 4, fontSize: 13 }}>
                  {t.importSub}
                </p>
                <div className="hint-box" style={{ marginTop: 12, padding: "10px 12px" }}>
                  <div className="eyebrow" style={{ marginBottom: 4 }}>
                    {t.importExample}
                  </div>
                  <pre className="num" style={{ margin: 0, fontSize: 12, color: "var(--label-2)", fontFamily: "ui-monospace, monospace" }}>
                    {"ENCORE-2026-0001\nENCORE-2026-0002"}
                  </pre>
                </div>

                <form
                  className="form"
                  style={{ marginTop: 12 }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    void runImport(csvText);
                  }}
                >
                  <textarea
                    className="field"
                    rows={4}
                    placeholder={t.importPh}
                    value={csvText}
                    onChange={(e) => setCsvText(e.target.value)}
                  />
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    <button className="btn btn-primary btn-sm" disabled={importing || !csvText.trim()}>
                      {importing ? <span className="spin" /> : <Upload size={15} strokeWidth={2.3} />}
                      {t.importBtn}
                    </button>
                    <button
                      type="button"
                      className="btn btn-gray btn-sm"
                      disabled={importing}
                      onClick={() => fileRef.current?.click()}
                    >
                      <Upload size={15} strokeWidth={2.2} />
                      {t.uploadFile}
                    </button>
                    <input
                      ref={fileRef}
                      type="file"
                      accept=".csv,.txt,text/csv,text/plain"
                      hidden
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        if (!f) return;
                        await runImport(await f.text());
                      }}
                    />
                  </div>
                </form>

                {importRes && (
                  <p className="subhead num" style={{ marginTop: 10, fontSize: 13, color: "var(--green)" }}>
                    {t.importResult(importRes)}
                  </p>
                )}
              </div>

              <div className="card" style={{ padding: 20, alignSelf: "start" }}>
                <h3 className="title-3">{t.deactTitle}</h3>
                <p className="subhead" style={{ marginTop: 4, fontSize: 13 }}>
                  {t.deactSub}
                </p>
                <form className="form" style={{ marginTop: 14 }} onSubmit={(e) => void runDeactivate(e)}>
                  <input
                    className="field"
                    maxLength={64}
                    placeholder={t.deactPh}
                    value={deactCode}
                    onChange={(e) => setDeactCode(e.target.value.toUpperCase())}
                    aria-label={t.deactTitle}
                  />
                  <button className="btn btn-gray btn-sm" style={{ alignSelf: "flex-start" }} disabled={deacting || deactCode.trim().length < 4}>
                    {deacting ? <span className="spin" /> : <Ban size={15} strokeWidth={2.2} />}
                    {t.deactBtn}
                  </button>
                </form>
              </div>
            </div>
          </section>

          {/* Section 2: QR codes */}
          <section className="access-sec" style={{ marginTop: 34 }}>
            <div className="sec-row">
              <h2 className="title-2">{t.secQr}</h2>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setNewOpen(true)}>
                <Plus size={15} strokeWidth={2.4} />
                {t.newQr}
              </button>
            </div>

            <div className="qr-grid">
              {!q.data && [0, 1, 2].map((i) => <div key={i} className="card skel" style={{ minHeight: 196 }} />)}
              {codes.map((item) => {
                const thumb = thumbs[item.id];
                const fullUrl = origin ? `${origin}/q/${item.code}` : `/q/${item.code}`;
                return (
                  <div key={item.id} className={`card qr-item ${item.active ? "" : "off"}`}>
                    <div className="qr-item-top">
                      <div className="qr-thumb">
                        {thumb ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={thumb} alt={item.label} />
                        ) : (
                          <QrCode size={36} color="#000" />
                        )}
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                          <div className="headline ellipsis">{item.label}</div>
                          <Switch
                            checked={item.active}
                            onChange={() => void toggleActive(item)}
                            label={`${item.label}: ${item.active ? t.active : t.inactive}`}
                          />
                        </div>
                        <div className="chips" style={{ marginTop: 6 }}>
                          <span className="chip">{t.targets[item.target]}</span>
                          {item.stageName && <span className="chip">{L.stage(item.stageName, lang)}</span>}
                        </div>
                        <div className="subhead num" style={{ marginTop: 8, fontSize: 13 }}>
                          {t.scansLabel(item.scansToday, item.uniqueToday)}
                        </div>
                        <div className="dim ellipsis" style={{ fontSize: 12, marginTop: 2 }}>
                          {fullUrl.replace(/^https?:\/\//, "")}
                        </div>
                      </div>
                    </div>

                    <div className="qr-item-acts">
                      <button type="button" className="btn btn-gray btn-sm" onClick={() => void downloadPng(item)}>
                        <Download size={14} strokeWidth={2.3} />
                        {t.downloadPng}
                      </button>
                      <button type="button" className="btn btn-gray btn-sm" onClick={() => setPrintItem(item)}>
                        <Printer size={14} strokeWidth={2.3} />
                        {t.print}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </>
      )}

      {/* Create QR modal */}
      <Sheet open={newOpen} onClose={() => setNewOpen(false)} title={t.newQr}>
        <form className="form" onSubmit={(e) => void runCreateQr(e)}>
          <label className="lbl-field">
            <span>{t.qrLabel}</span>
            <input
              className="field"
              maxLength={60}
              placeholder={t.qrLabelPh}
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
            />
          </label>
          <div className="lbl-field">
            <span>{t.qrTarget}</span>
            <Segmented
              value={newTarget}
              onChange={setNewTarget}
              label={t.qrTarget}
              options={[
                { value: "vote", label: t.targets.vote },
                { value: "break", label: t.targets.break },
                { value: "pass", label: t.targets.pass },
              ]}
            />
          </div>
          {newTarget === "break" && (
            <div className="lbl-field">
              <span>{t.qrStage}</span>
              <Segmented
                value={newStage}
                onChange={setNewStage}
                label={t.qrStage}
                options={BREAK_STAGE_NAMES.map((st) => ({ value: st, label: L.stage(st, lang) }))}
              />
            </div>
          )}
          <button className="btn btn-primary btn-lg btn-block" disabled={creating || newLabel.trim().length < 2}>
            {creating ? <span className="spin" /> : t.createQrBtn}
          </button>
        </form>
      </Sheet>

      {/* Print Preview Sheet */}
      <Sheet open={Boolean(printItem)} onClose={() => setPrintItem(null)} title={t.printTitle} width={480}>
        {printItem && (
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div className="qr-poster-preview">
              <div className="qr-poster-eyebrow">ENCORE</div>
              <h3 className="qr-poster-title">{printItem.label}</h3>
              <p className="qr-poster-sub">
                {`${t.printHint} · ${t.targets[printItem.target]}${printItem.stageName ? ` (${L.stage(printItem.stageName, lang)})` : ""}`}
              </p>
              {printDataUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={printDataUrl} alt={printItem.label} className="qr-poster-img" />
              )}
              <div className="qr-poster-url num">{printUrl.replace(/^https?:\/\//, "")}</div>
            </div>
            <button type="button" className="btn btn-primary btn-lg btn-block" onClick={() => window.print()}>
              <Printer size={16} strokeWidth={2.4} />
              {t.printNow}
            </button>
          </div>
        )}
      </Sheet>

      {/* Print-only A4 poster surface */}
      {printItem && printDataUrl && (
        <div className="qr-print-only" aria-hidden>
          <div className="qr-poster-preview">
            <div className="qr-poster-eyebrow">ENCORE</div>
            <h1 className="qr-poster-title">{printItem.label}</h1>
            <p className="qr-poster-sub">
              {`${t.printHint} · ${t.targets[printItem.target]}${printItem.stageName ? ` (${L.stage(printItem.stageName, lang)})` : ""}`}
            </p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={printDataUrl} alt={printItem.label} className="qr-poster-img" />
            <div className="qr-poster-url">{printUrl.replace(/^https?:\/\//, "")}</div>
          </div>
        </div>
      )}
    </div>
  );
}
