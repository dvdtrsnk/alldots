import AppKit
import CoreKit
@testable import MacCalendar

/// Collects the questions; the test answers them.
@MainActor
final class ScriptedCalendarAsking: CalendarAsking {

    private(set) var answers: [@MainActor (CalendarChangeScope?) -> Void] = []
    private(set) var occurrences: [@MainActor (Bool?) -> Void] = []
    private(set) var withdrawals = 0
    private(set) var told: [FailureKind?] = []
    private(set) var toldBinding = 0
    private(set) var done: [@MainActor () -> Void] = []

    func askScope(near window: NSWindow?, answer: @escaping @MainActor (CalendarChangeScope?) -> Void) {
        answers.append(answer)
    }

    func askOccurrence(near window: NSWindow?, answer: @escaping @MainActor (Bool?) -> Void) {
        occurrences.append(answer)
    }

    func tell(_ failure: FailureKind?, near window: NSWindow?, done: @escaping @MainActor () -> Void) {
        told.append(failure)
        self.done.append(done)
    }

    func tellBindingRefused(near window: NSWindow?, done: @escaping @MainActor () -> Void) {
        toldBinding += 1
        self.done.append(done)
    }

    func withdraw() { withdrawals += 1 }
}
