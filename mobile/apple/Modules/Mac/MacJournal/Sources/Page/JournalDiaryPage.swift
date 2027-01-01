import AppKit
import CoreKit
import MacKit
import QuickLook
import SwiftUI

typealias JournalStore = ScreenStore<JournalState, JournalAction, JournalEffect>
typealias JournalCaptureStore = ScreenStore<InboxCaptureState, InboxCaptureAction, InboxCaptureEffect>

/// The diary: a time axis of years, months and days on glass, and under it the page of the selected period, which
/// scrolls behind the glass. A period is selected on the axis, by turning the page with two fingers, with the arrow
/// keys (← → the period beside, ↑ ↓ the levels of the axis) or with T for today. The diary reads its period again each
/// time the app comes to the front and when the date changes, so a new day selects itself.
struct JournalDiaryPage: View {

    // MARK: - Dependencies
    /// The page the diary was opened on; nil for today.
    private let ref: JournalPageRef?
    private let midnightRetry: Duration
    @StateObject private var diary: JournalStore
    @StateObject private var capture: JournalCaptureStore
    @StateObject private var draft = JournalCaptureDraft()
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - State
    @State private var paper = JournalPaper()
    @State private var pager = JournalPagerLink()
    @State private var axis = JournalAxisLink()
    @State private var path = JournalPath()
    /// The weeks and quarters, by their period key, that the person opened (true) or closed; the page decides about the
    /// others.
    @State private var opened: [String: Bool] = [:]
    /// Whether the page the diary was opened on was shown, from which the person may have moved on since.
    @State private var hasShownRef = false

    // MARK: - Init
    /// `midnightRetry` is how long after the date changed the diary asks once more.
    init(ref: JournalPageRef?, models: any ScreenModelFactory, midnightRetry: Duration = .seconds(330)) {
        self.ref = ref
        self.midnightRetry = midnightRetry
        _diary = StateObject(wrappedValue: ScreenStore(models.makeJournal(initialDay: IsoDay.today())))
        _capture = StateObject(wrappedValue: ScreenStore(models.makeInboxCapture()))
    }

    // MARK: - Body
    var body: some View {
        pages
            .overlay(alignment: .top) { header }
            .macKeepsClearOfBars()
            .background { MacPaper(scroll: paper.scroll) }
            .macPage(
                title: JournalDates.pageTitle(of: diary.state.selection),
                breadcrumb: [MacCrumb(String(localized: "journal.title", bundle: .module))],
                actions: { actions }
            )
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacJournalIdentifiers.page)
            .macCommands(commands)
            .onMacKeyDown(press)
            .quickLookPreview(previewedFile)
            .modifier(JournalFailureAlerts(diary: diary, capture: capture))
            .onAppear(perform: showRef)
            .onChange(of: diary.state.selection, initial: true) { _, selection in path.follow(selection) }
            .observing(diary) { effect in
                // The target of a captured item opens by an effect, which names the tenant the row does not know.
                if case .openItem(let itemId, let databaseKey, let spaceId) = effect {
                    navigator.follow(.item(id: itemId, databaseKey: databaseKey, spaceId: spaceId))
                }
            }
            .observing(capture) { effect in
                // The day lists what was captured or changed once it is read again.
                diary.send(.retry)
                if effect == .captured { draft.captured() }
            }
            .onChange(of: capture.state, initial: true) { _, state in
                guard !state.sending else { return }
                if state.failure != nil { draft.refused() }
                capture.attachHeld(in: draft)
            }
            .onReceive(Self.activations) { _ in diary.send(.retry) }
            .task { await readAtMidnight() }
    }
}

// MARK: - Subviews
private extension JournalDiaryPage {

    var pages: some View {
        JournalPager(
            state: diary.state,
            paper: paper,
            topInset: JournalHeaderLayout.height,
            link: pager,
            onTurn: { diary.send(.turn(steps: $0)) },
            page: { content, slot, isInView in
                if let content {
                    JournalPeriodPage(
                        content: content,
                        diary: diary,
                        capture: capture,
                        draft: draft,
                        opened: $opened,
                        topInset: JournalHeaderLayout.height,
                        scroll: paper.scrolls[slot],
                        isInView: isInView
                    )
                    // The page of another period is another page, at its top and with another note.
                    .id("\(content.shown.kind.name).\(content.shown.start)")
                } else if isInView {
                    status.padding(.top, JournalHeaderLayout.height)
                }
            }
        )
    }

    /// What the page shows instead of a period not read yet.
    @ViewBuilder var status: some View {
        if case .failure(let failure) = diary.state.phase {
            MacStatusView(.failure(failure) { diary.send(.retry) })
        } else {
            MacStatusView(.loading)
        }
    }

    var header: some View {
        JournalHeader(paper: paper) {
            JournalAxis(
                link: axis,
                rows: diary.state.axis,
                selection: diary.state.selection,
                today: diary.state.today,
                onSelect: pick,
                onMove: { diary.send(.showAxisAround(day: $0)) },
                onPageScroll: pager.scroll,
                menu: menu,
                onVimMove: vimMove
            )
        }
    }

    @ViewBuilder var actions: some View {
        let kind = diary.state.selection.kind
        Button { diary.send(.turn(steps: -1)) } label: { Image(systemName: "chevron.left") }
            .macHelp(Text(verbatim: kind.previousTitle))
            .accessibilityIdentifier(MacJournalIdentifiers.previous)
        Button(action: goToday) { Text("journal.today", bundle: .module) }
            .macButton(.quiet)
            .accessibilityIdentifier(MacJournalIdentifiers.today)
        Button { diary.send(.turn(steps: 1)) } label: { Image(systemName: "chevron.right") }
            .macHelp(Text(verbatim: kind.nextTitle))
            .accessibilityIdentifier(MacJournalIdentifiers.next)
    }

    var previewedFile: Binding<URL?> {
        Binding(get: { diary.state.attachment?.url }, set: { if $0 == nil { diary.send(.closeAttachment) } })
    }
}

// MARK: - Moving
private extension JournalDiaryPage {

    func showRef() {
        guard !hasShownRef, let ref else { return }
        hasShownRef = true
        if [.week, .quarter].contains(ref.kind) { opened[ref.period] = true }
        diary.send(.openPage(ref))
    }

    /// Selects today and brings the axis back to it, also when today is selected and the axis was scrolled away.
    func goToday() {
        diary.send(.goToday)
        axis.center(on: JournalSelection(kind: .day, start: diary.state.today))
    }

    func select(_ selection: JournalSelection?) {
        guard let selection else { return }
        diary.send(.select(kind: selection.kind, start: selection.start))
    }

    /// A click on the axis selects the period here, and with the modifier keys of a link opens it where they say.
    func pick(_ cell: JournalAxisCell, modifiers: NSEvent.ModifierFlags) {
        if let disposition = MacDisposition(modifiers: modifiers) {
            navigator.open(.journal(cell.selection.page), disposition)
        } else {
            select(cell.selection)
            // The selected period selects nothing new, and the axis may have been scrolled away from it.
            axis.center(on: cell.selection)
        }
    }

    func press(_ press: MacKeyPress) -> Bool {
        guard press.isPlain, !press.isShift else { return false }
        switch press.key {
        case .leftArrow: diary.send(.turn(steps: -1))
        case .rightArrow: diary.send(.turn(steps: 1))
        case .upArrow: select(longer)
        case .downArrow: select(shorter)
        case .character("t"): goToday()
        case .return, .escape, .space, .tab, .delete, .home, .end, .pageUp, .pageDown, .character: return false
        }
        return true
    }

    func vimMove(_ direction: MacVimDirection) -> Bool {
        let period: JournalSelection?
        switch direction {
        case .left, .right:
            diary.sendNow(.turn(steps: direction == .left ? -1 : 1))
            return true
        case .up: period = longer
        case .down: period = shorter
        }
        guard let period else { return false }
        // A count or a repeating key moves again before the page is drawn, from the period this move chose.
        diary.sendNow(.select(kind: period.kind, start: period.start))
        return true
    }

    var longer: JournalSelection? { path.longer(than: diary.state.selection) }

    var shorter: JournalSelection? { path.shorter(than: diary.state.selection, today: diary.state.today) }
}

// MARK: - Menus
private extension JournalDiaryPage {

    /// The same moves with keys that work while a note is written too.
    var commands: [MacCommand] {
        let kind = diary.state.selection.kind
        let modifiers: NSEvent.ModifierFlags = [.command, .option]
        return [
            MacCommand(
                "journal.today",
                title: String(localized: "journal.goToday", bundle: .module),
                shortcut: MacShortcut("t", [.command, .control])
            ) { goToday() },
            MacCommand(
                "journal.previous",
                title: kind.previousTitle,
                shortcut: MacShortcut(MacShortcut.leftArrow, modifiers)
            ) { diary.send(.turn(steps: -1)) },
            MacCommand(
                "journal.next",
                title: kind.nextTitle,
                shortcut: MacShortcut(MacShortcut.rightArrow, modifiers)
            ) { diary.send(.turn(steps: 1)) },
            MacCommand(
                "journal.longer",
                title: String(localized: "journal.longer", bundle: .module),
                shortcut: MacShortcut(MacShortcut.upArrow, modifiers),
                isEnabled: kind != .year
            ) { select(longer) },
            MacCommand(
                "journal.shorter",
                title: String(localized: "journal.shorter", bundle: .module),
                shortcut: MacShortcut(MacShortcut.downArrow, modifiers),
                isEnabled: kind != .day
            ) { select(shorter) }
        ]
    }

    /// The menu of a period on the axis.
    func menu(_ cell: JournalAxisCell) -> NSMenu? {
        let menu = NSMenu()
        let destination = MacDestination.journal(cell.selection.page)
        menu.addItem(JournalMenuItem(String(localized: "journal.openInNewTab", bundle: .module)) {
            navigator.open(destination, .newTab)
        })
        menu.addItem(JournalMenuItem(String(localized: "journal.openInNewWindow", bundle: .module)) {
            navigator.open(destination, .newWindow)
        })
        menu.addItem(.separator())
        let mode: MacCalendarPlace.Mode = switch cell.kind {
        case .day, .week: .day
        case .month: .month
        case .quarter, .year: .year
        }
        menu.addItem(JournalMenuItem(String(localized: "journal.showInCalendar", bundle: .module)) {
            navigator.open(.calendar(MacCalendarPlace(day: cell.start, mode: mode)))
        })
        return menu
    }
}

// MARK: - Returns
private extension JournalDiaryPage {

    /// The person came back to the app, perhaps on a later day.
    static let activations = NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)

    /// Reads the diary again each time the date changes while it is open. An answer read just before midnight still
    /// counts as fresh for five minutes, so it asks once more after that.
    func readAtMidnight() async {
        for await _ in NotificationCenter.default.notifications(named: .NSCalendarDayChanged).map({ _ in () }) {
            diary.send(.retry)
            guard (try? await Task.sleep(for: midnightRetry)) != nil else { return }
            diary.send(.retry)
        }
    }
}

/// An item of an AppKit menu that runs a closure.
private final class JournalMenuItem: NSMenuItem {

    private let run: @MainActor () -> Void

    init(_ title: String, run: @escaping @MainActor () -> Void) {
        self.run = run
        super.init(title: title, action: #selector(runAction), keyEquivalent: "")
        target = self
    }

    @available(*, unavailable)
    required init(coder: NSCoder) { fatalError("init(coder:) is not used") }

    @MainActor
    @objc
    private func runAction() { run() }
}

// MARK: - Titles
private extension JournalPeriodKind {

    var previousTitle: String {
        switch self {
        case .day, .week: String(localized: "journal.previous.day", bundle: .module)
        case .month, .quarter: String(localized: "journal.previous.month", bundle: .module)
        case .year: String(localized: "journal.previous.year", bundle: .module)
        }
    }

    var nextTitle: String {
        switch self {
        case .day, .week: String(localized: "journal.next.day", bundle: .module)
        case .month, .quarter: String(localized: "journal.next.month", bundle: .module)
        case .year: String(localized: "journal.next.year", bundle: .module)
        }
    }
}
