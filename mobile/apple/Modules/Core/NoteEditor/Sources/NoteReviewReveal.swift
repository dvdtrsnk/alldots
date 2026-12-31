#if os(iOS)
import SwiftUI

/// Scrolls the page around it until this place shows, once it is on screen: UIKit reached through `import SwiftUI`,
/// iOS only. SwiftUI scrolls only from around a scroll view, and a note inside another screen's scroll view does not
/// own the one it is in.
struct NoteReviewReveal: UIViewRepresentable {

    func makeUIView(context: Context) -> RevealView { RevealView() }

    func updateUIView(_ view: RevealView, context: Context) {}

    final class RevealView: UIView {

        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil else { return }
            // The page lays its blocks out first.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in self?.reveal() }
        }

        private func reveal() {
            var ancestor = superview
            while let view = ancestor, !(view is UIScrollView) { ancestor = view.superview }
            guard let scroll = ancestor as? UIScrollView else { return }
            // The room around the change stops at the ends of the content: scrolling past them would stay there.
            let around = convert(bounds, to: scroll).insetBy(dx: 0, dy: -160)
            let content = CGRect(origin: .zero, size: scroll.contentSize)
            scroll.scrollRectToVisible(around.intersection(content), animated: true)
        }
    }
}
#endif
