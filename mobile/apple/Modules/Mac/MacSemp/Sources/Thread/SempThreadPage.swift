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
    @Environment(\.macPageContext)
    private var context

    // MARK: - Properties
    @AppStorage("macSempChatsShown")
    private var isListShown = true
    @State private var open: SempOpenChats
    @State private var width: CGFloat = 0
    @State private var focus = 0
    @State private var searchFocus = 0
    @State private var isPickingChat = false
    @State private var isTargeted = false

    // MARK: - Init
    init(place: MacSempPlace, models: any ScreenModelFactory, showsChats: Bool) {
        self.models = models
        self.showsChats = showsChats
        _bubble = StateObject(wrappedValue: ScreenStore(models.makeSempBubble()))
        _open = State(initialValue: SempOpenChats(place))
    }

    // MARK: - Body
    var body: some View {
        HStack(spacing: 0) {
            if isSplit, isListShown {
                chatList.frame(width: SempStyle.listWidth)
                Divider().opacity(0.6)
            }
            conversations
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .dropDestination(for: MacSempDrag.self) { drags, _ in
            drags.forEach { attach($0.target) }
            return !drags.isEmpty
        } isTargeted: { isTargeted = $0 }
        .overlay {
            RoundedRectangle(cornerRadius: MacMetrics.Radius.medium)
                .strokeBorder(Theme.Colors.appAccent, lineWidth: 2)
                .fill(Theme.Colors.appAccent.opacity(0.08))
                .padding(4)
                .opacity(isTargeted ? 1 : 0)
                .allowsHitTesting(false)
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
        .onChange(of: open.front.currentPlace) { _, place in context?.move(to: .semp(place)) }
        .macPage(title: open.front.face.title, actions: { actions }, menu: { menu })
        .macCommands(commands)
    }
}

// MARK: - Subviews
private extension SempThreadPage {

    /// Whether the page is wide enough for the list beside the conversation.
    var isSplit: Bool { showsChats && (width == 0 || width >= SempStyle.splitWidth) }

    var conversations: some View {
        ZStack {
            // In a fixed order, so that bringing one to the front does not move the others.
            ForEach(open.chats.sorted { $0.id < $1.id }) { chat in
                let isFront = chat.id == open.front.id
                conversation(chat)
                    .environment(\.macPageIsActive, isActive && isFront)
                    .opacity(isFront ? 1 : 0)
                    .allowsHitTesting(isFront)
                    .accessibilityHidden(!isFront)
            }
        }
    }

    @ViewBuilder
    func conversation(_ chat: SempOpenChats.Chat) -> some View {
        if case .thread(let start, let threadId, let inboxItemId, let title, let meta) = chat.place {
            SempConversation(
                makeModel: { [models] in
                    models.makeSempThread(
                        start: start, threadId: threadId, inboxItemId: inboxItemId, title: title, meta: meta
                    )
                },
                focus: focus,
                toast: bubble.state.toast,
                attach: attach,
                describe: { open.describe(chat.id, $0) },
                route: { route($0) }
            )
        }
    }

    var chatList: some View {
        SempChatList(
            makeModel: { [models] in models.makeSempChats() },
            selected: open.front.face.threadId,
            revision: open.front.face.revision,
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
        .macPopover(isPresented: $isPickingChat, width: 320) { chatList.frame(height: 460) }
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
        open.show(place)
        focus += 1
    }

    func showNewChat() { show(.new) }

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
        // The search is the first field of the popover, which gets the focus by itself.
        guard isSplit else { return isPickingChat = true }
        guard !isListShown else { return searchFocus += 1 }
        isListShown = true
        Task {
            // A field takes the focus only once it is in the window.
            try? await Task.sleep(for: .milliseconds(120))
            searchFocus += 1
        }
    }

    /// Gives `target` to the next message. A conversation that takes no objects makes room for the latest chat; an
    /// Inbox item answers with an effect that opens a thread of its own.
    func attach(_ target: SempTarget) {
        if !open.front.face.canAttach, target.kind != .inbox { show(.latest) }
        bubble.send(.drop(target))
        focus += 1
    }

    func route(_ effect: SempThreadEffect) {
        switch effect {
        case .openRun(let runId, let messageId, let spaceId):
            navigator.follow(
                .semp(.run(id: runId, messageId: messageId, spaceId: spaceId)),
                plain: placement == .panel ? .current : .peek
            )
        case .openItem(let itemId, let databaseKey, let spaceId):
            navigator.follow(.item(id: itemId, databaseKey: databaseKey, spaceId: spaceId))
        case .showChanges(let itemId, let databaseKey, let spaceId, _):
            navigator.showPage(.item(id: itemId, databaseKey: databaseKey, spaceId: spaceId))
        case .openApprovals: navigator.follow(.semp(.approvals))
        case .openStatus: navigator.follow(.semp(.status))
        case .openHistory: toggleChats()
        case .openNewChat: showNewChat()
        }
    }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.sempThread = { _, _, _, _, _ in
        ScriptedSempThreadScreenModel(state: SempThreadState(
            phase: .ready, threadId: "t1", title: "Plan for today",
            entries: [
                SempEntry(id: "m1", role: .user, text: "What is today?", createdAt: "2026-12-21T08:00:00Z"),
                SempEntry(
                    id: "m2", role: .assistant, text: "Two **meetings** and a call.", canRegenerate: true,
                    createdAt: "2026-12-21T08:00:09Z"
                )
            ]
        ))
    }
    models.sempChats = {
        ScriptedSempChatsScreenModel(state: SempChatsState(phase: .ready, rows: [.preview]))
    }
    models.sempBubble = { ScriptedSempBubbleScreenModel(state: SempBubbleState()) }
    return SempThreadPage(place: .latest, models: models, showsChats: true).frame(width: 960, height: 600)
}
