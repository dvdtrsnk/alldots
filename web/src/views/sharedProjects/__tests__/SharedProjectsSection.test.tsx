import { useCallback } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "../../../i18n/index.js";
import { OperationError } from "../../../api/genericOperations.js";
import {
  SharedProjectOperationError,
  type ProjectSharingState,
  type SharedProject,
  type SharedProjectFailureCode,
  type SharedProjectOperations,
} from "../../../api/sharedProjectOperations.js";
import { makeSharedProject, makeSharedProjectOperations } from "../../../test/fakeSharedProjectOperations.js";
import { SharedProjectsSection } from "../SharedProjectsSection.js";
import { SHARING_POLL_MS } from "../useProjectSharing.js";
import { useRefreshableResource } from "../useRefreshableResource.js";

const OWN = makeSharedProject({ spaceId: "s-own", projectId: "p-own", name: "Cottage", role: "owner" });
const EDITED = makeSharedProject({ spaceId: "s-edit", projectId: "p-edit", name: "Trip", role: "editor" });
const READ = makeSharedProject({ spaceId: "s-read", projectId: "p-read", name: "Club", role: "viewer" });

/** The section as the account page holds it: it reads the list, and reads it again on every change. */
function Harness({ operations, onChanged }: { operations: SharedProjectOperations; onChanged: () => void }) {
  const { resource, reload } = useRefreshableResource(() => operations.listSharedProjects(), [operations]);
  const changed = useCallback(() => {
    onChanged();
    reload();
  }, [onChanged, reload]);
  return <SharedProjectsSection projects={resource} onRetry={reload} operations={operations} onChanged={changed} />;
}

function renderSection(projects: SharedProject[], overrides: Partial<SharedProjectOperations> = {}) {
  const operations = makeSharedProjectOperations({ listSharedProjects: vi.fn(async () => projects), ...overrides });
  const onChanged = vi.fn();
  const view = render(
    <I18nProvider locale="en">
      <Harness operations={operations} onChanged={onChanged} />
    </I18nProvider>,
  );
  return { operations, onChanged, view };
}

const row = async (name: string) => within((await screen.findByRole("heading", { name })).closest("li")!);
const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
const refusal = (code: SharedProjectFailureCode, status: number) =>
  vi.fn(async () => {
    throw new SharedProjectOperationError(code, status);
  });
const failure = (status: number, message: string) =>
  vi.fn(async () => {
    throw new OperationError("retryable", message, status);
  });

const END = "End the sharing of Cottage";
const CONFIRM_END = "End sharing";
const LEAVE = "Leave the project Trip";
const EXPORT = "Export the data of Cottage";

async function confirmEnd() {
  await user().click(await screen.findByRole("button", { name: END }));
  await user().click(screen.getByRole("button", { name: CONFIRM_END }));
}

/** Lets the running timers and reads of a poll finish. */
async function poll(times = 1) {
  for (let turn = 0; turn < times; turn += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SHARING_POLL_MS);
    });
  }
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("SharedProjectsSection", () => {
  it("shows the section with its link to the invitations and one row per project with the role", async () => {
    renderSection([OWN, EDITED, READ]);

    expect((await row("Cottage")).getByText("You are the owner")).toBeInTheDocument();
    expect((await row("Trip")).getByText("You can edit")).toBeInTheDocument();
    expect((await row("Club")).getByText("You can read")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Invitations to projects" })).toHaveAttribute(
      "href",
      "?page=project-invitations",
    );
    expect(document.getElementById("shared-projects")).toContainElement(screen.getByRole("heading", { name: "Trip" }));
  });

  it("says so when there is no shared project", async () => {
    renderSection([]);

    expect(await screen.findByText("You have no shared projects")).toBeInTheDocument();
  });

  it("offers a retry when the list cannot be read", async () => {
    const listSharedProjects = vi
      .fn<SharedProjectOperations["listSharedProjects"]>()
      .mockRejectedValueOnce(new OperationError("retryable", "down", 500))
      .mockResolvedValueOnce([EDITED]);
    renderSection([], { listSharedProjects });

    await user().click(await screen.findByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("heading", { name: "Trip" })).toBeInTheDocument();
  });

  it("gives the owner the end and the export and no way to leave", async () => {
    renderSection([OWN]);
    const own = await row("Cottage");

    expect(await own.findByRole("button", { name: END })).toBeInTheDocument();
    expect(own.getByRole("button", { name: EXPORT })).toHaveAttribute("aria-expanded", "false");
    expect(own.queryByRole("button", { name: /^Leave/ })).not.toBeInTheDocument();
  });

  it.each([EDITED, READ])("lets an $role leave and offers neither the end nor the export", async (project) => {
    const { operations } = renderSection([project]);
    const member = await row(project.name);

    expect(member.getByRole("button", { name: `Leave the project ${project.name}` })).toBeInTheDocument();
    expect(member.queryByRole("button", { name: /End the sharing|Export the data/ })).not.toBeInTheDocument();
    expect(operations.sharingState).not.toHaveBeenCalled();
  });

  it.each([
    [OWN, END, CONFIRM_END, /The project disappears for the others, and they are told so\./],
    [EDITED, LEAVE, "Leave", /stays in the project, except your health records, which are removed from it\./],
  ] as const)("asks before it acts and sends nothing after a cancel", async (project, open, confirm, says) => {
    const { operations } = renderSection([project]);

    await user().click(await screen.findByRole("button", { name: open }));
    expect(screen.getByRole("button", { name: confirm })).toBeInTheDocument();
    expect(screen.getByText(says)).toBeInTheDocument();
    await user().click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.getByRole("button", { name: open })).toBeInTheDocument();
    expect(operations.endSharing).not.toHaveBeenCalled();
    expect(operations.leaveProject).not.toHaveBeenCalled();
  });

  it("leaves a project by its space id, removes the row with a notice and reads the list again", async () => {
    const { operations, onChanged } = renderSection([EDITED]);

    await user().click(await screen.findByRole("button", { name: LEAVE }));
    await user().click(screen.getByRole("button", { name: "Leave" }));

    expect(await screen.findByText("You left the project Trip.")).toHaveAttribute("role", "status");
    expect(operations.leaveProject).toHaveBeenCalledExactlyOnceWith("s-edit");
    // The fake still lists the project: it is left out all the same.
    await waitFor(() => expect(operations.listSharedProjects).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("heading", { name: "Trip" })).not.toBeInTheDocument();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("ends the sharing by the project's id, reads the state until it is none and removes the row", async () => {
    const sharingState = vi
      .fn<SharedProjectOperations["sharingState"]>()
      .mockResolvedValueOnce("shared")
      .mockResolvedValueOnce("ending")
      .mockResolvedValue("none");
    const { operations, onChanged } = renderSection([OWN], { sharingState });

    await confirmEnd();

    expect(operations.endSharing).toHaveBeenCalledExactlyOnceWith("p-own");
    expect(await screen.findByText(/The sharing is ending\./)).toHaveAttribute("role", "status");
    expect((await row("Cottage")).queryByRole("button")).not.toBeInTheDocument();
    expect(sharingState).toHaveBeenCalledTimes(1);
    await poll();
    expect(sharingState).toHaveBeenCalledTimes(2);
    await poll();
    expect(sharingState).toHaveBeenCalledTimes(3);
    expect(sharingState).toHaveBeenLastCalledWith("p-own");

    expect(screen.queryByRole("heading", { name: "Cottage" })).not.toBeInTheDocument();
    expect(screen.getByText("The sharing of Cottage has ended. The project is only yours now.")).toHaveAttribute(
      "role",
      "status",
    );
    expect(onChanged).toHaveBeenCalledTimes(1);
    await poll(3);
    expect(sharingState).toHaveBeenCalledTimes(3);
  });

  it("waits SHARING_POLL_MS from the last answer before it reads again", async () => {
    let answer: (state: ProjectSharingState) => void = () => undefined;
    const sharingState = vi
      .fn<SharedProjectOperations["sharingState"]>()
      .mockResolvedValueOnce("ending")
      .mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    renderSection([OWN], { sharingState });
    await screen.findByText(/The sharing is ending\./);

    await poll(3);
    // The second read is unanswered, so no third one is made and the state stays on screen.
    expect(sharingState).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/The sharing is ending\./)).toBeInTheDocument();
    await act(async () => answer("ending"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SHARING_POLL_MS / 2);
    });
    expect(sharingState).toHaveBeenCalledTimes(2);
    await poll();
    expect(sharingState).toHaveBeenCalledTimes(3);
  });

  it("shows a sharing that was ending when the page was opened, and finishes it without a new request", async () => {
    const sharingState = vi
      .fn<SharedProjectOperations["sharingState"]>()
      .mockResolvedValueOnce("ending")
      .mockResolvedValue("none");
    const { operations } = renderSection([OWN], { sharingState });

    expect(await screen.findByText(/The sharing is ending\./)).toHaveAttribute("role", "status");
    expect((await row("Cottage")).queryByRole("button")).not.toBeInTheDocument();
    await poll();

    expect(await screen.findByText(/The sharing of Cottage has ended\./)).toBeInTheDocument();
    expect(operations.endSharing).not.toHaveBeenCalled();
  });

  it("shows the loading state while the sharing is being prepared and reads again until it is shared", async () => {
    const sharingState = vi
      .fn<SharedProjectOperations["sharingState"]>()
      .mockResolvedValueOnce("preparing")
      .mockResolvedValue("shared");
    renderSection([OWN], { sharingState });
    const own = await row("Cottage");

    expect(await own.findByText("Loading…")).toBeInTheDocument();
    expect(own.queryByRole("button")).not.toBeInTheDocument();
    await poll();

    expect(await own.findByRole("button", { name: END })).toBeInTheDocument();
    await poll(3);
    expect(sharingState).toHaveBeenCalledTimes(2);
  });

  it("stops reading once the row is gone from the page", async () => {
    const sharingState = vi.fn(async (): Promise<ProjectSharingState> => "ending");
    const { view } = renderSection([OWN], { sharingState });
    await screen.findByText(/The sharing is ending\./);

    view.unmount();
    await poll(3);

    expect(sharingState).toHaveBeenCalledTimes(1);
  });

  it("does not read again while the sharing has failed, and offers a new attempt that ends well", async () => {
    const sharingState = vi
      .fn<SharedProjectOperations["sharingState"]>()
      .mockResolvedValueOnce("failed")
      .mockResolvedValue("none");
    const { operations } = renderSection([OWN], { sharingState });

    const own = await row("Cottage");
    expect(await own.findByRole("alert")).toHaveTextContent("The sharing could not be ended.");
    expect(own.getByRole("button", { name: EXPORT })).toBeInTheDocument();
    await poll(3);
    expect(sharingState).toHaveBeenCalledTimes(1);

    await confirmEnd();
    await poll();

    expect(operations.endSharing).toHaveBeenCalledExactlyOnceWith("p-own");
    expect(await screen.findByText(/The sharing of Cottage has ended\./)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Cottage" })).not.toBeInTheDocument();
  });

  it.each([
    ["failed", "The sharing could not be ended."],
    ["shared", null],
  ] as const)("brings the controls back when a read during the end answers %s", async (state, alert) => {
    const sharingState = vi
      .fn<SharedProjectOperations["sharingState"]>()
      .mockResolvedValueOnce("ending")
      .mockResolvedValue(state);
    renderSection([OWN], { sharingState });
    await screen.findByText(/The sharing is ending\./);
    await poll();

    const own = await row("Cottage");
    expect(await own.findByRole("button", { name: END })).toBeEnabled();
    expect(own.queryByRole("alert")?.textContent ?? null).toEqual(alert && expect.stringContaining(alert));
    await poll(3);
    expect(sharingState).toHaveBeenCalledTimes(2);
  });

  it("shows the state the end itself answers", async () => {
    renderSection([OWN], { endSharing: vi.fn(async (): Promise<ProjectSharingState> => "failed") });

    await confirmEnd();

    expect(await screen.findByRole("alert")).toHaveTextContent("The sharing could not be ended.");
    expect(screen.queryByText(/The sharing is ending\./)).not.toBeInTheDocument();
  });

  it("disables the control while its request is unanswered", async () => {
    renderSection([EDITED], { leaveProject: vi.fn(() => new Promise<void>(() => undefined)) });

    await user().click(await screen.findByRole("button", { name: LEAVE }));
    await user().click(screen.getByRole("button", { name: "Leave" }));

    expect(screen.getByRole("button", { name: LEAVE })).toBeDisabled();
  });

  it("offers a retry when a read fails while the sharing ends", async () => {
    const sharingState = vi
      .fn<SharedProjectOperations["sharingState"]>()
      .mockResolvedValueOnce("ending")
      .mockRejectedValueOnce(new OperationError("retryable", "down", 500))
      .mockResolvedValue("none");
    renderSection([OWN], { sharingState });
    await screen.findByText(/The sharing is ending\./);
    await poll();

    const retry = await screen.findByRole("button", { name: "Try again" });
    await poll(3);
    expect(sharingState).toHaveBeenCalledTimes(2);
    await user().click(retry);

    expect(await screen.findByText(/The sharing of Cottage has ended\./)).toBeInTheDocument();
  });

  it("removes a row whose sharing state is not found", async () => {
    const { onChanged } = renderSection([OWN], { sharingState: refusal("not_found", 404) });

    expect(await screen.findByText("The project Cottage is no longer available to you here.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Cottage" })).not.toBeInTheDocument();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["not_found", 404, "The project Cottage is no longer available to you here."],
    ["project_not_shared", 409, "The sharing of Cottage has ended. The project is only yours now."],
  ] as const)("removes the row on a %s answer to the end", async (code, status, notice) => {
    const { onChanged } = renderSection([OWN], { endSharing: refusal(code, status) });

    await confirmEnd();

    expect(await screen.findByText(notice)).toHaveAttribute("role", "status");
    expect(screen.queryByRole("heading", { name: "Cottage" })).not.toBeInTheDocument();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("removes the row on a not_found answer to leaving", async () => {
    renderSection([EDITED], { leaveProject: refusal("not_found", 404) });

    await user().click(await screen.findByRole("button", { name: LEAVE }));
    await user().click(screen.getByRole("button", { name: "Leave" }));

    expect(await screen.findByText("The project Trip is no longer available to you here.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Trip" })).not.toBeInTheDocument();
  });

  it("says why the end was refused to somebody who is not the owner any more and reads the list again", async () => {
    const listSharedProjects = vi
      .fn<SharedProjectOperations["listSharedProjects"]>()
      .mockResolvedValueOnce([OWN])
      .mockResolvedValue([{ ...OWN, role: "editor" }]);
    renderSection([], { listSharedProjects, endSharing: refusal("space_owner_required", 403) });

    await confirmEnd();

    expect(await screen.findByRole("alert")).toHaveTextContent("Only the owner of the project can do this.");
    const member = await row("Cottage");
    expect(await member.findByRole("button", { name: "Leave the project Cottage" })).toBeEnabled();
    expect(member.queryByRole("button", { name: END })).not.toBeInTheDocument();
  });

  it("says why leaving was refused to somebody who owns the project now and reads the list again", async () => {
    const listSharedProjects = vi
      .fn<SharedProjectOperations["listSharedProjects"]>()
      .mockResolvedValueOnce([EDITED])
      .mockResolvedValue([{ ...EDITED, role: "owner" }]);
    renderSection([], { listSharedProjects, leaveProject: refusal("space_owner_cannot_leave", 409) });

    await user().click(await screen.findByRole("button", { name: LEAVE }));
    await user().click(screen.getByRole("button", { name: "Leave" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("You own this project now, so you cannot leave it.");
    expect(await screen.findByRole("button", { name: "End the sharing of Trip" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: LEAVE })).not.toBeInTheDocument();
  });

  it.each([
    ["a 500", failure(500, "internal_error"), "The action failed: internal_error"],
    ["a 429", refusal("rate_limited", 429), "Too many requests. Try again later."],
    ["a running transfer", refusal("project_transfer_running", 409), "The sharing of the project is just changing."],
  ] as const)("keeps %s at the row with the controls usable", async (_label, action, text) => {
    const { onChanged } = renderSection([OWN, EDITED], { endSharing: action, leaveProject: action });

    await confirmEnd();
    const own = await row("Cottage");
    expect(await own.findByRole("alert")).toHaveTextContent(text);
    expect(own.getByRole("button", { name: END })).toBeEnabled();

    await user().click(screen.getByRole("button", { name: LEAVE }));
    await user().click(screen.getByRole("button", { name: "Leave" }));
    const member = await row("Trip");
    expect(await member.findByRole("alert")).toHaveTextContent(text);
    expect(member.getByRole("button", { name: LEAVE })).toBeEnabled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("makes no request for the exports before the export is opened, then asks for the project's space", async () => {
    const { operations } = renderSection([OWN], {
      listExports: vi.fn(async () => [
        {
          id: "export-1",
          status: "ready" as const,
          createdAt: "2026-10-18T10:00:00.000Z",
          completedAt: "2026-10-18T10:05:00.000Z",
          expiresAt: "2026-10-25T10:05:00.000Z",
          byteSize: 2048,
        },
      ]),
    });
    const toggle = await screen.findByRole("button", { name: EXPORT });
    expect(operations.listExports).not.toHaveBeenCalled();

    await user().click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByRole("link", { name: "Download" })).toHaveAttribute(
      "href",
      "/api/spaces/s-own/api/account/exports/export-1/download",
    );
    expect(operations.listExports).toHaveBeenCalledExactlyOnceWith("s-own");
    expect(screen.getByRole("heading", { level: 4, name: "Data export" })).toBeInTheDocument();
    expect(screen.getByText(/Request an archive of this project/)).toBeInTheDocument();
    await user().click(screen.getByRole("button", { name: "Request export" }));
    expect(operations.requestExport).toHaveBeenCalledExactlyOnceWith("s-own");
  });

  it("keeps an open export as it is when the list is read again, and closes it on a second press", async () => {
    const { operations } = renderSection([OWN, EDITED]);
    const toggle = await screen.findByRole("button", { name: EXPORT });
    await user().click(toggle);
    await screen.findByText("You have no exports yet");

    await user().click(screen.getByRole("button", { name: LEAVE }));
    await user().click(screen.getByRole("button", { name: "Leave" }));
    await waitFor(() => expect(operations.listSharedProjects).toHaveBeenCalledTimes(2));

    expect(operations.listExports).toHaveBeenCalledTimes(1);
    await user().click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("heading", { name: "Data export" })).not.toBeInTheDocument();
  });

  it("shows a refused export request with the text of the refusal", async () => {
    renderSection([OWN], { requestExport: refusal("rate_limited", 429) });

    await user().click(await screen.findByRole("button", { name: EXPORT }));
    await user().click(await screen.findByRole("button", { name: "Request export" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Too many requests. Try again later.");
  });
});
