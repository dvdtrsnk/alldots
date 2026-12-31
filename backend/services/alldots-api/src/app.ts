import { createRecordingsRequestListener } from "./recordingsHandler.js";
import {
  bindMailAgentRemoteSearch,
  createCollectionMetadataResolver,
  createMailTransportFactory,
  noopPasswordResetMailer,
  resolveModuleRuleKinds,
  type CollectionMetadataResolver,
  type HeartbeatRuleKindRegistry,
} from "@alldots/data";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool } from "pg";
import { CAPABILITY_IDS, withTraceContext, type GenericApplicationPort } from "@alldots/shared";
import { createGenericApplicationService, createGenericOperationGateway } from "@alldots/application";
import type {
  BlobStorageWriter,
  ExternalIdentityProviderRegistry,
  InviteMailer,
  SpaceInvitationMailer,
  PasswordResetMailer,
  ExternalIdentityNoticeMailer,
  EmailChangeMailer,
  loadFullModuleRegistry,
} from "@alldots/data";
import { createMcpRequestListener } from "./mcp/mcpHandler.js";
import {
  createCustomRouteDependencies,
  mountCustomRoutes,
  type CustomRouteDependencies,
} from "./adapter/customRouteMount.js";
import { mountRoutes, type RouteDefinition } from "./adapter/routeTable.js";
import { parseSpaceScopedTarget } from "./adapter/spacePath.js";
import { createSempThreadRoutes } from "./sempThreadsHandler.js";
import { createSempSpeechRequestListener, isMessageSpeechPath } from "./sempSpeechHandler.js";
import type { HttpAiGatewayClientConfig } from "@alldots/ai-gateway-client";
import {
  createAccountExportDownloadListener,
  createAccountRoutes,
  createEmailChangeRequestListener,
  EMAIL_CHANGE_CONFIRM_PATH,
  EMAIL_CHANGE_REQUEST_PATH,
  isAccountExportDownloadPath,
} from "./accountHandler.js";
import { createAdminRoutes } from "./adminHandler.js";
import { createDatabaseRoutes } from "./databasesHandler.js";
import { createItemRoutes } from "./itemsHandler.js";
import { createPageChangesRoutes } from "./pageChangesHandler.js";
import { createSearchRoutes } from "./searchHandler.js";
import { createMentionRoutes } from "./mentionsHandler.js";
import { createPropertyRoutes } from "./propertiesHandler.js";
import { createViewRoutes } from "./viewsHandler.js";
import {
  createMcpAgentPageRequestListener,
  isMcpToolPatchPath,
  isMcpGrantListPath,
  isMcpServerSyncPath,
} from "./mcpAgentPageHandler.js";
import {
  createApprovalRequestsRequestListener,
  isApprovalRequestDecisionPath,
  isApprovalRequestReadPath,
} from "./approvalRequestsHandler.js";
import { createAgentRunRequestListener, isAgentRunReadPath, isAgentRunRetryPath } from "./agentRunHandler.js";
import { createAuthRequestListener } from "./authHandler.js";
import { createNotificationsRequestListener, isNotificationVisitPath } from "./notificationsHandler.js";
import { createSetupRequestListener } from "./setupHandler.js";
import { createInvitationRequestListener } from "./invitationHandler.js";
import { createHealthzRequestListener } from "./healthzHandler.js";
import { createServerInfoRequestListener } from "./serverInfoHandler.js";
import { createSchemaRequestListener } from "./schemaHandler.js";
import { createFilesRequestListener } from "./filesHandler.js";
import { createBlobUploadRequestListener } from "./blobUploadHandler.js";
import { createBlobsRequestListener } from "./blobsHandler.js";
import {
  createPageMarkdownRequestListener,
  createPageReplaceRequestListener,
  createPageInsertRequestListener,
  isPageInsertPath,
  isPageMarkdownPath,
} from "./pageMarkdownHandler.js";
import { createGraphWebhookRequestListener } from "./graphWebhookHandler.js";
import {
  createGoogleCalendarWebhookRequestListener,
  createGraphCalendarWebhookRequestListener,
  GOOGLE_CALENDAR_WEBHOOK_PATH,
  GRAPH_CALENDAR_WEBHOOK_PATH,
} from "./calendarWebhookHandlers.js";
import { createCalendarFeedRequestListener, isCalendarFeedPath, loggablePath } from "./calendarFeedHandler.js";
import { createMailOauthCallbackRequestListener, MAIL_OAUTH_CALLBACK_PATH } from "./mailOauthCallbackHandler.js";
import { sendJson } from "./adapter/http.js";
import { createClientIpThrottle, type ClientIpThrottle } from "./clientIpThrottle.js";
import { createSharedProjectRoutes } from "./sharedProjectsHandler.js";
import { createSpaceRoutes } from "./spacesHandler.js";
import { createSyncConnectRoutes } from "./syncConnectHandler.js";
import { createBatchReadRoutes, type Dispatch } from "./batchReadHandler.js";
import { createProjectSharingRoutes } from "./projectSharingHandler.js";
import { createMoveItemRoutes } from "./moveItemHandler.js";
import { createSpaceMembersRoutes } from "./spaceMembersHandler.js";
import { createMailContentProviders } from "./mailSyncAdapters.js";
import { isAllowedOrigin, isAppleSignInFormPost } from "./originCheck.js";
import { logger } from "./logger.js";

/** A listener that streams its own body or answers non-JSON; with `spaceId` it serves that space's form. */
type ContentListener = (req: IncomingMessage, res: ServerResponse, spaceId?: string) => void;

interface ContentListenerRoute {
  method: string;
  matches: (pathname: string) => boolean;
  listener: ContentListener;
}

/** Methods a browser sends without a same-origin check: they cannot change state. */
const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

export interface AppOptions {
  passwordResetMailer: PasswordResetMailer;
  /**
   * The notices of a linked or unlinked external identity; `serve.ts` passes the password reset's mailer. Absent: every
   * notice fails and is logged (see `AuthRequestListenerOptions`).
   */
  externalIdentityNoticeMailer?: ExternalIdentityNoticeMailer;
  /**
   * The confirmation link and the notice of an email change; `serve.ts` passes the password reset's mailer. Absent:
   * `noopPasswordResetMailer`, whose every send fails and is logged.
   */
  emailChangeMailer?: EmailChangeMailer;
  /** Absent when SMTP is not configured: invitations are still issued, but no mail is sent. */
  inviteMailer?: InviteMailer;
  /** Absent when SMTP is not configured: space invitations are recorded, but no mail is sent. */
  spaceInvitationMailer?: SpaceInvitationMailer;
  appBaseUrl: string;
  setupToken: string;
  /** Every active module's manifest, loaded once at startup. */
  moduleRegistry: Awaited<ReturnType<typeof loadFullModuleRegistry>>;
  blobStorage: BlobStorageWriter;
  /** `GET /api/blobs/:id` also reads from it. Defaults to `blobStorage`. */
  mailAttachmentStorage?: BlobStorageWriter;
  speechGateway?: HttpAiGatewayClientConfig;
  /** Holds the advisory-lock sessions of read-aloud fills, apart from the pool the requests themselves use. */
  speechGuardPool?: Pool;
  maxFileSizeBytes: number;
  /** Login throttling keys on the last `X-Forwarded-For` hop. */
  trustProxy?: boolean;
  /** Google and Microsoft sign-in; absent means neither provider is available. */
  externalIdentityProviders?: ExternalIdentityProviderRegistry;
  /**
   * Absent means the empty container. `createDispatcher` adds its registry provider, and a
   * `throttle` when the container carries none.
   */
  customRouteDependencies?: CustomRouteDependencies;
}

/**
 * In mount order. `__tests__/routeMatrixCoverage.unit.test.ts` reads it to check each route has a
 * `ROUTE_MATRIX` entry.
 */
export function createResourceRouteDefinitions(
  pool: Pool,
  options: AppOptions,
  heartbeatRuleKinds: () => Promise<HeartbeatRuleKindRegistry>,
  genericApplicationService: GenericApplicationPort,
  collectionMetadataResolver: CollectionMetadataResolver,
  /** Serves each entry of `POST /api/batch-read`. */
  dispatchEntry: Dispatch,
  throttle: ClientIpThrottle = createClientIpThrottle(),
): RouteDefinition[] {
  return [
    ...createAccountRoutes(pool, options),
    ...createSpaceRoutes(pool, throttle),
    ...createSharedProjectRoutes(pool),
    ...createSpaceMembersRoutes(pool, options, throttle),
    ...createProjectSharingRoutes(pool, throttle),
    ...createSempThreadRoutes(pool, heartbeatRuleKinds),
    ...createAdminRoutes(pool, options),
    ...createDatabaseRoutes(genericApplicationService, options.moduleRegistry, pool),
    ...createPropertyRoutes(genericApplicationService, options.moduleRegistry),
    ...createViewRoutes(genericApplicationService, pool),
    ...createItemRoutes(genericApplicationService, pool, collectionMetadataResolver),
    ...createMoveItemRoutes(genericApplicationService, pool),
    ...createPageChangesRoutes(genericApplicationService),
    ...createSearchRoutes(genericApplicationService),
    ...createMentionRoutes(pool),
    ...createSyncConnectRoutes(pool, options.moduleRegistry),
    ...createBatchReadRoutes(dispatchEntry),
  ];
}

/**
 * `serve.ts` hands the result to `http.createServer`; the route-matrix tests drive it the same way
 * in-process.
 *
 * Module custom routes are tried first, then the generic resource routes through `mountRoutes`;
 * `mcpAgentPageListener` answers 404 for anything left unmatched. A request in the form
 * `/api/spaces/<id>/api/<rest>` is `/api/<rest>` in that space: only a custom or resource route that declares `space`,
 * and the content listeners (page Markdown, files, recordings, blobs, schema, notification visits, approval requests,
 * agent runs, the MCP tool routes and the download of an export), serve it; anything else answers 404.
 */
export async function createDispatcher(
  pool: Pool,
  options: AppOptions,
): Promise<(req: IncomingMessage, res: ServerResponse) => void> {
  const customRouteDefinitions = await options.moduleRegistry.getCustomRouteDefinitions();
  // Resolved per call, so a module activated or deactivated since the last request is reflected.
  const heartbeatRuleKinds = () => resolveModuleRuleKinds(options.moduleRegistry);
  const callerDependencies = options.customRouteDependencies ?? createCustomRouteDependencies();
  // The custom routes' container also builds the module tools of a human `/mcp` session, so the
  // draft send tool sends through the send route's transports.
  const routeDependencies: CustomRouteDependencies = {
    ...callerDependencies,
    heartbeatRuleKinds,
    // One limiter for this dispatcher's lifetime, so every password connect request counts in the
    // same windows. A caller's own instance is kept.
    throttle: callerDependencies.throttle ?? createClientIpThrottle(),
    // The draft attachment limit of a mailbox without a provider limit is this dispatcher's upload
    // cap, whatever the container carries.
    maxFileSizeBytes: options.maxFileSizeBytes,
    // The on-demand content reads use the sync's provider factories and kept IMAP sessions, built
    // from the container's OAuth clients. A caller's own providers are kept.
    mailContent:
      callerDependencies.mailContent ??
      createMailContentProviders({
        pool,
        oauth: callerDependencies.oauth ?? {},
        ...(callerDependencies.outboundHttp ? { fetchImpl: callerDependencies.outboundHttp } : {}),
        attachmentStorage: options.mailAttachmentStorage ?? options.blobStorage,
        filesStorage: options.blobStorage,
      }),
    // Transports of the mailbox's sync mode, built from the container's OAuth clients. A caller's
    // own `send` is kept.
    mailServerClients: {
      ...callerDependencies.mailServerClients,
      send: callerDependencies.mailServerClients?.send ?? {
        transports: createMailTransportFactory(pool, {
          ...(callerDependencies.oauth?.gmail ? { gmailOAuthClient: callerDependencies.oauth.gmail } : {}),
          ...(callerDependencies.oauth?.msGraph ? { graphOAuthClient: callerDependencies.oauth.msGraph } : {}),
          ...(callerDependencies.outboundHttp ? { fetchImpl: callerDependencies.outboundHttp } : {}),
        }),
        attachmentStorage: {
          files: options.blobStorage,
          mailAttachments: options.mailAttachmentStorage ?? options.blobStorage,
        },
      },
    },
  };
  // The `mail.search` tool of a run (an `/mcp` run credential's call) is built without this container, so it reaches
  // the same provider clients and per-user throttle through this binding; the last dispatcher created binds it.
  bindMailAgentRemoteSearch({ mailContent: routeDependencies.mailContent, throttle: routeDependencies.throttle });
  const dispatchCustomRoute = mountCustomRoutes(pool, customRouteDefinitions, routeDependencies);
  // The one `GenericApplicationPort` per pool, shared by every generic resource route so there is
  // no second write path.
  const collectionMetadataResolver = await createCollectionMetadataResolver(options.moduleRegistry);
  const genericApplicationService = createGenericApplicationService(pool, collectionMetadataResolver);
  const dispatchResourceRoute = mountRoutes(
    pool,
    createResourceRouteDefinitions(
      pool,
      options,
      heartbeatRuleKinds,
      genericApplicationService,
      collectionMetadataResolver,
      dispatch,
      routeDependencies.throttle,
    ),
  );
  // A separate `GenericOperationGateway` for MCP over the same pool, sharing no state with the REST
  // service. `grantedCapabilities` is the schema core module's own: an authenticated MCP session
  // has no project to compute a per-run manifest against.
  const mcpGateway = createGenericOperationGateway(pool, collectionMetadataResolver);
  const registeredModuleCapabilities = await options.moduleRegistry.getCapabilities();
  const mcpGrantedCapabilities = new Set(CAPABILITY_IDS.filter((id) => registeredModuleCapabilities.includes(id)));
  const mcpListener = await createMcpRequestListener(
    pool,
    mcpGateway,
    mcpGrantedCapabilities,
    options.moduleRegistry,
    routeDependencies,
  );
  // Also accepts a scoped run credential, through the same gateway and capability set as `/mcp`.
  const pageInsertListener = createPageInsertRequestListener(
    pool,
    genericApplicationService,
    mcpGateway,
    mcpGrantedCapabilities,
  );
  const pageReplaceListener = createPageReplaceRequestListener(
    pool,
    genericApplicationService,
    mcpGateway,
    mcpGrantedCapabilities,
  );
  const mcpAgentPageListener = createMcpAgentPageRequestListener(pool, routeDependencies.aiGateway);
  const approvalRequestsListener = createApprovalRequestsRequestListener(pool);
  const agentRunListener = createAgentRunRequestListener(pool, options.moduleRegistry);
  // Shared, so an invitation accepted with an external identity and one accepted with a password count against one
  // `invitationAccept` budget per address.
  const authAndInvitationThrottle = createClientIpThrottle();
  const authListener = createAuthRequestListener(pool, {
    passwordResetMailer: options.passwordResetMailer,
    appBaseUrl: options.appBaseUrl,
    trustProxy: options.trustProxy,
    externalIdentityProviders: options.externalIdentityProviders,
    externalIdentityNoticeMailer: options.externalIdentityNoticeMailer,
    clientIpThrottle: authAndInvitationThrottle,
  });
  const notificationsListener = createNotificationsRequestListener(pool);
  const setupListener = createSetupRequestListener(pool, { setupToken: options.setupToken });
  const invitationListener = createInvitationRequestListener(pool, {
    trustProxy: options.trustProxy ?? false,
    clientIpThrottle: authAndInvitationThrottle,
  });
  const healthzListener = createHealthzRequestListener(pool);
  const serverInfoListener = createServerInfoRequestListener();
  const schemaListener = createSchemaRequestListener(pool, options.moduleRegistry);
  const filesListener = createFilesRequestListener(pool, {
    storage: options.blobStorage,
    maxFileSizeBytes: options.maxFileSizeBytes,
  });
  const recordingsListener = createRecordingsRequestListener(pool, {
    storage: options.blobStorage,
    maxFileSizeBytes: options.maxFileSizeBytes,
  });
  const blobUploadListener = createBlobUploadRequestListener(pool, {
    storage: options.blobStorage,
    maxFileSizeBytes: options.maxFileSizeBytes,
  });
  const blobsListener = createBlobsRequestListener(pool, {
    files: options.blobStorage,
    mailAttachments: options.mailAttachmentStorage ?? options.blobStorage,
  });
  const pageMarkdownListener = createPageMarkdownRequestListener(pool, genericApplicationService);
  const speechListener = createSempSpeechRequestListener(
    pool,
    options.blobStorage,
    options.speechGateway,
    options.speechGuardPool,
  );
  const graphWebhookListener = createGraphWebhookRequestListener(pool, { trustProxy: options.trustProxy ?? false });
  // One limiter for both calendar webhooks, so a client address has one budget across them.
  const calendarWebhookOptions = {
    trustProxy: options.trustProxy ?? false,
    clientIpThrottle: createClientIpThrottle(),
  };
  const calendarFeedListener = createCalendarFeedRequestListener(pool);
  const googleCalendarWebhookListener = createGoogleCalendarWebhookRequestListener(pool, calendarWebhookOptions);
  const graphCalendarWebhookListener = createGraphCalendarWebhookRequestListener(pool, calendarWebhookOptions);
  const mailOauthCallbackListener = createMailOauthCallbackRequestListener(pool, {
    trustProxy: options.trustProxy ?? false,
  });
  const accountExportDownloadListener = createAccountExportDownloadListener(pool, { storage: options.blobStorage });
  const emailChangeListener = createEmailChangeRequestListener(pool, {
    mailer: options.emailChangeMailer ?? noopPasswordResetMailer,
    appBaseUrl: options.appBaseUrl,
    trustProxy: options.trustProxy ?? false,
  });

  // Every request mints its own trace id; `AsyncLocalStorage` carries it through the promise chains
  // the matched route starts.
  function dispatch(req: IncomingMessage, res: ServerResponse): void {
    // Node's HTTP parser accepts request targets such as `//` that `new URL` rejects; every handler
    // parses the target against this same base, so refusing them here keeps those parses from throwing.
    if (URL.parse(req.url ?? "/", "http://localhost") === null) {
      sendJson(res, 400, { error: { code: "validation_failed" } });
      return;
    }
    // A page on another origin can send an unsafe request with the session cookie attached, so
    // every such request is checked before routing. Apple's form post is the one exemption.
    if (!SAFE_METHODS.has(req.method ?? "") && !isAllowedOrigin(req) && !isAppleSignInFormPost(req)) {
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      logger.warn({ method: req.method, path: loggablePath(pathname) }, "origin_not_allowed");
      sendJson(res, 403, { error: { code: "origin_not_allowed" } });
      return;
    }
    withTraceContext({}, () => dispatchTraced(req, res));
  }

  // Each listener chooses `read`, `write` or `owner` for its own space form, so the table carries no access of its own.
  const contentListenerRoutes: readonly ContentListenerRoute[] = [
    { method: "GET", matches: isPageMarkdownPath, listener: pageMarkdownListener },
    { method: "PUT", matches: isPageMarkdownPath, listener: pageReplaceListener },
    { method: "POST", matches: isPageInsertPath, listener: pageInsertListener },
    { method: "GET", matches: (pathname) => pathname === "/api/schema", listener: schemaListener },
    { method: "POST", matches: (pathname) => pathname === "/api/files", listener: filesListener },
    { method: "POST", matches: (pathname) => pathname === "/api/recordings", listener: recordingsListener },
    { method: "POST", matches: (pathname) => pathname === "/api/blobs", listener: blobUploadListener },
    { method: "GET", matches: (pathname) => pathname.startsWith("/api/blobs/"), listener: blobsListener },
    { method: "POST", matches: isNotificationVisitPath, listener: notificationsListener },
    { method: "GET", matches: isApprovalRequestReadPath, listener: approvalRequestsListener },
    { method: "PATCH", matches: isApprovalRequestDecisionPath, listener: approvalRequestsListener },
    { method: "GET", matches: isAgentRunReadPath, listener: agentRunListener },
    { method: "POST", matches: isAgentRunRetryPath, listener: agentRunListener },
    { method: "GET", matches: isMcpGrantListPath, listener: mcpAgentPageListener },
    { method: "PATCH", matches: isMcpToolPatchPath, listener: mcpAgentPageListener },
    { method: "POST", matches: isMcpServerSyncPath, listener: mcpAgentPageListener },
    { method: "GET", matches: isAccountExportDownloadPath, listener: accountExportDownloadListener },
  ];

  function dispatchContentListener(req: IncomingMessage, res: ServerResponse, spaceId?: string): boolean {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    const route = contentListenerRoutes.find(
      (candidate) => candidate.method === req.method && candidate.matches(pathname),
    );
    if (!route) return false;
    route.listener(req, res, spaceId);
    return true;
  }

  // Only the custom and resource routes that declare `space` and the content listeners serve a space; every other
  // path, bespoke listeners included, is a 404 in its space form.
  function dispatchInSpace(req: IncomingMessage, res: ServerResponse, spaceId: string | null, target: string): void {
    if (spaceId !== null) {
      req.url = target;
      if (dispatchCustomRoute(req, res, spaceId)) return;
      if (dispatchResourceRoute(req, res, spaceId)) return;
      if (dispatchContentListener(req, res, spaceId)) return;
    }
    sendJson(res, 404, { error: { code: "not_found" } });
  }

  function dispatchTraced(req: IncomingMessage, res: ServerResponse): void {
    const spaceScoped = parseSpaceScopedTarget(req);
    if (spaceScoped !== null) {
      dispatchInSpace(req, res, spaceScoped.spaceId, spaceScoped.target);
      return;
    }
    if (dispatchCustomRoute(req, res)) return;
    if (dispatchResourceRoute(req, res)) return;

    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    if (req.method === "POST" && isMessageSpeechPath(pathname)) {
      speechListener(req, res);
      return;
    }
    if (dispatchContentListener(req, res)) return;
    if (pathname === "/healthz") {
      void healthzListener(req, res);
      return;
    }
    if (pathname === "/api/server-info") {
      serverInfoListener(req, res);
      return;
    }
    // A method other than `GET` is the listener's 405.
    if (pathname === "/api/schema") {
      schemaListener(req, res);
      return;
    }
    if (pathname === "/mcp") {
      void mcpListener(req, res);
      return;
    }
    if (pathname === "/api/approval-requests" || pathname.startsWith("/api/approval-requests/")) {
      void approvalRequestsListener(req, res);
      return;
    }
    if (pathname.startsWith("/api/agent-runs/")) {
      void agentRunListener(req, res);
      return;
    }
    if (pathname.startsWith("/api/auth/")) {
      void authListener(req, res);
      return;
    }
    if (pathname.startsWith("/api/notifications")) {
      void notificationsListener(req, res);
      return;
    }
    if (pathname === "/api/setup") {
      void setupListener(req, res);
      return;
    }
    if (pathname === "/api/invitations/accept") {
      void invitationListener(req, res);
      return;
    }
    if (pathname === EMAIL_CHANGE_REQUEST_PATH || pathname === EMAIL_CHANGE_CONFIRM_PATH) {
      void emailChangeListener(req, res);
      return;
    }
    if (pathname === "/api/mail/graph/webhook") {
      void graphWebhookListener(req, res);
      return;
    }
    if (isCalendarFeedPath(pathname)) {
      calendarFeedListener(req, res);
      return;
    }
    if (pathname === GOOGLE_CALENDAR_WEBHOOK_PATH) {
      googleCalendarWebhookListener(req, res);
      return;
    }
    if (pathname === GRAPH_CALENDAR_WEBHOOK_PATH) {
      graphCalendarWebhookListener(req, res);
      return;
    }
    // The provider's redirect target, served without a session.
    if (pathname === MAIL_OAUTH_CALLBACK_PATH && req.method === "GET") {
      mailOauthCallbackListener(req, res);
      return;
    }
    void mcpAgentPageListener(req, res);
  }

  return dispatch;
}
