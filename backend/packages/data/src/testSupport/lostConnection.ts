import type { Pool, PoolClient } from "pg";
import { runDetachedAsSystem } from "@alldots/shared";

/** Runs around each query of one checked-out connection; `run` sends it. */
type QueryInterceptor = (statement: unknown, run: () => Promise<unknown>) => Promise<unknown>;

/** `target` whose every checked-out connection sends its queries through an interceptor of its own. */
function interceptingQueries(target: Pool, interceptorOfConnection: (client: PoolClient) => QueryInterceptor): Pool {
  return new Proxy(target, {
    get(inner, key, receiver) {
      // `query` checks out its connection through a `connect` with a callback, which the one below does not take.
      if (key === "query") return inner.query.bind(inner);
      if (key !== "connect") return Reflect.get(inner, key, receiver);
      return async () => {
        const client = await inner.connect();
        const intercept = interceptorOfConnection(client);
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

/** `target` on which the first `times` statements containing `text`, all unless given, fail with `error` and are not sent. */
export function failingStatement(
  target: Pool,
  text: string,
  { error = new Error("The statement failed"), times = Infinity }: { error?: Error; times?: number } = {},
): Pool {
  let failures = 0;
  return interceptingQueries(target, () => async (statement, run) => {
    if (typeof statement === "string" && statement.includes(text) && failures++ < times) throw error;
    return run();
  });
}

/**
 * `target` on which `work` runs before every statement of each transaction that sent one containing `text`, from the
 * next one on and the `COMMIT` or `ROLLBACK` included. It gets the transaction's own connection, on which it may ask
 * something or wait; an error it throws is the statement's, which is then not sent.
 */
export function beforeStatementsAfter(
  target: Pool,
  text: string,
  work: (statement: string, client: PoolClient) => Promise<void>,
): Pool {
  return interceptingQueries(target, (client) => {
    let sent = false;
    return async (statement, run) => {
      if (typeof statement !== "string") return run();
      if (sent) await work(statement, client);
      const ends = statement === "COMMIT" || statement === "ROLLBACK";
      sent = (sent || statement.includes(text)) && !ends;
      return run();
    };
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

/**
 * `target` for a process that stops right after its transaction number `transactions` committed: that commit reports a
 * failure, and the process gets no further connection.
 */
export function stoppingAfterCommit(target: Pool, transactions: number): Pool {
  let stopped = false;
  const lost = runningAfterCommit(target, transactions, () => {
    stopped = true;
    loseConnection();
  });
  return new Proxy(lost, {
    get(inner, key, receiver) {
      const value: unknown = Reflect.get(inner, key, receiver);
      if (key !== "connect" && key !== "query") return value;
      return async (...args: unknown[]): Promise<unknown> => {
        if (stopped) loseConnection();
        return Reflect.apply(value as (...rest: unknown[]) => unknown, inner, args);
      };
    },
  });
}

/** `target` on which `work` runs after every statement, outside the caller's tenant, before the caller goes on. */
export function afterEachStatement(target: Pool, work: (statement: string) => Promise<unknown>): Pool {
  return interceptingQueries(target, () => async (statement, run) => {
    const result = await run();
    if (typeof statement === "string") await runDetachedAsSystem("test", () => work(statement));
    return result;
  });
}

/** `target` on which `work` gets the rows of every answer in a transaction that sent a statement containing `text`. */
export function readingAnswersAfter(target: Pool, text: string, work: (rows: readonly unknown[]) => void): Pool {
  return interceptingQueries(target, () => {
    let sent = false;
    return async (statement, run) => {
      if (typeof statement === "string" && statement.includes(text)) sent = true;
      const result = await run();
      if (sent && typeof result === "object" && result !== null && "rows" in result && Array.isArray(result.rows)) {
        work(result.rows);
      }
      if (statement === "COMMIT" || statement === "ROLLBACK") sent = false;
      return result;
    };
  });
}
