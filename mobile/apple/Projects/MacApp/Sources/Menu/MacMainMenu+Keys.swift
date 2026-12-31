import AppKit
import MacKit
import MacShell

// MARK: - Keys by place
extension MacMainMenu {

    /// The keys a menu item alone would not catch: those a Czech or another national keyboard has elsewhere or only
    /// with Shift, which are read by the place of the key, and those of the numbered commands, which have no items.
    /// ⌃Tab is read here because a menu item shows only one of the two ways to the next tab.
    func followKeysByPlace() {
        keys = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            MainActor.assumeIsolated { self?.takes(event) ?? false } ? nil : event
        }
    }

    private func takes(_ event: NSEvent) -> Bool { windows.keyModel.map { takes(event, in: $0) } ?? false }

    /// Whether `event`, pressed in the window of `model`, was one of the keys and did what it stands for.
    func takes(_ event: NSEvent, in model: MacWindowModel) -> Bool {
        guard !model.isCovered, let pressed = MacShortcut(event: event), !taken.contains(pressed) else { return false }
        if let action = store.action(for: pressed) {
            guard MacShortcut.isReadByPlace(event) || action.isNumbered else { return false }
            perform(action, on: model)
            return true
        }
        // The ways to a command that stay beside the chosen keys, as browsers have them.
        let steps: [MacShortcut: MacAppAction] = [
            MacShortcut(MacShortcut.tab, .control): .nextTab,
            MacShortcut(MacShortcut.tab, [.control, .shift]): .previousTab,
            MacShortcut("]", [.command, .shift]): .nextTab,
            MacShortcut("[", [.command, .shift]): .previousTab,
            MacShortcut("+", [.command, .shift]): .zoomIn
        ]
        guard let action = steps[pressed] else { return false }
        perform(action, on: model)
        return true
    }

    /// Does what `action` stands for in the window of `model`.
    func perform(_ action: MacAppAction, on model: MacWindowModel) {
        switch action {
        case .tab(let number): model.selectTab(number: number)
        case .workspace(let number): model.selectWorkspace(number: number)
        case .split(let number): model.focusPane(number: number)
        case .area(let number):
            let areas = MacShellPlaces.areas(composition.shell)
            if areas.indices.contains(number - 1) { model.open(areas[number - 1].destination) }
        default:
            if let command = Self.windowCommands[action] { return command(model) }
            appCommands(model)[action]?()
        }
    }

    /// The actions that only the window's model takes part in.
    static let windowCommands: [MacAppAction: @MainActor (MacWindowModel) -> Void] = [
        .newTab: { $0.newTab() }, .reopenTab: { $0.reopenTab() }, .closeTab: { $0.closeFront() },
        .nextTab: { $0.selectTab(steps: 1) }, .previousTab: { $0.selectTab(steps: -1) },
        .pinTab: { $0.togglePinOfActiveTab() },
        .newWorkspace: { $0.newWorkspace() }, .closeWorkspace: { $0.closeActiveWorkspace() },
        .nextWorkspace: { $0.selectWorkspace(steps: 1) }, .previousWorkspace: { $0.selectWorkspace(steps: -1) },
        .addSplit: { $0.addSplit() }, .closeSplit: { $0.closeSplit() },
        .nextSplit: { $0.focusPane(steps: 1) }, .previousSplit: { $0.focusPane(steps: -1) },
        .moveTabLeft: { $0.moveActiveTab(panes: -1) }, .moveTabRight: { $0.moveActiveTab(panes: 1) },
        .growSplit: { $0.resizeFocusedPane(by: 0.05) }, .shrinkSplit: { $0.resizeFocusedPane(by: -0.05) },
        .equalizeSplits: { $0.equalizeSplits() },
        .newTask: { $0.create(MacCreation.task.what) }, .newEvent: { $0.create(MacCreation.event.what) },
        .newProject: { $0.create(MacCreation.project.what) }, .newCapture: { $0.create(MacCreation.capture.what) },
        .newMessage: { $0.create(MacCreation.mail.what) },
        .find: { $0.find() }, .findNext: { $0.findNext() }, .findPrevious: { $0.findPrevious() },
        .toggleSemp: { $0.toggleSemp() }, .back: { $0.goBack() }, .forward: { $0.goForward() },
        .previousInPeek: { $0.stepPeek(-1) }, .nextInPeek: { $0.stepPeek(1) },
        .search: { $0.toggleSearch() }, .today: { $0.open(.journal()) },
        .closeWindow: { $0.nativeWindow()?.performClose(nil) }
    ]

    /// The actions that change the app around the window.
    func appCommands(_ model: MacWindowModel) -> [MacAppAction: () -> Void] {
        let preferences = composition.preferences
        return [
            .newWindow: { [windows] in windows.open() },
            .toggleSidebar: { preferences.isSidebarHidden.toggle() },
            .zoomIn: { preferences.zoomIn() }, .zoomOut: { preferences.zoomOut() },
            .zoomReset: { preferences.zoomReset() }
        ]
    }
}
