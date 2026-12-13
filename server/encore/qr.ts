/**
 * Privacy-safe QR code management, anonymous scan tracking, and ticket deactivation.
 *
 * Privacy invariants (Art. 9.5 / GDPR):
 * - Zero IP addresses or User-Agents are stored or hashed in `qr_scans`.
 * - Unique device counting uses an anonymous first-party 1-year HttpOnly cookie (`hs_device`,
 *   random UUID v4) hashed via `HMAC-SHA256(HASH_SALT, hs_device)` -> 64-char hex `device_hash`.
 * - Plaintext ticket codes never touch PostgreSQL or `audit_log`.
 */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { query, withTransaction } from '@/server/db/client';
import { appendAuditLog, isUuid } from '@/server/db/queries';
import { HttpError } from '@/server/encore/http';
import { getEnv } from '@/server/env';
import { getCookie, isSecureDeployment } from '@/server/security/auth';
import { hashTicketCode, normalizeTicketCode } from '@/server/security/hash';
import {
  BREAK_STAGE_NAMES,
  QR_TARGETS,
  type BreakStageName,
  type QrTarget,
} from '@/shared/taxonomy';

export const DEVICE_COOKIE_NAME = 'hs_device';
export const DEVICE_COOKIE_TTL_SECONDS = 365 * 24 * 60 * 60;

const QR_CODE_SLUG_RE = /^[a-z0-9-]{3,32}$/;
const TICKET_PLAINTEXT_RE = /^[A-Z0-9_-]{4,64}$/;

interface DefaultQrSeed {
  code: string;
  label: string;
  target: QrTarget;
  stageName: BreakStageName | null;
}

export const DEFAULT_QR_CODES: readonly DefaultQrSeed[] = [
  { code: 'stand', label: 'Stand Encore', target: 'vote', stageName: null },
  { code: 'scena-principala', label: 'Scena Principală', target: 'break', stageName: 'Scena Principala' },
  { code: 'scena-apus', label: 'Scena Apus', target: 'break', stageName: 'Scena Apus' },
  { code: 'scena-noapte', label: 'Scena Noapte', target: 'break', stageName: 'Scena Noapte' },
  { code: 'bilete', label: 'Verificare Bilet', target: 'pass', stageName: null },
];

export interface QrCodeRow {
  id: string;
  code: string;
  label: string;
  target: QrTarget;
  stage_name: BreakStageName | null;
  active: boolean;
  created_at: Date;
}

export interface QrCodeMetricItem {
  id: string;
  code: string;
  label: string;
  target: QrTarget;
  stageName: BreakStageName | null;
  active: boolean;
  scans: number;
  unique: number;
  scansToday: number;
  uniqueToday: number;
  totalScans?: number;
  createdAt?: string;
}

export interface QrMetricsResult {
  scansToday: number;
  uniqueToday: number;
  totalScans: number;
  uniqueTotal: number;
  per5min: number[];
  byCode: QrCodeMetricItem[];
  activeTickets: number;
  stagePollVotes: number;
}

export function computeDeviceHash(deviceId: string, salt?: string): string {
  const effectiveSalt = salt ?? getEnv().HASH_SALT;
  return createHmac('sha256', effectiveSalt).update(deviceId, 'utf8').digest('hex');
}

function buildDeviceCookieHeader(deviceId: string, req: Request): string {
  const parts = [
    `${DEVICE_COOKIE_NAME}=${encodeURIComponent(deviceId)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${DEVICE_COOKIE_TTL_SECONDS}`,
  ];
  if (isSecureDeployment(req)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function getOrCreateDeviceIdentity(req: Request): {
  deviceHash: string;
  setCookieHeader: string | null;
} {
  const existing = getCookie(req, DEVICE_COOKIE_NAME);
  if (existing && isUuid(existing)) {
    return {
      deviceHash: computeDeviceHash(existing.toLowerCase()),
      setCookieHeader: null,
    };
  }
  const freshId = randomUUID();
  return {
    deviceHash: computeDeviceHash(freshId),
    setCookieHeader: buildDeviceCookieHeader(freshId, req),
  };
}

export async function ensureDefaultQrCodes(): Promise<void> {
  const codes = DEFAULT_QR_CODES.map((d) => d.code);
  const labels = DEFAULT_QR_CODES.map((d) => d.label);
  const targets = DEFAULT_QR_CODES.map((d) => d.target);
  const stages = DEFAULT_QR_CODES.map((d) => d.stageName);

  await query(
    `INSERT INTO qr_codes (code, label, target, stage_name)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[])
     ON CONFLICT (code) DO NOTHING`,
    [codes, labels, targets, stages],
  );
}

function isBreakStageName(value: string | null | undefined): value is BreakStageName {
  return typeof value === 'string' && (BREAK_STAGE_NAMES as readonly string[]).includes(value);
}

function isQrTarget(value: string | null | undefined): value is QrTarget {
  return typeof value === 'string' && (QR_TARGETS as readonly string[]).includes(value);
}

function buildQrTargetRedirectPath(
  row: Pick<QrCodeRow, 'target' | 'stage_name'>,
  searchParams: URLSearchParams,
): string {
  const claim = searchParams.get('claim')?.trim() || null;
  const queryStage = searchParams.get('stage')?.trim() || null;
  const effectiveStage: BreakStageName | null =
    row.stage_name ?? (isBreakStageName(queryStage) ? queryStage : null);

  if (row.target === 'vote') {
    if (!claim) return '/vote';
    const sp = new URLSearchParams({ claim });
    return `/vote?${sp.toString()}`;
  }

  if (row.target === 'pass') {
    const sp = new URLSearchParams();
    if (effectiveStage) sp.set('stage', effectiveStage);
    if (claim) sp.set('claim', claim);
    const qs = sp.toString();
    return qs ? `/pass?${qs}` : '/pass';
  }

  // 'break' and 'demo_claim' both land on /break with stage + optional claim token
  const sp = new URLSearchParams();
  sp.set('stage', effectiveStage ?? 'Scena Principala');
  if (claim) sp.set('claim', claim);
  return `/break?${sp.toString()}`;
}

export interface RecordQrScanResult {
  redirectPath: string;
  setCookieHeader: string | null;
  matched: boolean;
  qrId: string | null;
}

export async function recordQrScan(req: Request, rawCode: string): Promise<RecordQrScanResult> {
  const { deviceHash, setCookieHeader } = getOrCreateDeviceIdentity(req);
  const code = (rawCode ?? '').trim().toLowerCase();
  const reqUrl = new URL(req.url);

  if (!QR_CODE_SLUG_RE.test(code)) {
    return { redirectPath: '/vote', setCookieHeader, matched: false, qrId: null };
  }

  if (DEFAULT_QR_CODES.some((d) => d.code === code)) {
    await ensureDefaultQrCodes();
  }

  const found = await query<QrCodeRow>(
    `SELECT id, code, label, target, stage_name, active, created_at
       FROM qr_codes
      WHERE code = $1 AND active = true
      LIMIT 1`,
    [code],
  );

  const row = found.rows[0];
  if (!row) {
    return { redirectPath: '/vote', setCookieHeader, matched: false, qrId: null };
  }

  await query(
    `INSERT INTO qr_scans (qr_id, device_hash)
     VALUES ($1, $2)`,
    [row.id, deviceHash],
  );

  return {
    redirectPath: buildQrTargetRedirectPath(row, reqUrl.searchParams),
    setCookieHeader,
    matched: true,
    qrId: row.id,
  };
}

export function slugifyQrCode(label: string): string {
  const ascii = label
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[ăâ]/gi, 'a')
    .replace(/î/gi, 'i')
    .replace(/[șş]/gi, 's')
    .replace(/[țţ]/gi, 't')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 26)
    .replace(/-+$/g, '');

  if (ascii.length >= 3) return ascii;
  return `qr-${randomBytes(2).toString('hex')}`;
}

export async function getQrMetrics(): Promise<QrMetricsResult> {
  await ensureDefaultQrCodes();

  const [totalsRes, bucketsRes, byCodeRes, ticketsRes, stageVotesRes] = await Promise.all([
    query<{
      scans_today: number;
      unique_today: number;
      total_scans: number;
      unique_total: number;
    }>(
      `SELECT
         count(*) FILTER (WHERE scanned_at >= current_date)::int AS scans_today,
         count(DISTINCT device_hash) FILTER (WHERE scanned_at >= current_date)::int AS unique_today,
         count(*)::int AS total_scans,
         count(DISTINCT device_hash)::int AS unique_total
       FROM qr_scans`,
      [],
    ),
    query<{ bucket: number; n: number }>(
      `SELECT
         LEAST(11, GREATEST(0, 11 - FLOOR(EXTRACT(EPOCH FROM (now() - scanned_at)) / 300)::int)) AS bucket,
         count(*)::int AS n
       FROM qr_scans
       WHERE scanned_at >= now() - interval '60 minutes'
         AND scanned_at <= now() + interval '1 minute'
       GROUP BY 1`,
      [],
    ),
    query<{
      id: string;
      code: string;
      label: string;
      target: QrTarget;
      stage_name: BreakStageName | null;
      active: boolean;
      scans_today: number;
      unique_today: number;
      total_scans: number;
      created_at: Date;
    }>(
      `SELECT
         qc.id,
         qc.code,
         qc.label,
         qc.target,
         qc.stage_name,
         qc.active,
         count(qs.id) FILTER (WHERE qs.scanned_at >= current_date)::int AS scans_today,
         count(DISTINCT qs.device_hash) FILTER (WHERE qs.scanned_at >= current_date)::int AS unique_today,
         count(qs.id)::int AS total_scans,
         qc.created_at
       FROM qr_codes qc
       LEFT JOIN qr_scans qs ON qs.qr_id = qc.id
       GROUP BY qc.id
       ORDER BY scans_today DESC, total_scans DESC, qc.created_at ASC`,
      [],
    ),
    query<{ n: number }>('SELECT count(*)::int AS n FROM ticket_codes WHERE is_active = true', []),
    query<{ n: number }>('SELECT count(*)::int AS n FROM break_poll_votes', []),
  ]);

  const per5min = Array<number>(12).fill(0);
  for (const row of bucketsRes.rows) {
    const idx = Number(row.bucket);
    if (Number.isInteger(idx) && idx >= 0 && idx < 12) {
      per5min[idx] = Number(row.n ?? 0);
    }
  }

  const t = totalsRes.rows[0];
  return {
    scansToday: Number(t?.scans_today ?? 0),
    uniqueToday: Number(t?.unique_today ?? 0),
    totalScans: Number(t?.total_scans ?? 0),
    uniqueTotal: Number(t?.unique_total ?? 0),
    per5min,
    byCode: byCodeRes.rows.map((r) => ({
      id: r.id,
      code: r.code,
      label: r.label,
      target: r.target,
      stageName: r.stage_name,
      active: r.active,
      scans: Number(r.scans_today ?? 0),
      unique: Number(r.unique_today ?? 0),
      scansToday: Number(r.scans_today ?? 0),
      uniqueToday: Number(r.unique_today ?? 0),
      totalScans: Number(r.total_scans ?? 0),
      createdAt: r.created_at.toISOString(),
    })),
    activeTickets: Number(ticketsRes.rows[0]?.n ?? 0),
    stagePollVotes: Number(stageVotesRes.rows[0]?.n ?? 0),
  };
}

export async function listQrCodes(): Promise<{
  codes: QrCodeMetricItem[];
  activeTickets: number;
  scansToday: number;
  uniqueToday: number;
}> {
  const metrics = await getQrMetrics();
  return {
    codes: metrics.byCode,
    activeTickets: metrics.activeTickets,
    scansToday: metrics.scansToday,
    uniqueToday: metrics.uniqueToday,
  };
}

export async function createQrCode(
  input: {
    code?: string;
    label: string;
    target: QrTarget;
    stageName?: BreakStageName | null;
  },
  actor = 'label',
): Promise<QrCodeMetricItem> {
  const label = input.label.trim();
  if (label.length < 2 || label.length > 60) {
    throw new HttpError(400, 'Numele codului QR trebuie să aibă între 2 și 60 de caractere.');
  }
  if (!isQrTarget(input.target)) {
    throw new HttpError(400, 'Țintă QR invalidă.');
  }

  let stageName: BreakStageName | null = input.stageName ?? null;
  if (stageName !== null && !isBreakStageName(stageName)) {
    throw new HttpError(400, 'Scenă invalidă.');
  }
  if ((input.target === 'break' || input.target === 'demo_claim') && !stageName) {
    stageName = 'Scena Principala';
  }
  if (input.target === 'vote') {
    stageName = null;
  }

  await ensureDefaultQrCodes();

  let candidateCode: string;
  if (input.code !== undefined && input.code.trim() !== '') {
    candidateCode = input.code.trim().toLowerCase();
    if (!QR_CODE_SLUG_RE.test(candidateCode)) {
      throw new HttpError(400, 'Codul QR poate conține doar litere mici, cifre și cratimă (3-32 caractere).');
    }
    const existing = await query('SELECT 1 FROM qr_codes WHERE code = $1', [candidateCode]);
    if (existing.rows.length > 0) {
      throw new HttpError(409, 'Acest cod QR există deja.');
    }
  } else {
    const baseSlug = slugifyQrCode(label);
    candidateCode = baseSlug;
    for (let attempt = 2; attempt <= 20; attempt++) {
      const clash = await query('SELECT 1 FROM qr_codes WHERE code = $1', [candidateCode]);
      if (clash.rows.length === 0) break;
      const suffix = attempt <= 9 ? `-${attempt}` : `-${randomBytes(2).toString('hex')}`;
      candidateCode = `${baseSlug.slice(0, 32 - suffix.length)}${suffix}`;
    }
  }

  const created = await withTransaction(async (client) => {
    const ins = await client.query<QrCodeRow>(
      `INSERT INTO qr_codes (code, label, target, stage_name, active)
       VALUES ($1, $2, $3, $4, true)
       RETURNING id, code, label, target, stage_name, active, created_at`,
      [candidateCode, label, input.target, stageName],
    );
    const row = ins.rows[0];
    if (!row) throw new Error('qr_codes insert returned no row');

    await appendAuditLog(
      {
        actor,
        action: 'qr.create',
        targetType: 'qr_code',
        targetId: row.id,
        details: {
          code: row.code,
          label: row.label,
          target: row.target,
          stageName: row.stage_name,
        },
      },
      client,
    );
    return row;
  });

  return {
    id: created.id,
    code: created.code,
    label: created.label,
    target: created.target,
    stageName: created.stage_name,
    active: created.active,
    scans: 0,
    unique: 0,
    scansToday: 0,
    uniqueToday: 0,
    totalScans: 0,
    createdAt: created.created_at.toISOString(),
  };
}

export async function updateQrCode(
  id: string,
  patch: { active?: boolean; label?: string },
  actor = 'label',
): Promise<QrCodeMetricItem> {
  if (!isUuid(id)) {
    throw new HttpError(400, 'Identificator cod QR invalid.');
  }
  if (patch.active === undefined && patch.label === undefined) {
    throw new HttpError(400, 'Specifică cel puțin un câmp de actualizat.');
  }

  const nextLabel = patch.label !== undefined ? patch.label.trim() : undefined;
  if (nextLabel !== undefined && (nextLabel.length < 2 || nextLabel.length > 60)) {
    throw new HttpError(400, 'Numele codului QR trebuie să aibă între 2 și 60 de caractere.');
  }

  const updated = await withTransaction(async (client) => {
    const res = await client.query<QrCodeRow>(
      `UPDATE qr_codes
          SET active = COALESCE($2, active),
              label  = COALESCE($3, label)
        WHERE id = $1
        RETURNING id, code, label, target, stage_name, active, created_at`,
      [id, patch.active ?? null, nextLabel ?? null],
    );
    const row = res.rows[0];
    if (!row) {
      throw new HttpError(404, 'Codul QR nu a fost găsit.');
    }

    await appendAuditLog(
      {
        actor,
        action: 'qr.update',
        targetType: 'qr_code',
        targetId: row.id,
        details: {
          code: row.code,
          ...(patch.active !== undefined ? { active: row.active } : {}),
          ...(nextLabel !== undefined ? { label: row.label } : {}),
        },
      },
      client,
    );

    const counts = await client.query<{
      scans_today: number;
      unique_today: number;
      total_scans: number;
    }>(
      `SELECT
         count(*) FILTER (WHERE scanned_at >= current_date)::int AS scans_today,
         count(DISTINCT device_hash) FILTER (WHERE scanned_at >= current_date)::int AS unique_today,
         count(*)::int AS total_scans
       FROM qr_scans
       WHERE qr_id = $1`,
      [row.id],
    );

    const c = counts.rows[0];
    return {
      id: row.id,
      code: row.code,
      label: row.label,
      target: row.target,
      stageName: row.stage_name,
      active: row.active,
      scans: Number(c?.scans_today ?? 0),
      unique: Number(c?.unique_today ?? 0),
      scansToday: Number(c?.scans_today ?? 0),
      uniqueToday: Number(c?.unique_today ?? 0),
      totalScans: Number(c?.total_scans ?? 0),
      createdAt: row.created_at.toISOString(),
    };
  });

  return updated;
}

export async function deactivateTicketCode(
  plaintextCode: string,
  actor = 'label',
): Promise<{ deactivated: true; activeTickets: number }> {
  const normalized = normalizeTicketCode(plaintextCode ?? '');
  if (!TICKET_PLAINTEXT_RE.test(normalized)) {
    throw new HttpError(400, 'Cod de bilet invalid.');
  }

  const codeHash = hashTicketCode(normalized);

  return withTransaction(async (client) => {
    const res = await client.query<{ code_hash: string }>(
      `UPDATE ticket_codes
          SET is_active = false
        WHERE code_hash = $1
        RETURNING code_hash`,
      [codeHash],
    );
    if (res.rows.length === 0) {
      throw new HttpError(404, 'Codul de bilet nu a fost găsit.');
    }

    await appendAuditLog(
      {
        actor,
        action: 'ticket.deactivate',
        targetType: 'ticket_code',
        targetId: codeHash.slice(0, 16),
        details: {
          codeHashPrefix: codeHash.slice(0, 16),
        },
      },
      client,
    );

    const activeRes = await client.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM ticket_codes WHERE is_active = true',
      [],
    );

    return {
      deactivated: true,
      activeTickets: Number(activeRes.rows[0]?.n ?? 0),
    };
  });
}
