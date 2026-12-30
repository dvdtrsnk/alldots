import CoreKit
import SwiftUI
import UIKit

/// How the page marks what a reply of Semp did to a block: a faint blue as of selected text for what it added, red for
/// what it removed, grey for what it only edited.
extension NoteReviewMark {

    var color: Color {
        switch self {
        case .added: Color.blue.opacity(0.18)
        case .changed: Color.gray.opacity(0.2)
        case .removed: Color.red.opacity(0.14)
        }
    }

    /// What the colour says, for VoiceOver.
    var name: String {
        switch self {
        case .added: String(localized: "noteEditor.review.added", bundle: .module)
        case .changed: String(localized: "noteEditor.review.changed", bundle: .module)
        case .removed: String(localized: "noteEditor.review.removed", bundle: .module)
        }
    }
}

/// Scrolls the page around it until this place shows, once it is on screen.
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
            scroll.scrollRectToVisible(convert(bounds, to: scroll).insetBy(dx: 0, dy: -160), animated: true)
        }
    }
}
