import Observation
import SwiftUI

/// What the banners above the tabs lie on: the glass over the paper where the screen below is the root page of a tab,
/// which draws that paper, and the plain bar of their own on every page pushed onto a tab, which has a background of
/// its own and no paper to join.
@MainActor
@Observable
final class BannerStyle {

    // MARK: - Properties
    private var depths: [AppTab: Int] = [:]
    private var selected = AppTab.overview

    /// Whether the page below is the root of the selected tab.
    var showsPaper: Bool { depths[selected, default: 0] == 0 }

    // MARK: - Methods
    func select(_ tab: AppTab) {
        selected = tab
    }

    /// `count` is how many pages are pushed onto the stack of `tab`.
    func setDepth(_ count: Int, for tab: AppTab) {
        depths[tab] = count
    }
}

// MARK: - Environment
extension EnvironmentValues {

    @Entry var bannerStyle: BannerStyle?
}
