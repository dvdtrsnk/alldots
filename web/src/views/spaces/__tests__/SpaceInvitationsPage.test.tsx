import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "../../../i18n/index.js";
import { OperationError } from "../../../api/genericOperations.js";
import { SpaceOperationError, type SpaceOperations } from "../../../api/spaceOperations.js";
import { makeOwnInvitation, makeSpaceOperations } from "../../../test/fakeSpaceOperations.js";
import { SpaceInvitationsPage } from "../SpaceInvitationsPage.js";

const FAMILY = makeOwnInvitation({ id: "inv-family", spaceName: "Family", inviterName: "Sam Owner", role: "editor" });
const CLUB = makeOwnInvitation({ id: "inv-club", spaceName: "Club", inviterName: "Kim Chair", role: "viewer" });

function renderPage(operations: SpaceOperations) {
  render(
    <I18nProvider locale="en">
      <SpaceInvitationsPage operations={operations} />
    </I18nProvider>,
  );
}

afterEach(() => {
  cleanup();
});

describe("SpaceInvitationsPage", () => {
  it("lists each pending invitation with its space, inviter, role and expiry", async () => {
    renderPage(makeSpaceOperations({ listOwnInvitations: vi.fn(async () => [FAMILY, CLUB]) }));

    const rows = await screen.findAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Sam Owner invites you to Family as Editor");
    expect(rows[0]).toHaveTextContent(/Expires .*2026/);
    expect(rows[1]).toHaveTextContent("Kim Chair invites you to Club as Viewer");
  });

  it("says so when no invitation is pending", async () => {
    renderPage(makeSpaceOperations());

    expect(await screen.findByText("You have no pending invitations")).toBeInTheDocument();
  });

  it("accepts an invitation and links to the spaces page", async () => {
    const operations = makeSpaceOperations({ listOwnInvitations: vi.fn(async () => [FAMILY, CLUB]) });
    renderPage(operations);

    await userEvent.click(await screen.findByRole("button", { name: "Accept the invitation to Family" }));

    expect(operations.acceptInvitation).toHaveBeenCalledExactlyOnceWith("inv-family");
    expect(await screen.findByText("You joined Family.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open spaces" })).toHaveAttribute("href", "?page=spaces");
    expect(screen.queryByRole("button", { name: "Accept the invitation to Family" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Accept the invitation to Club" })).toBeInTheDocument();
  });

  it("declines an invitation without linking to the spaces page", async () => {
    const operations = makeSpaceOperations({ listOwnInvitations: vi.fn(async () => [FAMILY]) });
    renderPage(operations);

    await userEvent.click(await screen.findByRole("button", { name: "Decline the invitation to Family" }));

    expect(operations.declineInvitation).toHaveBeenCalledExactlyOnceWith("inv-family");
    expect(await screen.findByText("You declined the invitation to Family.")).toBeInTheDocument();
    expect(operations.acceptInvitation).not.toHaveBeenCalled();
    expect(screen.queryByRole("link", { name: "Open spaces" })).not.toBeInTheDocument();
  });

  it.each([
    ["accept", "Accept the invitation to Family"],
    ["decline", "Decline the invitation to Family"],
  ] as const)("shows an invitation the server no longer knows as unavailable and removes it on %s", async (_, name) => {
    const gone = vi.fn(async () => {
      throw new SpaceOperationError("not_found", 404);
    });
    const operations = makeSpaceOperations({
      listOwnInvitations: vi.fn(async () => [FAMILY, CLUB]),
      acceptInvitation: gone,
      declineInvitation: gone,
    });
    renderPage(operations);

    await userEvent.click(await screen.findByRole("button", { name }));

    expect(await screen.findByText("An invitation is no longer available.")).toBeInTheDocument();
    expect(screen.queryByText(/invites you to Family/)).not.toBeInTheDocument();
    expect(screen.getByText(/invites you to Club/)).toBeInTheDocument();
  });

  it("shows any other failure on its invitation and keeps both answers available", async () => {
    const operations = makeSpaceOperations({
      listOwnInvitations: vi.fn(async () => [FAMILY]),
      acceptInvitation: vi.fn(async () => {
        throw new OperationError("retryable", "internal_error", 500);
      }),
    });
    renderPage(operations);

    await userEvent.click(await screen.findByRole("button", { name: "Accept the invitation to Family" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("The action failed: internal_error");
    expect(screen.getByRole("button", { name: "Accept the invitation to Family" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Decline the invitation to Family" })).toBeEnabled();
  });
});
