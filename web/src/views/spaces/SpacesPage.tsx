import { useState, type FormEvent } from "react";
import { ErrorState, LoadingState, EmptyState } from "../../components/StateViews.js";
import { useTranslate } from "../../i18n/index.js";
import type { SpaceOperations } from "../../api/spaceOperations.js";
import { SpaceDetail } from "./SpaceDetail.js";
import { spaceFailureMessage } from "./spaceFailureMessage.js";
import { useRefreshableResource } from "./useRefreshableResource.js";

/**
 * The caller's spaces: the list with the caller's role in each, a form that creates a space, and the
 * chosen space's profile, members and invitations below them. After every write the list and the
 * chosen space are read again; a space the list no longer holds (left, removed, deleted) leaves the
 * page on the list.
 */
export function SpacesPage({ operations }: { operations: SpaceOperations }) {
  const t = useTranslate();
  const { resource, reload } = useRefreshableResource(() => operations.listSpaces(), [operations]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const selected =
    resource.status === "ready" ? (resource.value.find((space) => space.id === selectedId) ?? null) : null;

  const onGone = (message?: string) => {
    setSelectedId(null);
    setNotice(message ?? null);
    reload();
  };

  return (
    <section className="spaces-page">
      <h1>{t("spaces.title")}</h1>
      {notice ? <p role="status">{notice}</p> : null}

      <section className="spaces-list">
        <h2>{t("spaces.list.title")}</h2>
        {resource.status === "loading" ? <LoadingState /> : null}
        {resource.status === "failed" ? <ErrorState error={resource.error} onRetry={reload} /> : null}
        {resource.status === "ready" && resource.value.length === 0 ? (
          <EmptyState message={t("spaces.list.empty")} />
        ) : null}
        {resource.status === "ready" && resource.value.length > 0 ? (
          <ul>
            {resource.value.map((space) => (
              <li key={space.id}>
                <button
                  type="button"
                  className="button"
                  aria-pressed={space.id === selectedId}
                  onClick={() => {
                    setSelectedId(space.id);
                    setNotice(null);
                  }}
                >
                  {space.name}
                </button>{" "}
                <span>{t(`spaces.role.${space.role}`)}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <CreateSpaceForm
        operations={operations}
        onCreated={(spaceId) => {
          setSelectedId(spaceId);
          setNotice(null);
          reload();
        }}
      />

      {selected ? (
        <SpaceDetail key={selected.id} space={selected} operations={operations} onChanged={reload} onGone={onGone} />
      ) : null}
    </section>
  );
}

function CreateSpaceForm({
  operations,
  onCreated,
}: {
  operations: SpaceOperations;
  onCreated: (spaceId: string) => void;
}) {
  const t = useTranslate();
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPending(true);
    setMessage(null);
    try {
      const space = await operations.createSpace(name.trim());
      setName("");
      onCreated(space.id);
    } catch (error) {
      setMessage(spaceFailureMessage(error, t));
    } finally {
      setPending(false);
    }
  };

  return (
    <section className="spaces-create">
      <h2>{t("spaces.create.title")}</h2>
      <form onSubmit={onSubmit}>
        <label>
          {t("spaces.create.name")}
          <input type="text" required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <button type="submit" className="button" disabled={pending || name.trim() === ""}>
          {t("spaces.create.submit")}
        </button>
      </form>
      {message ? <p role="alert">{message}</p> : null}
    </section>
  );
}
