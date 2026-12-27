/// Colors, sizes and effects that only the pane or its window reads.
extension RGBColor: ConfigurationScalar {
    init(_ token: [UInt8]?) throws(ConfigurationIssue) {
        let token = try ConfigurationValues.required(token)
        var colors = ConfigurationColors()
        // An empty foreground is a reset, not a color.
        guard !token.isEmpty, (try? colors.assign(token, to: .foreground, at: .unlocated)) != nil else {
            throw .invalidValue
        }
        self = colors.foreground
    }
}

extension ConfigurationColors.TerminalColor: ConfigurationScalar {
    init(_ token: [UInt8]?) throws(ConfigurationIssue) {
        switch token.map({ String(decoding: $0, as: UTF8.self) }) {
        case "cell-foreground": self = .cellForeground
        case "cell-background": self = .cellBackground
        default: self = .rgb(try RGBColor(token))
        }
    }
}

private extension ConfigurationFile.Origin {
    static let unlocated = Self(source: "", line: 0)
}

extension ConfigurationValues {
    public enum BoldColor: Equatable, Sendable, ConfigurationScalar {
        case color(RGBColor), bright

        init(_ token: [UInt8]?) throws(ConfigurationIssue) {
            self = token?.elementsEqual("bright".utf8) == true ? .bright : .color(try RGBColor(token))
        }
    }

    public struct ColorList: Equatable, Sendable {
        public private(set) var colors: [RGBColor] = []

        /// A bad color keeps the ones before it.
        mutating func replace(_ token: [UInt8]) throws(ConfigurationIssue) {
            colors = []
            let parts = token.split(separator: UInt8(ascii: ","))
            for part in parts {
                guard colors.count < 64 else { throw .invalidValue }
                colors.append(try RGBColor(Array(ConfigurationScanner.trim(part))))
            }
            guard !colors.isEmpty else { throw .invalidValue }
        }
    }

    static func set(_ value: inout ColorList?, _ token: [UInt8]?, _ unset: ColorList?) throws(ConfigurationIssue) {
        let token = try required(token)
        if token.isEmpty {
            value = unset
        } else if value == nil {
            var list = ColorList()
            try list.replace(token)
            value = list
        } else {
            try value?.replace(token)
        }
    }

    /// A percentage is a factor: 10% is 1.1.
    public enum MetricModifier: Equatable, Sendable, ConfigurationScalar {
        case percent(Double), absolute(Int32)

        init(_ token: [UInt8]?) throws(ConfigurationIssue) {
            let token = try ConfigurationValues.required(token)
            if token.last == UInt8(ascii: "%"), let number: Double = ConfigurationFloat.parse(token.dropLast()) {
                let share = number / 100
                self = .percent(share <= -1 ? 0 : 1 + share)
            } else if let pixels: Int32 = ConfigurationInteger.parse(token, base: 10) {
                self = .absolute(pixels)
            } else {
                throw .named("InvalidFormat")
            }
        }
    }

    public enum BackgroundBlur: Equatable, Sendable, ConfigurationScalar {
        case `false`, `true`, glassRegular, glassClear, radius(UInt8)

        init(_ token: [UInt8]?) throws(ConfigurationIssue) {
            if let on = try? Bool(token) {
                self = on ? .true : .false
            } else if token?.elementsEqual("macos-glass-regular".utf8) == true {
                self = .glassRegular
            } else if token?.elementsEqual("macos-glass-clear".utf8) == true {
                self = .glassClear
            } else {
                self = .radius(try UInt8(token))
            }
        }

        /// The window server's radius. The glass styles are negative.
        public var radius: Int16 {
            switch self {
            case .false: 0
            case .true: 20
            case .glassRegular: -1
            case .glassClear: -2
            case .radius(let value): Int16(value)
            }
        }
    }

    public struct WindowPadding: Equatable, Sendable, ConfigurationScalar {
        public var topLeft: UInt32
        public var bottomRight: UInt32

        init(topLeft: UInt32, bottomRight: UInt32) {
            self.topLeft = topLeft
            self.bottomRight = bottomRight
        }

        init(_ token: [UInt8]?) throws(ConfigurationIssue) {
            let token = try ConfigurationValues.required(token)
            let parts = token.split(separator: UInt8(ascii: ","), maxSplits: 1, omittingEmptySubsequences: false)
            let sides = parts
                .compactMap { ConfigurationInteger.parse(ConfigurationScanner.trim($0), base: 10) as UInt32? }
            guard let first = sides.first, let last = sides.last, sides.count == parts.count else {
                throw .invalidValue
            }
            self.init(topLeft: first, bottomRight: last)
        }
    }

    public struct QuickTerminalSize: Equatable, Sendable, ConfigurationList {
        public enum Size: Equatable, Sendable {
            case percentage(Float), pixels(UInt32)

            init(_ token: ArraySlice<UInt8>) throws(ConfigurationIssue) {
                guard !token.isEmpty else { throw .valueRequired }
                if token.suffix(2).elementsEqual("px".utf8) {
                    guard let pixels: UInt32 = ConfigurationInteger.parse(token.dropLast(2), base: 10) else {
                        throw .invalidValue
                    }
                    self = .pixels(pixels)
                } else if token.last == UInt8(ascii: "%") {
                    guard let share: Float = ConfigurationFloat.parse(token.dropLast()), !(share < 0) else {
                        throw .invalidValue
                    }
                    self = .percentage(share)
                } else {
                    throw .named("MissingUnit")
                }
            }
        }

        public private(set) var primary: Size?
        public private(set) var secondary: Size?

        /// A bad second size keeps the first one.
        mutating func update(_ token: [UInt8]) throws(ConfigurationIssue) {
            let parts = token.split(separator: UInt8(ascii: ","), omittingEmptySubsequences: false)
                .map { ConfigurationScanner.trim($0) }
            primary = try Size(parts[0])
            secondary = parts.count > 1 ? try Size(parts[1]) : nil
            if parts.count > 2 { throw .named("TooManyArguments") }
        }
    }
}

extension ConfigurationValues.WindowDecoration {
    init(_ token: [UInt8]?) throws(ConfigurationIssue) {
        if let on = try? Bool(token) { self = on ? .auto : .none; return }
        guard let value = token.flatMap(Self.named) else { throw .invalidValue }
        self = value
    }
}
