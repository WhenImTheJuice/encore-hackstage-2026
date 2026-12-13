"use client";
// Optimistic artist Follow / Following pill button (Apple Music simplicity).
import { Check, UserPlus } from "lucide-react";
import { useEffect, useState } from "react";
import { ensureVoter, req } from "@/lib/api";
import { enc } from "@/lib/encore";
import { buzz } from "@/lib/player";
import { useAppState } from "@/lib/store";
import { toast } from "./ui";

const FOLLOW_EVENT = "encore:follows";

interface FollowResponse {
  following: boolean;
  followerCount: number;
}

interface EncFollowExt {
  followArtist?: (artistId: string) => Promise<FollowResponse>;
  unfollowArtist?: (artistId: string) => Promise<FollowResponse>;
}

const T = {
  ro: {
    follow: "Urmărește",
    following: "Urmărești",
    err: "Nu s-a putut actualiza urmărirea.",
  },
  en: {
    follow: "Follow",
    following: "Following",
    err: "Could not update follow state.",
  },
};

async function callFollow(artistId: string, next: boolean): Promise<FollowResponse> {
  const ext = enc as unknown as EncFollowExt;
  if (next && typeof ext.followArtist === "function") return ext.followArtist(artistId);
  if (!next && typeof ext.unfollowArtist === "function") return ext.unfollowArtist(artistId);
  await ensureVoter();
  return req<FollowResponse>(next ? "POST" : "DELETE", `/api/artists/${encodeURIComponent(artistId)}/follow`);
}

export function FollowButton({
  artistId,
  initialFollowing = false,
  initialCount,
  compact = false,
  onChange,
}: {
  artistId: string;
  initialFollowing?: boolean;
  initialCount?: number;
  compact?: boolean;
  onChange?: (following: boolean, count: number) => void;
}) {
  const { lang } = useAppState();
  const t = T[lang];
  const [following, setFollowing] = useState(initialFollowing);
  const [count, setCount] = useState(initialCount ?? 0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setFollowing(initialFollowing);
  }, [initialFollowing, artistId]);

  useEffect(() => {
    if (initialCount !== undefined) setCount(initialCount);
  }, [initialCount, artistId]);

  const toggle = async () => {
    if (busy || !artistId) return;
    const prevFollowing = following;
    const prevCount = count;
    const nextFollowing = !prevFollowing;
    const nextCount = Math.max(0, prevCount + (nextFollowing ? 1 : -1));

    setFollowing(nextFollowing);
    setCount(nextCount);
    setBusy(true);
    buzz(10);

    try {
      const res = await callFollow(artistId, nextFollowing);
      setFollowing(res.following);
      setCount(res.followerCount);
      onChange?.(res.following, res.followerCount);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event(FOLLOW_EVENT));
      }
    } catch {
      setFollowing(prevFollowing);
      setCount(prevCount);
      toast(t.err, "err");
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      className={`btn follow-btn ${following ? "btn-gray is-following" : "btn-pink"}${compact ? " btn-sm" : ""}`}
      aria-pressed={following}
      aria-label={following ? t.following : t.follow}
      disabled={busy}
      onClick={(e) => {
        e.stopPropagation();
        void toggle();
      }}
    >
      {following ? <Check size={compact ? 14 : 16} strokeWidth={2.4} /> : <UserPlus size={compact ? 14 : 16} strokeWidth={2.2} />}
      <span>{following ? t.following : t.follow}</span>
    </button>
  );
}
