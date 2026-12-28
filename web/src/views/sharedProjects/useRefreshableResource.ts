import { useCallback, useEffect, useState } from "react";
import { toOperationError } from "../../api/genericOperations.js";
import type { AsyncResource } from "../mailbox/useAsyncResource.js";

/**
 * One async read like `useAsyncResource`, except that `reload` keeps the value on screen until the
 * new answer arrives, so a page that reads again after each write does not unmount what it is
 * showing. The first read, and a read that failed, show their own state.
 */
export function useRefreshableResource<T>(
  load: () => Promise<T>,
  deps: readonly unknown[],
): { resource: AsyncResource<T>; reload: () => void } {
  const [resource, setResource] = useState<AsyncResource<T>>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  // The caller's `load` closure is recreated on every render; the declared deps (plus the
  // reload counter) are what actually decide when to read again.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(load, [...deps, attempt]);

  useEffect(() => {
    let current = true;
    run().then(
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
  }, [run]);

  const reload = useCallback(() => setAttempt((value) => value + 1), []);
  return { resource, reload };
}
