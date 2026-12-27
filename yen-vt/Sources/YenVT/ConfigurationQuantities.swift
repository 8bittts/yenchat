extension ConfigurationValues {
    /// Nil is `unlimited`.
    public struct Limit: Equatable, Sendable, ConfigurationScalar {
        public let value: UInt64?

        init(_ value: UInt64? = nil) { self.value = value == .max ? nil : value }

        init(_ token: [UInt8]?) throws(ConfigurationIssue) {
            let token = try ConfigurationValues.required(token)
            self.init(token.elementsEqual("unlimited".utf8) ? UInt64?.none : try UInt64(token))
        }
    }

    public struct Duration: Equatable, Sendable, ConfigurationScalar {
        public let nanoseconds: UInt64

        /// The host's timers count whole milliseconds in 32 bits.
        public var milliseconds: UInt32 { UInt32(clamping: nanoseconds / 1_000_000) }

        init(nanoseconds: UInt64) { self.nanoseconds = nanoseconds }

        static let units: [(name: String, factor: UInt64)] = [
            ("y", 31_536_000_000_000_000), ("w", 604_800_000_000_000), ("d", 86_400_000_000_000),
            ("h", 3_600_000_000_000), ("m", 60_000_000_000), ("s", 1_000_000_000),
            ("ms", 1_000_000), ("µs", 1000), ("us", 1000), ("ns", 1)
        ]

        init(_ token: [UInt8]?) throws(ConfigurationIssue) {
            var rest = try ConfigurationValues.required(token)[...]
            var total: UInt64?
            while true {
                rest = rest.drop { $0 == 0x20 || (0x09...0x0d).contains($0) }
                if rest.isEmpty { break }
                let number = Self.takeNumber(&rest)
                if number == 0 && rest.isEmpty {
                    total = 0
                    break
                }
                guard let number, let factor = Self.takeUnit(&rest) else { throw .invalidValue }
                let (part, overflow) = number.multipliedReportingOverflow(by: factor)
                let (sum, carry) = (total ?? 0).addingReportingOverflow(overflow ? .max : part)
                total = carry ? .max : sum
            }
            guard let total else { throw .valueRequired }
            nanoseconds = total
        }

        private static func takeNumber(_ rest: inout ArraySlice<UInt8>) -> UInt64? {
            var number: UInt64?
            while let digit = rest.first, (0x30...0x39).contains(digit) {
                let (shifted, overflow) = (number ?? 0).multipliedReportingOverflow(by: 10)
                let (next, carry) = shifted.addingReportingOverflow(UInt64(digit - 0x30))
                if overflow || carry { break }
                number = next
                rest.removeFirst()
            }
            return number
        }

        // The longest unit wins, so 5ms is not 5 minutes.
        private static func takeUnit(_ rest: inout ArraySlice<UInt8>) -> UInt64? {
            let found = units.filter { rest.starts(with: $0.name.utf8) }.max { $0.name.utf8.count < $1.name.utf8.count }
            rest = rest.dropFirst(found?.name.utf8.count ?? 0)
            return found?.factor
        }
    }

    public struct MouseScrollMultiplier: Equatable, Sendable, ConfigurationList {
        public internal(set) var precision = 1.0
        public internal(set) var discrete = 3.0

        mutating func update(_ token: [UInt8]) throws(ConfigurationIssue) {
            var next = self
            do throws(ConfigurationIssue) {
                try ConfigurationRecord.read(token) { key, value throws(ConfigurationIssue) in
                    switch key {
                    case "precision": try ConfigurationValues.set(&next.precision, value, 1)
                    case "discrete": try ConfigurationValues.set(&next.discrete, value, 3)
                    default: throw .invalidValue
                    }
                }
            } catch .invalidValue {
                next.precision = try Double(token)
                next.discrete = next.precision
            }
            self = next
        }
    }
}
