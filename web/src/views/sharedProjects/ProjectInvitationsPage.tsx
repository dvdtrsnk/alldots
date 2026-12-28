import { useState } from "react";
import { EmptyState, ErrorState, LoadingState } from "../../components/StateViews.js";
import { useLocale, useTranslate } from "../../i18n/index.js";
import { formatDateTime } from "../../i18n/format.js";
import {
  sharedProjectFailureCode,
  type ProjectInvitation,
  type SharedProjectOperations,
} from "../../api/sharedProjectOperations.js";
import { useAsyncResource } from "../mailbox/useAsyncResource.js";
import { sharedProjectFailureMessage } from "./sharedProjectFailureMessage.js";

/**
 * The invitations addressed to the caller, each answered with accept or decline. An invitation the
 * server no longer knows (404) is removed from the list and reported as no longer available.
 */
export function ProjectInvitationsPage({ operations }: { operations: SharedProjectOperations }) {
  const t = useTranslate();
  const { resource, reload } = useAsyncResource(() => operations.listInvitations(), [operations]);

  return (
    <section className="project-invitations-page">
      <h1>{t("projectInvitations.title")}</h1>
      {resource.status === "loading" ? <LoadingState /> : null}
      {resource.status === "failed" ? <ErrorState error={resource.error} onRetry={reload} /> : null}
      {resource.status === "ready" ? <InvitationList initial={resource.value} operations={operations} /> : null}
    </section>
  );
}

function InvitationList({
  initial,
  operations,
}: {
  initial: ProjectInvitation[];
  operations: SharedProjectOperations;
}) {
  const t = useTranslate();
  const [goneIds, setGoneIds] = useState<readonly string[]>([]);
  const invitations = initial.filter((invitation) => !goneIds.includes(invitation.id));

  return (
    <>
      {goneIds.length > 0 ? <p role="status">{t("projectInvitations.gone")}</p> : null}
      {invitations.length === 0 && goneIds.length === 0 ? <EmptyState message={t("projectInvitations.empty")} /> : null}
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
  invitation: ProjectInvitation;
  operations: SharedProjectOperations;
  onGone: () => void;
}) {
  const t = useTranslate();
  const locale = useLocale();
  const [outcome, setOutcome] = useState<Outcome>("pending");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const project = invitation.project.name;

  const answer = async (action: () => Promise<void>, next: Outcome) => {
    setBusy(true);
    setMessage(null);
    try {
      await action();
    } catch (error) {
      setBusy(false);
      if (sharedProjectFailureCode(error) === "not_found") {
        onGone();
        return;
      }
      setMessage(sharedProjectFailureMessage(error, t));
      return;
    }
    setBusy(false);
    setOutcome(next);
  };

  if (outcome === "accepted") {
    return <li>{t("projectInvitations.accepted", { project })}</li>;
  }
  if (outcome === "declined") {
    return <li>{t("projectInvitations.declined", { project })}</li>;
  }
  return (
    <li>
      <span>{t("projectInvitations.entry", { inviter: invitation.inviterName, project })}</span>{" "}
      <span>{t(`sharedProjects.role.${invitation.role}`)}</span>{" "}
      <span>{t("projectInvitations.expires", { when: formatDateTime(locale, invitation.expiresAt) })}</span>{" "}
      <button
        type="button"
        className="button"
        disabled={busy}
        onClick={() => void answer(() => operations.acceptInvitation(invitation.id), "accepted")}
      >
        {t("projectInvitations.accept", { project })}
      </button>{" "}
      <button
        type="button"
        className="button"
        disabled={busy}
        onClick={() => void answer(() => operations.declineInvitation(invitation.id), "declined")}
      >
        {t("projectInvitations.decline", { project })}
      </button>
      {message ? <p role="alert">{message}</p> : null}
    </li>
  );
}
