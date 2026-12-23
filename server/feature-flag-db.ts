import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DomainHttpError } from './approval-engine.ts';
import { appendChainedAuditEvent, appendUnifiedOutboxEvent } from './phase10-service.ts';
import type {
  CorporateFeatureCategory,
  CorporateFeatureFlag,
  CorporateFeatureKey,
  CorporateMember,
  FeatureFlagPresetId,
} from './types.ts';

export interface FeatureFlagMeta {
  featureKey: CorporateFeatureKey;
  menuKey: string;
  category: CorporateFeatureCategory;
  displayName: string;
  description: string;
  parentFeatureKey: CorporateFeatureKey | null;
  coreRequired: boolean;
}

export const FEATURE_FLAG_CATALOG: readonly FeatureFlagMeta[] = [
  {
    featureKey: 'MENU_ACCOUNTS_VAM',
    menuKey: 'accounts',
    category: 'MENU_MODULE',
    displayName: 'Accounts & Balances',
    description: 'Master physical corporate accounts, intraday ledger, and statement exports.',
    parentFeatureKey: null,
    coreRequired: false,
  },
  {
    featureKey: 'FEAT_VAM_HIERARCHY',
    menuKey: 'accounts',
    category: 'SUB_FEATURE',
    displayName: 'Virtual Accounts (VAM) & Receivables',
    description: 'Hierarchical virtual IBAN sub-ledgers and automated invoice reconciliation.',
    parentFeatureKey: 'MENU_ACCOUNTS_VAM',
    coreRequired: false,
  },
  {
    featureKey: 'MENU_PAYMENTS',
    menuKey: 'payments',
    category: 'MENU_MODULE',
    displayName: 'Payments & Transfers',
    description: 'Cross-border & domestic wire orchestration, quotes, and beneficiary allowlist.',
    parentFeatureKey: null,
    coreRequired: false,
  },
  {
    featureKey: 'FEAT_PAYROLL_BATCHES',
    menuKey: 'payments',
    category: 'SUB_FEATURE',
    displayName: 'Payroll & WPS Batches',
    description: 'Bulk CSV payroll execution, SIF export, and maker-checker salary validation.',
    parentFeatureKey: 'MENU_PAYMENTS',
    coreRequired: false,
  },
  {
    featureKey: 'FEAT_BILL_PAYMENTS',
    menuKey: 'payments',
    category: 'SUB_FEATURE',
    displayName: 'Regional Bill Hub (SADAD)',
    description: 'Utility, customs, and government subscriber bill settlement.',
    parentFeatureKey: 'MENU_PAYMENTS',
    coreRequired: false,
  },
  {
    featureKey: 'MENU_APPROVALS',
    menuKey: 'approvals',
    category: 'MENU_MODULE',
    displayName: 'Approval Inbox',
    description: 'Dual-control authorization inbox, quorum tracking, and SLA delegations.',
    parentFeatureKey: null,
    coreRequired: true,
  },
  {
    featureKey: 'MENU_LIQUIDITY_FX',
    menuKey: 'liquidity',
    category: 'MENU_MODULE',
    displayName: 'Liquidity & FX',
    description: 'Automated ZBA/threshold sweeping rules and intercompany sweeps.',
    parentFeatureKey: null,
    coreRequired: false,
  },
  {
    featureKey: 'FEAT_NOTIONAL_POOLING_FX',
    menuKey: 'liquidity',
    category: 'SUB_FEATURE',
    displayName: 'Notional Pooling & FX Desk',
    description: 'Multi-currency notional pooling interest offset simulation and FX spot/forward deals.',
    parentFeatureKey: 'MENU_LIQUIDITY_FX',
    coreRequired: false,
  },
  {
    featureKey: 'MENU_TRADE_FINANCE',
    menuKey: 'trade',
    category: 'MENU_MODULE',
    displayName: 'Trade Finance (LC & BG)',
    description: 'Documentary Letters of Credit, Bank Guarantees, trade vault, and UCP 600 checks.',
    parentFeatureKey: null,
    coreRequired: false,
  },
  {
    featureKey: 'MENU_AI_STUDIO',
    menuKey: 'ai',
    category: 'MENU_MODULE',
    displayName: 'AI Treasury Studio',
    description: 'Gemini invoice parser, sanctions/fraud risk scoring, and liquidity forecasting.',
    parentFeatureKey: null,
    coreRequired: false,
  },
  {
    featureKey: 'FEAT_AI_COPILOT_DRAWER',
    menuKey: 'ai',
    category: 'SUB_FEATURE',
    displayName: 'Treasury Copilot Side Drawer',
    description: 'Persistent streaming AI assistant button in the global workspace header.',
    parentFeatureKey: 'MENU_AI_STUDIO',
    coreRequired: false,
  },
  {
    featureKey: 'MENU_OPS_AUDIT_REPORTS',
    menuKey: 'ops',
    category: 'MENU_MODULE',
    displayName: 'Reports, Audit & Alerts',
    description: 'Hash-chained audit ledger, consolidated cash reports, and real-time alert rules.',
    parentFeatureKey: null,
    coreRequired: false,
  },
  {
    featureKey: 'FEAT_CBA_ISO20022',
    menuKey: 'ops',
    category: 'SUB_FEATURE',
    displayName: 'Core Banking Adapter & Outbox Replay',
    description: 'ISO 20022 pacs.008/pain.001 XML dispatch, reconciliation, and DLQ replay tools.',
    parentFeatureKey: 'MENU_OPS_AUDIT_REPORTS',
    coreRequired: false,
  },
  {
    featureKey: 'MENU_IDENTITY_MFA',
    menuKey: 'identity',
    category: 'MENU_MODULE',
    displayName: 'Identity & MFA Security',
    description: 'OIDC/PKCE diagnostics, TOTP enrollment, passkeys, and active session controls.',
    parentFeatureKey: null,
    coreRequired: false,
  },
  {
    featureKey: 'MENU_ARCHITECTURE_SPECS',
    menuKey: 'specs',
    category: 'MENU_MODULE',
    displayName: 'Architecture Docs',
    description: 'Technical Java 25 & Spring Boot microservices architecture blueprint library.',
    parentFeatureKey: null,
    coreRequired: false,
  },
] as const;

const FEATURE_META_MAP = new Map<CorporateFeatureKey, FeatureFlagMeta>(
  FEATURE_FLAG_CATALOG.map((item) => [item.featureKey, item]),
);

const DEFAULT_DISABLED_BY_CORP: Record<string, ReadonlySet<CorporateFeatureKey>> = {
  // Enterprise Gulf conglomerate has full capabilities enabled out of the box
  'corp-gulf': new Set<CorporateFeatureKey>(),
  // Lean APAC operating corporate disables Trade Finance, Regional Billers, and Architecture Docs by default
  'corp-asia': new Set<CorporateFeatureKey>([
    'MENU_TRADE_FINANCE',
    'FEAT_BILL_PAYMENTS',
    'MENU_ARCHITECTURE_SPECS',
  ]),
};

export const FEATURE_PRESETS: Record<
  FeatureFlagPresetId,
  { label: string; description: string; disabled: ReadonlySet<CorporateFeatureKey> }
> = {
  FULL_ENTERPRISE: {
    label: 'Full Institutional Suite',
    description: 'Enables every banking, liquidity, trade finance, AI, and operations module.',
    disabled: new Set<CorporateFeatureKey>(),
  },
  CORE_CASH_PAYMENTS: {
    label: 'Core Cash & Payments',
    description: 'Accounts, VAM, Payments, Payroll, and Reports; hides Trade Finance, AI & Specs.',
    disabled: new Set<CorporateFeatureKey>([
      'MENU_TRADE_FINANCE',
      'FEAT_BILL_PAYMENTS',
      'FEAT_NOTIONAL_POOLING_FX',
      'MENU_AI_STUDIO',
      'FEAT_AI_COPILOT_DRAWER',
      'MENU_ARCHITECTURE_SPECS',
    ]),
  },
  LEAN_SME_TREASURY: {
    label: 'Lean Operating Treasury',
    description: 'Essential Accounts, Payments & Approvals only; hides Trade, Liquidity, AI & Docs.',
    disabled: new Set<CorporateFeatureKey>([
      'FEAT_VAM_HIERARCHY',
      'FEAT_PAYROLL_BATCHES',
      'FEAT_BILL_PAYMENTS',
      'MENU_LIQUIDITY_FX',
      'FEAT_NOTIONAL_POOLING_FX',
      'MENU_TRADE_FINANCE',
      'MENU_AI_STUDIO',
      'FEAT_AI_COPILOT_DRAWER',
      'FEAT_CBA_ISO20022',
      'MENU_ARCHITECTURE_SPECS',
    ]),
  },
};

function openFeatureDatabase(): DatabaseSync {
  let db: DatabaseSync;
  try {
    if (process.env.NODE_TEST_CONTEXT || process.env.CIB_FEATURE_DB_PATH === ':memory:') {
      db = new DatabaseSync(':memory:');
    } else {
      const dbPath = process.env.CIB_FEATURE_DB_PATH || path.resolve(process.cwd(), 'data', 'cib-platform.db');
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      db = new DatabaseSync(dbPath);
    }
  } catch {
    db = new DatabaseSync(':memory:');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS corporate_feature_flags (
      corporate_id TEXT NOT NULL,
      feature_key TEXT NOT NULL,
      menu_key TEXT NOT NULL,
      category TEXT NOT NULL,
      display_name TEXT NOT NULL,
      description TEXT NOT NULL,
      parent_feature_key TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      core_required INTEGER NOT NULL DEFAULT 0,
      updated_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (corporate_id, feature_key)
    );
  `);
  return db;
}

const db = openFeatureDatabase();

const selectCorporateFlagsStmt = db.prepare(`
  SELECT
    corporate_id,
    feature_key,
    menu_key,
    category,
    display_name,
    description,
    parent_feature_key,
    enabled,
    core_required,
    updated_by,
    updated_at
  FROM corporate_feature_flags
  WHERE corporate_id = ?
`);

const selectSingleFlagStmt = db.prepare(`
  SELECT enabled
  FROM corporate_feature_flags
  WHERE corporate_id = ? AND feature_key = ?
`);

const insertFlagStmt = db.prepare(`
  INSERT OR IGNORE INTO corporate_feature_flags (
    corporate_id,
    feature_key,
    menu_key,
    category,
    display_name,
    description,
    parent_feature_key,
    enabled,
    core_required,
    updated_by,
    created_at,
    updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const upsertFlagStmt = db.prepare(`
  INSERT INTO corporate_feature_flags (
    corporate_id,
    feature_key,
    menu_key,
    category,
    display_name,
    description,
    parent_feature_key,
    enabled,
    core_required,
    updated_by,
    created_at,
    updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (corporate_id, feature_key) DO UPDATE SET
    enabled = excluded.enabled,
    updated_by = excluded.updated_by,
    updated_at = excluded.updated_at
`);

function ensureCorporateSeeded(corporateId: string): void {
  const existingRows = selectCorporateFlagsStmt.all(corporateId) as Array<Record<string, unknown>>;
  if (existingRows.length >= FEATURE_FLAG_CATALOG.length) {
    return;
  }
  const now = new Date().toISOString();
  const disabledSet = DEFAULT_DISABLED_BY_CORP[corporateId] ?? new Set<CorporateFeatureKey>();
  for (const item of FEATURE_FLAG_CATALOG) {
    const enabled = item.coreRequired ? true : !disabledSet.has(item.featureKey);
    insertFlagStmt.run(
      corporateId,
      item.featureKey,
      item.menuKey,
      item.category,
      item.displayName,
      item.description,
      item.parentFeatureKey,
      enabled ? 1 : 0,
      item.coreRequired ? 1 : 0,
      'system-seed',
      now,
      now,
    );
  }
}

function mapRowsToFlags(corporateId: string, rows: Array<Record<string, unknown>>): CorporateFeatureFlag[] {
  const byKey = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    byKey.set(String(row.feature_key), row);
  }
  return FEATURE_FLAG_CATALOG.map((meta) => {
    const row = byKey.get(meta.featureKey);
    return {
      corporateId,
      featureKey: meta.featureKey,
      menuKey: meta.menuKey,
      category: meta.category,
      displayName: meta.displayName,
      description: meta.description,
      parentFeatureKey: meta.parentFeatureKey,
      enabled: meta.coreRequired ? true : Boolean(row ? Number(row.enabled) === 1 : true),
      coreRequired: meta.coreRequired,
      updatedBy: row?.updated_by ? String(row.updated_by) : 'system-seed',
      updatedAt: row?.updated_at ? String(row.updated_at) : new Date().toISOString(),
    };
  });
}

export function getCorporateFeatureFlags(corporateId: string): CorporateFeatureFlag[] {
  ensureCorporateSeeded(corporateId);
  const rows = selectCorporateFlagsStmt.all(corporateId) as Array<Record<string, unknown>>;
  return mapRowsToFlags(corporateId, rows);
}

export function isCorporateFeatureEnabled(
  corporateId: string,
  featureKey: CorporateFeatureKey,
): boolean {
  const meta = FEATURE_META_MAP.get(featureKey);
  if (!meta) return false;
  if (meta.coreRequired) return true;

  ensureCorporateSeeded(corporateId);

  if (meta.parentFeatureKey) {
    const parentRow = selectSingleFlagStmt.get(corporateId, meta.parentFeatureKey) as
      | { enabled?: number }
      | undefined;
    if (parentRow && Number(parentRow.enabled) !== 1) {
      return false;
    }
  }

  const row = selectSingleFlagStmt.get(corporateId, featureKey) as
    | { enabled?: number }
    | undefined;
  return row ? Number(row.enabled) === 1 : true;
}

export function assertCorporateFeatureEnabled(
  corporateId: string,
  featureKey: CorporateFeatureKey,
): void {
  if (!isCorporateFeatureEnabled(corporateId, featureKey)) {
    const meta = FEATURE_META_MAP.get(featureKey);
    throw new DomainHttpError(
      403,
      `Module "${meta?.displayName ?? featureKey}" is disabled in corporate database configuration.`,
    );
  }
}

export function updateCorporateFeatureFlag(params: {
  corporateId: string;
  actor: CorporateMember;
  featureKey: string;
  enabled: boolean;
  correlationId: string;
}): CorporateFeatureFlag[] {
  if (params.actor.role !== 'CORP_ADMIN' && params.actor.role !== 'TREASURER') {
    throw new DomainHttpError(
      403,
      'Corporate Admin or Treasurer role required to update corporate module flags',
    );
  }

  const meta = FEATURE_META_MAP.get(params.featureKey as CorporateFeatureKey);
  if (!meta) {
    throw new DomainHttpError(400, `Unknown feature flag key "${params.featureKey}"`);
  }
  if (meta.coreRequired && !params.enabled) {
    throw new DomainHttpError(
      409,
      `Core governance module "${meta.displayName}" cannot be disabled to prevent lockout`,
    );
  }

  ensureCorporateSeeded(params.corporateId);
  const now = new Date().toISOString();

  upsertFlagStmt.run(
    params.corporateId,
    meta.featureKey,
    meta.menuKey,
    meta.category,
    meta.displayName,
    meta.description,
    meta.parentFeatureKey,
    params.enabled ? 1 : 0,
    meta.coreRequired ? 1 : 0,
    params.actor.name,
    now,
    now,
  );

  appendChainedAuditEvent({
    corporateId: params.corporateId,
    actorId: params.actor.id,
    actorName: params.actor.name,
    action: 'CORPORATE_FEATURE_FLAG_UPDATED',
    resourceType: 'FEATURE_FLAG',
    resourceId: `${params.corporateId}:${meta.featureKey}`,
    correlationId: params.correlationId,
    afterPayload: {
      featureKey: meta.featureKey,
      menuKey: meta.menuKey,
      enabled: params.enabled,
    },
    summary: `${params.enabled ? 'Enabled' : 'Disabled'} module "${meta.displayName}" (${meta.featureKey}) in corporate database configuration`,
  });

  appendUnifiedOutboxEvent({
    corporateId: params.corporateId,
    aggregateType: 'CORPORATE_FEATURE_FLAG',
    aggregateId: `${params.corporateId}:${meta.featureKey}`,
    eventType: 'CorporateFeatureUpdated',
    payload: {
      featureKey: meta.featureKey,
      menuKey: meta.menuKey,
      enabled: params.enabled,
      updatedBy: params.actor.id,
    },
    correlationId: params.correlationId,
  });

  return getCorporateFeatureFlags(params.corporateId);
}

export function applyCorporateFeaturePreset(params: {
  corporateId: string;
  actor: CorporateMember;
  presetId: string;
  correlationId: string;
}): CorporateFeatureFlag[] {
  if (params.actor.role !== 'CORP_ADMIN' && params.actor.role !== 'TREASURER') {
    throw new DomainHttpError(
      403,
      'Corporate Admin or Treasurer role required to apply module presets',
    );
  }

  if (
    params.presetId !== 'FULL_ENTERPRISE' &&
    params.presetId !== 'CORE_CASH_PAYMENTS' &&
    params.presetId !== 'LEAN_SME_TREASURY'
  ) {
    throw new DomainHttpError(400, 'Unknown corporate module preset');
  }

  const preset = FEATURE_PRESETS[params.presetId];
  ensureCorporateSeeded(params.corporateId);
  const now = new Date().toISOString();

  db.exec('BEGIN');
  try {
    for (const meta of FEATURE_FLAG_CATALOG) {
      const enabled = meta.coreRequired ? true : !preset.disabled.has(meta.featureKey);
      upsertFlagStmt.run(
        params.corporateId,
        meta.featureKey,
        meta.menuKey,
        meta.category,
        meta.displayName,
        meta.description,
        meta.parentFeatureKey,
        enabled ? 1 : 0,
        meta.coreRequired ? 1 : 0,
        params.actor.name,
        now,
        now,
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  appendChainedAuditEvent({
    corporateId: params.corporateId,
    actorId: params.actor.id,
    actorName: params.actor.name,
    action: 'CORPORATE_FEATURE_PRESET_APPLIED',
    resourceType: 'FEATURE_FLAG_PRESET',
    resourceId: `${params.corporateId}:${params.presetId}`,
    correlationId: params.correlationId,
    afterPayload: {
      presetId: params.presetId,
      disabledKeys: Array.from(preset.disabled),
    },
    summary: `Applied "${preset.label}" module entitlement profile (${FEATURE_FLAG_CATALOG.length - preset.disabled.size} enabled)`,
  });

  appendUnifiedOutboxEvent({
    corporateId: params.corporateId,
    aggregateType: 'CORPORATE_FEATURE_FLAG',
    aggregateId: `${params.corporateId}:${crypto.randomUUID().slice(0, 6)}`,
    eventType: 'CorporateFeatureUpdated',
    payload: {
      presetId: params.presetId,
      disabledKeys: Array.from(preset.disabled),
      updatedBy: params.actor.id,
    },
    correlationId: params.correlationId,
  });

  return getCorporateFeatureFlags(params.corporateId);
}
