import { loadModuleCatalogs, resolveCatalogLabel, type ModuleCatalogs } from "@alldots/module-registry";
import { toManifestLocale } from "../manifest/catalogResolution.js";

export type AuthMailKind =
  | "passwordReset"
  | "invite"
  | "spaceInvitation"
  | "externalIdentityLinked"
  | "externalIdentityUnlinked"
  | "emailChangeConfirm"
  | "emailChanged";

export interface RenderedAuthMail {
  subject: string;
  text: string;
  html: string;
}

let catalogsPromise: Promise<ModuleCatalogs> | undefined;

/** Loaded once per process; a failed load is not cached, so the next send retries. */
function getCatalogs(): Promise<ModuleCatalogs> {
  catalogsPromise ??= loadModuleCatalogs(import.meta.url).catch((error: unknown) => {
    catalogsPromise = undefined;
    throw error;
  });
  return catalogsPromise;
}

/**
 * `locale` is untrusted: anything but `cs` renders English. Each `{name}` in a template is replaced by `values[name]`
 * in one pass, so a value is never searched for further placeholders; a name without a value stays as written. The
 * values are escaped in the html part only.
 */
export async function renderAuthMail(
  kind: AuthMailKind,
  locale: string,
  values: Readonly<Record<string, string>>,
  escapeHtml: (value: string) => string,
): Promise<RenderedAuthMail> {
  const catalogs = await getCatalogs();
  const resolve = (part: "subject" | "text" | "html"): string =>
    resolveCatalogLabel(null, catalogs[toManifestLocale(locale)], catalogs.en, `mail.${kind}.${part}`);
  // A replacer function keeps `$` sequences in a value literal.
  const fill = (template: string, escape: (value: string) => string): string =>
    template.replace(/\{(\w+)\}/g, (placeholder: string, name: string) => {
      const value = Object.hasOwn(values, name) ? values[name] : undefined;
      return value === undefined ? placeholder : escape(value);
    });
  return {
    subject: fill(resolve("subject"), (value) => value),
    text: fill(resolve("text"), (value) => value),
    html: fill(resolve("html"), escapeHtml),
  };
}
