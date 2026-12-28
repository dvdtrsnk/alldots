import SwiftUI

/// Stands in for a page that is not built, so that a link to it is not a dead end.
public struct MacPlaceholderPage: View {

    // MARK: - Dependencies
    private let destination: MacDestination

    // MARK: - Init
    public init(_ destination: MacDestination) {
        self.destination = destination
    }

    // MARK: - Body
    public var body: some View {
        MacStatusView(.empty(
            title: Text(verbatim: destination.kindTitle),
            message: Text("page.pending", bundle: .module),
            symbol: destination.kindIcon.symbol
        ))
        .macPage(title: destination.kindTitle)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacKitIdentifiers.placeholder)
    }
}
