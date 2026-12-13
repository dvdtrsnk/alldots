import { ImapFlow, type FetchMessageObject } from "imapflow";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IMAP_LIGHT_FETCH_HEADERS, lightFetchedMessageOf } from "../imapLightFetch.js";
import { FakeImapServer } from "../../testSupport/fakeImapServer.js";

const CRLF = "\r\n";

function messageWithDate(dateHeader: string): Buffer {
  return Buffer.from(
    [
      "Message-ID: <dated@sender.example.test>",
      "From: sender@sender.example.test",
      "To: owner@example.test",
      "Subject: Dated",
      dateHeader,
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Body",
      "",
    ].join(CRLF),
  );
}

let server: FakeImapServer;
let port: number;

async function fetchedByImapflow(uid: number): Promise<FetchMessageObject> {
  const flow = new ImapFlow({
    host: "127.0.0.1",
    port,
    secure: false,
    auth: { user: "owner@example.test", pass: "app-password" },
    logger: false,
  });
  flow.on("error", () => {});
  await flow.connect();
  try {
    await flow.mailboxOpen("INBOX");
    const fetched = await flow.fetchOne(
      String(uid),
      { uid: true, flags: true, envelope: true, bodyStructure: true, headers: [...IMAP_LIGHT_FETCH_HEADERS] },
      { uid: true },
    );
    if (fetched === false) throw new Error("imapflow fetched nothing");
    return fetched;
  } finally {
    await flow.logout();
  }
}

describe("lightFetchedMessageOf", () => {
  beforeAll(async () => {
    server = new FakeImapServer({
      folders: [{ path: "INBOX", specialUse: "\\Inbox" }],
      capabilities: [],
      latencyMs: 0,
    });
    port = await server.listen();
  });

  afterAll(async () => {
    await server.close();
  });

  it.each([
    {
      name: "a valid Date header",
      header: "Date: Tue, 01 Mar 2022 10:00:00 GMT",
      expected: new Date("2022-03-01T10:00:00Z"),
    },
    { name: "an unparseable Date header", header: "Date: not a date", expected: undefined },
    { name: "an impossible calendar Date header", header: "Date: Tue, 32 Foo 2022 10:00:00 GMT", expected: undefined },
  ])("reads $name as a Date or as no Date", async ({ header, expected }) => {
    const uid = server.deliver("INBOX", [], messageWithDate(header));

    const { message } = lightFetchedMessageOf(await fetchedByImapflow(uid));

    expect(message.date).toEqual(expected);
  });
});
