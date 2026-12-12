"use client";
import { Lock, Music } from "lucide-react";
import Link from "next/link";
import { use } from "react";
import { BackBar } from "@/components/Shell";
import { TrackView } from "@/components/TrackView";
import { Empty } from "@/components/ui";
import { api } from "@/lib/api";
import { useCopy } from "@/lib/store";
import { useApi } from "@/lib/useApi";

export default function LabelTrackPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const t = useCopy();
  const q = useApi(`ltrack:${id}`, () => api.labelTrack(id));
  if (q.data) return <TrackView detail={q.data} mode="label" onChange={() => void q.reload()} />;
  return (
    <div className="page">
      <BackBar href="/dashboard" label={t.nav.dashboard} />
      {q.error ? (
        <Empty icon={q.error.status === 401 || q.error.status === 403 ? <Lock /> : <Music />} title={q.error.status === 404 ? "404" : t.common.error} sub={q.error.message}>
          <Link href="/dashboard" className="btn btn-gray">
            {t.nav.dashboard}
          </Link>
        </Empty>
      ) : (
        <div className="card" style={{ height: 250 }} aria-busy />
      )}
    </div>
  );
}
