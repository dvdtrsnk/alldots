import { useCallback, useEffect, useState } from "react";
import { toOperationError } from "../../api/genericOperations.js";
import type { ProjectSharingState, SharedProjectOperations } from "../../api/sharedProjectOperations.js";
import type { AsyncResource } from "../mailbox/useAsyncResource.js";

/** How long after an answer that the sharing is still changing the state is read again. */
export const SHARING_POLL_MS = 2000;

/**
 * The state of the sharing of an own project. While the sharing is being prepared or ended, the state is read again
 * `SHARING_POLL_MS` after each answer and stays on screen meanwhile. `reload` reads anew behind the loading state;
 * `show` puts a state the server has just answered on screen at once.
 */
export function useProjectSharing(operations: SharedProjectOperations, projectId: string) {
  const [resource, setResource] = useState<AsyncResource<ProjectSharingState>>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    operations.sharingState(projectId).then(
      (value) => {
        if (current) setResource({ status: "ready", value });
      },
      (error: unknown) => {
        if (current) setResource({ status: "failed", error: toOperationError(error) });
      },
    );
    return () => {
      current = false;
    };
  }, [operations, projectId, attempt]);

  // Every answer is a new `resource`, so an unchanged state schedules the next read as well.
  useEffect(() => {
    if (resource.status !== "ready" || (resource.value !== "ending" && resource.value !== "preparing")) return;
    const timer = setTimeout(() => setAttempt((value) => value + 1), SHARING_POLL_MS);
    return () => clearTimeout(timer);
  }, [resource]);

  const reload = useCallback(() => {
    setResource({ status: "loading" });
    setAttempt((value) => value + 1);
  }, []);
  const show = useCallback((value: ProjectSharingState) => setResource({ status: "ready", value }), []);

  return { resource, reload, show };
}
