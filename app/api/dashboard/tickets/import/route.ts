import { withTransaction } from '@/server/db/client';
import { appendAuditLog } from '@/server/db/queries';
import { analyzeTicketCodesCsv } from '@/server/csv/codecs';
import { hashTicketCode } from '@/server/security/hash';
import { TicketsImportRequestSchema, TicketsImportResponseSchema } from '@/shared/contracts';
import {
  enforceRateLimit,
  guarded,
  jsonError,
  jsonOk,
  parseJsonBody,
  requireDashboard,
} from '@/server/voting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 2_200_000;

/**
 * POST /api/dashboard/tickets/import : JSON `{ csvText }` (or a raw text/csv body).
 * Only salted hashes are stored; raw codes never touch the DB, logs or audit details.
 */
export async function POST(req: Request): Promise<Response> {
  return guarded('dashboard.tickets.import', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dashboard-tickets-import', 20, 60_000);
    if (limited) return limited;

    let csvText: string;
    if ((req.headers.get('content-type') ?? '').toLowerCase().includes('text/csv')) {
      const declared = Number(req.headers.get('content-length') ?? '0');
      if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
        return jsonError(413, 'payload_too_large', 'Fișierul CSV este prea mare.');
      }
      const text = await req.text();
      if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) {
        return jsonError(413, 'payload_too_large', 'Fișierul CSV este prea mare.');
      }
      const checked = TicketsImportRequestSchema.safeParse({ csvText: text });
      if (!checked.success) return jsonError(400, 'validation_failed', 'CSV invalid sau gol.');
      csvText = checked.data.csvText;
    } else {
      const parsed = await parseJsonBody(req, TicketsImportRequestSchema, { maxBytes: MAX_BODY_BYTES });
      if (!parsed.ok) return parsed.response;
      csvText = parsed.data.csvText;
    }

    const analysis = analyzeTicketCodesCsv(csvText);
    const hashes = [...new Set(analysis.codes.map((c) => hashTicketCode(c)))];

    const imported = await withTransaction(async (client) => {
      let inserted = 0;
      if (hashes.length > 0) {
        const res = await client.query(
          `INSERT INTO ticket_codes (code_hash)
           SELECT unnest($1::text[])
           ON CONFLICT (code_hash) DO NOTHING`,
          [hashes],
        );
        inserted = res.rowCount ?? 0;
      }
      await appendAuditLog(
        {
          actor: gate.auth.actor,
          action: 'import_tickets',
          targetType: 'ticket_codes',
          targetId: 'batch',
          details: {
            received: analysis.received,
            valid: hashes.length,
            imported: inserted,
            invalid: analysis.invalid,
            truncated: analysis.truncated,
          },
        },
        client,
      );
      return inserted;
    });

    return jsonOk(
      TicketsImportResponseSchema.parse({
        received: analysis.received,
        imported,
        duplicates: analysis.duplicatesInFile + (hashes.length - imported),
        invalid: analysis.invalid,
      }),
    );
  });
}
