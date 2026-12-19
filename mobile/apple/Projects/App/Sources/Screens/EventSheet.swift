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
/// pushed inside the sheet.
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
            if made.contains(.details) { layer(.details) { details } }
            if made.contains(.page) { layer(.page) { eventPage } }
        }
        .onDisappear {
            if let pageNavigator { composition.navigation.uncover(tab, from: pageNavigator) }
        }
    }
}

// MARK: - Subviews
private extension EventSheet {

    /// The switch between the two pages; the page switched to is made when it is first shown.
    var switcher: some View {
        EventSheetSwitch(page: Binding(
            get: { page },
            set: { new in
                made.insert(new)
                page = new
            }
        ))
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
            makeModel: { [composition, target] in
                composition.models.makeItemDetails(kind: target.kind, itemId: target.id)
            },
            makeNote: { [composition] in composition.models.makeNoteEditor(source: $0) },
            pickers: ItemDetailsPickers(
                invitees: { [composition] in composition.models.makeInviteePicker(invitesByMail: $0) },
                members: { [composition] in composition.makeMemberPicker(in: nil, chosen: $0) }
            ),
            router: composition.itemDetailsRouter(in: tab),
            principal: switcher
        )
    }

    var eventPage: some View {
        ManagedNavigationStack { navigator in
            Self.meeting(eventId: target.id, tab: tab, composition: composition)
                .toolbar {
                    PlainToolbarItem(placement: .cancellationAction) {
                        Button { dismiss() } label: { Image(systemName: "xmark") }
                            .accessibilityLabel(Text("eventSheet.close"))
                            .accessibilityIdentifier(AppIdentifiers.eventSheetClose)
                    }
                    ToolbarItem(placement: .principal) { switcher }
                }
                .onAppear {
                    pageNavigator = navigator
                    composition.navigation.cover(tab, with: navigator)
                }
        }
    }

    /// The event's page, whose routes go onto the stack of `tab`, which the page's own stack covers.
    static func meeting(eventId: String, tab: AppTab, composition: AppComposition) -> some View {
        RecordingsScreenFactory.meeting(
            makeModel: { composition.models.makeMeeting(eventId: eventId) },
            makeRecorder: { composition.models.makeRecorder(eventId: eventId) },
            router: composition.recordingsRouter(in: tab)
        )
    }
}
