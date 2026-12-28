import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "../../../i18n/index.js";
import { formatDateTime } from "../../../i18n/format.js";
import { cs, en, type Locale } from "../../../i18n/messages.js";
import { OperationError } from "../../../api/genericOperations.js";
import { SharedProjectOperationError, type SharedProjectOperations } from "../../../api/sharedProjectOperations.js";
import { makeProjectInvitation, makeSharedProjectOperations } from "../../../test/fakeSharedProjectOperations.js";
import { ProjectInvitationsPage } from "../ProjectInvitationsPage.js";

const COTTAGE = makeProjectInvitation({
  id: "inv-cottage",
  project: { id: "p-cottage", name: "Cottage" },
  inviterName: "Sam Owner",
  role: "editor",
});
const CLUB = makeProjectInvitation({
  id: "inv-club",
  project: { id: "p-club", name: "Club" },
  inviterName: "Kim Chair",
  role: "viewer",
});

const LOCALES: readonly [Locale, typeof cs][] = [
  ["en", en],
  ["cs", cs],
];

function renderPage(operations: SharedProjectOperations, locale: Locale = "en") {
  render(
    <I18nProvider locale={locale}>
      <ProjectInvitationsPage operations={operations} />
    </I18nProvider>,
  );
}

const fill = (template: string, values: Record<string, string>) =>
  template.replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? name);

afterEach(() => {
  cleanup();
});

describe.each(LOCALES)("ProjectInvitationsPage in %s", (locale, messages) => {
  const accept = (project: string) => fill(messages["projectInvitations.accept"], { project });
  const decline = (project: string) => fill(messages["projectInvitations.decline"], { project });
  const entry = (inviter: string, project: string) => fill(messages["projectInvitations.entry"], { inviter, project });

  it("lists who invites, to which project, with which role and until when", async () => {
    renderPage(makeSharedProjectOperations({ listInvitations: vi.fn(async () => [COTTAGE, CLUB]) }), locale);

    const rows = await screen.findAllByRole("listitem");

    expect(rows).toHaveLength(2);
    const when = formatDateTime(locale, COTTAGE.expiresAt);
    for (const text of [
      entry("Sam Owner", "Cottage"),
      messages["sharedProjects.role.editor"],
      fill(messages["projectInvitations.expires"], { when }),
    ]) {
      expect(within(rows[0]!).getByText(text).tagName).toBe("SPAN");
    }
    expect(within(rows[1]!).getByText(entry("Kim Chair", "Club"))).toBeInTheDocument();
    expect(within(rows[1]!).getByText(messages["sharedProjects.role.viewer"])).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: messages["projectInvitations.title"] })).toBeInTheDocument();
  });

  it("says so when no invitation is pending", async () => {
    renderPage(makeSharedProjectOperations(), locale);

    expect(await screen.findByText(messages["projectInvitations.empty"])).toBeInTheDocument();
  });

  it("accepts an invitation and says that the project is in the app", async () => {
    const operations = makeSharedProjectOperations({ listInvitations: vi.fn(async () => [COTTAGE, CLUB]) });
    renderPage(operations, locale);

    await userEvent.click(await screen.findByRole("button", { name: accept("Cottage") }));

    expect(operations.acceptInvitation).toHaveBeenCalledExactlyOnceWith("inv-cottage");
    expect(
      await screen.findByText(fill(messages["projectInvitations.accepted"], { project: "Cottage" })),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: accept("Cottage") })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: accept("Club") })).toBeInTheDocument();
  });

  it("declines an invitation", async () => {
    const operations = makeSharedProjectOperations({ listInvitations: vi.fn(async () => [COTTAGE]) });
    renderPage(operations, locale);

    await userEvent.click(await screen.findByRole("button", { name: decline("Cottage") }));

    expect(operations.declineInvitation).toHaveBeenCalledExactlyOnceWith("inv-cottage");
    expect(
      await screen.findByText(fill(messages["projectInvitations.declined"], { project: "Cottage" })),
    ).toBeInTheDocument();
    expect(operations.acceptInvitation).not.toHaveBeenCalled();
  });

  it.each(["accept", "decline"] as const)(
    "removes an answered, revoked or expired invitation with its message on %s",
    async (action) => {
      const gone = vi.fn(async () => {
        throw new SharedProjectOperationError("not_found", 404);
      });
      const operations = makeSharedProjectOperations({
        listInvitations: vi.fn(async () => [COTTAGE, CLUB]),
        acceptInvitation: gone,
        declineInvitation: gone,
      });
      renderPage(operations, locale);
      const name = action === "accept" ? accept("Cottage") : decline("Cottage");

      await userEvent.click(await screen.findByRole("button", { name }));

      expect(await screen.findByText(messages["projectInvitations.gone"])).toBeInTheDocument();
      expect(screen.queryByText(entry("Sam Owner", "Cottage"))).not.toBeInTheDocument();
      expect(screen.getByText(entry("Kim Chair", "Club"))).toBeInTheDocument();
    },
  );

  it("shows any other failure at its invitation and keeps both answers possible", async () => {
    const operations = makeSharedProjectOperations({
      listInvitations: vi.fn(async () => [COTTAGE]),
      acceptInvitation: vi.fn(async () => {
        throw new OperationError("retryable", "internal_error", 500);
      }),
    });
    renderPage(operations, locale);

    await userEvent.click(await screen.findByRole("button", { name: accept("Cottage") }));

    expect(await within(screen.getByRole("listitem")).findByRole("alert")).toHaveTextContent(
      fill(messages["sharedProjects.failure.generic"], { message: "internal_error" }),
    );
    expect(screen.getByRole("button", { name: accept("Cottage") })).toBeEnabled();
    expect(screen.getByRole("button", { name: decline("Cottage") })).toBeEnabled();
  });
});
