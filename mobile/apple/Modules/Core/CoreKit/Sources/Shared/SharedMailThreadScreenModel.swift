@preconcurrency internal import SharedSDK

/// The Kotlin `MailThreadViewModel` as a `MailThreadScreenModel`. Releasing the bridge closes the Kotlin ViewModel.
@MainActor
final class SharedMailThreadScreenModel {

    // MARK: - Dependencies
    /// Internal so that CoreKitTests can see what an action did to the Kotlin ViewModel's state.
    let viewModel: SharedSDK.MailThreadViewModel
    private let effectQueue: EffectQueue<MailThreadEffect>
    let lease: SharedViewModelLease

    // MARK: - Init
    init(_ viewModel: SharedSDK.MailThreadViewModel) {
        self.viewModel = viewModel
        effectQueue = EffectQueue(collecting: viewModel.effects, Self.effect)
        lease = SharedViewModelLease { viewModel.close() }
    }

    deinit {
        lease.close()
    }
}

// MARK: - Protocol conformance
extension SharedMailThreadScreenModel: ScreenModel {

    var state: MailThreadState { Self.state(viewModel.state.value) }

    func states() -> AsyncStream<MailThreadState> {
        relay(viewModel.state, buffering: .bufferingNewest(1), Self.state)
    }

    func effects() -> AsyncStream<MailThreadEffect> {
        effectQueue.stream()
    }

    func send(_ action: MailThreadAction) {
        viewModel.onAction(action: Self.action(action))
    }
}

// MARK: - Mapping
// Pure functions between the Kotlin and the Swift values, internal so that CoreKitTests check every branch with
// Kotlin values they build.
extension SharedMailThreadScreenModel {

    static func state(_ state: SharedSDK.MailThreadState) -> MailThreadState {
        MailThreadState(
            phase: phase(state),
            refreshing: state.refreshing,
            subject: state.subject,
            senderName: state.senderName,
            senderAddress: state.senderAddress,
            senderRelationship: state.senderRelationship,
            mailboxNames: state.mailboxNames,
            messageCount: Int(state.messageCount),
            flagged: state.flagged,
            company: MailLinkedValue(state.company),
            project: MailLinkedValue(state.project),
            messages: state.messages.map(message),
            tasks: state.tasks.map(task),
            draft: state.draft.map { MailSempDraft(id: $0.id, body: $0.body, recipients: $0.recipients) },
            sendPhase: MailSendPhase(state.sendPhase),
            sendFailure: state.sendFailure.map(FailureKind.init),
            sendRefusal: state.sendRefusal.map(\.refusal),
            sentFrom: state.sentFrom,
            archivedOrTrashed: state.archivedOrTrashed,
            canReply: state.canReply,
            acting: state.acting,
            creatingTask: state.creatingTask,
            actionFailed: state.actionFailed,
            actionRefusal: state.actionRefusal.map(\.refusal),
            space: MailThreadSpaceState(state.space),
            otherDrafts: state.otherDrafts.map {
                MailThreadDraft(id: $0.id, date: $0.date, toNames: $0.toNames, preview: $0.preview)
            },
            seenIn: state.seenIn
        )
    }

    static func action(_ action: MailThreadAction) -> any SharedSDK.MailThreadAction {
        action.shared
    }

    static func effect(_ effect: any SharedSDK.MailThreadEffect) -> MailThreadEffect {
        switch onEnum(of: effect) {
        case .close: .close
        case .compose(let compose): .compose(MailComposeStart(compose.start))
        case .openTask(let task): .openTask(taskId: task.taskId)
        case .openFile(let file): .openFile(fileItemId: file.fileItemId)
        case .openInSpace(let open): .openInSpace(MailSpaceItem(open.item))
        }
    }

    static func sharedTarget(_ target: MailThreadTarget) -> any SharedSDK.MailThreadTarget {
        target.shared
    }

    private static func phase(_ state: SharedSDK.MailThreadState) -> MailThreadPhase {
        switch state.phase {
        case .loading: .loading
        case .content: .content
        case .error: .failure(state.failure.map(FailureKind.init))
        }
    }

    static func message(_ item: SharedSDK.MailMessageItem) -> MailMessageItem {
        MailMessageItem(
            emailId: item.emailId,
            fromName: item.fromName,
            fromAddress: item.fromAddress,
            own: item.own,
            toNames: item.toNames,
            date: item.date,
            bodyText: item.bodyText,
            preview: item.preview,
            bodyPhase: bodyPhase(item.bodyPhase),
            bodyFailure: item.bodyFailure.map(FailureKind.init),
            bodyUnavailable: item.bodyUnavailable.map(\.unavailable),
            attachments: item.attachments.map(attachment),
            expanded: item.expanded,
            ccNames: item.ccNames,
            bodyHtml: item.bodyHtml,
            remoteImages: remoteImages(item.remoteImages),
            missing: item.missing.map(ProjectMailMissing.init)
        )
    }

    private static func remoteImages(_ images: SharedSDK.MailRemoteImages) -> MailRemoteImages {
        switch images {
        case .none: .none
        case .blocked: .blocked
        case .loading: .loading
        case .shown: .shown
        case .failed: .failed
        }
    }

    private static func bodyPhase(_ phase: SharedSDK.MailBodyPhase) -> MailBodyPhase {
        switch phase {
        case .ready: .ready
        case .remote: .remote
        case .loading: .loading
        case .failed: .failed
        }
    }

    private static func attachment(_ item: SharedSDK.MailAttachmentItem) -> MailAttachmentItem {
        MailAttachmentItem(
            attachmentId: item.attachmentId,
            filename: item.filename,
            contentType: item.contentType,
            byteSize: item.byteSize,
            project: MailLinkedValue(item.project),
            fileItemId: item.fileItemId,
            savePhase: savePhase(item.savePhase),
            saveFailure: item.saveFailure.map(FailureKind.init),
            saveUnavailable: item.saveUnavailable.map(\.unavailable),
            spaceCopies: Dictionary(
                uniqueKeysWithValues: item.spaceCopies.map { (MailSpaceProjectRef($0.key), spaceCopy($0.value)) }
            )
        )
    }

    private static func spaceCopy(_ copy: SharedSDK.MailAttachmentCopy) -> MailAttachmentCopy {
        MailAttachmentCopy(
            phase: savePhase(copy.phase),
            item: copy.item.map(MailSpaceItem.init),
            failure: copy.failure.map(MailSpaceFailure.init)
        )
    }

    private static func savePhase(_ phase: SharedSDK.MailAttachmentSavePhase) -> MailAttachmentSavePhase {
        switch phase {
        case .idle: .idle
        case .saving: .saving
        case .saved: .saved
        case .failed: .failed
        }
    }

    static func task(_ item: SharedSDK.MailTaskItem) -> MailTaskItem {
        MailTaskItem(
            id: item.id,
            name: item.name,
            date: item.date,
            done: item.done,
            project: MailLinkedValue(item.project),
            peopleNames: item.peopleNames,
            peopleLink: item.peopleLink.map(MailLinkInfo.init)
        )
    }
}

// MARK: - Actions
extension MailThreadAction {

    var shared: any SharedSDK.MailThreadAction {
        switch self {
        case .retry: SharedSDK.MailThreadActionRetry.shared
        case .refresh: SharedSDK.MailThreadActionRefresh.shared
        case .reload: SharedSDK.MailThreadActionReload.shared
        case .toggleMessage(let id): SharedSDK.MailThreadActionToggleMessage(emailId: id)
        case .loadBody(let id, let remoteImages):
            SharedSDK.MailThreadActionLoadBody(emailId: id, remoteImages: remoteImages)
        case .markUnread: SharedSDK.MailThreadActionMarkUnread.shared
        case .saveAttachment(let emailId, let attachmentId):
            SharedSDK.MailThreadActionSaveAttachment(emailId: emailId, attachmentId: attachmentId)
        case .copyAttachment(let emailId, let attachmentId, let project):
            SharedSDK.MailThreadActionCopyAttachment(
                emailId: emailId,
                attachmentId: attachmentId,
                project: project.shared
            )
        case .space(let action): SharedSDK.MailThreadActionSpace(action: action.shared)
        case .toggleFlag: SharedSDK.MailThreadActionToggleFlag.shared
        case .move(let move): SharedSDK.MailThreadActionMove(to: move.shared)
        case .showDraft(let id): SharedSDK.MailThreadActionShowDraft(draftId: id)
        case .sendDraft(let body): SharedSDK.MailThreadActionSendDraft(body: body)
        case .addTask: SharedSDK.MailThreadActionAddTask.shared
        case .editDraft(let body): SharedSDK.MailThreadActionEditDraft(body: body)
        case .open(let target): SharedSDK.MailThreadActionOpen(target: target.shared)
        case .dismissFailure: SharedSDK.MailThreadActionDismissFailure.shared
        }
    }
}

// MARK: - Targets
extension MailThreadTarget {

    var shared: any SharedSDK.MailThreadTarget {
        switch self {
        case .reply(let mode): SharedSDK.MailThreadTargetReply(mode: mode.shared)
        case .task(let id): SharedSDK.MailThreadTargetTask(taskId: id)
        case .file(let id): SharedSDK.MailThreadTargetFile(fileItemId: id)
        case .inSpace(let item): SharedSDK.MailThreadTargetInSpace(item: item.shared)
        }
    }
}

// MARK: - Missing text
extension ProjectMailMissing {

    init(_ missing: SharedSDK.ProjectMailMissing) {
        switch missing {
        case .pending: self = .pending
        case .mailboxUnavailable: self = .mailboxUnavailable
        case .reauthorizationRequired: self = .reauthorizationRequired
        case .messageNotFound: self = .messageNotFound
        case .providerUnreachable: self = .providerUnreachable
        case .attachmentTooLarge: self = .attachmentTooLarge
        }
    }
}
