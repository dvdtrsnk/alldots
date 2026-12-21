import Combine
import CoreKit
import DesignSystem
import NoteEditor
import SwiftUI

/// The diary: a time axis of years, months and days, and below it the note of the selected period. A day also shows
/// its week, events, Inbox and note; a month lists its weeks; a year shows its note and lists its quarters. Each note
/// is edited in the light note editor, which writes it itself. The page scrolls over the diary's paper, whose haze
/// scrolls away with it; the axis stays whole at the top of the screen, on glass that ends in a divider, and the page
/// shows through it blurred, as under the calendar's day header. Pulled down past its top, the page moves away from
/// under the axis. While the page scrolls, only the paper and the glass redraw: they read the scroll from
/// `pageScroll`, which the screen itself never reads. The diary reads its period again each time the app comes
/// to the front and when the date changes, so a new day selects itself.
struct JournalScreen: View {

    // MARK: - Dependencies
    @Environment(\.scenePhase)
    private var scenePhase
    @StateObject private var viewModel: JournalViewModel
    @StateObject private var capture: JournalCaptureViewModel
    /// Set while a note is edited or its blocks are selected: the diary then shows only the page, and a check ends it.
    @StateObject private var noteFocus = NoteEditorFocus()
    /// The focus of the notes on the pages beside the one in view, which nobody edits until they come into view.
    @StateObject private var asideFocus = NoteEditorFocus()
    private let notes: JournalNotes

    // MARK: - State
    /// The weeks and quarters, by their period key, and the day's events and Inbox, by their section key, whose open
    /// state the person flipped from what the screen shows by default.
    @State private var flippedSections: Set<String> = []
    /// Counts the weeks, quarters and sections the person opened or closed, for their haptic.
    @State private var folds = 0
    /// How far the page is scrolled, for the paper's haze and the glass that shows it, and how tall the screen is,
    /// which the haze spans.
    @State private var pageScroll = PaperScroll()
    @State private var screenHeight: CGFloat = 0
    /// The height of the page's scroll view between the axis and the tab bar, which the pager fills at least.
    @State private var pageViewport: CGFloat = 0
    /// Whether the axis is moving, by hand or to a period.
    @State private var axisMoving = false
    /// The state the page's cards keep while the axis moves, and whether a turn of the page is under way.
    @State private var hold = JournalPageHold()
    /// The turn of the page a period of the selected kind picked on the axis asks for.
    @State private var turnRequest: JournalPageTurnRequest?
    /// The way the page moves when the kind of the shown period changes next: set when a period of another kind is
    /// asked for, before the page shows it.
    @State private var levelChange = JournalLevelChange.longer
    /// Counts the changes of the selected period and the presses of Today, for their haptics, as in the calendar: a
    /// new period ticks, Today taps softly, and the period Today brings does not tick again.
    @State private var selectionTicks = 0
    @State private var todayTaps = 0
    @State private var todayBrings: JournalSelection?

    // MARK: - Init
    init(
        viewModel: @autoclosure @escaping () -> JournalViewModel,
        capture: @autoclosure @escaping () -> JournalCaptureViewModel,
        notes: JournalNotes
    ) {
        _viewModel = StateObject(wrappedValue: viewModel())
        _capture = StateObject(wrappedValue: capture())
        self.notes = notes
    }

    // MARK: - Body
    var body: some View {
        content
            .background {
                PaperBackground(scroll: pageScroll)
            }
            .onGeometryChange(
                for: CGFloat.self,
                of: { $0.size.height + $0.safeAreaInsets.top + $0.safeAreaInsets.bottom },
                action: { screenHeight = $0 }
            )
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(JournalIdentifiers.screen)
            .navigationTitle(Text("journal.title", bundle: .module))
            // The page draws its own heading; the navigation bar returns only for the check that ends a focused note.
            .journalNavigationBar(hidden: !noteFocus.isActive)
            .toolbar {
                if noteFocus.isActive {
                    ToolbarItem(placement: .primaryAction) { NoteFocusDoneButton(focus: noteFocus) }
                }
            }
            .animation(.snappy(duration: 0.3), value: noteFocus.isActive)
            .noteFormatBar(noteFocus)
            // Today floats at the bottom leading edge, where the calendar has its own, except while today's own day is
            // selected, where it would lead nowhere.
            .safeAreaInset(edge: .bottom) {
                if case .content = viewModel.state.phase, !noteFocus.isActive, !isTodaySelected {
                    todayBar.transition(.opacity.combined(with: .scale(scale: 0.9, anchor: .bottomLeading)))
                }
            }
            .animation(.snappy(duration: 0.25), value: isTodaySelected)
            .sensoryFeedback(.selection, trigger: selectionTicks)
            .sensoryFeedback(.impact(flexibility: .soft), trigger: todayTaps)
            // A week, quarter or section opened or closed answers as a toggle of a note does.
            .foldFeedback(folds)
            // A turn ends once its period is shown, unless the axis still moves to it (then it ends when the axis
            // rests): a period picked that the axis already shows moves nothing.
            .onChange(of: viewModel.state.shown) { _, _ in
                hold.periodShown(axisMoving: axisMoving)
            }
            .onChange(of: viewModel.state.selection) { _, selection in
                if selection == todayBrings { todayBrings = nil } else { selectionTicks += 1 }
            }
            .journalAttachmentPreview(viewModel.state.attachment, close: viewModel.closeAttachment)
            .alert(
                Text("journal.capture.failed", bundle: .module),
                isPresented: captureFailureShown,
                presenting: capture.state.failure
            ) { _ in
                Button(role: .cancel, action: capture.dismissFailure) {
                    Text("journal.problem.dismiss", bundle: .module)
                }
            } message: { failure in
                Text(FailureKind.message(for: failure.kind))
            }
            .alert(
                Text("journal.inbox.changeFailed", bundle: .module),
                isPresented: changeFailureShown,
                presenting: capture.state.changeFailure
            ) { _ in
                Button(role: .cancel, action: capture.dismissFailure) {
                    Text("journal.problem.dismiss", bundle: .module)
                }
            } message: { failure in
                Text(FailureKind.message(for: failure.kind))
            }
            .task { await viewModel.observe() }
            // The Inbox of every day writes through the capture model: a capture, or a change of an item.
            .task { await capture.observe() }
            .onChange(of: capture.changed) { _, _ in viewModel.retry() }
            // Back at the front, perhaps on a later day: the period is read again, and the server's answer names
            // today, which the diary then selects if it is a new day.
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { viewModel.retry() }
            }
            .onReceive(Self.dayChanges) { _ in
                viewModel.retry()
            }
    }
}

// MARK: - Subviews
private extension JournalScreen {

    /// Whether a capture failed, until the person dismisses it.
    var captureFailureShown: Binding<Bool> {
        Binding(get: { capture.state.failure != nil }, set: { if !$0 { capture.dismissFailure() } })
    }

    /// Whether a change of an Inbox item already captured failed, until the person dismisses it.
    var changeFailureShown: Binding<Bool> {
        Binding(get: { capture.state.changeFailure != nil }, set: { if !$0 { capture.dismissFailure() } })
    }

    /// Whether today's own day is selected, where Today is not shown.
    var isTodaySelected: Bool {
        viewModel.state.selection == JournalSelection(kind: .day, start: viewModel.state.today)
    }

    /// Today, as the calendar's, at the bottom leading edge: it selects today, and the axis scrolls there.
    var todayBar: some View {
        JournalTodayBar {
            todayTaps += 1
            let state = viewModel.state
            let today = JournalSelection(kind: .day, start: state.today)
            todayBrings = today
            if changeLevel(to: .day) { hold.turnStarted() }
            // From another day the page turns to today from its side, as a swipe or a day picked on the axis turns
            // it; from a week, a month or a year it comes up from below.
            if let request = JournalPageTurnRequest(
                to: today,
                from: state.selection,
                after: turnRequest,
                leaving: pageState
            ) {
                hold.turnStarted()
                turnRequest = request
            }
            viewModel.goToday()
        }
    }

    /// Selects the period `steps` away from the selected one, as a swipe of the page turns to it. The page that comes
    /// shows the new period as soon as it comes, the axis moving or not.
    func turn(_ steps: Int) -> JournalSelection? {
        guard let target = viewModel.turn(by: steps) else { return nil }
        hold.turnStarted()
        return target
    }

    /// A period picked on the axis. One of the selected kind turns the page to its side, as a swipe does; one of
    /// another kind moves the page up or down.
    func pick(_ cell: JournalAxisCell) {
        // A period of another kind brings its page up or down at once, with the axis, and shows it once it is read.
        if changeLevel(to: cell.kind) { hold.turnStarted() }
        if let request = JournalPageTurnRequest(
            picking: cell,
            from: viewModel.state.selection,
            after: turnRequest,
            leaving: pageState
        ) {
            hold.turnStarted()
            turnRequest = request
        }
        viewModel.select(cell)
    }

    /// Readies the move of the page to a period of kind `kind`, when that is another kind than the page shows. The
    /// pager that comes is a new one, so it must not take up a turn the one before asked for.
    @discardableResult
    func changeLevel(to kind: JournalPeriodKind) -> Bool {
        guard let change = JournalLevelChange(from: pageKind, to: kind) else { return false }
        levelChange = change
        turnRequest = nil
        return true
    }

    /// The kind of the period the page shows.
    var pageKind: JournalPeriodKind { pageState.selection.kind }

    /// The axis started or stopped moving: the page's cards wait for it to rest, unless the page turns.
    func axisMoved(_ moving: Bool) {
        axisMoving = moving
        hold.axisMoved(moving, showing: viewModel.state)
    }

    /// The axis, which stays at the top while the page scrolls.
    var header: some View {
        // The years sit right under the status bar, centred where the calendar's toolbar buttons are, on one sheet
        // of glass under the whole axis that goes on up under the status bar, as the calendar's header has.
        axis
            .padding(.top, Self.axisTop)
            .background {
                JournalHeaderMaterial(paper: pageScroll, pageHeight: screenHeight).ignoresSafeArea(edges: .top)
            }
    }

    var axis: some View {
        JournalAxisView(
            rows: viewModel.state.axis,
            selectionStart: viewModel.state.selection.start,
            selectionKind: viewModel.state.selection.kind,
            onSelect: pick,
            onMove: viewModel.showAxis(around:),
            onMoving: axisMoved
        )
    }

    @ViewBuilder var content: some View {
        switch viewModel.state.phase {
        case .loading:
            StatusView(.loading)
        case .failure(let failure):
            StatusView(.failure(message: Text(FailureKind.message(for: failure)), retry: viewModel.retry))
        case .content:
            ScrollView {
                // A period of another kind comes on a pager of its own, which moves in from below or above as the
                // page before moves out.
                ZStack(alignment: .top) {
                    JournalPager(
                        current: pageState,
                        kind: pageKind,
                        isEnabled: !noteFocus.isActive,
                        request: turnRequest,
                        onTurn: turn,
                        minHeight: max(0, pageViewport - pageTop - Theme.Spacing.large),
                        page: { state, inView in page(state, inView: inView) }
                    )
                    .id(pageKind)
                    .transition(levelChange.transition(distance: max(screenHeight, 1)))
                }
                .animation(JournalLevelChange.animation, value: pageKind)
                // As tall as the scroll view shows between the axis and the tab bar, measured without taking room.
                .background {
                    Color.clear
                        .containerRelativeFrame(.vertical)
                        .onGeometryChange(for: CGFloat.self, of: { $0.size.height }, action: { pageViewport = $0 })
                }
                .padding(.top, pageTop)
                .padding(.bottom, Theme.Spacing.large)
            }
            // As in Notes, the page pulled down takes the keyboard with it, which ends writing in the note.
            .scrollDismissesKeyboard(.interactively)
            // The line being written is scrolled into view with room under it, not against the tab bar or keyboard.
            .contentMargins(.bottom, noteFocus.isActive ? 48 : 0, for: .scrollContent)
            .paperScroll(pageScroll)

            // The axis stays at the top and the page scrolls under it. While a note is focused only the page stays;
            // it stays the same view, so the note being edited is never made again under the person's cursor.
            .safeAreaInset(edge: .top, spacing: 0) {
                if !noteFocus.isActive { header }
            }
        }
    }

    /// The cards of a period, from `state`; only the page in view tells the screen when its note is edited.
    func page(_ state: JournalState, inView: Bool) -> some View {
        JournalPageView(
            state: state,
            notes: notes,
            focus: inView ? noteFocus : asideFocus,
            capture: capture,
            flippedSections: $flippedSections,
            onFold: { folds += 1 },
            onOpenEvent: viewModel.openEvent,
            openingAttachment: viewModel.state.attachment?.openingId,
            onOpenAttachment: viewModel.openAttachment,
            onOpenTarget: viewModel.openTarget(of:),
            onCaptured: viewModel.retry
        )
    }

    /// The room above the page, under the axis or, while a note is focused, under the bar.
    var pageTop: CGFloat { noteFocus.isActive ? Theme.Spacing.small : Theme.Spacing.medium }

    /// What the page's cards show: the diary's state, or while the axis moves the state it had when it started to.
    var pageState: JournalState { hold.held ?? viewModel.state }

    /// The room between the status bar and the axis, which centres the years where the calendar's toolbar buttons
    /// are.
    static var axisTop: CGFloat { 3 }
}

// MARK: - Day changes
private extension JournalScreen {

    /// The system's notice that the date changed (midnight passed or the clock was set), on the main thread.
    static var dayChanges: some Publisher<Notification, Never> {
        NotificationCenter.default.publisher(for: .NSCalendarDayChanged).receive(on: RunLoop.main)
    }
}
