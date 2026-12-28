import AppKit
import CoreKit
import MacKit

// MARK: - Items
extension CalendarBoard {

    /// The night of the day the calendar is on: the one that begins on it, else the one that ends on it.
    var night: String? {
        guard mode == .day || mode == .week, let state = days[day] else { return nil }
        return (state.sleepEvening ?? state.sleepMorning)?.night
    }

    func open(_ item: CalendarItem, _ disposition: MacDisposition?) {
        guard item.hasDetails else { return }
        isOpen = false
        open(.item(kind: item.isTask ? .task : .event, id: item.id, spaceId: item.spaceId), disposition)
    }

    /// Deletes at once, as the system Calendar does, and undo brings it back; an occurrence of a repeating event asks
    /// first whether the later ones go too.
    func delete(_ item: CalendarItem) {
        guard item.editable, item.kind == .event || item.kind == .task else { return }
        isOpen = false
        if item.repeating {
            deleting = item
        } else {
            selection = nil
            send(.edit(.delete(itemId: item.id)))
        }
    }

    func answerDelete(following: Bool) {
        guard let item = deleting else { return }
        deleting = nil
        selection = nil
        send(.edit(following ? .deleteFollowing(itemId: item.id) : .delete(itemId: item.id)))
    }

    func copy(_ item: CalendarItem, cutting: Bool) {
        guard cutting ? item.editable : item.copyable, item.kind == .event || item.kind == .task else { return }
        send(.edit(cutting ? .cut(itemId: item.id) : .copy(itemId: item.id)))
    }

    /// Puts what was cut or copied on the empty place last clicked, or on the present day; at its own time where the
    /// place says none.
    func paste() {
        let place = pastePlace ?? (day, nil)
        paste(on: place.day, minutes: place.minutes)
    }

    func paste(on day: CalDay, minutes: Int?) {
        guard state.clipboard != nil else { return }
        send(.edit(.pasteAt(day: day.key, rawStart: minutes)))
    }

    func edit(_ command: CalendarEditCommand) {
        switch command {
        case .paste: paste()
        case .cut: selectedItem.map { copy($0, cutting: true) }
        case .copy: selectedItem.map { copy($0, cutting: false) }
        case .delete: selectedItem.map(delete)
        }
    }

    func canEdit(_ command: CalendarEditCommand) -> Bool {
        guard command != .paste else { return state.clipboard != nil }
        return selectedItem.map { (command == .copy ? $0.copyable : $0.editable) && $0.hasDetails } ?? false
    }

    func duplicate(_ item: CalendarItem) {
        guard item.editable, item.kind != .trace else { return }
        send(.edit(.duplicate(itemId: item.id)))
    }
}

// MARK: - Keys
extension CalendarBoard {

    /// A key pressed while nothing is being typed.
    func handle(_ press: MacKeyPress) -> Bool {
        guard press.isPlain else { return false }
        switch press.key {
        case .escape: return escape()
        case .tab: return selectNext(backwards: press.isShift)
        case .return: return openSelected()
        case .delete:
            guard let item = selectedItem else { return false }
            delete(item)
            return true
        case .leftArrow: page(-1)
        case .rightArrow: page(1)
        case .upArrow: return step(-1)
        case .downArrow: return step(1)
        case .character(let key): return press.isShift ? false : letter(key)
        case .space, .home, .end, .pageUp, .pageDown: return false
        }
        return true
    }

    private func letter(_ key: String) -> Bool {
        switch key {
        case "d": show(.day)
        case "w": show(.week)
        case "m": show(.month)
        case "y": show(.year)
        case "t": goToday()
        default: return false
        }
        return true
    }

    private func escape() -> Bool {
        if timeline?.cancelDrag() == true || month?.cancelDrag() == true { return true }
        if isDraftOpen {
            dropNewItem()
            return true
        }
        // First what stands beside the item closes, then the item is let go of.
        if isOpen || draft != nil || listedDay != nil {
            closeAll()
            reopenRefused()
            return true
        }
        guard selection != nil else { return false }
        selection = nil
        return true
    }

    private func openSelected() -> Bool {
        guard selection != nil else { return false }
        isOpen = true
        return true
    }

    /// Up and down scroll the hours, and in the month and the year go by a week.
    private func step(_ steps: Int) -> Bool {
        switch mode {
        case .day, .week:
            guard let timeline else { return false }
            let visible = timeline.scroll.contentView.bounds
            timeline.scrollHours(to: visible.minY + CGFloat(steps) * timeline.metrics.hourHeight)
        case .month: month.map { $0.go(toWeek: $0.restingWeek + steps * 7, animated: true) }
        case .year: move(to: day + steps * 7)
        }
        return true
    }

    /// Tab goes from one item to the next, through the days in view in order.
    private func selectNext(backwards: Bool) -> Bool {
        let run: ClosedRange<CalDay> = switch mode {
        case .day: day...day
        case .week: day.monday...(day.monday + 6)
        case .month: day.firstOfMonth...(day.firstOfMonth + (day.monthLength - 1))
        case .year: day...day
        }
        var seen: Set<String> = []
        var items: [(day: CalDay, item: CalendarItem)] = []
        for number in run.lowerBound.number...run.upperBound.number {
            let day = CalDay(number)
            // The month draws no traces.
            let ofDay = (days[day]?.items ?? [])
                .filter { $0.kind != .sleep && ($0.kind != .trace || mode != .month) }
            items += ofDay.filter { seen.insert($0.key).inserted }.map { (day, $0) }
        }
        guard !items.isEmpty else { return false }
        let present = items.firstIndex { $0.item.key == selection?.key }
        let step = backwards ? -1 : 1
        let index = present.map { ($0 + step + items.count) % items.count } ?? (backwards ? items.count - 1 : 0)
        let next = items[index]
        isOpen = false
        selection = Selection(key: next.item.key, id: next.item.id, day: next.day)
        timeline?.reveal(next.item.key, on: next.day)
        return true
    }
}

// MARK: - Menus
extension CalendarBoard {

    func menu(for target: CalendarMenuTarget) -> NSMenu? {
        let menu = NSMenu()
        menu.autoenablesItems = false
        switch target {
        case .item(let item, let day): fill(menu, with: item, on: day)
        case .empty(let day, let minutes): fill(menu, day: day, minutes: minutes)
        }
        return menu.items.isEmpty ? nil : menu
    }

    private func fill(_ menu: NSMenu, with item: CalendarItem, on day: CalDay) {
        // An event whose calendar decides says why it cannot be moved or removed.
        if let lock = item.calendarLock {
            let reason = NSMenuItem(title: lock.macText, action: nil, keyEquivalent: "")
            reason.isEnabled = false
            menu.addItem(reason)
            menu.addItem(.separator())
        }
        if item.hasDetails {
            menu.add("calendar.menu.showDetails") { [weak self] in
                self?.select(item, on: day, opens: true)
            }
            menu.add("calendar.menu.openPeek") { [weak self] in self?.open(item, .peek) }
            menu.add("calendar.menu.openTab") { [weak self] in self?.open(item, .newTab) }
            if item.kind == .event {
                menu.add("calendar.menu.openMeeting") { [weak self] in
                    self?.isOpen = false
                    self?.open(.meeting(eventId: item.id, spaceId: item.spaceId), .current)
                }
            }
        }
        if item.canToggle {
            menu.addItem(.separator())
            menu.add(item.isClosed ? "calendar.menu.markOpen" : "calendar.menu.markDone") { [weak self] in
                self?.send(.gesture(.toggleDone(itemId: item.id, inEventId: nil)))
            }
            if !item.skipped {
                menu.add("calendar.toggle.skip") { [weak self] in
                    self?.send(.gesture(.skipTask(itemId: item.id, inEventId: nil)))
                }
            }
        }
        if let target = item.sempTarget {
            menu.addItem(.separator())
            menu.add("calendar.menu.askSemp") { [weak self] in self?.askSemp(target) }
        }
        guard item.copyable, item.kind == .event || item.kind == .task else { return }
        menu.addItem(.separator())
        guard item.editable else {
            menu.add("calendar.menu.copy", key: "c") { [weak self] in self?.copy(item, cutting: false) }
            return
        }
        menu.add("calendar.menu.cut", key: "x") { [weak self] in self?.copy(item, cutting: true) }
        menu.add("calendar.menu.copy", key: "c") { [weak self] in self?.copy(item, cutting: false) }
        menu.add("calendar.menu.duplicate", key: "d") { [weak self] in self?.duplicate(item) }
        menu.addItem(.separator())
        menu.add("calendar.menu.delete") { [weak self] in self?.delete(item) }
    }

    private func fill(_ menu: NSMenu, day: CalDay, minutes: Int?) {
        menu.add("calendar.newEvent") { [weak self] in
            self?.create(on: day, minutes: minutes, allDay: minutes == nil && self?.mode != .month)
        }
        if let clipboard = state.clipboard {
            menu.add(title: CalendarItem.words("calendar.menu.paste", clipboard.title), key: "v") { [weak self] in
                self?.paste(on: day, minutes: minutes)
            }
        }
        guard mode != .day else { return }
        menu.addItem(.separator())
        menu.add("calendar.menu.showDay") { [weak self] in self?.show(.day, day: day) }
    }
}

/// A menu item that runs a closure.
final class CalendarMenuItem: NSMenuItem {

    private let run: @MainActor () -> Void

    init(title: String, key: String, run: @escaping @MainActor () -> Void) {
        self.run = run
        super.init(title: title, action: #selector(perform as () -> Void), keyEquivalent: key)
        target = self
    }

    @available(*, unavailable)
    required init(coder: NSCoder) { fatalError("init(coder:) is not used") }

    @objc
    private func perform() {
        let run = run
        MainActor.assumeIsolated { run() }
    }
}

// MARK: - Filling
extension NSMenu {

    func add(_ title: String.LocalizationValue, key: String = "", run: @escaping @MainActor () -> Void) {
        add(title: String(localized: title, bundle: .module), key: key, run: run)
    }

    func add(title: String, key: String = "", run: @escaping @MainActor () -> Void) {
        addItem(CalendarMenuItem(title: title, key: key, run: run))
    }
}
