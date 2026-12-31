import { seedKeptMail } from "@alldots/data/testSupport/keptMail";
import { shareWithEditor } from "@alldots/data/testSupport/projectReturnFixtures";
import { newShareOwner } from "@alldots/data/testSupport/projectTransferFixtures";
import { z } from "zod";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { expect, vi } from "vitest";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { runTransfer } from "@alldots/data/testSupport/projectTransferFixtures";
import { createTestProjectItem, createTestTenant, setTenantAiBudget, stubDnsLookup } from "@alldots/data/testSupport";
import {
  createAgentRun,
  createChokePoint,
  createEventInCalendar,
  createHeartbeat,
  createItemWithClient,
  createPasswordResetToken,
  createPendingApprovalRequest,
  createSession,
  claimSempMessage,
  createUser,
  finishAgentRun,
  finishSempMessageTurn,
  generateOpaqueToken,
  getPasswordResetTokenByHash,
  getUserById,
  transcriptionSourceLink,
  writeComputed,
  TRANSCRIPT_MEETING_NOTES_COMPUTED_KEY,
  TRANSCRIPTION_OWNER_PROCESS,
  getOrCreateJournalItem,
  getDecryptedCredential,
  insertAgentRunEvent,
  listPushSubscriptionsForUser,
  markSessionReauthenticated,
  retryHeartbeatFireJobKey,
  raiseProblem,
  recordTokenGatewayCall,
  resolveNotificationsBySource,
  storeMessageSpeech,
  setInvalidationHook,
  type InvalidationEvent,
  sendSempMessage,
  setProjectMcpGrantForAgentPage,
  withTransaction,
  writeNotification,
} from "@alldots/data";
import { createChatRun, playReply, type ReplySetup } from "./agentRunReplyFixtures.js";
import { EXTERNAL_SIGN_IN_COOKIE_NAME } from "../authHandler.js";
import {
  Answer,
  Caller,
  DELETE,
  GET,
  HISTORY_BACKFILL_BELOW_UID,
  MAILBOX_PASSWORD,
  Member,
  PATCH,
  POST,
  PUT,
  REFUSED_MAILBOX_PASSWORD,
  REPLACED_MAILBOX_PASSWORD,
  Request,
  RouteCase,
  SEEDED_MEDICATION_OPTION,
  SETUP_TOKEN,
  THREAD_TASK_AI_NAME,
  TenantFixture,
  UUID_PATTERN,
  a,
  actionItemRows,
  addFolderToThreadMailbox,
  addSentFolder,
  adminCase,
  adminPool,
  adminTarget,
  approvalRequestRead,
  b,
  bindingOf,
  caseOptionPropertyId,
  completedInEventPath,
  coverCandidateState,
  createInboxItem,
  createInboxType,
  createInviteAsAdmin,
  createItemAs,
  createProposalCard,
  databaseIdFor,
  datedTask,
  deliveredMail,
  draftBody,
  emailChangeStateOf,
  entryPath,
  expectAAccountActive,
  expectAEmailLikeUnknown,
  expectExcludesA,
  expectFeedLinkRoutePersonalFormRefused,
  expectForeign404,
  expectForeignLikeRandom,
  expectMailThreadAction,
  expectNoneOf,
  expectProposalCardRoute,
  expectText,
  expectWriteThroughRoutePersonalFormRefused,
  externalCompletionFor,
  externalHandoffFor,
  externalIdentitiesOf,
  externalSignInHandoffsOf,
  externalSignInStatesOf,
  filesStorage,
  firstBlockIdOfPage,
  freshSearchWord,
  habitSeriesOf,
  healthTagsPropertyId,
  hostEventPath,
  hostEventState,
  inSpaceForm,
  inTenantTransaction,
  isRecord,
  leavesAUnchanged,
  leavesSpaceOfAUnchanged,
  linkExternalIdentity,
  linkOwnPerson,
  linkProposalSource,
  mailHistoryClaimBody,
  mailMessageOf,
  mailOauthStates,
  mailThreadChangesBody,
  mailThreadFacetsBody,
  mailThreadInProject,
  mailThreadListCursorBody,
  mailboxForDrafts,
  mailboxNeedingReauthorization,
  mailboxWithInboxFolder,
  mailboxWithIndexOnlyHistory,
  masked,
  moduleDatabase,
  newSpaceMember,
  pngBytesOf,
  pool,
  raiseAgentsProblem,
  readIdArray,
  readNumber,
  readString,
  recurrenceState,
  rejectProposalCard,
  removableMailboxRows,
  removeScopedReply,
  restoreStatuses,
  revokedInvitationToken,
  runCoverCandidateJobs,
  seedActionItemWorld,
  seedAttachmentProject,
  seedCoverCandidateItem,
  seedDraft,
  seedDriftFinding,
  seedInvitation,
  seedMailThread,
  seedPendingApproval,
  seedProposalCard,
  seedRemovableMailbox,
  seedScopedReply,
  seedSearchTask,
  seedSeriesProbe,
  seedSpeakerWorld,
  seedSubpage,
  seedThreadProjectAndCompany,
  seedThreadTask,
  seededTaskProposal,
  send,
  sendOk,
  seriesOccurrenceState,
  seriesTemplate,
  signIn,
  signUp,
  startExternalLink,
  startMailOauth,
  startedState,
  storedOptions,
  taskAndEvent,
  tenantCount,
  tenantRowsFootprint,
  threadDetailFlag,
  threadInInbox,
  threadTaskGatewayCalls,
  uploadAttachableFile,
  withBooksOn,
  workerJobs,
} from "./tenantIsolationHarness.js";

/** An Event of the tenant with an open merge proposal for a space Event; by default the space is one that does not exist. */
async function seedMergeProposal(
  tenant: TenantFixture,
  spaceEvent: { spaceId: string; eventId: string } = { spaceId: randomUUID(), eventId: randomUUID() },
): Promise<{ eventId: string; proposalId: string }> {
  const eventId = await createItemAs(tenant, "events", { name: "Merge probe", date: "2026-10-16" });
  const { rows } = await adminPool.query<{ id: string }>(
    `INSERT INTO event_merge_proposals (tenant_id, event_item_id, space_tenant_id, space_event_id)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [tenant.tenantId, eventId, spaceEvent.spaceId, spaceEvent.eventId],
  );
  return { eventId, proposalId: rows[0]?.id ?? "" };
}

async function mergeProposalState(proposalId: string): Promise<string | undefined> {
  const { rows } = await adminPool.query<{ state: string }>("SELECT state FROM event_merge_proposals WHERE id = $1", [
    proposalId,
  ]);
  return rows[0]?.state;
}

/** What is stored for the threads of the tenant, read as the superuser. */
async function threadSpaceLinks(tenantId: string): Promise<{ threadId: string; projectId: string }[]> {
  const { rows } = await adminPool.query<{ threadId: string; projectId: string }>(
    `SELECT t.id AS "threadId", l.item_b AS "projectId"
       FROM personal_space_links l JOIN mail_threads t ON t.tenant_id = l.tenant_id AND t.item_id = l.item_a
      WHERE l.tenant_id = $1 AND l.database_key = 'threads' ORDER BY t.id, l.item_b`,
    [tenantId],
  );
  return rows;
}

const isolatedThreadOf = (tenant: TenantFixture): Promise<string> =>
  seedMailThread(tenant, `<${randomUUID()}@example.test>`, `link-${randomUUID()}`, `thread-${randomUUID()}`);

/** A space of the member with one live project. */
async function spaceWithProject(member: Member): Promise<{ spaceId: string; projectId: string }> {
  const spaceId = readString(await sendOk(member, POST("/api/spaces", { name: "Link probe" })), "space", "id");
  const projectId = await runInTenant(spaceId, async () => {
    const databaseId = await databaseIdFor(spaceId, "projects");
    return (await createChokePoint(pool).createItem({ databaseId, properties: { name: "Link probe" } })).id;
  });
  return { spaceId, projectId };
}

/** A project of a third person's, shared with A's member as an editor. */
async function projectSharedWithA(): Promise<{ spaceId: string; projectId: string }> {
  const owner = await newShareOwner(adminPool, pool);
  const project = await owner.world.run(() =>
    owner.world.cp.createItem({ databaseId: owner.world.projectsDatabaseId, properties: { name: "Shared probe" } }),
  );
  const shared = await shareWithEditor(adminPool, pool, owner, project.id, { ...owner, userId: a.member.userId });
  return { spaceId: shared.spaceId, projectId: project.id };
}

/** What a request may write in the tenants, as counts read by the superuser. */
async function contentCounts(...tenantIds: string[]): Promise<Record<string, number>> {
  const { rows } = await adminPool.query<Record<string, number>>(
    `SELECT (SELECT count(*)::int FROM items WHERE tenant_id = ANY($1)) AS items,
            (SELECT count(*)::int FROM item_relations WHERE tenant_id = ANY($1)) AS edges,
            (SELECT count(*)::int FROM blobs WHERE tenant_id = ANY($1)) AS blobs`,
    [tenantIds],
  );
  return rows[0] ?? {};
}

/** Invites `member` to the space of `owner` and accepts as them. */
async function addToSpace(owner: Member, spaceId: string, member: Member, role: "editor" | "viewer"): Promise<void> {
  await sendOk(owner, POST(`/api/spaces/${spaceId}/invitations`, { email: member.email, role }));
  const { rows } = await adminPool.query<{ id: string }>(
    "SELECT id FROM space_invitations WHERE tenant_id = $1 AND email = $2 ORDER BY created_at DESC",
    [spaceId, member.email],
  );
  await sendOk(member, POST(`/api/space-invitations/${rows[0]?.id}/accept`));
}

/** The member who was invited to the space of `owner` and accepted. */
async function invitedMember(owner: Member, spaceId: string, role: "editor" | "viewer"): Promise<Member> {
  const member = await newSpaceMember();
  await addToSpace(owner, spaceId, member, role);
  return member;
}

const NO_MEMBER = [404, "not_found"] as const;
const OWNER_REQUIRED = [403, "space_owner_required"] as const;
const READ_ONLY = [403, "space_read_only"] as const;

/** B's request is refused with the status and code, and no row of B's own tenant or of the space changes. */
async function expectRefusedUnchanged(
  spaceId: string,
  request: Request,
  [status, code]: readonly [number, string],
  who: string,
): Promise<void> {
  const before = await tenantRowsFootprint([spaceId, b.tenantId]);
  const answer = await send(b.member, request);
  expect(answer.status, `${who}: ${answer.text}`).toBe(status);
  expect(readString(answer.text, "error", "code"), who).toBe(code);
  expect(await tenantRowsFootprint([spaceId, b.tenantId]), `${who} wrote`).toEqual(before);
}

/**
 * B owns the space, hands it to a successor and stays as an editor, then as a viewer, and leaves it; `check` runs in
 * each of the three states. This is how a member keeps a link or a card of a space without being its owner.
 */
async function afterLosingTheSpace(
  spaceId: string,
  check: (who: "editor" | "viewer" | "no member") => Promise<void>,
): Promise<void> {
  const successor = await invitedMember(b.member, spaceId, "editor");
  await sendOk(b.member, POST(`/api/spaces/${spaceId}/ownership`, { userId: successor.userId }));
  await check("editor");
  await sendOk(successor, PATCH(`/api/spaces/${spaceId}/members/${b.member.userId}`, { role: "viewer" }));
  await check("viewer");
  await sendOk(b.member, POST(`/api/spaces/${spaceId}/leave`));
  await check("no member");
}

/**
 * A request that B makes for a thread of theirs, refused while the thread has no link, in the space form, once B is an
 * editor or a viewer of the linked space and once B left it. No refusal writes a row in B's tenant or the space.
 */
async function expectLinkedSpaceRefusals(
  threadId: string,
  requestFor: (target: { spaceId: string; projectId: string }) => Request,
): Promise<void> {
  const shared = await spaceWithProject(b.member);
  const { spaceId } = shared;
  const request = requestFor(shared);
  await expectRefusedUnchanged(spaceId, request, [409, "mail_thread_not_linked"], "no link");

  await sendOk(b.member, PUT(`/api/mail/threads/${threadId}/space-project`, shared));
  await expectRefusedUnchanged(spaceId, inSpaceForm(spaceId, request), [404, "not_found"], "the space form");
  await afterLosingTheSpace(spaceId, (who) =>
    expectRefusedUnchanged(spaceId, request, who === "no member" ? NO_MEMBER : OWNER_REQUIRED, who),
  );
}

/**
 * A view of B's threads by a project of a space holds B's linked thread while B is a member of the space. It is empty,
 * and no refusal, for a user who left, though the link is still stored: the answer does not tell whether the space
 * exists.
 */
async function expectSpaceViewOfMembersOnly(viewOf: (filter: string) => Request): Promise<void> {
  const threadId = await isolatedThreadOf(b);
  const shared = await spaceWithProject(b.member);
  await sendOk(b.member, PUT(`/api/mail/threads/${threadId}/space-project`, shared));
  const threadsOf = async (spaceId: string): Promise<string[]> => {
    const answer = await sendOk(b.member, viewOf(`spaceId=${spaceId}&spaceProjectId=${shared.projectId}`));
    return z
      .object({ threads: z.array(z.object({ threadId: z.string() })) })
      .parse(JSON.parse(answer))
      .threads.map((thread) => thread.threadId);
  };
  expect(await threadsOf(shared.spaceId)).toEqual([threadId]);
  expect(await threadsOf(randomUUID())).toEqual([]);
  await afterLosingTheSpace(shared.spaceId, async (who) => {
    expect(await threadsOf(shared.spaceId), who).toEqual(who === "no member" ? [] : [threadId]);
  });
  expect(await threadSpaceLinks(b.tenantId)).toContainEqual({ threadId, projectId: shared.projectId });
}

/** The rows of the space that a request of `expectRolesRefused` names. */
interface RoleProbe {
  spaceId: string;
  /** An editor beside the caller. */
  otherMemberId: string;
  invitationId: string;
}

/**
 * B sends the request to a space of another owner: as no member it answers 404, and in each of the `roles` the
 * `refusal`. No refusal writes a row in the space or in B's own tenant. Answers the owner, for whom the space is as before.
 */
async function expectRolesRefused(
  roles: readonly ("editor" | "viewer")[],
  refusal: readonly [number, string],
  requestFor: (probe: RoleProbe) => Request | Promise<Request>,
): Promise<{ owner: Member; request: Request }> {
  const owner = await newSpaceMember();
  const spaceId = readString(await sendOk(owner, POST("/api/spaces", { name: "Role probe" })), "space", "id");
  const other = await invitedMember(owner, spaceId, "editor");
  const invitedAddress = `${randomUUID()}@example.test`;
  await sendOk(owner, POST(`/api/spaces/${spaceId}/invitations`, { email: invitedAddress, role: "viewer" }));
  const invitation = await adminPool.query<{ id: string }>("SELECT id FROM space_invitations WHERE email = $1", [
    invitedAddress,
  ]);
  const request = await requestFor({
    spaceId,
    otherMemberId: other.userId,
    invitationId: invitation.rows[0]?.id ?? "",
  });

  await expectRefusedUnchanged(spaceId, request, NO_MEMBER, "no member");
  for (const role of roles) {
    await addToSpace(owner, spaceId, b.member, role);
    await expectRefusedUnchanged(spaceId, request, refusal, role);
    await sendOk(b.member, POST(`/api/spaces/${spaceId}/leave`));
  }
  return { owner, request };
}

/** A route of the owner alone refuses an editor and a viewer; the same request of the owner goes through. */
async function expectOwnerOnly(requestFor: (probe: RoleProbe) => Request): Promise<void> {
  const { owner, request } = await expectRolesRefused(["editor", "viewer"], OWNER_REQUIRED, requestFor);
  await sendOk(owner, request);
}

/** A shared project of B with an editor and a viewer, made once for the cases of the sharing routes. */
interface SharedProbe {
  projectId: string;
  members: readonly (readonly ["editor" | "viewer", Member])[];
}

let sharedProbe: Promise<SharedProbe> | undefined;

async function shareProjectOfB(): Promise<SharedProbe> {
  const projectId = await runInTenant(b.tenantId, () => createTestProjectItem(pool));
  const invited = [
    ["editor", await newSpaceMember()],
    ["viewer", await newSpaceMember()],
  ] as const;
  const invitations = invited.map(([role, member]) => ({ email: member.email, role }));
  await sendOk(b.member, POST(`/api/projects/${projectId}/sharing`, { invitations }));
  const transfers = await adminPool.query<{ id: string }>(
    "SELECT id FROM project_transfers WHERE project_item_id = $1",
    [projectId],
  );
  await runTransfer(pool, transfers.rows[0]?.id ?? "");
  for (const [, member] of invited) {
    const { rows } = await adminPool.query<{ id: string }>("SELECT id FROM space_invitations WHERE email = $1", [
      member.email,
    ]);
    await sendOk(member, POST(`/api/space-invitations/${rows[0]?.id}/accept`));
  }
  return { projectId, members: invited };
}

/**
 * The sharing routes against the three who may not use them: a user who reads nothing of the project gets the answer of
 * an unknown id, and `refusal`, if there is one, is what its editor and viewer get.
 */
async function expectSharingAccess(
  request: (projectId: string | undefined) => Request,
  refusal: readonly [number, string] | null,
): Promise<void> {
  const { projectId, members } = await (sharedProbe ??= shareProjectOfB());
  await expectForeign404(a.member, [projectId], ([id]) => request(id));
  for (const [role, member] of members) {
    const answer = await send(member, request(projectId));
    if (refusal === null) {
      expect(answer.status, `${role}: ${answer.text}`).toBe(200);
      expect(JSON.parse(answer.text), role).toMatchObject({ sharing: { state: "shared", role } });
      continue;
    }
    expect(answer.status, `${role}: ${answer.text}`).toBe(refusal[0]);
    expect(readString(answer.text, "error", "code"), role).toBe(refusal[1]);
  }
}

/** A finished reply whose stored changes renamed a task of the tenant. */
async function seedChangedReply(fixture: TenantFixture): Promise<{ messageId: string; itemId: string }> {
  const itemId = await seedSearchTask(fixture, "Changed by a reply");
  const databaseId = await databaseIdFor(fixture.tenantId, "tasks");
  const messageId = await inTenantTransaction(fixture.tenantId, async (client) => {
    const sent = await sendSempMessage(client, { text: "Change isolation", context: [], hasContext: false });
    expect(await claimSempMessage(client, sent.threadId, sent.assistantMessageId)).toBe(true);
    const edit = { properties: { name: { before: "Before the reply", after: "Changed by a reply" } } };
    const summary = {
      steps: [],
      durationMs: null,
      tokens: { input: 0, output: 0 },
      changes: [{ itemId, databaseId, change: "updated" as const, changedKeys: ["name"], edit }],
    };
    // The answer is finished without a run: the change routes read only the stored entries.
    expect(
      await finishSempMessageTurn(client, sent.assistantMessageId, {
        status: "error",
        errorCode: "modelError",
        summary,
      }),
    ).toBe(true);
    return sent.assistantMessageId;
  });
  return { messageId, itemId };
}

export const ROUTE_CASES: Record<string, RouteCase> = {
  "project guidance read": async () => {
    const own = await sendOk(b.member, GET(`/api/projects/${b.projectItemId}/agent-guidance`));
    expect(own).toContain('"sections"');
    await expectForeign404(b.member, [a.projectItemId], ([id]) => GET(`/api/projects/${id}/agent-guidance`));
  },
  "project guidance save": () =>
    leavesAUnchanged(async () => {
      const body = {
        sections: { purpose: "Isolation", allowed: "", notAllowed: "", generalInstructions: "" },
        expectedUpdatedAt: null,
      };
      const own = await sendOk(b.member, PUT(`/api/projects/${b.projectItemId}/agent-guidance`, body));
      expect(own).toContain("Isolation");
      await expectForeign404(b.member, [a.projectItemId], ([id]) => PUT(`/api/projects/${id}/agent-guidance`, body));
    }),
  // Each tenant's project gets one active finding through the findings store; B's list must show
  // only its own, and A's project id must answer exactly like a random id.
  "project guidance drift read": async () => {
    const findingIds = [await seedDriftFinding(a), await seedDriftFinding(b)];
    // A project lists its findings only once it has guidance, so B saves guidance first, against
    // its current version (an earlier case may already have saved one).
    const current: unknown = JSON.parse(await sendOk(b.member, GET(`/api/projects/${b.projectItemId}/agent-guidance`)));
    const expectedUpdatedAt = isRecord(current) && typeof current.updatedAt === "string" ? current.updatedAt : null;
    await sendOk(
      b.member,
      PUT(`/api/projects/${b.projectItemId}/agent-guidance`, {
        sections: { purpose: "Drift", allowed: "", notAllowed: "", generalInstructions: "" },
        expectedUpdatedAt,
      }),
    );
    const own = await sendOk(b.member, GET(`/api/projects/${b.projectItemId}/agent-guidance/drift`));
    expect(own).toContain(findingIds[1]);
    expect(own).not.toContain(findingIds[0]);
    const result = await expectForeign404(b.member, [a.projectItemId], ([id]) =>
      GET(`/api/projects/${id}/agent-guidance/drift`),
    );
    expect(result.text).not.toContain(findingIds[0]);
  },
  "guidance drift resolve": async () => {
    const findingId = await seedDriftFinding(a);
    const state = () =>
      runInTenant(a.tenantId, async () => ({
        finding: (
          await pool.query<{
            id: string;
            status: string;
            resolved_by: string | null;
            resolution_choice: string | null;
            resolved_at: Date | null;
          }>(
            "SELECT id, status, resolved_by, resolution_choice, resolved_at FROM agent_guidance_drift_findings WHERE id = $1",
            [findingId],
          )
        ).rows,
        guidance: (
          await pool.query<{ project_item_id: string; markdown: string; updated_at: Date }>(
            "SELECT project_item_id, markdown, updated_at FROM project_agent_guidance WHERE project_item_id = $1",
            [a.projectItemId],
          )
        ).rows,
        notifications: (
          await pool.query<{ id: string; payload: unknown }>(
            "SELECT id, payload FROM notifications WHERE source_id = $1 ORDER BY id",
            [findingId],
          )
        ).rows,
      }));
    const before = await state();
    const jobs = await workerJobs();
    const events: InvalidationEvent[] = [];
    setInvalidationHook((event) => events.push(event));
    try {
      await expectForeign404(b.member, [findingId], ([id]) =>
        POST(`/api/agent-guidance-drift/${id}/resolve`, { choice: "dismiss", expectedGuidanceUpdatedAt: null }),
      );
    } finally {
      setInvalidationHook(() => {});
    }
    expect(await state()).toEqual(before);
    expect(await workerJobs()).toEqual(jobs);
    expect(events).toEqual([]);
  },
  "server identity": async () => {
    const answer = await send(null, GET("/api/server-info"));
    expect(answer.status).toBe(200);
    expect(answer.text).toBe('{"product":"alldots"}');
    expectNoneOf(answer.text, a.ids, "server identity");
    const refused = await send(null, POST("/api/server-info"));
    expect(refused.status).toBe(404);
  },
  // --- anonymous ---------------------------------------------------------------------------
  "shallow health check": async () => {
    // No `api` heartbeat runs here, so the probe answers 503; either way it names nothing of A.
    const answer = await send(null, GET("/healthz"));
    expectNoneOf(answer.text, a.ids, "healthz");
  },
  login: () =>
    expectAEmailLikeUnknown((email) => POST("/api/auth/login", { email, password: "wrong-password", platform: "ios" })),
  "password-reset request": () =>
    expectAEmailLikeUnknown((email) => POST("/api/auth/password-reset/request", { email })),
  "password-reset consume": async () => {
    await leavesAUnchanged(async () => {
      await expectForeignLikeRandom(null, [a.member.token], ([token]) =>
        POST("/api/auth/password-reset/consume", { token, newPassword: `pw-${randomUUID()}` }),
      );
    });
  },
  "confirm email change": async () => {
    // A's session token and user id stand in for a foreign credential: each answers like a random token.
    await leavesAUnchanged(async () => {
      for (const foreign of [a.member.token, a.member.userId]) {
        const answer = await expectForeignLikeRandom(null, [foreign], ([token]) =>
          POST("/api/account/email-change/confirm", { token }),
        );
        expect(answer.status).toBe(400);
      }
    });
    expect(await emailChangeStateOf(a.member.userId)).toEqual({ email: a.member.email, tokens: [] });
  },
  "first-account setup (API)": () =>
    expectAEmailLikeUnknown((email) => ({
      ...POST("/api/setup", { email, password: "setup-password" }),
      headers: { Authorization: `Bearer ${SETUP_TOKEN}` },
    })),
  "accept invitation": async () => {
    // A revoked invitation's token stands in for a foreign one; no tenant may be created by either
    // request.
    const revokedToken = await revokedInvitationToken(a.member.userId);
    const tenantsBefore = await tenantCount();
    await expectForeignLikeRandom(null, [revokedToken], ([token]) =>
      POST("/api/invitations/accept", { token, password: "accepted-password" }),
    );
    expect(await tenantCount()).toBe(tenantsBefore);
  },
  "Microsoft Graph mail webhook": async () => {
    await expectForeignLikeRandom(null, [a.graphSubscriptionId], ([subscriptionId]) =>
      POST("/api/mail/graph/webhook", {
        value: [{ subscriptionId, clientState: "not-the-client-state", changeType: "updated" }],
      }),
    );
  },
  "Google Calendar webhook": async () => {
    const answer = await expectForeignLikeRandom(null, [a.googleCalendarChannelId], ([channelId = ""]) => ({
      method: "POST",
      path: "/api/calendar/google/webhook",
      headers: {
        "X-Goog-Channel-ID": channelId,
        "X-Goog-Channel-Token": "not-the-token",
        "X-Goog-Resource-State": "exists",
      },
    }));
    expect(answer.status).toBe(404);
  },
  "Microsoft Graph calendar webhook": async () => {
    await expectForeignLikeRandom(null, [a.graphCalendarSubscriptionId], ([subscriptionId]) =>
      POST("/api/calendar/graph/webhook", {
        value: [{ subscriptionId, clientState: "not-the-client-state", changeType: "updated" }],
      }),
    );
  },
  "calendar feed": async () => {
    // A member of a space of their own makes a link and reads it; once revoked, its token answers like one never made.
    const member = await newSpaceMember();
    const spaceId = readString(await sendOk(member, POST("/api/spaces", { name: "Feed probe" })), "space", "id");
    const inSpace = (request: Request): Request => inSpaceForm(spaceId, request);
    const path = readString(await sendOk(member, inSpace(POST("/api/calendar/feed-link", {}))), "path");
    const live = await send(null, GET(path));
    expect(live.status).toBe(200);
    expect(live.headers["content-type"]).toBe("text/calendar; charset=utf-8");
    expectNoneOf(live.text, [...a.ids, ...b.ids], "a calendar feed of another space");
    await sendOk(member, inSpace(DELETE("/api/calendar/feed-link")));
    const token = path.slice(path.lastIndexOf("/") + 1);

    const answer = await expectForeign404(null, [token], ([value]) => GET(`/api/calendar/feeds/${value}`));
    const unknown = await send(null, GET(`/api/calendar/feeds/${randomBytes(32).toString("base64url")}`));
    expect(answer.text).toBe(unknown.text);
  },

  // --- account -----------------------------------------------------------------------------
  logout: async () => {
    const throwaway = await signIn(b.member.email, b.member.password, "ios");
    const answer = await send(throwaway, POST("/api/auth/logout", {}));
    expect(answer.status).toBe(200);
    expectNoneOf(answer.text, a.ids, "logout");
    await expectAAccountActive();
  },
  "list sessions": async () => {
    const own = await send(b.member, GET("/api/auth/sessions"));
    expect(own.status).toBe(200);
    expect(own.text).toContain(b.member.sessionId);
    expectNoneOf(own.text, [a.member.sessionId, a.secondSession.sessionId], "list sessions");
    await expectAAccountActive();
  },
  "revoke session": async () => {
    await expectForeignLikeRandom(b.member, [a.secondSession.sessionId], ([id]) =>
      POST(entryPath("revoke session", id!), {}),
    );
    await expectAAccountActive();
  },
  "revoke other sessions": async () => {
    // A member of a third tenant calls it: B's own sessions are fixtures the cases after this one use.
    const caller = await signUp(await createTestTenant(adminPool), "member");
    const second = await signIn(caller.email, caller.password, "ios");
    const answer = await send(caller, POST("/api/auth/sessions/revoke-others", {}));
    expect(answer.status, answer.text).toBe(200);
    expect(answer.text).toBe(JSON.stringify({ revokedCount: 1 }));
    expect((await send(second, GET("/api/auth/session"))).status).toBe(401);
    expectNoneOf(answer.text, a.ids, "revoke other sessions");
    await expectAAccountActive();
  },
  "set self person": async () => {
    const person = async (fixture: TenantFixture) =>
      inTenantTransaction(fixture.tenantId, async (client) => {
        const people = await moduleDatabase(client, "people");
        return createItemWithClient(client, { databaseId: people.id, properties: { name: "Self" } });
      });
    const ownA = await person(a);
    const ownB = await person(b);
    const set = (personId: string | null): Request => PUT("/api/auth/self-person", { personId });
    expect((await send(a.member, set(ownA.id))).status).toBe(200);
    const foreign = await send(b.member, set(ownA.id));
    const missing = await send(b.member, set(randomUUID()));
    expect(foreign.status).toBe(404);
    expect(foreign).toEqual(missing);
    expect((await send(b.member, set(ownB.id))).status).toBe(200);
    const sessionB = await send(b.member, GET("/api/auth/session"));
    expect(readString(sessionB.text, "user", "personId")).toBe(ownB.id);
    const sessionA = await send(a.member, GET("/api/auth/session"));
    expect(readString(sessionA.text, "user", "personId")).toBe(ownA.id);
  },
  "current session": async () => {
    for (const session of [b.member, b.webSession]) {
      const answer = await expectExcludesA(session, GET("/api/auth/session"));
      expect(answer.status).toBe(200);
    }
    await expectAAccountActive();
  },
  "change password": async () => {
    // A member of a third tenant calls it: B's password and sessions are fixtures the cases after this one use.
    const caller = await signUp(await createTestTenant(adminPool), "member");
    const second = await signIn(caller.email, caller.password, "ios");
    // Global identity tables, read in the system scope the route uses.
    const passwordHashOf = async (userId: string): Promise<string | null> => {
      const user = await runAsSystem("isolation test user read", () => getUserById(pool, userId));
      if (!user) throw new Error(`no user ${userId}`);
      return user.passwordHash;
    };
    // An unconsumed reset token of A, seeded here: the caller's change must leave it unconsumed.
    const resetToken = generateOpaqueToken();
    await runAsSystem("isolation test reset token", () =>
      createPasswordResetToken(pool, {
        userId: a.member.userId,
        tokenHash: resetToken.tokenHash,
        expiresAt: new Date(Date.now() + 30 * 60 * 1000),
      }),
    );
    const hashesBefore = { a: await passwordHashOf(a.member.userId), b: await passwordHashOf(b.member.userId) };
    const newPassword = `pw-${randomUUID()}`;
    const change = (currentPassword: string): Request =>
      POST("/api/auth/password-change", { currentPassword, newPassword });

    // A's real password is a wrong current password for the caller.
    const refused = await expectForeignLikeRandom(caller, [a.member.password], ([password]) => change(password!));
    expect(refused.status).toBe(403);
    expect((await send(second, GET("/api/auth/session"))).status).toBe(200);

    const answer = await send(caller, change(caller.password));
    expect(answer.status, answer.text).toBe(200);
    expect(answer.text).toBe(JSON.stringify({ ok: true }));
    expectNoneOf(answer.text, a.ids, "change password");
    expect((await send(caller, GET("/api/auth/session"))).status).toBe(200);
    expect((await send(second, GET("/api/auth/session"))).status).toBe(401);

    await expectAAccountActive();
    for (const session of [b.member, b.secondSession, b.webSession]) {
      expect((await send(session, GET("/api/auth/session"))).status).toBe(200);
    }
    expect({ a: await passwordHashOf(a.member.userId), b: await passwordHashOf(b.member.userId) }).toEqual(
      hashesBefore,
    );
    const tokenAfter = await runAsSystem("isolation test reset token", () =>
      getPasswordResetTokenByHash(pool, resetToken.tokenHash),
    );
    expect(tokenAfter && { userId: tokenAfter.userId, consumedAt: tokenAfter.consumedAt }).toEqual({
      userId: a.member.userId,
      consumedAt: null,
    });
  },
  // B lists its own sign-in methods: none of A's identities appear.
  "sign-in methods": async () => {
    await linkExternalIdentity(a);
    await linkExternalIdentity(b);
    const identitiesOfA = await externalIdentitiesOf(a.member.userId);
    const identitiesOfB = await externalIdentitiesOf(b.member.userId);
    await leavesAUnchanged(async () => {
      const answer = await send(b.member, GET("/api/auth/methods"));
      expect(answer.status, answer.text).toBe(200);
      expectNoneOf(answer.text, [...a.ids, ...identitiesOfA.map((identity) => identity.id)], "sign-in methods");
      const listed = z.object({ identities: z.array(z.object({ id: z.string() })) }).parse(JSON.parse(answer.text));
      expect(listed.identities.map((identity) => identity.id)).toEqual(identitiesOfB.map((identity) => identity.id));
    });
  },
  // B, re-authenticated, presenting A's identity id answers exactly like a random id, and A keeps its identity.
  "unlink external identity": async () => {
    await linkExternalIdentity(a);
    const identitiesOfA = await externalIdentitiesOf(a.member.userId);
    // The write the external sign-in callback makes for a re-authentication of B's session.
    await runAsSystem("test-fixture-reauthenticate", () =>
      withTransaction(adminPool, (client) =>
        markSessionReauthenticated(client, { userId: b.member.userId, sessionId: b.member.sessionId }),
      ),
    );
    await leavesAUnchanged(async () => {
      await expectForeign404(b.member, [identitiesOfA[0]!.id], ([id]) =>
        POST(entryPath("unlink external identity", id!), {}),
      );
    });
    expect(await externalIdentitiesOf(a.member.userId)).toEqual(identitiesOfA);
  },
  "set first password": async () => {
    // A third tenant's account without a password, re-authenticated: its own write must reach nobody else.
    const email = `${randomUUID()}@example.test`;
    const tenantId = await createTestTenant(adminPool);
    const user = await runAsSystem("test-fixture-create-user", () =>
      createUser(adminPool, { email, passwordHash: null, tenantId }),
    );
    const { token, tokenHash } = generateOpaqueToken();
    const session = await runAsSystem("test-fixture-create-session", () =>
      createSession(adminPool, {
        userId: user.id,
        tokenHash,
        platform: "ios",
        expiresAt: new Date(Date.now() + 86_400_000),
      }),
    );
    // The write the external sign-in callback makes for a re-authentication.
    await runAsSystem("test-fixture-reauthenticate", () =>
      withTransaction(adminPool, (client) =>
        markSessionReauthenticated(client, { userId: user.id, sessionId: session.id }),
      ),
    );
    const passwordHashOf = async (userId: string): Promise<string | null> => {
      const found = await runAsSystem("isolation test user read", () => getUserById(pool, userId));
      if (!found) throw new Error(`no user ${userId}`);
      return found.passwordHash;
    };
    const hashesBefore = { a: await passwordHashOf(a.member.userId), b: await passwordHashOf(b.member.userId) };
    const newPassword = `pw-${randomUUID()}`;
    const setRequest = POST("/api/auth/password-set", { newPassword });

    const answer = await send({ headers: { Authorization: `Bearer ${token}` } }, setRequest);
    expect(answer.status, answer.text).toBe(200);
    expect(answer.text).toBe(JSON.stringify({ ok: true }));
    expectNoneOf(answer.text, a.ids, "set first password");
    expect((await passwordHashOf(user.id)) === null).toBe(false);
    // B has a password: refused, and nothing of A's or B's changes.
    expect((await send(b.member, setRequest)).status).toBe(409);

    await expectAAccountActive();
    expect({ a: await passwordHashOf(a.member.userId), b: await passwordHashOf(b.member.userId) }).toEqual(
      hashesBefore,
    );
  },
  "request email change": async () => {
    // A member of a third tenant calls it: B's account is a fixture the cases after this one use.
    const caller = await signUp(await createTestTenant(adminPool), "member");
    const request = (newEmail: string, currentPassword: string): Request =>
      POST("/api/account/email-change/request", { newEmail, currentPassword });

    // A's real password is a wrong current password for the caller.
    const refused = await expectForeignLikeRandom(caller, [a.member.password], ([password]) =>
      request(`${randomUUID()}@example.test`, password!),
    );
    expect(refused.status).toBe(403);
    // A's address answers exactly like an unused one; the token it stores is the caller's own.
    const unused = `${randomUUID()}@example.test`;
    const named = await send(caller, request(a.member.email, caller.password));
    const other = await send(caller, request(unused, caller.password));
    expect(masked(named, [a.member.email])).toEqual(masked(other, [unused]));
    expect(named.status, named.text).toBe(200);
    expectNoneOf(named.text, a.ids, "request email change");

    expect(await emailChangeStateOf(caller.userId)).toEqual({
      email: caller.email,
      tokens: [
        { newEmail: a.member.email, open: false },
        { newEmail: unused, open: true },
      ],
    });
    expect(await emailChangeStateOf(a.member.userId)).toEqual({ email: a.member.email, tokens: [] });
    await expectAAccountActive();
  },
  "register push subscription": async () => {
    const register = (deviceToken: string): Request =>
      POST("/api/push-subscriptions", { channel: "apns", platform: "ios", deviceToken, apnsEnvironment: "sandbox" });
    try {
      const foreign = await expectExcludesA(b.member, register(a.pushDeviceToken));
      const random = await send(b.member, register(randomBytes(32).toString("hex")));
      expect(foreign.status).toBe(random.status);
      expect(foreign.status).toBe(200);
      // Push device tokens are deliberately global identity-plane keys: registering the same
      // physical device moves it to the caller, as `upsertApnsSubscription` specifies. This differs
      // from revoking a foreign row id.
      const subscriptions = await runInTenant(a.tenantId, () => listPushSubscriptionsForUser(pool, a.member.userId));
      expect(subscriptions.find((subscription) => subscription.id === a.pushSubscriptionId)?.revokedAt).toEqual(
        expect.any(String),
      );
    } finally {
      // Re-register A's device so later cases start from an active subscription.
      const subscriptions = await runInTenant(a.tenantId, () => listPushSubscriptionsForUser(pool, a.member.userId));
      if (subscriptions.find((subscription) => subscription.id === a.pushSubscriptionId)?.revokedAt !== null) {
        a.pushSubscriptionId = readString(await sendOk(a.member, register(a.pushDeviceToken)), "subscription", "id");
        a.ids.push(a.pushSubscriptionId);
      }
    }
    await expectAAccountActive();
  },
  "revoke push subscription": async () => {
    await expectForeignLikeRandom(b.member, [a.pushSubscriptionId], ([id]) =>
      POST(entryPath("revoke push subscription", id!), {}),
    );
    await expectAAccountActive();
  },

  // --- tenant: notifications, reports, inbox, transcription --------------------------------
  "unread notifications": async () => {
    await expectExcludesA(b.member, GET("/api/notifications/unread"), [b.notificationId]);
  },
  "resolved notifications": async () => {
    const ids: string[] = [];
    for (const fixture of [a, b]) {
      const id = await inTenantTransaction(fixture.tenantId, async (client) => {
        const heartbeat = await createHeartbeat(client, {
          projectItemId: fixture.projectItemId,
          name: "Resolved",
          rule: { kind: "interval", minutes: 5 },
          actionId: "noop",
        });
        const sourceId = heartbeat.id;
        const notification = await writeNotification(client, {
          userId: fixture.member.userId,
          kind: "heartbeat_error",
          titleParams: { name: "Resolved" },
          linkHref: null,
          sourceTable: "project_heartbeats",
          sourceId,
          transitionInstance: randomUUID(),
        });
        await resolveNotificationsBySource(client, { sourceTable: "project_heartbeats", sourceId });
        return notification;
      });
      ids.push(id);
    }
    const answer = await expectExcludesA(b.member, GET("/api/notifications/resolved?since=2020-01-01T00%3A00%3A00Z"), [
      ids[1]!,
    ]);
    expect(answer.text).not.toContain(ids[0]);
  },
  "visit notification": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.notificationId], ([id]) => POST(`/api/notifications/${id}/visit`, {}));
    }),
  "mark all notifications read": () =>
    leavesAUnchanged(async () => {
      await expectExcludesA(b.member, POST("/api/notifications/mark-all-read", {}), [b.notificationId]);
    }),
  // Preferences hold no ids, so these cases compare values: A stores non-default values, and B must
  // read its own defaults and change only its own row.
  "get notification preferences": async () => {
    await sendOk(a.member, PATCH("/api/notification-preferences", { badgeInbox: true }));
    try {
      expect(JSON.parse(await sendOk(a.member, GET("/api/notification-preferences")))).toMatchObject({
        badgeInbox: true,
      });
      const foreign = await expectExcludesA(b.member, GET("/api/notification-preferences"));
      expect(JSON.parse(foreign.text)).toMatchObject({ approvals: true, badgeInbox: false });
    } finally {
      await sendOk(a.member, PATCH("/api/notification-preferences", { badgeInbox: false }));
    }
  },
  "patch notification preferences": async () => {
    const aBefore = await sendOk(a.member, GET("/api/notification-preferences"));
    try {
      expect(
        JSON.parse(
          await sendOk(b.member, PATCH("/api/notification-preferences", { approvals: false, badgeApprovals: false })),
        ),
      ).toMatchObject({ approvals: false, badgeApprovals: false });
      expect(await sendOk(a.member, GET("/api/notification-preferences"))).toEqual(aBefore);
    } finally {
      await sendOk(b.member, PATCH("/api/notification-preferences", { approvals: true, badgeApprovals: true }));
    }
  },
  "get app preferences": async () => {
    await sendOk(a.member, PATCH("/api/app-preferences", { colorScheme: "dark", calendarHourHeight: 88 }));
    try {
      expect(JSON.parse(await sendOk(a.member, GET("/api/app-preferences")))).toMatchObject({
        colorScheme: "dark",
        calendarHourHeight: 88,
      });
      const foreign = await expectExcludesA(b.member, GET("/api/app-preferences"));
      expect(JSON.parse(foreign.text)).toMatchObject({ colorScheme: "system", calendarHourHeight: null });
    } finally {
      await sendOk(a.member, PATCH("/api/app-preferences", { colorScheme: "system", calendarHourHeight: null }));
    }
  },
  "patch app preferences": async () => {
    const aBefore = await sendOk(a.member, GET("/api/app-preferences"));
    try {
      expect(
        JSON.parse(await sendOk(b.member, PATCH("/api/app-preferences", { colorScheme: "light", sempBubbleY: 12 }))),
      ).toMatchObject({ colorScheme: "light", sempBubbleY: 12 });
      expect(await sendOk(a.member, GET("/api/app-preferences"))).toEqual(aBefore);
    } finally {
      await sendOk(b.member, PATCH("/api/app-preferences", { colorScheme: "system", sempBubbleY: null }));
    }
  },
  // The switches hold no ids, so these cases compare values: A switches an app module on, and B must read
  // its own switches and change only its own rows.
  "get app modules": async () => {
    // The habit cases switch Habits on for both tenants and leave it on.
    await sendOk(b.member, PATCH("/api/app-modules", { modules: { habits: false } }));
    await sendOk(a.member, PATCH("/api/app-modules", { modules: { books: true, habits: false } }));
    try {
      expect(JSON.parse(await sendOk(a.member, GET("/api/app-modules")))).toEqual({
        modules: [
          { key: "books", enabled: true },
          { key: "movies", enabled: false },
          { key: "recipes", enabled: false },
          { key: "transcripts", enabled: true },
          { key: "finance", enabled: false },
          { key: "habits", enabled: false },
          { key: "appBlocking", enabled: false },
        ],
      });
      const foreign = await expectExcludesA(b.member, GET("/api/app-modules"));
      expect(JSON.parse(foreign.text)).toEqual({
        modules: [
          { key: "books", enabled: false },
          { key: "movies", enabled: false },
          { key: "recipes", enabled: false },
          { key: "transcripts", enabled: true },
          { key: "finance", enabled: false },
          { key: "habits", enabled: false },
          { key: "appBlocking", enabled: false },
        ],
      });
    } finally {
      await sendOk(a.member, PATCH("/api/app-modules", { modules: { books: false } }));
    }
  },
  "patch app modules": async () => {
    await sendOk(b.member, PATCH("/api/app-modules", { modules: { habits: false } }));
    const aBefore = await sendOk(a.member, GET("/api/app-modules"));
    try {
      expect(JSON.parse(await sendOk(b.member, PATCH("/api/app-modules", { modules: { movies: true } })))).toEqual({
        modules: [
          { key: "books", enabled: false },
          { key: "movies", enabled: true },
          { key: "recipes", enabled: false },
          { key: "transcripts", enabled: true },
          { key: "finance", enabled: false },
          { key: "habits", enabled: false },
          { key: "appBlocking", enabled: false },
        ],
      });
      expect(await sendOk(a.member, GET("/api/app-modules"))).toEqual(aBefore);
    } finally {
      await sendOk(b.member, PATCH("/api/app-modules", { modules: { movies: false } }));
    }
  },
  "create project heartbeat": () =>
    leavesAUnchanged(async () => {
      const body = { name: "Isolation", rule: { kind: "interval", minutes: 60 }, task: "Isolation task" };
      const own = await sendOk(b.member, POST(`/api/projects/${b.projectItemId}/heartbeats`, body));
      expect(own).toContain("Isolation task");
      await expectForeign404(b.member, [a.projectItemId], ([id]) => POST(`/api/projects/${id}/heartbeats`, body));
    }),
  // The lookup is tenant-scoped and a refused trigger writes nothing.
  "trigger heartbeat": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.heartbeatId], ([id]) => POST(entryPath("trigger heartbeat", id!), {}));
    }),
  "set heartbeat enabled": () =>
    leavesAUnchanged(async () => {
      await expectForeign404(b.member, [a.heartbeatId], ([id]) =>
        PATCH(entryPath("set heartbeat enabled", id!), { enabled: false }),
      );
    }),
  "schema projection": async () => {
    await expectExcludesA(b.member, GET("/api/schema"));
  },
  // A has no AI budget row, so A's status lists `aiBudgetMissing`; B's status must carry neither
  // A's stored problem nor A's budget problem.
  "semp status": async () => {
    await setTenantAiBudget(adminPool, b.tenantId);
    const ids = [
      await raiseAgentsProblem(a, "agentHeartbeat", "warning", "heartbeat"),
      await raiseAgentsProblem(b, "agentHeartbeat", "warning", "heartbeat"),
    ];
    const answer = await expectExcludesA(b.member, GET("/api/semp-status"), [ids[1]!]);
    expect(answer.headers["cache-control"]).toBe("no-store");
    expect(answer.text).not.toContain(ids[0]);
    expect(answer.text).not.toContain("aiBudget");
    expect(await sendOk(a.member, GET("/api/semp-status"))).toContain('"id":"aiBudgetMissing"');
  },
  // Each tenant gets one critical agents problem. B has an AI budget row and A has none, so A's
  // missing budget must not become B's banner.
  "semp status summary": async () => {
    await setTenantAiBudget(adminPool, b.tenantId);
    const ids = [
      await raiseAgentsProblem(a, "processStale", "critical", "summary"),
      await raiseAgentsProblem(b, "processStale", "critical", "summary"),
    ];
    const answer = await expectExcludesA(b.member, GET("/api/semp-status/summary"), [ids[1]!]);
    expect(answer.text).not.toContain(ids[0]);
    expect(JSON.parse(answer.text)).toMatchObject({ banner: { problemId: ids[1], instanceId: ids[1] } });
  },
  "ai usage report": async () => {
    await expectExcludesA(b.member, GET("/api/ai-usage?from=2026-01-01&to=2026-12-31"));
  },
  // A's spend goes through the gateway's accounting writer; B has no spend, so its figures stay at
  // zero.
  "ai usage summary": async () => {
    await runInTenant(a.tenantId, () =>
      recordTokenGatewayCall(pool, {
        provider: "anthropic",
        model: "isolation-test",
        inputTokens: 1,
        outputTokens: 1,
        costUsd: 7,
      }),
    );
    const answer = await expectExcludesA(b.member, GET("/api/ai-usage/summary"));
    expect(JSON.parse(answer.text)).toMatchObject({ spentTodayUsd: 0, spentMonthUsd: 0 });
  },
  "system health report": async () => {
    await expectExcludesA(b.member, GET("/api/system-health"));
  },
  // Both answers are the 404 of an unknown mailbox.
  "mail contacts": async () => {
    async function person(tenantId: string, email: string) {
      return inTenantTransaction(tenantId, async (client) => {
        const db = await moduleDatabase(client, "people");
        return createItemWithClient(client, { databaseId: db.id, properties: { name: "Contact", emails: email } });
      });
    }
    const foreign = await person(a.tenantId, "foreign-contact@example.com");
    const own = await person(b.tenantId, "own-contact@example.com");
    const answer = await expectExcludesA(b.member, GET("/api/mail/contacts?q=contact"), [own.id]);
    expectText(answer.text, [], [foreign.id, "foreign-contact@example.com"]);
  },
  "mail threads": async () => {
    const seed = (fixture: TenantFixture) => seedMailThread(fixture, `<${fixture.tenantId}@example.test>`);
    const first = await seed(a);
    const second = await seed(b);
    // Each thread has a project and a company of its own tenant with a value link: B's list carries
    // only B's.
    const foreignValues = await seedThreadProjectAndCompany(a, first, `list-${randomUUID()}`);
    const ownValues = await seedThreadProjectAndCompany(b, second, `list-${randomUUID()}`);
    const answer = await expectExcludesA(b.member, GET("/api/mail/threads"), [second]);
    expect(answer.headers["cache-control"]).toBe("no-store");
    expectText(answer.text, [...Object.values(ownValues)], [first, ...Object.values(foreignValues)]);
    await expectSpaceViewOfMembersOnly((filter) => GET(`/api/mail/threads?${filter}`));
  },
  "mail thread detail": async () => {
    // Each attachment's file has a project of its own tenant.
    const foreignFile = `foreign-${randomUUID()}.pdf`;
    const ownFile = `own-${randomUUID()}.pdf`;
    const foreign = await seedMailThread(
      a,
      `<${randomUUID()}@example.test>`,
      `detail-${randomUUID()}`,
      `thread-${randomUUID()}`,
      [foreignFile],
    );
    const own = await seedMailThread(
      b,
      `<${randomUUID()}@example.test>`,
      `detail-${randomUUID()}`,
      `thread-${randomUUID()}`,
      [ownFile],
    );
    const foreignFileProject = await seedAttachmentProject(a, foreign, foreignFile, `detail-${randomUUID()}`);
    const ownFileProject = await seedAttachmentProject(b, own, ownFile, `detail-${randomUUID()}`);
    const foreignTask = await seedThreadTask(a, foreign);
    const ownTask = await seedThreadTask(b, own);
    const foreignValues = await seedThreadProjectAndCompany(a, foreign, `detail-${randomUUID()}`);
    const ownValues = await seedThreadProjectAndCompany(b, own, `detail-${randomUUID()}`);
    const answer = await expectExcludesA(b.member, GET(`/api/mail/threads/${own}`), [own, ownTask]);
    expectText(
      answer.text,
      [...Object.values(ownValues), ownFile, ownFileProject, "inheritedBroken"],
      [foreign, foreignTask, ...Object.values(foreignValues), foreignFile, foreignFileProject],
    );
    const result = await expectForeign404(b.member, [foreign], ([id]) => GET(`/api/mail/threads/${id}`));
    expectText(result.text, [], [foreignTask, foreignFile, foreignFileProject, ...Object.values(foreignValues)]);
    const owner = await send(a.member, GET(`/api/mail/threads/${foreign}`));
    expect(owner.status).toBe(200);
    expectText(
      owner.text,
      [foreignTask, ...Object.values(foreignValues), foreignFile, foreignFileProject],
      [ownTask, ownFile, ownFileProject],
    );
  },
  "mail message content": async () => {
    const seed = async (fixture: TenantFixture) =>
      mailMessageOf(
        fixture,
        await seedMailThread(
          fixture,
          `<${randomUUID()}@example.test>`,
          `content-${randomUUID()}`,
          `thread-${randomUUID()}`,
        ),
      );
    const foreign = await seed(a);
    const own = await seed(b);
    const content = (id: string | undefined): Request => GET(`/api/mail/messages/${id}/content`);
    expectText(await sendOk(b.member, content(own.emailId)), [own.emailId, '"contentState":"full"'], []);
    await expectForeign404(b.member, [foreign.emailId], ([id]) => content(id));
    expectText(await sendOk(a.member, content(foreign.emailId)), [foreign.emailId], [own.emailId]);
  },
  "mail search": async () => {
    const seed = async (fixture: TenantFixture) => {
      const threadId = await seedMailThread(
        fixture,
        `<${randomUUID()}@example.test>`,
        `search-${randomUUID()}`,
        `thread-${randomUUID()}`,
      );
      const mailboxId = await inTenantTransaction(fixture.tenantId, async (client) => {
        const { rows } = await client.query<{ mailbox_item_id: string }>(
          "SELECT mailbox_item_id FROM mail_message_meta WHERE thread_id = $1",
          [threadId],
        );
        const [row] = rows;
        if (!row) throw new Error("Missing ingested message");
        return row.mailbox_item_id;
      });
      return { threadId, mailboxId };
    };
    const foreign = await seed(a);
    const own = await seed(b);
    // Operators only: the stored index answers and no provider is asked.
    const search = (mailboxId?: string): Request =>
      GET(
        `/api/mail/search?q=${encodeURIComponent("from:sender@example.test")}${mailboxId ? `&mailboxId=${mailboxId}` : ""}`,
      );
    await expectExcludesA(b.member, search(), [own.threadId], [foreign.threadId]);
    await expectForeign404(b.member, [foreign.mailboxId], ([id]) => search(id));
    expectText(await sendOk(a.member, search(foreign.mailboxId)), [foreign.threadId], [own.threadId]);
  },
  "mail attachment save": async () => {
    const seed = async (fixture: TenantFixture) =>
      mailMessageOf(
        fixture,
        await seedMailThread(
          fixture,
          `<${randomUUID()}@example.test>`,
          `save-${randomUUID()}`,
          `thread-${randomUUID()}`,
          [`saved-${randomUUID()}.pdf`],
        ),
      );
    const foreign = await seed(a);
    const own = await seed(b);
    const save = (emailId: string | undefined, attachmentId: string | undefined): Request =>
      POST(`/api/mail/messages/${emailId}/attachments/${attachmentId}/save`);
    expectText(await sendOk(b.member, save(own.emailId, own.attachmentId)), [own.fileItemId], []);
    await expectForeign404(b.member, [foreign.emailId, foreign.attachmentId], ([emailId, attachmentId]) =>
      save(emailId, attachmentId),
    );
    await expectForeign404(b.member, [foreign.attachmentId], ([attachmentId]) => save(own.emailId, attachmentId));
    expectText(await sendOk(a.member, save(foreign.emailId, foreign.attachmentId)), [foreign.fileItemId], []);
  },
  "project mail signals read": async () => {
    const signals = (projectId: string | undefined): Request => GET(`/api/mail/projects/${projectId}/signals`);
    const keyword = `isolation${randomUUID().slice(0, 8)}`;
    await sendOk(a.member, PUT(`/api/mail/projects/${a.projectItemId}/signals`, { keywords: [keyword] }));
    expectText(await sendOk(b.member, signals(b.projectItemId)), [b.projectItemId], [a.projectItemId, keyword]);
    await expectForeign404(b.member, [a.projectItemId], ([id]) => signals(id));
    expectText(await sendOk(a.member, signals(a.projectItemId)), [a.projectItemId, keyword], [b.projectItemId]);
  },
  "project mail signals replace": async () => {
    const replace = (projectId: string | undefined, keyword: string): Request =>
      PUT(`/api/mail/projects/${projectId}/signals`, { keywords: [keyword] });
    const ownKeyword = `own${randomUUID().slice(0, 8)}`;
    const leaked = `leak${randomUUID().slice(0, 8)}`;
    expectText(await sendOk(b.member, replace(b.projectItemId, ownKeyword)), [b.projectItemId, ownKeyword], []);
    await expectForeign404(b.member, [a.projectItemId], ([id]) => replace(id, leaked));
    expectText(await sendOk(a.member, GET(`/api/mail/projects/${a.projectItemId}/signals`)), [], [leaked, ownKeyword]);
  },
  "project mail signals preview": async () => {
    const threadOfA = await seedMailThread(a, `<${randomUUID()}@example.test>`, `signals-${randomUUID()}`);
    const threadOfB = await seedMailThread(b, `<${randomUUID()}@example.test>`, `signals-${randomUUID()}`);
    const draft = { draft: { addresses: ["sender@example.test"] } };
    const preview = (projectId: string | undefined, body?: unknown): Request =>
      POST(`/api/mail/projects/${projectId}/signals/preview`, body);
    expectText(await sendOk(b.member, preview(b.projectItemId, draft)), [threadOfB], [threadOfA]);
    await expectForeign404(b.member, [a.projectItemId], ([id]) => preview(id, draft));
    await expectForeign404(b.member, [a.projectItemId], ([id]) => preview(id));
    expectText(await sendOk(a.member, preview(a.projectItemId, draft)), [threadOfA], [threadOfB]);
  },
  "project mail signals apply": async () => {
    const threadOfA = await seedMailThread(a, `<${randomUUID()}@example.test>`, `apply-${randomUUID()}`);
    const threadOfB = await seedMailThread(b, `<${randomUUID()}@example.test>`, `apply-${randomUUID()}`);
    for (const fixture of [a, b])
      await sendOk(
        fixture.member,
        PUT(`/api/mail/projects/${fixture.projectItemId}/signals`, { addresses: ["sender@example.test"] }),
      );
    const apply = (projectId: string | undefined, threadId: string | undefined): Request =>
      POST(`/api/mail/projects/${projectId}/signals/apply`, { threadIds: [threadId] });
    await expectForeign404(b.member, [a.projectItemId], ([id]) => apply(id, threadOfB));
    expect(JSON.parse(await sendOk(b.member, apply(b.projectItemId, threadOfA)))).toEqual({ assigned: 0, skipped: 1 });
    const openOfA = await sendOk(a.member, POST(`/api/mail/projects/${a.projectItemId}/signals/preview`));
    expectText(openOfA, [threadOfA], [threadOfB, b.projectItemId]);
    expect(JSON.parse(await sendOk(b.member, apply(b.projectItemId, threadOfB)))).toEqual({ assigned: 1, skipped: 0 });
    expectText(await sendOk(a.member, GET(`/api/mail/threads/${threadOfA}`)), [], [b.projectItemId]);
  },
  // B's claim of A's mailbox leases nothing of it: A's own claim still gets its folder.
  "mail history claim": async () => {
    const ofA = await mailboxWithIndexOnlyHistory(a);
    const ofB = await mailboxWithIndexOnlyHistory(b);
    const claim = (mailboxId: string | undefined): Request =>
      POST(`/api/mail/mailboxes/${mailboxId}/history-index/claim`, {});
    const own = mailHistoryClaimBody.parse(JSON.parse(await sendOk(b.member, claim(ofB.mailboxId))));
    expect(own.folders).toEqual([
      { folderId: ofB.folderId, path: "INBOX", uidvalidity: 1, backfillBelowUid: HISTORY_BACKFILL_BELOW_UID },
    ]);
    await expectForeign404(b.member, [ofA.mailboxId], ([id]) => claim(id));
    const ofAClaim = mailHistoryClaimBody.parse(JSON.parse(await sendOk(a.member, claim(ofA.mailboxId))));
    expect(ofAClaim.folders.map((folder) => folder.folderId)).toEqual([ofA.folderId]);
  },
  // B, even holding A's lease token, ends no lease of A's: A's release still ends its own.
  "mail history release": async () => {
    const ofA = await mailboxWithIndexOnlyHistory(a);
    const ofB = await mailboxWithIndexOnlyHistory(b);
    const claimed = async (member: Caller, mailboxId: string) =>
      mailHistoryClaimBody.parse(
        JSON.parse(await sendOk(member, POST(`/api/mail/mailboxes/${mailboxId}/history-index/claim`, {}))),
      ).leaseToken;
    const tokenOfA = await claimed(a.member, ofA.mailboxId);
    const tokenOfB = await claimed(b.member, ofB.mailboxId);
    const release = (mailboxId: string | undefined, leaseToken: string): Request =>
      POST(`/api/mail/mailboxes/${mailboxId}/history-index/release`, { leaseToken });
    expect(JSON.parse(await sendOk(b.member, release(ofB.mailboxId, tokenOfB)))).toEqual({ released: 1 });
    await expectForeign404(b.member, [ofA.mailboxId], ([id]) => release(id, tokenOfA));
    expect(JSON.parse(await sendOk(a.member, release(ofA.mailboxId, tokenOfA)))).toEqual({ released: 1 });
  },
  // An empty slice moves a folder's backfill cursor: B's upload to A's mailbox, or naming A's folder, moves none of A's.
  "mail history upload": async () => {
    const ofA = await mailboxWithIndexOnlyHistory(a);
    const ofB = await mailboxWithIndexOnlyHistory(b);
    const leaseTokenOf = async (member: Caller, mailboxId: string) =>
      mailHistoryClaimBody.parse(
        JSON.parse(await sendOk(member, POST(`/api/mail/mailboxes/${mailboxId}/history-index/claim`, {}))),
      ).leaseToken;
    const slice = (leaseToken: string, folderId: string | undefined) => ({
      leaseToken,
      folderId,
      uidvalidity: 1,
      rangeHigh: HISTORY_BACKFILL_BELOW_UID,
      rangeLow: 40,
      uids: [],
      messages: [],
    });
    const upload = (mailboxId: string | undefined, body: unknown): Request =>
      POST(`/api/mail/mailboxes/${mailboxId}/history-index`, body);
    const tokenOfA = await leaseTokenOf(a.member, ofA.mailboxId);
    const tokenOfB = await leaseTokenOf(b.member, ofB.mailboxId);
    await expectForeign404(b.member, [ofA.mailboxId], ([id]) => upload(id, slice(tokenOfA, ofA.folderId)));
    await expectForeign404(b.member, [ofA.folderId], ([id]) => upload(ofB.mailboxId, slice(tokenOfB, id)));
    for (const [member, ofTenant, token] of [
      [b.member, ofB, tokenOfB],
      [a.member, ofA, tokenOfA],
    ] as const) {
      expect(JSON.parse(await sendOk(member, upload(ofTenant.mailboxId, slice(token, ofTenant.folderId))))).toEqual({
        accepted: 0,
        backfillBelowUid: 40,
        leaseExpiresAt: expect.any(String),
      });
    }
  },
  "mail draft create": async () => {
    const ofA = await mailboxForDrafts(a);
    const ofB = await mailboxForDrafts(b);
    const create = (mailboxId: string | undefined): Request =>
      POST("/api/mail/drafts", draftBody(mailboxId ?? "", "Isolation draft"));
    await leavesAUnchanged(async () => {
      const own = await expectExcludesA(b.member, create(ofB), [ofB]);
      expectNoneOf(own.text, [ofA], "B's new draft");
      await expectForeign404(b.member, [ofA], ([id]) => create(id));
    });
    expect(await sendOk(a.member, create(ofA))).toContain(ofA);
  },
  "mail draft read": async () => {
    const foreign = await seedDraft(a);
    const own = await seedDraft(b);
    const read = (id: string | undefined): Request => GET(`/api/mail/drafts/${id}`);
    const answer = await expectExcludesA(b.member, read(own.draftId), [own.draftId, own.mailboxId]);
    expectNoneOf(answer.text, [foreign.draftId, foreign.mailboxId], "B's draft");
    await expectForeign404(b.member, [foreign.draftId], ([id]) => read(id));
    expect(await sendOk(a.member, read(foreign.draftId))).toContain(foreign.mailboxId);
  },
  "mail draft update": async () => {
    const foreign = await seedDraft(a);
    const own = await seedDraft(b);
    const update = (id: string | undefined, version: string): Request =>
      PATCH(`/api/mail/drafts/${id}`, { ifVersion: version, subject: "Changed by the isolation test" });
    const readOfA = () => sendOk(a.member, GET(`/api/mail/drafts/${foreign.draftId}`));
    const before = await readOfA();
    await leavesAUnchanged(async () => {
      await expectForeign404(b.member, [foreign.draftId], ([id]) => update(id, foreign.version));
    });
    expect(await readOfA()).toBe(before);
    const answer = await expectExcludesA(b.member, update(own.draftId, own.version), [own.draftId]);
    expect(readString(answer.text, "subject")).toBe("Changed by the isolation test");
    const owner = await send(a.member, update(foreign.draftId, foreign.version));
    expect(owner.status).toBe(200);
  },
  "mail draft discard": async () => {
    const foreign = await seedDraft(a);
    const own = await seedDraft(b);
    const discard = (id: string | undefined): Request => DELETE(`/api/mail/drafts/${id}`);
    await leavesAUnchanged(async () => {
      await expectForeign404(b.member, [foreign.draftId], ([id]) => discard(id));
    });
    expect(await sendOk(a.member, GET(`/api/mail/drafts/${foreign.draftId}`))).toContain(foreign.mailboxId);
    const discarded = await send(b.member, discard(own.draftId));
    expect({ status: discarded.status, body: JSON.parse(discarded.text) }).toEqual({
      status: 200,
      body: { id: own.draftId },
    });
    const again = await send(b.member, discard(own.draftId));
    expect(again.status).toBe(404);
  },
  // A's draft stays unsent and no transport is asked to deliver it; A sends its own afterwards.
  "mail draft send": async () => {
    const foreign = await seedDraft(a);
    const own = await seedDraft(b);
    await addSentFolder(a, foreign.mailboxId);
    await addSentFolder(b, own.mailboxId);
    const sendRequest = (id: string | undefined): Request => POST(`/api/mail/drafts/${id}/send`);
    const readOfA = () => sendOk(a.member, GET(`/api/mail/drafts/${foreign.draftId}`));
    const before = await readOfA();
    const deliveredBefore = deliveredMail.length;

    await leavesAUnchanged(async () => {
      await expectForeign404(b.member, [foreign.draftId], ([id]) => sendRequest(id));
    });
    expect(await readOfA()).toBe(before);
    expect(deliveredMail).toHaveLength(deliveredBefore);

    const answer = await expectExcludesA(b.member, sendRequest(own.draftId), [own.draftId, own.mailboxId]);
    expect(JSON.parse(answer.text)).toMatchObject({ emailId: own.draftId, mailbox: { id: own.mailboxId } });
    expect(deliveredMail).toHaveLength(deliveredBefore + 1);
    expect(deliveredMail.at(-1)?.raw.toString("utf8")).toContain(`Draft of ${b.tenantId}`);

    const owner = await send(a.member, sendRequest(foreign.draftId));
    expect(owner.status).toBe(200);
    expect(JSON.parse(owner.text)).toMatchObject({ emailId: foreign.draftId, mailbox: { id: foreign.mailboxId } });
    expect(deliveredMail.at(-1)?.raw.toString("utf8")).toContain(`Draft of ${a.tenantId}`);
  },
  // A's draft lists nothing and A's file stays free for A to attach.
  "mail draft attachment add": async () => {
    const foreign = await seedDraft(a);
    const own = await seedDraft(b);
    const foreignFile = await uploadAttachableFile(a);
    const ownFile = await uploadAttachableFile(b);
    const add = (draftId: string | undefined, fileItemId: string | undefined): Request =>
      POST(`/api/mail/drafts/${draftId}/attachments`, { fileItemId });
    const readOfA = () => sendOk(a.member, GET(`/api/mail/drafts/${foreign.draftId}`));
    const before = await readOfA();

    const answer = await expectExcludesA(b.member, add(own.draftId, ownFile), [own.draftId, ownFile]);
    expect(JSON.parse(answer.text)).toMatchObject({ id: own.draftId, attachments: [{ fileItemId: ownFile }] });
    await expectForeign404(b.member, [foreignFile], ([id]) => add(own.draftId, id));
    await expectForeign404(b.member, [foreign.draftId], ([id]) => add(id, ownFile));

    expect(await readOfA()).toBe(before);
    const owner = await send(a.member, add(foreign.draftId, foreignFile));
    expect(owner.status).toBe(200);
    expect(JSON.parse(owner.text)).toMatchObject({ id: foreign.draftId, attachments: [{ fileItemId: foreignFile }] });
  },
  "mail draft attachment remove": async () => {
    const foreign = await seedDraft(a);
    const own = await seedDraft(b);
    const foreignFile = await uploadAttachableFile(a);
    const ownFile = await uploadAttachableFile(b);
    const attach = (member: Member, draftId: string, fileItemId: string) =>
      sendOk(member, POST(`/api/mail/drafts/${draftId}/attachments`, { fileItemId }));
    await attach(a.member, foreign.draftId, foreignFile);
    await attach(b.member, own.draftId, ownFile);
    const remove = (draftId: string | undefined, fileItemId: string | undefined): Request =>
      DELETE(`/api/mail/drafts/${draftId}/attachments/${fileItemId}`);
    const readOfA = () => sendOk(a.member, GET(`/api/mail/drafts/${foreign.draftId}`));
    const before = await readOfA();
    expect(before).toContain(foreignFile);

    await expectForeign404(b.member, [foreign.draftId, foreignFile], ([draftId, fileId]) => remove(draftId, fileId));
    expect(await readOfA()).toBe(before);

    const answer = await expectExcludesA(b.member, remove(own.draftId, ownFile), [own.draftId]);
    expect(JSON.parse(answer.text)).toMatchObject({ id: own.draftId, attachments: [] });
    const owner = await send(a.member, remove(foreign.draftId, foreignFile));
    expect(owner.status).toBe(200);
    expect(JSON.parse(owner.text)).toMatchObject({ id: foreign.draftId, attachments: [] });
  },
  // A reads its thread unread before and after, then marks it read itself.
  "mail thread read": () =>
    expectMailThreadAction({
      action: "read",
      body: { read: true },
      state: threadDetailFlag("unread"),
      before: true,
      result: { unread: false },
    }),
  // A's thread gets no model call and no task; A then creates a task itself.
  "mail thread task create": async () => {
    const seed = (fixture: TenantFixture) =>
      seedMailThread(fixture, `<${randomUUID()}@example.test>`, `task-${randomUUID()}`, `thread-${randomUUID()}`);
    const foreign = await seed(a);
    const own = await seed(b);
    const create = (id: string, body: Record<string, unknown>): Request => POST(`/api/mail/threads/${id}/tasks`, body);
    const tasksOf = async (caller: Caller, id: string): Promise<string[]> =>
      readIdArray(await sendOk(caller, GET(`/api/mail/threads/${id}`)), "tasks");
    threadTaskGatewayCalls.length = 0;

    await leavesAUnchanged(async () => {
      const named = await expectExcludesA(b.member, create(own, { name: "Own task", date: "2099-12-01" }));
      expect(JSON.parse(named.text)).toEqual({ id: expect.any(String), name: "Own task", date: "2099-12-01" });
      expect(threadTaskGatewayCalls).toHaveLength(0);
      const generated = await expectExcludesA(b.member, create(own, {}));
      expect(JSON.parse(generated.text)).toEqual({ id: expect.any(String), name: THREAD_TASK_AI_NAME, date: null });
      expect(threadTaskGatewayCalls).toHaveLength(1);
      expect(await tasksOf(b.member, own)).toHaveLength(2);

      for (const body of [{}, { name: "Foreign task" }]) {
        await expectForeign404(b.member, [foreign], ([id]) => create(id!, body));
      }
      expect(threadTaskGatewayCalls).toHaveLength(1);
    });

    expect(await tasksOf(a.member, foreign)).toEqual([]);
    const owner = await send(a.member, create(foreign, { name: "A's task" }));
    expect(owner.status).toBe(201);
    expect(await tasksOf(a.member, foreign)).toEqual([readString(owner.text, "id")]);
  },
  "mail thread flag": () =>
    expectMailThreadAction({
      action: "flag",
      body: { flagged: true },
      state: threadDetailFlag("flagged"),
      before: false,
      result: { flagged: true },
    }),
  // A's threads stay in A's Inbox; A then archives and trashes them itself.
  "mail thread archive": () =>
    expectMailThreadAction({ action: "archive", state: threadInInbox, before: true, result: { moved: 1 } }),
  "mail thread trash": () =>
    expectMailThreadAction({
      action: "trash",
      prepare: (fixture, threadId) => addFolderToThreadMailbox(fixture, threadId, "TRASH", "trash"),
      state: threadInInbox,
      before: true,
      result: { moved: 1 },
    }),
  // A's archived thread stays in A's Archive; A then restores it itself.
  "mail thread restore": () =>
    expectMailThreadAction({
      action: "restore",
      prepare: async (fixture, threadId) => {
        expect((await send(fixture.member, POST(`/api/mail/threads/${threadId}/archive`))).status).toBe(200);
      },
      state: threadInInbox,
      before: false,
      result: { moved: 1 },
    }),
  // The space and its project are named by the body, so the refusals of each are cases beside the foreign thread.
  "mail thread space project set": async () => {
    const [own, foreign] = [await isolatedThreadOf(b), await isolatedThreadOf(a)];
    const spaceOfB = await spaceWithProject(b.member);
    const linkOf = (threadId: string | undefined, body: Record<string, unknown> = spaceOfB): Request =>
      PUT(`/api/mail/threads/${threadId}/space-project`, body);
    const linksOfA = await threadSpaceLinks(a.tenantId);

    // B is no member of A's space, which answers like an unknown one.
    const spaceOfA = await spaceWithProject(a.member);
    const stranger = await expectForeignLikeRandom(b.member, [spaceOfA.spaceId], ([spaceId]) =>
      linkOf(own, { spaceId, projectId: spaceOfA.projectId }),
    );
    expect(stranger.status).toBe(404);
    for (const role of ["editor", "viewer"] as const) {
      const owner = await newSpaceMember();
      const shared = await spaceWithProject(owner);
      await sendOk(owner, POST(`/api/spaces/${shared.spaceId}/invitations`, { email: b.member.email, role }));
      const { rows } = await adminPool.query<{ id: string }>(
        "SELECT id FROM space_invitations WHERE tenant_id = $1 AND email = $2",
        [shared.spaceId, b.member.email],
      );
      await sendOk(b.member, POST(`/api/space-invitations/${rows[0]?.id}/accept`));
      const member = await send(b.member, linkOf(own, shared));
      if (role === "viewer") {
        expect(member.status, member.text).toBe(403);
        expect(readString(member.text, "error", "code")).toBe("space_read_only");
      } else {
        expect(member.status, member.text).toBe(200);
      }
      await sendOk(b.member, POST(`/api/spaces/${shared.spaceId}/leave`));
    }
    // A project of A's space answers like an unknown one, as do a trashed project and one of another space of B.
    const foreignProject = await expectForeignLikeRandom(b.member, [spaceOfA.projectId], ([projectId]) =>
      linkOf(own, { spaceId: spaceOfB.spaceId, projectId }),
    );
    expect(foreignProject.status).toBe(400);
    const { spaceId } = spaceOfB;
    const trashed = await runInTenant(spaceId, async () => {
      const databaseId = await databaseIdFor(spaceId, "projects");
      const chokePoint = createChokePoint(pool);
      const project = await chokePoint.createItem({ databaseId, properties: { name: "Trashed" } });
      expect(await chokePoint.softDeleteItem(databaseId, project.id)).not.toBeNull();
      return project.id;
    });
    const elsewhere = (await spaceWithProject(b.member)).projectId;
    for (const projectId of [trashed, elsewhere]) {
      const refused = await send(b.member, linkOf(own, { spaceId, projectId }));
      expect(refused.status, refused.text).toBe(400);
      expect(readString(refused.text, "error", "details", "field")).toBe("projectId");
    }
    await expectForeign404(b.member, [foreign], ([id]) => linkOf(id));
    expect(await threadSpaceLinks(a.tenantId)).toEqual(linksOfA);

    const answer = await expectExcludesA(b.member, linkOf(own), [own]);
    expect(JSON.parse(answer.text)).toMatchObject({ threadId: own });
    expect(await threadSpaceLinks(b.tenantId)).toContainEqual({ threadId: own, projectId: spaceOfB.projectId });
    expect((await send(b.member, inSpaceForm(spaceId, linkOf(own)))).status).toBe(404);
  },
  "mail thread project remove": async () => {
    const [spaceOfB, spaceOfA] = [await spaceWithProject(b.member), await spaceWithProject(a.member)];
    const kept = (target: { spaceId: string; projectId: string }, member: Member) =>
      runInTenant(target.spaceId, () => seedKeptMail(pool, { userId: member.userId, projectId: target.projectId }));
    const [own, foreign] = [await kept(spaceOfB, b.member), await kept(spaceOfA, a.member)];
    const removeOf = (threadId: string | undefined, projectId = spaceOfB.projectId): Request =>
      DELETE(`/api/mail/threads/${threadId}/project?projectId=${projectId}`);
    const before = await tenantRowsFootprint([spaceOfA.spaceId]);

    // The route is the space's alone, and A's space and thread answer like unknown ones.
    expect((await send(b.member, removeOf(own.threadId))).status).toBe(404);
    expect((await send(b.member, inSpaceForm(spaceOfA.spaceId, removeOf(foreign.threadId)))).status).toBe(404);
    await expectForeign404(b.member, [foreign.threadId], ([id]) => inSpaceForm(spaceOfB.spaceId, removeOf(id)));
    expect(await tenantRowsFootprint([spaceOfA.spaceId])).toEqual(before);

    const answer = await sendOk(b.member, inSpaceForm(spaceOfB.spaceId, removeOf(own.threadId)));
    expect(JSON.parse(answer)).toEqual({ threadId: own.threadId });
  },
  "mail thread space project clear": async () => {
    const [own, foreign] = [await isolatedThreadOf(b), await isolatedThreadOf(a)];
    const [spaceOfB, spaceOfA] = [await spaceWithProject(b.member), await spaceWithProject(a.member)];
    await sendOk(b.member, PUT(`/api/mail/threads/${own}/space-project`, spaceOfB));
    await sendOk(a.member, PUT(`/api/mail/threads/${foreign}/space-project`, spaceOfA));
    const linksOfA = await threadSpaceLinks(a.tenantId);
    expect(linksOfA).toContainEqual({ threadId: foreign, projectId: spaceOfA.projectId });
    const unlinkOf = (threadId: string | undefined): Request => DELETE(`/api/mail/threads/${threadId}/space-project`);

    await expectForeign404(b.member, [foreign], ([id]) => unlinkOf(id));
    expect(await threadSpaceLinks(a.tenantId)).toEqual(linksOfA);
    expect((await send(b.member, inSpaceForm(spaceOfB.spaceId, unlinkOf(own)))).status).toBe(404);
    expect(await threadSpaceLinks(b.tenantId)).toContainEqual({ threadId: own, projectId: spaceOfB.projectId });

    const answer = await expectExcludesA(b.member, unlinkOf(own), [own]);
    expect(JSON.parse(answer.text)).toEqual({ threadId: own, spaceProject: null, spaceProjects: [] });
    expect((await threadSpaceLinks(b.tenantId)).map((row) => row.threadId)).not.toContain(own);
  },
  "mail thread space task create": async () => {
    const [own, foreign] = [await isolatedThreadOf(b), await isolatedThreadOf(a)];
    const [spaceOfB, spaceOfA] = [await spaceWithProject(b.member), await spaceWithProject(a.member)];
    const taskOf = (threadId: string | undefined, target = spaceOfB): Request =>
      POST(`/api/mail/threads/${threadId}/space-tasks`, { ...target, name: "Space task", date: "2027-12-01" });
    // Without a link, a thread that B could reach would answer 409.
    await expectForeign404(b.member, [foreign], ([id]) => taskOf(id));
    await expectLinkedSpaceRefusals(own, (target) => taskOf(own, target));

    await sendOk(b.member, PUT(`/api/mail/threads/${own}/space-project`, spaceOfB));
    await sendOk(a.member, PUT(`/api/mail/threads/${foreign}/space-project`, spaceOfA));
    const before = await contentCounts(a.tenantId, spaceOfA.spaceId, b.tenantId);
    for (const target of [spaceOfB, spaceOfA])
      await expectForeign404(b.member, [foreign], ([id]) => taskOf(id, target));

    const editor = await invitedMember(b.member, spaceOfB.spaceId, "editor");
    const answer = await expectExcludesA(b.member, taskOf(own), [spaceOfB.spaceId]);
    expect(answer.status).toBe(201);
    const taskId = readString(answer.text, "taskId");
    const seen = await sendOk(editor, inSpaceForm(spaceOfB.spaceId, GET(`/api/items/${taskId}`)));
    expect(seen).toContain("Space task");
    // A member of the space is told where the task is; anybody else learns nothing.
    expect((await send(b.member, GET(`/api/items/${taskId}`))).status).toBe(410);
    expect((await send(a.member, GET(`/api/items/${taskId}`))).status).toBe(404);
    expect(await contentCounts(a.tenantId, spaceOfA.spaceId, b.tenantId)).toEqual(before);
  },
  "mail attachment copy to space": async () => {
    const seed = async (fixture: TenantFixture) => {
      const filename = `copied-${randomUUID()}.pdf`;
      const threadId = await seedMailThread(
        fixture,
        `<${randomUUID()}@example.test>`,
        `copy-${randomUUID()}`,
        `thread-${randomUUID()}`,
        [filename],
      );
      return { filename, threadId, ...(await mailMessageOf(fixture, threadId)) };
    };
    const [own, foreign] = [await seed(b), await seed(a)];
    const [spaceOfB, spaceOfA] = [await spaceWithProject(b.member), await spaceWithProject(a.member)];
    const copyOf = (emailId: string | undefined, attachmentId: string | undefined, target = spaceOfB): Request =>
      POST(`/api/mail/messages/${emailId}/attachments/${attachmentId}/copy-to-space`, target);
    // Without a link, an attachment that B could reach would answer 409.
    await expectForeign404(b.member, [foreign.emailId, foreign.attachmentId], ([emailId, attachmentId]) =>
      copyOf(emailId, attachmentId),
    );
    await expectLinkedSpaceRefusals(own.threadId, (target) => copyOf(own.emailId, own.attachmentId, target));

    await sendOk(b.member, PUT(`/api/mail/threads/${own.threadId}/space-project`, spaceOfB));
    await sendOk(a.member, PUT(`/api/mail/threads/${foreign.threadId}/space-project`, spaceOfA));
    const before = await contentCounts(a.tenantId, spaceOfA.spaceId, b.tenantId);
    for (const target of [spaceOfB, spaceOfA])
      await expectForeign404(b.member, [foreign.emailId, foreign.attachmentId], ([emailId, attachmentId]) =>
        copyOf(emailId, attachmentId, target),
      );
    await expectForeign404(b.member, [foreign.attachmentId], ([attachmentId]) => copyOf(own.emailId, attachmentId));

    const viewer = await invitedMember(b.member, spaceOfB.spaceId, "viewer");
    const answer = await expectExcludesA(b.member, copyOf(own.emailId, own.attachmentId), [spaceOfB.spaceId]);
    const fileItemId = readString(answer.text, "fileItemId");
    const item = await sendOk(viewer, inSpaceForm(spaceOfB.spaceId, GET(`/api/items/${fileItemId}`)));
    const blobId = readString(item, "properties", "file", "blobId");
    const download = GET(`/api/blobs/${blobId}`);
    // The seeded attachment holds its own file name.
    expect(await sendOk(viewer, inSpaceForm(spaceOfB.spaceId, download))).toBe(own.filename);
    expect((await send(b.member, download)).status).toBe(404);
    expect(await contentCounts(a.tenantId, spaceOfA.spaceId, b.tenantId)).toEqual(before);
  },
  // The grant has no writer by design: both tenants' projects get `emailSendAutonomous` by SQL, as
  // the server operator would set it.
  "mail autonomous send projects": async () => {
    for (const fixture of [a, b]) {
      await inTenantTransaction(fixture.tenantId, (client) =>
        client.query(
          "UPDATE items SET properties = properties || '{\"emailSendAutonomous\": true}'::jsonb WHERE tenant_id = app_tenant_default() AND id = $1",
          [fixture.projectItemId],
        ),
      );
    }
    const answer = await expectExcludesA(b.member, GET("/api/mail/autonomous-send-projects"), [b.projectItemId]);
    expect(answer.text).not.toContain(a.projectItemId);
    const mailboxes = await expectExcludesA(b.member, GET("/api/mail/mailboxes"), [b.mailboxItemId]);
    expect(mailboxes.text).toContain('"autonomousSendProjectCount":1');
  },
  "mailbox list": async () => {
    await expectExcludesA(b.member, GET("/api/mail/mailboxes"), [b.mailboxItemId]);
  },
  "mailbox detail": async () => {
    const own = await send(b.member, GET(`/api/mail/mailboxes/${b.mailboxItemId}`));
    expect(own.status).toBe(200);
    await expectForeign404(b.member, [a.mailboxItemId], ([id]) => GET(`/api/mail/mailboxes/${id}`));
  },
  // An address A holds answers B exactly like an unused one. The same address a second time is
  // refused inside B, so the 201 is the duplicate rule's own answer.
  "mailbox password connect": async () => {
    const connect = (address: string, password = MAILBOX_PASSWORD): Request =>
      POST("/api/mail/mailboxes", {
        provider: "generic",
        address,
        password,
        imapHost: "imap.isolation.example.test",
        smtpHost: "smtp.isolation.example.test",
      });
    const unusedAddress = (): string => `${randomUUID()}@isolation.example.test`;
    const mailboxesOf = async (member: Member): Promise<string[]> =>
      readIdArray(await sendOk(member, GET("/api/mail/mailboxes")), "mailboxes");
    /** What two created mailboxes have in common. */
    const shapeOf = (text: string): string[][] => {
      const body: unknown = JSON.parse(text);
      if (!isRecord(body) || !isRecord(body.properties)) throw new Error(`expected an item envelope in ${text}`);
      return [Object.keys(body).sort(), Object.keys(body.properties).sort()];
    };
    const heldByA = unusedAddress();
    const ofA = readString(await sendOk(a.member, connect(heldByA)), "id");
    const knownToB = await mailboxesOf(b.member);

    await leavesAUnchanged(async () => {
      const foreign = await expectExcludesA(b.member, connect(heldByA));
      const unused = await expectExcludesA(b.member, connect(unusedAddress()));
      expect([foreign.status, unused.status]).toEqual([201, 201]);
      expect(shapeOf(foreign.text)).toEqual(shapeOf(unused.text));
      expect(foreign.headers).toEqual(unused.headers);
      expectNoneOf(`${foreign.text}${unused.text}`, [ofA, MAILBOX_PASSWORD], "B's new mailboxes");
      const created = [readString(foreign.text, "id"), readString(unused.text, "id")].sort();
      expect((await mailboxesOf(b.member)).filter((id) => !knownToB.includes(id)).sort()).toEqual(created);

      const again = await send(b.member, connect(heldByA));
      expect(again.status).toBe(409);
      expect(readString(again.text, "error", "code")).toBe("provider_account_already_connected");
      expectNoneOf(again.text, [...a.ids, ofA], "B's duplicate refusal");

      const refused = await send(b.member, connect(unusedAddress(), REFUSED_MAILBOX_PASSWORD));
      expect(refused.status).toBe(400);
      expect(readString(refused.text, "error", "code")).toBe("mail_auth_failed");
      expect((await mailboxesOf(b.member)).filter((id) => !knownToB.includes(id)).sort()).toEqual(created);
    });
    expect(await mailboxesOf(a.member)).toContain(ofA);
    expect(await mailboxesOf(b.member)).not.toContain(ofA);
  },
  // A's mailbox answers B exactly like an unknown id and keeps its password; B's own mailbox signs in again.
  "mailbox password replace": async () => {
    const connect = (): Request =>
      POST("/api/mail/mailboxes", {
        provider: "generic",
        address: `${randomUUID()}@isolation.example.test`,
        password: MAILBOX_PASSWORD,
        imapHost: "imap.isolation.example.test",
        smtpHost: "smtp.isolation.example.test",
      });
    const replace = (mailboxId: string | undefined): Request =>
      PUT(`/api/mail/mailboxes/${mailboxId}/password`, { password: REPLACED_MAILBOX_PASSWORD });
    const passwordOf = (tenant: TenantFixture, mailboxId: string): Promise<string | null> =>
      inTenantTransaction(tenant.tenantId, (client) =>
        getDecryptedCredential(client, { itemId: mailboxId, actorType: "user", purpose: "test_read" }),
      );
    const ofA = readString(await sendOk(a.member, connect()), "id");
    const ofB = readString(await sendOk(b.member, connect()), "id");

    await leavesAUnchanged(async () => {
      const own = await expectExcludesA(b.member, replace(ofB), [ofB], [ofA]);
      expect(own.status).toBe(200);
      expect(readString(own.text, "id")).toBe(ofB);
      expectNoneOf(own.text, [REPLACED_MAILBOX_PASSWORD], "B's replaced mailbox");
      await expectForeign404(b.member, [ofA], ([id]) => replace(id));
    });
    expect(await passwordOf(b, ofB)).toBe(REPLACED_MAILBOX_PASSWORD);
    expect(await passwordOf(a, ofA)).toBe(MAILBOX_PASSWORD);
    await sendOk(a.member, replace(ofA));
    expect(await passwordOf(a, ofA)).toBe(REPLACED_MAILBOX_PASSWORD);
  },
  "mailbox removal impact": async () => {
    const own = await send(b.member, GET(entryPath("mailbox removal impact", b.mailboxItemId)));
    expect(own.status).toBe(200);
    expect(JSON.parse(own.text)).toEqual({ messages: 0, drafts: 0, threads: 0, attachmentsKept: 0 });
    await expectForeign404(b.member, [a.mailboxItemId], ([id]) => GET(entryPath("mailbox removal impact", id!)));
  },
  // An unread inbox thread arriving in A leaves B's counts as they were; one arriving in B raises
  // B's unread count by exactly one.
  "mail summary": async () => {
    const summaryOfB = async (ownIds: readonly string[] = []) => {
      const answer = await expectExcludesA(b.member, GET("/api/mail/summary"), ownIds);
      const body: unknown = JSON.parse(answer.text);
      if (!isRecord(body) || typeof body.unreadInbox !== "number" || typeof body.flagged !== "number") {
        throw new Error(`expected the summary counts in ${answer.text}`);
      }
      return { unreadInbox: body.unreadInbox, flagged: body.flagged, text: answer.text };
    };
    const signedOutOfA = await mailboxNeedingReauthorization(a);
    const signedOutOfB = await mailboxNeedingReauthorization(b);
    const before = await summaryOfB([signedOutOfB]);
    expect(before.text).not.toContain(signedOutOfA);

    await seedMailThread(a, `<${randomUUID()}@example.test>`, `summary-${randomUUID()}`, `thread-${randomUUID()}`);
    const afterForeign = await summaryOfB([signedOutOfB]);
    expect({ unreadInbox: afterForeign.unreadInbox, flagged: afterForeign.flagged }).toEqual({
      unreadInbox: before.unreadInbox,
      flagged: before.flagged,
    });

    await seedMailThread(b, `<${randomUUID()}@example.test>`, `summary-${randomUUID()}`, `thread-${randomUUID()}`);
    expect((await summaryOfB([signedOutOfB])).unreadInbox).toBe(before.unreadInbox + 1);
  },
  "mailbox folder list": async () => {
    const ofA = await mailboxWithInboxFolder(a);
    const ofB = await mailboxWithInboxFolder(b);
    const foldersOf = (mailboxId: string | undefined): Request => GET(`/api/mail/mailboxes/${mailboxId}/folders`);
    const own = await expectExcludesA(b.member, foldersOf(ofB.mailboxId), [ofB.folderId]);
    expectNoneOf(own.text, [ofA.mailboxId, ofA.folderId], "B's folder list");
    await expectForeign404(b.member, [ofA.mailboxId], ([id]) => foldersOf(id));
    expect(await sendOk(a.member, foldersOf(ofA.mailboxId))).toContain(ofA.folderId);
  },
  // A's mailbox gets no state for B; A then starts a reauthorization itself.
  "mailbox reauthorize": async () => {
    const ofA = await mailboxNeedingReauthorization(a);
    const ofB = await mailboxNeedingReauthorization(b);
    const reauthorize = (mailboxId: string | undefined): Request =>
      POST(`/api/mail/mailboxes/${mailboxId}/reauthorize`, {});
    const statesOfA = await mailOauthStates(a);
    const knownToB = (await mailOauthStates(b)).map((row) => row.id);
    await leavesAUnchanged(async () => {
      const own = await expectExcludesA(b.member, reauthorize(ofB));
      expectNoneOf(own.text, [ofA, ofB], "B's authorization URL");
      expect(new URL(readString(own.text, "authorizeUrl")).searchParams.get("state")).not.toBeNull();
      await expectForeign404(b.member, [ofA], ([id]) => reauthorize(id));
    });
    expect(await mailOauthStates(a)).toEqual(statesOfA);
    const added = await inTenantTransaction(b.tenantId, async (client) => {
      const { rows } = await client.query<{ id: string; user_id: string; mailbox_item_id: string | null }>(
        "SELECT id::text, user_id::text, mailbox_item_id::text FROM mail_oauth_states WHERE NOT (id::text = ANY($1::text[]))",
        [knownToB],
      );
      return rows;
    });
    expect(added.map((row) => [row.user_id, row.mailbox_item_id])).toEqual([[b.member.userId, ofB]]);

    await sendOk(a.member, reauthorize(ofA));
    const ofAStates = (await mailOauthStates(a)).filter((row) => !statesOfA.some((known) => known.id === row.id));
    expect(ofAStates.map((row) => [row.user_id, row.used_at])).toEqual([[a.member.userId, null]]);
  },
  // The thread detail's pattern matches this path too, so the facets body shows which route answered.
  "mail thread facets": async () => {
    const ofA = await mailThreadInProject(a);
    const ofB = await mailThreadInProject(b);
    const facets: Request = GET("/api/mail/threads/facets");
    const own = await expectExcludesA(b.member, facets, [ofB.projectId]);
    expectNoneOf(own.text, [ofA.projectId], "B's facets");
    const body = mailThreadFacetsBody.parse(JSON.parse(own.text));
    expect(body.projects.items).toContainEqual({ id: ofB.projectId, count: 1 });
    expect(await sendOk(a.member, facets)).toContain(ofA.projectId);
  },
  // Each tenant counts its own changes: B's delta lists only B's thread, and a cursor of A's counter is a reset for B
  // that names nothing of A.
  "mail thread changes": async () => {
    const changesCursorOf = async (caller: Caller): Promise<string> =>
      mailThreadListCursorBody.parse(JSON.parse(await sendOk(caller, GET("/api/mail/threads")))).changesCursor;
    const sinceB = await changesCursorOf(b.member);
    const seed = (fixture: TenantFixture) =>
      seedMailThread(fixture, `<${randomUUID()}@example.test>`, `changes-${randomUUID()}`, `thread-${randomUUID()}`);
    const ofA = await seed(a);
    const ofB = await seed(b);
    const changes = (since: string): Request => GET(`/api/mail/threads/changes?since=${since}`);
    const own = await expectExcludesA(b.member, changes(sinceB), [ofB]);
    expectNoneOf(own.text, [ofA], "B's changes");
    const delta = mailThreadChangesBody.parse(JSON.parse(own.text));
    expect({ reset: delta.reset, threads: delta.threads.map((row) => row.threadId), removed: delta.removed }).toEqual({
      reset: false,
      threads: [ofB],
      removed: [],
    });
    const sinceA = await changesCursorOf(a.member);
    const crossed = mailThreadChangesBody.parse(JSON.parse(await sendOk(b.member, changes(sinceA))));
    expect({ reset: crossed.reset, threads: crossed.threads, removed: crossed.removed }).toEqual({
      reset: true,
      threads: [],
      removed: [],
    });
    expect(crossed.cursor).toBe(delta.cursor);
    await expectSpaceViewOfMembersOnly((filter) => GET(`/api/mail/threads/changes?since=${delta.cursor}&${filter}`));
  },
  "mail oauth start": async () => {
    await startMailOauth(a.member);
    const statesOfA = await mailOauthStates(a);
    const knownToB = (await mailOauthStates(b)).map((row) => row.id);
    await leavesAUnchanged(async () => {
      await expectExcludesA(b.member, POST("/api/mail/mailboxes/oauth/start", { provider: "gmail" }));
    });
    expect(await mailOauthStates(a)).toEqual(statesOfA);
    const added = (await mailOauthStates(b)).filter((row) => !knownToB.includes(row.id));
    expect(added.map((row) => [row.user_id, row.used_at])).toEqual([[b.member.userId, null]]);
    expectNoneOf(JSON.stringify(added), a.ids, "B's new sign-in state");
  },
  // A itself gets past the state check with it (the fixture's provider then refuses the code).
  "mail oauth complete": async () => {
    const stateOfA = await startMailOauth(a.member);
    const complete = (state: string | undefined): Request =>
      POST("/api/mail/mailboxes/oauth/complete", { state, code: "isolation-code" });
    const mailboxesOfB = (): Promise<string[]> =>
      sendOk(b.member, GET("/api/mail/mailboxes")).then((text) => readIdArray(text, "mailboxes"));
    const before = await mailboxesOfB();
    await leavesAUnchanged(async () => {
      const refused = await expectForeignLikeRandom(b.member, [stateOfA], ([state]) => complete(state));
      expect(refused.status).toBe(400);
      expect(readString(refused.text, "error", "details", "field")).toBe("state");
    });
    expect(await mailboxesOfB()).toEqual(before);
    expect((await mailOauthStates(a, stateOfA)).map((row) => row.used_at)).toEqual([null]);

    const own = await send(a.member, complete(stateOfA));
    expect(own.status).toBe(400);
    expect(readString(own.text, "error", "details", "field")).toBe("code");
    const afterOwn = await mailOauthStates(a, stateOfA);
    expect(afterOwn).toHaveLength(1);
    expect(afterOwn[0]?.used_at).not.toBeNull();
  },
  // The state is global and written for the starting session's own user and session only.
  "start external sign-in": async () => {
    const statesOfA = await externalSignInStatesOf(a.member.userId);
    const statesOfB = await externalSignInStatesOf(b.member.userId);
    await leavesAUnchanged(async () => {
      const started = await startExternalLink(b.webSession);
      expect(started.status).toBe(200);
    });
    expect(await externalSignInStatesOf(a.member.userId)).toEqual(statesOfA);
    expect(await externalSignInStatesOf(b.member.userId)).toEqual([
      ...statesOfB,
      { session_id: b.webSession.sessionId, used: false },
    ]);
  },
  // Presenting A's state with another browser's binding answers exactly like a random state, and A's state stays
  // usable: the state and its binding are consumed together or not at all.
  "external sign-in callback": async () => {
    const statesOfA = await externalSignInStatesOf(a.member.userId);
    const identityCount = async () => {
      const { rows } = await adminPool.query<{ n: number }>("SELECT count(*)::int AS n FROM user_external_identities");
      return rows[0]?.n ?? -1;
    };
    const identitiesBefore = await identityCount();
    const stateOfA = startedState(await startExternalLink(a.webSession));
    const bindingOfB = bindingOf(await startExternalLink(b.webSession));
    await leavesAUnchanged(async () => {
      const answer = await expectForeignLikeRandom(null, [stateOfA], ([state]) => ({
        ...GET(`/api/auth/external/callback?code=isolation-code&state=${state}`),
        headers: { Cookie: `${EXTERNAL_SIGN_IN_COOKIE_NAME}=${bindingOfB}` },
      }));
      expect(answer.status).toBe(303);
      expect(answer.headers.location).toBe(
        "https://app.example.test/?page=external-sign-in&result=external_sign_in_failed",
      );
    });
    expect(await externalSignInStatesOf(a.member.userId)).toEqual([
      ...statesOfA,
      { session_id: a.webSession.sessionId, used: false },
    ]);
    expect(await identityCount()).toBe(identitiesBefore);
  },
  // An anonymous form post naming A's Google state answers exactly like one naming a random state: the same redirect
  // to the shared callback, no name stored on A's state, which stays unused (only the shared callback with A's
  // binding cookie can use it).
  "Apple sign-in form post": async () => {
    const statesOfA = await externalSignInStatesOf(a.member.userId);
    const stateOfA = startedState(await startExternalLink(a.webSession));
    const formPost = (state: string): Request => ({
      method: "POST",
      path: "/api/auth/external/callback/apple",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "https://appleid.apple.com" },
      body: new URLSearchParams({ state, code: "isolation-code", user: '{"name":{"firstName":"Mallory"}}' }).toString(),
    });
    await leavesAUnchanged(async () => {
      for (const state of [stateOfA, randomBytes(32).toString("base64url")]) {
        const answer = await send(null, formPost(state));
        expect(answer.status).toBe(303);
        expect(answer.headers.location).toBe(
          `https://app.example.test/api/auth/external/callback?state=${encodeURIComponent(state)}&code=isolation-code`,
        );
      }
    });
    expect(await externalSignInStatesOf(a.member.userId)).toEqual([
      ...statesOfA,
      { session_id: a.webSession.sessionId, used: false },
    ]);
    const { rows } = await adminPool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM external_sign_in_states WHERE provider_name IS NOT NULL",
    );
    expect(rows).toEqual([{ n: 0 }]);
  },
  // A's native Apple state presented with another app's verifier answers exactly like a random state, reaches no
  // identity token check, and stays unused for A's app.
  "Apple native sign-in": async () => {
    const challengeOfA = createHash("sha256").update(randomBytes(32).toString("base64url")).digest("base64url");
    const started = await send(
      null,
      POST("/api/auth/external/start", {
        provider: "apple",
        purpose: "signIn",
        platform: "ios",
        flow: "native",
        handoffChallenge: challengeOfA,
      }),
    );
    expect(started.status).toBe(200);
    const stateOfA = readString(started.text, "state");
    const verifierOfB = randomBytes(32).toString("base64url");
    await leavesAUnchanged(async () => {
      const answer = await expectForeignLikeRandom(null, [stateOfA], ([state]) =>
        POST("/api/auth/external/apple/native", {
          state,
          handoffVerifier: verifierOfB,
          identityToken: "header.payload.signature",
          authorizationCode: "isolation-code",
          platform: "ios",
        }),
      );
      expect({ status: answer.status, body: answer.text }).toEqual({
        status: 400,
        body: JSON.stringify({ error: { code: "external_sign_in_failed" } }),
      });
    });
    const { rows } = await adminPool.query<{ used: boolean }>(
      "SELECT used_at IS NOT NULL AS used FROM external_sign_in_states WHERE handoff_challenge = $1",
      [challengeOfA],
    );
    expect(rows).toEqual([{ used: false }]);
  },
  // A's handoff code presented with another app's verifier answers exactly like a random code, issues no session,
  // and stays redeemable by A's app only.
  "external sign-in handoff": async () => {
    const verifierOfA = randomBytes(32).toString("base64url");
    const handoffOfA = await externalHandoffFor(a, verifierOfA);
    const verifierOfB = randomBytes(32).toString("base64url");
    const sessionsOfA = async () => {
      const { rows } = await adminPool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM sessions WHERE user_id = $1",
        [a.member.userId],
      );
      return rows[0]?.n ?? -1;
    };
    const sessionsBefore = await sessionsOfA();
    await leavesAUnchanged(async () => {
      const answer = await expectForeignLikeRandom(null, [handoffOfA], ([handoff]) =>
        POST("/api/auth/external/handoff", { handoff, handoffVerifier: verifierOfB, platform: "ios" }),
      );
      expect(answer.status).toBe(401);
    });
    expect(await sessionsOfA()).toBe(sessionsBefore);
    expect(await externalSignInHandoffsOf(a.member.userId)).toEqual([{ used: false }]);
  },
  // A's completion code presented by B's session, even with A's own verifier, answers exactly like a random code,
  // links nothing for B and stays redeemable by A's app only.
  "finish external sign-in": async () => {
    const verifierOfA = randomBytes(32).toString("base64url");
    const completionOfA = await externalCompletionFor(a, verifierOfA);
    const identitiesOfB = await externalIdentitiesOf(b.member.userId);
    await leavesAUnchanged(async () => {
      const answer = await expectForeignLikeRandom(b.member, [completionOfA], ([completion]) =>
        POST("/api/auth/external/finish", { completion, handoffVerifier: verifierOfA, platform: "ios" }),
      );
      expect({ status: answer.status, body: answer.text }).toEqual({
        status: 400,
        body: JSON.stringify({ error: { code: "external_sign_in_failed" } }),
      });
    });
    expect(await externalIdentitiesOf(b.member.userId)).toEqual(identitiesOfB);
    const { rows } = await adminPool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM external_sign_in_completions WHERE user_id = $1",
      [a.member.userId],
    );
    expect(rows).toEqual([{ n: 1 }]);
  },
  // The public callback only reads the redirect target of an open state, and A's state names none,
  // so it is handed on like a random value and stays unused.
  "mail oauth callback": async () => {
    const stateOfA = await startMailOauth(a.member);
    await leavesAUnchanged(async () => {
      const answer = await expectForeignLikeRandom(null, [stateOfA], ([state]) =>
        GET(`/api/mail/oauth/callback?code=isolation-code&state=${state}`),
      );
      expect(answer.status).toBe(200);
    });
    expect((await mailOauthStates(a, stateOfA)).map((row) => row.used_at)).toEqual([null]);
  },
  "mailbox removal": async () => {
    const foreign = await seedRemovableMailbox(a);
    const own = await seedRemovableMailbox(b);
    const connected = { trashed: false, credentials: 1, syncStates: 1, serverSettings: 1 };
    expect(await removableMailboxRows(a, foreign)).toEqual([connected]);
    await leavesAUnchanged(async () => {
      await expectForeign404(b.member, [foreign], ([id]) => DELETE(entryPath("mailbox removal", id!)));
    });
    expect(await removableMailboxRows(a, foreign)).toEqual([connected]);

    expect(await removableMailboxRows(b, own)).toEqual([connected]);
    const removed = await send(b.member, DELETE(entryPath("mailbox removal", own)));
    expect({ status: removed.status, body: removed.text }).toEqual({ status: 200, body: JSON.stringify({ id: own }) });
    expect(await removableMailboxRows(b, own)).toEqual([
      { trashed: true, credentials: 0, syncStates: 0, serverSettings: 0 },
    ]);
    const again = await send(b.member, DELETE(entryPath("mailbox removal", own)));
    expect(again.status).toBe(404);
  },
  "confirm proposal": async () => {
    await leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.proposalItemId], ([id]) => POST(`/api/proposals/${id}/confirm`, {}));
    });

    // The space and its project are named by the body, so the refusals of each are cases beside the foreign card.
    const [own, foreign] = [
      await seedProposalCard(b, await seededTaskProposal(b)),
      await seedProposalCard(a, await seededTaskProposal(a)),
    ];
    const [spaceOfA, spaceOfB] = [await spaceWithProject(a.member), await spaceWithProject(b.member)];
    const owner = await newSpaceMember();
    const edited = await spaceWithProject(owner);
    const confirmOf = (id: string | undefined, space: Record<string, unknown> = spaceOfB): Request =>
      POST(`/api/proposals/${id}/confirm`, { space });
    await expectRefusedUnchanged(edited.spaceId, confirmOf(own, edited), NO_MEMBER, "no member");
    await addToSpace(owner, edited.spaceId, b.member, "editor");
    const cardsOf = async () => [
      await sendOk(b.member, GET(`/api/items/${own}`)),
      await sendOk(a.member, GET(`/api/items/${foreign}`)),
    ];
    const tenants = [a.tenantId, b.tenantId, spaceOfA.spaceId, spaceOfB.spaceId, edited.spaceId];
    const [cards, counts] = [await cardsOf(), await contentCounts(...tenants)];

    const stranger = await expectForeignLikeRandom(b.member, [spaceOfA.spaceId], ([spaceId]) =>
      confirmOf(own, { spaceId, projectId: spaceOfA.projectId }),
    );
    expect(stranger.status).toBe(404);
    await expectRefusedUnchanged(edited.spaceId, confirmOf(own, edited), OWNER_REQUIRED, "editor");
    await sendOk(owner, PATCH(`/api/spaces/${edited.spaceId}/members/${b.member.userId}`, { role: "viewer" }));
    await expectRefusedUnchanged(edited.spaceId, confirmOf(own, edited), OWNER_REQUIRED, "viewer");
    const foreignProject = await expectForeignLikeRandom(b.member, [spaceOfA.projectId], ([projectId]) =>
      confirmOf(own, { spaceId: spaceOfB.spaceId, projectId }),
    );
    expect(foreignProject.status).toBe(400);
    await expectForeign404(b.member, [foreign], ([id]) => confirmOf(id));
    expect((await send(b.member, inSpaceForm(spaceOfB.spaceId, confirmOf(own)))).status).toBe(404);
    expect(await cardsOf()).toEqual(cards);
    expect(await contentCounts(...tenants)).toEqual(counts);

    const untouched = tenants.filter((tenantId) => tenantId !== spaceOfB.spaceId);
    const [spaceCounts, untouchedCounts] = [await contentCounts(spaceOfB.spaceId), await contentCounts(...untouched)];
    const answer = await expectExcludesA(b.member, confirmOf(own), [own]);
    expect(JSON.parse(answer.text)).toMatchObject({
      id: own,
      properties: { status: "confirmed" },
      results: [{ spaceId: spaceOfB.spaceId, databaseKey: "tasks" }],
    });
    expect(await contentCounts(spaceOfB.spaceId)).toEqual({ ...spaceCounts, items: spaceCounts.items! + 1, edges: 1 });
    expect(await contentCounts(...untouched)).toEqual(untouchedCounts);
    await rejectProposalCard(a, foreign);
  },
  "reject proposal": async () => {
    const card = await seedProposalCard(a);
    const cardOf = () => sendOk(a.member, GET(`/api/items/${card}`));
    const before = await cardOf();
    await leavesAUnchanged(async () => {
      await expectForeign404(b.member, [card], ([id]) => POST(`/api/proposals/${id}/reject`, { message: "Not mine" }));
    });
    expect(await cardOf()).toBe(before);
    const own = await send(a.member, POST(`/api/proposals/${card}/reject`, {}));
    expect(own.status).toBe(200);
    expect(readString(own.text, "properties", "status")).toBe("rejected");
  },
  // A's own reopen of a second card succeeds.
  "reopen proposal": async () => {
    await expectProposalCardRoute({
      seed: async (tenant) => seedProposalCard(tenant, { status: "rejected", ...(await seededTaskProposal(tenant)) }),
      owner: a,
      request: (id) => POST(`/api/proposals/${id}/reopen`, {}),
      check: (text) => {
        expect(readString(text, "properties", "status")).toBe("proposed");
        expect(text).toContain('"keptItems":[]');
      },
    });

    // A card B confirmed into a space reopens as B's own row; what it made there stays once B does not own the space.
    const shared = await spaceWithProject(b.member);
    const cards: string[] = [];
    for (let made = 0; made < 3; made += 1) {
      const card = await seedProposalCard(b, await seededTaskProposal(b));
      await sendOk(b.member, POST(`/api/proposals/${card}/confirm`, { space: shared }));
      cards.push(card);
    }
    await afterLosingTheSpace(shared.spaceId, async (who) => {
      const card = cards.pop();
      const before = await tenantRowsFootprint([shared.spaceId]);
      const reopened = await sendOk(b.member, POST(`/api/proposals/${card}/reopen`, {}));
      expect(readString(reopened, "properties", "status"), who).toBe("proposed");
      expect(reopened, who).toContain('"reason":"spaceNotOwned"');
      expect(await tenantRowsFootprint([shared.spaceId]), `${who} wrote`).toEqual(before);
      await rejectProposalCard(b, card ?? "");
    });
  },
  "revise proposal": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.proposalItemId], ([id]) =>
        POST(`/api/proposals/${id}/revise`, { message: "Use the other Event" }),
      );
    }),
  "update proposal values": () =>
    expectProposalCardRoute({
      seed: async (tenant) => seedProposalCard(tenant, await seededTaskProposal(tenant)),
      owner: b,
      request: (id) => PATCH(`/api/proposals/${id}/values`, { set: { primary: { name: "Edit" } } }),
      check: (text) => expect(text).toContain('"userEditedKeys":["primary.name"]'),
    }),
  "reset proposal overrides": () =>
    expectProposalCardRoute({
      seed: async (tenant) => {
        const { aiProposal } = await seededTaskProposal(tenant);
        return seedProposalCard(tenant, {
          proposal: { ...aiProposal, properties: { name: "Edited task" } },
          aiProposal,
          userOverrides: { primary: { name: "Edited task" } },
          userEditedKeys: ["primary.name"],
        });
      },
      owner: b,
      request: (id) => POST(`/api/proposals/${id}/reset-overrides`, {}),
      check: (text) => expect(text).toContain('"userEditedKeys":[]'),
    }),
  // B's recompute of its own card succeeds (`computing`).
  "recompute proposal": () =>
    expectProposalCardRoute({
      seed: (tenant) =>
        inTenantTransaction(tenant.tenantId, async (client) => {
          const card = await createProposalCard(client);
          await linkProposalSource(client, card, await createInboxItem(client, "Isolation inbox item"));
          return card;
        }),
      owner: b,
      request: (id) => POST(`/api/proposals/${id}/recompute`, {}),
      check: (text) => expect(text).toContain('"status":"computing"'),
    }),
  // Each tenant's options hold only its own project.
  "list proposal options": async () => {
    const seed = (tenant: TenantFixture, name: string) =>
      inTenantTransaction(tenant.tenantId, async (client) => {
        const projects = await moduleDatabase(client, "projects");
        const project = await createItemWithClient(client, { databaseId: projects.id, properties: { name } });
        return { cardId: await createProposalCard(client), projectId: project.id };
      });
    const [own, foreign] = [await seed(b, "Options project of B"), await seed(a, "Options project of A")];
    const options = (id: string) => GET(`/api/proposals/${id}/options?field=project`);

    await expectForeign404(b.member, [foreign.cardId], ([id]) => options(id!));
    for (const [caller, mine, other] of [
      [b, own, foreign],
      [a, foreign, own],
    ] as const) {
      const answer = await send(caller.member, options(mine.cardId));
      expect(answer.status, answer.text).toBe(200);
      expect(answer.text).toContain(mine.projectId);
      expectNoneOf(answer.text, [other.projectId, other.cardId], "the options");
    }
    await Promise.all([rejectProposalCard(b, own.cardId), rejectProposalCard(a, foreign.cardId)]);
  },
  "task recurrence set": async () => {
    const [own, foreign] = [await datedTask(b), await datedTask(a)];
    const request = (id: string) => PUT(`/api/tasks/${id}/recurrence`, { preset: "weekly" });
    const answer = await sendOk(b.member, request(own));
    expect(readString(answer, "properties", "seriesId")).toMatch(/^[0-9a-f-]{36}$/);
    const before = await recurrenceState(a, foreign);
    await expectForeign404(b.member, [foreign], ([id]) => request(id!));
    expect(await recurrenceState(a, foreign)).toEqual(before);
  },
  "task series edit": async () => {
    const seriesOf = async (tenant: TenantFixture): Promise<string> => {
      const task = await datedTask(tenant);
      const answer = await sendOk(tenant.member, PUT(`/api/tasks/${task}/recurrence`, { preset: "daily" }));
      return readString(answer, "properties", "seriesId");
    };
    const [own, foreign] = [await seriesOf(b), await seriesOf(a)];
    const request = (id: string) => PATCH(`/api/tasks/series/${id}`, { timeFrom: "08:00" });
    const answer = await sendOk(b.member, request(own));
    expect(readString(answer, "seriesId")).toBe(own);
    const before = await seriesTemplate(a, foreign);
    await expectForeign404(b.member, [foreign], ([id]) => request(id!));
    expect(await seriesTemplate(a, foreign)).toEqual(before);
  },
  "task recurrence clear": async () => {
    const [own, foreign] = [await datedTask(b), await datedTask(a)];
    const path = (id: string) => `/api/tasks/${id}/recurrence`;
    await sendOk(b.member, PUT(path(own), { preset: "weekly" }));
    await sendOk(a.member, PUT(path(foreign), { preset: "weekly" }));
    const cleared = await sendOk(b.member, DELETE(path(own)));
    expect(JSON.parse(cleared)).toMatchObject({ properties: { seriesId: null, recurrence: null } });
    const before = await recurrenceState(a, foreign);
    await expectForeign404(b.member, [foreign], ([id]) => DELETE(path(id!)));
    expect(await recurrenceState(a, foreign)).toEqual(before);
  },
  "task recurrence skip": async () => {
    // Weekly series anchored on Thursday 22 October 2026; a skip moves the occurrence to 29 October.
    const [own, foreign] = [await datedTask(b), await datedTask(a)];
    await sendOk(b.member, PUT(`/api/tasks/${own}/recurrence`, { preset: "weekly" }));
    await sendOk(a.member, PUT(`/api/tasks/${foreign}/recurrence`, { preset: "weekly" }));
    const request = (id: string) => POST(`/api/tasks/${id}/recurrence/skip`, {});
    const skipped = await sendOk(b.member, request(own));
    expect(JSON.parse(skipped)).toMatchObject({ properties: { date: "2026-10-29", occurrenceDate: "2026-10-29" } });
    const foreignItem = async () =>
      readString(await sendOk(a.member, GET(`/api/items/${foreign}`)), "properties", "date");
    const [beforeDate, beforeState] = [await foreignItem(), await recurrenceState(a, foreign)];
    await expectForeign404(b.member, [foreign], ([id]) => request(id!));
    expect(await foreignItem()).toBe(beforeDate);
    expect(await recurrenceState(a, foreign)).toEqual(beforeState);
  },
  "task occurrence materialize": async () => {
    // A daily series anchored on the task's date, 22 October 2026.
    const seriesOf = async (tenant: TenantFixture): Promise<string> => {
      const task = await datedTask(tenant);
      const answer = await sendOk(tenant.member, PUT(`/api/tasks/${task}/recurrence`, { preset: "daily" }));
      return readString(answer, "properties", "seriesId");
    };
    const [own, foreign] = [await seriesOf(b), await seriesOf(a)];
    const onRuleDate = (id: string) => POST(entryPath("task occurrence materialize", id), { status: "done" });
    const beforeAnchor = (id: string) => POST(`/api/tasks/series/${id}/occurrences/2026-10-21`, { status: "done" });
    // The two answers a foreign series must not get.
    const created = await send(b.member, onRuleDate(own));
    expect(created.status, created.text).toBe(201);
    expect(readString(created.text, "properties", "seriesId")).toBe(own);
    expect(readString(created.text, "properties", "occurrenceDate")).toBe("2026-10-25");
    expect(readString(created.text, "properties", "status")).toBe("done");
    expect((await send(b.member, beforeAnchor(own))).status).toBe(400);

    const before = await seriesOccurrenceState(a, foreign);
    expect(before).toMatchObject({ items: [{ id: expect.any(String) }], series: [{ item_id: expect.any(String) }] });
    for (const request of [onRuleDate, beforeAnchor]) {
      await expectForeign404(b.member, [foreign], ([id]) => request(id!));
    }
    expect(await seriesOccurrenceState(a, foreign)).toEqual(before);
    expect(await seriesOccurrenceState(b, foreign)).toEqual({ items: [], series: [] });
  },
  "task habit enable": async () => {
    const seriesOf = habitSeriesOf;
    const [own, foreign] = [await seriesOf(b), await seriesOf(a)];
    const request = (id: string) => PUT(`/api/tasks/series/${id}/habit`);
    expect(JSON.parse(await sendOk(b.member, request(own)))).toEqual({ seriesId: own, habit: true });
    await expectForeign404(b.member, [foreign], ([id]) => request(id!));
    expect(JSON.parse(await sendOk(a.member, GET("/api/habits"))).habits).toEqual([]);
  },
  "task habit disable": async () => {
    const seriesOf = habitSeriesOf;
    const [own, foreign] = [await seriesOf(b), await seriesOf(a)];
    await sendOk(b.member, PUT(`/api/tasks/series/${own}/habit`));
    await sendOk(a.member, PUT(`/api/tasks/series/${foreign}/habit`));
    const request = (id: string) => DELETE(`/api/tasks/series/${id}/habit`);
    expect(JSON.parse(await sendOk(b.member, request(own)))).toEqual({ seriesId: own, habit: false });
    await expectForeign404(b.member, [foreign], ([id]) => request(id!));
    const habits: { status: string }[] = JSON.parse(await sendOk(a.member, GET("/api/habits"))).habits;
    expect(habits.map((habit) => habit.status)).toEqual(["active"]);
  },
  "habits list": async () => {
    const seriesOf = habitSeriesOf;
    const [own, foreign] = [await seriesOf(b), await seriesOf(a)];
    await sendOk(b.member, PUT(`/api/tasks/series/${own}/habit`));
    await sendOk(a.member, PUT(`/api/tasks/series/${foreign}/habit`));
    await expectExcludesA(b.member, GET("/api/habits"), [own], [foreign]);
  },
  "habit detail": async () => {
    const seriesOf = habitSeriesOf;
    const [own, foreign] = [await seriesOf(b), await seriesOf(a)];
    await sendOk(b.member, PUT(`/api/tasks/series/${own}/habit`));
    await sendOk(a.member, PUT(`/api/tasks/series/${foreign}/habit`));
    expect(readString(await sendOk(b.member, GET(`/api/habits/${own}`)), "habit", "seriesId")).toBe(own);
    await expectForeign404(b.member, [foreign], ([id]) => GET(`/api/habits/${id}`));
  },
  "task host event put": async () => {
    const [own, foreign] = [await taskAndEvent(b), await taskAndEvent(a)];
    const placed = await sendOk(b.member, PUT(hostEventPath(own.taskId, own.eventId)));
    expect(readString(placed, "taskId")).toBe(own.taskId);
    expect(placed).toContain(own.eventId);
    // The generic relation endpoint refuses both sides of the relation, for an edge that exists.
    for (const [source, key, target] of [
      [own.taskId, "hostEvents", own.eventId],
      [own.eventId, "hostedTasks", own.taskId],
    ] as const) {
      const generic = await send(b.member, PUT(`/api/items/${source}/relations/${key}/${target}`));
      expect(generic.status).toBe(403);
      expect(readString(generic.text, "error", "code")).toBe("owner_violation");
    }
    const ownBefore = await hostEventState(b, own.taskId);
    expect(ownBefore.edges).toHaveLength(1);
    const before = await hostEventState(a, foreign.taskId);
    await expectForeign404(b.member, [foreign.taskId], ([id]) => PUT(hostEventPath(id!, own.eventId)));
    await expectForeign404(b.member, [foreign.eventId], ([id]) => PUT(hostEventPath(own.taskId, id!)));
    expect(await hostEventState(a, foreign.taskId)).toEqual(before);
    expect(await hostEventState(b, own.taskId)).toEqual(ownBefore);
  },
  "task complete in event": async () => {
    const [own, foreign] = [await taskAndEvent(b), await taskAndEvent(a)];
    await sendOk(b.member, PUT(hostEventPath(own.taskId, own.eventId)));
    await sendOk(a.member, PUT(hostEventPath(foreign.taskId, foreign.eventId)));
    const done = await sendOk(b.member, PUT(completedInEventPath(own.taskId, own.eventId)));
    expect(readString(done, "eventId")).toBe(own.eventId);
    expect(done).toContain(own.taskId);
    const ownAfter = await hostEventState(b, own.taskId);
    const before = await hostEventState(a, foreign.taskId);
    await expectForeign404(b.member, [foreign.taskId], ([id]) => PUT(completedInEventPath(id!, own.eventId)));
    await expectForeign404(b.member, [foreign.eventId], ([id]) => PUT(completedInEventPath(own.taskId, id!)));
    expect(await hostEventState(a, foreign.taskId)).toEqual(before);
    expect(await hostEventState(b, own.taskId)).toEqual(ownAfter);
  },
  "task host event remove": async () => {
    const [own, foreign] = [await taskAndEvent(b), await taskAndEvent(a)];
    await sendOk(b.member, PUT(hostEventPath(own.taskId, own.eventId)));
    await sendOk(a.member, PUT(hostEventPath(foreign.taskId, foreign.eventId)));
    const before = await hostEventState(a, foreign.taskId);
    expect(before.edges).toHaveLength(1);
    await expectForeign404(b.member, [foreign.taskId, foreign.eventId], ([taskId, eventId]) =>
      DELETE(hostEventPath(taskId!, eventId!)),
    );
    // For B's own task, A's event is an event the task does not sit in: 200 with B's list, as for a random id.
    const foreignEvent = await expectForeignLikeRandom(b.member, [foreign.eventId], ([id]) =>
      DELETE(hostEventPath(own.taskId, id!)),
    );
    expect(foreignEvent.status).toBe(200);
    expect(foreignEvent.text).toContain(own.eventId);
    expect(await hostEventState(a, foreign.taskId)).toEqual(before);
    const removed = await sendOk(b.member, DELETE(hostEventPath(own.taskId, own.eventId)));
    expect(JSON.parse(removed)).toEqual({ taskId: own.taskId, hostEvents: [] });
  },
  "task host events clear": async () => {
    const [own, foreign] = [await taskAndEvent(b), await taskAndEvent(a)];
    await sendOk(b.member, PUT(hostEventPath(own.taskId, own.eventId)));
    await sendOk(a.member, PUT(hostEventPath(foreign.taskId, foreign.eventId)));
    const request = (id: string) => DELETE(`/api/tasks/${id}/host-events`, { date: "2099-10-30", timeFrom: "09:00" });
    const before = await hostEventState(a, foreign.taskId);
    expect(before.edges).toHaveLength(1);
    await expectForeign404(b.member, [foreign.taskId], ([id]) => request(id!));
    expect(await hostEventState(a, foreign.taskId)).toEqual(before);
    const cleared = await sendOk(b.member, request(own.taskId));
    expect(JSON.parse(cleared)).toEqual({ taskId: own.taskId, hostEvents: [] });
    const item = await sendOk(b.member, GET(`/api/items/${own.taskId}`));
    expect(readString(item, "properties", "date")).toBe("2099-10-30");
    expect(readString(item, "properties", "timeFrom")).toBe("09:00");
  },
  "task day time set": async () => {
    const [own, foreign] = [
      await createItemAs(b, "tasks", { name: "Chain", date: "2026-11-20", timeFrom: "18:00" }),
      await createItemAs(a, "tasks", { name: "Chain", date: "2026-11-20", timeFrom: "18:00" }),
    ];
    const request = (id: string) => PUT(`/api/tasks/${id}/day-time/2026-11-21`, { timeFrom: null, timeTo: null });
    await expectForeign404(b.member, [foreign], ([id]) => request(id!));
    const set = await sendOk(b.member, request(own));
    expect(JSON.parse(set)).toEqual({ taskId: own, day: "2026-11-21", timeFrom: null, timeTo: null });
    const untouched = await sendOk(a.member, GET(`/api/items/${foreign}`));
    expect(readString(untouched, "properties", "timeFrom")).toBe("18:00");
  },
  "journal period ensure": async () => {
    const request = PUT("/api/journal/periods/day/2032-08-15/doc", {});
    const owner = await sendOk(a.member, request);
    const [other, repeat] = await Promise.all([sendOk(b.member, request), sendOk(b.member, request)]);
    expect(readString(other, "itemId")).toBe(readString(repeat, "itemId"));
    expect(readString(other, "docId")).toBe(readString(repeat, "docId"));
    expect(readString(other, "itemId")).not.toBe(readString(owner, "itemId"));
    expect(readString(other, "docId")).not.toBe(readString(owner, "docId"));
    const counts = await inTenantTransaction(b.tenantId, async (client) => {
      const journal = await moduleDatabase(client, "journal");
      return client.query<{ items: number; docs: number }>(
        `SELECT (SELECT count(*)::int FROM items WHERE database_id = $1 AND properties ->> 'type' = 'day' AND properties ->> 'period' = $2 AND deleted_at IS NULL) AS items,
                (SELECT count(*)::int FROM docs WHERE item_id = $3) AS docs`,
        [journal.id, "2032-08-15", readString(other, "itemId")],
      );
    });
    expect(counts.rows).toEqual([{ items: 1, docs: 1 }]);
    const invalid = await send(b.member, PUT("/api/journal/periods/week/2027-W53/doc", {}));
    expect(invalid.status).toBe(400);
    expect(readString(invalid.text, "error", "code")).toBe("validation_failed");
  },
  "journal period read": async () => {
    const createPeriod = async (tenant: TenantFixture) =>
      inTenantTransaction(tenant.tenantId, async (client) => {
        const journal = await moduleDatabase(client, "journal");
        return getOrCreateJournalItem(client, journal.id, "day", new Date("2026-10-16T12:00:00Z"), "Europe/Prague");
      });
    const ownA = await createPeriod(a);
    const ownB = await createPeriod(b);
    /** The ids its `events` entry carries. */
    const seedDayEvent = (tenant: TenantFixture) =>
      runInTenant(tenant.tenantId, async () => {
        const chokePoint = createChokePoint(pool);
        const eventsId = await databaseIdFor(tenant.tenantId, "events");
        const event = await chokePoint.createItem({
          databaseId: eventsId,
          properties: { name: "Journal day event", date: "2026-10-16", timeFrom: "10:00" },
        });
        const project = await chokePoint.createItem({
          databaseId: await databaseIdFor(tenant.tenantId, "projects"),
          properties: { name: "Journal day project" },
        });
        const transcriptsId = await databaseIdFor(tenant.tenantId, "transcripts");
        // `status` is a system key only the transcription process may write.
        const transcript = await withTransaction(pool, (client) =>
          createItemWithClient(
            client,
            { databaseId: transcriptsId, properties: { name: "Journal day transcript", status: "done" } },
            { allowedSystemKeys: ["status"], systemOwnerProcess: TRANSCRIPTION_OWNER_PROCESS },
          ),
        );
        const properties = await chokePoint.listProperties(eventsId);
        for (const [key, targetItemId] of [
          ["project", project.id],
          ["transcript", transcript.id],
        ] as const) {
          const property = properties.find((entry) => entry.key === key);
          if (!property) throw new Error(`no '${key}' property on Events`);
          await chokePoint.createRelation({ relationPropertyId: property.id, callerItemId: event.id, targetItemId });
        }
        return [event.id, project.id, transcript.id];
      });
    const dayEventOfA = await seedDayEvent(a);
    const dayEventOfB = await seedDayEvent(b);
    const path = "/api/journal/periods/day/2026-10-16";
    const response = await sendOk(b.member, GET(path));
    expect(readString(response, "item", "id")).toBe(ownB.id);
    expect(response).not.toContain(ownA.id);
    expect(dayEventOfB.filter((id) => !response.includes(id))).toEqual([]);
    expectNoneOf(response, dayEventOfA, "B's journal day");
    const asA = await sendOk(a.member, GET(path));
    expect(dayEventOfA.filter((id) => !asA.includes(id))).toEqual([]);
    expectNoneOf(asA, dayEventOfB, "A's journal day");
    const invalid = await send(b.member, GET("/api/journal/periods/week/2027-W53"));
    expect(invalid.status).toBe(400);
    expect(readString(invalid.text, "error", "code")).toBe("validation_failed");
  },
  "create transcription": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.fileItemId], ([fileItemId]) =>
        POST("/api/transcriptions", { fileItemId }),
      );
    }),
  "transcription rerun": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.transcriptItemId], ([id]) =>
        POST(`/api/transcriptions/${id}/rerun`, {}),
      );
    }),
  "transcript list": async () => {
    await expectExcludesA(b.member, GET("/api/transcripts"), [b.transcriptItemId]);
    // A foreign filter id narrows to nothing, exactly like a random one.
    for (const field of ["eventId", "personId", "projectId"]) {
      const answer = await expectForeignLikeRandom(b.member, [a.projectItemId], ([id]) =>
        GET(`/api/transcripts?${field}=${id}`),
      );
      expect(answer.status).toBe(200);
      expect(answer.text).toBe('{"transcripts":[],"nextCursor":null}');
    }
  },
  // B restores its own recording through the generic Trash route.
  "transcript delete": () =>
    leavesAUnchanged(async () => {
      const fileId = readString(
        await sendOk(b.member, {
          method: "POST",
          path: "/api/files",
          body: `ID3 audio of ${randomUUID()}`,
          headers: { "Content-Type": "audio/mpeg", "X-Filename": "delete.mp3" },
        }),
        "id",
      );
      const transcriptId = await inTenantTransaction(b.tenantId, async (client) => {
        const transcripts = await moduleDatabase(client, "transcripts");
        // The link only the transcription process writes.
        const item = await createItemWithClient(
          client,
          { databaseId: transcripts.id, properties: { name: "Delete me", link: transcriptionSourceLink(fileId) } },
          { allowedSystemKeys: ["link"], systemOwnerProcess: TRANSCRIPTION_OWNER_PROCESS },
        );
        return item.id;
      });
      const deleted = await sendOk(b.member, DELETE(`/api/transcripts/${transcriptId}`));
      expect(deleted).toContain(fileId);
      const trashed = () =>
        inTenantTransaction(b.tenantId, async (client) => {
          const { rows } = await client.query<{ id: string; trashed: boolean }>(
            "SELECT id, deleted_at IS NOT NULL AS trashed FROM items WHERE id = ANY($1::uuid[]) ORDER BY id",
            [[fileId, transcriptId]],
          );
          return rows.map((row) => row.trashed);
        });
      expect(await trashed()).toEqual([true, true]);
      await sendOk(b.member, POST(`/api/items/${transcriptId}/restore`, {}));
      expect(await trashed()).toEqual([false, false]);
      await expectForeign404(b.member, [a.transcriptItemId], ([id]) => DELETE(`/api/transcripts/${id}`));
    }),
  "transcript detail": async () => {
    await expectForeignLikeRandom(b.member, [a.transcriptItemId], ([id]) => GET(`/api/transcripts/${id}`));
  },
  "transcript speakers": async () => {
    await expectForeignLikeRandom(b.member, [a.transcriptItemId], ([id]) => GET(`/api/transcripts/${id}/speakers`));
  },
  "transcript summaries": async () => {
    const seedEvent = async (tenant: TenantFixture): Promise<string> => {
      const eventId = await createItemAs(tenant, "events", { name: "Summary probe", date: "2026-10-16T08:00:00Z" });
      const transcriptId = await inTenantTransaction(tenant.tenantId, async (client) => {
        const transcripts = await moduleDatabase(client, "transcripts");
        // `status` is a system key only the transcription process may write.
        const item = await createItemWithClient(
          client,
          { databaseId: transcripts.id, properties: { name: "Summary probe", status: "done" } },
          { allowedSystemKeys: ["status"], systemOwnerProcess: TRANSCRIPTION_OWNER_PROCESS },
        );
        return item.id;
      });
      await sendOk(tenant.member, PUT(`/api/items/${transcriptId}/relations/event/${eventId}`, {}));
      return eventId;
    };
    const [own, foreign] = [await seedEvent(b), await seedEvent(a)];
    const path = (ids: readonly string[]) => `/api/transcript-summaries?eventIds=${ids.join(",")}`;
    expect(JSON.parse(await sendOk(a.member, GET(path([foreign]))))).toEqual({
      [foreign]: { count: 1, doneCount: 1 },
    });
    const answer = await expectForeignLikeRandom(b.member, [foreign], (ids) => GET(path([own, ...ids])));
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.text)).toEqual({
      [own]: { count: 1, doneCount: 1 },
      [foreign]: { count: 0, doneCount: 0 },
    });
    const tooMany = Array.from({ length: 101 }, () => randomUUID());
    for (const ids of [tooMany, [own, "not-a-uuid"]]) {
      const invalid = await send(b.member, GET(path(ids)));
      expect(invalid.status).toBe(400);
      expect(readString(invalid.text, "error", "code")).toBe("validation_failed");
    }
  },
  // B names A's transcript: `null` would delete A's state and `noted` on item 1 would add one. Both
  // answer like a random id and A's state rows stay as they are.
  "transcript action item state": async () => {
    const transcriptWithNotes = (tenant: TenantFixture): Promise<string> =>
      inTenantTransaction(tenant.tenantId, async (client) => {
        const transcripts = await moduleDatabase(client, "transcripts");
        const item = await createItemWithClient(client, { databaseId: transcripts.id, properties: { name: "Notes" } });
        // Notes only the transcription process writes.
        await writeComputed(client, transcripts.id, item.id, TRANSCRIPT_MEETING_NOTES_COMPUTED_KEY, {
          title: "Notes",
          summary: "",
          shortSummary: "",
          decisions: [],
          actionItems: [
            { text: "First", ownerSpeaker: null, due: null, startsAt: null },
            { text: "Second", ownerSpeaker: null, due: null, startsAt: null },
          ],
        });
        return item.id;
      });
    const [own, foreign] = [await transcriptWithNotes(b), await transcriptWithNotes(a)];
    const request = (id: string, actionItemId: number, state: "noted" | null): Request =>
      PUT(`/api/transcripts/${id}/action-items/${actionItemId}/state`, { state });
    const states = (tenant: TenantFixture, transcriptId: string) =>
      inTenantTransaction(tenant.tenantId, async (client) => {
        const { rows } = await client.query<{ action_item_id: number; state: string; updated_at: string }>(
          `SELECT action_item_id, state, updated_at::text AS updated_at FROM transcript_action_item_states
            WHERE transcript_item_id = $1 ORDER BY action_item_id`,
          [transcriptId],
        );
        return rows;
      });
    const followed = '{"actionItemId":0,"state":"noted"}';
    expect(await sendOk(a.member, request(foreign, 0, "noted"))).toBe(followed);
    expect(await sendOk(b.member, request(own, 0, "noted"))).toBe(followed);
    const before = await states(a, foreign);
    expect(before.map((row) => [row.action_item_id, row.state])).toEqual([[0, "noted"]]);
    for (const [actionItemId, state] of [
      [0, null],
      [1, "noted"],
    ] as const) {
      await expectForeign404(b.member, [foreign], ([id]) => request(id!, actionItemId, state));
    }
    expect(await states(a, foreign)).toEqual(before);
    expect(await states(b, foreign)).toEqual([]);
    expect((await states(b, own)).map((row) => [row.action_item_id, row.state])).toEqual([[0, "noted"]]);
  },
  // B names A's transcript: the add creates no task in either tenant and no state for A's
  // transcript.
  "transcript action item task create": async () => {
    const [own, foreign] = [await seedActionItemWorld(b), await seedActionItemWorld(a)];
    const request = (id: string | undefined): Request => POST(`/api/transcripts/${id}/action-items/0/task`, {});
    const [tasksOfA, tasksOfB] = [
      (await actionItemRows(a, foreign.transcriptId)).tasks,
      (await actionItemRows(b, own.transcriptId)).tasks,
    ];
    await expectForeign404(b.member, [foreign.transcriptId], ([id]) => request(id));
    expect(await actionItemRows(a, foreign.transcriptId)).toEqual({ states: [], tasks: tasksOfA });
    expect(await actionItemRows(b, foreign.transcriptId)).toEqual({ states: [], tasks: tasksOfB });
    expect(readString(await sendOk(b.member, request(own.transcriptId)), "taskId")).toMatch(UUID_PATTERN);
    expect(readString(await sendOk(a.member, request(foreign.transcriptId)), "taskId")).toMatch(UUID_PATTERN);
    expect((await actionItemRows(a, foreign.transcriptId)).states).toMatchObject([
      { action_item_id: 0, state: "added" },
    ]);
    expect((await actionItemRows(a, own.transcriptId)).states).toEqual([]);
  },
  "transcript action item task remove": async () => {
    const [own, foreign] = [await seedActionItemWorld(b), await seedActionItemWorld(a)];
    const path = (id: string | undefined): string => `/api/transcripts/${id}/action-items/0/task`;
    await sendOk(b.member, POST(path(own.transcriptId), {}));
    await sendOk(a.member, POST(path(foreign.transcriptId), {}));
    const before = await actionItemRows(a, foreign.transcriptId);
    expect(before.states).toMatchObject([{ action_item_id: 0, state: "added" }]);
    expect(before.tasks).toContain(before.states[0]?.task_item_id);
    await expectForeign404(b.member, [foreign.transcriptId], ([id]) => DELETE(path(id)));
    expect(await actionItemRows(a, foreign.transcriptId)).toEqual(before);
    expect(await sendOk(b.member, DELETE(path(own.transcriptId)))).toBe('{"actionItemId":0,"state":null}');
    expect((await actionItemRows(b, own.transcriptId)).states).toEqual([]);
  },
  "event transcript action items": async () => {
    const [own, foreign] = [await seedActionItemWorld(b), await seedActionItemWorld(a)];
    const proposalsOf = (eventId: string | undefined): Request => GET(`/api/events/${eventId}/transcript-action-items`);
    expect(await sendOk(a.member, proposalsOf(foreign.eventId))).toContain(foreign.transcriptId);
    const listed = await expectExcludesA(b.member, proposalsOf(own.eventId), [own.transcriptId]);
    expectNoneOf(listed.text, [foreign.eventId, foreign.transcriptId], "B's action item proposals");
    await expectForeign404(b.member, [foreign.eventId], ([id]) => proposalsOf(id));
  },
  // B names A's transcript with its own person, and its own transcript with A's person; A's speaker
  // stays unmapped.
  "transcript speaker assign": async () => {
    const [own, foreign] = [await seedSpeakerWorld(b), await seedSpeakerWorld(a)];
    const assign = (transcriptId: string | undefined, personId: string | undefined): Request =>
      PUT(`/api/transcripts/${transcriptId}/speakers/SPEAKER_00`, { personId });
    const speakersOf = (caller: Caller, transcriptId: string): Promise<string> =>
      sendOk(caller, GET(`/api/transcripts/${transcriptId}/speakers`));
    const before = await speakersOf(a.member, foreign.transcriptId);
    expect(before).toContain('"personId":null');

    await expectForeign404(b.member, [foreign.transcriptId], ([id]) => assign(id, own.personId));
    await expectForeign404(b.member, [foreign.personId], ([id]) => assign(own.transcriptId, id));
    expect(await speakersOf(a.member, foreign.transcriptId)).toBe(before);
    expect(await speakersOf(b.member, own.transcriptId)).toContain('"personId":null');
    expect(readString(await sendOk(b.member, assign(own.transcriptId, own.personId)), "personId")).toBe(own.personId);
    expect(readString(await sendOk(a.member, assign(foreign.transcriptId, foreign.personId)), "personId")).toBe(
      foreign.personId,
    );
    expect(await speakersOf(b.member, own.transcriptId)).not.toContain(foreign.personId);
  },
  "transcript speaker candidates": async () => {
    const [own, foreign] = [await seedSpeakerWorld(b), await seedSpeakerWorld(a)];
    const candidatesOf = (transcriptId: string | undefined): Request =>
      GET(`/api/transcripts/${transcriptId}/speaker-candidates`);
    expect(await sendOk(a.member, candidatesOf(foreign.transcriptId))).toContain(foreign.personId);
    const listed = await expectExcludesA(b.member, candidatesOf(own.transcriptId), [own.personId]);
    expectNoneOf(listed.text, [foreign.personId, foreign.transcriptId, foreign.eventId], "B's speaker candidates");
    await expectForeign404(b.member, [foreign.transcriptId], ([id]) => candidatesOf(id));
  },
  "event people": async () => {
    const seed = async (tenant: TenantFixture): Promise<{ eventId: string; personId: string }> => {
      const create = (moduleId: string, properties: Record<string, unknown>) =>
        createItemAs(tenant, moduleId, properties);
      const eventId = await create("events", { name: "Participants probe", date: "2026-10-16" });
      const personId = await create("people", { name: "Participant probe" });
      await sendOk(tenant.member, PUT(`/api/items/${eventId}/relations/people/${personId}`, {}));
      return { eventId, personId };
    };
    const [own, foreign] = [await seed(b), await seed(a)];
    const peopleOf = (eventId: string | undefined): Request => GET(`/api/events/${eventId}/people`);
    expect(await sendOk(a.member, peopleOf(foreign.eventId))).toContain(foreign.personId);
    const listed = await expectExcludesA(b.member, peopleOf(own.eventId), [own.personId]);
    expectNoneOf(listed.text, [foreign.eventId, foreign.personId], "B's participant list");
    await expectForeign404(b.member, [foreign.eventId], ([id]) => peopleOf(id));
  },
  // B replaces the people of A's Event, names A's person and names A's mailbox; each answers like a
  // random id. B then invites through its own Event, so the refusals are not what every request
  // gets; that invitation queues one job in B and creates B's organizer edge.
  "event people replace": async () => {
    await linkOwnPerson(b);
    const seed = async (tenant: TenantFixture): Promise<{ eventId: string; personId: string; keptId: string }> => {
      const create = (moduleId: string, properties: Record<string, unknown>) =>
        createItemAs(tenant, moduleId, properties);
      const eventId = await create("events", { name: "Replace probe", date: "2026-11-02" });
      const personId = await create("people", { name: "Replace probe person", emails: "replace-probe@example.com" });
      const keptId = await create("people", { name: "Replace probe kept person" });
      await sendOk(tenant.member, PUT(`/api/items/${eventId}/relations/people/${keptId}`, {}));
      return { eventId, personId, keptId };
    };
    const [own, foreign] = [await seed(b), await seed(a)];
    const replace = (
      eventId: string | undefined,
      people: Array<string | undefined>,
      sendInvites: boolean,
      mailboxId?: string,
    ): Request =>
      PUT(`/api/events/${eventId}/people`, {
        people: people.map((personId) => ({ personId })),
        sendInvites,
        mailboxId,
      });
    const peopleOf = (caller: Caller, eventId: string): Promise<string> =>
      sendOk(caller, GET(`/api/events/${eventId}/people`));

    await leavesAUnchanged(async () => {
      await expectForeign404(b.member, [foreign.eventId], ([id]) => replace(id, [own.personId], false));
      const person = await expectForeignLikeRandom(b.member, [foreign.personId], ([id]) =>
        replace(own.eventId, [own.keptId, id], false),
      );
      expect(person.status).toBe(400);
      const mailbox = await expectForeignLikeRandom(b.member, [a.mailboxItemId], ([id]) =>
        replace(own.eventId, [own.keptId, own.personId], true, id),
      );
      expect(mailbox.status).toBe(400);
      // None of the refused requests changed B's Event either.
      expect(await peopleOf(b.member, own.eventId)).not.toContain(own.personId);
    });
    const replaced = await sendOk(b.member, replace(own.eventId, [own.keptId, own.personId], true, b.mailboxItemId));
    expect(replaced).toContain(own.personId);
    expect(readNumber(replaced, "invited")).toBe(1);
    expectNoneOf(replaced, [foreign.eventId, foreign.personId, foreign.keptId], "B's participant list");
    expectText(await peopleOf(a.member, foreign.eventId), [foreign.keptId], [foreign.personId]);
  },
  // B invites through A's Event, A's person and A's mailbox; each answers like a random id. B then
  // invites its own person, which queues one job in B.
  "event person invite": async () => {
    await linkOwnPerson(b);
    const seed = async (tenant: TenantFixture): Promise<{ eventId: string; personId: string }> => {
      const create = (moduleId: string, properties: Record<string, unknown>) =>
        createItemAs(tenant, moduleId, properties);
      const eventId = await create("events", { name: "Invite probe", date: "2026-11-02" });
      const personId = await create("people", { name: "Invite probe person", emails: "invite-probe@example.com" });
      await sendOk(tenant.member, PUT(`/api/items/${eventId}/relations/people/${personId}`, {}));
      return { eventId, personId };
    };
    const [own, foreign] = [await seed(b), await seed(a)];
    const invite = (
      eventId: string | undefined,
      personId: string | undefined,
      mailboxId: string | undefined,
    ): Request => POST(`/api/events/${eventId}/people/${personId}/invite`, { mailboxId });
    const peopleOf = (caller: Caller, eventId: string): Promise<string> =>
      sendOk(caller, GET(`/api/events/${eventId}/people`));
    const stateOfA = await peopleOf(a.member, foreign.eventId);

    await leavesAUnchanged(async () => {
      await expectForeign404(b.member, [foreign.eventId], ([id]) => invite(id, own.personId, b.mailboxItemId));
      await expectForeign404(b.member, [foreign.personId], ([id]) => invite(own.eventId, id, b.mailboxItemId));
      const mailbox = await expectForeignLikeRandom(b.member, [a.mailboxItemId], ([id]) =>
        invite(own.eventId, own.personId, id),
      );
      expect(mailbox.status).toBe(400);
    });
    expect(await peopleOf(a.member, foreign.eventId)).toBe(stateOfA);
    expect(stateOfA).toContain(foreign.personId);
    const invited = await sendOk(b.member, invite(own.eventId, own.personId, b.mailboxItemId));
    expectText(invited, [own.personId, '"status":"pending"'], []);
    expectNoneOf(invited, [foreign.eventId, foreign.personId], "B's participant list");
    expect(await peopleOf(a.member, foreign.eventId)).toBe(stateOfA);
  },
  "event tasks": async () => {
    const [own, foreign] = [await taskAndEvent(b), await taskAndEvent(a)];
    await sendOk(b.member, PUT(hostEventPath(own.taskId, own.eventId)));
    await sendOk(a.member, PUT(hostEventPath(foreign.taskId, foreign.eventId)));
    const tasksOf = (eventId: string | undefined): Request => GET(`/api/events/${eventId}/tasks`);
    expect(await sendOk(a.member, tasksOf(foreign.eventId))).toContain(foreign.taskId);
    const listed = await expectExcludesA(b.member, tasksOf(own.eventId), [own.taskId]);
    expectNoneOf(listed.text, [foreign.eventId, foreign.taskId], "B's event tasks");
    // The Event's day is fixed, so the state is open or missed depending on when the test runs;
    // both count as open.
    expect(JSON.parse(listed.text)).toMatchObject({
      eventId: own.eventId,
      tasks: [{ taskId: own.taskId }],
      counts: { open: 1, total: 1 },
    });
    await expectForeign404(b.member, [foreign.eventId], ([id]) => tasksOf(id));
    const invalid = await send(b.member, tasksOf("not-a-uuid"));
    expect(invalid.status).toBe(400);
    expect(readString(invalid.text, "error", "code")).toBe("validation_failed");
  },
  "library automation retry": withBooksOn(async () => {
    const seed = async (tenant: TenantFixture): Promise<{ itemId: string; blobId: string }> => {
      const created = await sendOk(
        tenant.member,
        POST(`/api/databases/${await databaseIdFor(tenant.tenantId, "books")}/items`, {
          properties: { name: "Retry probe" },
        }),
      );
      const itemId = readString(created, "id");
      const version = readString(created, "version");
      const upload = await sendOk(tenant.member, {
        method: "POST",
        path: "/api/blobs",
        body: pngBytesOf(`retry probe cover ${randomUUID()}`),
        headers: { "Content-Type": "image/png" },
      });
      const blobId = readString(upload, "blobId");
      await sendOk(
        tenant.member,
        PATCH(`/api/items/${itemId}`, {
          properties: { coverOverride: { blobId }, coverSource: "userPhoto" },
          ifVersion: version,
        }),
      );
      return { itemId, blobId };
    };
    const stateOf = async (tenant: TenantFixture, itemId: string): Promise<{ cover: unknown; status: string }> => {
      const item = await sendOk(tenant.member, GET(`/api/items/${itemId}`));
      const rows = await inTenantTransaction(
        tenant.tenantId,
        async (client) =>
          (await client.query<{ status: string }>("SELECT status FROM item_automation WHERE item_id = $1", [itemId]))
            .rows,
      );
      return {
        cover: z.object({ properties: z.record(z.string(), z.unknown()) }).parse(JSON.parse(item)).properties
          .coverOverride,
        status: rows[0]?.status ?? "none",
      };
    };
    const [own, foreign] = [await seed(b), await seed(a)];
    const retry = (id: string): Request => POST(`/api/items/${id}/automation/retry`, {});
    expect(await stateOf(b, own.itemId)).toMatchObject({ cover: { blobId: own.blobId } });
    const accepted = await send(b.member, retry(own.itemId));
    expect(accepted.status).toBe(202);
    expect(await stateOf(b, own.itemId)).toEqual({ cover: null, status: "pending" });
    const before = await stateOf(a, foreign.itemId);
    expect(before.cover).toEqual({ blobId: foreign.blobId });
    await expectForeign404(b.member, [foreign.itemId], ([id]) => retry(id!));
    expect(await stateOf(a, foreign.itemId)).toEqual(before);
  }),
  // The metadata job is the only writer of the stored candidate set.
  "library cover candidates list": withBooksOn(async () => {
    const [own, foreign] = [await seedCoverCandidateItem(b), await seedCoverCandidateItem(a)];
    await runCoverCandidateJobs();
    const listOf = (id: string): Request => GET(`/api/items/${id}/cover-candidates`);
    const listed = await expectExcludesA(b.member, listOf(own.itemId), [own.imageUrl]);
    expectNoneOf(listed.text, [foreign.itemId, foreign.imageUrl], "B's cover candidates");
    expect(await send(a.member, listOf(foreign.itemId))).toMatchObject({ status: 200 });
    await expectForeign404(b.member, [foreign.itemId], ([id]) => listOf(id!));
    const invalid = await send(b.member, listOf("not-a-uuid"));
    expect(invalid.status).toBe(400);
    expect(readString(invalid.text, "error", "code")).toBe("validation_failed");
  }),
  "library cover candidates refresh": withBooksOn(async () => {
    const [own, foreign] = [await seedCoverCandidateItem(b), await seedCoverCandidateItem(a)];
    await runCoverCandidateJobs();
    const refresh = (id: string): Request => POST(`/api/items/${id}/cover-candidates/refresh`, {});
    const before = await coverCandidateState(a, foreign.itemId);
    expect(before).toEqual({ status: "done", imageUrls: [foreign.imageUrl] });
    expect((await send(b.member, refresh(own.itemId))).status).toBe(202);
    expect(await coverCandidateState(b, own.itemId)).toEqual({ status: "pending", imageUrls: [own.imageUrl] });
    await expectForeign404(b.member, [foreign.itemId], ([id]) => refresh(id!));
    expect(await coverCandidateState(a, foreign.itemId)).toEqual(before);
    const invalid = await send(b.member, refresh("not-a-uuid"));
    expect(invalid.status).toBe(400);
    expect(readString(invalid.text, "error", "code")).toBe("validation_failed");
  }),
  "library cover candidate select": withBooksOn(async () => {
    const [own, foreign] = [await seedCoverCandidateItem(b), await seedCoverCandidateItem(a)];
    await runCoverCandidateJobs();
    const selectOf = (id: string, index = 0): Request => POST(`/api/items/${id}/cover-candidates/${index}/select`, {});
    const coverOf = async (tenant: TenantFixture, itemId: string): Promise<unknown> => {
      const item = await sendOk(tenant.member, GET(`/api/items/${itemId}`));
      return z.object({ properties: z.record(z.string(), z.unknown()) }).parse(JSON.parse(item)).properties
        .coverOverride;
    };
    // The candidate host resolves to a private address, so a request that reaches the download is
    // refused with a 400 on `index`: the route is mounted and checked the address, and no image is
    // fetched.
    const dns = stubDnsLookup({ "covers.example.test": ["10.0.0.1"] });
    try {
      const refused = await send(b.member, selectOf(own.itemId));
      expect(refused.status).toBe(400);
      expect(readString(refused.text, "error", "code")).toBe("validation_failed");
      expect(dns.calls).toHaveLength(1);
      // A position with no candidate is a 404 before any download.
      expect((await send(b.member, selectOf(own.itemId, 2))).status).toBe(404);
      await expectForeign404(b.member, [foreign.itemId], ([id]) => selectOf(id!));
      expect(dns.calls).toHaveLength(1);
      const invalid = await send(b.member, selectOf("not-a-uuid"));
      expect(invalid.status).toBe(400);
      expect(readString(invalid.text, "error", "code")).toBe("validation_failed");
    } finally {
      dns.restore();
    }
    expect(await coverOf(a, foreign.itemId)).toBeUndefined();
    expect(await coverOf(b, own.itemId)).toBeUndefined();
  }),
  "inbox types": async () => {
    await expectExcludesA(b.member, GET("/api/inbox-types"));
  },
  "inbox cards": async () => {
    const seedStack = async (tenant: TenantFixture) => ({
      cardId: await seedProposalCard(tenant),
      approvalId: await seedPendingApproval(tenant, "inbox cards isolation"),
    });
    const [own, foreign] = [await seedStack(b), await seedStack(a)];
    const request: Request = GET("/api/inbox/cards");

    const asOwner = await sendOk(a.member, request);
    expect(Object.values(foreign).filter((id) => !asOwner.includes(id))).toEqual([]);
    expectNoneOf(asOwner, Object.values(own), "A's inbox cards");
    const answer = await expectExcludesA(b.member, request, Object.values(own));
    expectNoneOf(answer.text, Object.values(foreign), "B's inbox cards");
    const body: unknown = JSON.parse(answer.text);
    const listed = isRecord(body) && Array.isArray(body.cards) ? body.cards : [];
    expect(listed.map((card): unknown => (isRecord(card) ? card.cardId : undefined)).sort()).toEqual(
      [own.approvalId, own.cardId].sort(),
    );
  },
  // B's change of A's item, and of its own item with A's type, each answer like a random id and
  // leave no edge. B's own change then succeeds.
  "change inbox item type": async () => {
    const seed = (tenant: TenantFixture) =>
      inTenantTransaction(tenant.tenantId, async (client) => ({
        typeId: await createInboxType(client, "Isolation type"),
        itemId: await createInboxItem(client, "Isolation inbox item"),
      }));
    const edgeCount = (tenant: TenantFixture, itemId: string, typeId: string) =>
      inTenantTransaction(tenant.tenantId, async (client) => {
        const { rows } = await client.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM item_relations WHERE (item_a = $1 AND item_b = $2) OR (item_a = $2 AND item_b = $1)",
          [itemId, typeId],
        );
        return rows[0]?.n;
      });
    const [own, foreign] = [await seed(b), await seed(a)];

    await leavesAUnchanged(async () => {
      await expectForeign404(b.member, [foreign.itemId], ([id]) =>
        PUT(`/api/inbox/items/${id}/type`, { typeId: own.typeId }),
      );
      const unknownType = await expectForeignLikeRandom(b.member, [foreign.typeId], ([id]) =>
        PUT(`/api/inbox/items/${own.itemId}/type`, { typeId: id }),
      );
      expect(unknownType.status).toBe(400);
    });
    expect(await edgeCount(a, foreign.itemId, own.typeId)).toBe(0);
    expect(await edgeCount(a, foreign.itemId, foreign.typeId)).toBe(0);
    expect(await edgeCount(b, own.itemId, foreign.typeId)).toBe(0);

    const changed = await send(b.member, PUT(`/api/inbox/items/${own.itemId}/type`, { typeId: own.typeId }));
    expect(changed.status).toBe(200);
    expect(await edgeCount(b, own.itemId, own.typeId)).toBe(1);
  },
  // B's edit of A's item, and B's edit naming A's type or A's blob, change nothing in A; B's own
  // edit applies.
  "edit inbox item": async () => {
    const seed = (tenant: TenantFixture) =>
      inTenantTransaction(tenant.tenantId, async (client) => ({
        typeId: await createInboxType(client, "Isolation edit type"),
        itemId: await createInboxItem(client, "Isolation edit item"),
      }));
    const textOf = (tenant: TenantFixture, itemId: string) =>
      inTenantTransaction(tenant.tenantId, async (client) => {
        const { rows } = await client.query<{ text: string | null }>(
          "SELECT properties->>'text' AS text FROM items WHERE id = $1",
          [itemId],
        );
        return rows[0]?.text;
      });
    const [own, foreign] = [await seed(b), await seed(a)];

    await leavesAUnchanged(async () => {
      await expectForeign404(b.member, [foreign.itemId], ([id]) =>
        PATCH(`/api/inbox/items/${id}`, { text: "Edited by B" }),
      );
      const foreignType = await expectForeignLikeRandom(b.member, [foreign.typeId], ([id]) =>
        PATCH(`/api/inbox/items/${own.itemId}`, { typeId: id }),
      );
      expect(foreignType.status).toBe(400);
      const foreignBlob = await expectForeignLikeRandom(b.member, [a.blobId], ([blobId]) =>
        PATCH(`/api/inbox/items/${own.itemId}`, { addAttachments: [{ blobId, source: "files" }] }),
      );
      expect(foreignBlob.status).toBe(400);
    });
    expect(await textOf(a, foreign.itemId)).toBe("Isolation edit item");
    expect(await textOf(b, own.itemId)).toBe("Isolation edit item");

    const edited = await send(b.member, PATCH(`/api/inbox/items/${own.itemId}`, { text: "Edited by B" }));
    expect(edited.status, edited.text).toBe(200);
    expect(await textOf(b, own.itemId)).toBe("Edited by B");
  },
  // B's delete of A's item trashes nothing in A; B's own delete trashes B's item.
  "delete inbox item": async () => {
    const seed = (tenant: TenantFixture) =>
      inTenantTransaction(tenant.tenantId, (client) => createInboxItem(client, "Isolation delete item"));
    const trashed = (tenant: TenantFixture, itemId: string) =>
      inTenantTransaction(tenant.tenantId, async (client) => {
        const { rows } = await client.query<{ trashed: boolean }>(
          "SELECT deleted_at IS NOT NULL AS trashed FROM items WHERE id = $1",
          [itemId],
        );
        return rows[0]?.trashed;
      });
    const [own, foreign] = [await seed(b), await seed(a)];

    await leavesAUnchanged(async () => {
      await expectForeign404(b.member, [foreign], ([id]) => DELETE(`/api/inbox/items/${id}`));
    });
    expect(await trashed(a, foreign)).toBe(false);

    const deleted = await send(b.member, DELETE(`/api/inbox/items/${own}`));
    expect(deleted.status, deleted.text).toBe(204);
    expect(await trashed(b, own)).toBe(true);
  },
  // B's capture with A's type writes no item in either tenant; B's capture with its own type
  // succeeds.
  "capture inbox item": async () => {
    const marker = "Isolation capture route probe";
    const seedType = (tenant: TenantFixture) =>
      inTenantTransaction(tenant.tenantId, (client) => createInboxType(client, "Isolation capture type"));
    const captured = (tenant: TenantFixture, text = marker) =>
      inTenantTransaction(tenant.tenantId, async (client) => {
        const { rows } = await client.query<{ id: string; type_edges: number }>(
          `SELECT i.id, (SELECT count(*)::int FROM item_relations r WHERE r.item_a = i.id OR r.item_b = i.id) AS type_edges
             FROM items i JOIN databases d ON d.id = i.database_id
            WHERE d.owner_module_id = 'inbox' AND i.properties->>'text' = $1`,
          [text],
        );
        return rows;
      });
    const attachmentBlobIds = (tenant: TenantFixture, text: string) =>
      inTenantTransaction(tenant.tenantId, async (client) => {
        const { rows } = await client.query<{ blob_id: string }>(
          `SELECT a.blob_id FROM inbox_attachments a JOIN items i ON i.id = a.inbox_item_id
            WHERE i.properties->>'text' = $1 ORDER BY a.position`,
          [text],
        );
        return rows.map((row) => row.blob_id);
      });
    const [ownType, foreignType] = [await seedType(b), await seedType(a)];
    const body = (typeId: string) => ({
      text: marker,
      date: "2026-08-28",
      time: "09:00",
      captureChannel: "typed",
      typeId,
    });

    await leavesAUnchanged(async () => {
      const answer = await expectForeignLikeRandom(b.member, [foreignType], ([typeId]) =>
        POST("/api/inbox/items", body(typeId ?? "")),
      );
      expect(answer.status).toBe(400);
    });
    expect(await captured(a)).toEqual([]);
    expect(await captured(b)).toEqual([]);

    const own = await send(b.member, POST("/api/inbox/items", body(ownType)));
    expect(own.status, own.text).toBe(201);
    const [item, ...rest] = await captured(b);
    expect(rest).toEqual([]);
    expect(own.text).toContain(item?.id);
    // The `type` edge and the `journalDay` edge of the item.
    expect(item?.type_edges).toBe(2);
    expect(await captured(a)).toEqual([]);

    // B naming A's blob creates no item and no attachment in either tenant; B's own blob then
    // attaches.
    const attachmentText = "Isolation capture attachment probe";
    const withAttachment = (blobId: string) => ({
      text: attachmentText,
      date: "2026-08-28",
      time: "09:00",
      captureChannel: "typed",
      attachments: [{ blobId, source: "files" }],
    });
    await leavesAUnchanged(async () => {
      const answer = await expectForeignLikeRandom(b.member, [a.blobId], ([blobId]) =>
        POST("/api/inbox/items", withAttachment(blobId ?? "")),
      );
      expect(answer.status).toBe(400);
      expect(JSON.parse(answer.text)).toMatchObject({
        error: { code: "validation_failed", details: { field: "attachments" } },
      });
    });
    expect(await captured(a, attachmentText)).toEqual([]);
    expect(await captured(b, attachmentText)).toEqual([]);
    const ownBlob = readString(
      await sendOk(b.member, {
        method: "POST",
        path: "/api/blobs",
        body: pngBytesOf(`capture attachment ${randomUUID()}`),
        headers: { "Content-Type": "image/png" },
      }),
      "blobId",
    );
    const attached = await send(b.member, POST("/api/inbox/items", withAttachment(ownBlob)));
    expect(attached.status, attached.text).toBe(201);
    expect(await attachmentBlobIds(b, attachmentText)).toEqual([ownBlob]);
    expect(await captured(a, attachmentText)).toEqual([]);
    expect(await attachmentBlobIds(a, attachmentText)).toEqual([]);
  },
  // Counts are compared as deltas on top of whatever earlier cases left; each rises by its own
  // tenant's rows only.
  "inbox cards count": async () => {
    const request: Request = GET("/api/inbox/cards/count");
    const totalOf = async (tenant: TenantFixture): Promise<number> =>
      z.object({ total: z.number().int() }).parse(JSON.parse(await sendOk(tenant.member, request))).total;
    const seed = async (tenant: TenantFixture, cardCount: number) => {
      for (let n = 0; n < cardCount; n += 1) await seedProposalCard(tenant);
      await seedPendingApproval(tenant, "inbox cards count isolation");
    };
    const [aBefore, bBefore] = [await totalOf(a), await totalOf(b)];

    await seed(a, 3);
    await seed(b, 1);

    expect(await totalOf(a)).toBe(aBefore + 4);
    expect(await totalOf(b)).toBe(bBefore + 2);
  },
  // Counts are compared as deltas on top of whatever earlier cases left.
  "badge counts": async () => {
    const request: Request = GET("/api/badge-counts");
    const countsOf = async (tenant: TenantFixture) =>
      z
        .object({
          pendingApprovals: z.number().int(),
          pendingInvites: z.number().int(),
          openInboxItems: z.number().int(),
        })
        .parse(JSON.parse(await sendOk(tenant.member, request)));
    const seedApprovals = async (tenant: TenantFixture, count: number) => {
      for (let n = 0; n < count; n += 1) await seedPendingApproval(tenant, "badge counts isolation");
    };
    const seedInvitations = async (tenant: TenantFixture, count: number) => {
      for (let n = 0; n < count; n += 1) {
        await seedInvitation(tenant, `Badge count probe ${n}`, `badge-count-probe-${n}-${randomUUID()}@example.test`);
      }
    };
    const [aBefore, bBefore] = [await countsOf(a), await countsOf(b)];

    await seedApprovals(a, 3);
    await seedApprovals(b, 1);
    await seedInvitations(a, 2);
    await seedInvitations(b, 1);
    await seedProposalCard(a);
    await seedProposalCard(a);
    await seedProposalCard(b);

    expect(await countsOf(a)).toEqual({
      pendingApprovals: aBefore.pendingApprovals + 3,
      pendingInvites: aBefore.pendingInvites + 2,
      openInboxItems: aBefore.openInboxItems + 2,
    });
    expect(await countsOf(b)).toEqual({
      pendingApprovals: bBefore.pendingApprovals + 1,
      pendingInvites: bBefore.pendingInvites + 1,
      openInboxItems: bBefore.openInboxItems + 1,
    });
  },
  "sync changes since a cursor": async () => {
    const answerOf = async (tenant: TenantFixture, since?: string) =>
      z
        .object({
          cursor: z.string(),
          reset: z.boolean(),
          changes: z.array(z.object({ scope: z.string(), itemId: z.string().optional() })),
        })
        .parse(
          JSON.parse(
            await sendOk(tenant.member, GET(`/api/sync/changes${since === undefined ? "" : `?since=${since}`}`)),
          ),
        );
    const since = (await answerOf(a)).cursor;
    // Raw insert: the realtime publisher that logs a change is not wired into this server.
    await inTenantTransaction(a.tenantId, (client) =>
      client.query(`INSERT INTO sync_changes (message) VALUES ($1::jsonb)`, [
        JSON.stringify({ type: "invalidation", scope: "item", databaseId: a.databaseId, itemId: a.itemId }),
      ]),
    );

    expect((await answerOf(a, since)).changes).toContainEqual({ scope: "item", itemId: a.itemId });
    const ofB = await answerOf(b, since);
    expect(ofB.reset).toBe(false);
    expectNoneOf(JSON.stringify(ofB), [a.itemId, a.databaseId], "sync changes");
  },
  "sync connect of every tenant": async () => {
    // A's tenant named in `since` by B is no tenant of B's: B's answer is B's alone.
    const answer = await sendOk(b.member, GET(`/api/sync/connect?since=${a.tenantId}:1`));
    expectNoneOf(answer, a.tenantRowIds, "B's connect");
    expect(answer).not.toContain(a.tenantId);
    expect(await sendOk(a.member, GET("/api/sync/connect"))).toContain(a.databaseId);
  },
  "batch of reads": async () => {
    const entries = async (caller: Member, tenant: string) =>
      sendOk(
        caller,
        POST("/api/batch-read", {
          entries: [{ tenant, method: "POST", path: `/api/databases/${a.databaseId}/query`, body: {} }],
        }),
      );
    const unknown = randomUUID();
    for (const tenant of ["personal", a.tenantId]) {
      expect(await entries(b.member, tenant)).toContain('"status":404');
    }
    expect(await entries(b.member, a.tenantId)).toEqual(await entries(b.member, unknown));
    expect(await entries(a.member, "personal")).toContain(a.itemId);
  },
  "calendar timeline": async () => {
    const seedDay = (tenant: TenantFixture) =>
      inTenantTransaction(tenant.tenantId, async (client) => {
        const ids: string[] = [];
        for (const moduleId of ["events", "tasks"]) {
          const database = await moduleDatabase(client, moduleId);
          const item = await createItemWithClient(client, {
            databaseId: database.id,
            properties: { name: "Timeline", date: "2026-10-16" },
          });
          ids.push(item.id);
        }
        return ids;
      });
    const foreign = await seedDay(a);
    const own = await seedDay(b);
    const path = "/api/calendar/timeline?from=2026-10-16&to=2026-10-16";
    for (const shape of ["", "&shape=compact"]) {
      const answer = await expectExcludesA(b.member, GET(`${path}${shape}`), own);
      expectNoneOf(answer.text, foreign, `B's calendar timeline${shape}`);
    }
    const asA = await sendOk(a.member, GET(path));
    expect(foreign.filter((id) => !asA.includes(id))).toEqual([]);
    expectNoneOf(asA, own, "A's calendar timeline");
    const invalid = await send(b.member, GET("/api/calendar/timeline?from=2026-10-17&to=2026-10-16"));
    expect(invalid.status).toBe(400);
    expect(readString(invalid.text, "error", "code")).toBe("validation_failed");
  },
  "calendar agenda": async () => {
    const day = "2026-10-21";
    const seedDay = (tenant: TenantFixture) =>
      inTenantTransaction(tenant.tenantId, async (client) => {
        const ids: string[] = [];
        for (const moduleId of ["events", "tasks"]) {
          const database = await moduleDatabase(client, moduleId);
          const item = await createItemWithClient(client, {
            databaseId: database.id,
            properties: { name: "Agenda", date: day },
          });
          ids.push(item.id);
        }
        return ids;
      });
    const foreign = await seedDay(a);
    const own = await seedDay(b);
    for (const direction of ["forward", "backward"]) {
      const path = `/api/calendar/agenda?from=${day}&direction=${direction}&limit=200`;
      const answer = await expectExcludesA(b.member, GET(path), own);
      expectNoneOf(answer.text, foreign, `B's calendar agenda ${direction}`);
      const asA = await sendOk(a.member, GET(path));
      expect(foreign.filter((id) => !asA.includes(id))).toEqual([]);
      expectNoneOf(asA, own, `A's calendar agenda ${direction}`);
    }
    // A cursor that names A's Event on that day answers B like a cursor that names no item.
    const continued = await expectForeignLikeRandom(b.member, foreign, ([eventId]) =>
      GET(
        `/api/calendar/agenda?from=${day}&direction=forward&cursor=${Buffer.from(`${day}|${eventId}`).toString("base64url")}`,
      ),
    );
    expect(continued.status).toBe(200);
    const invalid = await send(b.member, GET(`/api/calendar/agenda?from=${day}&direction=sideways`));
    expect(invalid.status).toBe(400);
    expect(readString(invalid.text, "error", "code")).toBe("validation_failed");
  },
  // Both tenants keep their seeded plans, so a night that follows a plan is not mistaken for an
  // empty answer.
  "sleep nights": async () => {
    const seedNight = (tenant: TenantFixture, bedTime: string) =>
      inTenantTransaction(tenant.tenantId, async (client) => {
        const database = await moduleDatabase(client, "sleepNights");
        await createItemWithClient(client, {
          databaseId: database.id,
          properties: { night: "2026-10-15", bedTime },
        });
      });
    const foreignBedTime = "21:17";
    const ownBedTime = "21:19";
    await seedNight(a, foreignBedTime);
    await seedNight(b, ownBedTime);
    const request: Request = GET("/api/sleep/nights?from=2026-10-15&to=2026-10-16");
    const asB = await expectExcludesA(b.member, request);
    expectText(asB.text, [`"bedTime":"${ownBedTime}"`], [foreignBedTime]);
    const asA = await sendOk(a.member, request);
    expectText(asA, [`"bedTime":"${foreignBedTime}"`], [ownBedTime]);
    const invalid = await send(b.member, GET("/api/sleep/nights?from=2026-10-17&to=2026-10-16"));
    expect(invalid.status).toBe(400);
    expect(readString(invalid.text, "error", "code")).toBe("validation_failed");
  },
  // B lists only its own collections and counts only its own cards; A's counts move by A's cards, so
  // B's answers are isolation and not an empty fixture. The cards are rejected at the end, so the
  // "inbox cards" case never counts them.
  "overview summary": async () => {
    const overviewBody = z.object({
      inboxPending: z.number(),
      collections: z.array(z.object({ databaseId: z.string() })),
    });
    const request: Request = GET("/api/overview");
    const read = async (caller: Caller) => overviewBody.parse(JSON.parse(await sendOk(caller, request)));
    const databaseIdsOf = (body: z.infer<typeof overviewBody>) =>
      body.collections.map((collection) => collection.databaseId);
    const [tasksOfA, tasksOfB] = [await databaseIdFor(a.tenantId, "tasks"), await databaseIdFor(b.tenantId, "tasks")];
    const beforeOfA = await read(a.member);
    expect(databaseIdsOf(beforeOfA)).toContain(tasksOfA);
    const beforeOfB = overviewBody.parse(
      JSON.parse((await expectExcludesA(b.member, request, [tasksOfB], databaseIdsOf(beforeOfA))).text),
    );
    expectNoneOf(JSON.stringify(beforeOfA), databaseIdsOf(beforeOfB), "A's overview");

    const foreignCards = [await seedProposalCard(a), await seedProposalCard(a)];
    const ownCard = await seedProposalCard(b);
    const afterOfB = overviewBody.parse(
      JSON.parse((await expectExcludesA(b.member, request, [tasksOfB], databaseIdsOf(beforeOfA))).text),
    );
    expect(afterOfB.inboxPending).toBe(beforeOfB.inboxPending + 1);
    expect((await read(a.member)).inboxPending).toBe(beforeOfA.inboxPending + foreignCards.length);

    for (const cardId of foreignCards) await rejectProposalCard(a, cardId);
    await rejectProposalCard(b, ownCard);
  },
  // Each tenant finds its own Task and never the other's, so an empty answer cannot pass for
  // isolation. A refused input answers 400 without repeating the query.
  "global search": async () => {
    const word = freshSearchWord();
    const foreignTaskId = await seedSearchTask(a, `${word} of A`);
    const ownTaskId = await seedSearchTask(b, `${word} of B`);
    const request: Request = GET(`/api/search?q=${word}&scope=task`);
    const asB = await expectExcludesA(b.member, request, [ownTaskId]);
    expectNoneOf(asB.text, [foreignTaskId], "B's search");
    const asA = await sendOk(a.member, request);
    expectText(asA, [foreignTaskId], [ownTaskId]);
    const invalid = await send(b.member, GET(`/api/search?q=${word}&scope=task,event&cursor=x`));
    expect(invalid.status).toBe(400);
    expect(readString(invalid.text, "error", "code")).toBe("validation_failed");
    expect(invalid.text).not.toContain(word);
  },
  // An Idempotency-Key is a reservation of one tenant, so the key B used does not find A's copy.
  "calendar item duplicate": async () => {
    const seed = async (
      tenant: TenantFixture,
    ): Promise<{ eventId: string; personId: string; eventsDatabaseId: string }> => {
      const create = (moduleId: string, properties: Record<string, unknown>) =>
        createItemAs(tenant, moduleId, properties);
      const eventId = await create("events", { name: "Duplicate probe", date: "2026-11-02" });
      const personId = await create("people", { name: "Duplicate probe person" });
      await sendOk(tenant.member, PUT(`/api/items/${eventId}/relations/people/${personId}`, {}));
      return { eventId, personId, eventsDatabaseId: await databaseIdFor(tenant.tenantId, "events") };
    };
    const [own, foreign] = [await seed(b), await seed(a)];
    const duplicateOf = (eventId: string | undefined): Request => ({
      method: "POST",
      path: `/api/calendar/items/${eventId}/duplicate`,
      body: { date: "2026-11-03" },
      headers: { "Idempotency-Key": "isolation-duplicate" },
    });
    const eventsOf = (caller: Caller, databaseId: string): Promise<string> =>
      sendOk(caller, POST(`/api/databases/${databaseId}/query`, {}));
    const peopleOf = (caller: Caller, eventId: string): Promise<string> =>
      sendOk(caller, GET(`/api/items/${eventId}/relations?propertyKey=people`));
    const [eventsOfA, eventsOfB] = [
      await eventsOf(a.member, foreign.eventsDatabaseId),
      await eventsOf(b.member, own.eventsDatabaseId),
    ];

    await expectForeign404(b.member, [foreign.eventId], ([id]) => duplicateOf(id));
    expect(await eventsOf(a.member, foreign.eventsDatabaseId)).toBe(eventsOfA);
    expect(await eventsOf(b.member, own.eventsDatabaseId)).toBe(eventsOfB);

    const copy = await sendOk(b.member, duplicateOf(own.eventId));
    const copyId = readString(copy, "id");
    expect(copyId).not.toBe(own.eventId);
    expectNoneOf(copy, [foreign.eventId, foreign.personId], "B's copy");
    expect(await peopleOf(b.member, copyId)).toContain(own.personId);
    expectNoneOf(await eventsOf(b.member, own.eventsDatabaseId), [foreign.eventId, foreign.personId], "B's Events");
    const copyOfA = readString(await sendOk(a.member, duplicateOf(foreign.eventId)), "id");
    expect(copyOfA).not.toBe(copyId);
    expect(await peopleOf(a.member, copyOfA)).toContain(foreign.personId);
    expect(await peopleOf(b.member, copyId)).not.toContain(foreign.personId);
  },
  // A's invitation stays pending with no Event made in either tenant; B's answer to its own makes
  // B's Event only.
  "calendar invitation respond": async () => {
    const seed = async (tenant: TenantFixture, title: string) => ({
      id: await seedInvitation(tenant, title, `${title}@example.test`),
      invitationsDatabaseId: await databaseIdFor(tenant.tenantId, "invitations"),
    });
    const [own, foreign] = [await seed(b, "Isolation probe of B"), await seed(a, "Isolation probe of A")];
    const respondTo = (id: string | undefined): Request =>
      POST(`/api/calendar/invitations/${id}/respond`, { response: "accepted" });
    const rowsOf = (caller: Caller, databaseId: string): Promise<string> =>
      sendOk(caller, POST(`/api/databases/${databaseId}/query`, {}));
    const [eventsDatabaseOfA, eventsDatabaseOfB] = [
      await databaseIdFor(a.tenantId, "events"),
      await databaseIdFor(b.tenantId, "events"),
    ];
    const [eventsOfA, invitationsOfA] = [
      await rowsOf(a.member, eventsDatabaseOfA),
      await rowsOf(a.member, foreign.invitationsDatabaseId),
    ];
    const eventsOfB = await rowsOf(b.member, eventsDatabaseOfB);

    await expectForeign404(b.member, [foreign.id], ([id]) => respondTo(id));
    expect(await rowsOf(a.member, eventsDatabaseOfA)).toBe(eventsOfA);
    expect(await rowsOf(a.member, foreign.invitationsDatabaseId)).toBe(invitationsOfA);
    expect(await rowsOf(b.member, eventsDatabaseOfB)).toBe(eventsOfB);

    const accepted = await sendOk(b.member, respondTo(own.id));
    expect(readString(accepted, "properties", "status")).toBe("accepted");
    expectNoneOf(accepted, [foreign.id], "B's answer");
    const eventsAfter = await rowsOf(b.member, eventsDatabaseOfB);
    expectText(eventsAfter, ["Isolation probe of B"], ["Isolation probe of A"]);
    expect(await rowsOf(a.member, eventsDatabaseOfA)).toBe(eventsOfA);
    expect(await rowsOf(a.member, foreign.invitationsDatabaseId)).toBe(invitationsOfA);
    // The answer is the only way to change the status: a generic write of it is refused.
    const generic = await send(
      b.member,
      PATCH(`/api/items/${own.id}`, { properties: { status: "declined" }, ifVersion: readString(accepted, "version") }),
    );
    expect(generic.status, generic.text).toBe(403);
  },
  // B reads the attendance of A's Event, and of an occurrence of A's series, like a random id; B's own Event outside an
  // account calendar answers with its empty attendance, so the refusal is not what every request gets.
  "calendar event attendance": async () => {
    const seed = async (tenant: TenantFixture) => ({
      eventId: await createItemAs(tenant, "events", { name: "Attendance probe", date: "2026-10-16" }),
      seriesId: await createItemAs(tenant, "events", {
        name: "Attendance series probe",
        date: "2026-10-16",
        recurrence: { kind: "weekdays", days: ["fri"] },
      }),
    });
    const [own, foreign] = [await seed(b), await seed(a)];
    const attendanceOf = (id: string | undefined): Request => GET(`/api/calendar/events/${id}/attendance`);

    await expectForeign404(b.member, [foreign.eventId], ([id]) => attendanceOf(id));
    await expectForeign404(b.member, [foreign.seriesId], ([id]) => attendanceOf(`${id}@2026-10-23`));
    const empty = await sendOk(b.member, attendanceOf(own.eventId));
    expect(JSON.parse(empty)).toEqual({
      organizer: null,
      attendees: [],
      canRespond: false,
      canInvite: true,
      canRemove: true,
      recurring: false,
    });
    expect(JSON.parse(await sendOk(b.member, attendanceOf(`${own.seriesId}@2026-10-23`)))).toMatchObject({
      recurring: true,
    });
  },
  // B's answer to A's Event answers like a random id and writes nothing in A; B's own Event outside an account
  // calendar is refused as one the account cannot answer, so the 404 is not what every request gets.
  "calendar event attendance respond": async () => {
    const [own, foreign] = [
      await createItemAs(b, "events", { name: "Answer probe of B", date: "2026-10-16" }),
      await createItemAs(a, "events", { name: "Answer probe of A", date: "2026-10-16" }),
    ];
    const respondTo = (id: string | undefined): Request =>
      POST(`/api/calendar/events/${id}/attendance/respond`, { response: "accepted" });
    const invitationsOfA = await sendOk(
      a.member,
      POST(`/api/databases/${await databaseIdFor(a.tenantId, "invitations")}/query`, {}),
    );

    await expectForeign404(b.member, [foreign], ([id]) => respondTo(id));
    const refused = await send(b.member, respondTo(own));
    expect(refused.status, refused.text).toBe(409);
    expect(
      await sendOk(a.member, POST(`/api/databases/${await databaseIdFor(a.tenantId, "invitations")}/query`, {})),
    ).toBe(invitationsOfA);
  },
  // B's change to the invitees of A's Event answers like a random id and leaves A's people as they were; B's own Event
  // outside an account calendar refuses an address without its person, so the 404 is not what every request gets.
  "calendar event invitees": async () => {
    const [own, foreign] = [
      await createItemAs(b, "events", { name: "Invitee probe of B", date: "2026-10-16" }),
      await createItemAs(a, "events", { name: "Invitee probe of A", date: "2026-10-16" }),
    ];
    const invite = (id: string | undefined): Request =>
      POST(`/api/calendar/events/${id}/attendance/invitees`, { add: [{ email: "probe@example.test" }] });
    const peopleOfA = await sendOk(a.member, GET(`/api/events/${foreign}/people`));

    await expectForeign404(b.member, [foreign], ([id]) => invite(id));
    const refused = await send(b.member, invite(own));
    expect(refused.status, refused.text).toBe(400);
    expect(await sendOk(a.member, GET(`/api/events/${foreign}/people`))).toBe(peopleOfA);
  },
  // B's request naming A's account answers like a random id, queues nothing for A and does not debounce A's own.
  "calendar account sync": async () => {
    const switchOn = (tenant: TenantFixture) =>
      runInTenant(tenant.tenantId, async () => {
        const mailboxesDatabaseId = await databaseIdFor(tenant.tenantId, "mailboxes");
        await createChokePoint(pool).updateItem({
          databaseId: mailboxesDatabaseId,
          itemId: tenant.mailboxItemId,
          propertiesPatch: { calendarsEnabled: true },
        });
      });
    await switchOn(a);
    await switchOn(b);
    const sync = (id: string | undefined): Request => POST(`/api/accounts/${id}/calendars/sync`, {});

    await expectForeign404(b.member, [a.mailboxItemId], ([id]) => sync(id));
    for (const [member, mailboxItemId] of [
      [b.member, b.mailboxItemId],
      [a.member, a.mailboxItemId],
    ] as const) {
      const body: unknown = JSON.parse(await sendOk(member, sync(mailboxItemId)));
      expect(body).toEqual({ id: mailboxItemId, queued: true, runAt: expect.any(String) });
    }
  },
  // The link belongs to a member of a space, so every caller's personal form is a 404 that writes nothing.
  "calendar feed link status": () => expectFeedLinkRoutePersonalFormRefused(GET("/api/calendar/feed-link")),
  "calendar feed link replace": () => expectFeedLinkRoutePersonalFormRefused(POST("/api/calendar/feed-link", {})),
  "calendar feed link revoke": () => expectFeedLinkRoutePersonalFormRefused(DELETE("/api/calendar/feed-link")),
  // The switch belongs to a member of a space, so every caller's personal form is a 404 that switches nothing on.
  "calendar write-through status": () => expectWriteThroughRoutePersonalFormRefused(GET("/api/calendar/write-through")),
  "calendar write-through set": () =>
    expectWriteThroughRoutePersonalFormRefused(PUT("/api/calendar/write-through", { writeThrough: true })),
  // A's calendar holds more of everything than B's, so a leaked count would show in B's answer.
  "calendar cancellation impact": async () => {
    const seed = async (tenant: TenantFixture, eventCount: number): Promise<{ calendarId: string; ids: string[] }> => {
      const create = (moduleId: string, properties: Record<string, unknown>) =>
        createItemAs(tenant, moduleId, properties);
      const calendarId = await create("calendars", { name: "Cancellation probe" });
      const personId = await create("people", { name: "Cancellation probe person" });
      const eventsDatabaseId = await databaseIdFor(tenant.tenantId, "events");
      const eventIds = await runInTenant(tenant.tenantId, async () => {
        const chokePoint = createChokePoint(pool);
        const people = (await chokePoint.listProperties(eventsDatabaseId)).find(
          (property) => property.key === "people",
        );
        if (!people) throw new Error("Missing Events.people");
        const created: string[] = [];
        for (let index = 0; index < eventCount; index += 1) {
          const event = await withTransaction(pool, (client) =>
            createEventInCalendar(
              client,
              { properties: { name: `Cancellation probe event ${index}`, date: "2026-11-16" } },
              calendarId,
              { writer: { writerKind: "user" } },
            ),
          );
          // Invitations are written by the server only, hence the system writer kind.
          await chokePoint.createRelation({
            relationPropertyId: people.id,
            callerItemId: event.id,
            targetItemId: personId,
            metadata: {
              invitation: {
                status: "pending",
                email: `${tenant.tenantId}.${index}@example.com`,
                mailboxId: randomUUID(),
              },
            },
          });
          created.push(event.id);
        }
        return created;
      });
      return { calendarId, ids: [personId, ...eventIds] };
    };
    const [own, foreign] = [await seed(b, 1), await seed(a, 2)];
    const impactOf = (calendarId: string | undefined): Request =>
      GET(`/api/calendar/calendars/${calendarId}/cancellation-impact`);
    expect(JSON.parse(await sendOk(a.member, impactOf(foreign.calendarId)))).toEqual({
      eventCount: 2,
      cancellationCount: 2,
      recipientCount: 2,
    });
    const listed = await expectExcludesA(b.member, impactOf(own.calendarId));
    expect(JSON.parse(listed.text)).toEqual({ eventCount: 1, cancellationCount: 1, recipientCount: 1 });
    expectNoneOf(listed.text, [foreign.calendarId, ...foreign.ids], "B's cancellation impact");
    await expectForeign404(b.member, [foreign.calendarId], ([id]) => impactOf(id));
    const invalid = await send(b.member, impactOf("not-a-uuid"));
    expect(invalid.status).toBe(400);
    expect(readString(invalid.text, "error", "code")).toBe("validation_failed");
  },
  "calendar reminders": async () => {
    const seedReminders = async (tenant: TenantFixture): Promise<string[]> => {
      const create = (moduleId: string, properties: Record<string, unknown>) =>
        createItemAs(tenant, moduleId, properties);
      return [
        await create("events", { name: "Reminder probe", date: "2026-10-16", timeFrom: "10:00", alertMinutes: 15 }),
        await create("tasks", { name: "Reminder probe", date: "2026-10-16", timeFrom: "14:00", notifications: true }),
      ];
    };
    // The Task is planned for 16 Oct 2026, which must not be before the server's today.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-15T08:00:00Z"));
    let foreign: string[];
    let own: string[];
    try {
      foreign = await seedReminders(a);
      own = await seedReminders(b);
    } finally {
      vi.useRealTimers();
    }
    const request: Request = GET("/api/calendar/reminders?from=2026-10-16T00%3A00%3A00Z");
    const asB = await expectExcludesA(b.member, request, own);
    expectNoneOf(asB.text, foreign, "B's calendar reminders");
    const asA = await sendOk(a.member, request);
    expect(foreign.filter((id) => !asA.includes(id))).toEqual([]);
    expectNoneOf(asA, own, "A's calendar reminders");
    const invalid = await send(b.member, GET("/api/calendar/reminders?from=2026-10-16T00%3A00%3A00Z&hours=0"));
    expect(invalid.status).toBe(400);
    expect(readString(invalid.text, "error", "code")).toBe("validation_failed");
  },

  "sleep night put": async () => {
    const path = "/api/sleep/nights/2026-10-23";
    const foreignBedTime = "20:41";
    const ownBedTime = "20:43";
    const foreignAnswer = await sendOk(a.member, PUT(path, { bedTime: foreignBedTime }));
    const foreignPlanId = readString(foreignAnswer, "night", "planId");
    const asB = await send(b.member, PUT(path, { bedTime: ownBedTime }));
    expect(asB.status, asB.text).toBe(200);
    expectNoneOf(asB.text, [...a.ids, foreignPlanId], "B's sleep night put");
    expectText(asB.text, [`"bedTime":"${ownBedTime}"`], [foreignBedTime]);
    // So B's put wrote B's tenant and not A's.
    const asA = await sendOk(a.member, GET("/api/sleep/nights?from=2026-10-23&to=2026-10-23"));
    expectText(asA, [`"bedTime":"${foreignBedTime}"`], [ownBedTime]);
    const invalid = await send(b.member, PUT("/api/sleep/nights/2026-13-01", {}));
    expect(invalid.status).toBe(400);
    expect(readString(invalid.text, "error", "code")).toBe("validation_failed");
  },

  // A has already materialized the 14 October occurrence, so B's request for that date meets a
  // stored occurrence of A and must still answer like a random id.
  "event occurrence materialize": async () => {
    const seed = async (tenant: TenantFixture): Promise<{ seriesId: string; eventsDatabaseId: string }> => {
      const eventsDatabaseId = await databaseIdFor(tenant.tenantId, "events");
      const seriesId = readString(
        await sendOk(
          tenant.member,
          POST(`/api/databases/${eventsDatabaseId}/items`, {
            properties: {
              name: "Occurrence probe",
              date: "2026-10-12",
              timeFrom: "09:00",
              timeTo: "09:30",
              recurrence: { kind: "weekdays", days: ["mon", "tue", "wed", "thu", "fri"] },
            },
          }),
        ),
        "id",
      );
      return { seriesId, eventsDatabaseId };
    };
    const [own, foreign] = [await seed(b), await seed(a)];
    const materializeOf = (seriesId: string | undefined, date = "2026-10-14"): Request =>
      POST(`/api/events/series/${seriesId}/occurrences/${date}`);
    const eventsOf = (caller: Caller, databaseId: string): Promise<string> =>
      sendOk(caller, POST(`/api/databases/${databaseId}/query`, {}));

    const foreignCreated = await send(a.member, materializeOf(foreign.seriesId));
    expect(foreignCreated.status, foreignCreated.text).toBe(201);
    const foreignOccurrenceId = readString(foreignCreated.text, "id");
    const [eventsOfA, eventsOfB] = [
      await eventsOf(a.member, foreign.eventsDatabaseId),
      await eventsOf(b.member, own.eventsDatabaseId),
    ];

    for (const date of ["2026-10-14", "2026-10-15"]) {
      const answer = await expectForeignLikeRandom(b.member, [foreign.seriesId], ([id]) => materializeOf(id, date));
      expect(answer.status, date).toBe(404);
      expectNoneOf(answer.text, [foreign.seriesId, foreignOccurrenceId], "B's refusal");
    }
    expect(await eventsOf(a.member, foreign.eventsDatabaseId)).toBe(eventsOfA);
    expect(await eventsOf(b.member, own.eventsDatabaseId)).toBe(eventsOfB);

    // The three answers a foreign series must not get.
    const created = await send(b.member, materializeOf(own.seriesId));
    expect(created.status, created.text).toBe(201);
    expect(readString(created.text, "properties", "seriesId")).toBe(own.seriesId);
    expect(readString(created.text, "properties", "occurrenceDate")).toBe("2026-10-14");
    expectNoneOf(created.text, [foreign.seriesId, foreignOccurrenceId], "B's occurrence");
    const again = await send(b.member, materializeOf(own.seriesId));
    expect(again.status).toBe(200);
    expect(readString(again.text, "id")).toBe(readString(created.text, "id"));
    expect((await send(b.member, materializeOf(own.seriesId, "2026-10-17"))).status).toBe(400);
    expectNoneOf(await eventsOf(b.member, own.eventsDatabaseId), [foreign.seriesId, foreignOccurrenceId], "B's Events");
  },
  "event series end": async () => {
    const [own, foreign] = [await seedSeriesProbe(b), await seedSeriesProbe(a)];
    const endOf = (seriesId: string | undefined, from = "2026-10-19"): Request =>
      POST(`/api/events/series/${seriesId}/end`, { from });
    const eventsOfA = await sendOk(a.member, POST(`/api/databases/${foreign.eventsDatabaseId}/query`, {}));

    for (const from of ["2026-10-12", "2026-10-19"]) {
      const answer = await expectForeignLikeRandom(b.member, [foreign.seriesId], ([id]) => endOf(id, from));
      expect(answer.status, from).toBe(404);
      expectNoneOf(answer.text, [foreign.seriesId], "B's refusal");
    }
    expect(await sendOk(a.member, POST(`/api/databases/${foreign.eventsDatabaseId}/query`, {}))).toBe(eventsOfA);

    // The answer a foreign series must not get.
    const ended = await send(b.member, endOf(own.seriesId));
    expect(ended.status, ended.text).toBe(200);
    expect(JSON.parse(ended.text)).toEqual({ ended: true });
    const series = await sendOk(b.member, GET(`/api/items/${own.seriesId}`));
    expect(readString(series, "properties", "recurrenceEnd")).toBe("2026-10-18");
  },
  "event series split": async () => {
    const [own, foreign] = [await seedSeriesProbe(b), await seedSeriesProbe(a)];
    const splitOf = (seriesId: string | undefined, body: Record<string, string>): Request =>
      POST(`/api/events/series/${seriesId}/split`, body);
    const eventsOfA = await sendOk(a.member, POST(`/api/databases/${foreign.eventsDatabaseId}/query`, {}));
    const eventsOfB = await sendOk(b.member, POST(`/api/databases/${own.eventsDatabaseId}/query`, {}));

    const bodies: Record<string, string>[] = [{ from: "2026-10-12" }, { from: "2026-10-19", to: "2026-10-20" }];
    for (const body of bodies) {
      const answer = await expectForeignLikeRandom(b.member, [foreign.seriesId], ([id]) => splitOf(id, body));
      expect(answer.status, JSON.stringify(body)).toBe(404);
      expectNoneOf(answer.text, [foreign.seriesId], "B's refusal");
    }
    expect(await sendOk(a.member, POST(`/api/databases/${foreign.eventsDatabaseId}/query`, {}))).toBe(eventsOfA);
    expect(await sendOk(b.member, POST(`/api/databases/${own.eventsDatabaseId}/query`, {}))).toBe(eventsOfB);

    // The two answers a foreign series must not get.
    const same = await send(b.member, splitOf(own.seriesId, { from: "2026-10-12" }));
    expect(same.status, same.text).toBe(200);
    expect(readString(same.text, "id")).toBe(own.seriesId);
    const created = await send(b.member, splitOf(own.seriesId, { from: "2026-10-19", to: "2026-10-20" }));
    expect(created.status, created.text).toBe(201);
    expect(readString(created.text, "properties", "date")).toBe("2026-10-20");
    expectNoneOf(created.text, [foreign.seriesId], "B's new series");
  },
  // A's page of its occurrence already exists, so B naming A's series, A's stored Event or A's page
  // meets stored rows of A and must still answer like a random id, and make nothing.
  // A's Event is an ordinary Event of A's calendar; B naming it, with a space B owns, meets no Event of its own and must
  // answer like a random id, and write nothing in either tenant.
  "event attach to space": async () => {
    const spaceId = readString(await sendOk(b.member, POST("/api/spaces", { name: "Attach probe" })), "space", "id");
    const [ownEventId, foreignEventId] = [
      await createItemAs(b, "events", { name: "Attach probe", date: "2026-10-16" }),
      await createItemAs(a, "events", { name: "Attach probe", date: "2026-10-16" }),
    ];
    const attachOf = (eventId: string | undefined, space = spaceId): Request =>
      POST(`/api/events/${eventId}/attach-to-space`, { spaceId: space, projectId: null, privateDetails: false });
    const eventsDatabaseId = await databaseIdFor(a.tenantId, "events");
    const eventsOfA = await sendOk(a.member, POST(`/api/databases/${eventsDatabaseId}/query`, {}));
    const bindingsOf = async (tenantId: string): Promise<number> =>
      Number(
        (await adminPool.query("SELECT count(*) AS n FROM space_event_bindings WHERE tenant_id = $1", [tenantId]))
          .rows[0].n,
      );

    const answer = await expectForeign404(b.member, [foreignEventId], ([id]) => attachOf(id));
    expectNoneOf(answer.text, [foreignEventId], "B's refusal");
    expect(await sendOk(a.member, POST(`/api/databases/${eventsDatabaseId}/query`, {}))).toBe(eventsOfA);

    // A space B is no member of answers like an unknown space, for B's own Event too.
    const spaceOfA = readString(
      await sendOk(a.member, POST("/api/spaces", { name: "A's attach probe" })),
      "space",
      "id",
    );
    const foreignSpace = await expectForeignLikeRandom(b.member, [spaceOfA], ([id]) => attachOf(ownEventId, id));
    expect(foreignSpace.status).toBe(404);

    // An editor may attach; the refusal of a viewer comes before what is said about the Event itself.
    await expectRolesRefused(["viewer"], READ_ONLY, (probe) => attachOf(ownEventId, probe.spaceId));

    // The answers B's own Event must not get: a local Event is no Event of an account calendar.
    const local = await send(b.member, attachOf(ownEventId));
    expect(local.status, local.text).toBe(409);
    expect(readString(local.text, "error", "code")).toBe("event_not_attachable");
    expect(readString(local.text, "error", "details", "reason")).toBe("notAccountCalendar");
    expect(await bindingsOf(spaceId)).toBe(0);
    expectNoneOf(await sendOk(b.member, GET(`/api/items/${ownEventId}`)), [foreignEventId], "B's Event");

    const invalid = await send(b.member, POST(`/api/events/${ownEventId}/attach-to-space`, { spaceId }));
    expect(invalid.status).toBe(400);
    expect(readString(invalid.text, "error", "code")).toBe("validation_failed");
  },
  // The route reads a space's bindings; in the personal form no tenant holds one.
  "event bindings": async () => {
    const [ownEventId, foreignEventId] = [
      await createItemAs(b, "events", { name: "Binding probe", date: "2026-10-16" }),
      await createItemAs(a, "events", { name: "Binding probe", date: "2026-10-16" }),
    ];
    const bindingOf = (eventId: string | undefined): Request => GET(`/api/events/${eventId}/bindings`);
    const answer = await expectForeign404(b.member, [foreignEventId], ([id]) => bindingOf(id));
    expectNoneOf(answer.text, [foreignEventId], "B's refusal");
    expect((await send(b.member, bindingOf(ownEventId))).status).toBe(404);
  },
  // A proposal is a row of its member's own tenant; its space is a stranger's, so nothing here can be accepted.
  "event merge proposals": async () => {
    const [own, foreign] = [await seedMergeProposal(b), await seedMergeProposal(a)];
    const listOf = (eventId: string | undefined): Request => GET(`/api/events/${eventId}/merge-proposals`);
    const answer = await expectForeignLikeRandom(b.member, [foreign.eventId], ([id]) => listOf(id));
    expect(answer.status).toBe(200);
    expectNoneOf(answer.text, [foreign.proposalId, foreign.eventId], "B's answer");
    // B's own proposal names a space B is not a member of, so it is not offered either.
    expect(await sendOk(b.member, listOf(own.eventId))).toBe("[]");
  },
  "event merge proposal accept": async () => {
    const [own, foreign] = [await seedMergeProposal(b), await seedMergeProposal(a)];
    const acceptOf = (id: string | undefined): Request => POST(`/api/calendar/merge-proposals/${id}/accept`);
    const answer = await expectForeign404(b.member, [foreign.proposalId], ([id]) => acceptOf(id));
    expectNoneOf(answer.text, [foreign.proposalId, foreign.eventId], "B's refusal");
    expect(await mergeProposalState(foreign.proposalId)).toBe("open");
    // The space of B's own proposal is none B belongs to.
    expect((await send(b.member, acceptOf(own.proposalId))).status).toBe(404);
    expect(await mergeProposalState(own.proposalId)).toBe("open");

    // A real space and Event of A answer B's own proposal like the unknown ones.
    const { spaceId } = await spaceWithProject(a.member);
    const spaceEventId = await runInTenant(spaceId, async () => {
      const databaseId = await databaseIdFor(spaceId, "events");
      const properties = { name: "Merge probe", date: "2026-10-16" };
      return (await createChokePoint(pool).createItem({ databaseId, properties })).id;
    });
    const real = await seedMergeProposal(b, { spaceId, eventId: spaceEventId });
    await expectRefusedUnchanged(spaceId, acceptOf(real.proposalId), NO_MEMBER, "no member");
  },
  "event merge proposal dismiss": async () => {
    const [own, foreign] = [await seedMergeProposal(b), await seedMergeProposal(a)];
    const dismissOf = (id: string | undefined): Request => POST(`/api/calendar/merge-proposals/${id}/dismiss`);
    const answer = await expectForeign404(b.member, [foreign.proposalId], ([id]) => dismissOf(id));
    expectNoneOf(answer.text, [foreign.proposalId, foreign.eventId], "B's refusal");
    expect(await mergeProposalState(foreign.proposalId)).toBe("open");
    expect((await send(b.member, dismissOf(own.proposalId))).status).toBe(200);
    expect(await mergeProposalState(own.proposalId)).toBe("dismissed");
    expect(await mergeProposalState(foreign.proposalId)).toBe("open");
  },
  "event page ensure": async () => {
    const seed = async (tenant: TenantFixture): Promise<{ seriesId: string; eventsDatabaseId: string }> => {
      const eventsDatabaseId = await databaseIdFor(tenant.tenantId, "events");
      const seriesId = readString(
        await sendOk(
          tenant.member,
          POST(`/api/databases/${eventsDatabaseId}/items`, {
            properties: {
              name: "Page probe",
              date: "2026-10-12",
              timeFrom: "09:00",
              timeTo: "09:30",
              recurrence: { kind: "weekdays", days: ["mon", "tue", "wed", "thu", "fri"] },
            },
          }),
        ),
        "id",
      );
      return { seriesId, eventsDatabaseId };
    };
    const [own, foreign] = [await seed(b), await seed(a)];
    const pageOf = (ref: string): Request => POST(`/api/events/pages/${ref}`);
    const eventsOf = (caller: Caller, databaseId: string): Promise<string> =>
      sendOk(caller, POST(`/api/databases/${databaseId}/query`, {}));

    const foreignCreated = await send(a.member, pageOf(`${foreign.seriesId}@2026-10-14`));
    expect(foreignCreated.status, foreignCreated.text).toBe(201);
    const foreignPageId = readString(foreignCreated.text, "eventId");
    const [eventsOfA, eventsOfB] = [
      await eventsOf(a.member, foreign.eventsDatabaseId),
      await eventsOf(b.member, own.eventsDatabaseId),
    ];

    for (const date of ["2026-10-14", "2026-10-15"]) {
      const answer = await expectForeign404(b.member, [foreign.seriesId], ([id]) => pageOf(`${id}@${date}`));
      expectNoneOf(answer.text, [foreign.seriesId, foreignPageId], "B's refusal");
    }
    for (const id of [foreign.seriesId, foreignPageId]) {
      const answer = await expectForeign404(b.member, [id], ([ref]) => pageOf(ref ?? ""));
      expectNoneOf(answer.text, [foreign.seriesId, foreignPageId], "B's refusal");
    }
    expect(await eventsOf(a.member, foreign.eventsDatabaseId)).toBe(eventsOfA);
    expect(await eventsOf(b.member, own.eventsDatabaseId)).toBe(eventsOfB);

    // The answers a foreign event must not get.
    const created = await send(b.member, pageOf(`${own.seriesId}@2026-10-14`));
    expect(created.status, created.text).toBe(201);
    const ownPageId = readString(created.text, "eventId");
    expect(ownPageId).not.toBe(own.seriesId);
    const again = await send(b.member, pageOf(`${own.seriesId}@2026-10-14`));
    expect(again.status).toBe(200);
    expect(readString(again.text, "eventId")).toBe(ownPageId);
    const series = await send(b.member, pageOf(own.seriesId));
    expect(series.status).toBe(200);
    expect(readString(series.text, "eventId")).toBe(own.seriesId);
    expectNoneOf(await eventsOf(b.member, own.eventsDatabaseId), [foreign.seriesId, foreignPageId], "B's Events");

    // In a space every member opens a stored page, but the first one to open an occurrence stores it.
    const { owner, request } = await expectRolesRefused(["viewer"], READ_ONLY, async ({ spaceId }) => {
      const seriesId = await runInTenant(spaceId, async () => {
        const databaseId = await databaseIdFor(spaceId, "events");
        const recurrence = { kind: "weekdays", days: ["mon", "tue", "wed", "thu", "fri"] };
        const properties = { name: "Page probe", date: "2026-10-12", timeFrom: "09:00", timeTo: "09:30", recurrence };
        return (await createChokePoint(pool).createItem({ databaseId, properties })).id;
      });
      return inSpaceForm(spaceId, pageOf(`${seriesId}@2026-10-14`));
    });
    expect((await send(owner, request)).status).toBe(201);
  },
  // A's own list holds A's seeded trashed item, so the absence of A's rows from B's answer is
  // isolation and not an empty fixture.
  "list trash items": async () => {
    const seededId = readString(
      await sendOk(b.member, POST(`/api/databases/${b.databaseId}/items`, { properties: {} })),
      "id",
    );
    await sendOk(b.member, DELETE(`/api/items/${seededId}`));
    await expectExcludesA(b.member, GET("/api/trash/items?limit=200"), [seededId, b.trashedItemId]);
    expect(await sendOk(a.member, GET("/api/trash/items?limit=200"))).toContain(a.trashedItemId);
    const invalid = await send(b.member, GET("/api/trash/items?limit=0"));
    expect(invalid.status).toBe(400);
    expect(readString(invalid.text, "error", "code")).toBe("validation_failed");
  },
  // A's own list holds A's seeded archived database, so the absence of A's rows from B's answer is
  // isolation and not an empty fixture.
  "list trash databases": async () => {
    const ownId = readString(await sendOk(b.member, POST("/api/databases", { name: "Isolation trash probe" })), "id");
    await sendOk(b.member, DELETE(`/api/databases/${ownId}`));
    const request: Request = GET("/api/trash/databases");
    const answer = await expectExcludesA(b.member, request, [ownId, b.archivedDatabaseId]);
    expect(readIdArray(answer.text, "databases")).not.toContain(a.archivedDatabaseId);
    expect(readIdArray(await sendOk(a.member, request), "databases")).toContain(a.archivedDatabaseId);
  },
  // A's trashed item and archived database answer `not_found` exactly as random ids do. B also
  // restores rows of its own, so `not_found` is a refusal and not a route that restores nothing.
  "restore trash": () =>
    leavesAUnchanged(async () => {
      const ownItemId = readString(
        await sendOk(b.member, POST(`/api/databases/${b.databaseId}/items`, { properties: {} })),
        "id",
      );
      await sendOk(b.member, DELETE(`/api/items/${ownItemId}`));
      const ownDatabaseId = readString(
        await sendOk(b.member, POST("/api/databases", { name: "Isolation restore probe" })),
        "id",
      );
      await sendOk(b.member, DELETE(`/api/databases/${ownDatabaseId}`));
      const restoreOf = (itemId: string, databaseId: string): Request =>
        POST("/api/trash/restore", { itemIds: [itemId], databaseIds: [databaseId] });

      const own = await send(b.member, restoreOf(ownItemId, ownDatabaseId));
      expect(own.status, own.text).toBe(200);
      expect(restoreStatuses(own.text)).toEqual([
        { id: ownDatabaseId, status: "restored" },
        { id: ownItemId, status: "restored" },
      ]);
      const foreign = await expectForeignLikeRandom(
        b.member,
        [a.trashedItemId, a.archivedDatabaseId],
        ([itemId, databaseId]) => restoreOf(itemId ?? "", databaseId ?? ""),
      );
      expect(foreign.status, foreign.text).toBe(200);
      expect(restoreStatuses(foreign.text)).toEqual([
        { id: a.archivedDatabaseId, status: "not_found" },
        { id: a.trashedItemId, status: "not_found" },
      ]);
      expect(await sendOk(a.member, GET("/api/trash/items?limit=200"))).toContain(a.trashedItemId);
      expect(readIdArray(await sendOk(a.member, GET("/api/trash/databases")), "databases")).toContain(
        a.archivedDatabaseId,
      );
    }),

  // --- tenant: approvals, agent runs, MCP ----------------------------------------------------
  "approval queue": async () => {
    await expectExcludesA(b.member, GET("/api/approval-requests"), [b.approvalRequestId]);
  },
  "approval decision": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.approvalRequestId], ([id]) =>
        PATCH(`/api/approval-requests/${id}`, { decision: "approved" }),
      );
    }),
  "approval request detail": async () => {
    expect(readString(await sendOk(b.member, approvalRequestRead(b.approvalRequestId)), "id")).toBe(
      b.approvalRequestId,
    );
    expect(readString(await sendOk(a.member, approvalRequestRead(a.approvalRequestId)), "id")).toBe(
      a.approvalRequestId,
    );
    await expectForeign404(b.member, [a.approvalRequestId], ([id]) => approvalRequestRead(id ?? ""));
    const invalid = await send(b.member, approvalRequestRead("not-a-uuid"));
    expect(invalid.status).toBe(400);
    expect(readString(invalid.text, "code")).toBe("validation_failed");
  },
  // So a count that reached A's request would differ by one.
  "approval request count": async () => {
    await inTenantTransaction(b.tenantId, async (client) => {
      const run = await createAgentRun(client, { triggeredBy: "user", task: "count probe", userId: b.member.userId });
      await createPendingApprovalRequest(client, {
        agentRunId: run.id,
        toolName: "probe",
        riskClass: "unclassified",
        payload: { mcpToolRegistrationId: randomUUID(), mcpServerItemId: randomUUID(), args: {} },
        resourceSnapshot: { kind: "test", resourceId: "test", sha256: null },
      });
    });
    for (const [tenant, own, foreign] of [
      [b, b.approvalRequestId, a.approvalRequestId],
      [a, a.approvalRequestId, b.approvalRequestId],
    ] as const) {
      const listed = readIdArray(await sendOk(tenant.member, GET("/api/approval-requests")), "rows");
      expect(listed).toContain(own);
      expect(listed).not.toContain(foreign);
      const counted = await sendOk(tenant.member, GET("/api/approval-requests/count"));
      expect(readNumber(counted, "count")).toBe(listed.length);
      const filtered = "?status=pending&source=chat,tick,mcp";
      expect(readNumber(await sendOk(tenant.member, GET(`/api/approval-requests/count${filtered}`)), "count")).toBe(
        listed.length,
      );
    }
    expect(readNumber(await sendOk(b.member, GET("/api/approval-requests/count")), "count")).toBe(2);
    const invalid = await send(b.member, GET("/api/approval-requests/count?status=decided"));
    expect(invalid.status).toBe(400);
    expect(readString(invalid.text, "code")).toBe("validation_failed");
  },
  "mcp json-rpc endpoint": () =>
    leavesAUnchanged(async () => {
      // Every operation is covered by the MCP describe below; this is the endpoint's own entry.
      await expectExcludesA(b.member, POST("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }));
      await expectForeignLikeRandom(b.member, [a.itemId], ([itemId]) =>
        POST("/mcp", {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "alldots.item.get", arguments: { itemId } },
        }),
      );
    }),
  "semp thread detail": async () => {
    const answer = await expectForeign404(b.member, [a.sempThreadId], ([id]) => GET(`/api/semp/threads/${id}`));
    expect(readString(answer.text, "error", "code")).toBe("not_found");
    await sendOk(b.member, GET(`/api/semp/threads/${b.sempThreadId}`));
  },
  "semp thread create message": () =>
    leavesAUnchanged(async () => {
      const answer = await expectForeignLikeRandom(b.member, [a.itemId], ([id]) =>
        POST("/api/semp/threads", { text: "Question", subject: { inboxItemId: id } }),
      );
      expect(answer.status).toBe(400);
      const own = await send(b.member, POST("/api/semp/threads", { text: "Question" }));
      expect(own.status).toBe(202);
    }),
  "semp thread send message": () =>
    leavesAUnchanged(async () => {
      await expectForeign404(b.member, [a.sempThreadId], ([id]) =>
        POST(`/api/semp/threads/${id}/messages`, { text: "Question" }),
      );
      const own = await send(b.member, POST(`/api/semp/threads/${b.sempThreadId}/messages`, { text: "Question" }));
      expect(own.status).toBe(202);
    }),
  "semp thread messages": async () => {
    const answer = await expectForeign404(b.member, [a.sempThreadId], ([id]) =>
      GET(`/api/semp/threads/${id}/messages`),
    );
    expect(readString(answer.text, "error", "code")).toBe("not_found");
    await sendOk(b.member, GET(`/api/semp/threads/${b.sempThreadId}/messages`));
  },
  "semp thread list": async () => {
    await expectExcludesA(b.member, GET("/api/semp/threads?kind=chat,item,tick&limit=100"), [b.sempThreadId]);
    // Case rows, created by the capture write and the send route.
    const seedItemThread = async (fixture: TenantFixture) => {
      const databaseId = await databaseIdFor(fixture.tenantId, "inbox");
      const capture = await inTenantTransaction(fixture.tenantId, (client) =>
        createItemWithClient(client, {
          databaseId,
          properties: { date: "2026-01-01", time: "12:00", text: "Isolation capture" },
        }),
      );
      const sent = await sendOk(
        fixture.member,
        POST("/api/semp/threads", { text: "Isolation question", subject: { inboxItemId: capture.id } }),
      );
      return { threadId: readString(sent, "threadId"), subjectId: capture.id };
    };
    const foreign = await seedItemThread(a);
    const own = await seedItemThread(b);
    const answer = await expectForeignLikeRandom(b.member, [foreign.subjectId], ([id]) =>
      GET(`/api/semp/threads?subjectInboxItemId=${id}`),
    );
    expect(answer.status).toBe(200);
    expect(readIdArray(answer.text, "rows")).toEqual([]);
    const bySubject = async (member: Member, subjectId: string) =>
      readIdArray(await sendOk(member, GET(`/api/semp/threads?subjectInboxItemId=${subjectId}`)), "rows");
    expect(await bySubject(b.member, own.subjectId)).toEqual([own.threadId]);
    expect(await bySubject(a.member, foreign.subjectId)).toEqual([foreign.threadId]);
  },
  "semp message speech": () =>
    leavesAUnchanged(async () => {
      const created = await sendOk(
        b.member,
        POST(`/api/semp/threads/${b.sempThreadId}/messages`, { text: "Speech isolation" }),
      );
      const ownMessageId = readString(created, "messageId");
      const foreignMessage = await inTenantTransaction(a.tenantId, async (client) => {
        const result = await client.query<{ id: string }>("SELECT id FROM semp_messages WHERE thread_id = $1 LIMIT 1", [
          a.sempThreadId,
        ]);
        if (!result.rows[0]) throw new Error("Missing foreign message");
        return result.rows[0].id;
      });
      const key = `${b.tenantId}/blobs/${randomUUID()}`;
      await filesStorage.writeStream(key, Readable.from([Buffer.from("AB")]), { maxBytes: 2 });
      await inTenantTransaction(b.tenantId, (client) =>
        storeMessageSpeech(client, {
          threadId: b.sempThreadId,
          messageId: ownMessageId,
          voice: "alloy",
          text: "Speech isolation",
          storageKey: key,
          byteSize: 2,
        }),
      );
      await expectForeign404(b.member, [a.sempThreadId, foreignMessage], ([thread, message]) =>
        POST(`/api/semp/threads/${thread}/messages/${message}/speech`),
      );
      const wrongThread = await send(
        b.member,
        POST(`/api/semp/threads/${b.sempThreadId}/messages/${foreignMessage}/speech`),
      );
      expect(wrongThread.status).toBe(404);
      const own = await send(b.member, POST(`/api/semp/threads/${b.sempThreadId}/messages/${ownMessageId}/speech`));
      expect(own.status).toBe(200);
      expect(own.text).toBe("AB");
    }),
  // B's own run is in its answer, so an empty list cannot pass for isolation; A's own request still
  // returns A's run.
  "list agent runs": async () => {
    const listFor = (projectItemId: string): Request => GET(`/api/agent-runs?projectItemId=${projectItemId}`);
    const own = await expectExcludesA(b.member, listFor(b.projectItemId), [b.agentRunId]);
    expect(readIdArray(own.text, "rows")).toContain(b.agentRunId);
    const foreign = await expectForeignLikeRandom(b.member, [a.projectItemId], ([id]) => listFor(id ?? ""));
    expect(foreign.status).toBe(200);
    expect(readIdArray(foreign.text, "rows")).toEqual([]);
    expect(readIdArray(await sendOk(a.member, listFor(a.projectItemId)), "rows")).toContain(a.agentRunId);
    const invalid = await send(b.member, listFor("not-a-uuid"));
    expect(invalid.status).toBe(400);
    expect(readString(invalid.text, "error", "code")).toBe("validation_failed");
  },
  "chat mentions": async () => {
    const word = freshSearchWord();
    const foreignTaskId = await seedSearchTask(a, `${word} of A`);
    const ownTaskId = await seedSearchTask(b, `${word} of B`);
    const request: Request = GET(`/api/mentions?q=${word}`);
    const asB = await expectExcludesA(b.member, request, [ownTaskId]);
    expectNoneOf(asB.text, [foreignTaskId], "B's mentions");
    expectText(await sendOk(a.member, request), [foreignTaskId], [ownTaskId]);
  },
  "semp reply change review": async () => {
    const foreign = await seedChangedReply(a);
    const own = await seedChangedReply(b);
    await expectForeign404(b.member, [foreign.messageId, foreign.itemId], ([message, item]) =>
      GET(`/api/semp/messages/${message}/changes/${item}`),
    );
    await sendOk(b.member, GET(`/api/semp/messages/${own.messageId}/changes/${own.itemId}`));
  },
  "semp reply revert": async () => {
    const foreign = await seedChangedReply(a);
    const own = await seedChangedReply(b);
    await leavesAUnchanged(async () => {
      await expectForeign404(b.member, [foreign.messageId], ([message]) =>
        POST(`/api/semp/messages/${message}/revert`),
      );
    });
    const reverted = await send(b.member, POST(`/api/semp/messages/${own.messageId}/revert`));
    expect(reverted.status, reverted.text).toBe(200);
    expect(reverted.text).toContain(own.itemId);
  },
  "semp message retry": async () => {
    // Played with the production writers of the turn.
    const seedFailedReply = (fixture: TenantFixture) =>
      inTenantTransaction(fixture.tenantId, async (client) => {
        const sent = await sendSempMessage(client, { text: "Retry isolation", context: [], hasContext: false });
        expect(await claimSempMessage(client, sent.threadId, sent.assistantMessageId)).toBe(true);
        expect(
          await finishSempMessageTurn(client, sent.assistantMessageId, { status: "error", errorCode: "modelError" }),
        ).toBe(true);
        return { threadId: sent.threadId, messageId: sent.assistantMessageId };
      });
    const foreign = await seedFailedReply(a);
    const own = await seedFailedReply(b);
    const messageIdsOf = (fixture: TenantFixture, threadId: string) =>
      inTenantTransaction(fixture.tenantId, async (client) => {
        const { rows } = await client.query<{ id: string }>("SELECT id FROM semp_messages WHERE thread_id = $1", [
          threadId,
        ]);
        return rows.map((row) => row.id);
      });
    const foreignMessagesBefore = await messageIdsOf(a, foreign.threadId);
    await leavesAUnchanged(async () => {
      const answer = await expectForeign404(b.member, [foreign.threadId, foreign.messageId], ([thread, message]) =>
        POST(`/api/semp/threads/${thread}/messages/${message}/retry`),
      );
      expect(readString(answer.text, "error", "code")).toBe("not_found");
      // A's message id in a thread of B's own is not found there either.
      await expectForeign404(b.member, [foreign.messageId], ([message]) =>
        POST(`/api/semp/threads/${own.threadId}/messages/${message}/retry`),
      );
    });
    expect(await messageIdsOf(a, foreign.threadId)).toEqual(foreignMessagesBefore);
    const retried = await send(b.member, POST(`/api/semp/threads/${own.threadId}/messages/${own.messageId}/retry`));
    expect(retried.status, retried.text).toBe(202);
    expect(await messageIdsOf(b, own.threadId)).toContain(readString(retried.text, "messageId"));
  },
  "semp message regenerate": async () => {
    // Played with the production writers of the turn.
    const seedDoneReply = async (fixture: TenantFixture) => {
      const setup: ReplySetup = {
        admin: adminPool,
        pool,
        tenant: fixture.tenantId,
        userId: fixture.member.userId,
      };
      const chat = await createChatRun(setup);
      const played = await playReply(setup, chat, { userText: "Regenerate isolation", startMs: 0 });
      return { threadId: chat.threadId, messageId: played.assistantMessageId };
    };
    const foreign = await seedDoneReply(a);
    const own = await seedDoneReply(b);
    const messageIdsOf = (fixture: TenantFixture, threadId: string) =>
      inTenantTransaction(fixture.tenantId, async (client) => {
        const { rows } = await client.query<{ id: string; replaced_by_message_id: string | null }>(
          "SELECT id, replaced_by_message_id FROM semp_messages WHERE thread_id = $1 ORDER BY id",
          [threadId],
        );
        return rows;
      });
    const foreignMessagesBefore = await messageIdsOf(a, foreign.threadId);
    await leavesAUnchanged(async () => {
      const answer = await expectForeign404(b.member, [foreign.threadId, foreign.messageId], ([thread, message]) =>
        POST(`/api/semp/threads/${thread}/messages/${message}/regenerate`),
      );
      expect(readString(answer.text, "error", "code")).toBe("not_found");
      // A's message id in a thread of B's own is not found there either.
      await expectForeign404(b.member, [foreign.messageId], ([message]) =>
        POST(`/api/semp/threads/${own.threadId}/messages/${message}/regenerate`),
      );
    });
    // No replacement was queued and the reply is not marked as replaced.
    expect(await messageIdsOf(a, foreign.threadId)).toEqual(foreignMessagesBefore);
    const regenerated = await send(
      b.member,
      POST(`/api/semp/threads/${own.threadId}/messages/${own.messageId}/regenerate`),
    );
    expect(regenerated.status, regenerated.text).toBe(202);
    expect((await messageIdsOf(b, own.threadId)).map((row) => row.id)).toContain(
      readString(regenerated.text, "messageId"),
    );
  },
  "agent run detail": async () => {
    await expectForeignLikeRandom(b.member, [a.agentRunId], ([id]) => GET(`/api/agent-runs/${id}`));
    // A run of B's tenant with another actor answers like an unknown id.
    const own = await send(b.member, GET(`/api/agent-runs/${b.agentRunId}`));
    expect(own.status, own.text).toBe(200);
    expect(own.text).toContain(b.agentRunId);
    // A run's actor must be a user of its own tenant (agent_runs_actor_user_id_tenant_fkey) and a
    // tenant has one user, so the admin connection skips foreign-key triggers for this one insert.
    const otherActorRun = await runInTenant(b.tenantId, () =>
      withTransaction(adminPool, async (client) => {
        await client.query("SET LOCAL session_replication_role = replica");
        return createAgentRun(client, { triggeredBy: "user", task: "actor probe", userId: a.member.userId });
      }),
    );
    const otherActor = await expectForeignLikeRandom(b.member, [otherActorRun.id], ([id]) =>
      GET(`/api/agent-runs/${id}`),
    );
    // Removed before the assertions, so no later case meets a run of a foreign actor.
    const removed = await adminPool.query("DELETE FROM agent_runs WHERE id = $1", [otherActorRun.id]);
    expect(removed.rowCount).toBe(1);
    expect(otherActor.status).toBe(404);
    // A message of A answers B like a random id, whether B asks about its own run or A's.
    const ownReply = await seedScopedReply(b.tenantId, b.member.userId);
    const foreignReply = await seedScopedReply(a.tenantId, a.member.userId);
    try {
      const foreignMessage = await expectForeignLikeRandom(b.member, [foreignReply.messageId], ([id]) =>
        GET(`/api/agent-runs/${ownReply.runId}?messageId=${id}`),
      );
      const foreignRun = await expectForeignLikeRandom(b.member, [foreignReply.runId], ([id]) =>
        GET(`/api/agent-runs/${id}?messageId=${foreignReply.messageId}`),
      );
      expect(foreignMessage.status).toBe(404);
      expect(foreignRun.status).toBe(404);
      expectNoneOf(
        foreignMessage.text + foreignRun.text,
        [foreignReply.messageId, foreignReply.runId],
        "agent run detail",
      );
      const ownScoped = await send(b.member, GET(`/api/agent-runs/${ownReply.runId}?messageId=${ownReply.messageId}`));
      expect(ownScoped.status, ownScoped.text).toBe(200);
      expectText(ownScoped.text, [ownReply.runId, "scope probe"], []);
    } finally {
      await removeScopedReply(ownReply);
      await removeScopedReply(foreignReply);
    }
  },
  "agent run steps": async () => {
    // A's run has an opening `run_status` event, so an unchecked answer would carry its id as a
    // step id.
    const foreign = await expectForeign404(b.member, [a.agentRunId], ([id]) => GET(`/api/agent-runs/${id}/steps`));
    expectNoneOf(foreign.text, [a.agentRunId, `"stepId":"${a.agentRunEventId}"`], "agent run steps");
    const own = await send(b.member, GET(`/api/agent-runs/${b.agentRunId}/steps`));
    expect(own.status, own.text).toBe(200);
    expect(own.text).toContain(`"stepId":"${b.agentRunEventId}"`);
    // A run of B's tenant with another actor answers like an unknown id; the actor foreign key is
    // skipped as in "agent run detail".
    const otherActor = await runInTenant(b.tenantId, () =>
      withTransaction(adminPool, async (client) => {
        await client.query("SET LOCAL session_replication_role = replica");
        const run = await createAgentRun(client, { triggeredBy: "user", task: "actor probe", userId: a.member.userId });
        const event = await insertAgentRunEvent(client, run.id, "run_status", { status: "running" });
        return { runId: run.id, eventId: event.id };
      }),
    );
    const answer = await expectForeignLikeRandom(b.member, [otherActor.runId], ([id]) =>
      GET(`/api/agent-runs/${id}/steps`),
    );
    const removedEvents = await adminPool.query("DELETE FROM agent_run_events WHERE agent_run_id = $1", [
      otherActor.runId,
    ]);
    expect(removedEvents.rowCount).toBe(1);
    const removed = await adminPool.query("DELETE FROM agent_runs WHERE id = $1", [otherActor.runId]);
    expect(removed.rowCount).toBe(1);
    expect(answer.status).toBe(404);
    expectNoneOf(answer.text, [`"stepId":"${otherActor.eventId}"`], "agent run steps of another actor");
    // A message of A answers B like a random id, whether B asks about its own run or A's.
    const ownReply = await seedScopedReply(b.tenantId, b.member.userId);
    const foreignReply = await seedScopedReply(a.tenantId, a.member.userId);
    try {
      const foreignMessage = await expectForeignLikeRandom(b.member, [foreignReply.messageId], ([id]) =>
        GET(`/api/agent-runs/${ownReply.runId}/steps?messageId=${id}`),
      );
      const foreignRun = await expectForeignLikeRandom(b.member, [foreignReply.runId], ([id]) =>
        GET(`/api/agent-runs/${id}/steps?messageId=${foreignReply.messageId}`),
      );
      expect(foreignMessage.status).toBe(404);
      expect(foreignRun.status).toBe(404);
      expectNoneOf(
        foreignMessage.text + foreignRun.text,
        [foreignReply.messageId, foreignReply.runId, `"stepId":"${foreignReply.eventId}"`],
        "agent run steps",
      );
      const ownScoped = await send(
        b.member,
        GET(`/api/agent-runs/${ownReply.runId}/steps?messageId=${ownReply.messageId}`),
      );
      expect(ownScoped.status, ownScoped.text).toBe(200);
      expect(JSON.parse(ownScoped.text)).toMatchObject({ steps: [], truncatedHistory: false });
    } finally {
      await removeScopedReply(ownReply);
      await removeScopedReply(foreignReply);
    }
  },
  // A retryable run is seeded for each tenant, so a 404 for B shows the tenant scope and not the
  // eligibility rules. B's retry of A's run queues no job and leaves it without a successor; a run
  // of B's tenant with another actor answers the same 404.
  "retry agent run": async () => {
    const seedRetryableRun = (tenant: TenantFixture, userId: string, task: string) =>
      runInTenant(tenant.tenantId, async () => {
        // Only the sweep inserts an occurrence, for a due rule at a time the test cannot set.
        const occurrence = await pool.query<{ id: string }>(
          `INSERT INTO heartbeat_occurrences (heartbeat_id, scheduled_for, rule_snapshot, status)
           VALUES ($1, now(), '{"kind":"interval","minutes":5}'::jsonb, 'failed') RETURNING id`,
          [tenant.heartbeatId],
        );
        const occurrenceId = occurrence.rows[0]!.id;
        const run = await createAgentRun(pool, {
          projectItemId: tenant.projectItemId,
          heartbeatId: tenant.heartbeatId,
          heartbeatOccurrenceId: occurrenceId,
          triggeredBy: "heartbeat",
          task,
          userId,
        });
        await finishAgentRun(pool, run.id, "error", "internal");
        return { runId: run.id, occurrenceId };
      });
    const jobsOf = async (runId: string): Promise<number> => {
      const { rows } = await adminPool.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM graphile_worker.jobs WHERE key = $1",
        [retryHeartbeatFireJobKey(runId)],
      );
      return rows[0]!.count;
    };
    const successorsOf = async (runId: string): Promise<number> => {
      const { rows } = await adminPool.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM agent_runs WHERE retry_of_run_id = $1",
        [runId],
      );
      return rows[0]!.count;
    };
    const foreignRun = await seedRetryableRun(a, a.member.userId, "retry isolation of A");
    const ownRun = await seedRetryableRun(b, b.member.userId, "retry isolation of B");
    // A run's actor must be a user of its own tenant (agent_runs_actor_user_id_tenant_fkey) and a
    // tenant has one user, so the admin connection skips foreign-key triggers for this one insert.
    const otherActorRun = await runInTenant(b.tenantId, () =>
      withTransaction(adminPool, async (client) => {
        await client.query("SET LOCAL session_replication_role = replica");
        return createAgentRun(client, {
          projectItemId: b.projectItemId,
          heartbeatId: b.heartbeatId,
          heartbeatOccurrenceId: ownRun.occurrenceId,
          triggeredBy: "heartbeat",
          task: "retry actor probe",
          userId: a.member.userId,
        });
      }),
    );
    const failActorRun = await adminPool.query(
      "UPDATE agent_runs SET status = 'error', error_code = 'internal', finished_at = now() WHERE id = $1",
      [otherActorRun.id],
    );
    expect(failActorRun.rowCount).toBe(1);
    try {
      await expectForeign404(b.member, [foreignRun.runId], ([id]) => POST(`/api/agent-runs/${id}/retry`));
      expect(await jobsOf(foreignRun.runId)).toBe(0);
      expect(await successorsOf(foreignRun.runId)).toBe(0);
      await expectForeign404(b.member, [otherActorRun.id], ([id]) => POST(`/api/agent-runs/${id}/retry`));
      expect(await jobsOf(otherActorRun.id)).toBe(0);
      const own = await send(b.member, POST(`/api/agent-runs/${ownRun.runId}/retry`));
      expect(own.status, own.text).toBe(202);
      expect(await jobsOf(ownRun.runId)).toBe(1);
      expect(await jobsOf(foreignRun.runId)).toBe(0);
    } finally {
      // Removed before any later case reads the tenants' runs: the jobs, then the runs, then the
      // occurrences.
      await adminPool.query("SELECT graphile_worker.remove_job($1)", [retryHeartbeatFireJobKey(ownRun.runId)]);
      const removed = await adminPool.query("DELETE FROM agent_runs WHERE id = ANY($1::uuid[])", [
        [foreignRun.runId, ownRun.runId, otherActorRun.id],
      ]);
      expect(removed.rowCount).toBe(3);
      await adminPool.query("DELETE FROM heartbeat_occurrences WHERE id = ANY($1::uuid[])", [
        [foreignRun.occurrenceId, ownRun.occurrenceId],
      ]);
    }
  },
  "mint mcp run credential": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.projectItemId], ([projectItemId]) =>
        POST("/api/agent-runs/mcp-credentials", { projectItemId, capabilities: ["core.item.read"] }),
      );
    }),
  "project mcp grants": async () => {
    const answer = await expectForeignLikeRandom(b.member, [a.projectItemId], ([id]) =>
      GET(`/api/projects/${id}/mcp-grants`),
    );
    expectNoneOf(answer.text, a.ids, "project mcp grants");
  },
  "project mcp grant toggle": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.projectItemId, a.mcpToolRegistrationId], ([project, tool]) =>
        PATCH(`/api/projects/${project}/mcp-grants/${tool}`, { granted: false }),
      );
      // A's tool registration on a random project, against a random registration.
      await expectForeignLikeRandom(b.member, [a.mcpToolRegistrationId], ([tool]) =>
        PATCH(`/api/projects/${randomUUID()}/mcp-grants/${tool}`, { granted: true }),
      );
      // B's own registration granted on A's project, against a random project. The route writes a
      // grant for any project id, so both succeed and differ only by their timestamps.
      const grant = (project: string): Request =>
        PATCH(`/api/projects/${project}/mcp-grants/${b.mcpToolRegistrationId}`, { granted: true });
      const randomProject = randomUUID();
      const withoutTimestamps = (answer: Answer, project: string): Answer => {
        const projectMasked = masked(answer, [project]);
        return {
          ...projectMasked,
          text: projectMasked.text.replace(/"(createdAt|updatedAt)":"[^"]*"/g, '"$1":"<at>"'),
        };
      };
      expect(withoutTimestamps(await send(b.member, grant(a.projectItemId)), a.projectItemId)).toEqual(
        withoutTimestamps(await send(b.member, grant(randomProject)), randomProject),
      );
    }),
  "project database grants": async () => {
    const own = await sendOk(b.member, GET(`/api/projects/${b.projectItemId}/database-grants`));
    expect(own).toContain(b.databaseId);
    const answer = await expectForeign404(b.member, [a.projectItemId], ([id]) =>
      GET(`/api/projects/${id}/database-grants`),
    );
    expectNoneOf(answer.text, a.ids, "project database grants");
    // B's own project lists B's databases only: none of A's user-created or system databases.
    await expectExcludesA(b.member, GET(`/api/projects/${b.projectItemId}/database-grants`), [b.databaseId]);
  },
  "project database grant set": () =>
    leavesAUnchanged(async () => {
      const storedGrants = async (): Promise<string[]> => {
        const { rows } = await adminPool.query<{ project_item_id: string; database_id: string; access: string }>(
          "SELECT project_item_id, database_id, access FROM agent_database_grants WHERE project_item_id = ANY($1) ORDER BY project_item_id, database_id",
          [[a.projectItemId, b.projectItemId]],
        );
        return rows.map((row) => `${row.project_item_id} ${row.database_id} ${row.access}`);
      };
      const before = await storedGrants();
      // A's project, with B's own database and with A's.
      for (const databaseId of [b.databaseId, a.databaseId]) {
        await expectForeign404(b.member, [a.projectItemId], ([id]) =>
          PATCH(`/api/projects/${id}/database-grants`, { databaseId, access: "none" }),
        );
      }
      await expectForeign404(b.member, [a.databaseId], ([id]) =>
        PATCH(`/api/projects/${b.projectItemId}/database-grants`, { databaseId: id, access: "none" }),
      );
      expect(await storedGrants()).toEqual(before);
    }),
  // Each project gets one switched-off user automation (no sweep touches it): B lists B's only.
  "project heartbeats": async () => {
    const heartbeatIds: string[] = [];
    for (const fixture of [a, b]) {
      const heartbeat = await inTenantTransaction(fixture.tenantId, (client) =>
        createHeartbeat(client, {
          projectItemId: fixture.projectItemId,
          name: "Isolation automation",
          rule: { kind: "weekly", days: ["mon", "tue", "wed", "thu", "fri"], at: "08:30" },
          actionId: "noop",
          enabled: false,
          origin: "user",
        }),
      );
      heartbeatIds.push(heartbeat.id);
    }
    const [aHeartbeatId, bHeartbeatId] = heartbeatIds as [string, string];
    const own = await expectExcludesA(
      b.member,
      GET(`/api/projects/${b.projectItemId}/heartbeats`),
      [bHeartbeatId],
      [aHeartbeatId],
    );
    expect(own.text).toContain('"ruleLabel":"');
    const answer = await expectForeign404(b.member, [a.projectItemId], ([id]) => GET(`/api/projects/${id}/heartbeats`));
    expectNoneOf(answer.text, [...a.ids, aHeartbeatId], "project heartbeats");
  },
  // A fresh project of B, so its counts are known without leaning on rows other cases change.
  "project agent summary": async () => {
    const projectItemId = await runInTenant(b.tenantId, () => createTestProjectItem(pool));
    await runInTenant(b.tenantId, async () => {
      await withTransaction(pool, async (client) => {
        await createHeartbeat(client, {
          projectItemId,
          name: "Summary automation",
          rule: { kind: "interval", minutes: 5 },
          actionId: "noop",
          origin: "user",
        });
        await setProjectMcpGrantForAgentPage(client, {
          projectItemId,
          mcpToolRegistrationId: b.mcpToolRegistrationId,
          granted: true,
        });
      });
    });
    const own = await sendOk(b.member, GET(`/api/projects/${projectItemId}/agent-summary`));
    expect(JSON.parse(own)).toEqual({
      hasGuidance: false,
      guidanceUpdatedAt: null,
      grantedToolCount: 1,
      enabledHeartbeatCount: 1,
      attention: { activeDriftFindings: 0, failingHeartbeats: 0, pendingApprovals: 0, needsAttention: false },
    });
    const answer = await expectForeign404(b.member, [a.projectItemId], ([id]) =>
      GET(`/api/projects/${id}/agent-summary`),
    );
    expectNoneOf(answer.text, a.ids, "project agent summary");
  },
  "mcp tool registration reclassify": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.mcpToolRegistrationId], ([id]) =>
        PATCH(`/api/mcp-tool-registrations/${id}`, { requiresApproval: false, riskClass: "read" }),
      );
    }),
  "list mcp servers": async () => {
    await expectExcludesA(b.member, GET("/api/mcp-servers"), [b.mcpServerItemId]);
  },
  // B owns a space, so only A's server or A's space stands between B's copy and A's rows.
  "copy mcp server to space": () =>
    leavesAUnchanged(async () => {
      const newSpace = async (member: Member, name: string): Promise<string> =>
        readString(await sendOk(member, POST("/api/spaces", { name })), "space", "id");
      const [spaceId, spaceOfA] = [await newSpace(b.member, "Copy probe"), await newSpace(a.member, "A's copy probe")];
      const copyOf = (serverId: string | undefined, space = spaceId): Request =>
        POST(`/api/mcp-servers/${serverId}/copy-to-space`, { spaceId: space });

      await expectForeign404(b.member, [a.mcpServerItemId], ([id]) => copyOf(id));
      const foreignSpace = await expectForeignLikeRandom(b.member, [spaceOfA], ([id]) => copyOf(b.mcpServerItemId, id));
      expect(foreignSpace.status).toBe(404);
      // B's own server and only the role in the space: the refusal comes before what is said about the server.
      await expectRolesRefused(["editor", "viewer"], OWNER_REQUIRED, (probe) =>
        copyOf(b.mcpServerItemId, probe.spaceId),
      );
      // B's own server reaches the rule its missing connection breaks.
      const own = await send(b.member, copyOf(b.mcpServerItemId));
      expect(own.status, own.text).toBe(409);
      expect(readString(own.text, "error", "code")).toBe("mcp_server_not_copyable");
    }),
  // The sync would record `syncStatus: "error"` on A's server, which `leavesAUnchanged` reads.
  "mcp server sync": () =>
    leavesAUnchanged(async () => {
      await expectForeign404(b.member, [a.mcpServerItemId], ([id]) => POST(`/api/mcp-servers/${id}/sync`));
    }),

  // --- tenant: databases ---------------------------------------------------------------------
  "list databases": async () => {
    await expectExcludesA(b.member, GET("/api/databases?limit=200"), [b.databaseId, b.targetDatabaseId]);
  },
  "create database": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.itemId], ([parentItemId]) =>
        POST("/api/databases", { name: "Child of a foreign item", parentItemId }),
      );
      const footprint = () =>
        runInTenant(b.tenantId, () =>
          pool.query<{ databases: number; properties: number }>(
            "SELECT (SELECT count(*)::int FROM databases) AS databases, (SELECT count(*)::int FROM properties) AS properties",
          ),
        );
      const before = (await footprint()).rows;
      const foreignAnswer = await expectForeignLikeRandom(b.member, [a.targetDatabaseId], ([targetDatabaseId]) =>
        POST("/api/databases", {
          name: "Foreign target",
          properties: [
            { key: "target", name: "Target", type: "relation", targetDatabaseId, cardinality: "many_to_many" },
          ],
        }),
      );
      expect(foreignAnswer.status).toBeGreaterThanOrEqual(400);
      expect(foreignAnswer.status).toBeLessThan(500);
      expect((await footprint()).rows).toEqual(before);
    }),
  "database detail": async () => {
    await expectForeignLikeRandom(b.member, [a.databaseId], ([id]) => GET(`/api/databases/${id}`));
  },
  "rename database": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.databaseId], ([id]) =>
        PATCH(`/api/databases/${id}`, { name: "Renamed by B" }),
      );
    }),
  "archive database": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.databaseId], ([id]) => DELETE(`/api/databases/${id}`));
    }),
  "restore database": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.archivedDatabaseId], ([id]) =>
        POST(`/api/databases/${id}/restore`, {}),
      );
    }),
  "property catalog": async () => {
    await expectForeignLikeRandom(b.member, [a.databaseId], ([id]) => GET(`/api/databases/${id}/properties`));
  },
  "create property": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.databaseId], ([id]) =>
        POST(`/api/databases/${id}/properties`, { key: "probe", name: "Probe", type: "text" }),
      );
      await expectForeignLikeRandom(b.member, [a.targetDatabaseId], ([targetDatabaseId]) =>
        POST(`/api/databases/${b.databaseId}/properties`, {
          key: "probeRelation",
          name: "Probe relation",
          type: "relation",
          targetDatabaseId,
          cardinality: "many_to_many",
          locked: false,
        }),
      );
    }),
  "property list": async () => {
    await expectForeignLikeRandom(b.member, [a.databaseId], ([id]) => GET(`/api/properties?databaseId=${id}`));
  },
  "property detail": async () => {
    await expectForeignLikeRandom(b.member, [a.propertyId], ([id]) => GET(`/api/properties/${id}`));
  },
  "update property": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.propertyId], ([id]) =>
        PATCH(`/api/properties/${id}`, { name: "Renamed by B" }),
      );
    }),
  "delete property": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.propertyId], ([id]) => DELETE(`/api/properties/${id}`));
    }),
  "add property option": async () => {
    const aTags = await healthTagsPropertyId(a);
    const label = "Isolation add probe";
    await leavesAUnchanged(async () => {
      await expectForeign404(b.member, [aTags], ([id]) => POST(`/api/properties/${id}/options`, { label }));
    });
    // The same request on B's property is served, so the foreign answer is a refusal of A's row.
    const bProperty = await caseOptionPropertyId(b, "Isolation option add");
    const own = await send(b.member, POST(`/api/properties/${bProperty}/options`, { label }));
    expect(own.status, own.text).toBe(201);
    const key = readString(own.text, "key");
    expect(await storedOptions(b, bProperty)).toContainEqual({ key, label });
    const aOptions = await storedOptions(a, aTags);
    expect(aOptions.map((option) => option.key)).not.toContain(key);
    expect(aOptions.map((option) => option.label)).not.toContain(label);
  },
  "update property option": async () => {
    const aTags = await healthTagsPropertyId(a);
    const label = "Isolation rename probe";
    // A seeded option of A's Health records, so a foreign rename would find its target.
    await leavesAUnchanged(async () => {
      await expectForeign404(b.member, [aTags], ([id]) => PATCH(`/api/properties/${id}/options/medication`, { label }));
    });
    // The same kind of request on B's property is served, so the foreign answer is a refusal of A's
    // row.
    const bProperty = await caseOptionPropertyId(b, "Isolation option update");
    const own = await send(b.member, PATCH(`/api/properties/${bProperty}/options/one`, { label }));
    expect(own.status, own.text).toBe(200);
    expect(await storedOptions(b, bProperty)).toEqual([{ key: "one", label }]);
    const aOptions = await storedOptions(a, aTags);
    expect(aOptions).toContainEqual(SEEDED_MEDICATION_OPTION);
    expect(aOptions.map((option) => option.label)).not.toContain(label);
  },
  "remove property option": async () => {
    const aTags = await healthTagsPropertyId(a);
    await leavesAUnchanged(async () => {
      await expectForeign404(b.member, [aTags], ([id]) => DELETE(`/api/properties/${id}/options/medication`));
    });
    expect(await storedOptions(a, aTags)).toContainEqual(SEEDED_MEDICATION_OPTION);
    // The same request on B's property is served, so the foreign answer is a refusal of A's row.
    const bProperty = await caseOptionPropertyId(b, "Isolation option remove");
    const own = await send(b.member, DELETE(`/api/properties/${bProperty}/options/one`));
    expect(own.status, own.text).toBe(204);
    expect(await storedOptions(b, bProperty)).toEqual([]);
  },

  // --- tenant: views -------------------------------------------------------------------------
  "list views": async () => {
    // Curated views only; database-linked ones are listed per database.
    await expectExcludesA(b.member, GET("/api/views?limit=200"), [b.curatedViewId]);
  },
  "view detail": async () => {
    await expectForeignLikeRandom(b.member, [a.viewId], ([id]) => GET(`/api/views/${id}`));
  },
  "create view": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.databaseId], ([id]) =>
        POST(`/api/databases/${id}/views`, { type: "table", name: "Probe" }),
      );
    }),
  "patch view": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.viewId], ([id]) =>
        PATCH(`/api/views/${id}`, { name: "Renamed by B" }),
      );
    }),
  "delete view": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.viewId], ([id]) => DELETE(`/api/views/${id}`));
    }),
  // Position 1 moves A's first curated item behind its second, so a foreign write that landed would
  // change the order.
  "add/reposition curated view item": () =>
    leavesAUnchanged(async () => {
      await curatedItemCases("PUT", { position: 1 });
    }),
  "reorder curated view item": () =>
    leavesAUnchanged(async () => {
      await curatedItemCases("PATCH", { position: 1 });
    }),
  "remove curated view item": () =>
    leavesAUnchanged(async () => {
      await curatedItemCases("DELETE", undefined);
    }),

  // --- tenant: items, queries, relations -----------------------------------------------------
  "create item": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.databaseId], ([id]) =>
        POST(`/api/databases/${id}/items`, { properties: {} }),
      );
    }),
  "item detail": async () => {
    await expectForeignLikeRandom(b.member, [a.itemId], ([id]) => GET(`/api/items/${id}`));
    await expectForeignLikeRandom(b.member, [a.itemId], ([id]) => GET(`/api/items/${id}?include=path`));
  },
  "patch item": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.itemId], ([id]) =>
        PATCH(`/api/items/${id}`, { properties: { [a.propertyKey]: "written by B" }, ifVersion: a.itemVersion }),
      );
    }),
  "set personal values": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.itemId], ([id]) =>
        PUT(`/api/items/${id}/personal`, { values: { [a.propertyKey]: "written by B" } }),
      );
    }),
  "delete item": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.itemId], ([id]) => DELETE(`/api/items/${id}`));
    }),
  "restore item": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.trashedItemId], ([id]) => POST(`/api/items/${id}/restore`, {}));
    }),
  "query database": async () => {
    await expectForeignLikeRandom(b.member, [a.databaseId], ([id]) => POST(`/api/databases/${id}/query`, {}));
    const ownQueries: Array<{ databaseId: string; inTrash: boolean; ownIds: string[] }> = [
      { databaseId: b.databaseId, inTrash: false, ownIds: [b.itemId] },
      { databaseId: b.databaseId, inTrash: true, ownIds: [b.trashedItemId] },
      { databaseId: b.targetDatabaseId, inTrash: false, ownIds: [b.targetItemId] },
      { databaseId: b.targetDatabaseId, inTrash: true, ownIds: [] },
    ];
    for (const { databaseId, inTrash, ownIds } of ownQueries) {
      await expectExcludesA(b.member, POST(`/api/databases/${databaseId}/query`, { inTrash }), ownIds);
    }
  },
  "query view": async () => {
    for (const viewId of [a.viewId, a.curatedViewId]) {
      await expectForeignLikeRandom(b.member, [viewId], ([id]) => POST(`/api/views/${id}/query`, {}));
    }
    for (const viewId of [b.viewId, b.curatedViewId]) {
      await expectExcludesA(b.member, POST(`/api/views/${viewId}/query`, {}), [b.itemId]);
    }
  },
  "create/replace relation": () =>
    leavesAUnchanged(async () => {
      // Metadata A's edge does not carry, so a foreign replace that landed changes it.
      await relationCases("PUT", { metadata: { writtenBy: "B" } });
    }),
  "set relation": () =>
    leavesAUnchanged(async () => {
      const key = `single${randomUUID().replaceAll("-", "")}`;
      await sendOk(
        b.member,
        POST(`/api/databases/${b.databaseId}/properties`, {
          key,
          name: "Single link",
          type: "relation",
          targetDatabaseId: b.targetDatabaseId,
          cardinality: "one_to_one",
          locked: false,
        }),
      );
      await sendOk(b.member, PUT(`/api/items/${b.itemId}/relations/${key}`, { targetItemId: b.targetItemId }));
      const before = await sendOk(b.member, GET(`/api/items/${b.itemId}/relations?propertyKey=${key}`));
      await expectForeignLikeRandom(b.member, [a.targetItemId], ([targetItemId]) =>
        PUT(`/api/items/${b.itemId}/relations/${key}`, { targetItemId }),
      );
      expect(await sendOk(b.member, GET(`/api/items/${b.itemId}/relations?propertyKey=${key}`))).toBe(before);
      await expectForeignLikeRandom(b.member, [a.itemId], ([id]) =>
        PUT(`/api/items/${id}/relations/${key}`, { targetItemId: b.targetItemId }),
      );
    }),
  "unlink value": async () => {
    await expectForeignLikeRandom(b.member, [a.itemId], ([id]) => POST(`/api/items/${id}/links/exampleKey/unlink`));
  },
  "relink value": async () => {
    await expectForeignLikeRandom(b.member, [a.itemId], ([id]) => POST(`/api/items/${id}/links/exampleKey/relink`));
  },
  "delete relation": () =>
    leavesAUnchanged(async () => {
      await relationCases("DELETE", undefined);
    }),
  "list relations": async () => {
    await expectForeignLikeRandom(b.member, [a.itemId], ([id]) => GET(`/api/items/${id}/relations`));
    await expectForeignLikeRandom(b.member, [a.itemId], ([id]) =>
      GET(`/api/items/${id}/relations?propertyKey=${a.relationPropertyKey}`),
    );
  },
  "list related collections": async () => {
    for (const foreignId of [a.itemId, a.targetItemId]) {
      await expectForeignLikeRandom(b.member, [foreignId], ([id]) => GET(`/api/items/${id}/related`));
    }
    await expectExcludesA(b.member, GET(`/api/items/${b.targetItemId}/related`), [b.databaseId]);
  },
  "item delete impact": async () => {
    for (const foreignId of [a.itemId, a.targetItemId]) {
      await expectForeignLikeRandom(b.member, [foreignId], ([id]) => GET(`/api/items/${id}/delete-impact`));
    }
    // Two records of an inline database seeded for this case.
    await runInTenant(b.tenantId, async () => {
      const chokePoint = createChokePoint(pool);
      const inline = await chokePoint.createInlineDatabase({
        name: "Delete impact rows",
        parentItemId: b.targetItemId,
      });
      for (let index = 0; index < 2; index += 1) await chokePoint.createItem({ databaseId: inline.id, properties: {} });
    });
    const own = await expectExcludesA(b.member, GET(`/api/items/${b.targetItemId}/delete-impact`));
    expect(JSON.parse(own.text)).toMatchObject({ subtreeItemCount: 2, subtreePageCount: 0, linksToOwn: [] });
  },
  "count items": async () => {
    // Alone, grouped, with the collection filter, and behind an entry of B's own, where one
    // unresolvable entry fails the whole batch.
    const foreignEntries: Array<(values: readonly string[]) => Record<string, unknown>[]> = [
      ([databaseId]) => [{ databaseId }],
      ([databaseId]) => [{ databaseId, groupBy: a.relationPropertyKey }],
      ([databaseId]) => [{ databaseId, collection: true }],
      ([databaseId]) => [{ databaseId: b.databaseId }, { databaseId }],
    ];
    for (const items of foreignEntries) {
      await expectForeign404(b.member, [a.databaseId], (values) => POST("/api/items/count", { items: items(values) }));
    }
    await expectExcludesA(
      b.member,
      POST("/api/items/count", {
        items: [{ databaseId: b.databaseId, groupBy: b.relationPropertyKey }, { databaseId: b.targetDatabaseId }],
      }),
      [b.databaseId, b.targetDatabaseId, b.targetItemId],
    );
  },
  "database facets": async () => {
    // For a text facet, a relation facet and a path through it, and under a filter with an open
    // filter.
    const present = { type: "is_not_empty", property: a.propertyKey };
    const foreignBodies: Record<string, unknown>[] = [
      { facets: [a.propertyKey] },
      { facets: [a.relationPropertyKey, { path: [a.relationPropertyKey, a.propertyKey] }] },
      { facets: [a.propertyKey], filter: present, extra: { open: present } },
    ];
    for (const body of foreignBodies) {
      await expectForeign404(b.member, [a.databaseId], ([id]) => POST(`/api/databases/${id}/facets`, body));
    }
    await expectExcludesA(
      b.member,
      POST(`/api/databases/${b.databaseId}/facets`, { facets: [b.relationPropertyKey, b.propertyKey] }),
      [b.targetItemId],
    );
  },
  // B's origin read of A's confirmed item answers like a random id and like B's own hand-made item,
  // so the 404 has one body whatever its cause. B's read of its own confirmed item names its own
  // card, Inbox item and person.
  "item origin": async () => {
    interface ConfirmedCapture {
      cardId: string;
      inboxItemId: string;
      companyId: string;
      personId: string;
    }
    const seedConfirmed = async (tenant: TenantFixture, text: string): Promise<ConfirmedCapture> => {
      const seeded = await inTenantTransaction(tenant.tenantId, async (client) => {
        const companies = await moduleDatabase(client, "companies");
        const inboxItemId = await createInboxItem(client, text);
        const envelope = {
          entityKind: "database",
          target: companies.id,
          properties: { name: `${text} company` },
          operations: [
            {
              ref: "company",
              op: "create",
              databaseKey: "companies",
              role: "primary",
              properties: { name: `${text} company` },
            },
            {
              ref: "person",
              op: "create",
              databaseKey: "people",
              role: "secondary",
              properties: { name: `${text} person` },
              relations: { companies: [{ ref: "company" }] },
            },
          ],
        };
        const cardId = await createProposalCard(client, { proposal: envelope });
        await linkProposalSource(client, cardId, inboxItemId);
        return { cardId, inboxItemId };
      });
      await sendOk(tenant.member, POST(`/api/proposals/${seeded.cardId}/confirm`, {}));
      const created = await inTenantTransaction(tenant.tenantId, async (client) => {
        const { rows } = await client.query<{ item_id: string; module: string }>(
          `SELECT o.item_id, d.owner_module_id AS module
             FROM item_origins o JOIN items i ON i.id = o.item_id JOIN databases d ON d.id = i.database_id
            WHERE o.proposal_id = $1`,
          [seeded.cardId],
        );
        return rows;
      });
      const companyId = created.find((row) => row.module === "companies")?.item_id;
      const personId = created.find((row) => row.module === "people")?.item_id;
      if (!companyId || !personId)
        throw new Error(`the confirm wrote no company and person in tenant ${tenant.tenantId}`);
      return { ...seeded, companyId, personId };
    };
    const originPath = (id: string) => `/api/items/${id}/origin`;
    const [own, foreign] = [await seedConfirmed(b, "Origin probe of B"), await seedConfirmed(a, "Origin probe of A")];

    const refused = await expectForeign404(b.member, [foreign.companyId], ([id]) => GET(`/api/items/${id}/origin`));
    expect(refused.text).toContain('"not_found"');
    // No origin row; its answer is the foreign one to the byte.
    const byHand = await send(b.member, GET(originPath(b.itemId)));
    expect(byHand.status).toBe(404);
    expect(byHand.text).toBe(refused.text);

    const answer = await expectExcludesA(
      b.member,
      GET(originPath(own.companyId)),
      [own.cardId, own.inboxItemId, own.personId],
      [foreign.cardId, foreign.inboxItemId, foreign.companyId, foreign.personId],
    );
    expectText(answer.text, ["Origin probe of B person"], ["Origin probe of A"]);
    const foreignOwn = await send(a.member, GET(originPath(foreign.companyId)));
    expect(foreignOwn.status, foreignOwn.text).toBe(200);
    expect(foreignOwn.text).toContain(foreign.cardId);
  },

  // --- tenant: files, exports, account deletion ----------------------------------------------
  "ensure page": async () => {
    const before = await send(a.member, GET(`/api/items/${a.itemId}/page`));
    expect(before.status).toBe(200);
    await expectForeign404(b.member, [a.itemId], ([id]) => PUT(`/api/items/${id}/page`));
    expect(await send(a.member, GET(`/api/items/${a.itemId}/page`))).toEqual(before);
    const own = await send(b.member, PUT(`/api/items/${b.itemId}/page`));
    expect(own.status).toBe(200);
  },
  "get page": async () => {
    await expectForeign404(b.member, [a.itemId], ([id]) => GET(`/api/items/${id}/page`));
    expect((await send(b.member, GET(`/api/items/${b.itemId}/page`))).status).toBe(200);
  },
  "list page changes": async () => {
    const since = encodeURIComponent(new Date(Date.now() - 1_000).toISOString());
    await expectForeign404(b.member, [a.itemId], ([id]) => GET(`/api/items/${id}/page/changes?since=${since}`));
    const created = await send(b.member, POST(`/api/databases/${b.databaseId}/items`, { properties: {} }));
    expect(created.status, created.text).toBe(201);
    const fresh = z.object({ id: z.string() }).parse(JSON.parse(created.text)).id;
    const own = await send(b.member, GET(`/api/items/${fresh}/page/changes?since=${since}`));
    expect(own.status, own.text).toBe(200);
    expect(JSON.parse(own.text)).toEqual([]);
  },
  "read page markdown": async () => {
    await expectForeign404(b.member, [a.itemId], ([id]) => GET(`/api/items/${id}/page.md`));
    const own = await send(b.member, GET(`/api/items/${b.itemId}/page.md`));
    expect(own.status, own.text).toBe(200);
    expectNoneOf(own.text, a.ids, "B's own page.md");
  },
  "replace page markdown": () =>
    leavesAUnchanged(async () => {
      const markdownHeaders = (etag: string) => ({ "Content-Type": "text/markdown", "If-Match": `"${etag}"` });
      // Even with a current-looking token; nothing of A's is written.
      await expectForeign404(b.member, [a.itemId], ([id]) => ({
        method: "PUT",
        path: `/api/items/${id}/page.md`,
        headers: markdownHeaders("A".repeat(43)),
        body: "Foreign text",
      }));
      const fresh = readString(
        await sendOk(b.member, POST(`/api/databases/${b.databaseId}/items`, { properties: {} })),
        "id",
      );
      const read = await send(b.member, GET(`/api/items/${fresh}/page.md`));
      const etag = read.headers.etag?.replaceAll('"', "") ?? "";
      expect(etag).not.toBe("");
      const own = await send(b.member, {
        method: "PUT",
        path: `/api/items/${fresh}/page.md`,
        headers: markdownHeaders(etag),
        body: "Own text",
      });
      expect(own.status, own.text).toBe(200);
      expectNoneOf(own.text, a.ids, "B's own replace");
    }),
  "insert page markdown": () =>
    leavesAUnchanged(async () => {
      await expectForeign404(b.member, [a.itemId], ([id]) =>
        POST(`/api/items/${id}/page/insert`, { placement: "end", markdown: "Foreign text" }),
      );
      const own = await send(
        b.member,
        POST(`/api/items/${b.itemId}/page/insert`, { placement: "end", markdown: "Own text" }),
      );
      expect(own.status, own.text).toBe(200);
      expectNoneOf(own.text, a.ids, "B's own insert");
    }),
  "create subpage": () =>
    leavesAUnchanged(async () => {
      await expectForeign404(b.member, [a.itemId], ([id]) =>
        POST(`/api/items/${id}/page/subpages`, { title: "Foreign subpage" }),
      );
      const own = await send(b.member, POST(`/api/items/${b.itemId}/page/subpages`, { title: "Own subpage" }));
      expect(own.status, own.text).toBe(201);
      expectNoneOf(own.text, a.ids, "B's own subpage");
    }),
  "duplicate page": async () => {
    const foreign = await seedSubpage(a);
    const own = await seedSubpage(b);
    const readForeignHost = () => send(a.member, GET(`/api/items/${foreign.hostItemId}/page`));
    const before = await readForeignHost();
    expect(before.status, before.text).toBe(200);
    await leavesAUnchanged(async () => {
      // So does A's host item, which is not a page at all.
      for (const foreignId of [foreign.pageItemId, a.itemId]) {
        await expectForeign404(b.member, [foreignId], ([id]) => POST(`/api/items/${id}/page/duplicate`));
      }
      const copied = await send(b.member, POST(`/api/items/${own.pageItemId}/page/duplicate`));
      expect(copied.status, copied.text).toBe(201);
      expectNoneOf(copied.text, [...a.ids, foreign.hostItemId, foreign.pageItemId], "B's own duplicate");
    });
    // No copy was placed in it.
    expect(await readForeignHost()).toEqual(before);
  },
  "rename page": async () => {
    const foreign = await seedSubpage(a);
    const own = await seedSubpage(b);
    const readForeign = async (): Promise<Answer[]> => [
      await send(a.member, GET(`/api/items/${foreign.hostItemId}/page`)),
      await send(a.member, GET(`/api/items/${foreign.pageItemId}`)),
    ];
    const before = await readForeign();
    expect(before.map((answer) => answer.status)).toEqual([200, 200]);
    await leavesAUnchanged(async () => {
      // So does A's host item, which is not a page at all.
      for (const foreignId of [foreign.pageItemId, a.itemId]) {
        await expectForeign404(b.member, [foreignId], ([id]) =>
          PATCH(`/api/items/${id}/page/title`, { title: "Foreign title" }),
        );
      }
      const renamed = await send(b.member, PATCH(`/api/items/${own.pageItemId}/page/title`, { title: "Own title" }));
      expect(renamed.status, renamed.text).toBe(200);
      expectNoneOf(renamed.text, [...a.ids, foreign.hostItemId, foreign.pageItemId], "B's own rename");
    });
    // On its item and in the block of its host's page.
    expect(await readForeign()).toEqual(before);
  },
  "convert page block": async () => {
    const foreign = await seedSubpage(a);
    const own = await seedSubpage(b);
    const foreignBlockId = await firstBlockIdOfPage(a.member, foreign.hostItemId);
    const ownBlockId = await firstBlockIdOfPage(b.member, own.hostItemId);
    const readForeign = async (): Promise<Answer[]> => [
      await send(a.member, GET(`/api/items/${foreign.hostItemId}/page`)),
      await send(a.member, GET(`/api/items/${foreign.pageItemId}`)),
    ];
    const before = await readForeign();
    expect(before.map((answer) => answer.status)).toEqual([200, 200]);
    await leavesAUnchanged(async () => {
      await expectForeign404(b.member, [foreign.hostItemId], ([id]) =>
        POST(`/api/items/${id}/page/convert`, { blockId: foreignBlockId, type: "text", confirmedPageCount: 1 }),
      );
      // B learns nothing about A's blocks.
      const refusedBlock = await expectForeignLikeRandom(b.member, [foreignBlockId], ([blockId]) =>
        POST(`/api/items/${own.hostItemId}/page/convert`, { blockId, type: "text", confirmedPageCount: 1 }),
      );
      expect(refusedBlock.status).toBe(400);
      const converted = await send(
        b.member,
        POST(`/api/items/${own.hostItemId}/page/convert`, { blockId: ownBlockId, type: "text", confirmedPageCount: 1 }),
      );
      expect(converted.status, converted.text).toBe(200);
      expectNoneOf(converted.text, [...a.ids, foreign.hostItemId, foreign.pageItemId], "B's own conversion");
    });
    expect(await readForeign()).toEqual(before);
  },
  "restore page version": () =>
    leavesAUnchanged(async () => {
      await expectForeignLikeRandom(b.member, [a.itemId], ([id]) =>
        POST(`/api/items/${id}/page/restore`, { at: new Date(Date.now() - 60 * 1000).toISOString() }),
      );
    }),
  "recording upload": () =>
    leavesAUnchanged(async () => {
      const upload = (content: string): Request => ({
        method: "POST",
        path: "/api/recordings",
        body: content,
        headers: { "Content-Type": "audio/mpeg", "X-Filename": "recording.mp3" },
      });
      const foreign = await send(b.member, upload(a.recordingContent));
      expectNoneOf(foreign.text, a.ids, "recording upload of A's bytes");
      const random = await expectExcludesA(b.member, upload(`ID3 recording ${randomUUID()}`));
      expect(foreign.status).toBe(random.status);
      expect(random.status).toBe(201);
    }),
  "upload file": () =>
    leavesAUnchanged(async () => {
      // The bodies differ by the created ids, so statuses are compared: B uploading bytes A already
      // stored must not be told so.
      const upload = (content: string): Request => ({
        method: "POST",
        path: "/api/files",
        body: content,
        headers: { "Content-Type": "audio/mpeg", "X-Filename": "b.mp3" },
      });
      const foreign = await send(b.member, upload(a.fileContent));
      expectNoneOf(foreign.text, a.ids, "upload of A's bytes");
      const random = await expectExcludesA(b.member, upload(`ID3 audio of ${randomUUID()}`));
      expect(random.status).toBe(201);
      expect(foreign.status, foreign.text).toBe(random.status);
      // Refused before B's body is read.
      const attach = ([target]: readonly string[]): Request => ({
        method: "POST",
        path: "/api/files",
        body: `ID3 attached audio of ${randomUUID()}`,
        headers: {
          "Content-Type": "audio/mpeg",
          "X-Filename": "b.mp3",
          "X-Attach-To-Item": target!,
          "X-Attach-Relation": "projects",
        },
      });
      const attached = await expectForeignLikeRandom(b.member, [a.projectItemId], attach);
      expect(attached.status, attached.text).toBe(404);
    }),
  "upload blob": () =>
    leavesAUnchanged(async () => {
      // B must never be handed A's blob. The status is not compared: an earlier case may already
      // have stored the same bytes in B.
      const upload = (content: string | Buffer): Request => ({
        method: "POST",
        path: "/api/blobs",
        body: content,
        headers: { "Content-Type": "image/png" },
      });
      const foreign = await send(b.member, upload(a.fileContent));
      expectNoneOf(foreign.text, a.ids, "blob upload of A's bytes");
      const random = await expectExcludesA(b.member, upload(pngBytesOf(`image bytes of ${randomUUID()}`)));
      expect(random.status).toBe(201);
      expect(foreign.text).not.toContain(a.blobId);
    }),
  "download blob": async () => {
    await expectForeignLikeRandom(b.member, [a.blobId], ([id]) => GET(`/api/blobs/${id}`));
    // The conditional branches answer 304 with A's ETag and 416 with A's size to A itself, so B
    // naming A's content hash or an unsatisfiable range must still get the plain not-found.
    await expectForeignLikeRandom(b.member, [a.blobId], ([id]) => ({
      method: "GET",
      path: `/api/blobs/${id}`,
      headers: { "If-None-Match": `"${a.blobContentHash}"` },
    }));
    await expectForeignLikeRandom(b.member, [a.blobId], ([id]) => ({
      method: "GET",
      path: `/api/blobs/${id}`,
      headers: { Range: "bytes=999999999-" },
    }));
  },
  "request account export": () =>
    leavesAUnchanged(async () => {
      await expectExcludesA(b.member, POST("/api/account/exports", {}));
    }),
  "list account exports": async () => {
    await expectExcludesA(b.member, GET("/api/account/exports"), [b.exportId]);
  },
  // A's space is the name B's answers must lack: B lists only the space it created, and B's creation adds no member
  // to A's.
  "move item to project": () =>
    leavesAUnchanged(async () => {
      const move = (itemId: string | undefined, projectId: string | null | undefined): Request =>
        POST(`/api/items/${itemId}/move-to-project`, { projectId });
      await sendOk(b.member, move(b.projectItemId, null));
      await expectForeign404(b.member, [a.projectItemId], ([id]) => move(id, null));
      await expectForeign404(b.member, [a.projectItemId], ([id]) => move(b.projectItemId, id));
    }),
  "read project sharing": () =>
    leavesAUnchanged(async () => {
      const own = await sendOk(b.member, GET(`/api/projects/${b.projectItemId}/sharing`));
      expect(JSON.parse(own)).toMatchObject({ sharing: { state: "none", role: "owner" } });
      await expectForeign404(b.member, [a.projectItemId], ([id]) => GET(`/api/projects/${id}/sharing`));
      await expectSharingAccess((id) => GET(`/api/projects/${id}/sharing`), null);
    }),
  "preview project sharing": () =>
    leavesAUnchanged(async () => {
      const projectId = await runInTenant(b.tenantId, () => createTestProjectItem(pool));
      const own = await sendOk(b.member, GET(`/api/projects/${projectId}/sharing/preview`));
      expect(JSON.parse(own)).toMatchObject({ preview: { projectId, blocked: null } });
      await expectForeign404(b.member, [a.projectItemId], ([id]) => GET(`/api/projects/${id}/sharing/preview`));
      await expectSharingAccess((id) => GET(`/api/projects/${id}/sharing/preview`), OWNER_REQUIRED);
    }),
  "share project": () =>
    leavesAUnchanged(async () => {
      const share = { invitations: [{ email: `${randomUUID()}@example.test`, role: "editor" }] };
      await expectForeign404(b.member, [a.projectItemId], ([id]) => POST(`/api/projects/${id}/sharing`, share));
      await expectSharingAccess((id) => POST(`/api/projects/${id}/sharing`, share), OWNER_REQUIRED);
      // The owner's own request goes through: `expectSharingAccess` shares a project of B.
    }),
  "end project sharing": () =>
    leavesAUnchanged(async () => {
      const body = { trash: false };
      const unshared = await send(b.member, POST(`/api/projects/${b.projectItemId}/sharing/end`, body));
      expect(readString(unshared.text, "error", "code")).toBe("project_not_shared");
      await expectForeign404(b.member, [a.projectItemId], ([id]) => POST(`/api/projects/${id}/sharing/end`, body));
      await expectSharingAccess((id) => POST(`/api/projects/${id}/sharing/end`, body), OWNER_REQUIRED);
    }),
  "create space": () =>
    leavesAUnchanged(async () => {
      const answer = await expectExcludesA(b.member, POST("/api/spaces", { name: "B's space" }));
      expect(JSON.parse(answer.text)).toMatchObject({ space: { name: "B's space", role: "owner" } });
    }),
  "list spaces": async () => {
    const created = (name: string, caller: Caller) => sendOk(caller, POST("/api/spaces", { name }));
    const spaceOfA = readString(await created("A's space", a.member), "space", "id");
    const spaceOfB = readString(await created("B's space for the list", b.member), "space", "id");
    const answer = await expectExcludesA(b.member, GET("/api/spaces"), [spaceOfB], [spaceOfA]);
    expect(answer.text).not.toContain("A's space");
  },
  // B names A's space, A's member and A's invitation: every answer is the 404 of an unknown id, and the space's
  // membership, invitation and profile rows stay as they were.
  "update space": () =>
    leavesSpaceOfAUnchanged(async (space) => {
      await expectOwnerOnly(({ spaceId }) => PATCH(`/api/spaces/${spaceId}`, { name: "Renamed" }));
      await expectForeign404(b.member, [space.id], ([id]) => PATCH(`/api/spaces/${id}`, { name: "B renames it" }));
    }),
  "invite to space": () =>
    leavesSpaceOfAUnchanged(async (space) => {
      await expectOwnerOnly(({ spaceId }) =>
        POST(`/api/spaces/${spaceId}/invitations`, { email: `${randomUUID()}@example.test`, role: "editor" }),
      );
      await expectForeign404(b.member, [space.id], ([id]) =>
        POST(`/api/spaces/${id}/invitations`, { email: `${randomUUID()}@example.test`, role: "editor" }),
      );
    }),
  "list space invitations": () =>
    leavesSpaceOfAUnchanged(async (space) => {
      await expectOwnerOnly(({ spaceId }) => GET(`/api/spaces/${spaceId}/invitations`));
      await expectForeign404(b.member, [space.id], ([id]) => GET(`/api/spaces/${id}/invitations`));
    }),
  "revoke space invitation": () =>
    leavesSpaceOfAUnchanged(async (space) => {
      await expectOwnerOnly(({ spaceId, invitationId }) =>
        POST(`/api/spaces/${spaceId}/invitations/${invitationId}/revoke`),
      );
      await expectForeign404(b.member, [space.id, space.invitationId], ([id, invitationId]) =>
        POST(`/api/spaces/${id}/invitations/${invitationId}/revoke`),
      );
    }),
  // B names a project of a space of A's and an item of A's own: the answer of unknown ids, and neither gets a row.
  "list the pages sharings left at a person or company": async () => {
    const own = await sendOk(b.member, GET(`/api/items/${b.itemId}/returned-pages`));
    expect(own).toBe('{"pages":[]}');
    await expectForeign404(b.member, [a.itemId], ([id]) => GET(`/api/items/${id}/returned-pages`));
  },
  "list the places of shared projects": async () => {
    const { projectId } = await projectSharedWithA();
    await sendOk(a.member, PUT(`/api/shared-projects/${projectId}/place`, { areas: [] }));
    expect((await send(a.member, GET("/api/shared-projects/places"))).text).toContain(projectId);
    expectNoneOf((await send(b.member, GET("/api/shared-projects/places"))).text, [projectId], "places");
  },
  "write the place of a shared project": async () => {
    const { projectId } = await projectSharedWithA();
    await sendOk(a.member, PUT(`/api/shared-projects/${projectId}/place`, { areas: [] }));
    await expectForeign404(b.member, [projectId], ([id]) => PUT(`/api/shared-projects/${id}/place`, { areas: [] }));
  },
  "list the copies of the person's records in shared projects": async () => {
    const { projectId } = await projectSharedWithA();
    const itemId = await runInTenant(a.tenantId, async () => {
      const databaseId = await databaseIdFor(a.tenantId, "people");
      return (await createChokePoint(pool).createItem({ databaseId, properties: { name: "Copy probe" } })).id;
    });
    await sendOk(a.member, POST(`/api/shared-projects/${projectId}/copies`, { itemId }));
    expect((await send(a.member, GET("/api/shared-projects/copies"))).text).toContain(itemId);
    expectNoneOf((await send(b.member, GET("/api/shared-projects/copies"))).text, [itemId], "copies");
  },
  "list the person's own links to a shared project": async () => {
    const { projectId } = await projectSharedWithA();
    await sendOk(a.member, GET(`/api/projects/${projectId}/personal-links`));
    await expectForeign404(b.member, [projectId], ([id]) => GET(`/api/projects/${id}/personal-links`));
  },
  // B names a project of a space of A's and an item of A's own: the answer of unknown ids, and neither gets a row.
  "bring a person or company into a shared project": () =>
    leavesAUnchanged(async () => {
      const { spaceId, projectId } = await spaceWithProject(a.member);
      const before = await contentCounts(a.tenantId, spaceId);
      await expectForeign404(b.member, [projectId, a.itemId], ([project, itemId]) =>
        POST(`/api/shared-projects/${project}/copies`, { itemId }),
      );
      expect(await contentCounts(a.tenantId, spaceId)).toEqual(before);
    }),
  "list space members": () =>
    leavesSpaceOfAUnchanged(async (space) => {
      await expectForeign404(b.member, [space.id], ([id]) => GET(`/api/spaces/${id}/members`));
    }),
  "change space member role": () =>
    leavesSpaceOfAUnchanged(async (space) => {
      await expectOwnerOnly(({ spaceId, otherMemberId }) =>
        PATCH(`/api/spaces/${spaceId}/members/${otherMemberId}`, { role: "viewer" }),
      );
      await expectForeign404(b.member, [space.id, a.member.userId], ([id, userId]) =>
        PATCH(`/api/spaces/${id}/members/${userId}`, { role: "viewer" }),
      );
    }),
  "remove space member": () =>
    leavesSpaceOfAUnchanged(async (space) => {
      await expectOwnerOnly(({ spaceId, otherMemberId }) =>
        POST(`/api/spaces/${spaceId}/members/${otherMemberId}/remove`),
      );
      await expectForeign404(b.member, [space.id, a.member.userId], ([id, userId]) =>
        POST(`/api/spaces/${id}/members/${userId}/remove`),
      );
    }),
  "transfer space ownership": () =>
    leavesSpaceOfAUnchanged(async (space) => {
      await expectOwnerOnly(({ spaceId, otherMemberId }) =>
        POST(`/api/spaces/${spaceId}/ownership`, { userId: otherMemberId }),
      );
      await expectForeign404(b.member, [space.id, a.member.userId], ([id, userId]) =>
        POST(`/api/spaces/${id}/ownership`, { userId }),
      );
    }),
  "delete space": () =>
    leavesSpaceOfAUnchanged(async (space) => {
      await expectOwnerOnly(({ spaceId }) => DELETE(`/api/spaces/${spaceId}`, { name: "Role probe" }));
      await expectForeign404(b.member, [space.id], ([id]) =>
        DELETE(`/api/spaces/${id}`, { name: "A's members space" }),
      );
    }),
  "leave space": () =>
    leavesSpaceOfAUnchanged(async (space) => {
      await expectForeign404(b.member, [space.id], ([id]) => POST(`/api/spaces/${id}/leave`));
      const { spaceId } = await spaceWithProject(b.member);
      const leave = POST(`/api/spaces/${spaceId}/leave`);
      await expectRefusedUnchanged(spaceId, leave, [409, "space_owner_cannot_leave"], "the owner");
    }),
  // The invitation B is offered comes from a user of a third tenant; A's invitation, to an address B does not hold, is
  // not in the list, and neither is the name of A's space.
  "list own space invitations": () =>
    leavesSpaceOfAUnchanged(async (space) => {
      const inviter = await signUp(await createTestTenant(adminPool), "member");
      const inviterSpace = readString(
        await sendOk(inviter, POST("/api/spaces", { name: "The third tenant's space" })),
        "space",
        "id",
      );
      await sendOk(inviter, POST(`/api/spaces/${inviterSpace}/invitations`, { email: b.member.email, role: "editor" }));
      const own = await adminPool.query<{ id: string }>(
        "SELECT id FROM space_invitations WHERE tenant_id = $1 AND email = $2",
        [inviterSpace, b.member.email],
      );
      const answer = await expectExcludesA(
        b.member,
        GET("/api/space-invitations"),
        [own.rows[0]?.id ?? ""],
        [space.id, space.invitationId],
      );
      expect(answer.text).not.toContain("A's members space");
    }),
  "accept space invitation": () =>
    leavesSpaceOfAUnchanged(async (space) => {
      await expectForeign404(b.member, [space.invitationId], ([id]) => POST(`/api/space-invitations/${id}/accept`));
    }),
  "decline space invitation": () =>
    leavesSpaceOfAUnchanged(async (space) => {
      await expectForeign404(b.member, [space.invitationId], ([id]) => POST(`/api/space-invitations/${id}/decline`));
    }),
  // What A gains leaves every figure of B's summary where it was; the same rows in B raise B's
  // figures by exactly one each (the spend by its cost), so B's unchanged answers are isolation and
  // not an empty fixture.
  "account summary": async () => {
    const summaryBody = z.strictObject({
      activeSessions: z.number(),
      mailAccountCount: z.number(),
      mailAccountsNeedingReauth: z.array(z.strictObject({ id: z.string(), name: z.string() })),
      trashItems: z.number(),
      trashDatabases: z.number(),
      problemCount: z.number(),
      aiCostMonthUsd: z.number(),
    });
    const request: Request = GET("/api/account/summary");
    const summaryOfB = async (ownIds: readonly string[], idsOfA: readonly string[]) =>
      summaryBody.parse(JSON.parse((await expectExcludesA(b.member, request, ownIds, idsOfA)).text));
    // The extra session is the caller's own second login.
    const gain = async (tenant: TenantFixture, costUsd: number) => {
      const session = await signIn(tenant.member.email, tenant.member.password, "ios");
      const itemId = readString(
        await sendOk(tenant.member, POST(`/api/databases/${tenant.databaseId}/items`, { properties: {} })),
        "id",
      );
      await sendOk(tenant.member, DELETE(`/api/items/${itemId}`));
      const databaseId = readString(
        await sendOk(tenant.member, POST("/api/databases", { name: "Summary probe" })),
        "id",
      );
      await sendOk(tenant.member, DELETE(`/api/databases/${databaseId}`));
      const mailboxId = await mailboxNeedingReauthorization(tenant);
      await inTenantTransaction(tenant.tenantId, (client) =>
        raiseProblem(client, {
          userId: tenant.member.userId,
          category: "agents",
          kind: "agentHeartbeat",
          severity: "warning",
          sourceTable: "project_heartbeats",
          sourceId: tenant.heartbeatId,
          dedupeKey: `agents:account-summary:${tenant.heartbeatId}`,
        }),
      );
      await runInTenant(tenant.tenantId, () =>
        recordTokenGatewayCall(pool, {
          provider: "anthropic",
          model: "isolation-test",
          inputTokens: 1,
          outputTokens: 1,
          costUsd,
        }),
      );
      return { session, itemId, databaseId, mailboxId };
    };
    const signedOutOfB = await mailboxNeedingReauthorization(b);
    const before = await summaryOfB([signedOutOfB], [a.mailboxItemId]);
    expect(before.mailAccountsNeedingReauth.map((mailbox) => mailbox.id)).toContain(signedOutOfB);

    const ofA = await gain(a, 3);
    const afterForeign = await summaryOfB([signedOutOfB], [ofA.mailboxId, ofA.itemId, ofA.databaseId]);
    expect(afterForeign).toEqual(before);
    const summaryOfA = summaryBody.parse(JSON.parse(await sendOk(a.member, request)));
    expect(summaryOfA.mailAccountsNeedingReauth.map((mailbox) => mailbox.id)).toContain(ofA.mailboxId);
    expect(summaryOfA.aiCostMonthUsd).toBeGreaterThanOrEqual(3);
    expect(summaryOfA.trashItems).toBeGreaterThanOrEqual(1);
    expect(summaryOfA.trashDatabases).toBeGreaterThanOrEqual(1);

    const ofB = await gain(b, 5);
    const afterOwn = await summaryOfB([signedOutOfB, ofB.mailboxId], [ofA.mailboxId, ofA.itemId, ofA.databaseId]);
    expect({
      ...afterOwn,
      mailAccountsNeedingReauth: afterOwn.mailAccountsNeedingReauth.map((mailbox) => mailbox.id),
    }).toEqual({
      activeSessions: before.activeSessions + 1,
      mailAccountCount: before.mailAccountCount + 1,
      mailAccountsNeedingReauth: [
        ...before.mailAccountsNeedingReauth.map((mailbox) => mailbox.id),
        ofB.mailboxId,
      ].sort(),
      trashItems: before.trashItems + 1,
      trashDatabases: before.trashDatabases + 1,
      problemCount: before.problemCount + 1,
      aiCostMonthUsd: before.aiCostMonthUsd + 5,
    });
    // Signing out this case's own second sessions leaves the members' sessions as other cases
    // expect.
    for (const [tenant, session] of [
      [a, ofA.session],
      [b, ofB.session],
    ] as const) {
      await sendOk(tenant.member, POST(`/api/auth/sessions/${session.sessionId}/revoke`, {}));
    }
  },
  "download account export": async () => {
    await expectForeignLikeRandom(b.member, [a.exportId], ([id]) => GET(`/api/account/exports/${id}/download`));
  },
  "delete own account": () =>
    leavesAUnchanged(async () => {
      // A's real password is a wrong password for B.
      await expectForeignLikeRandom(b.member, [a.member.password], ([password]) =>
        POST("/api/account/delete", { password }),
      );
    }),
  "update profile": async () => {
    // A third tenant calls it: B's user row is a fixture later cases read.
    const callerTenantId = await createTestTenant(adminPool);
    const caller = await signUp(callerTenantId, "member");
    // `users` is a global identity table, read in the system scope the session lookup uses.
    const userRow = async (userId: string) => {
      const user = await runAsSystem("isolation test user read", () => getUserById(pool, userId));
      if (!user) throw new Error(`no user ${userId}`);
      return user;
    };
    // Read through graphile-worker's public `jobs` view.
    const jobsOf = async (tenantId: string) => {
      return (await workerJobs()).filter((job) => job.key?.includes(tenantId) ?? false);
    };
    const before = {
      users: { a: await userRow(a.member.userId), b: await userRow(b.member.userId) },
      jobs: { a: await jobsOf(a.tenantId), b: await jobsOf(b.tenantId) },
    };
    const patch = (body: unknown): Request => PATCH("/api/account/profile", body);

    // The account comes from the session only.
    const refused = await expectForeignLikeRandom(caller, [a.member.userId], ([userId]) =>
      patch({ locale: "en", userId }),
    );
    expect(refused.status).toBe(400);
    expect((await userRow(caller.userId)).locale).toBe("cs");

    const answer = await send(caller, patch({ locale: "en" }));
    expect(answer.status, answer.text).toBe(200);
    expect(readString(answer.text, "user", "id")).toBe(caller.userId);
    expect(readString(answer.text, "user", "locale")).toBe("en");
    expectNoneOf(answer.text, a.ids, "update profile");
    expect((await userRow(caller.userId)).locale).toBe("en");
    // The search rebuild belongs to the caller's tenant.
    expect((await jobsOf(callerTenantId)).map((job) => job.key)).toEqual([
      expect.stringContaining("item-search-backfill"),
    ]);

    expect({
      users: { a: await userRow(a.member.userId), b: await userRow(b.member.userId) },
      jobs: { a: await jobsOf(a.tenantId), b: await jobsOf(b.tenantId) },
    }).toEqual(before);
    const sessionA = await send(a.member, GET("/api/auth/session"));
    expect(readString(sessionA.text, "user", "locale")).toBe(before.users.a.locale);
    await expectAAccountActive();
  },

  // --- admin ---------------------------------------------------------------------------------
  "admin account list": adminCase("admin account list", "GET", async () => GET("/api/admin/accounts")),
  "admin operations health": adminCase("admin operations health", "GET", async () => GET("/api/admin/health")),
  "admin ai budgets": adminCase("admin ai budgets", "GET", async () => GET("/api/admin/ai-budgets")),
  "admin set ai budget": adminCase("admin set ai budget", "PUT", async () =>
    PUT(`/api/admin/accounts/${adminTarget.userId}/ai-budget`, { dailyCapUsd: 5, monthlyCapUsd: 50 }),
  ),
  "admin suspend account": adminCase("admin suspend account", "POST", async () =>
    POST(`/api/admin/accounts/${adminTarget.userId}/suspend`, {}),
  ),
  "admin reactivate account": adminCase("admin reactivate account", "POST", async () =>
    POST(`/api/admin/accounts/${adminTarget.userId}/reactivate`, {}),
  ),
  "admin change account role": adminCase("admin change account role", "PUT", async () =>
    PUT(`/api/admin/accounts/${adminTarget.userId}/role`, { role: "member" }),
  ),
  "admin create invite": adminCase("admin create invite", "POST", async () =>
    POST("/api/admin/invites", { email: `${randomUUID()}@example.test` }),
  ),
  "admin list invites": adminCase("admin list invites", "GET", async () => GET("/api/admin/invites")),
  "admin revoke invite": adminCase("admin revoke invite", "POST", async () =>
    POST(`/api/admin/invites/${await createInviteAsAdmin()}/revoke`, {}),
  ),
  // A member of a third tenant, so deleting it touches neither A nor B.
  "admin delete account": adminCase("admin delete account", "POST", async () =>
    POST(`/api/admin/accounts/${adminTarget.userId}/delete`, {}),
  ),
};

/** B adds/moves/removes A's item in A's curated view, and A's item in B's own curated view. */
async function curatedItemCases(method: string, body: unknown): Promise<void> {
  await expectForeignLikeRandom(b.member, [a.curatedViewId, a.itemId], ([viewId, itemId]) => ({
    method,
    path: `/api/views/${viewId}/items/${itemId}`,
    body,
  }));
  await expectForeignLikeRandom(b.member, [a.itemId], ([itemId]) => ({
    method,
    path: `/api/views/${b.curatedViewId}/items/${itemId}`,
    body,
  }));
}

/** B links/unlinks A's items through A's relation, and its own item to A's target item. */
async function relationCases(method: string, body: unknown): Promise<void> {
  await expectForeignLikeRandom(b.member, [a.itemId, a.targetItemId], ([itemId, targetItemId]) => ({
    method,
    path: `/api/items/${itemId}/relations/${a.relationPropertyKey}/${targetItemId}`,
    body,
  }));
  await expectForeignLikeRandom(b.member, [a.targetItemId], ([targetItemId]) => ({
    method,
    path: `/api/items/${b.itemId}/relations/${b.relationPropertyKey}/${targetItemId}`,
    body,
  }));
}

interface OwnerProbe {
  label: string;
  ids: string[];
  build: (values: readonly string[]) => Request;
  /** Where the route has a single success answer. */
  status?: number;
  contains?: string[];
  /** Puts A's row back after a probe that changed it. */
  undo?: () => Promise<void>;
}

/** One probe per id the `tenant` cases name, sent as A. */
export function ownerProbes(): OwnerProbe[] {
  const probe = (
    label: string,
    ids: string[],
    outcome: Pick<OwnerProbe, "status" | "contains" | "undo">,
    build: OwnerProbe["build"],
  ): OwnerProbe => ({ label, ids, build, ...outcome });
  return [
    probe("mailbox detail", [a.mailboxItemId], { status: 200 }, ([id]) => GET(`/api/mail/mailboxes/${id}`)),
    probe("mailbox removal impact", [a.mailboxItemId], { status: 200 }, ([id]) =>
      GET(`/api/mail/mailboxes/${id}/removal-impact`),
    ),
    probe("database detail", [a.databaseId], { status: 200 }, ([id]) => GET(`/api/databases/${id}`)),
    probe("archived database detail", [a.archivedDatabaseId], { status: 200 }, ([id]) => GET(`/api/databases/${id}`)),
    probe("property catalog", [a.databaseId], { status: 200, contains: [a.propertyId, a.relationPropertyId] }, ([id]) =>
      GET(`/api/databases/${id}/properties`),
    ),
    probe("property list", [a.databaseId], { status: 200, contains: [a.propertyId] }, ([id]) =>
      GET(`/api/properties?databaseId=${id}`),
    ),
    probe("property detail", [a.propertyId], { status: 200 }, ([id]) => GET(`/api/properties/${id}`)),
    probe("view detail", [a.viewId], { status: 200 }, ([id]) => GET(`/api/views/${id}`)),
    probe("curated view detail", [a.curatedViewId], { status: 200 }, ([id]) => GET(`/api/views/${id}`)),
    probe("item detail", [a.itemId], { status: 200 }, ([id]) => GET(`/api/items/${id}?include=path`)),
    probe("list relations", [a.itemId], { status: 200, contains: [a.targetItemId] }, ([id]) =>
      GET(`/api/items/${id}/relations`),
    ),
    probe("list related collections", [a.targetItemId], { status: 200, contains: [a.databaseId] }, ([id]) =>
      GET(`/api/items/${id}/related`),
    ),
    probe("item delete impact", [a.targetItemId], { status: 200 }, ([id]) => GET(`/api/items/${id}/delete-impact`)),
    probe("count items", [a.databaseId], { status: 200, contains: [a.databaseId, a.targetItemId] }, ([databaseId]) =>
      POST("/api/items/count", { items: [{ databaseId, groupBy: a.relationPropertyKey }] }),
    ),
    probe("database facets", [a.databaseId], { status: 200, contains: [a.targetItemId] }, ([id]) =>
      POST(`/api/databases/${id}/facets`, { facets: [a.relationPropertyKey] }),
    ),
    probe("query database", [a.databaseId], { status: 200, contains: [a.itemId] }, ([id]) =>
      POST(`/api/databases/${id}/query`, {}),
    ),
    probe("query database trash", [a.databaseId], { status: 200, contains: [a.trashedItemId] }, ([id]) =>
      POST(`/api/databases/${id}/query`, { inTrash: true }),
    ),
    probe("query view", [a.viewId], { status: 200, contains: [a.itemId] }, ([id]) =>
      POST(`/api/views/${id}/query`, {}),
    ),
    probe("query curated view", [a.curatedViewId], { status: 200, contains: [a.itemId] }, ([id]) =>
      POST(`/api/views/${id}/query`, {}),
    ),
    probe("download blob", [a.blobId], { status: 200 }, ([id]) => GET(`/api/blobs/${id}`)),
    probe("download blob, matching If-None-Match", [a.blobId], { status: 304 }, ([id]) => ({
      method: "GET",
      path: `/api/blobs/${id}`,
      headers: { "If-None-Match": `"${a.blobContentHash}"` },
    })),
    probe("download blob, unsatisfiable range", [a.blobId], { status: 416 }, ([id]) => ({
      method: "GET",
      path: `/api/blobs/${id}`,
      headers: { Range: "bytes=999999999-" },
    })),
    probe("download account export", [a.exportId], { status: 200 }, ([id]) =>
      GET(`/api/account/exports/${id}/download`),
    ),
    probe("agent run detail", [a.agentRunId], { status: 200 }, ([id]) => GET(`/api/agent-runs/${id}`)),
    probe("agent run steps", [a.agentRunId], { status: 200, contains: [`"stepId":"${a.agentRunEventId}"`] }, ([id]) =>
      GET(`/api/agent-runs/${id}/steps`),
    ),
    probe(
      "project mcp grants",
      [a.projectItemId],
      { status: 200, contains: [a.mcpToolRegistrationId, '"granted":true'] },
      ([id]) => GET(`/api/projects/${id}/mcp-grants`),
    ),
    probe("project agent summary", [a.projectItemId], { status: 200, contains: ['"hasGuidance":'] }, ([id]) =>
      GET(`/api/projects/${id}/agent-summary`),
    ),
    probe("project database grants", [a.projectItemId], { status: 200, contains: [a.databaseId] }, ([id]) =>
      GET(`/api/projects/${id}/database-grants`),
    ),
    probe("project heartbeats", [a.projectItemId], { status: 200 }, ([id]) => GET(`/api/projects/${id}/heartbeats`)),
    // The database's default access, so A's request stores nothing and needs no undo.
    probe("project database grant set", [a.projectItemId, a.databaseId], { status: 200 }, ([project, databaseId]) =>
      PATCH(`/api/projects/${project}/database-grants`, { databaseId, access: "write" }),
    ),
    probe("transcript detail", [a.transcriptItemId], {}, ([id]) => GET(`/api/transcripts/${id}`)),
    probe("transcript speakers", [a.transcriptItemId], {}, ([id]) => GET(`/api/transcripts/${id}/speakers`)),
    probe("transcript speaker candidates", [a.transcriptItemId], { status: 200 }, ([id]) =>
      GET(`/api/transcripts/${id}/speaker-candidates`),
    ),
    // Clearing an unmapped key writes nothing, so no undo is needed.
    probe("transcript speaker assignment", [a.transcriptItemId], { status: 200 }, ([id]) =>
      PUT(`/api/transcripts/${id}/speakers/SPEAKER_00`, { personId: null }),
    ),
    probe("create transcription", [a.fileItemId], {}, ([fileItemId]) => POST("/api/transcriptions", { fileItemId })),
    probe("transcription rerun", [a.transcriptItemId], {}, ([id]) => POST(`/api/transcriptions/${id}/rerun`, {})),
    // The fixture proposal has no status, so A's confirm is refused and writes nothing.
    probe("confirm proposal", [a.proposalItemId], { status: 400 }, ([id]) => POST(`/api/proposals/${id}/confirm`, {})),
    // The fixture proposal is not a transcript card, so A's revise is refused and writes nothing.
    probe("revise proposal", [a.proposalItemId], { status: 400 }, ([id]) =>
      POST(`/api/proposals/${id}/revise`, { message: "Use the other Event" }),
    ),
    // The fixture proposal has no status, so A's edit is refused and writes nothing.
    probe("update proposal values", [a.proposalItemId], { status: 400 }, ([id]) =>
      PATCH(`/api/proposals/${id}/values`, { set: { primary: { name: "Owner edit" } } }),
    ),
    // The fixture proposal has no status, so A's reset is refused and writes nothing.
    probe("reset proposal overrides", [a.proposalItemId], { status: 400 }, ([id]) =>
      POST(`/api/proposals/${id}/reset-overrides`, {}),
    ),
    // The fixture proposal is not an Inbox item card, so A's recompute is refused and writes
    // nothing.
    probe("recompute proposal", [a.proposalItemId], { status: 400 }, ([id]) =>
      POST(`/api/proposals/${id}/recompute`, {}),
    ),
    probe("mint mcp run credential", [a.projectItemId], { status: 201 }, ([projectItemId]) =>
      POST("/api/agent-runs/mcp-credentials", { projectItemId, capabilities: ["core.item.read"] }),
    ),
    probe("project mcp grant toggle", [a.projectItemId, a.mcpToolRegistrationId], { status: 200 }, ([project, tool]) =>
      PATCH(`/api/projects/${project}/mcp-grants/${tool}`, { granted: true }),
    ),
    // The seeded value differs from what B's foreign reclassify sends, so a cross-tenant write
    // would change what A reads.
    probe(
      "mcp tool registration reclassify",
      [a.mcpToolRegistrationId],
      { status: 200, contains: ['"requiresApproval":true'] },
      ([id]) => PATCH(`/api/mcp-tool-registrations/${id}`, { requiresApproval: true }),
    ),
    // The fixture server has no connectionConfig, so A's sync is refused at the connection
    // factory.
    probe("mcp server sync", [a.mcpServerItemId], { status: 502, contains: ['"reason":"invalid_config"'] }, ([id]) =>
      POST(`/api/mcp-servers/${id}/sync`, {}),
    ),
    probe("rename database", [a.databaseId], { status: 200 }, ([id]) =>
      PATCH(`/api/databases/${id}`, { name: "Isolation probe" }),
    ),
    probe("archive database", [a.archivedDatabaseId], {}, ([id]) => DELETE(`/api/databases/${id}`, {})),
    probe(
      "restore database",
      [a.archivedDatabaseId],
      {
        status: 200,
        undo: async () => {
          await sendOk(a.member, DELETE(`/api/databases/${a.archivedDatabaseId}`));
        },
      },
      ([id]) => POST(`/api/databases/${id}/restore`, {}),
    ),
    probe("update property", [a.propertyId], { status: 200 }, ([id]) =>
      PATCH(`/api/properties/${id}`, { name: "Note" }),
    ),
    probe("patch view", [a.viewId], { status: 200 }, ([id]) => PATCH(`/api/views/${id}`, { name: "All rows" })),
    probe("add curated view item", [a.curatedViewId, a.itemId], { status: 200 }, ([view, item]) =>
      PUT(`/api/views/${view}/items/${item}`, { position: 0 }),
    ),
    probe("reorder curated view item", [a.curatedViewId, a.itemId], { status: 200 }, ([view, item]) =>
      PATCH(`/api/views/${view}/items/${item}`, { position: 0 }),
    ),
    probe("set personal values", [a.itemId], { status: 400 }, ([id]) =>
      PUT(`/api/items/${id}/personal`, { values: { [a.propertyKey]: "written by A" } }),
    ),
    probe("patch item", [a.itemId], { status: 200 }, ([id]) =>
      PATCH(`/api/items/${id}`, { properties: {}, ifVersion: a.itemVersion }),
    ),
    probe(
      "restore item",
      [a.trashedItemId],
      {
        status: 200,
        undo: async () => {
          await sendOk(a.member, DELETE(`/api/items/${a.trashedItemId}`));
        },
      },
      ([id]) => POST(`/api/items/${id}/restore`, {}),
    ),
    probe("create/replace relation", [a.itemId, a.targetItemId], { status: 200 }, ([item, target]) =>
      PUT(`/api/items/${item}/relations/${a.relationPropertyKey}/${target}`, {}),
    ),
  ];
}
