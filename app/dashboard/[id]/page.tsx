"use client";
import { Lock, Music } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, use } from "react";
import { BackBar } from "@/components/Shell";
import { TrackView } from "@/components/TrackView";
import { Empty } from "@/components/ui";
import { api } from "@/lib/api";
import { useCopy } from "@/lib/store";
import { useApi } from "@/lib/useApi";

function LabelTrackContent({ id }: { id: string }) {
  const t = useCopy();
  const search = useSearchParams();
  const from = search.get("from");
  const backHref = from === "top" ? "/dashboard/top" : from === "review" ? "/dashboard/review" : "/dashboard";
  const backLabel = from === "top" ? t.nav.top : from === "review" ? t.nav.review : t.nav.dashboard;
  const q = useApi(`ltrack:${id}`, () => api.labelTrack(id));

  if (q.data) return <TrackView detail={q.data} mode="label" backHref={backHref} backLabel={backLabel} onChange={() => void q.reload()} />;
  return (
    <div className="page">
      <BackBar href={backHref} label={backLabel} />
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
            <Link href={backHref} className="btn btn-gray">
              {backLabel}
            </Link>
          </div>
        </Empty>
      ) : (
        <div className="card" style={{ height: 250 }} aria-busy />
      )}
    </div>
  );
}

export default function LabelTrackPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <Suspense
      fallback={
        <div className="page">
          <div className="card" style={{ height: 250 }} aria-busy />
        </div>
      }
    >
      <LabelTrackContent id={id} />
    </Suspense>
  );
}
