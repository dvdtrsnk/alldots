import { useState } from "react";
import { ErrorState, LoadingState } from "../../components/StateViews.js";
import { useLocale, useTranslate } from "../../i18n/index.js";
import { formatDateTime } from "../../i18n/format.js";
import type { SpaceOperations } from "../../api/spaceOperations.js";
import { ConfirmButton } from "./ConfirmButton.js";
import { spaceFailureMessage } from "./spaceFailureMessage.js";
import { useRefreshableResource } from "./useRefreshableResource.js";

type Feedback = { kind: "notice" | "error"; text: string };

/**
 * The caller's own calendar feed link of a space, for every member. A new link's full address (this
 * page's origin and the path the server answered) is shown from its creation until the link is
 * replaced or revoked or the space is closed; the server never answers it again.
 */
export function CalendarFeedSection({ spaceId, operations }: { spaceId: string; operations: SpaceOperations }) {
  const t = useTranslate();
  const locale = useLocale();
  const { resource, reload } = useRefreshableResource(() => operations.feedLinkStatus(spaceId), [operations, spaceId]);
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const write = async (action: () => Promise<void>) => {
    setBusy(true);
    setFeedback(null);
    try {
      await action();
    } catch (error) {
      setFeedback({ kind: "error", text: spaceFailureMessage(error, t) });
      return;
    } finally {
      setBusy(false);
    }
    reload();
  };

  const replace = () =>
    write(async () => {
      const created = await operations.replaceFeedLink(spaceId);
      setUrl(`${window.location.origin}${created.path}`);
    });

  const revoke = () =>
    write(async () => {
      await operations.revokeFeedLink(spaceId);
      setUrl(null);
    });

  const copy = async () => {
    if (url === null) return;
    try {
      await navigator.clipboard.writeText(url);
      setFeedback({ kind: "notice", text: t("spaces.feed.copied") });
    } catch {
      setFeedback({ kind: "error", text: t("spaces.feed.copyFailed") });
    }
  };

  const status = resource.status === "ready" ? resource.value : null;

  return (
    <section className="space-feed">
      <h3>{t("spaces.feed.title")}</h3>
      {feedback ? <p role={feedback.kind === "error" ? "alert" : "status"}>{feedback.text}</p> : null}
      {resource.status === "loading" ? <LoadingState /> : null}
      {resource.status === "failed" ? <ErrorState error={resource.error} onRetry={reload} /> : null}
      {status ? (
        <>
          <p>
            {status.active && status.createdAt !== null
              ? t("spaces.feed.active", { when: formatDateTime(locale, status.createdAt) })
              : t("spaces.feed.inactive")}
          </p>
          {url !== null ? (
            <div className="space-feed__url">
              <label>
                {t("spaces.feed.urlLabel")}
                <input type="text" readOnly value={url} onFocus={(event) => event.target.select()} />
              </label>{" "}
              <button type="button" className="button" onClick={() => void copy()}>
                {t("spaces.feed.copy")}
              </button>
              <p>{t("spaces.feed.urlNotice")}</p>
            </div>
          ) : null}
          {status.active ? (
            <>
              <ConfirmButton
                label={t("spaces.feed.replace")}
                prompt={t("spaces.feed.replaceConfirm")}
                confirmLabel={t("spaces.feed.replaceConfirmAction")}
                disabled={busy}
                onConfirm={() => void replace()}
              />{" "}
              <ConfirmButton
                label={t("spaces.feed.revoke")}
                prompt={t("spaces.feed.revokeConfirm")}
                confirmLabel={t("spaces.feed.revokeConfirmAction")}
                disabled={busy}
                onConfirm={() => void revoke()}
              />
            </>
          ) : (
            <button type="button" className="button" disabled={busy} onClick={() => void replace()}>
              {t("spaces.feed.create")}
            </button>
          )}
        </>
      ) : null}
    </section>
  );
}
