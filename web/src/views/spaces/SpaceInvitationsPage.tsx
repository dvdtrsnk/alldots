import { useState } from "react";
import { EmptyState, ErrorState, LoadingState } from "../../components/StateViews.js";
import { useLocale, useTranslate } from "../../i18n/index.js";
import { formatDateTime } from "../../i18n/format.js";
import { spaceFailureCode, type OwnSpaceInvitation, type SpaceOperations } from "../../api/spaceOperations.js";
import { useAsyncResource } from "../mailbox/useAsyncResource.js";
import { spaceFailureMessage } from "./spaceFailureMessage.js";

/**
 * The invitations addressed to the caller, each answered with accept or decline. An invitation the
 * server no longer knows (404) is removed from the list and reported as no longer available.
 */
export function SpaceInvitationsPage({ operations }: { operations: SpaceOperations }) {
  const t = useTranslate();
  const { resource, reload } = useAsyncResource(() => operations.listOwnInvitations(), [operations]);

  return (
    <section className="space-invitations-page">
      <h1>{t("spaceInvitations.title")}</h1>
      {resource.status === "loading" ? <LoadingState /> : null}
      {resource.status === "failed" ? <ErrorState error={resource.error} onRetry={reload} /> : null}
      {resource.status === "ready" ? <InvitationList initial={resource.value} operations={operations} /> : null}
    </section>
  );
}

function InvitationList({ initial, operations }: { initial: OwnSpaceInvitation[]; operations: SpaceOperations }) {
  const t = useTranslate();
  const [goneIds, setGoneIds] = useState<readonly string[]>([]);
  const invitations = initial.filter((invitation) => !goneIds.includes(invitation.id));

  return (
    <>
      {goneIds.length > 0 ? <p role="status">{t("spaceInvitations.gone")}</p> : null}
      {invitations.length === 0 && goneIds.length === 0 ? <EmptyState message={t("spaceInvitations.empty")} /> : null}
      <ul>
        {invitations.map((invitation) => (
          <InvitationRow
            key={invitation.id}
            invitation={invitation}
            operations={operations}
            onGone={() => setGoneIds((current) => [...current, invitation.id])}
          />
        ))}
      </ul>
    </>
  );
}

type Outcome = "pending" | "accepted" | "declined";

function InvitationRow({
  invitation,
  operations,
  onGone,
}: {
  invitation: OwnSpaceInvitation;
  operations: SpaceOperations;
  onGone: () => void;
}) {
  const t = useTranslate();
  const locale = useLocale();
  const [outcome, setOutcome] = useState<Outcome>("pending");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const answer = async (action: () => Promise<void>, next: Outcome) => {
    setBusy(true);
    setMessage(null);
    try {
      await action();
    } catch (error) {
      setBusy(false);
      if (spaceFailureCode(error) === "not_found") {
        onGone();
        return;
      }
      setMessage(spaceFailureMessage(error, t));
      return;
    }
    setBusy(false);
    setOutcome(next);
  };

  if (outcome === "accepted") {
    return (
      <li>
        <span>{t("spaceInvitations.accepted", { space: invitation.spaceName })}</span>{" "}
        <a href="?page=spaces">{t("spaceInvitations.openSpaces")}</a>
      </li>
    );
  }
  if (outcome === "declined") {
    return <li>{t("spaceInvitations.declined", { space: invitation.spaceName })}</li>;
  }
  return (
    <li>
      <span>
        {t("spaceInvitations.entry", {
          inviter: invitation.inviterName,
          space: invitation.spaceName,
          role: t(`spaces.role.${invitation.role}`),
        })}
      </span>{" "}
      <span>{t("spaceInvitations.expires", { when: formatDateTime(locale, invitation.expiresAt) })}</span>{" "}
      <button
        type="button"
        className="button"
        disabled={busy}
        onClick={() => void answer(() => operations.acceptInvitation(invitation.id), "accepted")}
      >
        {t("spaceInvitations.accept", { space: invitation.spaceName })}
      </button>{" "}
      <button
        type="button"
        className="button"
        disabled={busy}
        onClick={() => void answer(() => operations.declineInvitation(invitation.id), "declined")}
      >
        {t("spaceInvitations.decline", { space: invitation.spaceName })}
      </button>
      {message ? <p role="alert">{message}</p> : null}
    </li>
  );
}
