import AppKit
import Combine
import CoreKit
import DesignSystem
import MacKit
import QuickLook
import SwiftUI

/// The Inbox: the list of what waits for a decision beside the card that is decided. The keyboard goes through it
/// without the mouse: J and K move, Return processes, Delete discards, and the next card is selected at once.
struct InboxPage: View {

    // MARK: - Dependencies
    @StateObject var desk: InboxDesk
    var draft: InboxCaptureDraft { desk.writing.draft }
    let models: any ScreenModelFactory
    @Environment(\.macNavigator)
    var navigator
    @Environment(\.macPageIsActive)
    private var isActive
    @Environment(\.accessibilityReduceMotion)
    private var reduceMotion

    // MARK: - State
    @AppStorage("inbox.listWidth")
    private var listWidth = Double(InboxColumns.listDefault)
    @AppStorage("inbox.decidedOpen")
    var isDecidedOpen = true
    /// Whether the list and the card take turns.
    @State var isNarrow = false
    @State var isCapturing = false
    /// Whether the last click was in the panel at the side, which then has the keyboard.
    @State var isWorkingAside = false

    /// The person comes back to the app, or the day changed while the page stayed open.
    private static var returns: some Publisher<Notification, Never> {
        let center = NotificationCenter.default
        return center.publisher(for: NSApplication.didBecomeActiveNotification)
            .merge(with: center.publisher(for: .NSCalendarDayChanged).receive(on: DispatchQueue.main))
    }

    // MARK: - Init
    init(models: any ScreenModelFactory) {
        self.models = models
        _desk = StateObject(wrappedValue: InboxDesk(models: models))
    }

    // MARK: - Body
    var body: some View {
        page
            .macPage(title: MacDestination.inbox.kindTitle, actions: { actions })
            .observing(desk.inbox) { effect in
                switch effect {
                case .openItem(let databaseKey, let itemId, nil):
                    navigator.follow(.item(id: itemId, databaseKey: databaseKey), plain: .peek)
                // The Mac has no page of an item of a space.
                case .openItem: break
                }
            }
            .observing(desk.capture) { effect in
                switch effect {
                case .captured: draft.captured()
                case .changed: break
                }
                desk.day.send(.retry)
            }
            .observing(desk.day) { effect in
                switch effect {
                case .openItem(let itemId, let databaseKey, _):
                    navigator.follow(.item(id: itemId, databaseKey: databaseKey), plain: .peek)
                case .openEvent, .openInbox: break
                }
            }
            .onChange(of: isActive) { _, isActive in
                if isActive { readAgain() } else { desk.settle {} }
            }
            // What was captured today is read by the day, which ends while the page stays open.
            .onReceive(Self.returns) { _ in readAgain() }
            .onReceive(NotificationCenter.default.publisher(for: NSApplication.willResignActiveNotification)) { _ in
                desk.drafts.commit()
            }
            .onAppear { InboxWork.shared.open(desk) }
            .onDisappear { InboxWork.shared.close(desk) }
            .background { InboxKeyboardKeeper(keyboard: desk.keyboard) { isWorkingAside = $0 } }
            // The caret is gone from the capture while it is sent; what is typed then is no command of the list.
            .onMacKeyDown(isEnabled: !isWorkingAside && !isCapturing) { take($0) }
            .macCommands(commands)
            .macSempSubject(desk.card?.sempTarget ?? desk.item?.sempTarget)
            .confirmationDialog(
                Text("inbox.confirm.title", bundle: .module),
                isPresented: isPresented(\.confirming),
                presenting: desk.confirming
            ) { card in
                Button { desk.decide(approve: true, cardId: card.id) } label: {
                    Text("inbox.approve", bundle: .module)
                }
                .accessibilityIdentifier(MacInboxIdentifiers.confirmApproval)
                Button(role: .cancel) {} label: { Text("inbox.cancel", bundle: .module) }
            } message: { card in
                Text(verbatim: "\(card.title)\n\(inboxText("inbox.confirm.message"))")
            }
            .confirmationDialog(
                Text("inbox.item.delete.title", bundle: .module),
                isPresented: isPresented(\.deleting),
                presenting: desk.deleting
            ) { item in
                Button(role: .destructive) { desk.delete(item) } label: {
                    Text("inbox.item.delete", bundle: .module)
                }
                .accessibilityIdentifier(MacInboxIdentifiers.itemDeleteConfirm)
                Button(role: .cancel) {} label: { Text("inbox.cancel", bundle: .module) }
            } message: { item in
                Text(verbatim: "\(item.title)\n\(inboxText("inbox.item.delete.message"))")
            }
            .quickLookPreview(shownFile, in: shownFiles)
            .alert(
                Text("inbox.attachment.failed", bundle: .module),
                isPresented: isAttachmentRefused,
                presenting: desk.attachments.failure
            ) { _ in
                Button(role: .cancel) {} label: { Text("inbox.dismiss", bundle: .module) }
            } message: {
                Text(verbatim: $0.kind.macMessage)
            }
            .alert(
                Text("inbox.item.changeFailed", bundle: .module),
                isPresented: isChangeRefused,
                presenting: desk.writing.changeFailure
            ) { _ in
                Button(role: .cancel) {} label: { Text("inbox.dismiss", bundle: .module) }
            } message: {
                Text(verbatim: $0.message)
            }
            .alert(
                Text("inbox.item.changeFailed", bundle: .module),
                isPresented: isFileRefused,
                presenting: desk.writing.fileProblem
            ) { _ in
                Button(role: .cancel) {} label: { Text("inbox.dismiss", bundle: .module) }
            } message: {
                Text(verbatim: $0.message)
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacInboxIdentifiers.page)
    }
}

// MARK: - Subviews
private extension InboxPage {

    @ViewBuilder var page: some View {
        switch desk.state {
        case .loading: MacStatusView(.loading)
        case .failure(let failure): MacStatusView(.failure(failure) { desk.inbox.send(.retry) })
        case .content(let content):
            GeometryReader { proxy in
                let columns = InboxColumns(width: proxy.size.width, listWidth: listWidth)
                self.columns(columns, content: content)
                    .onChange(of: columns.list == nil, initial: true) { _, isNarrow in self.isNarrow = isNarrow }
            }
        }
    }

    @ViewBuilder
    func columns(_ columns: InboxColumns, content: InboxContent) -> some View {
        if let width = columns.list {
            HStack(spacing: 0) {
                list.frame(width: width)
                InboxColumnDivider(width: $listWidth)
                detail(content).frame(maxWidth: .infinity)
            }
        } else if desk.isDetailOpen, desk.selection != nil {
            detail(content, isAlone: true)
        } else {
            list.overlay(alignment: .bottom) { notes(content) }
        }
    }

    var list: some View {
        InboxList(
            desk: desk,
            draft: draft,
            isDecidedOpen: $isDecidedOpen,
            perform: { act, id in perform(act, on: id) },
            onWriting: { isCapturing = $0 }
        )
    }

    func detail(_ content: InboxContent, isAlone: Bool = false) -> some View {
        ZStack {
            Group {
                if let card = desk.card {
                    InboxCardPane(
                        card: card,
                        content: content,
                        desk: desk,
                        models: models,
                        perform: { perform($0, on: .card(card.id)) }
                    )
                } else if let item = desk.item {
                    InboxItemPane(item: item, desk: desk) { perform($0, on: .item(item.id)) }
                } else {
                    empty(content)
                }
            }
            .id(desk.selection)
            .transition(.opacity)
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: desk.selection)
        .macPageBar { if isAlone { backBar } }
        // It stays while the cards change under it: a bar that came with each of them would lose its edge.
        .macBottomBar {
            if let card = desk.card {
                InboxDecisionBar(card: card, content: content, desk: desk, drafts: desk.drafts)
            }
        }
        .overlay(alignment: .bottom) { notes(content) }
        .overlay {
            GeometryReader { proxy in
                sourceForm.position(x: proxy.size.width / 2, y: proxy.size.height * 0.16)
            }
        }
    }

    /// The popover belongs to the place of the detail and not to a row, whose card may arrive while it is open.
    var sourceForm: some View {
        Color.clear
            .frame(width: 1, height: 1)
            .macPopover(item: Binding(get: { desk.editing }, set: { desk.editing = $0 }), width: 380) { edit in
                InboxTextForm(edit: edit, desk: desk).id(edit.id)
            }
    }

    var backBar: some View {
        HStack {
            Button { desk.settle { desk.isDetailOpen = false } } label: {
                Label { Text("inbox.back", bundle: .module) } icon: { Image(systemName: "chevron.left") }
            }
            .macButton(.quiet)
            .accessibilityIdentifier(MacInboxIdentifiers.back)
            Spacer()
        }
        .padding(.horizontal, Self.noteMargin)
        .padding(.vertical, 6)
    }

    func empty(_ content: InboxContent) -> some View {
        MacStatusView(.empty(
            title: Text("inbox.empty.title", bundle: .module),
            message: Text(verbatim: inboxText("inbox.empty.summary", content.handled, content.dropped)),
            symbol: "checkmark"
        ))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacInboxIdentifiers.empty)
    }

    /// Whether the bar that decides the card is under the notes.
    var showsBar: Bool { desk.card != nil && (!isNarrow || desk.isDetailOpen) }

    /// The outcome of the last decision and what went wrong, over the bar of the card.
    func notes(_ content: InboxContent) -> some View {
        VStack(spacing: 8) {
            if let problem = content.problem {
                InboxProblemView(
                    problem: problem, failure: content.problemFailure, changedItem: content.changedItem
                ) {
                    desk.inbox.send(.dismissProblem)
                }
                .frame(maxWidth: 440)
            }
            if !content.kept.isEmpty {
                InboxKeptView(names: content.kept) { desk.inbox.send(.dismissKept) }.frame(maxWidth: 440)
            }
            if desk.isUndoing {
                InboxUndoingView()
            } else if let outcome = desk.outcome {
                InboxOutcomeView(outcome: outcome, desk: desk).id(outcome.id).frame(maxWidth: 520)
            }
        }
        .padding(.horizontal, 28)
        .padding(.bottom, Self.noteMargin + (showsBar ? InboxDecisionBar.height : 0))
        .animation(reduceMotion ? nil : MacMetrics.animation, value: desk.outcome)
        .animation(reduceMotion ? nil : MacMetrics.animation, value: desk.isUndoing)
        .animation(reduceMotion ? nil : MacMetrics.animation, value: content.problem)
        .animation(reduceMotion ? nil : MacMetrics.animation, value: content.kept)
    }

    static var noteMargin: CGFloat { 16 }

    var actions: some View {
        Button { desk.undo() } label: { Image(systemName: "arrow.uturn.backward") }
            .disabled(!desk.canUndo)
            .macHelp(Text("inbox.undo", bundle: .module))
            .accessibilityIdentifier(MacInboxIdentifiers.undo)
    }
}

// MARK: - Bindings
private extension InboxPage {

    var shownFile: Binding<URL?> {
        Binding(get: { desk.attachments.shown }, set: { desk.attachments.shown = $0 })
    }

    var shownFiles: [URL] {
        desk.attachments.urls(of: desk.card?.origin?.attachments ?? desk.item?.attachments ?? [])
    }

    /// Whether what `subject` holds is asked about; closing the question clears it.
    func isPresented<Subject>(_ subject: ReferenceWritableKeyPath<InboxDesk, Subject?>) -> Binding<Bool> {
        Binding(get: { desk[keyPath: subject] != nil }, set: { if !$0 { desk[keyPath: subject] = nil } })
    }

    var isAttachmentRefused: Binding<Bool> {
        Binding(get: { desk.attachments.failure != nil }, set: { if !$0 { desk.attachments.failure = nil } })
    }

    var isFileRefused: Binding<Bool> {
        Binding(get: { desk.writing.fileProblem != nil }, set: { if !$0 { desk.writing.fileProblem = nil } })
    }

    var isChangeRefused: Binding<Bool> {
        Binding(
            get: { desk.writing.changeFailure != nil },
            set: { if !$0 { desk.writing.changeFailure = nil } }
        )
    }
}
