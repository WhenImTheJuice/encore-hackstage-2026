"use client";
// Concert rows: date tile, artist / city · venue, ticket button. Beach, Please! dates get the festival look.
import { Ticket, Trash2 } from "lucide-react";
import Link from "next/link";
import type { Show } from "@/lib/encore";
import { useAppState } from "@/lib/store";

const MONTHS = {
  ro: ["ian", "feb", "mar", "apr", "mai", "iun", "iul", "aug", "sep", "oct", "nov", "dec"],
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
};
const DAYS = { ro: ["dum", "lun", "mar", "mie", "joi", "vin", "sâm"], en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] };

export function daysUntil(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  const target = new Date(y!, m! - 1, d!);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target.getTime() - today.getTime()) / 86400000);
}

export function ShowRow({ s, withArtist = false, onDelete }: { s: Show; withArtist?: boolean; onDelete?: () => void }) {
  const { lang } = useAppState();
  const [y, m, d] = s.date.split("-").map(Number);
  const dt = new Date(y!, m! - 1, d!);
  const bp = /beach,? please/i.test(s.venue);
  const n = daysUntil(s.date);
  const when =
    !Number.isFinite(n) || n < 0
      ? `${DAYS[lang][dt.getDay()]} · ${y}`
      : n === 0
        ? lang === "ro"
          ? "Azi"
          : "Today"
        : n === 1
          ? lang === "ro"
            ? "Mâine"
            : "Tomorrow"
          : n < 14
            ? lang === "ro"
              ? `în ${n} zile`
              : `in ${n} days`
            : `${DAYS[lang][dt.getDay()]} · ${y}`;
  return (
    <div className={`show-row${bp ? " is-bp" : ""}`}>
      <div className="show-date">
        <b className="num">{d}</b>
        <span>{MONTHS[lang][m! - 1]}</span>
      </div>
      <div className="show-text">
        {withArtist && s.artistId ? (
          <Link href={`/a/${s.artistId}`} className="show-artist ellipsis">
            {s.artistName}
          </Link>
        ) : null}
        <div className={withArtist ? "show-where ellipsis" : "show-artist ellipsis"}>{s.venue}</div>
        <div className="show-where ellipsis">
          {s.city} · {when}
        </div>
      </div>
      {s.ticketUrl ? (
        <a className="btn btn-sm show-ticket" href={s.ticketUrl} target="_blank" rel="noreferrer">
          <Ticket size={14} strokeWidth={2.4} />
          {lang === "ro" ? "Bilete" : "Tickets"}
        </a>
      ) : null}
      {onDelete && (
        <button className="icon-btn" onClick={onDelete} aria-label={lang === "ro" ? "Șterge concertul" : "Delete show"}>
          <Trash2 size={16} strokeWidth={2.2} />
        </button>
      )}
    </div>
  );
}
