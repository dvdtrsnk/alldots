import { useState } from "react";
import { EmptyState, ErrorState, LoadingState } from "../../components/StateViews.js";
import { useLocale, useTranslate } from "../../i18n/index.js";
import type { Locale, MessageKey } from "../../i18n/messages.js";
import { formatDateTime } from "../../i18n/format.js";
import type { TenantExport, TenantExportOperations, TenantExportStatus } from "../../api/accountOperations.js";
import { useAsyncResource } from "../mailbox/useAsyncResource.js";

const EXPORT_STATUS_KEYS: Record<TenantExportStatus, MessageKey> = {
  pending: "account.exports.status.pending",
  running: "account.exports.status.running",
  ready: "account.exports.status.ready",
  failed: "account.exports.status.failed",
};

/**
 * The caller's exports of what `operations` is bound to, their account or a shared project they own: the request, the list with
 * the state of each, and the download of a ready one. The list is read again when `operations` changes identity.
 */
export function ExportSection({
  operations,
  heading: Heading,
  description,
  requestFailureMessage,
}: {
  operations: TenantExportOperations;
  /** The level that fits the page around the section. */
  heading: "h2" | "h4";
  description: string;
  requestFailureMessage: (error: unknown) => string;
}) {
  const t = useTranslate();
  const locale = useLocale();
  const { resource, reload } = useAsyncResource(() => operations.listExports(), [operations]);
  const [requesting, setRequesting] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);

  const onRequestExport = async () => {
    setRequesting(true);
    setRequestError(null);
    try {
      await operations.requestExport();
      reload();
    } catch (error) {
      setRequestError(requestFailureMessage(error));
    } finally {
      setRequesting(false);
    }
  };

  return (
    <section className="account-exports">
      <Heading>{t("account.exports.title")}</Heading>
      <p>{description}</p>
      <div className="account-exports__actions">
        <button type="button" className="button" onClick={onRequestExport} disabled={requesting}>
          {t("account.exports.request")}
        </button>
        <button type="button" className="button" onClick={reload}>
          {t("account.exports.refresh")}
        </button>
      </div>
      {requestError ? <p role="alert">{requestError}</p> : null}

      {resource.status === "loading" ? <LoadingState /> : null}
      {resource.status === "failed" ? <ErrorState error={resource.error} onRetry={reload} /> : null}
      {resource.status === "ready" && resource.value.length === 0 ? (
        <EmptyState message={t("account.exports.empty")} />
      ) : null}
      {resource.status === "ready" && resource.value.length > 0 ? (
        <ul className="account-exports__list">
          {resource.value.map((item) => (
            <ExportRow key={item.id} operations={operations} item={item} locale={locale} />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function ExportRow({
  operations,
  item,
  locale,
}: {
  operations: TenantExportOperations;
  item: TenantExport;
  locale: Locale;
}) {
  const t = useTranslate();
  return (
    <li className="account-exports__row">
      <span>{t("account.exports.createdAt", { when: formatDateTime(locale, item.createdAt) })}</span>
      <span>{t(EXPORT_STATUS_KEYS[item.status])}</span>
      {item.status === "ready" ? (
        <>
          <a href={operations.exportDownloadUrl(item.id)} download>
            {t("account.exports.download")}
          </a>
          <span>{t("account.exports.expiresAt", { when: formatDateTime(locale, item.expiresAt) })}</span>
        </>
      ) : null}
    </li>
  );
}
