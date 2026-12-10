import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Plus, Save } from 'lucide-react';
import { api, type TeamMemberItem } from '@/lib/api';
import { formatEurMinor } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader, CardPanel, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/feedback';
import { Checkbox, Field, FieldLabel, Input } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export function SettingsView({
  principalAccount,
  onChanged,
}: {
  principalAccount: string;
  onChanged: () => void;
}) {
  const orgQuery = useQuery({
    queryKey: ['principal', principalAccount || 'default', 'org-settings'],
    queryFn: () => api.organization(principalAccount || undefined),
  });
  const billingQuery = useQuery({
    queryKey: ['principal', principalAccount || 'default', 'billing'],
    queryFn: () => api.billing(principalAccount || undefined),
  });

  const [entityName, setEntityName] = useState('');
  const [idpEntity, setIdpEntity] = useState('');
  const [samlEnabled, setSamlEnabled] = useState(true);
  const [passkeyReq, setPasskeyReq] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedBanner, setSavedBanner] = useState<string | null>(null);

  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<TeamMemberItem['role']>('Security Auditor');
  const [inviteBusy, setInviteBusy] = useState(false);

  const rawOrg = orgQuery.data as
    | (typeof orgQuery.data & {
        organization?: {
          principalAccount: string;
          entityName: string;
          corporateLei: string;
          supportEmail: string;
        };
      })
    | undefined;
  const resolvedSettings = rawOrg?.settings ?? (rawOrg?.organization
    ? {
        principalAccount: rawOrg.organization.principalAccount,
        legalEntityName: rawOrg.organization.entityName || 'Clearance Testnet Operator',
        corporateLei: rawOrg.organization.corporateLei || '',
        jurisdiction: 'Concordium Testnet',
        samlSsoEnabled: false,
        samlIdpEntityId: '',
        scimDirectorySync: false,
        hardwarePasskeyRequired: true,
        dualControlThresholdMinor: 100_000,
        dossierRetentionYears: 10,
        updatedAtIso: new Date().toISOString(),
      }
    : undefined);

  useEffect(() => {
    if (!resolvedSettings) return;
    setEntityName(resolvedSettings.legalEntityName);
    setIdpEntity(resolvedSettings.samlIdpEntityId);
    setSamlEnabled(resolvedSettings.samlSsoEnabled);
    setPasskeyReq(resolvedSettings.hardwarePasskeyRequired);
  }, [
    resolvedSettings?.legalEntityName,
    resolvedSettings?.samlIdpEntityId,
    resolvedSettings?.samlSsoEnabled,
    resolvedSettings?.hardwarePasskeyRequired,
  ]);

  async function handleSaveOrg(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await api.updateOrganization({
        principalAccount,
        legalEntityName: entityName,
        samlIdpEntityId: idpEntity,
        samlSsoEnabled: samlEnabled,
        hardwarePasskeyRequired: passkeyReq,
      });
      if (res.ok) {
        setSavedBanner('Updated organization identity & SAML hardware policies.');
        await orgQuery.refetch();
        onChanged();
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleInviteMember(e: React.FormEvent) {
    e.preventDefault();
    if (!inviteName.trim() || !inviteEmail.includes('@')) return;
    setInviteBusy(true);
    try {
      const res = await api.inviteTeamMember({
        principalAccount,
        fullName: inviteName,
        email: inviteEmail,
        role: inviteRole,
      });
      if (res.ok) {
        setInviteName('');
        setInviteEmail('');
        await orgQuery.refetch();
      }
    } finally {
      setInviteBusy(false);
    }
  }

  const billing = billingQuery.data;
  const org = orgQuery.data;

  return (
    <div className="space-y-6">
      <div className="space-y-1 border-b border-border pb-4">
        <h2 className="font-serif-editorial text-2xl text-foreground">
          Organization Identity, Team Access Control & Institutional Billing
        </h2>
        <p className="max-w-2xl text-xs text-muted-foreground">
          Manage your legal entity SAML 2.0 configuration, hardware passkey enforcement, RBAC operator seats, and metered clearing invoices.
        </p>
      </div>

      {savedBanner && (
        <Alert variant="success">
          <AlertTitle className="flex items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            Governance Settings Saved
          </AlertTitle>
          <AlertDescription>{savedBanner}</AlertDescription>
        </Alert>
      )}

      <div className="grid gap-5 lg:grid-cols-12">
        <Card className="lg:col-span-6">
          <CardHeader>
            <CardTitle>Organization & Identity Controls</CardTitle>
            <CardDescription>
              ISO 17442 LEI: <span className="font-mono-tabular">{resolvedSettings?.corporateLei || 'UNREGISTERED'}</span>
            </CardDescription>
          </CardHeader>
          <CardPanel>
            <form onSubmit={handleSaveOrg} className="space-y-4">
              <Field>
                <FieldLabel htmlFor="org-legal-name">Legal Entity Name</FieldLabel>
                <Input
                  id="org-legal-name"
                  value={entityName}
                  onChange={(e) => setEntityName(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="org-saml-idp">SAML 2.0 Identity Provider Entity URI</FieldLabel>
                <Input
                  id="org-saml-idp"
                  value={idpEntity}
                  onChange={(e) => setIdpEntity(e.target.value)}
                  className="font-mono-tabular text-xs"
                />
              </Field>
              <div className="space-y-2.5 pt-1">
                <Checkbox
                  id="org-saml-check"
                  checked={samlEnabled}
                  onCheckedChange={setSamlEnabled}
                  label="Enforce Enterprise SAML 2.0 + SCIM directory provisioning"
                />
                <Checkbox
                  id="org-passkey-check"
                  checked={passkeyReq}
                  onCheckedChange={setPasskeyReq}
                  label="Require hardware Passkey / YubiKey WebAuthn for HTTP 402 co-signatures"
                />
              </div>
              <Button type="submit" size="sm" loading={saving}>
                <Save className="h-3.5 w-3.5" aria-hidden="true" />
                Save Organization Settings
              </Button>
            </form>
          </CardPanel>
        </Card>

        <Card className="lg:col-span-6">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle>Plan & Metered Clearing Usage</CardTitle>
                <CardDescription>
                  {billing?.currentPeriod?.periodLabel ?? 'Concordium Testnet (No Fee)'}
                </CardDescription>
              </div>
              <Badge variant="default">
                {typeof (billing?.plan as unknown) === 'string'
                  ? String(billing?.plan)
                  : billing?.plan?.name ?? 'Testnet Pilot'}
              </Badge>
            </div>
          </CardHeader>
          <CardPanel className="space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-[2px] border border-border bg-secondary/45 p-3">
                <div className="text-muted-foreground">Settled Month-to-Date</div>
                <div data-slot="monetary-amount" className="font-serif-editorial text-xl text-foreground">
                  {formatEurMinor(billing?.currentPeriod?.settledVolumeMinor ?? 0, '')}
                </div>
              </div>
              <div className="rounded-[2px] border border-border bg-secondary/45 p-3">
                <div className="text-muted-foreground">Accrued Metered Fee (8 bps)</div>
                <div data-slot="monetary-amount" className="font-serif-editorial text-xl text-foreground">
                  {formatEurMinor(billing?.currentPeriod?.meteredFeeMinor ?? 0, '')}
                </div>
              </div>
            </div>

            <div className="space-y-2 border-t border-border pt-3">
              <div className="font-semibold text-foreground">Issued Invoices</div>
              {(billing?.invoices ?? []).map((inv) => (
                <div key={inv.invoiceId} className="flex items-center justify-between">
                  <span className="font-mono-tabular">
                    {inv.invoiceId} · {inv.periodLabel}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono-tabular font-medium">
                      {formatEurMinor(inv.totalMinor, '')}
                    </span>
                    <Badge variant="success">{inv.status}</Badge>
                  </div>
                </div>
              ))}
            </div>
          </CardPanel>
        </Card>
      </div>

      {/* Team Members & RBAC */}
      <Card>
        <CardHeader>
          <CardTitle>Team Members & Role-Based Access Control</CardTitle>
          <CardDescription>Assign least-privilege treasury, policy, audit, and developer seats</CardDescription>
        </CardHeader>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Operator</TableHead>
              <TableHead>Email</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Hardware MFA</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(org?.members ?? []).map((m) => (
              <TableRow key={m.memberId}>
                <TableCell className="font-medium text-foreground">{m.fullName}</TableCell>
                <TableCell className="font-mono-tabular text-muted-foreground">{m.email}</TableCell>
                <TableCell>{m.role}</TableCell>
                <TableCell>{m.mfaMethod}</TableCell>
                <TableCell>
                  <Badge variant={m.status === 'Active' ? 'success' : 'warning'}>{m.status}</Badge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <CardPanel className="border-t border-border">
          <form onSubmit={handleInviteMember} className="grid gap-3 sm:grid-cols-12">
            <div className="sm:col-span-4">
              <Input
                aria-label="Team member full name"
                value={inviteName}
                onChange={(e) => setInviteName(e.target.value)}
                placeholder="Full name"
              />
            </div>
            <div className="sm:col-span-4">
              <Input
                aria-label="Team member work email"
                type="email"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="operator@firm.eu"
              />
            </div>
            <div className="sm:col-span-4 flex gap-2">
              <Select
                ariaLabel="Team member RBAC role"
                value={inviteRole}
                onValueChange={setInviteRole}
                className="h-9 flex-1"
                items={[
                  { value: 'Treasury Principal', label: 'Treasury Principal' },
                  { value: 'Policy Architect', label: 'Policy Architect' },
                  { value: 'Security Auditor', label: 'Security Auditor' },
                  { value: 'Developer', label: 'Developer' },
                ]}
              />
              <Button type="submit" loading={inviteBusy}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Invite
              </Button>
            </div>
          </form>
        </CardPanel>
      </Card>

      {/* Operator Multi-Entity Clearinghouse Backoffice */}
      {org?.operatorSummary && (
        <Card>
          <CardHeader>
            <CardTitle>Clearinghouse Multi-Entity Backoffice</CardTitle>
            <CardDescription>
              Isolated legal entities served on this clearing node ({org.operatorSummary.verifiedEntitiesCount} verified entities globally)
            </CardDescription>
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Legal Entity</TableHead>
                <TableHead>ISO 17442 LEI</TableHead>
                <TableHead>Jurisdiction</TableHead>
                <TableHead>Epoch</TableHead>
                <TableHead>Clearing Pool</TableHead>
                <TableHead>Posture</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {org.operatorSummary.principals.map((p) => (
                <TableRow key={p.principalAccount}>
                  <TableCell className="font-medium text-foreground">{p.entityName}</TableCell>
                  <TableCell className="font-mono-tabular">{p.corporateLei}</TableCell>
                  <TableCell>{p.jurisdiction}</TableCell>
                  <TableCell className="font-mono-tabular">#{p.swarmEpoch}</TableCell>
                  <TableCell data-slot="monetary-amount">
                    {formatEurMinor(p.teurqBalanceMinor, '')}
                  </TableCell>
                  <TableCell>
                    <Badge variant={p.globalKillSwitch ? 'destructive' : 'success'}>
                      {p.globalKillSwitch ? 'Frozen' : 'Clearing Active'}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}
