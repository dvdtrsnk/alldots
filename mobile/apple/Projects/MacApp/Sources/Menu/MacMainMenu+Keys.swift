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

    // One case for each command is long but no tangle.
    // swiftlint:disable cyclomatic_complexity
    /// Does what `action` stands for in the window of `model`. A new command does not compile until it has a case.
    func perform(_ action: MacAppAction, on model: MacWindowModel) {
        switch action {
        case .tab(let number): model.selectTab(number: number)
        case .workspace(let number): model.selectWorkspace(number: number)
        case .split(let number): model.focusPane(number: number)
        case .area(let number):
            let areas = MacShellPlaces.areas(composition.shell)
            if areas.indices.contains(number - 1) { model.open(areas[number - 1].destination) }
        case .newTab: model.newTab()
        case .reopenTab: model.reopenTab()
        case .closeTab: model.closeFront()
        case .newWorkspace: model.newWorkspace()
        case .closeWorkspace: model.closeActiveWorkspace()
        case .newWindow: windows.open()
        case .closeWindow: model.nativeWindow()?.performClose(nil)
        case .newTask: model.create(MacCreation.task.what)
        case .newEvent: model.create(MacCreation.event.what)
        case .newProject: model.create(MacCreation.project.what)
        case .newCapture: model.create(MacCreation.capture.what)
        case .newMessage: model.create(MacCreation.mail.what)
        case .find: model.find()
        case .findNext: model.findNext()
        case .findPrevious: model.findPrevious()
        case .toggleSidebar: composition.preferences.isSidebarHidden.toggle()
        case .toggleSemp: model.toggleSemp()
        case .zoomIn: composition.preferences.zoomIn()
        case .zoomOut: composition.preferences.zoomOut()
        case .zoomReset: composition.preferences.zoomReset()
        case .nextTab: model.selectTab(steps: 1)
        case .previousTab: model.selectTab(steps: -1)
        case .pinTab: model.togglePinOfActiveTab()
        case .nextWorkspace: model.selectWorkspace(steps: 1)
        case .previousWorkspace: model.selectWorkspace(steps: -1)
        case .addSplit: model.addSplit()
        case .closeSplit: model.closeSplit()
        case .nextSplit: model.focusPane(steps: 1)
        case .previousSplit: model.focusPane(steps: -1)
        case .moveTabLeft: model.moveActiveTab(panes: -1)
        case .moveTabRight: model.moveActiveTab(panes: 1)
        case .growSplit: model.resizeFocusedPane(by: 0.05)
        case .shrinkSplit: model.resizeFocusedPane(by: -0.05)
        case .equalizeSplits: model.equalizeSplits()
        case .back: model.goBack()
        case .forward: model.goForward()
        case .previousInPeek: model.stepPeek(-1)
        case .nextInPeek: model.stepPeek(1)
        case .search: model.toggleSearch()
        case .today: model.open(.journal())
        }
    }
    // swiftlint:enable cyclomatic_complexity
}
