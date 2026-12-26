import { useState, type FormEvent } from "react";
import { useTranslate } from "../../i18n/index.js";
import { OperationError, toOperationError } from "../../api/genericOperations.js";
import { SpaceOwnershipPendingError, type AccountOperations } from "../../api/accountOperations.js";
import type { SharedProject, SharedProjectOperations } from "../../api/sharedProjectOperations.js";
import { useAsyncResource, type AsyncResource } from "../mailbox/useAsyncResource.js";
import { SharedProjectsSection } from "../sharedProjects/SharedProjectsSection.js";
import { useRefreshableResource } from "../sharedProjects/useRefreshableResource.js";
import { ExportSection } from "./ExportSection.js";

/**
 * The caller's own account page: the data export, the shared projects and self-deletion. Export requests
 * and the download links go through `operations`; deleting the account re-checks the password on
 * the server, and a success hands control to `onAccountDeleted`, which ends the session. The page
 * never touches `window.location` itself. `sharedProjectOperations` serves the shared projects: before the
 * password is entered the page says what the deletion does to them, and after a deletion refused because the
 * caller still shares projects with other members it names those projects.
 */
export function AccountPage({
  operations,
  sharedProjectOperations,
  onAccountDeleted,
}: {
  operations: AccountOperations;
  sharedProjectOperations: SharedProjectOperations;
  onAccountDeleted: () => void;
}) {
  const t = useTranslate();
  const { resource: projects, reload } = useRefreshableResource(
    () => sharedProjectOperations.listSharedProjects(),
    [sharedProjectOperations],
  );
  const [refusedSpaceIds, setRefusedSpaceIds] = useState<readonly string[] | null>(null);

  const onChanged = () => {
    setRefusedSpaceIds(null);
    reload();
  };

  return (
    <section className="account-page">
      <ExportSection
        operations={operations}
        heading="h2"
        description={t("account.exports.description")}
        requestFailureMessage={(error) =>
          t("account.exports.requestFailed", { message: toOperationError(error).message })
        }
      />
      <SharedProjectsSection
        projects={projects}
        onRetry={reload}
        operations={sharedProjectOperations}
        onChanged={onChanged}
      />
      <DeleteSection
        operations={operations}
        sharedProjectOperations={sharedProjectOperations}
        projects={projects}
        refusedSpaceIds={refusedSpaceIds}
        onAttempt={() => setRefusedSpaceIds(null)}
        onRefused={(spaceIds) => {
          setRefusedSpaceIds(spaceIds);
          // The projects may have changed since they were read, so a refusal reads them again.
          reload();
        }}
        onAccountDeleted={onAccountDeleted}
      />
    </section>
  );
}

function DeleteSection({
  operations,
  sharedProjectOperations,
  projects,
  refusedSpaceIds,
  onAttempt,
  onRefused,
  onAccountDeleted,
}: {
  operations: AccountOperations;
  sharedProjectOperations: SharedProjectOperations;
  projects: AsyncResource<SharedProject[]>;
  refusedSpaceIds: readonly string[] | null;
  onAttempt: () => void;
  onRefused: (spaceIds: readonly string[]) => void;
  onAccountDeleted: () => void;
}) {
  const t = useTranslate();
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPending(true);
    setMessage(null);
    onAttempt();
    try {
      await operations.deleteAccount(password);
    } catch (error) {
      setPending(false);
      setPassword("");
      if (error instanceof SpaceOwnershipPendingError) {
        onRefused(error.spaceIds);
      } else {
        setMessage(deleteFailureMessage(error, t));
      }
      return;
    }
    // The session ends with this call; the page is not shown again, so the pending flag is left set.
    onAccountDeleted();
  };

  return (
    <section className="account-delete">
      <h2>{t("account.delete.title")}</h2>
      <p>{t("account.delete.warning")}</p>
      <ProjectsOfDeletion projects={projects} operations={sharedProjectOperations} />
      <form onSubmit={onSubmit}>
        <label>
          {t("account.delete.password")}
          <input
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        <button type="submit" className="button" disabled={pending}>
          {t("account.delete.submit")}
        </button>
      </form>
      {message ? <p role="alert">{message}</p> : null}
      {refusedSpaceIds ? <RefusedForProjects spaceIds={refusedSpaceIds} projects={projects} /> : null}
    </section>
  );
}

interface OwnProjects {
  /** Without another active member; the server deletes them together with the account. */
  alone: SharedProject[];
  /** With other active members; the server refuses the deletion of the account while there is one. */
  shared: SharedProject[];
}

async function readOwnProjects(
  operations: SharedProjectOperations,
  projects: readonly SharedProject[],
): Promise<OwnProjects> {
  const own = projects.filter((project) => project.role === "owner");
  const read = await Promise.all(
    own.map(async (project) => {
      const active = (await operations.listMembers(project.spaceId)).filter((member) => member.state === "active");
      // The caller is an active member of a project they own, so a second active member is somebody else.
      return { project, shared: active.length > 1 };
    }),
  );
  return {
    alone: read.filter((entry) => !entry.shared).map((entry) => entry.project),
    shared: read.filter((entry) => entry.shared).map((entry) => entry.project),
  };
}

/**
 * What deleting the account does to shared projects: the own ones deleted with it, the own ones that stand in its way
 * and the ones of other people. Until the list and the members of the own projects are read, and when one of those
 * reads fails, it says the same without names.
 */
function ProjectsOfDeletion({
  projects,
  operations,
}: {
  projects: AsyncResource<SharedProject[]>;
  operations: SharedProjectOperations;
}) {
  const t = useTranslate();
  const list = projects.status === "ready" ? projects.value : null;
  const { resource } = useAsyncResource(
    () => (list === null ? Promise.resolve(null) : readOwnProjects(operations, list)),
    [operations, list],
  );
  const own = resource.status === "ready" ? resource.value : null;
  const projectsLink = <a href="#shared-projects">{t("account.delete.projectsPending.open")}</a>;

  return (
    <div className="account-delete__projects">
      {own ? (
        <>
          {own.alone.length > 0 ? (
            <>
              <p>{t("account.delete.projects.alone")}</p>
              <ProjectNames projects={own.alone} />
            </>
          ) : null}
          {own.shared.length > 0 ? (
            <>
              <p>{t("account.delete.projects.shared")}</p>
              <ProjectNames projects={own.shared} />
              {projectsLink}
            </>
          ) : null}
        </>
      ) : (
        <>
          <p>{t("account.delete.projects.aloneUnnamed")}</p>
          <p>{t("account.delete.projects.sharedUnnamed")}</p>
          {projectsLink}
        </>
      )}
      <p>{t("account.delete.projects.joined")}</p>
    </div>
  );
}

function ProjectNames({ projects }: { projects: readonly SharedProject[] }) {
  return (
    <ul>
      {projects.map((project) => (
        <li key={project.spaceId}>{project.name}</li>
      ))}
    </ul>
  );
}

/** The refusal of a deletion while projects with other members are still shared: each by name, and the way to them. */
function RefusedForProjects({
  spaceIds,
  projects,
}: {
  spaceIds: readonly string[];
  projects: AsyncResource<SharedProject[]>;
}) {
  const t = useTranslate();
  const refused = projects.status === "ready" ? projects.value.filter((p) => spaceIds.includes(p.spaceId)) : [];

  return (
    <div role="alert">
      <p>{t("account.delete.projectsPending")}</p>
      <ProjectNames projects={refused} />
      <a href="#shared-projects">{t("account.delete.projectsPending.open")}</a>
    </div>
  );
}

/** Maps a refused deletion to its message: a wrong password (403), the last admin (409), or anything else. */
function deleteFailureMessage(error: unknown, t: ReturnType<typeof useTranslate>): string {
  if (error instanceof OperationError && error.status === 403) return t("account.delete.wrongPassword");
  const message = toOperationError(error).message;
  if (message === "last_admin") return t("account.delete.lastAdmin");
  return t("account.delete.failed", { message });
}
