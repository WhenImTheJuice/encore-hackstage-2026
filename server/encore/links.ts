/**
 * Import a release from a YouTube / YouTube Music / SoundCloud / Spotify / Apple Music link.
 * Only fixed provider metadata endpoints are fetched (never the pasted URL itself); the iframe
 * address is rebuilt from the parsed id, so the page only ever embeds the four official players.
 */
export type Platform = 'youtube' | 'soundcloud' | 'spotify' | 'apple_music';

export interface ParsedLink {
  platform: Platform;
  url: string;
  embedUrl: string;
  meta: string;
  appleId?: string;
  appleCountry?: string;
}

const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const SP_ID = /^[A-Za-z0-9]{22}$/;

export function parseLink(raw: string): ParsedLink | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase().replace(/^www\.|^m\./, '');

  if (host === 'youtube.com' || host === 'music.youtube.com' || host === 'youtu.be') {
    let id = '';
    if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0] ?? '';
    else if (u.pathname === '/watch') id = u.searchParams.get('v') ?? '';
    else {
      const m = u.pathname.match(/^\/(shorts|embed|live)\/([^/]+)/);
      id = m?.[2] ?? '';
    }
    if (!YT_ID.test(id)) return null;
    const url = `https://${host === 'music.youtube.com' ? 'music.youtube.com' : 'www.youtube.com'}/watch?v=${id}`;
    return {
      platform: 'youtube',
      url,
      embedUrl: `https://www.youtube-nocookie.com/embed/${id}?rel=0&modestbranding=1&playsinline=1`,
      meta: `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`,
    };
  }

  if (host === 'soundcloud.com' || host === 'on.soundcloud.com') {
    const path = u.pathname.replace(/\/+$/, '');
    if (!/^\/[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+){0,2}$/.test(path) || path.split('/').length < 2) return null;
    if (host === 'on.soundcloud.com') return null; // short links need a redirect we never follow
    const url = `https://soundcloud.com${path}`;
    return {
      platform: 'soundcloud',
      url,
      embedUrl: `https://w.soundcloud.com/player/?url=${encodeURIComponent(url)}&color=%23ff4fcb&auto_play=false&hide_related=true&show_comments=false&show_reposts=false&visual=false`,
      meta: `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(url)}`,
    };
  }

  if (host === 'open.spotify.com') {
    const m = u.pathname.match(/^(?:\/intl-[a-z]{2}(?:-[a-z]{2})?)?\/(track|album|playlist|episode)\/([A-Za-z0-9]+)/i);
    if (!m || !SP_ID.test(m[2]!)) return null;
    const kind = m[1]!.toLowerCase();
    const url = `https://open.spotify.com/${kind}/${m[2]}`;
    return {
      platform: 'spotify',
      url,
      embedUrl: `https://open.spotify.com/embed/${kind}/${m[2]}?theme=0`,
      meta: `https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`,
    };
  }

  if (host === 'music.apple.com' || host === 'geo.music.apple.com') {
    const m = u.pathname.match(/^\/([a-z]{2})\/(album|song|playlist)\/([^/]+)\/((?:pl\.)?[A-Za-z0-9.-]+)$/);
    if (!m) return null;
    const [, cc, kind, slug, id] = m as unknown as [string, string, string, string, string];
    const songId = u.searchParams.get('i');
    const safeSong = songId && /^\d+$/.test(songId) ? songId : null;
    let decodedSlug: string;
    try {
      decodedSlug = decodeURIComponent(slug);
    } catch {
      return null;
    }
    const path = `/${cc}/${kind}/${encodeURIComponent(decodedSlug)}/${id}`;
    const qs = safeSong ? `?i=${safeSong}` : '';
    const lookupId = safeSong ?? (/^\d+$/.test(id) ? id : null);
    return {
      platform: 'apple_music',
      url: `https://music.apple.com${path}${qs}`,
      embedUrl: `https://embed.music.apple.com${path}${qs}`,
      meta: lookupId ? `https://itunes.apple.com/lookup?id=${lookupId}&country=${cc}` : '',
      appleId: lookupId ?? undefined,
      appleCountry: cc,
    };
  }
  return null;
}

export interface LinkMeta {
  title: string;
  author: string | null;
  artworkUrl: string | null;
}

const clean = (s: unknown, max: number) =>
  typeof s === 'string' && s.trim() ? s.replace(/\s+/g, ' ').trim().slice(0, max) : null;
const httpsOnly = (s: unknown) => (typeof s === 'string' && /^https:\/\//.test(s) ? s.slice(0, 700) : null);

/** Title / artist / artwork from the provider; falls back to the link itself when offline. */
export async function fetchLinkMeta(link: ParsedLink): Promise<LinkMeta> {
  const fallback: LinkMeta = { title: fallbackTitle(link), author: null, artworkUrl: null };
  if (!link.meta) return fallback;
  try {
    const res = await fetch(link.meta, {
      headers: { accept: 'application/json', 'user-agent': 'Encore/1.0' },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return fallback;
    const text = await res.text();
    if (text.length > 200_000) return fallback;
    const d = JSON.parse(text) as Record<string, unknown>;
    if (link.platform === 'apple_music') {
      const r = (Array.isArray(d.results) ? d.results[0] : null) as Record<string, unknown> | null;
      if (!r) return fallback;
      return {
        title: clean(r.trackName ?? r.collectionName, 200) ?? fallback.title,
        author: clean(r.artistName, 120),
        artworkUrl: httpsOnly(typeof r.artworkUrl100 === 'string' ? r.artworkUrl100.replace('100x100', '600x600') : null),
      };
    }
    let title = clean(d.title, 200) ?? fallback.title;
    let author = clean(d.author_name, 120);
    // SoundCloud titles read "Song by Artist".
    if (link.platform === 'soundcloud' && author && title.endsWith(` by ${author}`)) {
      title = title.slice(0, -(` by ${author}`).length);
    }
    return { title, author, artworkUrl: httpsOnly(d.thumbnail_url) };
  } catch {
    return fallback;
  }
}

function fallbackTitle(link: ParsedLink): string {
  try {
    const u = new URL(link.url);
    const seg = u.pathname.split('/').filter(Boolean);
    const slug = link.platform === 'apple_music' ? seg[2] : link.platform === 'soundcloud' ? seg[1] : null;
    if (slug) return decodeURIComponent(slug).replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 200);
  } catch {
    /* ignore */
  }
  return { youtube: 'YouTube', soundcloud: 'SoundCloud', spotify: 'Spotify', apple_music: 'Apple Music' }[link.platform];
}
