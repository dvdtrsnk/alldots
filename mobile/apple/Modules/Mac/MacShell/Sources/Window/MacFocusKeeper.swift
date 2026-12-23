import AppKit
import SwiftUI

/// Remembers what has the keyboard when a panel covers the window and gives it back once none does. One panel may open
/// another: the window stays covered between the two, and the last one gives the keyboard back.
struct MacFocusKeeper: NSViewRepresentable {

    // MARK: - Dependencies
    let isCovered: Bool

    // MARK: - NSViewRepresentable
    func makeNSView(context: Context) -> KeeperView { KeeperView() }

    func updateNSView(_ view: KeeperView, context: Context) {
        guard view.isCovered != isCovered else { return }
        view.isCovered = isCovered
    }

    // MARK: - KeeperView
    final class KeeperView: NSView {

        var isCovered = false {
            didSet { if isCovered { keep() } else { giveBack() } }
        }
        private weak var kept: NSView?
        private var isGivingBack = false

        private func keep() {
            // Covered again before the keyboard went back: it is still owed to the same view.
            if !isGivingBack { kept = window?.keyboardOwner }
        }

        private func giveBack() {
            let leaving = window?.keyboardOwner
            isGivingBack = true
            DispatchQueue.main.async { [weak self] in self?.finish(leaving: leaving) }
        }

        private func finish(leaving: NSView?) {
            isGivingBack = false
            // Meanwhile another page may be in front, or something else may have taken the keyboard. A view around the
            // kept one has not: it holds the keyboard for as long as nothing in it does.
            guard !isCovered, let window, let kept, kept.window === window, !kept.isHiddenOrHasHiddenAncestor
            else { return }
            if let owner = window.keyboardOwner, owner !== leaving, !kept.isDescendant(of: owner) { return }
            window.makeFirstResponder(kept)
        }
    }
}
