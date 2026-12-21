import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// A conversation as a page. In a tab the chats are beside it, and picking one of them changes the conversation without
/// leaving the page, as in any Mac app with a list; in the panel at the side they are a page of their own.
struct SempThreadPage: View {

    // MARK: - Dependencies
    let models: any ScreenModelFactory
    let showsChats: Bool
    /// Takes the objects given to Semp into the next message, as the bubble of the iPhone app does.
    @StateObject private var bubble: ScreenStore<SempBubbleState, SempBubbleAction, SempBubbleEffect>
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.macPagePlacement)
    private var placement
    @Environment(\.macPageIsActive)
    private var isActive

    // MARK: - Properties
    @AppStorage("macSempChatsShown")
    private var isListShown = true
    @State private var shown: Shown
    @State private var face = SempThreadFace()
    /// What is being written in each conversation this page showed.
    @State private var drafts: [Shown: String] = [:]
    @State private var width: CGFloat = 0
    @State private var focus = 0
    @State private var searchFocus = 0
    @State private var isPickingChat = false

    // MARK: - Shown
    /// The conversation on the page. `turn` tells one new chat from the next.
    private struct Shown: Hashable {

        var place: MacSempPlace
        var turn = 0
    }

    // MARK: - Init
    init(place: MacSempPlace, models: any ScreenModelFactory, showsChats: Bool) {
        self.models = models
        self.showsChats = showsChats
        _bubble = StateObject(wrappedValue: ScreenStore(models.makeSempBubble()))
        _shown = State(initialValue: Shown(place: place))
    }

    // MARK: - Body
    var body: some View {
        HStack(spacing: 0) {
            if isSplit, isListShown {
                chatList.frame(width: SempStyle.listWidth)
                Divider().opacity(0.6)
            }
            conversation
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .overlay(alignment: .top) { SempToast(toast: bubble.state.toast) }
        .dropDestination(for: MacSempDrag.self) { drags, _ in
            drags.forEach { attach($0.target) }
            return !drags.isEmpty
        }
        .observing(bubble) { effect in
            switch effect {
            case .openItemThread(let inboxItemId, let title, let meta):
                show(.item(inboxItemId: inboxItemId, title: title, meta: meta))
            }
        }
        .modifier(SempObjectsIntake(isEnabled: placement == .panel && isActive, take: attach))
        .onChange(of: isActive, initial: true) { _, active in
            guard active else { return }
            focus += 1
            bubble.send(.refresh)
        }
        .macPage(title: face.title, actions: { actions }, menu: { menu })
        .macCommands(commands)
    }
}

// MARK: - Subviews
private extension SempThreadPage {

    /// Whether the page is wide enough for the list beside the conversation.
    var isSplit: Bool { showsChats && (width == 0 || width >= SempStyle.splitWidth) }

    @ViewBuilder var conversation: some View {
        if case .thread(let start, let threadId, let inboxItemId, let title, let meta) = shown.place {
            SempConversation(
                makeModel: { [models] in
                    models.makeSempThread(
                        start: start, threadId: threadId, inboxItemId: inboxItemId, title: title, meta: meta
                    )
                },
                draft: Binding(get: { drafts[shown] ?? "" }, set: { drafts[shown] = $0 }),
                focus: focus,
                attach: attach,
                describe: { face = $0 },
                route: { route($0) }
            )
            .id(shown)
        }
    }

    var chatList: some View {
        SempChatList(
            makeModel: { [models] in models.makeSempChats() },
            selected: face.threadId,
            revision: face.revision,
            searchFocus: searchFocus,
            open: { show(.thread(id: $0.id, title: $0.title)) },
            route: { effect in
                switch effect {
                case .openNewChat: showNewChat()
                case .openApprovals: navigator.follow(.semp(.approvals))
                case .openThread: break
                }
            }
        )
    }

    @ViewBuilder var actions: some View {
        Button(action: toggleChats) {
            Image(systemName: isSplit ? "sidebar.left" : "clock.arrow.trianglehead.counterclockwise.rotate.90")
        }
        .macHelp(Text("semp.history.open", bundle: .module))
        .accessibilityIdentifier(MacSempIdentifiers.history)
        .popover(isPresented: $isPickingChat, arrowEdge: .bottom) { chatList.frame(width: 320, height: 460) }
        Button(action: showNewChat) { Image(systemName: "square.and.pencil") }
            .macHelp(Text("semp.newChat.open", bundle: .module))
            .accessibilityIdentifier(MacSempIdentifiers.newChat)
    }

    @ViewBuilder var menu: some View {
        Button { navigator.follow(.semp(.approvals)) } label: {
            Label { Text(verbatim: approvalsTitle) } icon: { Image(systemName: "checkmark.shield") }
        }
        Button { navigator.follow(.semp(.status)) } label: {
            Label { Text("semp.status.title", bundle: .module) } icon: { Image(systemName: "waveform.path.ecg") }
        }
    }

    var approvalsTitle: String {
        let title = String(localized: "semp.approvals.title", bundle: .module)
        return bubble.state.badge > 0 ? "\(title) (\(bubble.state.badge))" : title
    }

    var commands: [MacCommand] {
        var commands = [
            MacCommand(
                "semp.newChat", title: String(localized: "semp.newChat.open", bundle: .module),
                symbol: "square.and.pencil", shortcut: MacShortcut("o", [.command, .shift]), action: showNewChat
            ),
            MacCommand(
                "semp.approvals", title: String(localized: "semp.approvals.title", bundle: .module),
                symbol: "checkmark.shield"
            ) { navigator.open(.semp(.approvals)) },
            MacCommand(
                "semp.status", title: String(localized: "semp.status.title", bundle: .module),
                symbol: "waveform.path.ecg"
            ) { navigator.open(.semp(.status)) }
        ]
        if showsChats {
            commands.insert(contentsOf: [
                MacCommand(
                    "semp.search", title: String(localized: "semp.chats.search", bundle: .module),
                    symbol: "magnifyingglass", shortcut: MacShortcut("f"), action: searchChats
                ),
                MacCommand(
                    "semp.chats", title: String(localized: "semp.history.open", bundle: .module),
                    symbol: "sidebar.left", shortcut: MacShortcut("s", [.command, .option]),
                    isOn: isListShown, action: toggleChats
                )
            ], at: 1)
        }
        return commands
    }
}

// MARK: - Moving
private extension SempThreadPage {

    func show(_ place: MacSempPlace) {
        isPickingChat = false
        focus += 1
        guard place != shown.place else { return }
        shown = Shown(place: place, turn: shown.turn + 1)
    }

    func showNewChat() {
        focus += 1
        // An empty chat is a new one already.
        guard face.threadId != nil || shown.place != .new else { return }
        shown = Shown(place: .new, turn: shown.turn + 1)
    }

    func toggleChats() {
        if !showsChats {
            navigator.open(.semp(.chats))
        } else if isSplit {
            isListShown.toggle()
        } else {
            isPickingChat.toggle()
        }
    }

    func searchChats() {
        if isSplit { isListShown = true } else { isPickingChat = true }
        // The field has to be there before it can take the focus.
        Task { @MainActor in searchFocus += 1 }
    }

    /// Gives `target` to the next message. Only a chat takes objects, so an item's or a task's thread makes room for the
    /// latest chat; an Inbox item answers with an effect that opens a thread of its own.
    func attach(_ target: SempTarget) {
        if face.type != .chat, target.kind != .inbox { show(.latest) }
        bubble.send(.drop(target))
        focus += 1
    }

    func route(_ effect: SempThreadEffect) {
        switch effect {
        case .openRun(let runId, let messageId):
            navigator.follow(
                .semp(.run(id: runId, messageId: messageId)), plain: placement == .panel ? .current : .peek
            )
        case .openItem(let itemId, let databaseKey): navigator.follow(.item(id: itemId, databaseKey: databaseKey))
        case .openApprovals: navigator.follow(.semp(.approvals))
        case .openStatus: navigator.follow(.semp(.status))
        case .openHistory: toggleChats()
        case .openNewChat: showNewChat()
        }
    }
}

/// Says for a moment what happened to an object given to Semp.
private struct SempToast: View {

    // MARK: - Dependencies
    let toast: SempBubbleToast?
    @Environment(\.accessibilityReduceMotion)
    private var reduceMotion

    // MARK: - Body
    var body: some View {
        ZStack {
            if let toast {
                HStack(spacing: 6) {
                    Image(systemName: toast == .cannotAdd ? "exclamationmark.circle" : "checkmark.circle.fill")
                        .foregroundStyle(toast == .cannotAdd ? Theme.Colors.sempWaiting : Theme.Colors.sempSuccess)
                    text(toast)
                }
                .font(MacTypography.bodyStrong)
                .padding(.horizontal, 12)
                .frame(height: 32)
                .background(Color(light: 0xFFFFFF, dark: 0x2A2B2F), in: .capsule)
                .overlay { Capsule().strokeBorder(Color.primary.opacity(0.1)) }
                .shadow(color: .black.opacity(0.14), radius: 8, y: 3)
                .padding(.top, 8)
                .transition(reduceMotion ? .opacity : .opacity.combined(with: .offset(y: -8)))
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier(MacSempIdentifiers.toast)
            }
        }
        .animation(MacMetrics.animation, value: toast)
        .allowsHitTesting(false)
    }

    private func text(_ toast: SempBubbleToast) -> Text {
        switch toast {
        case .added: Text("semp.bubble.toast.added", bundle: .module)
        case .alreadyAdded: Text("semp.bubble.toast.already", bundle: .module)
        case .cannotAdd: Text("semp.bubble.toast.cannot", bundle: .module)
        case .newThread: Text("semp.bubble.toast.newThread", bundle: .module)
        case .continueThread: Text("semp.bubble.toast.continueThread", bundle: .module)
        }
    }
}
