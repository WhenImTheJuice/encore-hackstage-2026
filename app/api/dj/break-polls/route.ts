import { z } from 'zod';
import { createBreakPoll } from '@/server/voting/break-polls';
import {
  enforceRateLimit,
  guarded,
  jsonOk,
  parseJsonBody,
  requireDashboard,
} from '@/server/voting/http';
import {
  BreakPollModeSchema,
  BreakPollViewSchema,
  BreakStageNameSchema,
  CreateBreakPollOptionInputSchema,
  CreateBreakPollRequestSchema,
  EnergyTemplateSchema,
} from '@/shared/contracts';
import { BREAK_POLL_OPTION_MAX, BREAK_POLL_OPTION_MIN } from '@/shared/taxonomy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Mirrors CreateBreakPollRequestSchema without forcing durationS=60 before playlist default applies. */
const CreateBreakPollRouteSchema = z
  .object({
    stageName: BreakStageNameSchema,
    question: z.string().trim().min(5).max(140),
    outgoingVibe: z.string().trim().min(2).max(120),
    incomingVibe: z.string().trim().min(2).max(120),
    durationS: z.number().int().min(15).max(5400).optional(),
    breakMinutes: z.number().int().min(5).max(90).optional().default(20),
    mode: BreakPollModeSchema.optional().default('single'),
    picksMax: z.number().int().min(1).max(6).optional(),
    energyTemplate: EnergyTemplateSchema.nullable().optional(),
    sponsorLabel: z.string().trim().min(2).max(100).nullable().optional().default(null),
    aiGeneratedRationale: z.boolean().optional().default(true),
    aiProvider: z.string().trim().min(1).max(40).optional().default('gemini'),
    options: z
      .array(CreateBreakPollOptionInputSchema)
      .min(BREAK_POLL_OPTION_MIN)
      .max(BREAK_POLL_OPTION_MAX),
  })
  .strict();

/** POST /api/dj/break-polls : creates an active Break Takeover poll (single or playlist, 2-12 options). */
export async function POST(req: Request): Promise<Response> {
  return guarded('dj.break-polls.create', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dj-break-create', 20, 60_000);
    if (limited) return limited;

    const parsed = await parseJsonBody(req, CreateBreakPollRouteSchema, { maxBytes: 48 * 1024 });
    if (!parsed.ok) return parsed.response;

    const mode = parsed.data.mode;
    const breakMinutes = parsed.data.breakMinutes;
    const durationS =
      parsed.data.durationS ??
      (mode === 'playlist' ? Math.min(5400, Math.max(15, breakMinutes * 60)) : 60);
    const picksMax = mode === 'single' ? 1 : (parsed.data.picksMax ?? 3);

    const normalized = CreateBreakPollRequestSchema.parse({
      ...parsed.data,
      mode,
      picksMax,
      breakMinutes,
      durationS,
    });

    const created = await createBreakPoll(normalized, gate.auth.actor);
    return jsonOk(BreakPollViewSchema.parse(created), { status: 201 });
  });
}
