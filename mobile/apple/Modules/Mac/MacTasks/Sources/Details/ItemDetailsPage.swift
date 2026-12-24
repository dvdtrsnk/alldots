import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The details of a task or an event as a page: its title, its properties as lines that are edited in place, a task's
/// subtasks, the note, the attachments and what happened to it. An event has a second side, its page with the notes,
/// recordings and tasks. It shows in the peek beside a list, in a tab, and without a header inside another area.
struct ItemDetailsPage: View {

    // MARK: - Side
    enum Side: Hashable, CaseIterable {

        case details, page
    }

    // MARK: - Dependencies
    let kind: ItemKind
    let itemId: String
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
    @State var isConfirmingDelete = false
    /// The change of the invitees that waits for the choice between this event and all events.
    @State var pendingInvitees: InviteeChange?
    @State var isInviting = false
    /// The invitees the picker confirmed, asked for once it closed.
    @State var confirmedInvite: InviteeChange?
    @State var showsAllInvited = false
    @State var showsHistory = false
    @State var openEditor: Editor?
    @State private var side = Side.details
    @State private var gutter: CGFloat = 0
    /// The sides shown so far; each is made when it is first shown and then stays as it was.
    @State private var made: Set<Side> = [.details]

    /// The popover of a property.
    enum Editor: Hashable {

        case date, lastDay, repeats, seriesEnd, project, people
    }

    // MARK: - Init
    init(kind: ItemKind, itemId: String, models: any ScreenModelFactory) {
        self.kind = kind
        self.itemId = itemId
        self.models = models
        _session = StateObject(wrappedValue: ItemDetailsSession(models.makeItemDetails(kind: kind, itemId: itemId)))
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
            .observing(session.store) { effect in
                switch effect {
                case .deleted:
                    session.discard()
                    navigator.leave()
                case .showPerson(let id):
                    navigator.follow(.collectionItem(id: id, databaseKey: "people"), plain: .current)
                }
            }
            // A field is left by Return, by a click beside it and by the keyboard moving on; each ends its focus.
            .onChange(of: titleHasFocus) { _, focused in if !focused { session.leave(.title) } }
            .onChange(of: placeHasFocus) { _, focused in if !focused { session.leave(.place) } }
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
                    layer(.page) { MacEmbeddedPage(.meeting(eventId: itemId)) }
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
        isEvent && placement != .embedded && pages?.view(for: .meeting(eventId: itemId)) != nil
    }

    /// `content`, in front while `shown` is the side, and hidden from the pointer and accessibility while it is not.
    func layer(_ shown: Side, @ViewBuilder content: () -> some View) -> some View {
        content()
            .opacity(side == shown ? 1 : 0)
            .allowsHitTesting(side == shown)
            .accessibilityHidden(side != shown)
    }

    var sideSwitch: some View {
        MacSegmentTrack {
            sideButton(.details, "details.title")
            sideButton(.page, "details.eventPage")
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("details.sides", bundle: .module))
        .accessibilityIdentifier(MacTasksIdentifiers.detailsSides)
        .frame(maxWidth: columnWidth, alignment: .leading)
        .padding(.horizontal, margin)
        .frame(maxWidth: .infinity)
        .padding(.trailing, gutter)
        .padding(.top, 4)
        .padding(.bottom, 8)
    }

    func sideButton(_ shown: Side, _ title: LocalizedStringKey) -> some View {
        Button {
            made.insert(shown)
            side = shown
        } label: {
            Text(title, bundle: .module)
        }
        .buttonStyle(.macSegment(isSelected: side == shown))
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
                if state.missed { missedNote }
                VStack(alignment: .leading, spacing: 0) {
                    if isEvent { eventRows } else { taskRows }
                    relationRows
                }
                .padding(.top, 10)
                if let attendance = state.attendance { invitedSection(attendance) }
                if !isEvent, state.canHaveSubtasks || !state.subtasks.isEmpty {
                    SubtasksSection(subtasks: state.subtasks, canAdd: state.canHaveSubtasks, send: send)
                }
                noteSection
                if !state.files.isEmpty { filesSection }
                if !isEvent, !state.history.isEmpty { historySection }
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
            }
        }
        .macEdgeOnceScrolled()
        .task { if !isEvent { send(.loadSubtasks) } }
    }

    @ViewBuilder var notice: some View {
        if let notice = state.notice {
            NoticeBar(
                symbol: "exclamationmark.triangle.fill",
                text: noticeText(notice),
                action: Text("tasks.notice.ok", bundle: .module),
                textIdentifier: MacTasksIdentifiers.notice,
                actionIdentifier: MacTasksIdentifiers.noticeDismiss
            ) { send(.dismissNotice) }
            .padding(16)
            .animation(reduceMotion ? nil : MacMetrics.animation, value: state.notice)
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
            WritingField(
                text: typed(.title),
                placeholder: String(localized: "details.titlePlaceholder", bundle: .module),
                style: .init(
                    size: titleSize,
                    weight: .bold,
                    color: isClosed ? .secondaryLabelColor : .labelColor,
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
    }

    var mark: some View {
        TaskMark(
            status: TaskMark.Status(done: state.done, skipped: state.skipped, missed: state.missed),
            tint: Color(macHex: state.project?.color) ?? Theme.Colors.appAccent,
            size: 20,
            label: Text(isClosed ? "details.markOpen" : "details.markDone", bundle: .module),
            identifier: MacTasksIdentifiers.detailsDone,
            toggle: { send(.toggleDone) },
            skip: { send(.skip) }
        )
        // The ring stands in the middle of the title's first line.
        .padding(.top, (titleSize * 1.2 - 28) / 2)
        .padding(.leading, -4)
        .accessibilityAction(named: Text("tasks.row.skip", bundle: .module)) { send(.skip) }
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
        SempTarget(kind: isEvent ? .event : .task, title: state.title, itemId: itemId)
    }

    func send(_ action: ItemDetailsAction) { session.send(action) }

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
            destination: .project(id: project.id)
        )]
    }
}
