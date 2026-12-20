import CoreKit
import Foundation

/// Texts of the App blocking settings that are numbers of seconds.
enum AppBlockingFormat {

    /// `seconds` as a short duration in the language of the device: "15 sec", "2 min".
    static func duration(seconds: Int) -> String {
        Duration.seconds(seconds).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .abbreviated))
    }

    /// The waits the menu offers: the choices of the rules, and the stored wait when it is none of them, in order.
    static func waitOptions(current: Int, choices: [Int] = AppBlockingRules.waitChoices) -> [Int] {
        Array(Set(choices + [current])).sorted()
    }

    /// The return windows (minutes, 0 is off) the menu offers: the choices of the rules, and the stored window when
    /// it is none of them, in order.
    static func returnOptions(current: Int, choices: [Int] = AppBlockingRules.returnChoices) -> [Int] {
        waitOptions(current: current, choices: choices)
    }
}
