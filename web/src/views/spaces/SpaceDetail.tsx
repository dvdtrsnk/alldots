import { useEffect, useMemo, useState, type FormEvent } from "react";
import { ErrorState, LoadingState } from "../../components/StateViews.js";
import { useLocale, useTranslate } from "../../i18n/index.js";
import { formatDateTime } from "../../i18n/format.js";
import {
  SPACE_LOCALES,
  spaceFailureCode,
  type AssignableSpaceRole,
  type PendingSpaceInvitation,
  type Space,
  type SpaceLocale,
  type SpaceMember,
  type SpaceOperations,
  type SpaceProfilePatch,
} from "../../api/spaceOperations.js";
import type { TenantExportOperations } from "../../api/accountOperations.js";
import { ExportSection } from "../account/ExportSection.js";
import { CalendarFeedSection } from "./CalendarFeedSection.js";
import { ConfirmButton } from "./ConfirmButton.js";
import { spaceFailureMessage } from "./spaceFailureMessage.js";
import { useRefreshableResource } from "./useRefreshableResource.js";

const ASSIGNABLE_ROLES: readonly AssignableSpaceRole[] = ["editor", "viewer"];

/**
 * Runs one write of the open space and resolves whether it succeeded. After a success that keeps
 * the caller in the space, the space, its members and its invitations are read again.
 */
type Write = (action: () => Promise<unknown>, options?: { notice?: string; leaves?: boolean }) => Promise<boolean>;

interface Feedback {
  kind: "notice" | "error";
  text: string;
}

/**
 * One space as the caller sees it. The owner edits the profile, invites, manages the members,
 * exports and deletes the space; any other member reads the profile and the members and can leave. Every member
 * keeps their own calendar feed link.
 */
export function SpaceDetail({
  space,
  operations,
  onChanged,
  onGone,
}: {
  space: Space;
  operations: SpaceOperations;
  /** Reads the list of spaces again. */
  onChanged: () => void;
  /** The caller no longer has this space: the page returns to the list, showing `message` when given. */
  onGone: (message?: string) => void;
}) {
  const t = useTranslate();
  const isOwner = space.role === "owner";
  const members = useRefreshableResource(() => operations.listMembers(space.id), [operations, space.id]);
  const invitations = useRefreshableResource(
    () => (isOwner ? operations.listInvitations(space.id) : Promise.resolve([])),
    [operations, space.id, isOwner],
  );
  const exports = useMemo<TenantExportOperations>(
    () => ({
      listExports: () => operations.listExports(space.id),
      requestExport: () => operations.requestExport(space.id),
      exportDownloadUrl: (exportId) => operations.exportDownloadUrl(space.id, exportId),
    }),
    [operations, space.id],
  );
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const membersGone = members.resource.status === "failed" && spaceFailureCode(members.resource.error) === "not_found";
  useEffect(() => {
    if (membersGone) onGone(t("spaces.failure.notFound"));
  }, [membersGone, onGone, t]);

  const write: Write = async (action, options = {}) => {
    setBusy(true);
    setFeedback(null);
    try {
      await action();
    } catch (error) {
      setBusy(false);
      if (spaceFailureCode(error) === "not_found") {
        onGone(spaceFailureMessage(error, t));
      } else {
        setFeedback({ kind: "error", text: spaceFailureMessage(error, t) });
      }
      return false;
    }
    setBusy(false);
    if (options.leaves) {
      onGone();
      return true;
    }
    if (options.notice) setFeedback({ kind: "notice", text: options.notice });
    onChanged();
    members.reload();
    invitations.reload();
    return true;
  };

  return (
    <section className="space-detail" aria-label={space.name}>
      <h2>{space.name}</h2>
      {feedback ? <p role={feedback.kind === "error" ? "alert" : "status"}>{feedback.text}</p> : null}

      <ProfileSection space={space} operations={operations} busy={busy} write={write} />

      <section className="space-members">
        <h3>{t("spaces.members.title")}</h3>
        {members.resource.status === "loading" ? <LoadingState /> : null}
        {members.resource.status === "failed" ? (
          <ErrorState error={members.resource.error} onRetry={members.reload} />
        ) : null}
        {members.resource.status === "ready" ? (
          <ul>
            {members.resource.value
              .filter((member) => member.state === "active")
              .map((member) => (
                <MemberRow
                  key={member.userId}
                  member={member}
                  space={space}
                  operations={operations}
                  canManage={isOwner}
                  busy={busy}
                  write={write}
                />
              ))}
          </ul>
        ) : null}
      </section>

      <CalendarFeedSection spaceId={space.id} operations={operations} />

      {isOwner ? (
        <>
          <InviteSection space={space} operations={operations} busy={busy} write={write} />
          <PendingInvitations
            resource={invitations.resource}
            reload={invitations.reload}
            space={space}
            operations={operations}
            busy={busy}
            write={write}
          />
          <ExportSection
            operations={exports}
            heading="h3"
            description={t("spaces.exports.description")}
            requestFailureMessage={(error) => spaceFailureMessage(error, t)}
          />
          <DeleteSection space={space} operations={operations} busy={busy} write={write} />
        </>
      ) : (
        <section className="space-leave">
          <h3>{t("spaces.leave.title")}</h3>
          <ConfirmButton
            label={t("spaces.leave.button")}
            prompt={t("spaces.leave.confirm", { name: space.name })}
            confirmLabel={t("spaces.leave.confirmAction")}
            disabled={busy}
            onConfirm={() => void write(() => operations.leaveSpace(space.id), { leaves: true })}
          />
        </section>
      )}
    </section>
  );
}

/**
 * The value of a form field that starts from the server's. A read that brings another server value replaces what the
 * field holds; one that brings the same value keeps it, unsaved text included.
 */
function useServerField<T>(serverValue: T) {
  const [value, setValue] = useState(serverValue);
  const [lastServerValue, setLastServerValue] = useState(serverValue);
  if (lastServerValue !== serverValue) {
    setLastServerValue(serverValue);
    setValue(serverValue);
  }
  return [value, setValue] as const;
}

function ProfileSection({
  space,
  operations,
  busy,
  write,
}: {
  space: Space;
  operations: SpaceOperations;
  busy: boolean;
  write: Write;
}) {
  const t = useTranslate();
  const [name, setName] = useServerField(space.name);
  const [timezone, setTimezone] = useServerField(space.timezone);
  const [locale, setLocale] = useServerField(space.locale);

  if (space.role !== "owner") {
    return (
      <section className="space-profile">
        <h3>{t("spaces.profile.title")}</h3>
        <dl>
          <dt>{t("spaces.profile.name")}</dt>
          <dd>{space.name}</dd>
          <dt>{t("spaces.profile.timezone")}</dt>
          <dd>{space.timezone}</dd>
          <dt>{t("spaces.profile.locale")}</dt>
          <dd>{t(`spaces.locale.${space.locale}`)}</dd>
        </dl>
      </section>
    );
  }

  const trimmedName = name.trim();
  const patch: SpaceProfilePatch = {};
  if (trimmedName !== space.name) patch.name = trimmedName;
  if (timezone.trim() !== space.timezone) patch.timezone = timezone.trim();
  if (locale !== space.locale) patch.locale = locale;
  const unchanged = Object.keys(patch).length === 0;

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void write(() => operations.updateSpace(space.id, patch), { notice: t("spaces.profile.saved") });
  };

  return (
    <section className="space-profile">
      <h3>{t("spaces.profile.title")}</h3>
      <form onSubmit={onSubmit}>
        <label>
          {t("spaces.profile.name")}
          <input type="text" required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <label>
          {t("spaces.profile.timezone")}
          <input type="text" required value={timezone} onChange={(event) => setTimezone(event.target.value)} />
        </label>
        <label>
          {t("spaces.profile.locale")}
          <select value={locale} onChange={(event) => setLocale(toSpaceLocale(event.target.value, space.locale))}>
            {SPACE_LOCALES.map((option) => (
              <option key={option} value={option}>
                {t(`spaces.locale.${option}`)}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="button" disabled={busy || unchanged}>
          {t("spaces.profile.save")}
        </button>
      </form>
    </section>
  );
}

function MemberRow({
  member,
  space,
  operations,
  canManage,
  busy,
  write,
}: {
  member: SpaceMember;
  space: Space;
  operations: SpaceOperations;
  canManage: boolean;
  busy: boolean;
  write: Write;
}) {
  const t = useTranslate();
  const name = member.displayName ?? member.email;
  const manageable = canManage && member.role !== "owner";

  return (
    <li className="space-members__row">
      <span>{name}</span>{" "}
      {manageable ? (
        <>
          <select
            aria-label={t("spaces.members.roleOf", { name })}
            value={member.role}
            disabled={busy}
            onChange={(event) => {
              const role = toAssignableRole(event.target.value);
              if (role !== null) void write(() => operations.changeMemberRole(space.id, member.userId, role));
            }}
          >
            {ASSIGNABLE_ROLES.map((role) => (
              <option key={role} value={role}>
                {t(`spaces.role.${role}`)}
              </option>
            ))}
          </select>{" "}
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => void write(() => operations.removeMember(space.id, member.userId))}
          >
            {t("spaces.members.remove", { name })}
          </button>{" "}
          <ConfirmButton
            label={t("spaces.members.makeOwner", { name })}
            prompt={t("spaces.transfer.confirm", { name })}
            confirmLabel={t("spaces.transfer.confirmAction")}
            disabled={busy}
            onConfirm={() => void write(() => operations.transferOwnership(space.id, member.userId))}
          />
        </>
      ) : (
        <span>{t(`spaces.role.${member.role}`)}</span>
      )}
    </li>
  );
}

function InviteSection({
  space,
  operations,
  busy,
  write,
}: {
  space: Space;
  operations: SpaceOperations;
  busy: boolean;
  write: Write;
}) {
  const t = useTranslate();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<AssignableSpaceRole>("editor");

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const address = email.trim();
    const sent = await write(() => operations.inviteMember(space.id, address, role), {
      notice: t("spaces.invite.sent", { email: address }),
    });
    if (sent) setEmail("");
  };

  return (
    <section className="space-invite">
      <h3>{t("spaces.invite.title")}</h3>
      <form onSubmit={onSubmit}>
        <label>
          {t("spaces.invite.email")}
          <input type="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
        </label>
        <label>
          {t("spaces.invite.role")}
          <select value={role} onChange={(event) => setRole(toAssignableRole(event.target.value) ?? role)}>
            {ASSIGNABLE_ROLES.map((option) => (
              <option key={option} value={option}>
                {t(`spaces.role.${option}`)}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="button" disabled={busy}>
          {t("spaces.invite.submit")}
        </button>
      </form>
    </section>
  );
}

function PendingInvitations({
  resource,
  reload,
  space,
  operations,
  busy,
  write,
}: {
  resource: ReturnType<typeof useRefreshableResource<PendingSpaceInvitation[]>>["resource"];
  reload: () => void;
  space: Space;
  operations: SpaceOperations;
  busy: boolean;
  write: Write;
}) {
  const t = useTranslate();
  const locale = useLocale();

  return (
    <section className="space-invitations">
      <h3>{t("spaces.invitations.title")}</h3>
      {resource.status === "loading" ? <LoadingState /> : null}
      {resource.status === "failed" ? <ErrorState error={resource.error} onRetry={reload} /> : null}
      {resource.status === "ready" && resource.value.length === 0 ? <p>{t("spaces.invitations.empty")}</p> : null}
      {resource.status === "ready" && resource.value.length > 0 ? (
        <ul>
          {resource.value.map((invitation) => (
            <li key={invitation.id}>
              <span>
                {t("spaces.invitations.entry", {
                  email: invitation.email,
                  role: t(`spaces.role.${invitation.role}`),
                  when: formatDateTime(locale, invitation.expiresAt),
                })}
              </span>{" "}
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => void write(() => operations.revokeInvitation(space.id, invitation.id))}
              >
                {t("spaces.invitations.revoke", { email: invitation.email })}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function DeleteSection({
  space,
  operations,
  busy,
  write,
}: {
  space: Space;
  operations: SpaceOperations;
  busy: boolean;
  write: Write;
}) {
  const t = useTranslate();
  const [typedName, setTypedName] = useState("");

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void write(() => operations.deleteSpace(space.id, typedName), { leaves: true });
  };

  return (
    <section className="space-delete">
      <h3>{t("spaces.delete.title")}</h3>
      <p>{t("spaces.delete.warning")}</p>
      <form onSubmit={onSubmit}>
        <label>
          {t("spaces.delete.name", { name: space.name })}
          <input type="text" value={typedName} onChange={(event) => setTypedName(event.target.value)} />
        </label>
        <button type="submit" className="button" disabled={busy || typedName !== space.name}>
          {t("spaces.delete.submit")}
        </button>
      </form>
    </section>
  );
}

function toAssignableRole(value: string): AssignableSpaceRole | null {
  return ASSIGNABLE_ROLES.find((role) => role === value) ?? null;
}

function toSpaceLocale(value: string, fallback: SpaceLocale): SpaceLocale {
  return SPACE_LOCALES.find((locale) => locale === value) ?? fallback;
}
