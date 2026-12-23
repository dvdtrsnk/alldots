import { useState, type FormEvent } from "react";
import { ErrorState, LoadingState } from "../../components/StateViews.js";
import { useTranslate } from "../../i18n/index.js";
import { OperationError, toOperationError } from "../../api/genericOperations.js";
import { SpaceOwnershipPendingError, type AccountOperations } from "../../api/accountOperations.js";
import type { Space, SpaceOperations } from "../../api/spaceOperations.js";
import { useAsyncResource } from "../mailbox/useAsyncResource.js";
import { ExportSection } from "./ExportSection.js";

/**
 * The caller's own account page (issue #1083): the data export and self-deletion. Export requests
 * and the download links go through `operations`; deleting the account re-checks the password on
 * the server, and a success hands control to `onAccountDeleted`, which ends the session. The page
 * never touches `window.location` itself. `spaceOperations` names the caller's spaces: before the
 * password is entered, what the deletion does to them, and after a deletion refused because the
 * account still owns spaces with other members, those spaces.
 */
export function AccountPage({
  operations,
  spaceOperations,
  onAccountDeleted,
}: {
  operations: AccountOperations;
  spaceOperations: SpaceOperations;
  onAccountDeleted: () => void;
}) {
  const t = useTranslate();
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
      <DeleteSection operations={operations} spaceOperations={spaceOperations} onAccountDeleted={onAccountDeleted} />
    </section>
  );
}

function DeleteSection({
  operations,
  spaceOperations,
  onAccountDeleted,
}: {
  operations: AccountOperations;
  spaceOperations: SpaceOperations;
  onAccountDeleted: () => void;
}) {
  const t = useTranslate();
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [ownedSpaceIds, setOwnedSpaceIds] = useState<readonly string[] | null>(null);
  const [refusals, setRefusals] = useState(0);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPending(true);
    setMessage(null);
    setOwnedSpaceIds(null);
    try {
      await operations.deleteAccount(password);
    } catch (error) {
      setPending(false);
      setPassword("");
      if (error instanceof SpaceOwnershipPendingError) {
        setOwnedSpaceIds(error.spaceIds);
        setRefusals((count) => count + 1);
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
      {/* The spaces may have changed since they were read, so a refusal reads them again. */}
      <SpacesOfDeletion key={refusals} operations={spaceOperations} />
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
      {ownedSpaceIds ? <RefusedForSpaces spaceIds={ownedSpaceIds} operations={spaceOperations} /> : null}
    </section>
  );
}

interface OwnedSpaces {
  /** Owned without another active member; the server deletes them together with the account. */
  alone: Space[];
  /** Owned with other active members; the server refuses the deletion of the account while there is one. */
  shared: Space[];
}

async function readOwnedSpaces(operations: SpaceOperations): Promise<OwnedSpaces> {
  const owned = (await operations.listSpaces()).filter((space) => space.role === "owner");
  const read = await Promise.all(
    owned.map(async (space) => {
      const active = (await operations.listMembers(space.id)).filter((member) => member.state === "active");
      // The caller is an active member of a space they own, so a second active member is somebody else.
      return { space, shared: active.length > 1 };
    }),
  );
  return {
    alone: read.filter((entry) => !entry.shared).map((entry) => entry.space),
    shared: read.filter((entry) => entry.shared).map((entry) => entry.space),
  };
}

/**
 * What deleting the account does to spaces: the ones deleted with it, the ones that stand in its way and the ones of
 * other people. Until the caller's spaces and their members are read, and when one of those reads fails, it says the
 * same without names.
 */
function SpacesOfDeletion({ operations }: { operations: SpaceOperations }) {
  const t = useTranslate();
  const { resource } = useAsyncResource(() => readOwnedSpaces(operations), [operations]);
  const spacesLink = <a href="?page=spaces">{t("account.delete.spacesPending.open")}</a>;

  return (
    <div className="account-delete__spaces">
      {resource.status === "ready" ? (
        <>
          {resource.value.alone.length > 0 ? (
            <>
              <p>{t("account.delete.spaces.alone")}</p>
              <SpaceNames spaces={resource.value.alone} />
            </>
          ) : null}
          {resource.value.shared.length > 0 ? (
            <>
              <p>{t("account.delete.spaces.shared")}</p>
              <SpaceNames spaces={resource.value.shared} />
              {spacesLink}
            </>
          ) : null}
        </>
      ) : (
        <>
          <p>{t("account.delete.spaces.aloneUnnamed")}</p>
          <p>{t("account.delete.spaces.sharedUnnamed")}</p>
          {spacesLink}
        </>
      )}
      <p>{t("account.delete.spaces.joined")}</p>
    </div>
  );
}

function SpaceNames({ spaces }: { spaces: readonly Space[] }) {
  return (
    <ul>
      {spaces.map((space) => (
        <li key={space.id}>{space.name}</li>
      ))}
    </ul>
  );
}

/** The refusal of a deletion while spaces with other members are still owned: each space by name, and the way to manage them. */
function RefusedForSpaces({ spaceIds, operations }: { spaceIds: readonly string[]; operations: SpaceOperations }) {
  const t = useTranslate();
  const { resource, reload } = useAsyncResource(() => operations.listSpaces(), [operations]);

  return (
    <div role="alert">
      <p>{t("account.delete.spacesPending")}</p>
      {resource.status === "loading" ? <LoadingState /> : null}
      {resource.status === "failed" ? <ErrorState error={resource.error} onRetry={reload} /> : null}
      {resource.status === "ready" ? (
        <SpaceNames spaces={resource.value.filter((space) => spaceIds.includes(space.id))} />
      ) : null}
      <a href="?page=spaces">{t("account.delete.spacesPending.open")}</a>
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
