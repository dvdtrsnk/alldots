import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// What the page around a conversation shows of it.
struct SempThreadFace: Equatable {

    var threadId: String?
    var title: String?
    /// Changes when the list of chats has something new to show of this one.
    var revision = 0
    /// Whether it takes objects into the next message.
    var canAttach = true
    /// Whether anything was said in it, also a message that is on its way or failed.
    var hasEntries = false
    /// Whether something in it would be lost with it: a draft, a message on its way or one that failed.
    var hasUnsent = false
}

// MARK: - Revision
extension SempThreadFace {

    /// How much of `entries` is settled: the messages the server has and the replies that came or failed.
    static func revision(of entries: [SempEntry]) -> Int {
        entries.count { $0.delivery == nil && ($0.replyPhase == .done || $0.replyPhase == .failed) }
    }
}

/// A conversation with Semp: the latest chat, a new one, a thread of the history, the thread of an Inbox item or the
/// thread of an automatic task. What the conversation holds and how a message goes out is decided in Kotlin; this view
/// shows it.
struct SempConversation: View {

    // MARK: - Dependencies
    @StateObject private var store: ScreenStore<SempThreadState, SempThreadAction, SempThreadEffect>
    private let focus: Int
    private let toast: SempBubbleToast?
    private let attach: (SempTarget) -> Void
    private let describe: (SempThreadFace) -> Void
    private let route: @MainActor @Sendable (SempThreadEffect) -> Void
    @Environment(\.macPageIsActive)
    private var isActive

    // MARK: - Properties
    @State private var draft = ""
    @State private var mentions: [SempDraftMention] = []
    /// Whether a picked, dropped or pasted file could not be read.
    @State private var isFileUnreadable = false
    @StateObject private var reads = PendingReads()
    @State private var isTargeted = false
    /// The requests for the focus the composer has heard; one that came while the page was not in front is dropped.
    @State private var composerFocus = 0
    @State private var isAtEnd = true
    /// The entry that was first when older ones were asked for; it keeps its place once they are there.
    @State private var firstBeforeOlder: String?

    // MARK: - Init
    init(
        makeModel: @escaping @MainActor () -> any SempThreadScreenModel,
        focus: Int,
        toast: SempBubbleToast?,
        attach: @escaping (SempTarget) -> Void,
        describe: @escaping (SempThreadFace) -> Void,
        route: @escaping @MainActor @Sendable (SempThreadEffect) -> Void
    ) {
        _store = StateObject(wrappedValue: ScreenStore(makeModel()))
        self.focus = focus
        self.toast = toast
        self.attach = attach
        self.describe = describe
        self.route = route
    }

    // MARK: - Body
    var body: some View {
        content
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .observing(store, onEffect: route)
            .onChange(of: face, initial: true) { describe(face) }
            .onChange(of: isActive) { _, active in
                if active { store.send(.refresh) }
            }
            .onChange(of: focus, initial: true) {
                if isActive { composerFocus += 1 }
            }
            .onChange(of: isActive) { _, active in
                // Whoever took the keyboard while the conversation was being read keeps it.
                if !active { composerFocus = 0 }
            }
            .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
                if isActive { store.send(.refresh) }
            }
            .onDrop(of: state.type == .chat ? [.fileURL, .image] : [], isTargeted: $isTargeted) { providers in
                let take = takeFiles
                reads.start {
                    let files = await SempDroppedFiles.read(providers)
                    guard !Task.isCancelled else { return }
                    take(files)
                }
                return true
            }
            .overlay {
                if isTargeted {
                    RoundedRectangle(cornerRadius: MacMetrics.Radius.medium)
                        .strokeBorder(Theme.Colors.appAccent, lineWidth: 2)
                        .fill(Theme.Colors.appAccent.opacity(0.08))
                        .padding(4)
                        .allowsHitTesting(false)
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacSempIdentifiers.thread)
    }
}

// MARK: - Older messages
private extension SempConversation {

    /// What tells that the older messages came, or that they did not.
    struct OlderLoad: Equatable {

        let first: String?
        let isLoading: Bool
    }
}

// MARK: - State
private extension SempConversation {

    var state: SempThreadState { store.state }

    func send(_ action: SempThreadAction) {
        switch action {
        case .decide(let approvalId, _):
            store.write(action) { $0.entries.flatMap(\.approvals).isSendingDecision(on: approvalId) }
        case .revert(let messageId): store.revert(messageId)
        // Nothing in the state tells when these two requests end.
        case .askAgain, .runAgain: store.write(action)
        // Closing the page does not call back a message that is on its way.
        case .send, .resolveUnsent: store.send(action, keepingWhile: \.sending)
        case .retry, .refresh, .toggleRun, .loadOlder, .dismiss, .open, .compose, .closeMentions, .attachFile,
             .retryFile:
            store.send(action)
        }
    }

    var face: SempThreadFace {
        SempThreadFace(
            threadId: state.threadId, title: title,
            revision: SempThreadFace.revision(of: state.entries), canAttach: state.canAttach,
            hasEntries: !state.entries.isEmpty,
            hasUnsent: !draft.isEmpty || !state.files.isEmpty || state.entries.contains { $0.delivery != nil }
        )
    }

    /// Nil until the conversation is read, when the page goes by the name it was opened with.
    var title: String? {
        guard state.phase == .ready else { return nil }
        return switch state.type {
        case .chat:
            state.title ?? (state.entries.isEmpty
                ? String(localized: "semp.newChat.open", bundle: .module)
                : String(localized: "semp.thread.title", bundle: .module))
        case .item: String(localized: "semp.thread.item", bundle: .module)
        case .tick: state.tick?.name ?? state.title ?? String(localized: "semp.thread.tick", bundle: .module)
        }
    }

    /// Gives the files read to the message. It holds neither this view nor `reads`, so that a read which keeps it is
    /// still cancelled with the conversation.
    var takeFiles: @MainActor (Result<[SempPickedFile], Error>) -> Void {
        let store = store
        let isUnreadable = $isFileUnreadable
        return { files in
            switch files {
            case .success(let files):
                isUnreadable.wrappedValue = false
                for file in files {
                    store.send(.attachFile(name: file.name, mimeType: file.mimeType, data: file.data))
                }
            case .failure:
                isUnreadable.wrappedValue = true
            }
        }
    }

    /// The database of every item a reply of this conversation changed, for the links to them.
    var databaseKeys: [String: String] {
        let pairs = state.entries.flatMap(\.changes).compactMap { change in
            change.databaseKey.map { (change.itemId, $0) }
        }
        return Dictionary(pairs) { _, newer in newer }
    }
}

// MARK: - Subviews
private extension SempConversation {

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading:
            MacStatusView(.loading)
        case .failure(let failure):
            SempFailureView(failure: failure) { store.send(.retry) }
        case .ready:
            timeline
                .macPageBar {
                    if let notice = state.notice {
                        SempNoticeBar(notice: notice, send: send).frame(maxWidth: SempStyle.conversationWidth)
                    }
                }
                .macBottomBar { bottomBar }
        }
    }

    var bottomBar: some View {
        GlassEffectContainer(spacing: 0) {
            VStack(spacing: MacMetrics.Spacing.small) {
                if let failure = state.actionFailure { actionFailure(failure) }
                if isFileUnreadable { unreadableFile }
                SempComposer(
                    state: state, draft: $draft, focus: composerFocus, send: send, attach: attach, addFiles: takeFiles,
                    reads: reads, mentions: $mentions
                )
                    .overlay(alignment: .top) {
                        SempToast(toast: toast).offset(y: -MacMetrics.Glass.bar - MacMetrics.Spacing.small)
                    }
            }
        }
        .frame(maxWidth: SempStyle.conversationWidth)
        .padding(.horizontal, 16)
        .padding(.bottom, 14)
    }

    var timeline: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if state.hasOlder { loadOlder }
                    header
                    if state.entries.isEmpty, state.type == .chat { SempEmptyChat(send: send).padding(.top, 56) }
                    entries
                    Color.clear.frame(height: 6).id(Self.end)
                }
                .padding(.horizontal, 24)
                .padding(.top, 16)
                .frame(maxWidth: SempStyle.conversationWidth + 16)
                .frame(maxWidth: .infinity)
            }
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .defaultScrollAnchor(.top, for: .alignment)
            .macEdgeOnceScrolled()
            .onScrollGeometryChange(for: SempTimelinePlace.self) { SempTimelinePlace($0) } action: { old, new in
                if new.followsEnd(since: old, wasAtEnd: isAtEnd, isAnswering: isAnswering) {
                    // The scroll view takes the new height of the bars only after this.
                    Task { proxy.scrollTo(Self.end, anchor: .bottom) }
                } else {
                    isAtEnd = new.isAtEnd
                }
            }
            .onChange(of: state.entries.last?.id) {
                // Somebody who reads further up is not moved by an answer, only by a message of their own.
                guard isAtEnd || state.entries.last?.delivery != nil else { return }
                withAnimation(MacMetrics.animation) { proxy.scrollTo(Self.end, anchor: .bottom) }
            }
            .onChange(of: state.entries.last?.replyPhase) { _, phase in
                // An answer that has just come is read from its beginning.
                guard isAtEnd, phase == .done, let last = state.entries.last, last.role == .assistant else { return }
                withAnimation(MacMetrics.animation) { proxy.scrollTo(last.id, anchor: .top) }
            }
            .onChange(of: OlderLoad(first: state.entries.first?.id, isLoading: state.loadingOlder)) { _, load in
                guard let anchor = firstBeforeOlder, load.first != anchor || !load.isLoading else { return }
                firstBeforeOlder = nil
                if load.first != anchor { proxy.scrollTo(anchor, anchor: .top) }
            }
            .overlay(alignment: .bottom) {
                if !isAtEnd {
                    toEnd { withAnimation(MacMetrics.animation) { proxy.scrollTo(Self.end, anchor: .bottom) } }
                }
            }
        }
    }

    static var end: String { "semp.thread.end" }

    /// Whether the last message is an answer that is still being made.
    var isAnswering: Bool {
        guard let last = state.entries.last, last.role == .assistant else { return false }
        return last.replyPhase == .thinking || last.replyPhase == .working
    }

    var entries: some View {
        let days = SempDays.starts(of: state.entries)
        let keys = databaseKeys
        let spaces = state.entries.flatMap(\.changes).spaceIds
        return ForEach(state.entries) { entry in
            VStack(spacing: 0) {
                if let day = days[entry.id] { dayLine(day) }
                SempEntryView(
                    entry: entry, isLast: entry.id == state.entries.last?.id, isAsking: state.isAsking,
                    databaseKeys: keys, spaceIds: spaces, send: send
                )
            }
            .id(entry.id)
        }
    }

    func dayLine(_ day: Date) -> some View {
        Text(verbatim: SempDays.title(of: day))
            .font(MacTypography.caption.weight(.medium))
            .foregroundStyle(.tertiary)
            .frame(maxWidth: .infinity)
            .padding(.top, 6)
            .padding(.bottom, 16)
            .accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder var header: some View {
        switch state.type {
        case .item: SempSubjectHeader(subject: state.subject).padding(.bottom, 20)
        case .tick:
            if let tick = state.tick { SempTickHeader(tick: tick, send: send).padding(.bottom, 20) }
        case .chat: EmptyView()
        }
    }

    var loadOlder: some View {
        Button {
            firstBeforeOlder = state.entries.first?.id
            store.send(.loadOlder)
        } label: {
            HStack(spacing: 6) {
                if state.loadingOlder { ProgressView().controlSize(.mini) }
                Text("semp.thread.loadOlder", bundle: .module)
            }
        }
        .macButton(.quiet)
        .disabled(state.loadingOlder)
        .frame(maxWidth: .infinity)
        .padding(.bottom, 16)
        .accessibilityIdentifier(MacSempIdentifiers.loadOlder)
    }

    func toEnd(_ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: "arrow.down")
        }
        .macButton(.glassIcon)
        .macHelp(Text("semp.thread.toEnd", bundle: .module))
        .padding(.bottom, 10)
        .accessibilityIdentifier(MacSempIdentifiers.toEnd)
    }

    func actionFailure(_ failure: Failed) -> some View {
        SempBar(color: Theme.Colors.destructive, close: { store.send(.dismiss(.failure)) }, content: {
            Text("semp.action.failed", bundle: .module).font(MacTypography.bodyStrong)
            Text(verbatim: FailureKind.sempMessage(for: failure.kind))
                .font(MacTypography.body)
                .foregroundStyle(.secondary)
        })
        .accessibilityIdentifier(MacSempIdentifiers.actionFailure)
    }
}

// MARK: - Files
private extension SempConversation {

    var unreadableFile: some View {
        SempBar(color: Theme.Colors.destructive, close: { isFileUnreadable = false }, content: {
            Text("semp.attach.unreadable", bundle: .module).font(MacTypography.bodyStrong)
        })
        .accessibilityIdentifier(MacSempIdentifiers.unreadableFile)
    }
}
