import AppKit
import Combine
import CoreKit
import MacKit
import SwiftUI

typealias RecorderStore = ScreenStore<RecorderState, RecorderAction, RecorderEffect>

/// What a recording is for: it belongs to no event yet, or to the event `id` of the tenant `spaceId` (nil for the
/// person's own), whose title is known where the page of the event started it.
enum TakePurpose: Equatable {

    case noEvent
    case event(id: String, title: String?, spaceId: String?)

    var eventId: String? {
        if case .event(let id, _, _) = self { id } else { nil }
    }

    var spaceId: String? {
        if case .event(_, _, let spaceId) = self { spaceId } else { nil }
    }

    /// The page that shows the recording.
    var page: MacDestination { eventId.map { .meeting(eventId: $0, spaceId: spaceId) } ?? .recordings }

    /// Whether this is a recording for the same event of the same tenant as `other`, or for none as it.
    func isFor(_ other: TakePurpose) -> Bool { eventId == other.eventId && spaceId == other.spaceId }
}

/// One recording on its way, from the first second to the server.
struct Take: Equatable {

    let id = UUID()
    let purpose: TakePurpose
    let store: RecorderStore

    static func == (left: Take, right: Take) -> Bool { left.store === right.store }
}

/// The one recording in hand. The Mac has one microphone and any number of windows, tabs and panels, and closing any
/// of them must not end a recording, so the recorder belongs to the app and not to a page: a page starts it here and
/// shows it, and while no page does, `TakeWindow` floats over the screen with its controls. It ends when it reached
/// the server or was thrown away, and with the session of the person, when this Mac keeps it for them. Before the app
/// quits or the person signs out it asks what becomes of the recording (`MacWorkKeeping`).
@MainActor
final class TakeCenter: ObservableObject {

    static let shared = TakeCenter()
    /// The message shown last, which the next one waits for.
    private static var shown: Task<Void, Never>?

    // MARK: - Published Properties
    @Published private(set) var take: Take?
    /// How many recordings reached the server, for the lists that read again after each.
    @Published private(set) var uploads = 0

    // MARK: - Properties
    /// The pages in front that show the recording.
    private var places: Set<UUID> = []
    private var tasks: [Task<Void, Never>] = []
    private var observations: Set<AnyCancellable> = []
    private lazy var window = TakeWindow(center: self)
    /// The recording last said to be kept for its person, by its `Take.id`.
    private var keptTold: UUID?
    /// The recording last said to be interrupted, by its `Take.id`.
    private var interruptionTold: UUID?
    private let openWork: MacOpenWork
    /// Asks the person about the recording, and tells that one was lost with the session.
    let ask: @MainActor (TakeQuestion) async -> TakeQuestion.Answer
    let tellLoss: @MainActor () -> Void
    let tellOwnPlace: @MainActor () -> Void
    let tellKept: @MainActor () -> Void
    let tellInterruption: @MainActor () -> Void
    /// Returns once the person closed every message told so far.
    let messagesClosed: @MainActor () async -> Void
    /// How long leaving waits for the recording to be sent before it asks again.
    let patience: Duration

    // MARK: - Init
    init(
        openWork: MacOpenWork = .shared,
        patience: Duration = .seconds(20),
        ask: @escaping @MainActor (TakeQuestion) async -> TakeQuestion.Answer = { $0.ask() },
        tellLoss: @escaping @MainActor () -> Void = TakeCenter.showLoss,
        tellOwnPlace: @escaping @MainActor () -> Void = TakeCenter.showOwnPlace,
        tellKept: @escaping @MainActor () -> Void = TakeCenter.showKept,
        tellInterruption: @escaping @MainActor () -> Void = TakeCenter.showInterruption,
        messagesClosed: @escaping @MainActor () async -> Void = { await TakeCenter.shown?.value }
    ) {
        self.openWork = openWork
        self.patience = patience
        self.ask = ask
        self.tellLoss = tellLoss
        self.tellOwnPlace = tellOwnPlace
        self.tellKept = tellKept
        self.tellInterruption = tellInterruption
        self.messagesClosed = messagesClosed
    }

    // MARK: - Methods
    /// Records with the microphone; with a recording in hand it does nothing.
    func record(_ purpose: TakePurpose, models: any ScreenModelFactory) {
        begin(purpose, models: models)?.store.send(.start)
    }

    /// Sends the audio or video file at `url` as a recording. The recorder copies it while the app may still read it,
    /// which is only while this call runs.
    func importFile(_ url: URL, for purpose: TakePurpose, models: any ScreenModelFactory) {
        guard let take = begin(purpose, models: models) else { return }
        let isScoped = url.startAccessingSecurityScopedResource()
        defer { if isScoped { url.stopAccessingSecurityScopedResource() } }
        take.store.send(.importFile(path: url.path))
    }

    /// Gives up a recording that did not begin: the person has not answered whether the app may use the microphone.
    func cancelStart() {
        if take?.store.currentState.phase == .idle { end() }
    }

    /// Throws the recording away, whatever it is at.
    func discard() { end() }

    /// Whether the page `id` is in front and shows the recording.
    func show(_ isShown: Bool, in id: UUID) {
        let changes = isShown ? places.insert(id).inserted : places.remove(id) != nil
        if changes { placeWindow() }
    }

    /// Whether the recording needs a window of its own: something to control is in hand, and no page in front of the
    /// person shows it.
    static func needsWindow(_ state: RecorderState?, isShownOnPage: Bool, isAppActive: Bool) -> Bool {
        guard let state, state.phase != .idle else { return false }
        return !isShownOnPage || (!isAppActive && state.busy)
    }
}

// MARK: - Life of a recording
private extension TakeCenter {

    func begin(_ purpose: TakePurpose, models: any ScreenModelFactory) -> Take? {
        if let take, take.store.currentState.phase != .idle { return nil }
        end()
        let recorder = models.recorder(eventId: purpose.eventId, in: purpose.spaceId)
        let take = Take(purpose: purpose, store: ScreenStore(recorder))
        self.take = take
        openWork.register(self)
        follow(take)
        return take
    }

    func follow(_ take: Take) {
        tasks = [
            Task { [weak self] in
                // A short file can be on the server before its upload was seen in the state.
                await take.store.observe { [weak self] effect in
                    switch effect {
                    case .uploaded: self?.finish(take, isUploaded: true)
                    }
                }
            }
        ]
        // The recorder is idle before the microphone is allowed and again when the recording is done with: after an
        // upload it reached the server, unless the state says where it went instead, and otherwise it was thrown away.
        var last = RecorderPhase.idle
        var told = false
        take.store.$state.sink { [weak self] state in
            let isOver = state.phase == .idle && last != .idle
            let isUploaded = isOver && last == .uploading && !state.ownPlace && !state.keptForItsPerson
            let isHandedOver = state.ownPlace && !told
            told = state.ownPlace
            let isKept = state.keptForItsPerson
            last = state.phase
            let isInterrupted = state.interrupted
            // The publisher sends before the store holds the new state.
            Task { @MainActor in
                if isInterrupted { self?.tellInterruptionOnce(take) }
                if isOver { self?.finish(take, isUploaded: isUploaded) } else { self?.placeWindow() }
                if isHandedOver { self?.tellOwnPlace() }
                if isKept { self?.tellOnceKept(take) }
            }
        }
        .store(in: &observations)
        for name in [NSApplication.didBecomeActiveNotification, NSApplication.didResignActiveNotification] {
            NotificationCenter.default.publisher(for: name)
                .sink { [weak self] _ in Task { @MainActor in self?.placeWindow() } }
                .store(in: &observations)
        }
    }

    /// The state and the effect of an upload both tell its end; the first of them counts.
    func finish(_ ended: Take, isUploaded: Bool) {
        guard take == ended else { return }
        end()
        if isUploaded { uploads += 1 }
    }

    /// Throws away what the recorder still has and lets go of it. What it does ends at once: a view that shows it can
    /// hold it for longer.
    func end() {
        let ended = take
        letGo()
        ended?.store.send(.discard)
    }

    func placeWindow() {
        window.show(Self.needsWindow(
            take?.store.state, isShownOnPage: !places.isEmpty, isAppActive: NSApp?.isActive ?? true
        ))
    }
}

// MARK: - End
extension TakeCenter {

    /// Lets go of the recorder, which keeps what it was told last. An interruption nobody saw in its state yet is told
    /// first: the effect of a short upload can come before the state.
    func letGo() {
        if let take, take.store.currentState.interrupted { tellInterruptionOnce(take) }
        tasks.forEach { $0.cancel() }
        tasks = []
        observations = []
        take = nil
        placeWindow()
    }

    /// Says that this Mac keeps the recording `kept` for its person, unless that was said already.
    func tellOnceKept(_ kept: Take) {
        guard keptTold != kept.id else { return }
        keptTold = kept.id
        tellKept()
    }

    /// Says that the recording `ended` was interrupted, unless that was said already.
    func tellInterruptionOnce(_ ended: Take) {
        guard interruptionTold != ended.id else { return }
        interruptionTold = ended.id
        tellInterruption()
    }

    /// Says that the device ended the recording by itself.
    static func showInterruption() {
        show(String(localized: "recorder.interrupted", bundle: .module))
    }

    /// Says that the recording goes to the person's own recordings, as they can only read the project now.
    static func showOwnPlace() {
        show(String(localized: "recorder.ownPlace", bundle: .module))
    }

    /// Says that the recording waits on this Mac for the person who was signed in when it began, once the sign-out it
    /// happens in is over.
    static func showKept() {
        show(String(localized: "recorder.keptForItsPerson", bundle: .module))
    }

    /// Says that the recording went with the session, once the sign-out it happens in is over.
    static func showLoss() {
        show(
            String(localized: "recorder.lost", bundle: .module),
            String(localized: "recorder.lost.message", bundle: .module)
        )
    }

    /// Shows a message once what is running now is over and the messages before it were closed. The run loop opens it
    /// and not the task, where an alert would hold up everything else on the main actor, also an upload under way.
    private static func show(_ title: String, _ message: String = "") {
        let before = shown
        shown = Task { @MainActor in
            await before?.value
            await withCheckedContinuation { closed in
                RunLoop.main.perform(inModes: [.common]) {
                    MainActor.assumeIsolated {
                        let alert = NSAlert()
                        alert.messageText = title
                        alert.informativeText = message
                        alert.runModal()
                    }
                    closed.resume()
                }
            }
        }
    }
}

// MARK: - Page
extension View {

    /// Says that this view shows the recording in hand while it is in front, so that it needs no window of its own.
    func showsTake(_ isShown: Bool = true) -> some View {
        modifier(ShowsTake(isShown: isShown))
    }
}

private struct ShowsTake: ViewModifier {

    let isShown: Bool
    @State private var id = UUID()
    /// Whether anything of the window is on screen: it can be minimized, covered or on another desktop.
    @State private var isWindowVisible = true
    @Environment(\.macPageIsActive)
    private var isActive

    func body(content: Content) -> some View {
        content
            .background { WindowVisibility(isVisible: $isWindowVisible).accessibilityHidden(true) }
            .onChange(of: isActive && isShown && isWindowVisible, initial: true) { _, isInFront in
                TakeCenter.shared.show(isInFront, in: id)
            }
            .onDisappear { TakeCenter.shared.show(false, in: id) }
    }
}
