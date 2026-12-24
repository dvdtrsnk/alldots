import MacKit

/// The path over a page of Semp in a tab, and the icons of the pages under it.
enum SempCrumbs {

    static let approvals = icon("checkmark.shield")
    static let status = icon("waveform.path.ecg")
    static let run = icon("bolt")

    private static func icon(_ symbol: String) -> MacPageIcon {
        MacPageIcon(symbol: symbol, hex: MacDestination.semp().kindIcon.hex)
    }

    static func semp(_ placement: MacPagePlacement) -> [MacCrumb] {
        guard placement == .tab || placement == .window else { return [] }
        let semp = MacDestination.semp()
        return [MacCrumb(semp.kindTitle, icon: semp.kindIcon, destination: semp)]
    }
}
