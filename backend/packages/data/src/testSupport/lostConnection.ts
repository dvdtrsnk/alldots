import type { Pool } from "pg";
import { runDetachedAsSystem } from "@alldots/shared";

/** `target` on which the transaction number `transactions` commits and then reports a lost connection. */
export function losingAnswerOfCommit(target: Pool, transactions: number): Pool {
  return runningAfterCommit(target, transactions, () => {
    throw new Error("The connection was lost");
  });
}

/**
 * `target` on which `work` runs right after the transaction number `transactions` committed, before its caller goes on
 * and outside the caller's tenant.
 */
export function runningAfterCommit(target: Pool, transactions: number, work: () => unknown): Pool {
  let commits = 0;
  return new Proxy(target, {
    get(inner, key, receiver) {
      if (key !== "connect") return Reflect.get(inner, key, receiver);
      return async () => {
        const client = await inner.connect();
        return new Proxy(client, {
          get(connection, property, original) {
            if (property !== "query") return Reflect.get(connection, property, original);
            return new Proxy(connection.query.bind(connection), {
              async apply(query, self, args: unknown[]) {
                const result: unknown = await Reflect.apply(query, self, args);
                if (args[0] === "COMMIT" && ++commits === transactions) {
                  await runDetachedAsSystem("test", work);
                }
                return result;
              },
            });
          },
        });
      };
    },
  });
}
