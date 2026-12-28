import { useState } from "react";
import { EmptyState, ErrorState, LoadingState } from "../../components/StateViews.js";
import { useTranslate } from "../../i18n/index.js";
import type { SharedProject, SharedProjectOperations } from "../../api/sharedProjectOperations.js";
import type { AsyncResource } from "../mailbox/useAsyncResource.js";
import { SharedProjectRow } from "./SharedProjectRow.js";

interface Feedback {
  kind: "notice" | "error";
  text: string;
}

/**
 * The shared projects on the account page, each with what the caller's role allows. A project the caller no longer has
 * is left out at once, before the list was read again.
 */
export function SharedProjectsSection({
  projects,
  onRetry,
  operations,
  onChanged,
}: {
  projects: AsyncResource<SharedProject[]>;
  onRetry: () => void;
  operations: SharedProjectOperations;
  /** Something changed about the caller's shared projects: the list is to be read again. */
  onChanged: () => void;
}) {
  const t = useTranslate();
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [goneSpaceIds, setGoneSpaceIds] = useState<readonly string[]>([]);
  const listed =
    projects.status === "ready" ? projects.value.filter((project) => !goneSpaceIds.includes(project.spaceId)) : [];

  const onRemoved = (spaceId: string, notice: string) => {
    setGoneSpaceIds((current) => [...current, spaceId]);
    setFeedback({ kind: "notice", text: notice });
    onChanged();
  };

  const onRoleChanged = (message: string) => {
    setFeedback({ kind: "error", text: message });
    onChanged();
  };

  return (
    <section id="shared-projects" className="shared-projects">
      <h2>{t("sharedProjects.title")}</h2>
      <p>{t("sharedProjects.description")}</p>
      <a href="?page=project-invitations">{t("projectInvitations.title")}</a>
      {feedback ? <p role={feedback.kind === "error" ? "alert" : "status"}>{feedback.text}</p> : null}
      {projects.status === "loading" ? <LoadingState /> : null}
      {projects.status === "failed" ? <ErrorState error={projects.error} onRetry={onRetry} /> : null}
      {projects.status === "ready" && listed.length === 0 ? <EmptyState message={t("sharedProjects.empty")} /> : null}
      {listed.length > 0 ? (
        <ul>
          {listed.map((project) => (
            // A changed role is another set of controls, so the row starts afresh.
            <SharedProjectRow
              key={`${project.spaceId}:${project.role}`}
              project={project}
              operations={operations}
              onRemoved={(notice) => onRemoved(project.spaceId, notice)}
              onRoleChanged={onRoleChanged}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}
