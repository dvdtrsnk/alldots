import AppKit
import MacKit
import MacShell

// MARK: - Keys by place
extension MacMainMenu {

    /// The shortcuts whose characters a Czech or another national keyboard has elsewhere or only with Shift, by the
    /// place of the key: the digits, the brackets, the backslash, plus and minus. ⌃Tab is read here because a menu
    /// item shows only one of the two ways to the next tab.
    func followKeysByPlace() {
        keys = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            MainActor.assumeIsolated { self?.takes(event) ?? false } ? nil : event
        }
    }

    private func takes(_ event: NSEvent) -> Bool { windows.keyModel.map { takes(event, in: $0) } ?? false }

    /// Whether `event`, pressed in the window of `model`, was one of the keys and did what it stands for.
    func takes(_ event: NSEvent, in model: MacWindowModel) -> Bool {
        guard !model.isCovered else { return false }
        let flags = event.modifierFlags.intersection([.command, .shift, .option, .control])
        if event.keyCode == 48, flags == .control || flags == [.control, .shift] {
            model.selectTab(steps: flags.contains(.shift) ? -1 : 1)
            return true
        }
        guard flags == .command || flags == [.command, .shift], let key = Self.places[event.keyCode],
              !taken.contains(MacShortcut(key, flags))
        else { return false }
        return flags == .command ? press(key, model) : pressShifted(key, model)
    }

    private static var places: [UInt16: String] {
        [
            18: "1", 19: "2", 20: "3", 21: "4", 23: "5", 22: "6", 26: "7", 28: "8", 25: "9", 29: "0", 33: "[",
            30: "]", 42: "\\", 24: "+", 27: "-"
        ]
    }

    private func press(_ key: String, _ model: MacWindowModel) -> Bool {
        let preferences = composition.preferences
        switch key {
        case "[": model.goBack()
        case "]": model.goForward()
        case "\\": preferences.isSidebarHidden.toggle()
        case "+": preferences.zoomIn()
        case "-": preferences.zoomOut()
        case "0": preferences.zoomReset()
        default: Int(key).map(model.selectTab(number:))
        }
        return true
    }

    private func pressShifted(_ key: String, _ model: MacWindowModel) -> Bool {
        switch key {
        case "[": model.selectTab(steps: -1)
        case "]": model.selectTab(steps: 1)
        case "+": composition.preferences.zoomIn()
        default: return false
        }
        return true
    }
}
