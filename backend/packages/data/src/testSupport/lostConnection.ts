import type { Pool } from "pg";
import { runDetachedAsSystem } from "@alldots/shared";

/** Runs around each query of one checked-out connection; `run` sends it. */
type QueryInterceptor = (statement: unknown, run: () => Promise<unknown>) => Promise<unknown>;

/** `target` whose every checked-out connection sends its queries through an interceptor of its own. */
function interceptingQueries(target: Pool, interceptorOfConnection: () => QueryInterceptor): Pool {
  return new Proxy(target, {
    get(inner, key, receiver) {
      // `query` checks out its connection through a `connect` with a callback, which the one below does not take.
      if (key === "query") return inner.query.bind(inner);
      if (key !== "connect") return Reflect.get(inner, key, receiver);
      return async () => {
        const client = await inner.connect();
        const intercept = interceptorOfConnection();
        return new Proxy(client, {
          get(connection, property, original) {
            if (property !== "query") return Reflect.get(connection, property, original);
            return new Proxy(connection.query.bind(connection), {
              apply: (query, self, args: unknown[]) =>
                intercept(args[0], async (): Promise<unknown> => Reflect.apply(query, self, args)),
            });
          },
        });
      };
    },
  });
}

function loseConnection(): never {
  throw new Error("The connection was lost");
}

/** `target` on which the transaction number `transactions` commits and then reports a lost connection. */
export function losingAnswerOfCommit(target: Pool, transactions: number): Pool {
  return runningAfterCommit(target, transactions, loseConnection);
}

/** `target` on which the first transaction that sent a statement containing `text` commits and then reports a lost connection. */
export function losingAnswerOfCommitAfter(target: Pool, text: string): Pool {
  let lost = false;
  return interceptingQueries(target, () => {
    let sent = false;
    return async (statement, run) => {
      if (typeof statement === "string" && statement.includes(text)) sent = true;
      const result = await run();
      if (statement === "COMMIT" && sent && !lost) {
        lost = true;
        loseConnection();
      }
      return result;
    };
  });
}

/** `target` on which every statement containing `text` fails and is not sent. */
export function failingStatement(target: Pool, text: string): Pool {
  return interceptingQueries(target, () => async (statement, run) => {
    if (typeof statement === "string" && statement.includes(text)) throw new Error("The statement failed");
    return run();
  });
}

/**
 * `target` on which `work` runs right after the transaction number `transactions` committed, before its caller goes on
 * and outside the caller's tenant.
 */
export function runningAfterCommit(target: Pool, transactions: number, work: () => unknown): Pool {
  let commits = 0;
  return interceptingQueries(target, () => async (statement, run) => {
    const result = await run();
    if (statement === "COMMIT" && ++commits === transactions) await runDetachedAsSystem("test", work);
    return result;
  });
}
