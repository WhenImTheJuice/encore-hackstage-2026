"use client";
import { Lock, Music } from "lucide-react";
import Link from "next/link";
import { use, useEffect } from "react";
import { BackBar } from "@/components/Shell";
import { TrackView } from "@/components/TrackView";
import { Empty } from "@/components/ui";
import { api, ensureRole } from "@/lib/api";
import { useCopy } from "@/lib/store";
import { useApi } from "@/lib/useApi";

export default function ArtistTrackPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const t = useCopy();
  const q = useApi(`track:${id}`, () => ensureRole("artist").catch(() => undefined).then(() => api.track(id)));
  const analyzing = q.data && q.data.track.status !== "ready" && q.data.track.status !== "failed";
  useEffect(() => {
    if (!analyzing) return;
    const iv = setInterval(() => void q.reload(), 2000);
    return () => clearInterval(iv);
  }, [analyzing, q]);

  if (q.data) return <TrackView detail={q.data} mode="artist" onChange={() => void q.reload()} />;
  return (
    <div className="page">
      <BackBar href="/artist" label={t.nav.artist} />
      {q.error ? (
        <Empty
          icon={q.error.status === 401 || q.error.status === 403 ? <Lock /> : <Music />}
          title={q.error.status === 404 ? t.artist.notFound : t.common.error}
          sub={q.error.status === 404 ? undefined : q.error.message}
        >
          <div style={{ display: "flex", gap: 10 }}>
            {q.error.status !== 404 && (
              <button type="button" className="btn btn-gray" onClick={() => void q.reload()}>
                {t.common.retry}
              </button>
            )}
            <Link href="/artist" className="btn btn-gray">
              {t.nav.artist}
            </Link>
          </div>
        </Empty>
      ) : (
        <div className="card" style={{ height: 250 }} aria-busy />
      )}
    </div>
  );
}
