import AppKit
import CoreKit
@testable import MacCalendar

/// Collects the questions; the test answers them.
@MainActor
final class ScriptedCalendarAsking: CalendarAsking {

    private(set) var answers: [@MainActor (CalendarChangeScope?) -> Void] = []
    var scopeNow: @MainActor () -> CalendarChangeScope? = { nil }
    private(set) var told: [FailureKind?] = []
    private(set) var done: [@MainActor () -> Void] = []

    func askScope(near window: NSWindow?, answer: @escaping @MainActor (CalendarChangeScope?) -> Void) {
        answers.append(answer)
    }

    func askScopeNow() -> CalendarChangeScope? { scopeNow() }

    func tell(_ failure: FailureKind?, near window: NSWindow?, done: @escaping @MainActor () -> Void) {
        told.append(failure)
        self.done.append(done)
    }
}
