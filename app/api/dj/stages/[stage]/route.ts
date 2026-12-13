import { getStageSettings, updateStageSettings } from '@/server/voting/break-polls';
import {
  enforceRateLimit,
  guarded,
  jsonError,
  jsonOk,
  parseJsonBody,
  requireDashboard,
} from '@/server/voting/http';
import {
  BreakStageNameSchema,
  StageSettingsPatchRequestSchema,
  StageSettingsViewSchema,
} from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function parseStageParam(rawStage: string) {
  let decoded = rawStage;
  try {
    decoded = decodeURIComponent(rawStage);
  } catch {
    decoded = rawStage;
  }
  return BreakStageNameSchema.safeParse(decoded.trim());
}

/** GET /api/dj/stages/[stage] : reads persisted stage_settings for a stage. */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ stage: string }> },
): Promise<Response> {
  return guarded('dj.stages.get', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dj-stage-settings', 120, 60_000);
    if (limited) return limited;

    const { stage } = await ctx.params;
    const stageParsed = parseStageParam(stage);
    if (!stageParsed.success) {
      return jsonError(400, 'validation_failed', 'Scenă invalidă.');
    }

    const settings = await getStageSettings(stageParsed.data);
    return jsonOk(StageSettingsViewSchema.parse(settings));
  });
}

/** PATCH /api/dj/stages/[stage] : upserts backupTrackId, sponsorLabel, sponsorOn, screenMode. */
export async function PATCH(
  req: Request,
  ctx: { params: Promise<{ stage: string }> },
): Promise<Response> {
  return guarded('dj.stages.patch', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dj-stage-settings', 60, 60_000);
    if (limited) return limited;

    const { stage } = await ctx.params;
    const stageParsed = parseStageParam(stage);
    if (!stageParsed.success) {
      return jsonError(400, 'validation_failed', 'Scenă invalidă.');
    }

    const parsed = await parseJsonBody(req, StageSettingsPatchRequestSchema, { maxBytes: 8 * 1024 });
    if (!parsed.ok) return parsed.response;

    const updated = await updateStageSettings(stageParsed.data, parsed.data, gate.auth.actor);
    return jsonOk(StageSettingsViewSchema.parse(updated));
  });
}
