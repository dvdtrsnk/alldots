import CoreKit
import DesignSystem
import ItemMoves
import MacKit
import SwiftUI

/// The details of a task or an event as a page: its title, its properties as lines that are edited in place, a task's
/// subtasks, the note, a task's page, the attachments and what happened to it. An event has a second side, its page
/// with the notes, recordings and tasks. It shows in the peek beside a list, in a tab, and without a header inside
/// another area.
struct ItemDetailsPage: View {

    // MARK: - Side
    enum Side: Hashable, CaseIterable {

        case details, page
    }

    // MARK: - Dependencies
    let kind: ItemKind
    let itemId: String
    /// The tenant the item is in; `nil` for the person's own.
    let spaceId: String?
    let models: any ScreenModelFactory
    @StateObject var session: ItemDetailsSession
    @Environment(\.macNavigator)
    var navigator
    @Environment(\.macPagePlacement)
    var placement
    @Environment(\.macPages)
    private var pages
    @Environment(\.accessibilityReduceMotion)
    private var reduceMotion

    // MARK: - State
    @State var titleHasFocus = false
    @State var placeHasFocus = false
    @State var noteHasFocus = false
    @State var isConfirmingDelete = false
    /// The change of the invitees that waits for the choice between this event and all events.
    @State var pendingInvitees: InviteeChange?
    @State var isInviting = false
    /// The invitees the picker confirmed, asked for once it closed.
    @State var confirmedInvite: InviteeChange?
    @State var showsAllInvited = false
    @State var showsHistory = false
    @State var openEditor: Editor?
    /// Whom the item had when the choice of its assignees opened, which the change names.
    @State var assigneesShown: [String] = []
    @State private var side = Side.details
    @State private var gutter: CGFloat = 0
    /// The sides shown so far; each is made when it is first shown and then stays as it was.
    @State private var made: Set<Side> = [.details]

    /// The popover of a property.
    enum Editor: Hashable {

        case date, lastDay, repeats, seriesEnd, project, people, assignees
    }

    // MARK: - Init
    init(kind: ItemKind, itemId: String, spaceId: String? = nil, models: any ScreenModelFactory) {
        self.kind = kind
        self.itemId = itemId
        self.spaceId = spaceId
        self.models = models
        _session = StateObject(wrappedValue: ItemDetailsSession(
            models.content(in: spaceId).makeItemDetails(kind: kind, itemId: itemId)
        ))
    }

    // MARK: - Body
    var body: some View {
        content
            .macPage(
                title: state.phase == .content ? state.title : nil,
                breadcrumb: breadcrumb,
                actions: { headerActions },
                menu: { headerMenu }
            )
            .macCommands(commands)
            .macSempSubject(state.phase == .content ? sempTarget : nil)
            .confirmationDialog(
                Text(verbatim: ItemDeletion.title(of: state)),
                isPresented: $isConfirmingDelete,
                titleVisibility: .visible,
                actions: { deleteButtons },
                message: { Text(verbatim: ItemDeletion.impact(of: state)) }
            )
            .inviteeChangeScope($pendingInvitees, send: send)
            // On a view of its own: of two dialogs on one view only one would show.
            .background {
                Color.clear.itemMoveQuestion(
                    state.move,
                    isReady: openEditor == nil && !isConfirmingDelete && pendingInvitees == nil,
                    confirm: {
                        // What was typed is written first; the details take no change once the item moves.
                        ItemDetailsSession.Field.allCases.forEach(session.leave)
                        send(.confirmMove)
                    },
                    dismiss: { send(.dismissMove) }
                )
            }
            .background {
                Color.clear.bringQuestion(
                    state.bring,
                    isReady: openEditor == nil && !isConfirmingDelete && pendingInvitees == nil,
                    confirm: { send(.confirmBring) },
                    onlyMe: { send(.linkOnlyForMe) },
                    cancel: { send(.dismissBring) }
                )
            }
            // The page asks, so the picker the choice was made in closes.
            .onChange(of: state.bring != nil) { _, asks in if asks { openEditor = nil } }
            .observing(session.store) { handle($0) }
            // A field is left by Return, by a click beside it and by the keyboard moving on; each ends its focus.
            .onChange(of: titleHasFocus) { _, focused in if !focused { session.leave(.title) } }
            .onChange(of: placeHasFocus) { _, focused in if !focused { session.leave(.place) } }
            .onChange(of: noteHasFocus) { _, focused in if !focused { session.leave(.privateNote) } }
            .holdsScreen(
                titleHasFocus || placeHasFocus || noteHasFocus || !session.drafts.isEmpty || state.askingScope
                    || isConfirmingDelete
            )
            .background { WindowReader { session.window = $0 }.accessibilityHidden(true) }
            .onAppear { session.resume() }
            .macSavesBeforeEnd { session.save() }
            .onDisappear { session.finish() }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacTasksIdentifiers.details)
    }
}

// MARK: - Content
private extension ItemDetailsPage {

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading: MacStatusView(.loading)
        case .failure(let failure): MacStatusView(.failure(failure) { send(.retry) })
        case .content:
            ZStack {
                if made.contains(.details) { layer(.details) { details } }
                if made.contains(.page) {
                    layer(.page) { MacEmbeddedPage(.meeting(eventId: itemId, spaceId: spaceId)) }
                }
            }
            .overlay(alignment: .bottom) { notice }
            .macPageBar { if hasPage { sideSwitch } }
            .macBottomBar { answerBar }
            .holdsScrollBarGutter()
        }
    }

    /// Whether the event has its page beside its details, which another area shows.
    var hasPage: Bool {
        isEvent && placement != .embedded && pages?.view(for: .meeting(eventId: itemId, spaceId: spaceId)) != nil
    }

    /// `content`, in front while `shown` is the side, and hidden from the pointer and accessibility while it is not.
    func layer(_ shown: Side, @ViewBuilder content: () -> some View) -> some View {
        content()
            .opacity(side == shown ? 1 : 0)
            .allowsHitTesting(side == shown)
            .accessibilityHidden(side != shown)
    }

    var sideSwitch: some View {
        Picker(selection: Binding(get: { side }, set: show)) {
            Text("details.title", bundle: .module).tag(Side.details)
            Text("details.eventPage", bundle: .module).tag(Side.page)
        } label: {
            Text("details.sides", bundle: .module)
        }
        .macSegments()
        .accessibilityIdentifier(MacTasksIdentifiers.detailsSides)
        .frame(maxWidth: columnWidth, alignment: .leading)
        .padding(.horizontal, margin)
        .frame(maxWidth: .infinity)
        .padding(.trailing, gutter)
        .padding(.top, 4)
        .padding(.bottom, 8)
    }

    func show(_ shown: Side) {
        made.insert(shown)
        side = shown
    }

    /// Belongs to the details: the event's own page has nothing to answer.
    @ViewBuilder var answerBar: some View {
        if side == .details, let attendance = state.attendance, attendance.canRespond {
            AttendanceAnswerBar(attendance: attendance, send: send)
        }
    }

    var details: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                titleRow
                sharedNotices
                if state.missed { missedNote }
                VStack(alignment: .leading, spacing: 0) {
                    if isEvent { eventRows } else { taskRows }
                    zoneLine
                    relationRows
                    assigneesRow
                    ownRows
                }
                .padding(.top, 10)
                if let attendance = state.attendance { invitedSection(attendance) }
                if !isEvent, (mayEdit && state.canHaveSubtasks) || !state.subtasks.isEmpty {
                    SubtasksSection(
                        subtasks: state.subtasks,
                        canAdd: mayEdit && state.canHaveSubtasks,
                        mayEdit: mayEdit,
                        spaceId: spaceId,
                        send: send
                    )
                }
                noteSection
                taskPageSection
                if !state.files.isEmpty { filesSection }
                if !isEvent, !state.history.isEmpty { historySection }
                attributionLines
            }
            .frame(maxWidth: columnWidth, alignment: .leading)
            .padding(.horizontal, margin)
            .padding(.top, placement == .tab ? MacMetrics.Spacing.large : MacMetrics.Spacing.small)
            .padding(.bottom, 40)
            .frame(maxWidth: .infinity)
            .measuresScrollBarGutter($gutter)
            .contentShape(.rect)
            .onTapGesture {
                titleHasFocus = false
                placeHasFocus = false
                noteHasFocus = false
            }
        }
        .macEdgeOnceScrolled()
        .task { if !isEvent { send(.loadSubtasks) } }
    }

    @ViewBuilder var notice: some View {
        if state.notice != nil || state.bindingRefused {
            NoticeBar(
                symbol: "exclamationmark.triangle.fill",
                text: state.notice.map(noticeText)
                    ?? String(localized: "details.binding.refused", bundle: .module),
                action: Text("tasks.notice.ok", bundle: .module),
                textIdentifier: MacTasksIdentifiers.notice,
                actionIdentifier: MacTasksIdentifiers.noticeDismiss
            ) { send(.dismissNotice) }
            .padding(16)
            .animation(reduceMotion ? nil : MacMetrics.animation, value: state.notice)
            .animation(reduceMotion ? nil : MacMetrics.animation, value: state.bindingRefused)
        }
    }

    /// The server refuses a skip on a series' last date, which the details cannot always tell from the rule alone.
    func noticeText(_ notice: Failed) -> String {
        if session.isSkipping, notice.kind == .rejected {
            return String(localized: "details.skipOccurrence.refused", bundle: .module)
        }
        return TasksWords.notSaved(notice.kind)
    }
}

// MARK: - Title
private extension ItemDetailsPage {

    var titleRow: some View {
        HStack(alignment: .top, spacing: 8) {
            if !isEvent { mark }
            if mayEditFields { titleField } else { readTitle }
        }
    }

    var readTitle: some View {
        Text(verbatim: state.title)
            .font(.system(size: titleSize, weight: .bold))
            .foregroundStyle(isClosed ? Color.secondary : Color.primary)
            .strikethrough(isClosed)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier(MacTasksIdentifiers.detailsTitle)
    }

    var titleField: some View {
        WritingField(
                text: typed(.title),
                placeholder: String(localized: "details.titlePlaceholder", bundle: .module),
                style: .init(
                    size: titleSize,
                    weight: .bold,
                    color: isClosed ? MacColors.secondaryText : MacColors.text,
                    isStruckThrough: isClosed
                ),
                isFocused: $titleHasFocus,
                keys: .init(
                    onReturn: { titleHasFocus = false },
                    onEscape: {
                        session.cancel(.title)
                        titleHasFocus = false
                    }
                ),
                identifier: MacTasksIdentifiers.detailsTitle
            )
    }

    var mark: some View {
        TaskMark(
            status: TaskMark.Status(done: state.done, skipped: state.skipped, missed: state.missed),
            tint: Color(macHex: state.project?.color) ?? Theme.Colors.appAccent,
            size: 20,
            label: mayEdit
                ? Text(isClosed ? "details.markOpen" : "details.markDone", bundle: .module)
                : Text(verbatim: state.title),
            identifier: MacTasksIdentifiers.detailsDone,
            toggle: { send(.toggleDone) },
            skip: { send(.skip) },
            isReadOnly: !mayEdit
        )
        // The ring stands in the middle of the title's first line.
        .padding(.top, (titleSize * 1.2 - 28) / 2)
        .padding(.leading, -4)
        .modifier(SkipAction(isOffered: mayEdit) { send(.skip) })
    }

    /// An occurrence not done on its day says so in orange, as the calendar outlines it; it can still be ticked.
    var missedNote: some View {
        Label {
            Text("details.missed", bundle: .module)
        } icon: {
            Image(systemName: "exclamationmark.circle")
        }
        .font(MacTypography.caption)
        .foregroundStyle(.orange)
        .padding(.top, 6)
        .accessibilityIdentifier(MacTasksIdentifiers.detailsMissed)
    }

    var titleSize: CGFloat { placement == .tab ? MacTypography.pageTitleSize : MacTypography.panelTitleSize }
}

// MARK: - State
extension ItemDetailsPage {

    var state: ItemDetailsState { session.store.state }

    var isEvent: Bool { kind == .event }

    /// The person's role in the project lets them change the item.
    var mayEdit: Bool { !state.readOnly }

    /// Neither their role nor the event's calendar keeps the fields that calendar holds from the person.
    var mayEditFields: Bool { mayEdit && !state.bindingReadOnly }

    /// Done, or a task the person decided not to do.
    var isClosed: Bool { state.done || state.skipped }

    var columnWidth: CGFloat { 720 }

    var margin: CGFloat {
        switch placement {
        case .tab, .window: MacMetrics.readingMargin
        case .peek, .panel: 24
        case .embedded: 0
        }
    }

    var sempTarget: SempTarget {
        SempTarget(kind: isEvent ? .event : .task, title: state.title, itemId: itemId, spaceId: spaceId)
    }

    func send(_ action: ItemDetailsAction) { session.send(action) }

    func handle(_ effect: ItemDetailsEffect) {
        switch effect {
        // An event that went into a space through a merge has another id there.
        case .deleted, .sharedToSpace:
            session.discard()
            navigator.leave()
        case .moved(let movedId, let tenant):
            // The shell replaces the page of an item moved under its own id. A stored occurrence gets a new one, and a
            // moved series is told by its own, which this page does not have.
            guard movedId != itemId else { return }
            session.save()
            navigator.follow(
                .item(kind: kind, id: isEvent ? itemId : movedId, spaceId: tenant),
                plain: .current
            )
        case .showPerson(let id):
            navigator.follow(.collectionItem(id: id, databaseKey: "people", spaceId: spaceId), plain: .current)
        }
    }

    /// A field's text: what the person typed until it is written, then what the shared model holds.
    func typed(_ field: ItemDetailsSession.Field) -> Binding<String> {
        Binding(get: { session.text(field) }, set: { session.type($0, into: field) })
    }

    /// Whether the popover of `editor` is open.
    func isOpen(_ editor: Editor) -> Binding<Bool> {
        Binding(
            get: { openEditor == editor },
            set: { open in
                if open { openEditor = editor } else if openEditor == editor { openEditor = nil }
            }
        )
    }

    /// The names above the project are only named; the project itself opens.
    private var breadcrumb: [MacCrumb] {
        guard let project = state.project else { return [] }
        return project.ancestors.map { MacCrumb($0) } + [MacCrumb(
            project.title,
            icon: MacPageIcon(symbol: "folder", hex: project.color),
            destination: .project(id: project.id, spaceId: project.spaceId)
        )]
    }
}

/// The second click on a ring, for those who cannot click twice.
private struct SkipAction: ViewModifier {

    let isOffered: Bool
    let skip: () -> Void

    func body(content: Content) -> some View {
        if isOffered {
            content.accessibilityAction(named: Text("tasks.row.skip", bundle: .module), skip)
        } else {
            content
        }
    }
}
