import SwiftUI

// MARK: - Page
extension View {

    /// Makes this view a page of the Mac app: it tells the tab `title` and `icon` and puts the page header over the
    /// content, with the path in `breadcrumb` and the page's own title at its end. `title` is nil while the page does
    /// not know it yet, and `""` for a thing without a name, which reads as "Untitled". Embedded in another page, only
    /// the content shows.
    public func macPage(title: String?, icon: MacPageIcon? = nil, breadcrumb: [MacCrumb] = []) -> some View {
        macPage(title: title, icon: icon, breadcrumb: breadcrumb, actions: { EmptyView() }, menu: { EmptyView() })
    }

    /// `actions` are the buttons at the trailing end of the header, drawn with `.buttonStyle(.macIcon)`.
    public func macPage<Actions: View>(
        title: String?,
        icon: MacPageIcon? = nil,
        breadcrumb: [MacCrumb] = [],
        @ViewBuilder actions: () -> Actions
    ) -> some View {
        macPage(title: title, icon: icon, breadcrumb: breadcrumb, actions: actions, menu: { EmptyView() })
    }

    /// `menu` is the content of the header's "…" menu, which shows only when there is one.
    public func macPage<Actions: View, MenuContent: View>(
        title: String?,
        icon: MacPageIcon? = nil,
        breadcrumb: [MacCrumb] = [],
        @ViewBuilder actions: () -> Actions,
        @ViewBuilder menu: () -> MenuContent
    ) -> some View {
        modifier(MacPageModifier(
            title: title,
            icon: icon,
            breadcrumb: breadcrumb,
            actions: actions(),
            menu: menu()
        ))
    }
}

private struct MacPageModifier<Actions: View, MenuContent: View>: ViewModifier {

    // MARK: - Dependencies
    let title: String?
    let icon: MacPageIcon?
    let breadcrumb: [MacCrumb]
    let actions: Actions
    let menu: MenuContent
    @Environment(\.macPageContext)
    private var context
    @Environment(\.macPagePlacement)
    private var placement

    // MARK: - Body
    func body(content: Content) -> some View {
        VStack(spacing: 0) {
            if placement != .embedded {
                MacPageHeader(
                    title: shownTitle ?? context?.displayTitle ?? "",
                    icon: icon ?? context?.displayIcon,
                    breadcrumb: breadcrumb,
                    actions: actions,
                    menu: menu
                )
                // The paper of a page reaches under the header.
                .zIndex(1)
            }
            content.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .onChange(of: Description(title: shownTitle, icon: icon), initial: true) { _, new in
            context?.describe(title: new.title, icon: new.icon)
        }
    }

    // MARK: - Description
    private struct Description: Equatable {

        let title: String?
        let icon: MacPageIcon?
    }

    private var shownTitle: String? {
        title.map { $0.isEmpty ? String(localized: "page.untitled", bundle: .module) : $0 }
    }
}
