import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildFiles,
  createInboxCard,
  createOwnProjects,
  createShutdown,
  createSpaceContent,
  dayInTimeZone,
  findPostgresBin,
  missingBuild,
  OWN_PROJECTS,
  parseArguments,
  readyLine,
  redact,
  shareProject,
  startUiTestServer,
  testRunnerEnvironment,
  withTemporaryDirectory,
} from "./ui-test-server.mjs";

const SCRIPT = fileURLToPath(new URL("./ui-test-server.mjs", import.meta.url));
const scratchDirectories = [];
const scratch = () => {
  const directory = mkdtempSync(join(tmpdir(), "ui-test-server-test-"));
  scratchDirectories.push(directory);
  return directory;
};
after(() => {
  for (const directory of scratchDirectories) rmSync(directory, { recursive: true, force: true });
});

describe("the arguments", () => {
  it("default to the backend next to mobile/ and take --backend as an absolute path", () => {
    assert.equal(parseArguments([], "/repository/backend").backend, "/repository/backend");
    assert.equal(parseArguments(["--backend", "/elsewhere/backend"], "/repository/backend").backend, "/elsewhere/backend");
    assert.equal(parseArguments(["--backend", "relative"], "/repository/backend").backend, join(process.cwd(), "relative"));
  });

  it("refuse an unknown argument and a --backend without a directory", () => {
    assert.throws(() => parseArguments(["--port", "1"]), /unknown argument "--port"/);
    assert.throws(() => parseArguments(["--backend"]), /--backend needs a directory/);
    assert.throws(() => parseArguments(["--backend", "--other"]), /--backend needs a directory/);
  });
});

describe("the seeded day", () => {
  it("is the date of now in the time zone, which differs from the UTC date around midnight", () => {
    const now = new Date("2026-12-20T23:30:00Z");
    assert.equal(dayInTimeZone("UTC", now), "2026-12-20");
    assert.equal(dayInTimeZone("Europe/Prague", now), "2026-12-21");
    assert.equal(dayInTimeZone("America/Los_Angeles", now), "2026-12-20");
  });
});

describe("the shared project", () => {
  /** The three requests of sharing; each read of the state answers the next of `states`, the last one ever after. */
  const fakeServer = (states) => {
    const sent = [];
    let read = 0;
    const send = async (_serverUrl, method, path, { body } = {}) => {
      sent.push({ method, path, body });
      if (path === "/api/databases") return { databases: [{ key: "projects", id: "db-projects" }] };
      if (path === "/api/databases/db-projects/items") return { id: "p1" };
      if (method === "POST") return { sharing: { state: "preparing", spaceId: null, failure: null } };
      return { sharing: states[Math.min(read++, states.length - 1)] };
    };
    return { sent, send };
  };
  const preparing = { state: "preparing", spaceId: null, failure: null };

  it("is made in the owner's own projects, shared with a guest and waited for", async () => {
    const { sent, send } = fakeServer([preparing, preparing, { state: "shared", spaceId: "s1", failure: null }]);

    const shared = await shareProject("http://server", "token", send, { pollMs: 1 });

    assert.deepEqual(shared, { spaceId: "s1", projectId: "p1" });
    assert.deepEqual(sent.slice(1, 3), [
      {
        method: "POST",
        path: "/api/databases/db-projects/items",
        body: { properties: { name: "UI test shared project", status: "inProgress" } },
      },
      {
        method: "POST",
        path: "/api/projects/p1/sharing",
        body: { invitations: [{ email: "guest@alldots.test", role: "editor" }], calendarWriteThrough: true },
      },
    ]);
    assert.equal(sent.filter((request) => request.method === "GET" && request.path === "/api/projects/p1/sharing").length, 3);
  });

  it("ends the start with the state and the error code when the share fails", async () => {
    const { send } = fakeServer([preparing, { state: "failed", spaceId: null, failure: { errorCode: "storage_full" } }]);

    await assert.rejects(
      shareProject("http://server", "token", send, { pollMs: 1 }),
      /could not be shared: state failed, error storage_full/,
    );
  });

  it("ends the start with the state and the error code when the share does not finish in time", async () => {
    const cases = [
      [preparing, /not shared within 0\.02 s: state preparing, error none/],
      [{ ...preparing, failure: { errorCode: "unavailable" } }, /state preparing, error unavailable/],
    ];
    for (const [state, message] of cases) {
      const { send } = fakeServer([state]);
      await assert.rejects(shareProject("http://server", "token", send, { timeoutMs: 20, pollMs: 1 }), message);
    }
  });
});

describe("the seeded content of the shared project", () => {
  const fakeServer = (keys, spaces = [{ id: "s0", timezone: "UTC" }, { id: "s1", timezone: "Europe/Prague" }]) => {
    const sent = [];
    const send = async (_serverUrl, method, path, { body } = {}) => {
      sent.push({ method, path, body });
      if (path === "/api/spaces") return { spaces };
      if (method === "GET") return { databases: keys.map((key) => ({ key, id: `db-${key}` })) };
      return { id: `item-${sent.length}` };
    };
    return { sent, send };
  };
  const shared = { spaceId: "s1", projectId: "p1" };

  it("is a task and an all-day event of that project, each dated today in the time zone of its space", async () => {
    const { sent, send } = fakeServer(["projects", "tasks", "events"]);

    await createSpaceContent("http://server", "token", shared, "owner-1", send);

    const created = sent.filter((request) => request.method === "POST");
    assert.deepEqual(
      created.map((request) => request.path),
      ["/api/spaces/s1/api/databases/db-tasks/items", "/api/spaces/s1/api/databases/db-events/items"],
    );
    const today = dayInTimeZone("Europe/Prague");
    const relations = [{ propertyKey: "project", targetItemIds: ["p1"] }];
    assert.deepEqual(created[0].body, {
      properties: { name: "UI test task", status: "notDone", date: today, assignees: ["owner-1"] },
      relations,
    });
    assert.deepEqual(created[1].body, { properties: { name: "UI test event", date: today }, relations });
  });

  it("fails when the space has no events database or no time zone", async () => {
    await assert.rejects(
      createSpaceContent("http://server", "token", shared, "owner-1", fakeServer(["tasks"]).send),
      /the space has no events database/,
    );
    await assert.rejects(
      createSpaceContent("http://server", "token", shared, "owner-1", fakeServer(["tasks", "events"], []).send),
      /the space of the shared project has no time zone/,
    );
  });
});

describe("the seeded projects of the owner", () => {
  const fakeServer = () => {
    const sent = [];
    const send = async (_serverUrl, method, path, { body } = {}) => {
      sent.push({ method, path, body });
      if (path === "/api/databases") return { databases: [{ key: "tasks", id: "db-tasks" }, { key: "projects", id: "db-projects" }] };
      if (path === "/api/properties?databaseId=db-projects") {
        return { properties: [{ key: "name", id: "p-name" }, { key: "tags", id: "p-tags" }] };
      }
      if (path === "/api/properties/p-tags/options") return { key: `key-${body.label}`, label: body.label };
      return { id: `item-${sent.length}` };
    };
    return { sent, send };
  };

  it("are made in the owner's own projects database, each holding the one tag that is its section", async () => {
    const { sent, send } = fakeServer();

    await createOwnProjects("http://server", "token", send);

    const options = sent.filter((request) => request.path === "/api/properties/p-tags/options");
    assert.deepEqual(
      options.map((request) => request.body.label),
      ["UI test tag one", "UI test tag two", "UI test tag three"],
    );
    const items = sent.filter((request) => request.path === "/api/databases/db-projects/items");
    assert.deepEqual(
      items.map((request) => request.body.properties),
      OWN_PROJECTS.map(({ name, tag }) => ({ name, status: "inProgress", tags: [`key-${tag}`] })),
    );
    assert.ok(sent.indexOf(options.at(-1)) < sent.indexOf(items[0]), "every tag exists before a project holds it");
  });

  it("have a subpage in the notes of the first, made on that project", async () => {
    const { sent, send } = fakeServer();

    await createOwnProjects("http://server", "token", send);

    const first = sent.findIndex((request) => request.path === "/api/databases/db-projects/items");
    assert.deepEqual(
      sent.filter((request) => request.path.endsWith("/page/subpages")),
      [{ method: "POST", path: `/api/items/item-${first + 1}/page/subpages`, body: { title: "UI test subpage" } }],
    );
  });

  it("lie at the top level and give the project flows what they look for", () => {
    const sections = Map.groupBy(OWN_PROJECTS, (project) => project.tag);
    assert.ok(sections.size >= 3, "three sections: one to leave, one to keep a project, one to drop on");
    assert.ok([...sections.values()][0].length >= 2, "the first section keeps a project when another leaves it");
    assert.equal(new Set(OWN_PROJECTS.map((project) => project.name)).size, OWN_PROJECTS.length);
    assert.ok(OWN_PROJECTS.every((project) => typeof project.tag === "string"), "one tag each, so each shows once");
  });

  it("fail when the owner has no projects database or it has no tags property", async () => {
    await assert.rejects(
      createOwnProjects("http://server", "token", async () => ({ databases: [] })),
      /the owner has no projects database/,
    );
    const send = async (_serverUrl, _method, path) =>
      path === "/api/databases" ? { databases: [{ key: "projects", id: "db-projects" }] } : { properties: [{ key: "name", id: "p" }] };
    await assert.rejects(createOwnProjects("http://server", "token", send), /the projects database has no tags property/);
  });
});

describe("the seeded Inbox card", () => {
  const databases = [{ key: null, ownerModuleId: "inbox", id: "db-inbox" }, { key: "tasks", ownerModuleId: "tasks", id: "db-tasks" }];

  it("waits for the card of the captured item and gives it a task to propose", async () => {
    const sent = [];
    let reads = 0;
    const send = async (_serverUrl, method, path, { body } = {}) => {
      if (path === "/api/databases") return { databases };
      if (path === "/api/inbox/cards") return { cards: ++reads < 3 ? [] : [{ cardId: "c1", version: "4" }] };
      sent.push({ method, path, body });
      return {};
    };

    await createInboxCard("http://server", "token", send, { pollMs: 1 });

    assert.deepEqual(sent.map(({ method, path }) => `${method} ${path}`), [
      "POST /api/databases/db-inbox/items",
      "POST /api/proposals/c1/revise",
    ]);
    assert.equal(sent[0].body.properties.text, "", "a text would need a model");
    assert.equal(sent[1].body.target, "db-tasks");
    assert.equal(sent[1].body.ifVersion, "4");
  });

  it("fails when the item gets no card in time or the databases are missing", async () => {
    const send = async (_serverUrl, _method, path) => (path === "/api/databases" ? { databases } : { cards: [] });
    await assert.rejects(createInboxCard("http://server", "token", send, { timeoutMs: 5, pollMs: 1 }), /got no card within/);
    await assert.rejects(createInboxCard("http://server", "token", async () => ({ databases: [] })), /no Inbox or no tasks database/);
  });
});

describe("the backend build", () => {
  const files = buildFiles("/b");
  const present = new Set([files.migrate, files.seed, files.verifyTenancy, files.api]);
  const installed = (name) => (directory) => {
    assert.equal(directory, files.postgresPackages);
    return [name, "other"];
  };

  it("is found when the CLIs, the API and the Postgres of this machine are there", () => {
    assert.equal(missingBuild("/b", (file) => present.has(file), installed(`${files.postgresPrefix}18.4.0`)), null);
  });

  it("names every missing file and what to run", () => {
    const message = missingBuild("/b", () => false, () => []);
    for (const file of [files.migrate, files.seed, files.verifyTenancy, files.api, "the embedded Postgres"]) {
      assert.ok(message.includes(file), message);
    }
    assert.match(message, /is not built/);
    assert.match(message, /pnpm install --frozen-lockfile && pnpm run build/);
  });

  it("finds the Postgres binaries of the machine's platform and architecture only", () => {
    const list = installed("@embedded-postgres+darwin-arm64@18.4.0");
    assert.equal(
      findPostgresBin("/b", list, "darwin", "arm64"),
      "/b/node_modules/.pnpm/@embedded-postgres+darwin-arm64@18.4.0/node_modules/@embedded-postgres/darwin-arm64/native/bin",
    );
    assert.equal(findPostgresBin("/b", list, "linux", "x64"), null);
    assert.equal(findPostgresBin("/b", () => { throw new Error("no such directory"); }, "darwin", "arm64"), null);
  });
});

describe("the output", () => {
  it("is one JSON line with the server, the sign-in and the shared project", () => {
    const line = readyLine({ serverUrl: "http://127.0.0.1:4100", email: "a@b.test", password: "p", extra: "left out" });

    assert.equal(line.endsWith("\n"), true);
    assert.equal(line.trimEnd().includes("\n"), false);
    assert.deepEqual(JSON.parse(line), { serverUrl: "http://127.0.0.1:4100", email: "a@b.test", password: "p", sharedProjectName: "UI test shared project" });
  });

  it("reaches the UI tests as the TEST_RUNNER_ variables xcodebuild strips the prefix of", () => {
    assert.deepEqual(testRunnerEnvironment({ serverUrl: "u", email: "e", password: "p", sharedProjectName: "s" }), {
      TEST_RUNNER_ALLDOTS_UI_TEST_SERVER_URL: "u",
      TEST_RUNNER_ALLDOTS_UI_TEST_EMAIL: "e",
      TEST_RUNNER_ALLDOTS_UI_TEST_PASSWORD: "p",
      TEST_RUNNER_ALLDOTS_UI_TEST_SHARED_PROJECT_NAME: "s",
    });
  });
});

describe("the temporary directory", () => {
  it("is new under its parent and gone after the work, whose result it passes on", async () => {
    const parent = scratch();
    let seen;
    const result = await withTemporaryDirectory(parent, async (directory) => {
      seen = directory;
      writeFileSync(join(directory, "file"), "x");
      mkdirSync(join(directory, "nested"));
      assert.equal(join(directory, ".."), parent);
      return 42;
    });

    assert.equal(result, 42);
    assert.equal(existsSync(seen), false);
    assert.deepEqual(readdirSync(parent), []);
  });

  it("is gone too when the work fails, and the failure is the work's", async () => {
    const parent = scratch();
    await assert.rejects(
      withTemporaryDirectory(parent, () => {
        throw new Error("the work failed");
      }),
      /the work failed/,
    );

    assert.deepEqual(readdirSync(parent), []);
  });
});

describe("the shutdown", () => {
  it("runs each step once, in order, however often it is asked", async () => {
    const calls = [];
    const shutdown = createShutdown([() => calls.push("api"), async () => calls.push("postgres"), () => calls.push("directory")]);

    const [first, second] = await Promise.all([shutdown(), shutdown()]);
    await shutdown();

    assert.deepEqual(calls, ["api", "postgres", "directory"]);
    assert.deepEqual(first, []);
    assert.equal(second, first);
  });

  it("runs the later steps when one fails and reports the failure", async () => {
    const calls = [];
    const shutdown = createShutdown([
      () => {
        throw new Error("the API would not stop");
      },
      () => calls.push("directory"),
    ]);

    const errors = await shutdown();

    assert.deepEqual(calls, ["directory"]);
    assert.deepEqual(errors.map((error) => error.message), ["the API would not stop"]);
  });
});

describe("starting the server as a child", () => {
  const stub = (body) => {
    const file = join(scratch(), "stub.mjs");
    writeFileSync(file, body);
    return file;
  };

  it("answers the values of its ready line, and stop sends the child SIGTERM and waits for it", async () => {
    const marker = join(scratch(), "stopped");
    const script = stub(`
      import { writeFileSync } from "node:fs";
      process.on("SIGTERM", () => { writeFileSync(${JSON.stringify(marker)}, "done"); process.exit(0); });
      process.stdout.write(JSON.stringify({ serverUrl: "http://127.0.0.1:1", email: "e", password: "p", sharedProjectName: "s" }) + "\\n");
      setInterval(() => {}, 1000);
    `);

    const server = await startUiTestServer({ script, timeoutMs: 20_000 });
    assert.deepEqual(server.values, { serverUrl: "http://127.0.0.1:1", email: "e", password: "p", sharedProjectName: "s" });
    assert.equal(existsSync(marker), false);
    await server.stop();

    assert.equal(readFileSync(marker, "utf8"), "done");
  });

  it("rejects with the child's own message when it ends before it is ready", async () => {
    const script = stub(`process.stderr.write("ui-test-server: backend is not built\\n"); process.exit(1);`);

    await assert.rejects(startUiTestServer({ script, timeoutMs: 20_000 }), /exit 1 before it was ready\nui-test-server: backend is not built/);
  });

  it("rejects when the first line is not JSON, and stops the child", async () => {
    const marker = join(scratch(), "stopped");
    const script = stub(`
      import { writeFileSync } from "node:fs";
      process.on("SIGTERM", () => { writeFileSync(${JSON.stringify(marker)}, "done"); process.exit(0); });
      process.stdout.write("hello\\n");
      setInterval(() => {}, 1000);
    `);

    await assert.rejects(startUiTestServer({ script, timeoutMs: 20_000 }), /not JSON: hello/);

    assert.equal(readFileSync(marker, "utf8"), "done");
  });

  it("rejects, stopping the child, when it says nothing in time", async () => {
    const marker = join(scratch(), "stopped");
    const script = stub(`
      import { writeFileSync } from "node:fs";
      process.on("SIGTERM", () => { writeFileSync(${JSON.stringify(marker)}, "done"); process.exit(0); });
      setInterval(() => {}, 1000);
    `);

    await assert.rejects(startUiTestServer({ script, timeoutMs: 3_000 }), /printed nothing within/);

    assert.equal(readFileSync(marker, "utf8"), "done");
  });
});

describe("the command line", () => {
  const cli = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", input: "" });

  it("fails with a usage error for an unknown argument and prints nothing on standard output", () => {
    const result = cli(["--bogus"]);

    assert.equal(result.status, 2);
    assert.match(result.stderr, /ui-test-server: unknown argument "--bogus"/);
    assert.equal(result.stdout, "");
  });

  it("fails with a clear message when the backend is not built", () => {
    const backend = scratch();

    const result = cli(["--backend", backend]);

    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`ui-test-server: ${backend} is not built`));
    assert.match(result.stderr, /pnpm install --frozen-lockfile && pnpm run build/);
    assert.equal(result.stdout, "");
  });
});

describe("redact", () => {
  it("replaces every occurrence of every secret and leaves the rest", () => {
    const text = "connect postgresql://u:s3cret@host/db failed; token tok-1 and s3cret again";
    assert.equal(redact(text, ["s3cret", "tok-1"]), "connect postgresql://u:<redacted>@host/db failed; token <redacted> and <redacted> again");
  });

  it("ignores an empty secret", () => {
    assert.equal(redact("unchanged", [""]), "unchanged");
  });
});
