import Foundation

/// What an undoable change was, which the app names in its own words in the system's "Undo …" alert and menu.
public enum UndoKind: Equatable, Sendable, CaseIterable {

    case addTask
    case deleteTask
    case editTask
    case completeTask
    case flagTask
    case moveTask
    case editItem
    case deleteItem
    case addItem
    case moveItem
    case markMail
    case flagMail
    case archiveMail
    case trashMail
    case editNote
}

/// The changes of a scene that can be taken back and repeated, whichever screen made them.
@MainActor
public protocol UndoModel: AnyObject, Sendable {

    /// The kind of each change stored from now on, each delivered once and in order. A newer stream ends the older.
    func recordings() -> AsyncStream<UndoKind>
    /// Why a change could not be taken back or repeated, each delivered once and in order.
    func failures() -> AsyncStream<FailureKind>
    /// Takes back the newest change.
    func undo()
    /// Repeats the change that `undo` took back.
    func redo()
    /// Forgets every change, for a session that ended.
    func clear()
}

/// An undo model for previews and tests that records the calls and delivers what the test scripts.
@MainActor
public final class ScriptedUndoModel: UndoModel {

    // MARK: - Properties
    public private(set) var undoCalls = 0
    public private(set) var redoCalls = 0
    public private(set) var clearCalls = 0
    private let recorded = EffectQueue<UndoKind>()
    private let failed = EffectQueue<FailureKind>()

    // MARK: - Init
    public init() {}

    // MARK: - Scripting
    public func record(_ kind: UndoKind) {
        recorded.send(kind)
    }

    public func fail(_ kind: FailureKind) {
        failed.send(kind)
    }

    // MARK: - UndoModel
    public func recordings() -> AsyncStream<UndoKind> { recorded.stream() }

    public func failures() -> AsyncStream<FailureKind> { failed.stream() }

    public func undo() { undoCalls += 1 }

    public func redo() { redoCalls += 1 }

    public func clear() { clearCalls += 1 }
}
