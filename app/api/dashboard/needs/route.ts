import { z } from 'zod';
import { body, handle } from '@/server/encore/http';
import { listCatalogNeeds, upsertCatalogNeed } from '@/server/encore/roster';
import { enforceRateLimit, jsonOk, requireDashboard } from '@/server/voting/http';
import { CatalogNeedUpsertRequestSchema } from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const BatchCatalogNeedsSchema = z
  .object({
    needs: z.array(CatalogNeedUpsertRequestSchema).min(1).max(30),
  })
  .strict();

const UpsertCatalogNeedsPayloadSchema = z.union([
  CatalogNeedUpsertRequestSchema,
  BatchCatalogNeedsSchema,
]);

/** GET /api/dashboard/needs : returns server-persisted Label catalog needs. */
export async function GET(req: Request): Promise<Response> {
  return handle('dashboard.needs.get', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dashboard-needs:get', 120, 60_000);
    if (limited) return limited;

    const needs = await listCatalogNeeds();
    return jsonOk({ needs });
  });
}

/** PUT /api/dashboard/needs : creates or updates one or more catalog needs. */
export async function PUT(req: Request): Promise<Response> {
  return handle('dashboard.needs.put', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dashboard-needs:put', 60, 60_000);
    if (limited) return limited;

    const payload = await body(req, UpsertCatalogNeedsPayloadSchema);

    if ('needs' in payload) {
      for (let i = 0; i < payload.needs.length; i++) {
        const item = payload.needs[i]!;
        await upsertCatalogNeed(
          { ...item, sortOrder: item.sortOrder ?? i },
          gate.auth.actor,
        );
      }
      return jsonOk({ ok: true, needs: await listCatalogNeeds() });
    }

    const need = await upsertCatalogNeed(payload, gate.auth.actor);
    return jsonOk({ ok: true, need, needs: await listCatalogNeeds() });
  });
}

export const POST = PUT;
