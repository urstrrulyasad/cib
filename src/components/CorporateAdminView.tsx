import { useCallback, useEffect, useState } from 'react';
import { ApiHttpError, apiErrorMessage } from '../lib/api-error';
import {
  applyCorporateFeaturePresetApi,
  createApprovalPolicy,
  createDepartment,
  createSubsidiaryEntity,
  fetchCorporateAdminOverview,
  fetchCorporateFeatures,
  issueStepUpChallenge,
  proposeAccountLinkMutation,
  proposeMemberMutation,
  proposeMemberOnboarding,
  updateCorporateFeatureFlagApi,
  updateDepartment,
  verifyStepUpChallenge,
} from '../lib/cib-api';
import type {
  AccountPermission,
  ApprovalPolicy,
  CorporateAdminOverview,
  CorporateFeatureFlag,
  CorporateFeatureKey,
  FeatureFlagPresetId,
  FeatureFlagPresetInfo,
  Role,
  WorkspacePayload,
} from '../lib/cib-types';
import { formatCompactUsd, formatDateTime, statusClass } from '../lib/format';

interface CorporateAdminViewProps {
  workspace: WorkspacePayload;
  onRefresh: () => Promise<void>;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

type AdminSection =
  | 'features'
  | 'entities'
  | 'users'
  | 'permissions'
  | 'policies'
  | 'governance';

const ALL_PERMISSIONS: AccountPermission[] = [
  'VIEW_BALANCE',
  'INITIATE_PAYMENT',
  'APPROVE_PAYMENT',
  'MANAGE_VAM',
  'INITIATE_SWEEP',
];

export function CorporateAdminView({
  workspace,
  onRefresh,
  onNotify,
}: CorporateAdminViewProps) {
  const { corporate, corpMembers, approvalPolicies, auditEvents, accounts, virtualAccounts, actor } =
    workspace;

  const [section, setSection] = useState<AdminSection>('features');
  const [adminOverview, setAdminOverview] = useState<CorporateAdminOverview | null>(null);
  const [featureFlags, setFeatureFlags] = useState<CorporateFeatureFlag[]>(
    workspace.featureFlags ?? [],
  );
  const [featurePresets, setFeaturePresets] = useState<FeatureFlagPresetInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [togglingKey, setTogglingKey] = useState<CorporateFeatureKey | null>(null);
  const [applyingPreset, setApplyingPreset] = useState<FeatureFlagPresetId | null>(null);

  // Subsidiary creation form
  const [subCode, setSubCode] = useState('');
  const [subName, setSubName] = useState('');
  const [subCountry, setSubCountry] = useState('SA');
  const [subCurrency, setSubCurrency] = useState('SAR');
  const [subCif, setSubCif] = useState('');

  // Department creation & reparent form
  const [deptCode, setDeptCode] = useState('');
  const [deptName, setDeptName] = useState('');
  const [deptCostCenter, setDeptCostCenter] = useState('');
  const [deptParentId, setDeptParentId] = useState('');

  // Dual-control member onboarding form
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberEmail, setNewMemberEmail] = useState('');
  const [newMemberTitle, setNewMemberTitle] = useState('');
  const [newMemberRole, setNewMemberRole] = useState<Role>('CHECKER');
  const [newMemberDeptId, setNewMemberDeptId] = useState('');
  const [newMemberLimit, setNewMemberLimit] = useState('75000');

  // Dual-control member limit/role mutation form
  const [editMemberId, setEditMemberId] = useState(corpMembers[0]?.id ?? '');
  const [editRole, setEditRole] = useState<Role>(corpMembers[0]?.role ?? 'CHECKER');
  const [editLimit, setEditLimit] = useState(String(corpMembers[0]?.approvalLimitUsd ?? 100000));
  const [editStatus, setEditStatus] = useState<'ACTIVE' | 'SUSPENDED'>('ACTIVE');

  // Dual-control granular account_links form
  const [linkMemberId, setLinkMemberId] = useState(corpMembers[0]?.id ?? '');
  const [linkAccountId, setLinkAccountId] = useState(accounts[0]?.id ?? '');
  const [linkPerms, setLinkPerms] = useState<AccountPermission[]>([
    'VIEW_BALANCE',
    'INITIATE_PAYMENT',
  ]);
  const [linkStatus, setLinkStatus] = useState<'ACTIVE' | 'REVOKED'>('ACTIVE');

  // Approval Matrix Configuration
  const [policyName, setPolicyName] = useState('');
  const [domain, setDomain] = useState<ApprovalPolicy['domain']>('PAYMENT');
  const [actionType, setActionType] = useState('');
  const [policyCurrency, setPolicyCurrency] = useState('');
  const [policySourceAccountId, setPolicySourceAccountId] = useState('');
  const [minAmountUsd, setMinAmountUsd] = useState('50000');
  const [maxAmountUsd, setMaxAmountUsd] = useState('250000');
  const [twoStage, setTwoStage] = useState(true);
  const [stage1Quorum, setStage1Quorum] = useState('1');
  const [slaMinutes, setSlaMinutes] = useState('1440');
  const [creating, setCreating] = useState(false);
  const [stepUpChallengeId, setStepUpChallengeId] = useState<string | null>(null);
  const [stepUpTotp, setStepUpTotp] = useState('');

  const canManageFlags = actor.role === 'CORP_ADMIN' || actor.role === 'TREASURER';

  const loadAdminOverview = useCallback(async () => {
    try {
      const [ov, featRes] = await Promise.all([
        fetchCorporateAdminOverview(corporate.id, actor.id),
        fetchCorporateFeatures(corporate.id, actor.id),
      ]);
      setAdminOverview(ov);
      setFeatureFlags(featRes.featureFlags);
      setFeaturePresets(featRes.presets);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not load corporate governance overview.'));
    }
  }, [actor.id, corporate.id, onNotify]);

  useEffect(() => {
    setEditMemberId(corpMembers[0]?.id ?? '');
    setEditRole(corpMembers[0]?.role ?? 'CHECKER');
    setEditLimit(String(corpMembers[0]?.approvalLimitUsd ?? 100000));
    setLinkMemberId(corpMembers[0]?.id ?? '');
    setLinkAccountId(accounts[0]?.id ?? '');
  }, [corporate.id, corpMembers, accounts]);

  useEffect(() => {
    if (workspace.featureFlags) {
      setFeatureFlags(workspace.featureFlags);
    }
  }, [workspace.featureFlags]);

  useEffect(() => {
    void loadAdminOverview();
  }, [loadAdminOverview, workspace.corporate.id, workspace.actor.id]);

  async function handleToggleFeatureFlag(flag: CorporateFeatureFlag) {
    if (!canManageFlags || flag.coreRequired) return;
    setTogglingKey(flag.featureKey);
    try {
      const res = await updateCorporateFeatureFlagApi(
        corporate.id,
        actor.id,
        flag.featureKey,
        !flag.enabled,
      );
      setFeatureFlags(res.featureFlags);
      await onRefresh();
      onNotify(
        'success',
        `${flag.displayName} ${!flag.enabled ? 'enabled' : 'disabled'} for ${corporate.name}. Navigation and API policies updated.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Failed to update corporate feature flag.'));
    } finally {
      setTogglingKey(null);
    }
  }

  async function handleApplyPreset(preset: FeatureFlagPresetInfo) {
    if (!canManageFlags) return;
    setApplyingPreset(preset.id);
    try {
      const res = await applyCorporateFeaturePresetApi(corporate.id, actor.id, preset.id);
      setFeatureFlags(res.featureFlags);
      await onRefresh();
      onNotify('success', `Applied "${preset.label}" module profile to ${corporate.name}.`);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Failed to apply corporate profile preset.'));
    } finally {
      setApplyingPreset(null);
    }
  }

  async function handleCreateSubsidiary(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const created = await createSubsidiaryEntity(corporate.id, actor.id, {
        code: subCode,
        name: subName,
        country: subCountry,
        baseCurrency: subCurrency,
        cifReference: subCif,
      });
      setSubCode('');
      setSubName('');
      setSubCif('');
      await Promise.all([loadAdminOverview(), onRefresh()]);
      onNotify('success', `Subsidiary "${created.name}" (${created.code}) registered.`);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not register subsidiary entity.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateDepartment(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const dept = await createDepartment(corporate.id, actor.id, {
        parentDepartmentId: deptParentId || null,
        code: deptCode,
        name: deptName,
        costCenter: deptCostCenter,
      });
      setDeptCode('');
      setDeptName('');
      setDeptCostCenter('');
      await Promise.all([loadAdminOverview(), onRefresh()]);
      onNotify('success', `Department "${dept.name}" (${dept.costCenter}) added.`);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not create department.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleReparentDepartment(departmentId: string, parentDepartmentId: string) {
    setBusy(true);
    try {
      await updateDepartment(corporate.id, actor.id, departmentId, {
        parentDepartmentId: parentDepartmentId || null,
      });
      await Promise.all([loadAdminOverview(), onRefresh()]);
      onNotify('success', 'Department hierarchy updated.');
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Department reparent rejected.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleDepartmentStatus(
    departmentId: string,
    currentStatus: 'ACTIVE' | 'INACTIVE',
  ) {
    setBusy(true);
    try {
      const next = currentStatus === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
      await updateDepartment(corporate.id, actor.id, departmentId, { status: next });
      await Promise.all([loadAdminOverview(), onRefresh()]);
      onNotify('success', `Department marked ${next}.`);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Department status update blocked.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleOnboardMember(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await proposeMemberOnboarding(corporate.id, actor.id, {
        name: newMemberName,
        email: newMemberEmail,
        title: newMemberTitle,
        role: newMemberRole,
        departmentId: newMemberDeptId || null,
        approvalLimitUsd: Number(newMemberLimit) || 0,
      });
      setNewMemberName('');
      setNewMemberEmail('');
      setNewMemberTitle('');
      await Promise.all([loadAdminOverview(), onRefresh()]);
      onNotify(
        'success',
        `Member onboarding staged as PENDING_APPROVAL (${res.approval.id}). Checker sign-off required.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not stage member onboarding.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleProposeMemberUpdate(e: React.FormEvent) {
    e.preventDefault();
    if (!editMemberId) return;
    setBusy(true);
    try {
      const res = await proposeMemberMutation(corporate.id, actor.id, editMemberId, {
        role: editRole,
        approvalLimitUsd: Number(editLimit) || 0,
        status: editStatus,
      });
      await Promise.all([loadAdminOverview(), onRefresh()]);
      onNotify(
        'success',
        `Entitlement change staged as PENDING_APPROVAL (${res.approval.id}); pending dual-control approval.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not stage member entitlement update.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleProposeAccountLink(e: React.FormEvent) {
    e.preventDefault();
    if (!linkMemberId || !linkAccountId) return;
    setBusy(true);
    try {
      const res = await proposeAccountLinkMutation(corporate.id, actor.id, {
        memberId: linkMemberId,
        accountId: linkAccountId,
        permissions: linkPerms,
        status: linkStatus,
      });
      await Promise.all([loadAdminOverview(), onRefresh()]);
      onNotify(
        'success',
        `Account link change staged as PENDING_APPROVAL (${res.approval.id}) in Approval Queue.`,
      );
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Could not stage account entitlement update.'));
    } finally {
      setBusy(false);
    }
  }

  function togglePerm(perm: AccountPermission) {
    setLinkPerms((prev) =>
      prev.includes(perm) ? prev.filter((p) => p !== perm) : [...prev, perm],
    );
  }

  async function submitPolicy(stepUpId?: string) {
    setCreating(true);
    try {
      const created = await createApprovalPolicy(
        corporate.id,
        actor.id,
        {
          name: policyName.trim(),
          domain,
          actionType: actionType.trim() || null,
          currency: policyCurrency.trim() || null,
          sourceAccountId: policySourceAccountId || null,
          minAmountUsd: Number(minAmountUsd) || 0,
          maxAmountUsd: maxAmountUsd.trim() === '' ? null : Number(maxAmountUsd),
          twoStage,
          stage1Quorum: Number(stage1Quorum) || 1,
          slaMinutes: Number(slaMinutes) || 1440,
        },
        stepUpId,
      );
      setStepUpChallengeId(null);
      setStepUpTotp('');
      await onRefresh();
      setPolicyName('');
      setActionType('');
      setPolicyCurrency('');
      setPolicySourceAccountId('');
      onNotify('success', `Approval policy "${created.name}" activated.`);
    } catch (err) {
      const msg = apiErrorMessage(err, 'Could not create approval policy.');
      if (err instanceof ApiHttpError && err.status === 403 && msg.includes('Step-up MFA')) {
        try {
          const ch = await issueStepUpChallenge(corporate.id, actor.id, 'APPROVAL_POLICY_EDIT');
          setStepUpChallengeId(ch.id);
          onNotify('error', 'Step-up MFA verification required to modify approval matrix rules.');
        } catch (chErr) {
          onNotify('error', apiErrorMessage(chErr, msg));
        }
      } else {
        onNotify('error', msg);
      }
    } finally {
      setCreating(false);
    }
  }

  async function handleCreatePolicy(e: React.FormEvent) {
    e.preventDefault();
    await submitPolicy();
  }

  async function handleConfirmStepUp(usePasskey: boolean) {
    if (!stepUpChallengeId) return;
    setCreating(true);
    try {
      await verifyStepUpChallenge(corporate.id, actor.id, {
        challengeId: stepUpChallengeId,
        totpCode: usePasskey ? undefined : stepUpTotp,
        usePasskey,
      });
      await submitPolicy(stepUpChallengeId);
    } catch (err) {
      onNotify('error', apiErrorMessage(err, 'Step-up MFA verification failed.'));
      setCreating(false);
    }
  }

  const allDepartments = adminOverview?.departments ?? [];
  const allMembers = adminOverview?.members ?? corpMembers;
  const allAccountChoices = [
    ...accounts.map((a) => ({ id: a.id, label: `${a.name} (${a.currency} · Physical)` })),
    ...virtualAccounts.map((v) => ({ id: v.id, label: `${v.name} (${v.currency} · Virtual)` })),
  ];

  const menuFlags = featureFlags.filter((f) => f.category === 'MENU_MODULE');
  const subFeatureFlags = featureFlags.filter((f) => f.category === 'SUB_FEATURE');
  const enabledMenuCount = menuFlags.filter((f) => f.enabled).length;
  const enabledSubCount = subFeatureFlags.filter((f) => f.enabled).length;

  return (
    <>
      {/* Sub-Navigation Control Strip */}
      <div className="surface" style={{ padding: '16px 20px' }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 14,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ minWidth: 0 }}>
            <h1 style={{ fontSize: 16, fontWeight: 700 }}>
              {corporate.name} — Corporate Administration &amp; Module Controls
            </h1>
            <p className="surface-sub">
              Snapshot v{adminOverview?.entitlementSnapshotVersion ?? 1} · {enabledMenuCount}/
              {menuFlags.length || 9} menus &amp; {enabledSubCount}/{subFeatureFlags.length || 6}{' '}
              sub-features enabled in SQLite DB
            </p>
          </div>
          <div className="segmented" role="tablist" aria-label="Corporate Administration Sections">
            {(
              [
                ['features', 'Modules & Feature Flags'],
                ['entities', 'Entities & Departments'],
                ['users', 'Users & Roles'],
                ['permissions', 'Account Permissions'],
                ['policies', 'Approval Matrix'],
                ['governance', 'Governance & Audit'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={section === key}
                className={section === key ? 'active' : ''}
                onClick={() => setSection(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Tab 1: DB-Backed Corporate Feature & Menu Flags */}
      {section === 'features' && (
        <>
          {!canManageFlags && (
            <div className="banner banner-info" role="status">
              <span>
                Read-only view for <strong>{actor.role}</strong>. Switch persona to{' '}
                <strong>CORP_ADMIN</strong> or <strong>TREASURER</strong> in the sidebar to enable
                or disable corporate menus and product rails.
              </span>
            </div>
          )}

          {/* Profile Presets */}
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Corporate Product Profile Presets</h2>
                <p className="surface-sub">
                  Apply a curated banking bundle for {corporate.name} or customize individual menu and
                  rail flags below
                </p>
              </div>
            </div>
            <div className="kpi-grid-3">
              {featurePresets.map((preset) => {
                const isExactMatch =
                  featureFlags.length > 0 &&
                  featureFlags.every((f) => {
                    if (f.coreRequired) return f.enabled;
                    return preset.disabledKeys.includes(f.featureKey) ? !f.enabled : f.enabled;
                  });
                return (
                  <div
                    key={preset.id}
                    style={{
                      padding: 16,
                      borderRadius: 8,
                      border: `1px solid ${isExactMatch ? 'var(--cobalt-primary)' : 'var(--border-hairline)'}`,
                      background: isExactMatch ? 'var(--cobalt-tint)' : 'var(--bg-surface)',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      gap: 12,
                    }}
                  >
                    <div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                        }}
                      >
                        <strong style={{ fontSize: 14 }}>{preset.label}</strong>
                        {isExactMatch && (
                          <span className="status-text status-nominal">Active Profile</span>
                        )}
                      </div>
                      <p
                        style={{
                          margin: '6px 0 0',
                          fontSize: 12.5,
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {preset.description}
                      </p>
                    </div>
                    <div>
                      <button
                        type="button"
                        className={`btn ${isExactMatch ? '' : 'btn-primary'}`}
                        disabled={!canManageFlags || applyingPreset !== null || isExactMatch}
                        onClick={() => void handleApplyPreset(preset)}
                      >
                        {applyingPreset === preset.id
                          ? 'Applying...'
                          : isExactMatch
                            ? 'Applied'
                            : 'Apply Profile'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Menu Modules & Sub-Features DB Flag Matrix */}
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Menu &amp; Feature Enablement Matrix</h2>
                <p className="surface-sub">
                  Changes persist to SQLite (corporate_feature_flags), remove unused navigation
                  items immediately, and block disabled backend API endpoints with HTTP 403
                </p>
              </div>
              <span className="status-text status-nominal">DB Enforcement Active</span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {menuFlags.map((parent) => {
                const children = subFeatureFlags.filter(
                  (child) => child.parentFeatureKey === parent.featureKey,
                );
                return (
                  <div
                    key={parent.featureKey}
                    style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
                  >
                    <div className="flag-row">
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                          <strong style={{ fontSize: 14 }}>{parent.displayName}</strong>
                          <span
                            className="tabular-nums"
                            style={{ fontSize: 11.5, color: 'var(--text-muted)' }}
                          >
                            {parent.featureKey}
                          </span>
                          {parent.coreRequired ? (
                            <span className="status-text status-nominal">Core Mandatory</span>
                          ) : (
                            <span
                              className={`status-text ${parent.enabled ? 'status-nominal' : 'status-neutral'}`}
                            >
                              {parent.enabled ? 'Enabled' : 'Disabled'}
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 3 }}>
                          {parent.description}
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={parent.enabled}
                          aria-label={`Toggle ${parent.displayName}`}
                          className="switch-btn"
                          disabled={
                            !canManageFlags ||
                            parent.coreRequired ||
                            togglingKey === parent.featureKey
                          }
                          title={
                            parent.coreRequired
                              ? 'Core dual-control approval workflow cannot be disabled'
                              : canManageFlags
                                ? `Toggle ${parent.displayName}`
                                : 'Requires CORP_ADMIN or TREASURER role'
                          }
                          onClick={() => void handleToggleFeatureFlag(parent)}
                        >
                          <span className="switch-knob" />
                        </button>
                      </div>
                    </div>

                    {children.map((child) => {
                      const parentOff = !parent.enabled;
                      return (
                        <div
                          key={child.featureKey}
                          className={`flag-row child ${parentOff ? 'disabled-parent' : ''}`}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 10,
                                flexWrap: 'wrap',
                              }}
                            >
                              <strong style={{ fontSize: 13.5 }}>{child.displayName}</strong>
                              <span
                                className="tabular-nums"
                                style={{ fontSize: 11.5, color: 'var(--text-muted)' }}
                              >
                                {child.featureKey}
                              </span>
                              <span
                                className={`status-text ${
                                  !parentOff && child.enabled ? 'status-nominal' : 'status-neutral'
                                }`}
                              >
                                {parentOff
                                  ? 'Suspended (Parent Off)'
                                  : child.enabled
                                    ? 'Enabled'
                                    : 'Disabled'}
                              </span>
                            </div>
                            <div
                              style={{
                                fontSize: 12.5,
                                color: 'var(--text-secondary)',
                                marginTop: 2,
                              }}
                            >
                              {child.description}
                            </div>
                          </div>

                          <div
                            style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}
                          >
                            <button
                              type="button"
                              role="switch"
                              aria-checked={child.enabled}
                              aria-label={`Toggle ${child.displayName}`}
                              className="switch-btn"
                              disabled={!canManageFlags || togglingKey === child.featureKey}
                              onClick={() => void handleToggleFeatureFlag(child)}
                            >
                              <span className="switch-knob" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}

      {/* Tab 2: Multi-Entity Corporate Master & Department Cost-Center Tree */}
      {section === 'entities' && (
        <div className="grid-2">
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Multi-Entity Corporate Master</h2>
                <p className="surface-sub">
                  Holding &amp; subsidiary hierarchy · Snapshot v
                  {adminOverview?.entitlementSnapshotVersion ?? 1}
                </p>
              </div>
              <span className={`status-text ${statusClass(corporate.status)}`}>
                {corporate.status}
              </span>
            </div>

            <div className="table-wrap" style={{ marginBottom: 16 }}>
              <table className="cib-table">
                <thead>
                  <tr>
                    <th>Entity &amp; Code</th>
                    <th>Tier</th>
                    <th>Country / Base</th>
                    <th>Ver</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {(adminOverview?.entities ?? [corporate]).map((ent) => (
                    <tr key={ent.id}>
                      <td>
                        <div style={{ fontWeight: 500 }}>{ent.name}</div>
                        <div
                          className="tabular-nums"
                          style={{ fontSize: 11.5, color: 'var(--text-muted)' }}
                        >
                          {ent.code} · {ent.cifReference}
                        </div>
                      </td>
                      <td>{ent.entityTier ?? 'HOLDING'}</td>
                      <td className="tabular-nums">
                        {ent.country} / {ent.baseCurrency}
                      </td>
                      <td className="tabular-nums">v{ent.version ?? 1}</td>
                      <td>
                        <span className={`status-text ${statusClass(ent.status)}`}>
                          {ent.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <form onSubmit={handleCreateSubsidiary} className="form-grid">
              <div className="form-field">
                <label htmlFor="sub-code">Subsidiary Code</label>
                <input
                  id="sub-code"
                  required
                  placeholder="e.g., GHL-SA-003"
                  value={subCode}
                  onChange={(e) => setSubCode(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="sub-cif">CIF Reference</label>
                <input
                  id="sub-cif"
                  required
                  placeholder="e.g., CIF-8840399"
                  value={subCif}
                  onChange={(e) => setSubCif(e.target.value)}
                />
              </div>
              <div className="form-field full">
                <label htmlFor="sub-name">Legal Name</label>
                <input
                  id="sub-name"
                  required
                  placeholder="e.g., Gulf Saudi Operations Co."
                  value={subName}
                  onChange={(e) => setSubName(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="sub-country">Country (ISO-2)</label>
                <input
                  id="sub-country"
                  maxLength={2}
                  required
                  value={subCountry}
                  onChange={(e) => setSubCountry(e.target.value.toUpperCase())}
                />
              </div>
              <div className="form-field">
                <label htmlFor="sub-ccy">Base Currency</label>
                <input
                  id="sub-ccy"
                  maxLength={3}
                  required
                  value={subCurrency}
                  onChange={(e) => setSubCurrency(e.target.value.toUpperCase())}
                />
              </div>
              <div className="form-field full">
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  Register Subsidiary
                </button>
              </div>
            </form>
          </div>

          {/* Department & Cost-Center Tree */}
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Department &amp; Cost-Center Tree</h2>
                <p className="surface-sub">
                  Enforces acyclic parent assignment (409 guard) &amp; cascading deactivation safety
                </p>
              </div>
            </div>

            <div className="table-wrap" style={{ marginBottom: 16 }}>
              <table className="cib-table">
                <thead>
                  <tr>
                    <th>Department</th>
                    <th>Cost Center</th>
                    <th>Parent</th>
                    <th>State</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {allDepartments.map((d) => (
                    <tr key={d.id}>
                      <td>
                        <div style={{ fontWeight: 500 }}>{d.name}</div>
                        <div
                          className="tabular-nums"
                          style={{ fontSize: 11.5, color: 'var(--text-muted)' }}
                        >
                          {d.code} · v{d.version}
                        </div>
                      </td>
                      <td className="tabular-nums">{d.costCenter}</td>
                      <td>
                        <select
                          aria-label={`Parent for ${d.name}`}
                          value={d.parentDepartmentId ?? ''}
                          disabled={busy}
                          onChange={(e) => void handleReparentDepartment(d.id, e.target.value)}
                          style={{
                            padding: '4px 6px',
                            border: '1px solid var(--border-strong)',
                            borderRadius: 6,
                            fontSize: 12,
                          }}
                        >
                          <option value="">ROOT</option>
                          {allDepartments
                            .filter((cand) => cand.id !== d.id)
                            .map((cand) => (
                              <option key={cand.id} value={cand.id}>
                                {cand.code}
                              </option>
                            ))}
                        </select>
                      </td>
                      <td>
                        <span
                          className={`status-text ${d.status === 'ACTIVE' ? 'status-nominal' : 'status-neutral'}`}
                        >
                          {d.status}
                        </span>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn"
                          style={{ padding: '4px 10px', minHeight: 28, fontSize: 12 }}
                          disabled={busy}
                          onClick={() => void handleToggleDepartmentStatus(d.id, d.status)}
                        >
                          {d.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <form onSubmit={handleCreateDepartment} className="form-grid">
              <div className="form-field">
                <label htmlFor="dept-code">Dept Code</label>
                <input
                  id="dept-code"
                  required
                  placeholder="e.g., FX-DESK"
                  value={deptCode}
                  onChange={(e) => setDeptCode(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="dept-cc">Cost Center</label>
                <input
                  id="dept-cc"
                  required
                  placeholder="e.g., CC-1400"
                  value={deptCostCenter}
                  onChange={(e) => setDeptCostCenter(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="dept-name">Department Name</label>
                <input
                  id="dept-name"
                  required
                  placeholder="e.g., FX Hedging Desk"
                  value={deptName}
                  onChange={(e) => setDeptName(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="dept-parent">Parent Department</label>
                <select
                  id="dept-parent"
                  value={deptParentId}
                  onChange={(e) => setDeptParentId(e.target.value)}
                >
                  <option value="">None (Root Department)</option>
                  {allDepartments
                    .filter((d) => d.status === 'ACTIVE')
                    .map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({d.code})
                      </option>
                    ))}
                </select>
              </div>
              <div className="form-field full">
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  Add Department
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Tab 3: Role Entitlements & Dual-Control Member Governance */}
      {section === 'users' && (
        <div className="grid-2">
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">{corporate.name} — Role Entitlements</h2>
                <p className="surface-sub">
                  Subject-linked memberships across Holding &amp; Cost Centers
                </p>
              </div>
            </div>
            <div className="table-wrap">
              <table className="cib-table">
                <thead>
                  <tr>
                    <th>Member &amp; Subject</th>
                    <th>Role</th>
                    <th className="num">Approval Limit</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {allMembers.map((m) => (
                    <tr key={m.id}>
                      <td>
                        <div style={{ fontWeight: 500 }}>{m.name}</div>
                        <div
                          className="tabular-nums"
                          style={{ fontSize: 11.5, color: 'var(--text-muted)' }}
                        >
                          {m.title} · {m.email}
                        </div>
                      </td>
                      <td style={{ fontWeight: 600 }}>{m.role}</td>
                      <td className="num">{formatCompactUsd(m.approvalLimitUsd)}</td>
                      <td>
                        <span className={`status-text ${statusClass(m.status)}`}>
                          {m.status.replace(/_/g, ' ')}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Dual-Control Member Governance</h2>
                <p className="surface-sub">
                  Onboarding &amp; limit escalations stage as PENDING_APPROVAL for Checker sign-off
                </p>
              </div>
            </div>

            <form onSubmit={handleOnboardMember} className="form-grid" style={{ marginBottom: 18 }}>
              <div className="form-field">
                <label htmlFor="m-name">Full Name</label>
                <input
                  id="m-name"
                  required
                  placeholder="e.g., Nadia Farooq"
                  value={newMemberName}
                  onChange={(e) => setNewMemberName(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="m-email">Corporate Email</label>
                <input
                  id="m-email"
                  type="email"
                  required
                  placeholder="nadia.farooq@gulfholdings.ae"
                  value={newMemberEmail}
                  onChange={(e) => setNewMemberEmail(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="m-title">Title</label>
                <input
                  id="m-title"
                  required
                  placeholder="Treasury Auditor"
                  value={newMemberTitle}
                  onChange={(e) => setNewMemberTitle(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="m-role">Functional Role</label>
                <select
                  id="m-role"
                  value={newMemberRole}
                  onChange={(e) => setNewMemberRole(e.target.value as Role)}
                >
                  <option value="MAKER">MAKER</option>
                  <option value="CHECKER">CHECKER</option>
                  <option value="TREASURER">TREASURER</option>
                  <option value="CORP_ADMIN">CORP_ADMIN</option>
                  <option value="AUDITOR">AUDITOR</option>
                  <option value="VIEWER">VIEWER</option>
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="m-dept">Department</label>
                <select
                  id="m-dept"
                  value={newMemberDeptId}
                  onChange={(e) => setNewMemberDeptId(e.target.value)}
                >
                  <option value="">Unassigned</option>
                  {allDepartments
                    .filter((d) => d.status === 'ACTIVE')
                    .map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="m-limit">Single Tx Limit (USD)</label>
                <input
                  id="m-limit"
                  type="number"
                  min="0"
                  value={newMemberLimit}
                  onChange={(e) => setNewMemberLimit(e.target.value)}
                />
              </div>
              <div className="form-field full">
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  Stage Member Onboarding
                </button>
              </div>
            </form>

            <hr
              style={{
                border: 'none',
                borderTop: '1px solid var(--border-hairline)',
                margin: '14px 0',
              }}
            />

            <form onSubmit={handleProposeMemberUpdate} className="form-grid">
              <div className="form-field">
                <label htmlFor="upd-member">Modify Existing Member</label>
                <select
                  id="upd-member"
                  value={editMemberId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setEditMemberId(nextId);
                    const found = allMembers.find((m) => m.id === nextId);
                    if (found) {
                      setEditRole(found.role);
                      setEditLimit(String(found.approvalLimitUsd));
                      setEditStatus(found.status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE');
                    }
                  }}
                >
                  {allMembers.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.role})
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="upd-role">New Role</label>
                <select
                  id="upd-role"
                  value={editRole}
                  onChange={(e) => setEditRole(e.target.value as Role)}
                >
                  <option value="MAKER">MAKER</option>
                  <option value="CHECKER">CHECKER</option>
                  <option value="TREASURER">TREASURER</option>
                  <option value="CORP_ADMIN">CORP_ADMIN</option>
                  <option value="AUDITOR">AUDITOR</option>
                  <option value="VIEWER">VIEWER</option>
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="upd-limit">New Limit (USD)</label>
                <input
                  id="upd-limit"
                  type="number"
                  min="0"
                  value={editLimit}
                  onChange={(e) => setEditLimit(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="upd-status">Target Status</label>
                <select
                  id="upd-status"
                  value={editStatus}
                  onChange={(e) => setEditStatus(e.target.value as 'ACTIVE' | 'SUSPENDED')}
                >
                  <option value="ACTIVE">ACTIVE</option>
                  <option value="SUSPENDED">SUSPENDED (Instant Revocation)</option>
                </select>
              </div>
              <div className="form-field full">
                <button type="submit" className="btn" disabled={busy}>
                  Propose Limit / Status Change
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Tab 4: Granular Account Entitlements (account_links) */}
      {section === 'permissions' && (
        <div className="surface">
          <div className="surface-header">
            <div>
              <h2 className="surface-title">Granular Account Entitlements</h2>
              <p className="surface-sub">
                Account-scoped permissions enforced across Payments, VAM, Sweeps &amp; Approvals
              </p>
            </div>
          </div>

          <form onSubmit={handleProposeAccountLink} className="form-grid" style={{ marginBottom: 16 }}>
            <div className="form-field">
              <label htmlFor="lnk-member">Member</label>
              <select
                id="lnk-member"
                value={linkMemberId}
                onChange={(e) => setLinkMemberId(e.target.value)}
              >
                {allMembers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.role})
                  </option>
                ))}
              </select>
            </div>
            <div className="form-field">
              <label htmlFor="lnk-account">Corporate Account / VAM</label>
              <select
                id="lnk-account"
                value={linkAccountId}
                onChange={(e) => setLinkAccountId(e.target.value)}
              >
                {allAccountChoices.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-field full">
              <label>Permitted Account Operations</label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, paddingTop: 4 }}>
                {ALL_PERMISSIONS.map((perm) => (
                  <label
                    key={perm}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}
                  >
                    <input
                      type="checkbox"
                      checked={linkPerms.includes(perm)}
                      onChange={() => togglePerm(perm)}
                    />
                    <span>{perm}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="form-field">
              <label htmlFor="lnk-status">Link State</label>
              <select
                id="lnk-status"
                value={linkStatus}
                onChange={(e) => setLinkStatus(e.target.value as 'ACTIVE' | 'REVOKED')}
              >
                <option value="ACTIVE">ACTIVE</option>
                <option value="REVOKED">REVOKED</option>
              </select>
            </div>
            <div className="form-field" style={{ justifyContent: 'flex-end' }}>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                Stage Account Entitlement
              </button>
            </div>
          </form>

          <div className="table-wrap">
            <table className="cib-table">
              <thead>
                <tr>
                  <th>Member</th>
                  <th>Account</th>
                  <th>Granted Operations</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {(adminOverview?.accountLinks ?? []).slice(0, 12).map((lnk) => {
                  const memberName =
                    allMembers.find((m) => m.id === lnk.memberId)?.name ?? lnk.memberId;
                  const accName =
                    allAccountChoices.find((a) => a.id === lnk.accountId)?.label ?? lnk.accountId;
                  return (
                    <tr key={lnk.id}>
                      <td style={{ fontWeight: 500 }}>{memberName}</td>
                      <td>{accName}</td>
                      <td className="tabular-nums" style={{ fontSize: 11.5 }}>
                        {lnk.permissions.join(' · ') || 'None'}
                      </td>
                      <td>
                        <span
                          className={`status-text ${lnk.status === 'ACTIVE' ? 'status-nominal' : 'status-danger'}`}
                        >
                          {lnk.status}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 5: Approval Matrix Rules & Step-Up Enforcement */}
      {section === 'policies' && (
        <div className="grid-2">
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Add Approval Matrix Policy</h2>
                <p className="surface-sub">
                  Requires CORP_ADMIN or TREASURER role · Applied immediately by Central Approval
                  Engine
                </p>
              </div>
            </div>
            <form onSubmit={handleCreatePolicy} className="form-grid">
              <div className="form-field full">
                <label htmlFor="pol-name">Policy Name</label>
                <input
                  id="pol-name"
                  required
                  placeholder="e.g., Executive Cross-Border Wire Tier"
                  value={policyName}
                  onChange={(e) => setPolicyName(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="pol-domain">Target Domain</label>
                <select
                  id="pol-domain"
                  value={domain}
                  onChange={(e) => setDomain(e.target.value as ApprovalPolicy['domain'])}
                >
                  <option value="ALL">ALL Domains</option>
                  <option value="PAYMENT">PAYMENT</option>
                  <option value="LIQUIDITY_SWEEP">LIQUIDITY_SWEEP</option>
                  <option value="TRADE_LC">TRADE_LC</option>
                  <option value="TRADE_BG">TRADE_BG</option>
                  <option value="VAM_STRUCTURE">VAM_STRUCTURE</option>
                  <option value="ADMIN_GOVERNANCE">ADMIN_GOVERNANCE</option>
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="pol-stages">Workflow Depth</label>
                <select
                  id="pol-stages"
                  value={twoStage ? '2' : '1'}
                  onChange={(e) => setTwoStage(e.target.value === '2')}
                >
                  <option value="1">1 Stage (Checker Only)</option>
                  <option value="2">2 Stages (Checker → Treasurer)</option>
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="pol-action">Action Type (Optional)</label>
                <input
                  id="pol-action"
                  placeholder="e.g., EXECUTE_PAYMENT"
                  value={actionType}
                  onChange={(e) => setActionType(e.target.value.toUpperCase())}
                />
              </div>
              <div className="form-field">
                <label htmlFor="pol-ccy">Currency (Optional ISO-3)</label>
                <input
                  id="pol-ccy"
                  maxLength={3}
                  placeholder="Any (e.g., AED)"
                  value={policyCurrency}
                  onChange={(e) => setPolicyCurrency(e.target.value.toUpperCase())}
                />
              </div>
              <div className="form-field">
                <label htmlFor="pol-acc">Source Account Scope</label>
                <select
                  id="pol-acc"
                  value={policySourceAccountId}
                  onChange={(e) => setPolicySourceAccountId(e.target.value)}
                >
                  <option value="">All Accounts</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.currency})
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="pol-quorum">Stage 1 Checker Quorum</label>
                <select
                  id="pol-quorum"
                  value={stage1Quorum}
                  onChange={(e) => setStage1Quorum(e.target.value)}
                >
                  <option value="1">1 Checker</option>
                  <option value="2">2 Checkers (Parallel Quorum)</option>
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="pol-min">Min Amount (USD)</label>
                <input
                  id="pol-min"
                  type="number"
                  min="0"
                  value={minAmountUsd}
                  onChange={(e) => setMinAmountUsd(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="pol-max">Max Amount (USD, blank = unlimited)</label>
                <input
                  id="pol-max"
                  type="number"
                  min="0"
                  value={maxAmountUsd}
                  onChange={(e) => setMaxAmountUsd(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="pol-sla">SLA Expiry (Minutes)</label>
                <input
                  id="pol-sla"
                  type="number"
                  min="1"
                  max="10080"
                  value={slaMinutes}
                  onChange={(e) => setSlaMinutes(e.target.value)}
                />
              </div>
              <div className="form-field" style={{ justifyContent: 'flex-end' }}>
                <button type="submit" className="btn btn-primary" disabled={creating}>
                  {creating ? 'Creating Policy...' : 'Activate Matrix Rule'}
                </button>
              </div>
            </form>
            {stepUpChallengeId && (
              <div className="banner banner-info" style={{ marginTop: 12, flexWrap: 'wrap', gap: 10 }}>
                <span>
                  <strong>Step-Up MFA Required:</strong> Challenge{' '}
                  <span className="tabular-nums">{stepUpChallengeId}</span>
                </span>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <input
                    type="text"
                    maxLength={6}
                    placeholder="6-digit TOTP"
                    value={stepUpTotp}
                    onChange={(e) => setStepUpTotp(e.target.value)}
                    style={{
                      width: 110,
                      padding: '5px 8px',
                      border: '1px solid var(--border-strong)',
                      borderRadius: 6,
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={creating}
                    onClick={() => void handleConfirmStepUp(false)}
                  >
                    Verify TOTP &amp; Save
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={creating}
                    onClick={() => void handleConfirmStepUp(true)}
                  >
                    Use Passkey
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Configured Approval Matrix Rules</h2>
                <p className="surface-sub">
                  Evaluated dynamically across all microservices via the Approval Starter SDK
                </p>
              </div>
            </div>
            <div className="table-wrap">
              <table className="cib-table">
                <thead>
                  <tr>
                    <th>Policy Name</th>
                    <th>Scope (Domain / CCY / Acct)</th>
                    <th className="num">Min USD</th>
                    <th className="num">Max USD</th>
                    <th>Stages &amp; Quorum</th>
                    <th className="num">SLA</th>
                  </tr>
                </thead>
                <tbody>
                  {approvalPolicies.map((pol) => (
                    <tr key={pol.id}>
                      <td style={{ fontWeight: 500 }}>{pol.name}</td>
                      <td className="tabular-nums" style={{ fontSize: 12 }}>
                        {pol.domain}
                        {pol.actionType ? ` · ${pol.actionType}` : ''}
                        {pol.currency ? ` · ${pol.currency}` : ''}
                        {pol.sourceAccountId ? ` · ${pol.sourceAccountId}` : ''}
                      </td>
                      <td className="num">{formatCompactUsd(pol.minAmountUsd)}</td>
                      <td className="num">
                        {pol.maxAmountUsd === null ? 'Unlimited' : formatCompactUsd(pol.maxAmountUsd)}
                      </td>
                      <td>
                        {pol.stages
                          .map(
                            (s) =>
                              `${s.stageOrder}. ${s.stageName} (${s.requiredRole}, Q${s.minQuorum})`,
                          )
                          .join(' → ')}
                      </td>
                      <td className="num tabular-nums">{pol.slaMinutes ?? 1440}m</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Tab 6: Governance Queue, Event Outbox & Regulatory Audit */}
      {section === 'governance' && (
        <div className="grid-2">
          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Dual-Control Proposals &amp; Event Outbox</h2>
                <p className="surface-sub">
                  Staged privilege changes &amp; versioned domain outbox events
                </p>
              </div>
            </div>

            <h3 style={{ fontSize: 13.5, fontWeight: 600, margin: '0 0 8px' }}>
              Admin Governance Queue
            </h3>
            {(adminOverview?.pendingAdminChanges ?? []).length === 0 ? (
              <p style={{ margin: '0 0 16px', fontSize: 13, color: 'var(--text-muted)' }}>
                No staged admin entitlement mutations yet.
              </p>
            ) : (
              <div className="table-wrap" style={{ marginBottom: 16 }}>
                <table className="cib-table">
                  <thead>
                    <tr>
                      <th>Proposal</th>
                      <th>Maker</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {adminOverview?.pendingAdminChanges.slice(0, 8).map((p) => (
                      <tr key={p.id}>
                        <td>
                          <div style={{ fontWeight: 500 }}>{p.summary}</div>
                          <div
                            className="tabular-nums"
                            style={{ fontSize: 11.5, color: 'var(--text-muted)' }}
                          >
                            {p.changeType} · Approval {p.approvalRequestId}
                          </div>
                        </td>
                        <td>{p.makerName}</td>
                        <td>
                          <span className={`status-text ${statusClass(p.status)}`}>
                            {p.status.replace(/_/g, ' ')}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <h3 style={{ fontSize: 13.5, fontWeight: 600, margin: '0 0 8px' }}>
              Transactional Outbox Feed
            </h3>
            <div className="table-wrap">
              <table className="cib-table">
                <thead>
                  <tr>
                    <th>Event</th>
                    <th>Aggregate</th>
                    <th>Ver</th>
                    <th>Timestamp</th>
                  </tr>
                </thead>
                <tbody>
                  {(adminOverview?.outboxEvents ?? []).slice(0, 10).map((ev) => (
                    <tr key={ev.id}>
                      <td className="tabular-nums" style={{ fontWeight: 600, fontSize: 12 }}>
                        {ev.eventType}
                      </td>
                      <td className="tabular-nums" style={{ fontSize: 12 }}>
                        {ev.aggregateType} · {ev.aggregateId}
                      </td>
                      <td className="tabular-nums">v{ev.eventVersion}</td>
                      <td className="tabular-nums" style={{ fontSize: 11.5 }}>
                        {formatDateTime(ev.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="surface">
            <div className="surface-header">
              <div>
                <h2 className="surface-title">Regulatory Audit &amp; Compliance Trail</h2>
                <p className="surface-sub">Append-only domain events tagged with X-Correlation-ID</p>
              </div>
            </div>
            <div className="table-wrap">
              <table className="cib-table">
                <thead>
                  <tr>
                    <th>Timestamp</th>
                    <th>Actor</th>
                    <th>Action</th>
                    <th>Summary</th>
                    <th>Correlation ID</th>
                  </tr>
                </thead>
                <tbody>
                  {auditEvents.map((evt) => (
                    <tr key={evt.id}>
                      <td className="tabular-nums" style={{ fontSize: 12 }}>
                        {formatDateTime(evt.createdAt)}
                      </td>
                      <td>{evt.actorName}</td>
                      <td className="tabular-nums" style={{ fontSize: 12, fontWeight: 600 }}>
                        {evt.action}
                      </td>
                      <td>{evt.summary}</td>
                      <td
                        className="tabular-nums"
                        style={{ fontSize: 11.5, color: 'var(--text-muted)' }}
                      >
                        {evt.correlationId}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
