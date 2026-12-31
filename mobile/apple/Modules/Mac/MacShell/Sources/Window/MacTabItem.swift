import AppKit
import MacKit
import SwiftUI

/// One tab: its icon and title, a button that closes it under the pointer, and the active one raised out of the track.
struct MacTabItem: View {

    // MARK: - Dependencies
    let item: MacTrackItem
    let actions: MacTrackActions
    let width: CGFloat
    let onDrag: @MainActor (MacTabMouse.Drag) -> Void
    @ObservedObject private var context: MacPageContext
    @ObservedObject private var projects = MacProjectColors.shared
    @State private var isHovering = false

    // MARK: - Init
    init(
        item: MacTrackItem, actions: MacTrackActions, width: CGFloat,
        onDrag: @escaping @MainActor (MacTabMouse.Drag) -> Void
    ) {
        self.item = item
        self.actions = actions
        self.width = width
        self.onDrag = onDrag
        context = item.context
    }

    // MARK: - Body
    var body: some View {
        HStack(spacing: 6) {
            if !showsOnlyClose { icon }
            if width >= 70 {
                Text(verbatim: context.displayTitle)
                    .font(MacTypography.body)
                    .foregroundStyle(isRaised ? .primary : .secondary)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if showsClose { Color.clear.frame(width: 16) }
        }
        .padding(.horizontal, 9)
        .frame(width: width, height: 26)
        .background(Color.primary.opacity(isLit ? MacMetrics.Fill.hover : 0), in: .capsule)
        .macRaised(isRaised)
        .overlay { mouse }
        .overlay(alignment: showsOnlyClose ? .center : .trailing) { if showsClose { close } }
        .frame(height: MacMetrics.Glass.strip)
        .onHover { isHovering = $0 }
        .help(context.displayTitle)
        .accessibilityElement(children: .contain)
    }
}

// MARK: - Subviews
private extension MacTabItem {

    @ViewBuilder var icon: some View {
        if let symbol = item.symbol {
            Image(systemName: symbol).frame(width: 16).foregroundStyle(.secondary)
        } else {
            MacPageIconView(context.displayIcon, size: 16)
        }
    }

    /// The tab in front of the pane that has the keyboard.
    var isRaised: Bool { item.isActive && !item.isDimmed }
    /// The front tab of a pane the person does not work in is marked as one under the pointer.
    var isLit: Bool { item.isDimmed && item.isActive || isHovering && !item.isActive }

    var showsClose: Bool { isHovering && !item.isPinned && (width >= 70 || item.isActive) }

    /// A tab too narrow for both shows the button in place of the icon.
    var showsOnlyClose: Bool { showsClose && width < 70 }

    var close: some View {
        Button { actions.close(item.id) } label: {
            Image(systemName: "xmark").font(.system(size: 9, weight: .bold))
        }
        .macButton(.rowIcon)
        .scaleEffect(0.82)
        .padding(.trailing, showsOnlyClose ? 0 : 4)
        .macHelp(Text(item.closeTitle, bundle: .module))
        .accessibilityIdentifier(item.closeIdentifier + context.displayTitle)
    }

    var mouse: some View {
        MacTabMouse(
            select: { actions.select(item.id) },
            close: { actions.close(item.id) },
            drag: onDrag,
            menu: { MacTabCommand.menu(actions.commands(item.id)) }
        )
        .accessibilityElement()
        .accessibilityLabel(Text(verbatim: context.displayTitle))
        .accessibilityAddTraits(item.isActive ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction { actions.select(item.id) }
        .accessibilityActions {
            ForEach(actions.commands(item.id).filter(\.isEnabled)) { command in
                Button { command.run() } label: { Text(verbatim: command.title) }
            }
        }
        .accessibilityIdentifier(item.identifier + context.displayTitle)
    }
}

/// The mouse of a tab, read by an AppKit view because the strip stands where the window's title bar is: SwiftUI's
/// gestures there would let the window move, and they know no middle button.
struct MacTabMouse: NSViewRepresentable {

    // MARK: - Drag
    enum Drag {

        case moved(CGFloat)
        /// `isOutside` when the tab was let go away from the strip, `point` where in the window.
        case ended(isOutside: Bool, point: NSPoint)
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
            mouse?.drag(.ended(
                isOutside: abs(event.locationInWindow.y - start.y) > 90, point: event.locationInWindow
            ))
        }

        override func otherMouseUp(with event: NSEvent) {
            if event.buttonNumber == 2 { mouse?.close() }
        }

        override func menu(for event: NSEvent) -> NSMenu? { mouse?.menu() }
    }
}
