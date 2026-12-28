// What a chat of a person needs to reach their shared projects, part of the public surface of the package.
export * from "./semp/chatReach.js";
export * from "./semp/untrustedShared.js";
export { findSpaceHandoffCaller } from "./semp/sempSpaceHandoffsStore.js";
export { isItemAllowed, withCarriedReadAllowance } from "./agentGrants/agentRunReadAllowancesStore.js";
export { getDatabaseByKey } from "./chokePoint/databasesStore.js";
export { getPropertyByKey } from "./chokePoint/propertiesStore.js";
export { findSharedMessageRefKeys, readSharedRefContext, resolveSharedHistoryContexts } from "./semp/sempSharedRefs.js";
export {
  claimApprovalRequestExecution,
  releaseApprovalRequestClaim,
  settleStaleApprovalRequestClaim,
} from "./mcp/approvalRequestsStore.js";
export { loadSharedSempReplyTargets } from "./semp/sempReplyTargets.js";
export { resolveSharedHistoryChanges } from "./semp/sempChangeHistory.js";
export { projectSempReplyChanges, type SempReplyChange } from "./semp/sempReplyChanges.js";
