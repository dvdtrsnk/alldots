import { useEffect, useMemo, useState } from "react";
import { ErrorState, LoadingState } from "../../components/StateViews.js";
import { useTranslate } from "../../i18n/index.js";
import type { TenantExportOperations } from "../../api/accountOperations.js";
import {
  sharedProjectFailureCode,
  type SharedProject,
  type SharedProjectOperations,
} from "../../api/sharedProjectOperations.js";
import { ExportSection } from "../account/ExportSection.js";
import { ConfirmButton } from "./ConfirmButton.js";
import { sharedProjectFailureMessage } from "./sharedProjectFailureMessage.js";
import { useProjectSharing } from "./useProjectSharing.js";

interface RowProps {
  project: SharedProject;
  operations: SharedProjectOperations;
  /** The caller no longer has this shared project: the row goes and the section says `notice`. */
  onRemoved: (notice: string) => void;
  /** The caller's role changed elsewhere, so a call was refused with `message`: the list is read again. */
  onRoleChanged: (message: string) => void;
}

/** One shared project: its owner ends the sharing and exports it, anyone else leaves it. */
export function SharedProjectRow(props: RowProps) {
  const t = useTranslate();
  const { project } = props;

  return (
    <li>
      <h3>{project.name}</h3>
      <p>{t(`sharedProjects.role.${project.role}`)}</p>
      {project.role === "owner" ? <OwnerControls {...props} /> : <MemberControls {...props} />}
    </li>
  );
}

/**
 * Runs one write of the row. A refusal that changes what the caller has goes to the section, every other failure stays
 * at the row as `error`.
 */
function useRowWrite({ project, onRemoved, onRoleChanged }: RowProps) {
  const t = useTranslate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const write = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setBusy(false);
      const code = sharedProjectFailureCode(failure);
      if (code === "not_found") {
        onRemoved(t("sharedProjects.gone", { project: project.name }));
      } else if (code === "project_not_shared") {
        onRemoved(t("sharedProjects.ended", { project: project.name }));
      } else if (code === "space_owner_required" || code === "space_owner_cannot_leave") {
        onRoleChanged(sharedProjectFailureMessage(failure, t));
      } else {
        setError(sharedProjectFailureMessage(failure, t));
      }
      return;
    }
    setBusy(false);
  };

  return { busy, error, write };
}

function MemberControls(props: RowProps) {
  const t = useTranslate();
  const { project, operations, onRemoved } = props;
  const { busy, error, write } = useRowWrite(props);
  const name = project.name;

  return (
    <>
      <ConfirmButton
        label={t("sharedProjects.leave.button", { project: name })}
        prompt={t("sharedProjects.leave.confirm", { project: name })}
        confirmLabel={t("sharedProjects.leave.confirmAction")}
        disabled={busy}
        onConfirm={() =>
          void write(async () => {
            await operations.leaveProject(project.spaceId);
            onRemoved(t("sharedProjects.left", { project: name }));
          })
        }
      />
      {error ? <p role="alert">{error}</p> : null}
    </>
  );
}

function OwnerControls(props: RowProps) {
  const t = useTranslate();
  const { project, operations, onRemoved } = props;
  const { resource, reload, show } = useProjectSharing(operations, project.projectId);
  const { busy, error, write } = useRowWrite(props);
  const [exporting, setExporting] = useState(false);
  const name = project.name;

  const state = resource.status === "ready" ? resource.value : null;
  const gone = resource.status === "failed" && sharedProjectFailureCode(resource.error) === "not_found";
  useEffect(() => {
    if (state === "none") onRemoved(t("sharedProjects.ended", { project: name }));
    else if (gone) onRemoved(t("sharedProjects.gone", { project: name }));
  }, [state, gone, name, onRemoved, t]);

  if (resource.status === "loading" || state === "preparing") return <LoadingState />;
  if (resource.status === "failed") return gone ? null : <ErrorState error={resource.error} onRetry={reload} />;
  if (state === "none") return null;
  if (state === "ending") return <p role="status">{t("sharedProjects.end.running")}</p>;

  return (
    <>
      {state === "failed" ? <p role="alert">{t("sharedProjects.end.failed")}</p> : null}
      <ConfirmButton
        label={t("sharedProjects.end.button", { project: name })}
        prompt={t("sharedProjects.end.confirm", { project: name })}
        confirmLabel={t("sharedProjects.end.confirmAction")}
        disabled={busy}
        onConfirm={() => void write(async () => show(await operations.endSharing(project.projectId)))}
      />
      {error ? <p role="alert">{error}</p> : null}
      <button type="button" className="button" aria-expanded={exporting} onClick={() => setExporting((open) => !open)}>
        {t("sharedProjects.exports.button", { project: name })}
      </button>
      {exporting ? <ProjectExports spaceId={project.spaceId} operations={operations} /> : null}
    </>
  );
}

function ProjectExports({ spaceId, operations }: { spaceId: string; operations: SharedProjectOperations }) {
  const t = useTranslate();
  const bound = useMemo<TenantExportOperations>(
    () => ({
      listExports: () => operations.listExports(spaceId),
      requestExport: () => operations.requestExport(spaceId),
      exportDownloadUrl: (exportId) => operations.exportDownloadUrl(spaceId, exportId),
    }),
    [operations, spaceId],
  );

  return (
    <ExportSection
      operations={bound}
      heading="h4"
      description={t("sharedProjects.exports.description")}
      requestFailureMessage={(error) => sharedProjectFailureMessage(error, t)}
    />
  );
}
