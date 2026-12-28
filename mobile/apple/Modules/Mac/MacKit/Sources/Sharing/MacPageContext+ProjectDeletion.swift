import AppKit
import Combine

extension MacPageContext {

    /// Deletes the project `projectId` for this page. A shared one is asked about and ended first, any other is deleted
    /// as every item is (`ordinary`). One runs at a time, so that a second request asks nothing twice.
    ///
    /// The context runs it and not the view, which stays mounted behind other pages: a page that leaves the screen
    /// before the person answered asks and sends nothing. A deletion already sent still runs `gone`, also when nobody
    /// shows the page any more, and tells its failure.
    public func deleteProject(
        _ projectId: String,
        title: String,
        with shared: MacSharedProjectDeletion,
        share: @escaping @MainActor () -> Void,
        ordinary: @escaping @MainActor () -> Void,
        gone: @escaping @MainActor () -> Void
    ) {
        guard projectDeletion == nil else { return }
        let window = NSApp.keyWindow
        let task = Task { [weak self] in
            let outcome = await shared(projectId, title: title, over: window, share: share)
            if outcome == .gone { gone() }
            if outcome == .ordinary, !Task.isCancelled { ordinary() }
            self?.projectDeletion = nil
        }
        projectDeletion = task
        projectDeletionLeft = $isActive.filter { !$0 }.sink { _ in task.cancel() }
    }
}
