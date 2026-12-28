import CoreKit
import MacKit
import SwiftUI

/// The sharing of one project over its window: what others would see before it is shared, the move, and the people of a
/// shared project with its end. It can be closed at any step.
struct MacSharingSheet: View {

    // MARK: - Dependencies
    @StateObject private var session: SharingSession
    @Environment(\.dismiss)
    private var dismiss
    @Environment(\.macNavigator)
    private var navigator

    static let width: CGFloat = 460

    // MARK: - Init
    init(projectId: String, models: any ScreenModelFactory) {
        self.init(session: SharingSession(
            projectId: projectId, model: models.makeProjectSharing(projectId: projectId)
        ))
    }

    /// `session` runs once, when SwiftUI creates the state object.
    init(session: @autoclosure @escaping () -> SharingSession) {
        _session = StateObject(wrappedValue: session())
    }

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            title
                .font(MacTypography.sectionTitle)
                .accessibilityAddTraits(.isHeader)
                .padding(.top, MacMetrics.Spacing.large)
                .padding(.bottom, MacMetrics.Spacing.small)
            content
                .disabled(session.state.working)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            if let failure = session.state.writeFailure {
                writeFailure(failure)
            }
            buttons
        }
        .frame(width: Self.width, height: height)
        .background { SheetWindowReader { session.window = $0 } }
        .onExitCommand { dismiss() }
        .observing(session.store) { effect in
            session.ended(effect)
            dismiss()
        }
        .onChange(of: session.state, initial: true) { old, new in session.follow(old, new) }
        .onChange(of: session.state.writeFailure) { _, failure in announce(failure) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSharingIdentifiers.sheet)
    }
}

// MARK: - Subviews
private extension MacSharingSheet {

    var height: CGFloat {
        switch session.state.phase {
        case .preview, .shared: 540
        case .none: session.state.hasEventsInTheWay ? 540 : 300
        case .loading, .error, .preparing, .ending: 300
        }
    }

    var title: Text {
        switch session.state.phase {
        case .loading, .error, .none: Text("sharing.title", bundle: .module)
        case .preview: Text("sharing.preview.title", bundle: .module)
        case .preparing, .shared, .ending: Text("sharing.shared.title", bundle: .module)
        }
    }

    @ViewBuilder var content: some View {
        let state = session.state
        switch state.phase {
        case .loading:
            MacStatusView(.loading)
        case .error:
            MacStatusView(.empty(
                title: Text(verbatim: errorMessage),
                symbol: "exclamationmark.triangle",
                action: MacStatusView.Action(Text("sharing.retry", bundle: .module)) { session.send(.retry) }
            ))
        case .none:
            SharingInviteForm(session: session, open: openEvent)
        case .preview:
            SharingPreview(session: session, open: openEvent)
        case .preparing:
            SharingTransfer(isEnding: false, progress: state.progress)
        case .shared:
            SharingPeople(session: session, open: openEvent)
        case .ending:
            SharingTransfer(isEnding: true, progress: state.progress)
        }
    }

    /// Closes the sheet and opens an event that stands in the way. Before the project is shared it is the person's own.
    func openEvent(_ event: BlockingEvent) {
        let spaceId = session.state.phase == .shared ? session.state.spaceId : nil
        dismiss()
        navigator.open(.item(kind: .event, id: event.id, spaceId: spaceId))
    }

    var errorMessage: String {
        session.state.failure?.macMessage ?? FailureKind?.none.macMessage
    }

    func writeFailure(_ failure: ProjectSharingFailure) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
                .accessibilityHidden(true)
            Text(verbatim: failure.macMessage)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier(MacSharingIdentifiers.failure)
            Button { session.send(.dismissFailure) } label: { Text("sharing.dismiss", bundle: .module) }
                .macButton(.quiet)
                .accessibilityIdentifier(MacSharingIdentifiers.failureDismiss)
        }
        .padding(.horizontal, MacMetrics.Spacing.large)
        .padding(.top, MacMetrics.Spacing.small)
    }

    func announce(_ failure: ProjectSharingFailure?) {
        guard let failure else { return }
        AccessibilityNotification.Announcement(failure.macMessage).post()
    }

    var buttons: some View {
        HStack(spacing: 8) {
            if session.state.working {
                ProgressView().controlSize(.small)
            }
            Spacer()
            phaseButtons
        }
        .padding(MacMetrics.Spacing.large)
    }

    @ViewBuilder var phaseButtons: some View {
        let state = session.state
        switch state.phase {
        case .loading, .error:
            cancel
        case .none:
            cancel
            if !state.hasEventsInTheWay {
                Button { session.continueSharing() } label: {
                    Text(state.failedTransfer == .share ? "sharing.retry" : "sharing.continue", bundle: .module)
                }
                .macButton(.primary)
                .keyboardShortcut(.defaultAction)
                .disabled(session.trimmedAddress.isEmpty || state.working)
                .accessibilityIdentifier(
                    state.failedTransfer == .share ? MacSharingIdentifiers.retry : MacSharingIdentifiers.continue
                )
            }
        case .preview:
            // The preview has no button that closes, but Escape closes it as it does the others.
            Button { dismiss() } label: { Text("sharing.cancel", bundle: .module) }
                .keyboardShortcut(.cancelAction)
                .frame(width: 0, height: 0)
                .opacity(0)
                .accessibilityHidden(true)
            Button { session.send(.back) } label: { Text("sharing.back", bundle: .module) }
                .macButton(.second())
                .disabled(state.working)
                .accessibilityIdentifier(MacSharingIdentifiers.back)
            if state.blocked == nil {
                Button { session.send(.confirm) } label: { Text("sharing.confirm", bundle: .module) }
                    .macButton(.primary)
                    .keyboardShortcut(.defaultAction)
                    .disabled(state.working)
                    .accessibilityIdentifier(MacSharingIdentifiers.confirm)
            }
        case .preparing, .shared, .ending:
            Button { dismiss() } label: { Text("sharing.cancel", bundle: .module) }
                .keyboardShortcut(.cancelAction)
                .frame(width: 0, height: 0)
                .opacity(0)
                .accessibilityHidden(true)
            Button { dismiss() } label: { Text("sharing.done", bundle: .module) }
                .macButton(.primary)
                // Return sends an address being typed; with events in the way it closes nothing.
                .keyboardShortcut(session.isInviting || !state.obstacleEvents.isEmpty ? nil : .defaultAction)
                .accessibilityIdentifier(MacSharingIdentifiers.done)
        }
    }

    var cancel: some View {
        Button { dismiss() } label: { Text("sharing.cancel", bundle: .module) }
            .macButton(.second())
            .keyboardShortcut(.cancelAction)
            .accessibilityIdentifier(MacSharingIdentifiers.cancel)
    }
}

/// Tells the window the sheet is in.
private struct SheetWindowReader: NSViewRepresentable {

    let read: @MainActor (NSWindow?) -> Void

    func makeNSView(context: Context) -> Reader {
        let view = Reader()
        view.read = read
        return view
    }

    func updateNSView(_ view: Reader, context: Context) { view.read = read }

    final class Reader: NSView {

        var read: (@MainActor (NSWindow?) -> Void)?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            // A view that leaves its window keeps what was read, so that the end of the sheet can still be told there.
            if let window { read?(window) }
        }
    }
}

// MARK: - Preview
@MainActor
private func sheetPreview(_ state: ProjectSharingState) -> some View {
    MacSharingSheet(session: SharingSession(
        projectId: "p", model: ScriptedProjectSharingScreenModel(state: state)
    ))
}

private let previewContents = ProjectSharingContents(
    shared: ProjectSharedParts(
        subprojects: 2, tasks: 14, pages: 3, files: 5, fileBytes: 8_400_000, events: 4, recordings: 1,
        transcripts: 1, heartbeats: 1, mailThreads: 2, lockedEvents: 1, hasAgentInstructions: true
    ),
    copied: ProjectCopiedParts(people: 3, companies: 1, healthRecords: 1),
    staysYours: ProjectKeptParts(
        links: [ProjectKeptLinks(databaseKey: "journal", count: 2)], trashedItems: 3,
        hasOlderPageVersions: true, agentRuns: 12, mcpTools: 1
    ),
    notShared: ProjectUnsharedParts(
        sharedSubprojects: [ProjectSharedApart(projectId: "s", name: "Zahrada")]
    ),
    connectedCalendarEvents: 2
)

private let previewPeople = [
    ProjectPersonRow(userId: "u1", name: "Jana Nováková", role: .owner),
    ProjectPersonRow(userId: "u2", name: "petr@example.com", role: .editor),
    ProjectPersonRow(userId: "u3", name: "Eva Malá", role: .viewer)
]

#Preview("Loading") { sheetPreview(ProjectSharingState()) }

#Preview("Error") {
    sheetPreview(ProjectSharingState(phase: .error, failure: ProjectSharingFailure(kind: .unavailable)))
}

#Preview("Start") { sheetPreview(ProjectSharingState(phase: .none, projectName: "Jarní oprava chalupy")) }

#Preview("Failed share") {
    sheetPreview(ProjectSharingState(
        phase: .none, failedTransfer: .share,
        invitees: [ProjectInvitee(email: "petr@example.com", role: .editor)]
    ))
}

#Preview("Preview") {
    sheetPreview(ProjectSharingState(
        phase: .preview, invitees: [ProjectInvitee(email: "petr@example.com", role: .editor)],
        contents: previewContents, calendarWriteThrough: true
    ))
}

#Preview("Blocked") { sheetPreview(ProjectSharingState(phase: .preview, blocked: .systemProject)) }

#Preview("Preparing") {
    sheetPreview(ProjectSharingState(
        phase: .preparing, progress: ProjectTransferProgress(bytesDone: 1_200_000, bytesTotal: 8_000_000)
    ))
}

#Preview("Shared, owner") {
    sheetPreview(ProjectSharingState(
        phase: .shared, people: previewPeople,
        invitations: [ProjectPendingInvitationRow(id: "i", email: "a@example.com", role: .viewer)],
        feedLinkActive: true, feedLinkCreatedAt: "2026-12-25T10:00:00.000Z"
    ))
}

#Preview("Shared, editor") {
    sheetPreview(ProjectSharingState(phase: .shared, role: .editor, people: previewPeople))
}

#Preview("Shared, viewer") {
    sheetPreview(ProjectSharingState(phase: .shared, role: .viewer, people: previewPeople))
}

#Preview("Failed return") {
    sheetPreview(ProjectSharingState(phase: .shared, failedTransfer: .return, people: previewPeople))
}

#Preview("Ending") { sheetPreview(ProjectSharingState(phase: .ending)) }
