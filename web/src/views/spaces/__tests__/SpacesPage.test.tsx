import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "../../../i18n/index.js";
import { formatDateTime } from "../../../i18n/format.js";
import { cs, en, type Locale } from "../../../i18n/messages.js";
import { OperationError } from "../../../api/genericOperations.js";
import {
  SPACE_FAILURE_CODES,
  SpaceOperationError,
  type PendingSpaceInvitation,
  type Space,
  type SpaceMember,
  type SpaceOperations,
} from "../../../api/spaceOperations.js";
import type { TenantExport } from "../../../api/accountOperations.js";
import {
  makeExport,
  makeMember,
  makePendingInvitation,
  makeSpace,
  makeSpaceOperations,
} from "../../../test/fakeSpaceOperations.js";
import { SpacesPage } from "../SpacesPage.js";

const HOME = makeSpace({ id: "s-home", name: "Home", role: "owner" });
const CLUB = makeSpace({ id: "s-club", name: "Club", role: "editor" });
const SAM = makeMember({ userId: "u-sam", displayName: "Sam Owner", email: "sam@example.test", role: "owner" });
const ALEX = makeMember({ userId: "u-alex", displayName: "Alex Example", email: "alex@example.test", role: "editor" });
const BO = makeMember({ userId: "u-bo", displayName: null, email: "bo@example.test", role: "viewer" });
const LEE = makeMember({ userId: "u-lee", displayName: "Lee Left", email: "lee@example.test", state: "left" });
const RAY = makeMember({ userId: "u-ray", displayName: "Ray Removed", email: "ray@example.test", state: "removed" });
const PENDING = makePendingInvitation({ id: "inv-1", email: "new@example.test", role: "viewer" });

function renderPage(operations: SpaceOperations, locale: Locale = "en") {
  render(
    <I18nProvider locale={locale}>
      <SpacesPage operations={operations} />
    </I18nProvider>,
  );
}

/** An owner of HOME whose members and pending invitations are the given lists, read from the objects so a test can change them. */
function ownerOperations(
  world: { spaces: Space[]; members: SpaceMember[]; invitations: PendingSpaceInvitation[] },
  overrides: Partial<SpaceOperations> = {},
) {
  return makeSpaceOperations({
    listSpaces: vi.fn(async () => world.spaces),
    listMembers: vi.fn(async () => world.members),
    listInvitations: vi.fn(async () => world.invitations),
    ...overrides,
  });
}

async function openSpace(name: string) {
  await userEvent.click(await screen.findByRole("button", { name }));
  return screen.findByRole("region", { name });
}

afterEach(() => {
  cleanup();
});

describe("SpacesPage list and view by role", () => {
  it("lists the spaces with the caller's role in each", async () => {
    renderPage(makeSpaceOperations({ listSpaces: vi.fn(async () => [CLUB, HOME]) }));

    const list = (await screen.findByRole("heading", { name: "Your spaces" })).closest("section")!;
    const rows = within(list).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Club");
    expect(rows[0]).toHaveTextContent("Editor");
    expect(rows[1]).toHaveTextContent("Home");
    expect(rows[1]).toHaveTextContent("Owner");
  });

  it("says so when the caller has no space", async () => {
    renderPage(makeSpaceOperations());

    expect(await screen.findByText("You are not a member of any space yet")).toBeInTheDocument();
  });

  it("shows the owner an editable profile, the active members, the pending invitations and the owner actions", async () => {
    const operations = ownerOperations({
      spaces: [HOME],
      members: [SAM, ALEX, BO, LEE, RAY],
      invitations: [PENDING],
    });
    renderPage(operations);

    const detail = await openSpace("Home");

    expect(within(detail).getByLabelText("Name")).toHaveValue("Home");
    expect(within(detail).getByLabelText("Time zone")).toHaveValue("Europe/Prague");
    expect(within(detail).getByLabelText("Language")).toHaveValue("en");
    expect(await within(detail).findByText("Sam Owner")).toBeInTheDocument();
    expect(within(detail).getByText("Alex Example")).toBeInTheDocument();
    expect(within(detail).getByText("bo@example.test")).toBeInTheDocument();
    expect(within(detail).queryByText("Lee Left")).not.toBeInTheDocument();
    expect(within(detail).queryByText("Ray Removed")).not.toBeInTheDocument();
    expect(within(detail).getByLabelText("Role of Alex Example")).toHaveValue("editor");
    expect(within(detail).getByLabelText("Role of bo@example.test")).toHaveValue("viewer");
    expect(within(detail).queryByLabelText("Role of Sam Owner")).not.toBeInTheDocument();
    expect(await within(detail).findByText(/new@example\.test, Viewer, expires/)).toBeInTheDocument();
    expect(within(detail).getByRole("heading", { name: "Delete space" })).toBeInTheDocument();
    expect(within(detail).queryByRole("button", { name: "Leave space" })).not.toBeInTheDocument();
  });

  it.each(["editor", "viewer"] as const)(
    "shows %s the profile read-only, the members, and only leave as an action",
    async (role) => {
      const space = makeSpace({ id: "s-club", name: "Club", role, timezone: "Europe/Berlin", locale: "cs" });
      const operations = makeSpaceOperations({
        listSpaces: vi.fn(async () => [space]),
        listMembers: vi.fn(async () => [SAM, ALEX, LEE]),
      });
      renderPage(operations);

      const detail = await openSpace("Club");

      expect(await within(detail).findByText("Sam Owner")).toBeInTheDocument();
      expect(within(detail).queryByText("Lee Left")).not.toBeInTheDocument();
      expect(within(detail).getByText("Europe/Berlin")).toBeInTheDocument();
      expect(within(detail).getByText("Czech")).toBeInTheDocument();
      expect(within(detail).queryByRole("textbox")).not.toBeInTheDocument();
      expect(within(detail).queryByRole("combobox")).not.toBeInTheDocument();
      expect(within(detail).queryByRole("heading", { name: "Invite someone" })).not.toBeInTheDocument();
      expect(within(detail).queryByRole("heading", { name: "Pending invitations" })).not.toBeInTheDocument();
      expect(within(detail).queryByRole("heading", { name: "Delete space" })).not.toBeInTheDocument();
      expect(within(detail).queryByRole("heading", { name: "Data export" })).not.toBeInTheDocument();
      expect(operations.listExports).not.toHaveBeenCalled();
      expect(within(detail).queryByRole("button", { name: /^Remove / })).not.toBeInTheDocument();
      expect(within(detail).queryByRole("button", { name: /owner$/ })).not.toBeInTheDocument();
      expect(within(detail).getByRole("button", { name: "Leave space" })).toBeInTheDocument();
      expect(operations.listInvitations).not.toHaveBeenCalled();
    },
  );
});

describe("SpacesPage writes of the owner", () => {
  it("creates a space by its trimmed name and lists it as the caller's own", async () => {
    const world = { spaces: [] as Space[], members: [] as SpaceMember[], invitations: [] as PendingSpaceInvitation[] };
    const trip = makeSpace({ id: "s-trip", name: "Trip", role: "owner" });
    const operations = ownerOperations(world, {
      createSpace: vi.fn(async () => {
        world.spaces = [trip];
        return trip;
      }),
    });
    renderPage(operations);
    await screen.findByText("You are not a member of any space yet");

    await userEvent.type(screen.getByLabelText("Name"), "  Trip  ");
    await userEvent.click(screen.getByRole("button", { name: "Create space" }));

    expect(operations.createSpace).toHaveBeenCalledExactlyOnceWith("Trip");
    const list = screen.getByRole("heading", { name: "Your spaces" }).closest("section")!;
    await waitFor(() => expect(within(list).getByRole("listitem")).toHaveTextContent("Owner"));
    expect(within(list).getByRole("listitem")).toHaveTextContent("Trip");
    expect(await screen.findByRole("region", { name: "Trip" })).toBeInTheDocument();
    expect(operations.listSpaces).toHaveBeenCalledTimes(2);
  });

  it("shows a refused creation and keeps the typed name", async () => {
    const operations = makeSpaceOperations({
      createSpace: vi.fn(async () => {
        throw new SpaceOperationError("rate_limited", 429);
      }),
    });
    renderPage(operations);
    await screen.findByText("You are not a member of any space yet");

    await userEvent.type(screen.getByLabelText("Name"), "Trip");
    await userEvent.click(screen.getByRole("button", { name: "Create space" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Too many requests. Try again later.");
    expect(screen.getByLabelText("Name")).toHaveValue("Trip");
  });

  it("saves only the changed profile fields and reads the space, its members and invitations again", async () => {
    const world = { spaces: [HOME], members: [SAM], invitations: [] as PendingSpaceInvitation[] };
    const operations = ownerOperations(world, {
      updateSpace: vi.fn(async () => {
        world.spaces = [{ ...HOME, name: "Houses", timezone: "Europe/Berlin", locale: "cs" }];
        return world.spaces[0]!;
      }),
    });
    renderPage(operations);
    const detail = await openSpace("Home");
    await within(detail).findByText("Sam Owner");
    expect(within(detail).getByRole("button", { name: "Save changes" })).toBeDisabled();

    await userEvent.clear(within(detail).getByLabelText("Name"));
    await userEvent.type(within(detail).getByLabelText("Name"), "Houses");
    await userEvent.clear(within(detail).getByLabelText("Time zone"));
    await userEvent.type(within(detail).getByLabelText("Time zone"), "Europe/Berlin");
    await userEvent.selectOptions(within(detail).getByLabelText("Language"), "cs");
    await userEvent.click(within(detail).getByRole("button", { name: "Save changes" }));

    expect(operations.updateSpace).toHaveBeenCalledExactlyOnceWith("s-home", {
      name: "Houses",
      timezone: "Europe/Berlin",
      locale: "cs",
    });
    expect(await screen.findByText("The changes were saved.")).toHaveAttribute("role", "status");
    expect(await screen.findByRole("button", { name: "Houses" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
    expect(operations.listSpaces).toHaveBeenCalledTimes(2);
    expect(operations.listMembers).toHaveBeenCalledTimes(2);
    expect(operations.listInvitations).toHaveBeenCalledTimes(2);
  });

  it("sends only the name when only the name changed", async () => {
    const operations = ownerOperations({ spaces: [HOME], members: [SAM], invitations: [] });
    renderPage(operations);
    const detail = await openSpace("Home");

    await userEvent.clear(within(detail).getByLabelText("Name"));
    await userEvent.type(within(detail).getByLabelText("Name"), "Houses");
    await userEvent.click(within(detail).getByRole("button", { name: "Save changes" }));

    expect(operations.updateSpace).toHaveBeenCalledExactlyOnceWith("s-home", { name: "Houses" });
  });

  describe("when a write reads a space again that changed elsewhere", () => {
    /** The owner's page of Home; changing Alex's role reads the space again, which is then `elsewhere`. */
    async function openHome(elsewhere: Partial<Space>) {
      const world = { spaces: [HOME], members: [SAM, ALEX], invitations: [] as PendingSpaceInvitation[] };
      const operations = ownerOperations(world, {
        changeMemberRole: vi.fn(async () => {
          world.spaces = [{ ...HOME, ...elsewhere }];
          world.members = [SAM, { ...ALEX, role: "viewer" }];
        }),
      });
      renderPage(operations);
      await openSpace("Home");
      const changeRole = async () =>
        userEvent.selectOptions(await screen.findByLabelText("Role of Alex Example"), "viewer");
      return { operations, changeRole };
    }
    const field = (label: string) => within(profileSection()).getByLabelText(label);
    const profileSection = () => screen.getByRole("heading", { name: "Profile" }).closest("section")!;
    const save = () => screen.getByRole("button", { name: "Save changes" });

    it("shows the new values and sends only what the owner then changes", async () => {
      const { operations, changeRole } = await openHome({ name: "Houses", timezone: "Europe/Berlin" });

      await changeRole();

      await waitFor(() => expect(field("Name")).toHaveValue("Houses"));
      expect(field("Time zone")).toHaveValue("Europe/Berlin");
      expect(save()).toBeDisabled();

      await userEvent.selectOptions(field("Language"), "cs");
      await userEvent.click(save());
      expect(operations.updateSpace).toHaveBeenCalledExactlyOnceWith("s-home", { locale: "cs" });
    });

    it("keeps an unsaved name when only the time zone changed", async () => {
      const { operations, changeRole } = await openHome({ timezone: "Europe/Berlin" });
      await userEvent.clear(field("Name"));
      await userEvent.type(field("Name"), "Cottage");

      await changeRole();

      await waitFor(() => expect(field("Time zone")).toHaveValue("Europe/Berlin"));
      expect(field("Name")).toHaveValue("Cottage");
      await userEvent.click(save());
      expect(operations.updateSpace).toHaveBeenCalledExactlyOnceWith("s-home", { name: "Cottage" });
    });
  });

  it("confirms an invitation with the same text whether or not the address has an account, and lists it as pending", async () => {
    const world = { spaces: [HOME], members: [SAM], invitations: [] as PendingSpaceInvitation[] };
    const operations = ownerOperations(world, {
      inviteMember: vi.fn(async (_spaceId, email) => {
        world.invitations = [makePendingInvitation({ id: "inv-9", email, role: "viewer" })];
      }),
    });
    renderPage(operations);
    const detail = await openSpace("Home");
    await within(detail).findByText("Sam Owner");

    const confirmations: string[] = [];
    for (const email of ["has-account@example.test", "stranger@example.test"]) {
      await userEvent.type(within(detail).getByLabelText("Email address"), email);
      await userEvent.selectOptions(within(detail).getByLabelText("Role"), "viewer");
      await userEvent.click(within(detail).getByRole("button", { name: "Send invitation" }));
      const status = await within(detail).findByText(`Invitation sent to ${email}.`);
      confirmations.push(status.textContent!.replace(email, "ADDRESS"));
      expect(within(detail).getByLabelText("Email address")).toHaveValue("");
    }

    expect(confirmations).toEqual(["Invitation sent to ADDRESS.", "Invitation sent to ADDRESS."]);
    expect(operations.inviteMember).toHaveBeenNthCalledWith(1, "s-home", "has-account@example.test", "viewer");
    expect(operations.inviteMember).toHaveBeenNthCalledWith(2, "s-home", "stranger@example.test", "viewer");
    expect(await within(detail).findByText(/stranger@example\.test, Viewer, expires/)).toBeInTheDocument();
  });

  it("keeps the typed address and shows the refusal when the invitation is refused", async () => {
    const operations = ownerOperations(
      { spaces: [HOME], members: [SAM], invitations: [] },
      {
        inviteMember: vi.fn(async () => {
          throw new SpaceOperationError("rate_limited", 429);
        }),
      },
    );
    renderPage(operations);
    const detail = await openSpace("Home");
    await within(detail).findByText("Sam Owner");

    await userEvent.type(within(detail).getByLabelText("Email address"), "new@example.test");
    await userEvent.click(within(detail).getByRole("button", { name: "Send invitation" }));

    expect(await within(detail).findByRole("alert")).toHaveTextContent("Too many requests. Try again later.");
    expect(within(detail).getByLabelText("Email address")).toHaveValue("new@example.test");
    expect(within(detail).queryByText(/Invitation sent/)).not.toBeInTheDocument();
  });

  it("revokes a pending invitation and reads the invitations again", async () => {
    const world = { spaces: [HOME], members: [SAM], invitations: [PENDING] };
    const operations = ownerOperations(world, {
      revokeInvitation: vi.fn(async () => {
        world.invitations = [];
      }),
    });
    renderPage(operations);
    const detail = await openSpace("Home");

    await userEvent.click(
      await within(detail).findByRole("button", { name: "Revoke the invitation for new@example.test" }),
    );

    expect(operations.revokeInvitation).toHaveBeenCalledExactlyOnceWith("s-home", "inv-1");
    expect(await within(detail).findByText("No pending invitations")).toBeInTheDocument();
  });

  it("changes a member's role", async () => {
    const world = { spaces: [HOME], members: [SAM, ALEX], invitations: [] as PendingSpaceInvitation[] };
    const operations = ownerOperations(world, {
      changeMemberRole: vi.fn(async () => {
        world.members = [SAM, { ...ALEX, role: "viewer" }];
      }),
    });
    renderPage(operations);
    const detail = await openSpace("Home");

    await userEvent.selectOptions(await within(detail).findByLabelText("Role of Alex Example"), "viewer");

    expect(operations.changeMemberRole).toHaveBeenCalledExactlyOnceWith("s-home", "u-alex", "viewer");
    await waitFor(() => expect(within(detail).getByLabelText("Role of Alex Example")).toHaveValue("viewer"));
  });

  it("removes a member", async () => {
    const world = { spaces: [HOME], members: [SAM, ALEX], invitations: [] as PendingSpaceInvitation[] };
    const operations = ownerOperations(world, {
      removeMember: vi.fn(async () => {
        world.members = [SAM, { ...ALEX, state: "removed" }];
      }),
    });
    renderPage(operations);
    const detail = await openSpace("Home");

    await userEvent.click(await within(detail).findByRole("button", { name: "Remove Alex Example" }));

    expect(operations.removeMember).toHaveBeenCalledExactlyOnceWith("s-home", "u-alex");
    await waitFor(() => expect(within(detail).queryByText("Alex Example")).not.toBeInTheDocument());
  });

  it("transfers ownership only after the confirmation, after which the former owner is an editor without owner actions", async () => {
    const world = { spaces: [HOME], members: [SAM, ALEX], invitations: [] as PendingSpaceInvitation[] };
    const operations = ownerOperations(world, {
      transferOwnership: vi.fn(async () => {
        world.spaces = [{ ...HOME, role: "editor" }];
        world.members = [
          { ...SAM, role: "editor" },
          { ...ALEX, role: "owner" },
        ];
      }),
    });
    renderPage(operations);
    const detail = await openSpace("Home");

    await userEvent.click(await within(detail).findByRole("button", { name: "Make Alex Example the owner" }));
    expect(
      within(detail).getByText("Make Alex Example the owner of this space? You will become an editor."),
    ).toBeInTheDocument();
    await userEvent.click(within(detail).getByRole("button", { name: "Cancel" }));
    expect(operations.transferOwnership).not.toHaveBeenCalled();

    await userEvent.click(within(detail).getByRole("button", { name: "Make Alex Example the owner" }));
    await userEvent.click(within(detail).getByRole("button", { name: "Transfer ownership" }));

    expect(operations.transferOwnership).toHaveBeenCalledExactlyOnceWith("s-home", "u-alex");
    expect(await within(detail).findByRole("button", { name: "Leave space" })).toBeInTheDocument();
    const samRow = within(detail).getByText("Sam Owner").closest("li")!;
    expect(samRow).toHaveTextContent("Editor");
    expect(within(detail).queryByRole("heading", { name: "Delete space" })).not.toBeInTheDocument();
    expect(within(detail).queryByRole("heading", { name: "Invite someone" })).not.toBeInTheDocument();
    expect(within(detail).queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("deletes the space only once the typed name equals its name, then returns to the list", async () => {
    const world = { spaces: [HOME], members: [SAM], invitations: [] as PendingSpaceInvitation[] };
    const operations = ownerOperations(world, {
      deleteSpace: vi.fn(async () => {
        world.spaces = [];
      }),
    });
    renderPage(operations);
    const detail = await openSpace("Home");
    const submit = within(detail).getByRole("button", { name: "Delete space" });
    const typed = within(detail).getByLabelText("Type Home to confirm");

    await userEvent.type(typed, "Hom");
    expect(submit).toBeDisabled();
    await userEvent.type(typed, "e");
    expect(submit).toBeEnabled();
    await userEvent.click(submit);

    expect(operations.deleteSpace).toHaveBeenCalledExactlyOnceWith("s-home", "Home");
    expect(await screen.findByText("You are not a member of any space yet")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Home" })).not.toBeInTheDocument();
  });
});

describe("SpacesPage leaving", () => {
  it("leaves only after the confirmation and returns to the list without the space", async () => {
    const world = { spaces: [CLUB], members: [SAM, ALEX], invitations: [] as PendingSpaceInvitation[] };
    const operations = ownerOperations(world, {
      leaveSpace: vi.fn(async () => {
        world.spaces = [];
      }),
    });
    renderPage(operations);
    const detail = await openSpace("Club");

    await userEvent.click(within(detail).getByRole("button", { name: "Leave space" }));
    await userEvent.click(within(detail).getByRole("button", { name: "Cancel" }));
    expect(operations.leaveSpace).not.toHaveBeenCalled();

    await userEvent.click(within(detail).getByRole("button", { name: "Leave space" }));
    expect(within(detail).getByText(/^Leave Club\?/)).toBeInTheDocument();
    await userEvent.click(within(detail).getByRole("button", { name: "Leave" }));

    expect(operations.leaveSpace).toHaveBeenCalledExactlyOnceWith("s-club");
    expect(await screen.findByText("You are not a member of any space yet")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Club" })).not.toBeInTheDocument();
  });
});

describe("SpacesPage refusals", () => {
  const MESSAGES = [
    ["space_owner_required", "spaces.failure.ownerRequired", "Only the owner of the space can do this."],
    [
      "space_owner_cannot_leave",
      "spaces.failure.ownerCannotLeave",
      "The owner cannot leave the space. Transfer ownership or delete the space instead.",
    ],
    [
      "space_member_is_owner",
      "spaces.failure.memberIsOwner",
      "The owner of the space cannot be changed or removed. Transfer ownership instead.",
    ],
    ["rate_limited", "spaces.failure.rateLimited", "Too many requests. Try again later."],
    [
      "validation_failed",
      "spaces.failure.validationFailed",
      "The entered values are not valid. Check them and try again.",
    ],
  ] as const;

  const CASES = MESSAGES.flatMap(
    ([code, key, english]) =>
      [
        [code, "en", english],
        [code, "cs", cs[key]],
      ] as const,
  );

  it.each(CASES)("shows the %s refusal in %s", async (code, locale, expected) => {
    const operations = ownerOperations(
      { spaces: [HOME], members: [SAM, ALEX], invitations: [] },
      {
        removeMember: vi.fn(async () => {
          throw new SpaceOperationError(code, 409);
        }),
      },
    );
    renderPage(operations, locale);
    const detail = await screen.findByRole("button", { name: "Home" }).then((button) => {
      return userEvent.click(button).then(() => screen.findByRole("region", { name: "Home" }));
    });

    await userEvent.click(
      await within(detail).findByRole("button", {
        name: locale === "en" ? "Remove Alex Example" : "Odebrat člena Alex Example",
      }),
    );

    expect(await within(detail).findByRole("alert")).toHaveTextContent(expected);
  });

  it("names every refusal code in both languages with a text of its own", () => {
    expect(MESSAGES.map(([code]) => code)).toEqual(SPACE_FAILURE_CODES.filter((code) => code !== "not_found"));
    expect(en["spaces.failure.notFound"]).toBe("This space or invitation is no longer available.");
    for (const [, key, english] of MESSAGES) {
      expect(en[key]).toBe(english);
      expect(cs[key]).not.toBe(english);
    }
    expect(cs["spaces.failure.notFound"]).not.toBe(en["spaces.failure.notFound"]);
  });

  it("shows any other failure with its message and leaves the page as it was", async () => {
    const operations = ownerOperations(
      { spaces: [HOME], members: [SAM, ALEX], invitations: [] },
      {
        removeMember: vi.fn(async () => {
          throw new OperationError("retryable", "internal_error", 500);
        }),
      },
    );
    renderPage(operations);
    const detail = await openSpace("Home");

    await userEvent.click(await within(detail).findByRole("button", { name: "Remove Alex Example" }));

    expect(await within(detail).findByRole("alert")).toHaveTextContent("The action failed: internal_error");
    expect(within(detail).getByText("Alex Example")).toBeInTheDocument();
  });

  it("returns to the list with the not-found message when a write answers 404", async () => {
    const world = { spaces: [HOME], members: [SAM, ALEX], invitations: [] as PendingSpaceInvitation[] };
    const operations = ownerOperations(world, {
      removeMember: vi.fn(async () => {
        world.spaces = [];
        throw new SpaceOperationError("not_found", 404);
      }),
    });
    renderPage(operations);
    const detail = await openSpace("Home");

    await userEvent.click(await within(detail).findByRole("button", { name: "Remove Alex Example" }));

    expect(await screen.findByText("This space or invitation is no longer available.")).toBeInTheDocument();
    expect(await screen.findByText("You are not a member of any space yet")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Home" })).not.toBeInTheDocument();
  });

  it("returns to the list when the members of the open space are no longer readable", async () => {
    const world = { spaces: [HOME], members: [SAM], invitations: [] as PendingSpaceInvitation[] };
    const operations = ownerOperations(world, {
      listMembers: vi.fn(async () => {
        world.spaces = [];
        throw new SpaceOperationError("not_found", 404);
      }),
    });
    renderPage(operations);

    await userEvent.click(await screen.findByRole("button", { name: "Home" }));

    expect(await screen.findByText("You are not a member of any space yet")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Home" })).not.toBeInTheDocument();
  });
});

describe("SpacesPage calendar feed link", () => {
  const SINCE = "2026-12-01T10:00:00.000Z";
  const NEW_PATH = "/api/calendar/feeds/new-token";
  const NEW_URL = `${window.location.origin}${NEW_PATH}`;

  /** A feed link the fake server keeps, so a write changes what the next status read answers. */
  function feedOperations(
    link: { active: boolean; createdAt: string | null },
    overrides: Partial<SpaceOperations> = {},
  ) {
    return makeSpaceOperations({
      listSpaces: vi.fn(async () => [HOME]),
      listMembers: vi.fn(async () => [SAM]),
      feedLinkStatus: vi.fn(async () => ({ ...link })),
      replaceFeedLink: vi.fn(async () => {
        link.active = true;
        link.createdAt = "2026-12-10T08:00:00.000Z";
        return { path: NEW_PATH, createdAt: link.createdAt };
      }),
      revokeFeedLink: vi.fn(async () => {
        link.active = false;
        link.createdAt = null;
      }),
      ...overrides,
    });
  }

  async function feedSection(name = "Home") {
    const detail = await openSpace(name);
    const heading = await within(detail).findByRole("heading", { name: "Calendar feed" });
    return heading.closest("section")!;
  }

  it("creates the link and shows its full address once, with a copy button", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const link = { active: false, createdAt: null as string | null };
    const operations = feedOperations(link);
    renderPage(operations);
    const section = await feedSection();
    expect(await within(section).findByText("You have no calendar feed link for this space.")).toBeInTheDocument();
    expect(within(section).queryByRole("button", { name: "Revoke link" })).not.toBeInTheDocument();

    await userEvent.click(within(section).getByRole("button", { name: "Create link" }));

    expect(operations.replaceFeedLink).toHaveBeenCalledExactlyOnceWith("s-home");
    expect(await within(section).findByLabelText("Your calendar feed link")).toHaveValue(NEW_URL);
    expect(
      await within(section).findByText(
        `Your calendar feed link has been active since ${formatDateTime("en", link.createdAt)}.`,
      ),
    ).toBeInTheDocument();
    expect(within(section).getByRole("button", { name: "Replace link" })).toBeInTheDocument();

    await userEvent.click(within(section).getByRole("button", { name: "Copy" }));

    expect(writeText).toHaveBeenCalledExactlyOnceWith(NEW_URL);
    expect(await within(section).findByRole("status")).toHaveTextContent("The link was copied.");
  });

  it("says so when the address could not be copied", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: vi.fn(async () => {
          throw new DOMException("denied", "NotAllowedError");
        }),
      },
      configurable: true,
    });
    const operations = feedOperations({ active: false, createdAt: null });
    renderPage(operations);
    const section = await feedSection();

    await userEvent.click(await within(section).findByRole("button", { name: "Create link" }));
    await userEvent.click(await within(section).findByRole("button", { name: "Copy" }));

    expect(await within(section).findByRole("alert")).toHaveTextContent("The link could not be copied.");
    expect(within(section).getByLabelText("Your calendar feed link")).toHaveValue(NEW_URL);
  });

  it("replaces an active link only after a confirmation and shows the new address", async () => {
    const operations = feedOperations({ active: true, createdAt: SINCE });
    renderPage(operations);
    const section = await feedSection();
    expect(
      await within(section).findByText(`Your calendar feed link has been active since ${formatDateTime("en", SINCE)}.`),
    ).toBeInTheDocument();
    expect(within(section).queryByRole("button", { name: "Create link" })).not.toBeInTheDocument();

    await userEvent.click(within(section).getByRole("button", { name: "Replace link" }));
    expect(within(section).getByText("Replace your link? The old link stops working.")).toBeInTheDocument();
    expect(operations.replaceFeedLink).not.toHaveBeenCalled();
    await userEvent.click(within(section).getByRole("button", { name: "Cancel" }));
    expect(operations.replaceFeedLink).not.toHaveBeenCalled();

    await userEvent.click(within(section).getByRole("button", { name: "Replace link" }));
    await userEvent.click(within(section).getByRole("button", { name: "Replace" }));

    expect(operations.replaceFeedLink).toHaveBeenCalledExactlyOnceWith("s-home");
    expect(await within(section).findByLabelText("Your calendar feed link")).toHaveValue(NEW_URL);
  });

  it("revokes the link only after a confirmation, shows the section inactive and drops the address", async () => {
    const operations = feedOperations({ active: false, createdAt: null });
    renderPage(operations);
    const section = await feedSection();
    await userEvent.click(await within(section).findByRole("button", { name: "Create link" }));
    expect(await within(section).findByLabelText("Your calendar feed link")).toBeInTheDocument();

    await userEvent.click(await within(section).findByRole("button", { name: "Revoke link" }));
    expect(operations.revokeFeedLink).not.toHaveBeenCalled();
    await userEvent.click(within(section).getByRole("button", { name: "Revoke" }));

    expect(operations.revokeFeedLink).toHaveBeenCalledExactlyOnceWith("s-home");
    expect(await within(section).findByText("You have no calendar feed link for this space.")).toBeInTheDocument();
    expect(within(section).queryByLabelText("Your calendar feed link")).not.toBeInTheDocument();
    expect(within(section).getByRole("button", { name: "Create link" })).toBeInTheDocument();
  });

  it("offers a viewer the same section and lets them create their link", async () => {
    const viewerSpace = makeSpace({ id: "s-club", name: "Club", role: "viewer" });
    const link = { active: false, createdAt: null as string | null };
    const operations = feedOperations(link, { listSpaces: vi.fn(async () => [viewerSpace]) });
    renderPage(operations);
    const section = await feedSection("Club");

    await userEvent.click(await within(section).findByRole("button", { name: "Create link" }));

    expect(operations.replaceFeedLink).toHaveBeenCalledExactlyOnceWith("s-club");
    expect(await within(section).findByLabelText("Your calendar feed link")).toHaveValue(NEW_URL);
  });

  it("shows a refusal and keeps the previous state of the section", async () => {
    const operations = feedOperations(
      { active: true, createdAt: SINCE },
      {
        replaceFeedLink: vi.fn(async () => {
          throw new SpaceOperationError("rate_limited", 429);
        }),
      },
    );
    renderPage(operations);
    const section = await feedSection();

    await userEvent.click(await within(section).findByRole("button", { name: "Replace link" }));
    await userEvent.click(within(section).getByRole("button", { name: "Replace" }));

    expect(await within(section).findByRole("alert")).toHaveTextContent("Too many requests. Try again later.");
    expect(within(section).queryByLabelText("Your calendar feed link")).not.toBeInTheDocument();
    expect(
      within(section).getByText(`Your calendar feed link has been active since ${formatDateTime("en", SINCE)}.`),
    ).toBeInTheDocument();
    expect(within(section).getByRole("button", { name: "Replace link" })).toBeEnabled();
  });
});

describe("SpacesPage exports of the owner", () => {
  const CABIN = makeSpace({ id: "s-cabin", name: "Cabin", role: "owner" });

  async function exportSection(name: string, title = "Data export") {
    const detail = await openSpace(name);
    return within(within(detail).getByRole("heading", { name: title }).closest("section")!);
  }

  it.each([
    ["en", en],
    ["cs", cs],
  ] as const)("shows the owner in %s what the archive holds and the state of each export", async (locale, messages) => {
    const operations = ownerOperations(
      { spaces: [HOME], members: [SAM], invitations: [] },
      {
        listExports: vi.fn(async () => [
          makeExport({ id: "e-ready" }),
          makeExport({ id: "e-running", status: "running", expiresAt: null }),
          makeExport({ id: "e-pending", status: "pending", expiresAt: null }),
          makeExport({ id: "e-failed", status: "failed", expiresAt: null }),
        ]),
      },
    );
    renderPage(operations, locale);
    const section = await exportSection("Home", messages["account.exports.title"]);

    expect(section.getByText(messages["spaces.exports.description"])).toBeInTheDocument();
    for (const status of ["pending", "running", "ready", "failed"] as const) {
      expect(await section.findByText(messages[`account.exports.status.${status}`])).toBeInTheDocument();
    }
    const download = section.getByRole("link", { name: messages["account.exports.download"] });
    expect(download).toHaveAttribute("href", "/api/spaces/s-home/api/account/exports/e-ready/download");
    expect(download).toHaveAttribute("download");
    expect(operations.listExports).toHaveBeenCalledExactlyOnceWith("s-home");
  });

  it("requests an export of the open space and reads the list again, as Refresh does", async () => {
    const exports: TenantExport[] = [];
    const operations = ownerOperations(
      { spaces: [HOME], members: [SAM], invitations: [] },
      {
        listExports: vi.fn(async () => [...exports]),
        requestExport: vi.fn(async () => {
          const requested = makeExport({ status: "pending", completedAt: null, expiresAt: null, byteSize: null });
          exports.push(requested);
          return requested;
        }),
      },
    );
    renderPage(operations);
    const section = await exportSection("Home");
    await section.findByText("You have no exports yet");

    await userEvent.click(section.getByRole("button", { name: "Request export" }));

    expect(await section.findByText("Pending")).toBeInTheDocument();
    expect(operations.requestExport).toHaveBeenCalledExactlyOnceWith("s-home");

    exports[0] = makeExport();
    await userEvent.click(section.getByRole("button", { name: "Refresh" }));

    expect(await section.findByText("Ready")).toBeInTheDocument();
    expect(section.queryByText("Pending")).not.toBeInTheDocument();
  });

  it("explains a refused request in words", async () => {
    const operations = ownerOperations(
      { spaces: [HOME], members: [SAM], invitations: [] },
      {
        requestExport: vi.fn(async () => {
          throw new SpaceOperationError("space_owner_required", 403);
        }),
      },
    );
    renderPage(operations);
    const section = await exportSection("Home");

    await userEvent.click(section.getByRole("button", { name: "Request export" }));

    expect(await section.findByRole("alert")).toHaveTextContent("Only the owner of the space can do this.");
  });

  it("drops the exports of a space that is no longer open, a late answer included", async () => {
    let answerHome: (exports: TenantExport[]) => void = () => undefined;
    const homeExports = new Promise<TenantExport[]>((resolve) => (answerHome = resolve));
    const operations = ownerOperations(
      { spaces: [HOME, CABIN], members: [SAM], invitations: [] },
      {
        listExports: vi.fn((spaceId: string) =>
          spaceId === "s-home" ? homeExports : Promise.resolve([makeExport({ id: "e-cabin", status: "running" })]),
        ),
      },
    );
    renderPage(operations);
    await exportSection("Home");

    const cabin = await exportSection("Cabin");
    expect(await cabin.findByText("In progress")).toBeInTheDocument();
    await act(async () => answerHome([makeExport({ id: "e-home" })]));

    expect(cabin.getByText("In progress")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Download" })).not.toBeInTheDocument();

    const home = await exportSection("Home");
    expect(await home.findByRole("link", { name: "Download" })).toHaveAttribute(
      "href",
      "/api/spaces/s-home/api/account/exports/e-home/download",
    );
    expect(home.queryByText("In progress")).not.toBeInTheDocument();
  });

  it("takes the section away once the ownership is transferred", async () => {
    const world = { spaces: [HOME], members: [SAM, ALEX], invitations: [] as PendingSpaceInvitation[] };
    const operations = ownerOperations(world, {
      listExports: vi.fn(async () => [makeExport()]),
      transferOwnership: vi.fn(async () => {
        world.spaces = [{ ...HOME, role: "editor" }];
      }),
    });
    renderPage(operations);
    const section = await exportSection("Home");
    await section.findByRole("link", { name: "Download" });

    await userEvent.click(await screen.findByRole("button", { name: "Make Alex Example the owner" }));
    await userEvent.click(screen.getByRole("button", { name: "Transfer ownership" }));

    await waitFor(() => expect(screen.queryByRole("heading", { name: "Data export" })).not.toBeInTheDocument());
    expect(screen.queryByRole("link", { name: "Download" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Home" })).toBeInTheDocument();
  });
});
