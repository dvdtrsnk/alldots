#if os(iOS)
import SwiftUI

/// Puts the trailing items of a pushed screen into its navigation item before the screen is shown, as UIKit
/// bar buttons: iOS only, with UIKit reached through `import SwiftUI`. It sits in the screen's background and
/// writes to the `navigationItem` of the controller that the navigation stack pushed, which is the same item
/// SwiftUI's `.toolbar` fills in later.
struct TrailingBarItemsBridge: UIViewControllerRepresentable {

    // MARK: - Dependencies
    let items: [BarItem]

    // MARK: - Methods
    func makeUIViewController(context: Context) -> Controller {
        Controller(items: items)
    }

    func updateUIViewController(_ controller: Controller, context: Context) {
        controller.update(items)
    }
}

// MARK: - Controller
extension TrailingBarItemsBridge {

    @MainActor
    final class Controller: UIViewController {

        // MARK: - State
        private var items: [BarItem]
        /// What the bar's buttons run. The buttons hold it themselves and not the controller: SwiftUI may replace the
        /// controller while the buttons it set stay in the bar, and they must keep working.
        private let handlers: Handlers
        private var appliedSignature: String?

        // MARK: - Init
        init(items: [BarItem]) {
            self.items = items
            self.handlers = Handlers(BarItem.handlers(of: items))
            super.init(nibName: nil, bundle: nil)
        }

        required init?(coder: NSCoder) {
            fatalError("init(coder:) is not used")
        }

        // MARK: - Methods
        func update(_ items: [BarItem]) {
            self.items = items
            handlers.run = BarItem.handlers(of: items)
            apply(forced: false)
        }

        override func didMove(toParent parent: UIViewController?) {
            super.didMove(toParent: parent)
            apply(forced: false)
        }

        override func viewWillAppear(_ animated: Bool) {
            super.viewWillAppear(animated)
            apply(forced: true)
        }

        // MARK: - Private
        /// The controller the navigation stack holds for the screen, the ancestor right below the stack.
        private var pushedController: UIViewController? {
            var controller: UIViewController = self
            while let parent = controller.parent {
                if parent is UINavigationController { return controller }
                controller = parent
            }
            return nil
        }

        private func apply(forced: Bool) {
            guard let pushed = pushedController else { return }
            let signature = BarItem.signature(of: items)
            guard forced || signature != appliedSignature else { return }
            appliedSignature = signature
            // The bar lists its trailing items from the edge inwards.
            pushed.navigationItem.rightBarButtonItems = items.reversed().map(barButton)
        }

        private func barButton(for item: BarItem) -> UIBarButtonItem {
            let image = UIImage(systemName: item.systemImage)
            let button: UIBarButtonItem
            switch item.kind {
            case .action:
                button = UIBarButtonItem(
                    title: nil,
                    image: image,
                    primaryAction: UIAction(title: item.label, image: image) { [handlers] _ in
                        MainActor.assumeIsolated { handlers.run[item.id]?() }
                    },
                    menu: nil
                )
            case .menu(let entries):
                button = UIBarButtonItem(
                    title: nil,
                    image: image,
                    primaryAction: nil,
                    menu: UIMenu(children: entries.map { element(for: $0, under: item.id) })
                )
            }
            // A prominent item keeps the window's accent colour; any other is drawn in the label colour.
            button.tintColor = item.tint.map { UIColor($0) } ?? (item.isProminent ? nil : .label)
            if item.isProminent { button.style = .prominent }
            button.isEnabled = item.isEnabled
            button.accessibilityLabel = item.label
            button.accessibilityIdentifier = item.id
            return button
        }

        private func element(for entry: BarMenuEntry, under prefix: String) -> UIMenuElement {
            let path = "\(prefix)/\(entry.id)"
            let image = entry.systemImage.flatMap { UIImage(systemName: $0) }
            switch entry.kind {
            case .action:
                let action = UIAction(
                    title: entry.title,
                    image: image,
                    attributes: entry.isDestructive ? .destructive : [],
                    state: entry.isSelected == true ? .on : .off
                ) { [handlers] _ in
                    MainActor.assumeIsolated { handlers.run[path]?() }
                }
                action.accessibilityLabel = entry.accessibilityLabel
                return action
            case .group(let inline, let children):
                return UIMenu(
                    title: entry.title,
                    image: inline ? nil : image,
                    options: inline ? .displayInline : [],
                    children: children.map { element(for: $0, under: path) }
                )
            }
        }
    }
}

// MARK: - Handlers
extension TrailingBarItemsBridge {

    /// The closures of the current items, by path, which the bar buttons look up when they are tapped.
    @MainActor
    final class Handlers {

        var run: [String: @MainActor () -> Void]

        init(_ run: [String: @MainActor () -> Void]) {
            self.run = run
        }
    }
}
#endif
