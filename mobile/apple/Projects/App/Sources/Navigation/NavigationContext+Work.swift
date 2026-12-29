import CoreKit

// MARK: - Tasks and Podrobnosti
extension NavigationContext {

    /// Presents the Podrobnosti sheet of the task or event `id` over the stack of `tab`: the one call every screen that
    /// lists tasks or events uses to open one. The Calendar opens it for an event and a task alike; the Tasks screen
    /// opens it for a task. An event's sheet opens on `opening`, its Podrobnosti or its page, and switches between
    /// the two. The sheet edits the item in place and tells the open lists to load again. `space` is the shared space
    /// the item belongs to, nil for the person's own.
    func showDetails(
        kind: ItemKind,
        id: String,
        from tab: AppTab,
        opening: EventSheetPage = .details,
        space: String? = nil
    ) {
        presentSheet(
            .details(ItemDetailsTarget(kind: kind, id: id, tab: tab, opening: opening, space: space)),
            from: tab
        )
    }

    /// Pushes the Tasks screen, started as `start` says (today or the tasks of a project), onto the stack of `tab`;
    /// `space` is the shared space the project belongs to, nil for the person's own.
    func showTasks(_ start: TasksStart, in tab: AppTab, space: String? = nil) {
        push(.tasks(start, tab: tab, space: space), in: tab)
    }
}

// MARK: - Inbox
extension NavigationContext {

    /// Pushes the Inbox onto the stack of `tab`.
    func showInbox(in tab: AppTab) {
        push(.inbox(tab: tab), in: tab)
    }
}
