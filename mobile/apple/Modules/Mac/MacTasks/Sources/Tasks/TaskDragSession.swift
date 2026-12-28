import AppKit
import Combine
import CoreKit
import MacKit
import SwiftUI

/// The tasks being dragged in one list, and where they would go. The drag itself is the system's, so a task can also be
/// let go on Semp or on another app.
@MainActor
final class TaskDragSession: ObservableObject {

    // MARK: - Published Properties
    @Published private(set) var ids: [String] = []
    @Published private(set) var place: TaskDropPlace?
    /// Whether the dragged tasks are over the list. `ids` stay when they are let go elsewhere, as nothing tells of it.
    @Published private(set) var isOver = false

    // MARK: - Properties
    /// Where each line of the list is, in the space of the list's content.
    var frames: [TaskListLine: CGRect] = [:]
    /// How far below the top of the scrolled content the list begins.
    var listTop: CGFloat?
    /// The drag on the system's pasteboard that `ids` belong to; another one, from Semp or another window, is not ours.
    private var change: Int?

    // MARK: - Methods
    func begin(_ ids: [String]) {
        self.ids = ids
        change = nil
        leave()
    }

    /// The tasks are held over the list, where they would go to `found`.
    func hold(at found: TaskDropPlace?) {
        if place != found { place = found }
        if !isOver { isOver = true }
    }

    /// They left the list, or were let go.
    func leave() {
        place = nil
        isOver = false
    }

    /// Whether the drag over the list is the one that began in it.
    func isOwn() -> Bool {
        guard !ids.isEmpty else { return false }
        let current = NSPasteboard(name: .drag).changeCount
        if change == nil { change = current }
        return change == current
    }

    func end() {
        ids = []
        change = nil
        leave()
    }
}

/// A line of the list whose place is kept for a drag.
enum TaskListLine: Hashable {

    case header(TaskSectionKind)
    case row(String)
}

/// Follows a drag over the list, scrolls it near its edges and moves the tasks where they are let go.
struct TaskDropDelegate: DropDelegate {

    // MARK: - Dependencies
    let session: TaskDragSession
    let isEnabled: Bool
    /// The place under the pointer at a height of the list's content.
    let place: @MainActor (CGFloat) -> TaskDropPlace?
    /// Tells how high in the content the pointer is, for the scrolling at the edges; nil once it left.
    let hover: @MainActor (CGFloat?) -> Void
    let move: @MainActor ([String], TaskDropPlace) -> Void

    // MARK: - DropDelegate
    func validateDrop(info: DropInfo) -> Bool {
        // Asked first, so that the drag is known as the list's own also where it may not be dropped.
        let isOwn = session.isOwn()
        return isEnabled && isOwn
    }

    func dropUpdated(info: DropInfo) -> DropProposal? {
        // The system tells of the pointer once more after the drop, when nothing is dragged any more.
        guard !session.ids.isEmpty else { return nil }
        let found = place(info.location.y)
        session.hold(at: found)
        hover(info.location.y)
        return DropProposal(operation: found == nil ? .forbidden : .move)
    }

    func dropExited(info: DropInfo) {
        session.leave()
        hover(nil)
    }

    func performDrop(info: DropInfo) -> Bool {
        let found = place(info.location.y)
        let ids = session.ids
        hover(nil)
        session.end()
        guard let found, !ids.isEmpty else { return false }
        move(ids, found)
        return true
    }
}

// MARK: - Provider
extension MacSempDrag {

    /// The drag of a row, which Semp takes as the task and another app as its title.
    var itemProvider: NSItemProvider {
        let provider = NSItemProvider()
        provider.register(self)
        return provider
    }
}
