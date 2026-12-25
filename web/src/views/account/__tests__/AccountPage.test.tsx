import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "../../../i18n/index.js";
import { cs, en, type Locale, type MessageKey } from "../../../i18n/messages.js";
import { OperationError } from "../../../api/genericOperations.js";
import {
  SpaceOwnershipPendingError,
  type AccountOperations,
  type TenantExport,
} from "../../../api/accountOperations.js";
import type {
  ProjectSharingState,
  SharedProject,
  SharedProjectOperations,
} from "../../../api/sharedProjectOperations.js";
import {
  makeExport,
  makeSharedProject,
  makeSharedProjectMember,
  makeSharedProjectOperations,
} from "../../../test/fakeSharedProjectOperations.js";
import { SHARING_POLL_MS } from "../../sharedProjects/useProjectSharing.js";
import { AccountPage } from "../AccountPage.js";

function makeOperations(overrides: Partial<AccountOperations> = {}): AccountOperations {
  return {
    listExports: vi.fn(async (): Promise<TenantExport[]> => []),
    requestExport: vi.fn(async () => makeExport({ status: "pending" })),
    exportDownloadUrl: vi.fn((id: string) => `/api/account/exports/${encodeURIComponent(id)}/download`),
    deleteAccount: vi.fn(async () => undefined),
    ...overrides,
  };
}

function renderPage(
  operations: AccountOperations,
  onAccountDeleted = vi.fn(),
  sharedProjectOperations: SharedProjectOperations = makeSharedProjectOperations(),
  locale: Locale = "en",
) {
  render(
    <I18nProvider locale={locale}>
      <AccountPage
        operations={operations}
        sharedProjectOperations={sharedProjectOperations}
        onAccountDeleted={onAccountDeleted}
      />
    </I18nProvider>,
  );
  return { onAccountDeleted };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("AccountPage exports", () => {
  it("says that shared projects, the caller's own notes included, are not in the archive", async () => {
    renderPage(makeOperations());

    expect(
      await screen.findByText(/Shared projects are not in it, not even your own notes there;/),
    ).toBeInTheDocument();
  });

  it("requests an export and reloads the list", async () => {
    const listExports = vi
      .fn<() => Promise<TenantExport[]>>()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([makeExport({ status: "pending" })]);
    const operations = makeOperations({ listExports });
    renderPage(operations);

    await screen.findByText("You have no exports yet");
    await userEvent.click(screen.getByRole("button", { name: "Request export" }));

    await waitFor(() => expect(listExports).toHaveBeenCalledTimes(2));
    expect(operations.requestExport).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Pending")).toBeInTheDocument();
  });

  it("shows a rejected export request in an alert and keeps the list", async () => {
    const operations = makeOperations({
      requestExport: vi.fn(async () => {
        throw new OperationError("retryable", "rate_limited", 429);
      }),
    });
    renderPage(operations);

    await userEvent.click(await screen.findByRole("button", { name: "Request export" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("The export could not be requested: rate_limited");
    expect(screen.getByText("You have no exports yet")).toBeInTheDocument();
  });

  it("links only a ready export to its download URL, with its expiry", async () => {
    const operations = makeOperations({
      listExports: vi.fn(async () => [
        makeExport({ id: "ready-1", status: "ready" }),
        makeExport({ id: "running-1", status: "running", expiresAt: null }),
      ]),
    });
    renderPage(operations);

    const download = await screen.findByRole("link", { name: "Download" });
    expect(download).toHaveAttribute("href", "/api/account/exports/ready-1/download");
    expect(download).toHaveAttribute("download");
    expect(operations.exportDownloadUrl).toHaveBeenCalledWith("ready-1");
    expect(screen.getByText("In progress")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Download" })).toHaveLength(1);
  });

  it("reloads the list on Refresh", async () => {
    const listExports = vi.fn(async (): Promise<TenantExport[]> => []);
    renderPage(makeOperations({ listExports }));

    await screen.findByText("You have no exports yet");
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));

    await waitFor(() => expect(listExports).toHaveBeenCalledTimes(2));
  });

  it("shows the error state for a failed list load and reloads on retry", async () => {
    const listExports = vi
      .fn<() => Promise<TenantExport[]>>()
      .mockRejectedValueOnce(new OperationError("retryable", "down", 500))
      .mockResolvedValueOnce([makeExport({ status: "failed" })]);
    renderPage(makeOperations({ listExports }));

    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Failed")).toBeInTheDocument();
    expect(listExports).toHaveBeenCalledTimes(2);
  });
});

describe("AccountPage deletion", () => {
  it("calls deleteAccount with the password and ends the session on success", async () => {
    const operations = makeOperations();
    const { onAccountDeleted } = renderPage(operations);

    await userEvent.type(screen.getByLabelText("Password"), "correct horse");
    await userEvent.click(screen.getByRole("button", { name: "Delete my account" }));

    await waitFor(() => expect(onAccountDeleted).toHaveBeenCalledTimes(1));
    expect(operations.deleteAccount).toHaveBeenCalledWith("correct horse");
  });

  it("shows the wrong-password message and clears the field on a 403", async () => {
    const operations = makeOperations({
      deleteAccount: vi.fn(async () => {
        throw new OperationError("unavailable", "reauthentication_failed", 403);
      }),
    });
    const { onAccountDeleted } = renderPage(operations);

    await userEvent.type(screen.getByLabelText("Password"), "wrong");
    await userEvent.click(screen.getByRole("button", { name: "Delete my account" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("The password is incorrect. Enter it again.");
    expect(screen.getByLabelText("Password")).toHaveValue("");
    expect(onAccountDeleted).not.toHaveBeenCalled();
  });

  it("shows the last-admin message on a last_admin rejection and does not end the session", async () => {
    const operations = makeOperations({
      deleteAccount: vi.fn(async () => {
        throw new OperationError("retryable", "last_admin", 409);
      }),
    });
    const { onAccountDeleted } = renderPage(operations);

    await userEvent.type(screen.getByLabelText("Password"), "pw");
    await userEvent.click(screen.getByRole("button", { name: "Delete my account" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("You are the last admin");
    expect(onAccountDeleted).not.toHaveBeenCalled();
  });

  it("names any other failure with its message and keeps the session", async () => {
    const operations = makeOperations({
      deleteAccount: vi.fn(async () => {
        throw new OperationError("retryable", "boom", 500);
      }),
    });
    const { onAccountDeleted } = renderPage(operations);

    await userEvent.type(screen.getByLabelText("Password"), "pw");
    await userEvent.click(screen.getByRole("button", { name: "Delete my account" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("The account could not be deleted: boom");
    expect(onAccountDeleted).not.toHaveBeenCalled();
  });

  it("drops the refusal when the next deletion attempt fails differently", async () => {
    const deleteAccount = vi
      .fn<AccountOperations["deleteAccount"]>()
      .mockRejectedValueOnce(new SpaceOwnershipPendingError(["0d0b2f55-8f7f-4a6f-9c2e-0a5a1d7f3c11"], 409))
      .mockRejectedValueOnce(new OperationError("retryable", "boom", 500));
    renderPage(makeOperations({ deleteAccount }));

    await userEvent.type(screen.getByLabelText("Password"), "pw");
    await userEvent.click(screen.getByRole("button", { name: "Delete my account" }));
    await screen.findByText(en["account.delete.projectsPending"]);
    await userEvent.type(screen.getByLabelText("Password"), "pw");
    await userEvent.click(screen.getByRole("button", { name: "Delete my account" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("The account could not be deleted: boom");
    expect(screen.queryByText(en["account.delete.projectsPending"])).not.toBeInTheDocument();
  });
});

const ME = makeSharedProjectMember({ userId: "u-me" });
const OTHER = makeSharedProjectMember({ userId: "u-other" });
const LEFT = makeSharedProjectMember({ userId: "u-left", state: "left" });
const REMOVED = makeSharedProjectMember({ userId: "u-removed", state: "removed" });
const HOME = makeSharedProject({ spaceId: "s-home", projectId: "p-home", name: "Home" });
const NOTES = makeSharedProject({ spaceId: "s-notes", projectId: "p-notes", name: "Notes" });
const TRIP = makeSharedProject({ spaceId: "s-trip", projectId: "p-trip", name: "Trip" });
const CLUB = makeSharedProject({ spaceId: "s-club", projectId: "p-club", name: "Club", role: "editor" });

const UNNAMED: readonly MessageKey[] = [
  "account.delete.projects.aloneUnnamed",
  "account.delete.projects.sharedUnnamed",
];

function deleteSection(title = "Delete account") {
  return within(screen.getByRole("heading", { name: title }).closest("section")!);
}

const namesAfter = (text: HTMLElement) =>
  [...(text.nextElementSibling?.querySelectorAll("li") ?? [])].map((entry) => entry.textContent);

/**
 * The server behind one own shared project with another active member: it refuses the deletion of the account while
 * the project is shared, and an accepted end of the sharing is done by the next read of its state.
 */
function sharingServer(project: SharedProject) {
  let state: ProjectSharingState = "shared";
  const operations = makeOperations({
    deleteAccount: vi.fn(async () => {
      if (state !== "none") throw new SpaceOwnershipPendingError([project.spaceId], 409);
    }),
  });
  const sharedProjects = makeSharedProjectOperations({
    listSharedProjects: vi.fn(async () => (state === "none" ? [] : [project])),
    listMembers: vi.fn(async () => [ME, OTHER]),
    sharingState: vi.fn(async () => {
      if (state === "ending") state = "none";
      return state;
    }),
    endSharing: vi.fn(async (): Promise<ProjectSharingState> => (state = "ending")),
  });
  return { operations, sharedProjects };
}

describe("AccountPage with a shared project in the way of the deletion", () => {
  it("lets the person end the sharing on the page and delete the account then", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { operations, sharedProjects } = sharingServer(TRIP);
    const { onAccountDeleted } = renderPage(operations, vi.fn(), sharedProjects);
    const section = deleteSection();

    await user.type(section.getByLabelText("Password"), "pw");
    await user.click(section.getByRole("button", { name: "Delete my account" }));

    const alert = await section.findByRole("alert");
    expect(alert).toHaveTextContent(en["account.delete.projectsPending"]);
    expect(within(alert).getByText("Trip")).toBeInTheDocument();
    expect(alert).not.toHaveTextContent(/\bapp\b/);
    expect(within(alert).getByRole("link", { name: "Go to shared projects" })).toHaveAttribute(
      "href",
      "#shared-projects",
    );
    const projects = document.getElementById("shared-projects")!;
    expect(within(projects).getByRole("heading", { name: "Trip" })).toBeInTheDocument();
    expect(onAccountDeleted).not.toHaveBeenCalled();

    await user.click(await within(projects).findByRole("button", { name: "End the sharing of Trip" }));
    await user.click(within(projects).getByRole("button", { name: "End sharing" }));
    expect(await within(projects).findByText(/The sharing is ending\./)).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SHARING_POLL_MS);
    });

    expect(await within(projects).findByText(/The sharing of Trip has ended\./)).toBeInTheDocument();
    expect(within(projects).queryByRole("heading", { name: "Trip" })).not.toBeInTheDocument();
    await waitFor(() => expect(section.queryByText("Trip")).not.toBeInTheDocument());
    expect(section.queryByRole("alert")).not.toBeInTheDocument();
    const links = screen.getAllByRole("link").map((link) => link.getAttribute("href"));
    expect(links).toEqual(["?page=project-invitations"]);

    await user.type(section.getByLabelText("Password"), "pw");
    await user.click(section.getByRole("button", { name: "Delete my account" }));

    await waitFor(() => expect(onAccountDeleted).toHaveBeenCalledTimes(1));
    expect(operations.deleteAccount).toHaveBeenCalledTimes(2);
  });

  it("reads the members again after a refusal, so a project somebody joined meanwhile is no longer deleted with it", async () => {
    const listMembers = vi
      .fn<SharedProjectOperations["listMembers"]>()
      .mockResolvedValueOnce([ME])
      .mockResolvedValue([ME, OTHER]);
    const deleteAccount = vi.fn(async () => {
      throw new SpaceOwnershipPendingError([HOME.spaceId], 409);
    });
    renderPage(
      makeOperations({ deleteAccount }),
      vi.fn(),
      makeSharedProjectOperations({ listSharedProjects: vi.fn(async () => [HOME]), listMembers }),
    );
    expect(await screen.findByText(en["account.delete.projects.alone"])).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText("Password"), "pw");
    await userEvent.click(screen.getByRole("button", { name: "Delete my account" }));

    expect(await screen.findByText(en["account.delete.projects.shared"])).toBeInTheDocument();
    expect(screen.queryByText(en["account.delete.projects.alone"])).not.toBeInTheDocument();
  });

  it.each([
    ["en", en, "Password", "Delete my account"],
    ["cs", cs, "Heslo", "Smazat můj účet"],
  ] as const)(
    "shows in %s the refusal and the link also when none of the listed projects is the refused one",
    async (locale, messages, password, submit) => {
      const operations = makeOperations({
        deleteAccount: vi.fn(async () => {
          throw new SpaceOwnershipPendingError(["7e9f1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b"], 409);
        }),
      });
      const sharedProjects = makeSharedProjectOperations({ listSharedProjects: vi.fn(async () => [HOME]) });
      renderPage(operations, vi.fn(), sharedProjects, locale);

      await userEvent.type(screen.getByLabelText(password), "pw");
      await userEvent.click(screen.getByRole("button", { name: submit }));

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(messages["account.delete.projectsPending"]);
      expect(within(alert).queryByRole("listitem")).not.toBeInTheDocument();
      expect(
        within(alert).getByRole("link", { name: messages["account.delete.projectsPending.open"] }),
      ).toHaveAttribute("href", "#shared-projects");
    },
  );
});

describe("AccountPage shared projects before the deletion", () => {
  it.each([
    ["en", en, "Delete account"],
    ["cs", cs, "Smazat účet"],
  ] as const)(
    "names in %s the own projects deleted with the account and the ones in its way, and no project of somebody else",
    async (locale, messages, title) => {
      const members: Record<string, (typeof ME)[]> = {
        [HOME.spaceId]: [ME, LEFT, REMOVED],
        [NOTES.spaceId]: [ME],
        [TRIP.spaceId]: [ME, OTHER, LEFT],
      };
      const sharedProjects = makeSharedProjectOperations({
        listSharedProjects: vi.fn(async () => [CLUB, HOME, NOTES, TRIP]),
        listMembers: vi.fn(async (spaceId: string) => members[spaceId] ?? []),
      });
      const operations = makeOperations();
      renderPage(operations, vi.fn(), sharedProjects, locale);
      const section = deleteSection(title);

      const alone = await section.findByText(messages["account.delete.projects.alone"]);
      expect(namesAfter(alone)).toEqual(["Home", "Notes"]);
      expect(namesAfter(section.getByText(messages["account.delete.projects.shared"]))).toEqual(["Trip"]);
      expect(section.getByRole("link", { name: messages["account.delete.projectsPending.open"] })).toHaveAttribute(
        "href",
        "#shared-projects",
      );
      expect(section.getByText(messages["account.delete.projects.joined"])).toBeInTheDocument();
      expect(section.queryByText("Club")).not.toBeInTheDocument();
      for (const key of UNNAMED) expect(section.queryByText(messages[key])).not.toBeInTheDocument();
      expect(operations.deleteAccount).not.toHaveBeenCalled();
    },
  );

  it("says only what stays in other people's projects when the caller owns none", async () => {
    renderPage(
      makeOperations(),
      vi.fn(),
      makeSharedProjectOperations({ listSharedProjects: vi.fn(async () => [CLUB]) }),
    );
    const section = deleteSection();

    await waitFor(() => expect(section.queryByText(en[UNNAMED[0]!])).not.toBeInTheDocument());
    expect(section.getByText(en["account.delete.projects.joined"])).toBeInTheDocument();
    expect(section.queryByText(en["account.delete.projects.alone"])).not.toBeInTheDocument();
    expect(section.queryByText(en["account.delete.projects.shared"])).not.toBeInTheDocument();
    expect(section.queryByRole("link")).not.toBeInTheDocument();
  });

  const refused = async () => {
    throw new OperationError("retryable", "down", 500);
  };

  describe.each([
    ["en", en, "Delete account", "Password", "Delete my account"],
    ["cs", cs, "Smazat účet", "Heslo", "Smazat můj účet"],
  ] as const)("in %s while reading", (locale, messages, title, password, submit) => {
    async function deletesUnnamed(sharedProjects: SharedProjectOperations, settled: () => Promise<unknown>) {
      const { onAccountDeleted } = renderPage(makeOperations(), vi.fn(), sharedProjects, locale);
      const section = deleteSection(title);
      await settled();
      for (const key of UNNAMED) expect(section.getByText(messages[key])).toBeInTheDocument();
      expect(section.queryByText("Home")).not.toBeInTheDocument();

      await userEvent.type(section.getByLabelText(password), "pw");
      await userEvent.click(section.getByRole("button", { name: submit }));

      await waitFor(() => expect(onAccountDeleted).toHaveBeenCalledTimes(1));
    }

    it("says the same without names while the list is read, and deletes the account", async () => {
      const listSharedProjects = vi.fn(() => new Promise<SharedProject[]>(() => undefined));

      await deletesUnnamed(makeSharedProjectOperations({ listSharedProjects }), async () => undefined);
    });

    it("says the same without names while the members are read, and deletes the account", async () => {
      const listMembers = vi.fn(() => new Promise<(typeof ME)[]>(() => undefined));
      const sharedProjects = makeSharedProjectOperations({
        listSharedProjects: vi.fn(async () => [HOME]),
        listMembers,
      });

      await deletesUnnamed(sharedProjects, () => waitFor(() => expect(listMembers).toHaveBeenCalled()));
    });

    it("names the projects once the list is read", async () => {
      let answer: (projects: SharedProject[]) => void = () => undefined;
      const listSharedProjects = vi.fn(() => new Promise<SharedProject[]>((resolve) => (answer = resolve)));
      renderPage(
        makeOperations(),
        vi.fn(),
        makeSharedProjectOperations({ listSharedProjects, listMembers: vi.fn(async () => [ME]) }),
        locale,
      );
      const section = deleteSection(title);

      await act(async () => answer([HOME]));

      expect(await section.findByText("Home")).toBeInTheDocument();
      for (const key of UNNAMED) expect(section.queryByText(messages[key])).not.toBeInTheDocument();
    });
  });

  describe.each([
    ["en", en, "Delete account", "Password", "Delete my account"],
    ["cs", cs, "Smazat účet", "Heslo", "Smazat můj účet"],
  ] as const)("in %s", (locale, messages, title, password, submit) => {
    it.each([
      ["the list", { listSharedProjects: vi.fn(refused) }],
      [
        "the members of one project",
        {
          listSharedProjects: vi.fn(async () => [HOME, TRIP]),
          listMembers: vi.fn(async (spaceId: string) => (spaceId === TRIP.spaceId ? refused() : [ME])),
        },
      ],
    ] satisfies [string, Partial<SharedProjectOperations>][])(
      "says the same without names when %s cannot be read, and still deletes the account",
      async (_label, overrides) => {
        const operations = makeOperations();
        const { onAccountDeleted } = renderPage(operations, vi.fn(), makeSharedProjectOperations(overrides), locale);
        const lastRead = "listMembers" in overrides ? overrides.listMembers : overrides.listSharedProjects;
        await waitFor(() => expect(lastRead).toHaveBeenCalled());
        const section = deleteSection(title);

        await userEvent.type(section.getByLabelText(password), "pw");
        for (const key of [...UNNAMED, "account.delete.projects.joined"] as const) {
          expect(section.getByText(messages[key])).toBeInTheDocument();
        }
        expect(section.getByRole("link", { name: messages["account.delete.projectsPending.open"] })).toHaveAttribute(
          "href",
          "#shared-projects",
        );
        expect(section.queryByText("Home")).not.toBeInTheDocument();
        expect(section.queryByRole("alert")).not.toBeInTheDocument();

        await userEvent.click(section.getByRole("button", { name: submit }));

        await waitFor(() => expect(onAccountDeleted).toHaveBeenCalledTimes(1));
        expect(operations.deleteAccount).toHaveBeenCalledExactlyOnceWith("pw");
      },
    );
  });
});
