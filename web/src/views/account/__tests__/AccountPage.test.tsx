import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "../../../i18n/index.js";
import { OperationError } from "../../../api/genericOperations.js";
import {
  SpaceOwnershipPendingError,
  type AccountOperations,
  type TenantExport,
} from "../../../api/accountOperations.js";
import type { SpaceOperations } from "../../../api/spaceOperations.js";
import { makeSpace, makeSpaceOperations } from "../../../test/fakeSpaceOperations.js";
import { AccountPage } from "../AccountPage.js";

function makeExport(overrides: Partial<TenantExport> = {}): TenantExport {
  return {
    id: "export-1",
    status: "ready",
    createdAt: "2026-10-18T10:00:00.000Z",
    completedAt: "2026-10-18T10:05:00.000Z",
    expiresAt: "2026-10-25T10:05:00.000Z",
    byteSize: 2048,
    ...overrides,
  };
}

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
  spaceOperations: SpaceOperations = makeSpaceOperations(),
) {
  render(
    <I18nProvider locale="en">
      <AccountPage operations={operations} spaceOperations={spaceOperations} onAccountDeleted={onAccountDeleted} />
    </I18nProvider>,
  );
  return { onAccountDeleted };
}

afterEach(() => {
  cleanup();
});

describe("AccountPage exports", () => {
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

  it("names the owned spaces and links to the spaces page when the deletion is refused for ownership", async () => {
    const home = makeSpace({ id: "0d0b2f55-8f7f-4a6f-9c2e-0a5a1d7f3c11", name: "Home" });
    const trip = makeSpace({ id: "5b6e8a54-1a52-4f5b-8d7a-6a2d3c9e4f22", name: "Trip" });
    const solo = makeSpace({ id: "7e9f1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b", name: "Solo" });
    const operations = makeOperations({
      deleteAccount: vi.fn(async () => {
        throw new SpaceOwnershipPendingError([home.id, trip.id], 409);
      }),
    });
    const spaceOperations = makeSpaceOperations({ listSpaces: vi.fn(async () => [home, solo, trip]) });
    const { onAccountDeleted } = renderPage(operations, vi.fn(), spaceOperations);

    await userEvent.type(screen.getByLabelText("Password"), "pw");
    await userEvent.click(screen.getByRole("button", { name: "Delete my account" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your account still owns spaces with other members.");
    expect(await within(alert).findByText("Home")).toBeInTheDocument();
    expect(within(alert).getByText("Trip")).toBeInTheDocument();
    expect(within(alert).queryByText("Solo")).not.toBeInTheDocument();
    expect(within(alert).getByRole("link", { name: "Open spaces" })).toHaveAttribute("href", "?page=spaces");
    expect(onAccountDeleted).not.toHaveBeenCalled();
  });

  it("drops the ownership refusal when the next deletion attempt fails differently", async () => {
    const deleteAccount = vi
      .fn<AccountOperations["deleteAccount"]>()
      .mockRejectedValueOnce(new SpaceOwnershipPendingError(["0d0b2f55-8f7f-4a6f-9c2e-0a5a1d7f3c11"], 409))
      .mockRejectedValueOnce(new OperationError("retryable", "boom", 500));
    renderPage(makeOperations({ deleteAccount }));

    await userEvent.type(screen.getByLabelText("Password"), "pw");
    await userEvent.click(screen.getByRole("button", { name: "Delete my account" }));
    await screen.findByRole("link", { name: "Open spaces" });
    await userEvent.type(screen.getByLabelText("Password"), "pw");
    await userEvent.click(screen.getByRole("button", { name: "Delete my account" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("The account could not be deleted: boom");
    expect(screen.queryByRole("link", { name: "Open spaces" })).not.toBeInTheDocument();
  });
});
