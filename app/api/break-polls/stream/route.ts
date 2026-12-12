import { getBreakPollSnapshot } from '@/server/voting/break-polls';
import { enforceRateLimit, jsonError } from '@/server/voting/http';
import { logServerError } from '@/server/security/api-response';
import { BreakStageNameSchema } from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DEFAULT_STAGE = 'Scena Principala';
const POLL_INTERVAL_MS = 1_000;
const HEARTBEAT_INTERVAL_MS = 15_000;

/**
 * GET /api/break-polls/stream?stage=... : public SSE stream backed by the 500ms coalescing cache.
 * Emits `event: poll` only when the snapshot ETag changes and `: heartbeat` every 15s.
 */
export async function GET(req: Request): Promise<Response> {
  const limited = enforceRateLimit(req, 'break-polls-stream', 120, 60_000);
  if (limited) return limited;

  const sp = new URL(req.url).searchParams;
  const rawStage = sp.get('stage')?.trim() || DEFAULT_STAGE;
  const stageParsed = BreakStageNameSchema.safeParse(rawStage);
  if (!stageParsed.success) {
    return jsonError(400, 'validation_failed', 'Scenă invalidă pentru stream-ul de pauză.');
  }
  const stageName = stageParsed.data;
  const encoder = new TextEncoder();

  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let closed = false;
  let inFlight = false;
  let lastEtag = '';
  let cleanup: () => void = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const onAbort = () => {
        cleanup();
      };

      cleanup = () => {
        if (closed) return;
        closed = true;
        if (pollTimer !== null) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        if (heartbeatTimer !== null) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        req.signal.removeEventListener('abort', onAbort);
        try {
          controller.close();
        } catch {
          // Stream may already be closed by the client.
        }
      };

      const safeEnqueue = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };

      const pushIfChanged = async () => {
        if (closed || inFlight) return;
        inFlight = true;
        try {
          const { snapshot, etag } = await getBreakPollSnapshot(stageName);
          if (closed) return;
          if (etag !== lastEtag) {
            lastEtag = etag;
            const payload = JSON.stringify({
              stageName: snapshot.stageName,
              poll: snapshot.poll,
              lastClosedPoll: snapshot.lastClosedPoll,
              etag,
            });
            safeEnqueue(`event: poll\nid: ${etag}\ndata: ${payload}\n\n`);
          }
        } catch (err) {
          logServerError('break-polls.stream', err);
        } finally {
          inFlight = false;
        }
      };

      if (req.signal.aborted) {
        cleanup();
        return;
      }

      req.signal.addEventListener('abort', onAbort, { once: true });

      // Initial snapshot push immediately on connect.
      void pushIfChanged();

      pollTimer = setInterval(() => {
        void pushIfChanged();
      }, POLL_INTERVAL_MS);

      heartbeatTimer = setInterval(() => {
        safeEnqueue(': heartbeat\n\n');
      }, HEARTBEAT_INTERVAL_MS);
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
