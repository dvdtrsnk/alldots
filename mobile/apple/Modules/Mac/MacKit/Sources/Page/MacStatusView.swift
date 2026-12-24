import CoreKit
import SwiftUI

/// What a page or a part of one shows instead of content: it loads, has nothing to show, or failed.
public struct MacStatusView: View {

    // MARK: - Status
    public enum Status {

        case loading
        /// Nothing to show, with what the person can do about it, if anything.
        case empty(title: Text, message: Text? = nil, symbol: String, action: Action? = nil)
        /// The load failed for the reason `failure`, nil for an unexpected one.
        case failure(FailureKind?, retry: @MainActor () -> Void)
    }

    /// A button under the message.
    public struct Action {

        let title: Text
        let run: @MainActor () -> Void

        public init(_ title: Text, run: @escaping @MainActor () -> Void) {
            self.title = title
            self.run = run
        }
    }

    // MARK: - Dependencies
    private let status: Status
    /// A spinner that shows at once would flash on every page that loads from the device.
    @State private var showsSpinner = false

    // MARK: - Init
    public init(_ status: Status) {
        self.status = status
    }

    // MARK: - Body
    public var body: some View {
        content
            .padding(MacMetrics.Spacing.large)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

// MARK: - Subviews
private extension MacStatusView {

    @ViewBuilder var content: some View {
        switch status {
        case .loading:
            ProgressView()
                .controlSize(.small)
                .opacity(showsSpinner ? 1 : 0)
                .accessibilityIdentifier(MacKitIdentifiers.loading)
                .task {
                    guard (try? await Task.sleep(for: .milliseconds(400))) != nil else { return }
                    showsSpinner = true
                }
        case .empty(let title, let message, let symbol, let action):
            notice(symbol: symbol, title: title, detail: message) {
                if let action {
                    Button { action.run() } label: { action.title }
                        .buttonStyle(.macOutline())
                        .accessibilityIdentifier(MacKitIdentifiers.emptyAction)
                }
            }
        case .failure(let failure, let retry):
            notice(symbol: "exclamationmark.triangle", title: Text(verbatim: failure.macMessage), detail: nil) {
                Button { retry() } label: { Text("state.retry", bundle: .module) }
                    .buttonStyle(.macOutline())
                    .accessibilityIdentifier(MacKitIdentifiers.retry)
            }
        }
    }

    func notice(
        symbol: String,
        title: Text,
        detail: Text?,
        @ViewBuilder button: () -> some View
    ) -> some View {
        VStack(spacing: 6) {
            Image(systemName: symbol)
                .font(.system(size: 26, weight: .light))
                .foregroundStyle(.tertiary)
                .padding(.bottom, 4)
                .accessibilityHidden(true)
            title
                .font(MacTypography.bodyStrong)
                .foregroundStyle(.secondary)
                .accessibilityIdentifier(MacKitIdentifiers.message)
            if let detail {
                detail.font(MacTypography.body).foregroundStyle(.tertiary)
            }
            button().padding(.top, 8)
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: 360)
    }
}

// MARK: - Failure
extension Optional where Wrapped == FailureKind {

    /// The localized message of a failure; nil is an unexpected one.
    public var macMessage: String {
        switch self {
        case .unavailable: String(localized: "failure.unavailable", bundle: .module)
        case .invalidData: String(localized: "failure.invalidData", bundle: .module)
        case .unauthorized: String(localized: "failure.unauthorized", bundle: .module)
        case .notFound: String(localized: "failure.notFound", bundle: .module)
        case .rejected: String(localized: "failure.rejected", bundle: .module)
        case nil: String(localized: "failure.unexpected", bundle: .module)
        }
    }
}
