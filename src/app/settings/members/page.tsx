"use client";

import { ph, currentPhraseLocale } from "@/app/i18n-client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";

interface Organization { id: string; legalName: string; role: string }
interface Member {
  userId: string; email: string; displayName: string; role: string;
  joinedAt: string; mfaEnabled: boolean; emailVerified: boolean;
}
interface Invitation { id: string; email: string; role: string; expiresAt: string }
interface Settings {
  requireMfaPrivileged: boolean;
  mfaGraceDays: number;
  requireVerifiedEmailPrivileged: boolean;
  seatLimit: number | null;
}
interface OwnershipTransfer {
  id: string; toEmail: string; status: string;
  expiresAt: string | null; decidedAt: string | null; createdAt: string;
}

const ROLE_LABELS: Record<string, string> = {
  get owner() { return ph("Właściciel"); },
  get admin() { return ph("Administrator"); },
  get accountant() { return ph("Księgowość"); },
  get viewer() { return ph("Podgląd"); },
  get agent() { return ph("Agent"); },
};

async function api(path: string, init?: RequestInit) {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(typeof data.error === "string" ? data.error : ph("Operacja nie powiodła się."));
  }
  return data;
}

export default function MembersSettingsPage() {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [members, setMembers] = useState<Member[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [emailConfigured, setEmailConfigured] = useState(true);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState("accountant");
  const [transfers, setTransfers] = useState<OwnershipTransfer[]>([]);
  const [transferEmail, setTransferEmail] = useState("");
  const [transferLink, setTransferLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadMembers = useCallback(async (orgId: string) => {
    if (!orgId) return;
    const data = await api(`/api/organizations/${orgId}/members`);
    setMembers(data.members as Member[]);
    setInvitations(data.invitations as Invitation[]);
    setSettings(data.settings as Settings);
    setEmailConfigured(data.emailDeliveryConfigured === true);
    const transferData = await api(`/api/organizations/${orgId}/transfer`)
      .catch(() => ({ transfers: [] }));
    setTransfers((transferData.transfers as OwnershipTransfer[]) ?? []);
  }, []);

  useEffect(() => {
    api("/api/organizations")
      .then(async (data) => {
        const orgs = data.organizations as Organization[];
        setOrganizations(orgs);
        const first = orgs[0]?.id ?? "";
        setOrganizationId(first);
        await loadMembers(first);
      })
      .catch((e: Error) => setError(e.message));
  }, [loadMembers]);

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await action());
      await loadMembers(organizationId);
    } catch (e) {
      setError(e instanceof Error ? e.message : ph("Operacja nie powiodła się."));
    } finally {
      setBusy(false);
    }
  }

  function invite(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const data = await api(`/api/organizations/${organizationId}/invitations`, {
        method: "POST",
        body: JSON.stringify({ email: inviteEmail, role: inviteRole }),
      });
      setInviteEmail("");
      return data.deliveryStatus === "not_configured"
        ? ph("Zaproszenie utworzone, ale wysyłka email nie jest skonfigurowana (brak SMTP) — link nie został wysłany.")
        : ph("Zaproszenie wysłane. Link jest ważny 7 dni.");
    });
  }

  const myRole = organizations.find((o) => o.id === organizationId)?.role;
  const canManage = myRole === "owner" || myRole === "admin";

  return (
    <main id="main" tabIndex={-1} className="shell">
      <header className="topbar">
        <Link href="/" className="wordmark" style={{ textDecoration: "none", color: "inherit" }}>SALDO</Link>
        <nav className="nav-links" aria-label={ph("Ustawienia")}>
          <Link href="/billing">{ph("Rozliczenia")}</Link>
          <Link href="/settings/security">{ph("Bezpieczeństwo konta")}</Link>
          <Link href="/">{ph("Pulpit")}</Link>
        </nav>
      </header>
      <h1>{ph("Członkowie organizacji")}</h1>
      <p className="lede">{ph("Zaproszenia, role i polityka bezpieczeństwa organizacji.")}</p>
      {error && <div className="form-error" role="alert">{error}</div>}
      {notice && <div className="form-ok" role="status">{notice}</div>}
      {organizations.length === 0 && !error && (
        <p className="status-empty">{ph("Nie należysz jeszcze do żadnej organizacji.")}</p>
      )}
      {organizations.length > 0 && (
        <div className="settings-grid">
          <section className="settings-card">
            <label className="field">
              <span>{ph("Organizacja")}</span>
              <select value={organizationId} onChange={(e) => {
                setOrganizationId(e.target.value);
                void loadMembers(e.target.value).catch((err: Error) => setError(err.message));
              }}>
                {organizations.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.legalName} ({ROLE_LABELS[org.role] ?? org.role})
                  </option>
                ))}
              </select>
            </label>
            <ul className="member-list">
              {members.map((member) => (
                <li key={member.userId}>
                  <div>
                    <strong>{member.displayName}</strong>
                    <span>
                      {member.email} · {ROLE_LABELS[member.role] ?? member.role}
                      {ph("· MFA:")}{member.mfaEnabled ? ph("włączone") : ph("wyłączone")}
                      {ph("· email:")}{member.emailVerified ? "zweryfikowany" : "niezweryfikowany"}
                    </span>
                  </div>
                  {canManage && (
                    <div className="member-actions">
                      <select aria-label={`Rola: ${member.email}`} value={member.role}
                        disabled={busy}
                        onChange={(e) => void run(async () => {
                          await api(`/api/organizations/${organizationId}/members/${member.userId}`, {
                            method: "PATCH",
                            body: JSON.stringify({ role: e.target.value }),
                          });
                          return ph("Rola zmieniona.");
                        })}>
                        {Object.entries(ROLE_LABELS).map(([value, label]) => (
                          <option key={value} value={value}>{label}</option>
                        ))}
                      </select>
                      <button className="button-danger" disabled={busy} onClick={() => void run(async () => {
                        await api(`/api/organizations/${organizationId}/members/${member.userId}`, {
                          method: "DELETE",
                        });
                        return ph("Członek usunięty z organizacji.");
                      })}>
                        {ph("Usuń")}</button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>

          {canManage && (
            <section className="settings-card" aria-labelledby="invite-heading">
              <h2 id="invite-heading">{ph("Zaproś osobę")}</h2>
              <p>
                {ph("Zaproszenie wysyłamy emailem; link jest ważny 7 dni i nie może nadać roli właściciela.")}{!emailConfigured && ph("Uwaga: wysyłka email nie jest skonfigurowana na serwerze (brak SMTP).")}
              </p>
              <form className="settings-row" onSubmit={invite}>
                <label className="field">
                  <span>{ph("Adres email")}</span>
                  <input type="email" required value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)} />
                </label>
                <label className="field">
                  <span>{ph("Rola")}</span>
                  <select value={inviteRole} onChange={(e) => setInviteRole(e.target.value)}>
                    <option value="admin">{ph("Administrator")}</option>
                    <option value="accountant">{ph("Księgowość")}</option>
                    <option value="viewer">{ph("Podgląd")}</option>
                    <option value="agent">{ph("Agent")}</option>
                  </select>
                </label>
                <button className="button" type="submit" disabled={busy}>{ph("Wyślij zaproszenie")}</button>
              </form>
              {invitations.length > 0 && (
                <ul className="member-list">
                  {invitations.map((invitation) => (
                    <li key={invitation.id}>
                      <div>
                        <strong>{invitation.email}</strong>
                        <span>
                          {ph("Oczekujące zaproszenie ·")}{" "}{ROLE_LABELS[invitation.role] ?? invitation.role}
                          {ph("· ważne do")}{new Date(invitation.expiresAt).toLocaleDateString(currentPhraseLocale())}
                        </span>
                      </div>
                      <button className="button-danger" disabled={busy} onClick={() => void run(async () => {
                        await api(`/api/organizations/${organizationId}/invitations/${invitation.id}`, {
                          method: "DELETE",
                        });
                        return ph("Zaproszenie odwołane.");
                      })}>
                        {ph("Odwołaj")}</button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {myRole === "owner" && (
            <section className="settings-card" aria-labelledby="transfer-heading">
              <h2 id="transfer-heading">{ph("Przekaż własność organizacji")}</h2>
              <p>
                {ph("Transfer wymaga akceptacji adresata na jego własnym koncie o tym samym adresie e-mail. Po akceptacji adresat zostaje jedynym właścicielem, a Ty zostajesz administratorem. Link jest ważny 7 dni; możesz go anulować, dopóki adresat nie zdecyduje.")}
              </p>
              <form className="settings-row" onSubmit={(event) => {
                event.preventDefault();
                void run(async () => {
                  const data = await api(`/api/organizations/${organizationId}/transfer`, {
                    method: "POST",
                    body: JSON.stringify({ email: transferEmail }),
                  });
                  setTransferLink(typeof data.acceptUrl === "string" ? data.acceptUrl : null);
                  setTransferEmail("");
                  return ph("Transfer utworzony. Przekaż adresatowi link akceptacji poniżej — jest pokazywany tylko teraz.");
                });
              }}>
                <label className="field">
                  <span>{ph("Adres email nowego właściciela")}</span>
                  <input type="email" required value={transferEmail}
                    onChange={(e) => setTransferEmail(e.target.value)} />
                </label>
                <button className="button" type="submit" disabled={busy}>{ph("Utwórz transfer własności")}</button>
              </form>
              {transferLink && (
                <p>
                  {ph("Link akceptacji (pokazywany raz):")}{" "}
                  <a href={transferLink}>{transferLink}</a>
                </p>
              )}
              {transfers.length > 0 && (
                <ul className="member-list">
                  {transfers.map((transfer) => (
                    <li key={transfer.id}>
                      <div>
                        <strong>{transfer.toEmail}</strong>
                        <span>
                          {transfer.status}
                          {transfer.expiresAt
                            ? `${ph("· ważne do")}${new Date(transfer.expiresAt).toLocaleDateString(currentPhraseLocale())}`
                            : ""}
                        </span>
                      </div>
                      {transfer.status === "pending" && (
                        <button className="button-danger" disabled={busy} onClick={() => void run(async () => {
                          await api(`/api/organizations/${organizationId}/transfer`, {
                            method: "POST",
                            body: JSON.stringify({ action: "cancel", transferId: transfer.id }),
                          });
                          return ph("Transfer anulowany.");
                        })}>
                          {ph("Anuluj transfer")}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {canManage && settings && (
            <section className="settings-card" aria-labelledby="policy-heading">
              <h2 id="policy-heading">{ph("Polityka bezpieczeństwa organizacji")}</h2>
              <form className="settings-grid" style={{ marginTop: 0 }} onSubmit={(event) => {
                event.preventDefault();
                void run(async () => {
                  await api(`/api/organizations/${organizationId}/auth-settings`, {
                    method: "PUT",
                    body: JSON.stringify(settings),
                  });
                  return ph("Ustawienia organizacji zapisane.");
                });
              }}>
                <label className="checkbox-field">
                  <input type="checkbox" checked={settings.requireMfaPrivileged}
                    onChange={(e) => setSettings({ ...settings, requireMfaPrivileged: e.target.checked })} />
                  <span>{ph("Wymagaj MFA dla właściciela i administratorów")}</span>
                </label>
                <label className="field">
                  <span>{ph("Okres łaski MFA (dni)")}</span>
                  <input type="number" min={0} max={90} value={settings.mfaGraceDays}
                    onChange={(e) => setSettings({ ...settings, mfaGraceDays: Number(e.target.value) })} />
                </label>
                <label className="checkbox-field">
                  <input type="checkbox" checked={settings.requireVerifiedEmailPrivileged}
                    onChange={(e) => setSettings({ ...settings, requireVerifiedEmailPrivileged: e.target.checked })} />
                  <span>{ph("Wymagaj zweryfikowanego adresu email dla ról uprzywilejowanych")}</span>
                </label>
                <label className="field">
                  <span>{ph("Limit miejsc (puste = bez limitu; wartość dla pakietu ustala właściciel produktu)")}</span>
                  <input type="number" min={1} value={settings.seatLimit ?? ""}
                    onChange={(e) => setSettings({
                      ...settings,
                      seatLimit: e.target.value === "" ? null : Number(e.target.value),
                    })} />
                </label>
                <div><button className="button" type="submit" disabled={busy}>{ph("Zapisz ustawienia")}</button></div>
              </form>
            </section>
          )}
        </div>
      )}
    </main>
  );
}
