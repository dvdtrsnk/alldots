@preconcurrency internal import SharedSDK

// MARK: - Semp
extension SharedScreenModelFactory {

    public func makeSempThread(
        start: SempThreadStart,
        threadId: String?,
        inboxItemId: String?,
        title: String?,
        meta: String?
    ) -> any SempThreadScreenModel {
        SharedSempThreadScreenModel(
            semp.threadViewModel(
                start: start.shared,
                threadId: threadId,
                inboxItemId: inboxItemId,
                title: title,
                meta: meta
            )
        )
    }

    public func makeSempReview(messageId: String, itemId: String) -> any SempReviewScreenModel {
        SharedSempReviewScreenModel(semp.reviewViewModel(messageId: messageId, itemId: itemId))
    }

    public func makeSempChats() -> any SempChatsScreenModel {
        SharedSempChatsScreenModel(semp.chatsViewModel())
    }

    public func makeSempStatus() -> any SempStatusScreenModel {
        SharedSempStatusScreenModel(semp.statusViewModel())
    }

    public func makeSempRun(runId: String, messageId: String?) -> any SempRunScreenModel {
        SharedSempRunScreenModel(semp.runViewModel(runId: runId, messageId: messageId))
    }

    public func makeSempApprovals(approvalId: String?, spaceId: String?) -> any SempApprovalsScreenModel {
        SharedSempApprovalsScreenModel(semp.approvalsViewModel(approvalId: approvalId, spaceId: spaceId))
    }

    public func makeSempProjectAgent(projectId: String) -> any SempProjectAgentScreenModel {
        SharedSempProjectAgentScreenModel(semp.projectAgentViewModel(projectId: projectId))
    }

    public func makeSempBubble() -> any SempBubbleScreenModel {
        SharedSempBubbleScreenModel(semp.bubbleViewModel())
    }
}
