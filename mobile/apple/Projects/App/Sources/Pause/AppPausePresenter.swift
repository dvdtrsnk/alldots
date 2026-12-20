import Combine
import CoreKit
import Foundation

/// The pause before opening another app that `ShowAppPauseIntent` starts: it holds the running session, one scene of
/// the app shows its strip (`PauseChipHost`), and the way it ends is recorded on the server.
///
/// It is one per process, because the system runs the intent outside any scene; a session is shown by the first active
/// scene that claims it, so only one window shows the strip. The countdown starts when a scene claims the session, so
/// the wait is the one the person sees. A session nobody claims ends, as one the person stayed through. Staying is the
/// default: a session that is neither opened nor closed ends on its own a minute after the wait is over, as the
/// person having stayed, and so does the close button of the strip.
@MainActor
final class AppPausePresenter: ObservableObject {

    // MARK: - Types
    /// How the person goes on to the app once the pause allows it.
    enum Opening: Equatable, Sendable {
        /// Opens the app by the first of these links that the system accepts; the person stays in Alldots when none is.
        case links([URL])
        /// The person's own next Shortcuts action opens the app.
        case nextAction
        /// Nothing opens the app: the app is known but has no link, and the person goes back through the app switcher.
        case nothing

        /// A manual Shortcut's single link, or its next action when it has none.
        init(link: URL?) {
            self = link.map { .links([$0]) } ?? .nextAction
        }

        /// The links of a known app, `nothing` when it has none.
        init(links: [URL]) {
            self = links.isEmpty ? .nothing : .links(links)
        }
    }

    /// One pause: the app it is before, how to open it, what the person set for it and what the server holds of it.
    struct Session: Equatable, Identifiable {
        let id = UUID()
        let appName: String
        /// The stable key of the app (`AppBlockingCatalog.appKey(forName:)`).
        let appKey: String
        let opening: Opening
        let landingPage: AppBlockingLandingPage
        /// The seconds the wait lasts.
        let duration: Int
        /// Whether the person can go on to the app before the wait is over.
        let allowSkip: Bool
        /// The server's id of the pause; nil when it could not be recorded.
        let pauseId: String?
        /// The countdown; nil until a scene claims the session.
        var timer: PauseTimer?
    }

    /// How a session ended: the person went on to the app, or stayed.
    enum Outcome: Equatable, Sendable {
        case opened
        case stayed
    }

    typealias Sleep = @MainActor (Duration) async throws -> Void

    // MARK: - Published Properties
    /// The pause asked for and not ended yet.
    @Published private(set) var session: Session?
    /// The scene that shows the strip for `session`; nil until an active scene claims it.
    @Published private(set) var scene: UUID?
    /// Whether the wait of the claimed session is over.
    @Published private(set) var phase = PauseTimer.Phase.counting

    // MARK: - Shared
    static let shared = AppPausePresenter()

    // MARK: - Dependencies
    private let backend: any AppPauseBackend
    private let grace: PauseGrace
    private let now: @MainActor () -> Date
    private let sleep: Sleep
    /// Keeps the process running until the recording of an ended pause is sent, because opening the other app moves
    /// this one to the background (`BackgroundActivity`).
    private let keepRunning: @MainActor (Task<Bool, Never>) -> Void
    private let unclaimedLimit: Duration
    private let idleAfterReady: Duration
    private var waiting: (token: UUID, continuation: CheckedContinuation<Outcome, Never>)?
    /// The count of beginnings, so that a beginning that a newer one overtook while it waited leaves the session to it.
    private var beginnings = 0
    private var clock: Task<Void, Never>?
    private var lastOutcome = Outcome.stayed

    // MARK: - Init
    init(
        backend: any AppPauseBackend = SharedAppBlockingPauses.shared,
        grace: PauseGrace = .shared,
        now: @escaping @MainActor () -> Date = { Date() },
        sleep: @escaping Sleep = { try await Task.sleep(for: $0) },
        keepRunning: @escaping @MainActor (Task<Bool, Never>) -> Void = {
            BackgroundActivity.keepRunning(until: $0, reason: "Record a pause")
        },
        unclaimedLimit: Duration = .seconds(30),
        idleAfterReady: Duration = .seconds(60)
    ) {
        self.backend = backend
        self.grace = grace
        self.now = now
        self.sleep = sleep
        self.keepRunning = keepRunning
        self.unclaimedLimit = unclaimedLimit
        self.idleAfterReady = idleAfterReady
    }

    // MARK: - Methods
    /// Starts a pause before `appName`, kept on the server under `appKey`: reads what the person set, records the
    /// pause and asks a scene to show it. A pause that runs ends first, as one the person stayed through.
    func begin(appName: String, appKey: String, opening: Opening) async {
        beginnings += 1
        let beginning = beginnings
        finish(openedTarget: false)
        let settings = await backend.pauseSettings()
        guard beginning == beginnings else { return }
        let pauseId = await backend.startPause(appName: appName, appKey: appKey, day: IsoDay.string(from: now()))
        guard beginning == beginnings else {
            // A beginning overtaken after the server recorded its pause closes that pause, which no session shows.
            if let pauseId { close(pauseId: pauseId, waited: 0, openedTarget: false) }
            return
        }
        let session = Session(
            appName: appName,
            appKey: appKey,
            opening: opening,
            landingPage: settings.landingPage,
            duration: settings.waitSeconds,
            allowSkip: settings.allowSkip,
            pauseId: pauseId
        )
        self.session = session
        startClock(for: session.id, firstWait: unclaimedLimit) { $0.finish(openedTarget: false) }
    }

    /// Answers how the running session ends; when none runs, how the last one ended (the person stayed, before any
    /// ended).
    func end() async -> Outcome {
        guard session != nil else { return lastOutcome }
        let token = UUID()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                waiting?.continuation.resume(returning: .stayed)
                waiting = (token, continuation)
            }
        } onCancel: {
            Task { @MainActor in self.stopWaiting(token) }
        }
    }

    /// The answer of a cancelled `end()`: the person stayed, as far as its caller can tell.
    private func stopWaiting(_ token: UUID) {
        guard let waiting, waiting.token == token else { return }
        self.waiting = nil
        waiting.continuation.resume(returning: .stayed)
    }

    /// Lets the active scene `scene` show the chip, unless another scene already does or no session waits. The answer
    /// is the page the scene opens on, and the countdown starts.
    @discardableResult
    func claim(scene: UUID) -> AppBlockingLandingPage? {
        guard var session, self.scene == nil || self.scene == scene else { return nil }
        // A scene that comes back to a session it already counted down keeps the countdown and the page it is on.
        if session.timer != nil {
            self.scene = scene
            return nil
        }
        let timer = PauseTimer(startedAt: now(), duration: session.duration)
        session.timer = timer
        self.session = session
        self.scene = scene
        phase = timer.phase(at: now())
        startClock(for: session.id, firstWait: .seconds(session.duration)) { presenter in
            presenter.phase = .ready
            presenter.startClock(for: session.id, firstWait: presenter.idleAfterReady) {
                $0.finish(openedTarget: false)
            }
        }
        return session.landingPage
    }

    /// A scene that no longer shows the strip lets go of the session, so that another scene, or the same window after
    /// its view was made again, can show it; the countdown goes on.
    func release(scene: UUID) {
        guard self.scene == scene else { return }
        self.scene = nil
    }

    /// The person goes on to the app, now or once the wait is over: the pause is recorded as opened, the window in
    /// which the next pause before this app is skipped starts, and the links to open in order are answered, none when
    /// the person's own next action opens the app. The window starts before the app opens, because opening it is what
    /// starts the next pause.
    func open() -> [URL] {
        guard
            let ended = finish(openedTarget: true),
            case .links(let links) = ended.opening
        else { return [] }
        return links
    }

    /// The person stays in Alldots: the pause is recorded as one the app was not opened after. With `sessionId`, only
    /// that session ends: a banner swiped away reports after it left, when a newer session may run.
    func stay(sessionId: Session.ID? = nil) {
        if let sessionId, session?.id != sessionId { return }
        finish(openedTarget: false)
    }

    // MARK: - Private
    @discardableResult
    private func finish(openedTarget: Bool) -> Session? {
        guard let session else { return nil }
        clock?.cancel()
        clock = nil
        self.session = nil
        scene = nil
        phase = .counting
        if openedTarget { grace.open(for: session.appName) }
        record(session, openedTarget: openedTarget)
        lastOutcome = openedTarget ? .opened : .stayed
        waiting?.continuation.resume(returning: lastOutcome)
        waiting = nil
        return session
    }

    private func record(_ session: Session, openedTarget: Bool) {
        guard let pauseId = session.pauseId else { return }
        close(pauseId: pauseId, waited: session.timer?.waited(at: now()) ?? 0, openedTarget: openedTarget)
    }

    private func close(pauseId: String, waited: Int, openedTarget: Bool) {
        let backend = backend
        let run = Task { @MainActor in
            _ = await backend.endPause(pauseId: pauseId, waitedSeconds: waited, openedTarget: openedTarget)
            return true
        }
        keepRunning(run)
    }

    /// Replaces the clock with one that waits `firstWait` and then runs `then`, unless the session ended meanwhile.
    private func startClock(
        for id: UUID,
        firstWait: Duration,
        then: @escaping @MainActor (AppPausePresenter) -> Void
    ) {
        clock?.cancel()
        let sleep = sleep
        clock = Task { [weak self] in
            do { try await sleep(firstWait) } catch { return }
            guard let self, session?.id == id else { return }
            then(self)
        }
    }
}
