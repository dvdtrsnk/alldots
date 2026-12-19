import CoreKit
import Foundation

/// The debug tool of shortcut triggers: posts a local notification at a moment the developer chooses, carrying a debug
/// code (`DebugTriggerPlan`) that a debug shortcut filters on, and lists and cancels the ones waiting. It holds the
/// notification center's permission, the waiting notifications and what went wrong; the system's notification center
/// does the posting.
@MainActor
final class DebugTriggerViewModel: ObservableObject {

    /// What the notification center lets the app do.
    enum Permission: Equatable {

        case undecided
        case denied
        case allowed
    }

    /// Why a trigger was not posted.
    enum Failure: Equatable {

        case notAllowed
        case inThePast
    }

    /// A debug trigger waiting to be posted.
    struct Waiting: Identifiable, Equatable {

        let id: String
        let code: String
        let date: Date
    }

    // MARK: - Published Properties
    @Published private(set) var permission = Permission.undecided
    @Published private(set) var waiting: [Waiting] = []
    @Published private(set) var busy = false
    @Published var failure: Failure?

    // MARK: - Dependencies
    private let center: any LocalNotificationCenter
    private let now: @MainActor () -> Date
    private let title: String
    private let line: String

    // MARK: - Init
    init(
        center: any LocalNotificationCenter = SystemNotificationCenter(),
        now: @escaping @MainActor () -> Date = { Date() },
        title: String = String(localized: "debug.trigger.notification.title"),
        line: String = String(localized: "debug.trigger.notification.line")
    ) {
        self.center = center
        self.now = now
        self.title = title
        self.line = line
    }

    // MARK: - Methods
    /// Reads the permission and the waiting triggers again.
    func refresh() async {
        if await center.isAuthorized() {
            permission = .allowed
        } else {
            permission = await center.isUndecided() ? .undecided : .denied
        }
        let held = await center.pending()
        waiting = held
            .compactMap { notification in
                DebugTriggerPlan.code(ofIdentifier: notification.identifier).map {
                    Waiting(id: notification.identifier, code: $0, date: notification.date)
                }
            }
            .sorted { ($0.date, $0.id) < ($1.date, $1.id) }
    }

    func requestPermission() async {
        _ = await center.requestAuthorization()
        await refresh()
    }

    /// Posts `code` `seconds` from now.
    func post(code: String, in seconds: TimeInterval) async {
        await post(code: code, at: now().addingTimeInterval(seconds))
    }

    /// Posts `code` at `date`, in whole seconds, and says why when it cannot.
    func post(code: String, at date: Date) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        await refresh()
        guard permission == .allowed else {
            failure = .notAllowed
            return
        }
        guard let moment = DebugTriggerPlan.moment(at: date, after: now()) else {
            failure = .inThePast
            return
        }
        await center.schedule(
            LocalNotification(
                identifier: DebugTriggerPlan.identifier(code: code, at: moment),
                title: title,
                body: DebugTriggerPlan.body(line: line, code: code),
                userInfo: [:],
                date: moment
            )
        )
        await refresh()
    }

    func cancel(_ identifier: String) async {
        center.removePending([identifier])
        await refresh()
    }

    func cancelAll() async {
        center.removePending(waiting.map(\.id))
        await refresh()
    }
}
