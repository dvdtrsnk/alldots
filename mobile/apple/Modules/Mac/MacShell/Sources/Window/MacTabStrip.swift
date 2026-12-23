import AppKit
import DesignSystem
import MacKit
import SwiftUI

/// The top of the content: back and forward, the tabs and the button for a new one. What is left empty moves the
/// window.
struct MacTabStrip: View {

    // MARK: - Dependencies
    @ObservedObject var window: MacWindowModel
    /// The space at the leading edge, for the window's buttons while the sidebar is hidden.
    let inset: CGFloat
    let showSidebar: (() -> Void)?

    // MARK: - State
    @State private var drag: TabDrag?
    @State private var scroll = ScrollPosition()

    private struct TabDrag: Equatable {

        let id: UUID
        /// Where the tab's leading edge is while it is dragged.
        var edge: CGFloat
        let start: CGFloat
    }

    // MARK: - Body
    var body: some View {
        HStack(spacing: 2) {
            Color.clear.frame(width: inset, height: 1)
            if let showSidebar {
                Button(action: showSidebar) { Image(systemName: "sidebar.left") }
                    .macHelp(Text("sidebar.show", bundle: .module))
                    .accessibilityIdentifier(MacShellIdentifiers.sidebarToggle)
            }
            history
            GeometryReader { proxy in
                let layout = MacTabLayout(tabs: window.tabs, width: proxy.size.width - 32)
                HStack(spacing: 2) {
                    tabs(layout)
                    Button { window.newTab() } label: { Image(systemName: "plus") }
                        .macHelp(Text("tab.new", bundle: .module))
                        .accessibilityIdentifier(MacShellIdentifiers.newTab)
                    Spacer(minLength: 0)
                }
                .frame(maxHeight: .infinity)
            }
        }
        .buttonStyle(.macIcon)
        .padding(.horizontal, 8)
        .frame(height: MacMetrics.tabStripHeight)
        .background { MacWindowDragArea() }
        .background(MacColors.sidebar)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacShellIdentifiers.tabStrip)
    }
}

// MARK: - Subviews
private extension MacTabStrip {

    var history: some View {
        HStack(spacing: 0) {
            Button { window.goBack() } label: { Image(systemName: "chevron.left") }
                .disabled(!window.canGoBack)
                .macHelp(Text("history.back", bundle: .module))
                .accessibilityIdentifier(MacShellIdentifiers.back)
            Button { window.goForward() } label: { Image(systemName: "chevron.right") }
                .disabled(!window.canGoForward)
                .macHelp(Text("history.forward", bundle: .module))
                .accessibilityIdentifier(MacShellIdentifiers.forward)
        }
        .padding(.trailing, 4)
    }

    func tabs(_ layout: MacTabLayout) -> some View {
        ScrollView(.horizontal) {
            ZStack(alignment: .leading) {
                ForEach(Array(window.tabs.enumerated()), id: \.element.id) { index, tab in
                    item(tab, index: index, layout: layout)
                }
            }
            .frame(width: layout.total, height: MacMetrics.tabStripHeight, alignment: .leading)
        }
        .scrollIndicators(.never)
        .scrollDisabled(layout.total <= layout.visible)
        .scrollPosition($scroll)
        .frame(width: min(layout.total, layout.visible))
        .task(id: window.activeTabId) {
            // Once a tab that was just opened is laid out.
            await Task.yield()
            guard layout.total > layout.visible else { return }
            let middle = layout.offset(of: window.activeIndex) - (layout.visible - MacTabLayout.narrowest) / 2
            scroll.scrollTo(x: middle.clamped(to: 0...(layout.total - layout.visible)))
        }
    }

    func item(_ tab: MacTab, index: Int, layout: MacTabLayout) -> some View {
        let isDragged = drag?.id == tab.id
        let place = layout.offset(of: index)
        return MacTabItem(tab: tab, window: window, width: layout.width(of: tab)) { phase in
            moved(tab, phase, from: place, layout: layout)
        }
        .offset(x: isDragged ? drag?.edge ?? place : place)
        .zIndex(isDragged ? 1 : 0)
        .animation(isDragged ? nil : MacMetrics.animation, value: place)
    }

    func moved(_ tab: MacTab, _ phase: MacTabMouse.Drag, from place: CGFloat, layout: MacTabLayout) {
        switch phase {
        case .moved(let translation):
            let start = drag?.start ?? place
            let end = max(layout.total - layout.width(of: tab), 0)
            drag = TabDrag(id: tab.id, edge: (start + translation).clamped(to: 0...end), start: start)
            if let drag { window.move(tab.id, to: layout.index(at: drag.edge + layout.width(of: tab) / 2)) }
        case .ended(let isOutside):
            drag = nil
            if isOutside { window.moveToNewWindow(tab.id) }
        }
    }
}

/// Where the tabs of a strip stand: pinned ones show their icon only, the others share the width that is left, and
/// once they cannot get narrower the strip scrolls.
struct MacTabLayout {

    // MARK: - Constants
    static let widest: CGFloat = 220
    static let narrowest: CGFloat = 46
    static let pinned: CGFloat = 38
    static let gap: CGFloat = 2

    // MARK: - Properties
    /// The width the tabs may take.
    let visible: CGFloat
    private let share: CGFloat
    private let pins: Int
    private let count: Int

    // MARK: - Init
    @MainActor
    init(tabs: [MacTab], width: CGFloat) {
        self.init(count: tabs.count, pins: tabs.filter(\.isPinned).count, width: width)
    }

    init(count: Int, pins: Int, width: CGFloat) {
        visible = max(width, 0)
        self.pins = pins
        self.count = count
        let others = count - pins
        let left = width - CGFloat(pins) * (Self.pinned + Self.gap)
        share = others == 0 ? 0 : (left / CGFloat(others) - Self.gap).clamped(to: Self.narrowest...Self.widest)
    }

    // MARK: - Reading
    var total: CGFloat { offset(of: count) }

    @MainActor
    func width(of tab: MacTab) -> CGFloat { tab.isPinned ? Self.pinned : share }

    func offset(of index: Int) -> CGFloat {
        CGFloat(min(index, pins)) * (Self.pinned + Self.gap) + CGFloat(max(index - pins, 0)) * (share + Self.gap)
    }

    /// The tab at `point` of the strip.
    func index(at point: CGFloat) -> Int { (0..<count).last { offset(of: $0) <= point } ?? 0 }
}

/// One tab: its icon and title, a button that closes it under the pointer, and the active one raised to the page.
private struct MacTabItem: View {

    // MARK: - Dependencies
    let tab: MacTab
    let window: MacWindowModel
    let width: CGFloat
    let onDrag: @MainActor (MacTabMouse.Drag) -> Void
    @ObservedObject private var context: MacPageContext
    @ObservedObject private var projects = MacProjectColors.shared
    @State private var isHovering = false

    // MARK: - Init
    init(tab: MacTab, window: MacWindowModel, width: CGFloat, onDrag: @escaping @MainActor (MacTabMouse.Drag) -> Void) {
        self.tab = tab
        self.window = window
        self.width = width
        self.onDrag = onDrag
        context = tab.pages.current.context
    }

    // MARK: - Body
    var body: some View {
        HStack(spacing: 6) {
            if !showsOnlyClose { MacPageIconView(context.displayIcon, size: 16) }
            if width >= 70 {
                Text(verbatim: context.displayTitle)
                    .font(MacTypography.body)
                    .foregroundStyle(isActive ? .primary : .secondary)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if showsClose { Color.clear.frame(width: 16) }
        }
        .padding(.horizontal, 9)
        .frame(width: width, height: 28)
        .background { shape }
        .overlay { mouse }
        .overlay(alignment: showsOnlyClose ? .center : .trailing) { if showsClose { close } }
        .frame(height: MacMetrics.tabStripHeight)
        .onHover { isHovering = $0 }
        .help(context.displayTitle)
        .accessibilityElement(children: .contain)
    }
}

// MARK: - Subviews
private extension MacTabItem {

    var isActive: Bool { window.activeTabId == tab.id }

    var showsClose: Bool { isHovering && !tab.isPinned && (width >= 70 || isActive) }

    /// A tab too narrow for both shows the button in place of the icon.
    var showsOnlyClose: Bool { showsClose && width < 70 }

    var shape: some View {
        RoundedRectangle(cornerRadius: 7)
            .fill(isActive ? Self.raised : Color.primary.opacity(isHovering ? MacMetrics.Fill.hover : 0))
            .shadow(color: .black.opacity(isActive ? 0.12 : 0), radius: 1.5, y: 0.5)
            .overlay {
                RoundedRectangle(cornerRadius: 7)
                    .strokeBorder(Color.primary.opacity(isActive ? 0.07 : 0), lineWidth: 0.5)
            }
    }

    static var raised: Color { Color(light: 0xFFFFFF, dark: 0x26272B) }

    var close: some View {
        Button { window.close(tab.id) } label: {
            Image(systemName: "xmark").font(.system(size: 9, weight: .bold))
        }
        .buttonStyle(.macRowIcon)
        .scaleEffect(0.82)
        .padding(.trailing, showsOnlyClose ? 0 : 4)
        .accessibilityLabel(Text("tab.close", bundle: .module))
        .accessibilityIdentifier(MacShellIdentifiers.tabClosePrefix + context.displayTitle)
    }

    var mouse: some View {
        MacTabMouse(
            select: { window.select(tab.id) },
            close: { window.close(tab.id) },
            drag: onDrag,
            menu: { MacTabMenu.make(tab: tab, window: window) }
        )
        .accessibilityElement()
        .accessibilityLabel(Text(verbatim: context.displayTitle))
        .accessibilityAddTraits(isActive ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction { window.select(tab.id) }
        .accessibilityIdentifier(MacShellIdentifiers.tabPrefix + context.displayTitle)
    }
}

/// The mouse of a tab, read by an AppKit view because the strip stands where the window's title bar is: SwiftUI's
/// gestures there would let the window move, and they know no middle button.
struct MacTabMouse: NSViewRepresentable {

    // MARK: - Drag
    enum Drag {

        case moved(CGFloat)
        /// `isOutside` when the tab was let go away from the strip.
        case ended(isOutside: Bool)
    }

    // MARK: - Dependencies
    let select: @MainActor () -> Void
    let close: @MainActor () -> Void
    let drag: @MainActor (Drag) -> Void
    let menu: @MainActor () -> NSMenu

    // MARK: - NSViewRepresentable
    func makeNSView(context: Context) -> MouseView { MouseView() }

    func updateNSView(_ view: MouseView, context: Context) { view.mouse = self }

    final class MouseView: NSView {

        // MARK: - Properties
        var mouse: MacTabMouse?
        private var start: NSPoint?
        private var isDragging = false

        // MARK: - NSView
        override var mouseDownCanMoveWindow: Bool { false }

        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

        override func mouseDown(with event: NSEvent) {
            start = event.locationInWindow
            isDragging = false
            mouse?.select()
        }

        override func mouseDragged(with event: NSEvent) {
            guard let start else { return }
            let moved = event.locationInWindow.x - start.x
            if !isDragging, abs(moved) < 4, abs(event.locationInWindow.y - start.y) < 12 { return }
            isDragging = true
            mouse?.drag(.moved(moved))
        }

        override func mouseUp(with event: NSEvent) {
            defer { start = nil }
            guard isDragging, let start else { return }
            isDragging = false
            mouse?.drag(.ended(isOutside: abs(event.locationInWindow.y - start.y) > 90))
        }

        override func otherMouseUp(with event: NSEvent) {
            if event.buttonNumber == 2 { mouse?.close() }
        }

        override func menu(for event: NSEvent) -> NSMenu? { mouse?.menu() }
    }
}

/// The context menu of a tab.
@MainActor
enum MacTabMenu {

    static func make(tab: MacTab, window: MacWindowModel) -> NSMenu {
        let menu = NSMenu()
        menu.autoenablesItems = false
        let others = window.tabs.filter { $0.id != tab.id && !$0.isPinned }
        let index = window.tabs.firstIndex { $0.id == tab.id } ?? 0
        let right = window.tabs[(index + 1)...].filter { !$0.isPinned }
        menu.addItem(item("tab.close") { window.close(tab.id) })
        menu.addItem(item("tab.closeOthers", isEnabled: !others.isEmpty) { window.closeOthers(tab.id) })
        menu.addItem(item("tab.closeRight", isEnabled: !right.isEmpty) { window.closeToTheRight(of: tab.id) })
        menu.addItem(.separator())
        menu.addItem(item("tab.duplicate") { window.duplicate(tab.id) })
        menu.addItem(item(tab.isPinned ? "tab.unpin" : "tab.pin") { window.togglePin(tab.id) })
        menu.addItem(item("tab.toNewWindow", isEnabled: window.tabs.count > 1) { window.moveToNewWindow(tab.id) })
        return menu
    }

    private static func item(
        _ title: String.LocalizationValue,
        isEnabled: Bool = true,
        action: @escaping @MainActor () -> Void
    ) -> NSMenuItem {
        let item = MacActionMenuItem(title: String(localized: title, bundle: .module), action: action)
        item.isEnabled = isEnabled
        return item
    }
}

/// A menu item that runs a closure, enabled while it is available.
public final class MacActionMenuItem: NSMenuItem, NSMenuItemValidation {

    // MARK: - Properties
    public var isAvailable = true
    private let run: @MainActor () -> Void

    // MARK: - Init
    public init(title: String, action: @escaping @MainActor () -> Void) {
        run = action
        super.init(title: title, action: #selector(runAction), keyEquivalent: "")
        target = self
    }

    @available(*, unavailable)
    required init(coder: NSCoder) { fatalError("A menu item of the app is made in code") }

    // MARK: - NSMenuItemValidation
    public func validateMenuItem(_ item: NSMenuItem) -> Bool { isAvailable }

    // MARK: - Action
    @objc
    private func runAction() {
        let run = run
        MainActor.assumeIsolated { run() }
    }
}
