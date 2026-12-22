import DesignSystem
import SwiftUI

/// The paper behind the diary: how far the page of each slot of the pager is scrolled and which of them is in view. The
/// haze belongs to the top of a page, so a turn from a page read far down to one at its top brings it back.
@MainActor
@Observable
final class JournalPaper {

    // MARK: - Properties
    let scrolls = (0..<3).map { _ in PaperScroll() }
    private(set) var live = 1
    var scroll: PaperScroll { scrolls[live] }

    // MARK: - Methods
    func turn(to slot: Int, animated: Bool) {
        guard slot != live else { return }
        withAnimation(animated ? JournalPagerView.animation : nil) { live = slot }
    }

    /// The page of `slot` is another one, at its top.
    func reset(_ slot: Int) {
        guard scrolls[slot].offset != 0 || scrolls[slot].grainOffset != 0 else { return }
        scrolls[slot].offset = 0
        scrolls[slot].grainOffset = 0
    }
}
