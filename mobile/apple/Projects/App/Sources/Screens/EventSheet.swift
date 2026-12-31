import DesignSystem
import NavigatorUI
import RecordingsFeature
import SwiftUI
import TasksFeature

/// The sheet of an event: its Podrobnosti, which set the event, and its page, with its notes, recordings and
/// transcripts (the recordings, the suggestions of its transcripts and the recorder only while the Transcripts app
/// module is switched on), and a switch between the two at the top of the sheet, as the new item sheet switches
/// between an event and a task. It opens on the page its target names. Each page is made the first time it is shown
/// and stays as it was while the other one is in front. The page has its own stack: while the sheet shows it, the
/// stack covers the one of the tab the sheet was presented over, so a transcript or the notes the page opens are
/// pushed inside the sheet, and the stack tells its pages what covers them as the stack of a tab does; while it shows
/// something in front of the Podrobnosti, they count as covered and do not close the sheet for an event that is gone.
/// The sheet of an event of a shared space has both pages in the space,
/// and its page has no people, invitations or attendance; when the server refuses the member that page, the sheet shows
/// its Podrobnosti alone. While the recorder of the page holds a take, whichever page is in front, the sheet cannot be
/// pulled down, and the ✕ of the page, the ✕ and the check of the Podrobnosti and an attendee's name ask first.
struct EventSheet: View {

    // MARK: - Dependencies
    let target: ItemDetailsTarget
    let tab: AppTab
    let composition: AppComposition
    @Environment(\.dismiss)
    private var dismiss

    // MARK: - State
    @State private var page: EventSheetPage
    /// The pages shown so far.
    @State private var made: Set<EventSheetPage>
    /// The navigator of the page's own stack, once the page has been shown.
    @State private var pageNavigator: Navigator?
    /// What the page's own stack holds over the page, once it told: its screens show only while the page is in front,
    /// its sheet shows over both pages.
    @State private var depth: StackDepth?
    /// Whether the server refused the member the page of the event, which leaves the sheet with its Podrobnosti.
    @State private var pageRefused = false
    /// The question about the take of the page's recorder.
    @StateObject private var leaving = RecordingLeaveQuestion()

    // MARK: - Init
    init(target: ItemDetailsTarget, tab: AppTab, composition: AppComposition) {
        self.target = target
        self.tab = tab
        self.composition = composition
        _page = State(initialValue: target.opening)
        _made = State(initialValue: [target.opening])
    }

    // MARK: - Body
    var body: some View {
        ZStack {
            if made.contains(.details) {
                // Made anew when the event moves to another tenant; the sheet keeps the page it shows.
                layer(.details) { details.id(target.space).environment(\.isCovered, areDetailsCovered) }
            }
            if made.contains(.page) && !pageRefused { layer(.page) { eventPage } }
        }
        // Not on the page's root, because the stack still shows sheets once the server refused the page.
        .onStackChange(of: pageNavigator) {
            depth = pageNavigator.map(StackDepth.init)
            composition.navigation.closeLostSpaces()
        }
        .interactiveDismissDisabled(leaving.isHeld)
        .asksBeforeLeavingRecording(leaving)
        .onChange(of: target.space) {
            pageRefused = false
            leaving.forget()
        }
        .onChange(of: page) {
            if let pageNavigator { composition.navigation.showPages(page == .page, of: pageNavigator, in: tab) }
        }
        .onDisappear {
            if let pageNavigator { composition.navigation.uncover(tab, from: pageNavigator) }
        }
    }
}

// MARK: - Subviews
private extension EventSheet {

    /// Whether the page's own stack shows something in front of the Podrobnosti.
    var areDetailsCovered: Bool {
        depth?.hasSheet == true || (page == .page && (depth?.count ?? 0) > 0)
    }

    /// The switch between the two pages, which the sheet whose page was refused has no use for; the page switched to
    /// is made when it is first shown.
    @ViewBuilder var switcher: some View {
        if !pageRefused {
            EventSheetSwitch(page: Binding(
                get: { page },
                set: { new in
                    made.insert(new)
                    page = new
                }
            ))
        }
    }

    /// `content`, in front while `shown` is the page, and hidden from touch and accessibility while it is not.
    func layer<Content: View>(_ shown: EventSheetPage, @ViewBuilder content: () -> Content) -> some View {
        let isFront = page == shown
        return content()
            .opacity(isFront ? 1 : 0)
            .allowsHitTesting(isFront)
            .accessibilityHidden(!isFront)
            .zIndex(isFront ? 1 : 0)
    }

    var details: some View {
        TasksScreenFactory.details(
            kind: target.kind,
            itemId: target.id,
            makeModel: { [composition, target] in
                composition.models(in: target.space).makeItemDetails(kind: target.kind, itemId: target.id)
            },
            makeNote: { [composition, target] in composition.models(in: target.space).makeNoteEditor(source: $0) },
            pickers: ItemDetailsPickers(
                invitees: { [composition, target] in
                    composition.makeInviteePicker(in: target.space, invitesByMail: $0)
                },
                members: { [composition, target] in composition.makeMemberPicker(in: target.space, chosen: $0) }
            ),
            router: composition.itemDetailsRouter(in: tab, space: target.space),
            principal: switcher,
            askingBeforeClosing: { [leaving] in leaving.ask(then: $0) }
        )
    }

    var eventPage: some View {
        ManagedNavigationStack { navigator in
            Self.meeting(target: target, tab: tab, composition: composition, leaving: leaving) {
                made.insert(.details)
                page = .details
                pageRefused = true
                leaving.forget()
            }
                // On the root and not on the stack, whose pushed screens would go.
                .id(target.space)
                .toolbar {
                    PlainToolbarItem(placement: .cancellationAction) {
                        Button { leaving.ask { dismiss() } } label: { Image(systemName: "xmark") }
                            .accessibilityLabel(Text("eventSheet.close"))
                            .accessibilityIdentifier(AppIdentifiers.eventSheetClose)
                    }
                    ToolbarItem(placement: .principal) { switcher }
                }
                .onAppear {
                    // A page made anew after a refusal has a stack of its own; the refused one's still covers the tab.
                    if let pageNavigator, pageNavigator.id != navigator.id {
                        composition.navigation.uncover(tab, from: pageNavigator)
                    }
                    pageNavigator = navigator
                    composition.navigation.cover(tab, with: navigator)
                    composition.navigation.showPages(page == .page, of: navigator, in: tab)
                }
        }
        .environment(\.stackDepth, depth)
    }

    /// The event's page, whose routes go onto the stack of `tab`, which the page's own stack covers. The page of an
    /// event of a shared space is made over that space's models. `pageRefused` runs when the server refuses the
    /// member the page.
    @ViewBuilder
    static func meeting(
        target: ItemDetailsTarget,
        tab: AppTab,
        composition: AppComposition,
        leaving: RecordingLeaveQuestion,
        pageRefused: @escaping @MainActor () -> Void
    ) -> some View {
        if let space = target.space {
            RecordingsScreenFactory.meeting(
                makeModel: { [id = target.id] in
                    composition.models.makeSpace(spaceId: space).makeMeeting(eventId: id)
                },
                makeRecorder: { [id = target.id] in
                    composition.models.makeSpace(spaceId: space).makeRecorder(eventId: id)
                },
                router: composition.recordingsRouter(in: tab, space: space),
                leaving: leaving,
                pageRefused: pageRefused
            )
        } else {
            RecordingsScreenFactory.meeting(
                makeModel: { [id = target.id] in composition.models.makeMeeting(eventId: id) },
                makeRecorder: { [id = target.id] in composition.models.makeRecorder(eventId: id) },
                router: composition.recordingsRouter(in: tab),
                leaving: leaving,
                pageRefused: pageRefused
            )
        }
    }
}
