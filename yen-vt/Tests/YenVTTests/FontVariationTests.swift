import Testing
@testable import YenVT

struct FontVariationTests {
    @Test func variationTagsAreFourBytesButCoordinatesMustBeNumbers() {
        let keys = ["font-variation", "font-variation-bold", "font-variation-italic", "font-variation-bold-italic"]
        for key in keys {
            let start = Array((key + "=").utf8)
            let good = start + [0x61, 0x62, 0xff, 0x63] + Array("=500".utf8)
            let short = start + [0x61, 0x62, 0xff] + Array("=500".utf8)
            let bad = start + Array("wght=4".utf8) + [0xff, 0x30]
            let file = ConfigurationFile(bytes: good + [10] + bad + [10] + short, source: "v")
            #expect(file.errors.map(\.origin.line) == [2, 3])
        }
    }

    @Test func invalidVariationDoesNotStopTheNextAssignment() {
        let file = ConfigurationFile("""
            font-variation=wght=500
            font-variation=bad=400
            font-variation
            font-variation=
            font-variation=wght=invalid
            font-feature=-liga
            """, source: "v")
        #expect(file.errors.map(\.origin.line) == [2, 3, 5])
        #expect(file.fontFeatures.resolved().last?.value == 0)
    }
}

extension FontVariationTests {
    @Test func variationFacesResetAndKeepTheirOwnTagsInOrder() {
        let file = ConfigurationFile("""
            font-variation=wght=300
            font-variation-bold=wght=600
            font-variation-italic=slnt=-10
            font-variation-bold-italic=opsz=17
            font-variation-bold=wght=bad
            font-variation-bold=wght=710
            font-variation=
            font-variation-italic=
            font-variation=wdth = 87.5
            """, source: "faces")
        #expect(file.errors == [.init(origin: .init(source: "faces", line: 5),
                                      issue: .fontVariation(.bold, .invalidValue))])
        #expect(file.fontVariations[.regular].map(\.tag) == [Array("wdth".utf8)])
        #expect(file.fontVariations[.regular].map(\.value) == [87.5])
        #expect(file.fontVariations[.bold].map(\.value) == [600, 710])
        #expect(file.fontVariations[.italic].isEmpty)
        #expect(file.fontVariations[.boldItalic].map(\.value) == [17])
    }

    @Test func variationKeepsRawTagsEvenWhenTheyCannotFormText() {
        for face in FontVariationSetting.Face.allCases {
            for tag: [UInt8] in [[97, 98, 255, 99], [98, 0, 116, 116], Array("éxy".utf8)] {
                let raw = Array((face.rawValue + " = \"\t").utf8) + tag + Array("\t=\t-3.5 \"".utf8)
                let file = ConfigurationFile(bytes: raw, source: "raw")
                #expect(file.errors.isEmpty)
                #expect(file.fontVariations[face].map(\.tag) == [tag])
                #expect(file.fontVariations[face].map(\.value) == [-3.5])
            }
        }
    }

    @Test func variationParsesDecimalAndHexadecimalCoordinates() {
        let pairs: [(String, Double)] = [
            ("+1_2", 12), ("1e+1_0", 1e10), ("-.5", -0.5), ("1.e-1", 0.1),
            ("1e309", .infinity), ("1e-6000", 0),
            ("-0x.2", -0.125), ("0x1_f", 31), ("0xabc", 2748), ("0X1.P+0", 1), ("0x1_0.1_1p+6", 1028.25)
        ]
        for (text, expected) in pairs {
            let file = ConfigurationFile("font-variation=wght=\(text)", source: "values")
            #expect(file.errors.isEmpty)
            #expect(file.fontVariations[.regular].map(\.value) == [expected])
        }
    }

    @Test func variationErrorsDistinguishBareKeysFromBadValues() {
        let file = ConfigurationFile("font-variation-bold\nfont-variation-italic=wght=", source: "missing")
        #expect(file.errors.map(\.issue) == [.fontVariation(.bold, .valueRequired),
                                            .fontVariation(.italic, .invalidValue)])
        for text in ["1\u{0}", "nan(32)", "0x_10", "1_", "_1", "1._5", "1__2", "++1", "0x1p+", "0x-3", "0b111", "4=2",
                     "0x1.977086357484990635p+x", "0x1234567890AaBbCcg000p+3"] {
            let invalid = ConfigurationFile("font-variation=wdth=\(text)", source: "invalid")
            #expect(invalid.errors.map(\.issue) == [.fontVariation(.regular, .invalidValue)])
            #expect(invalid.fontVariations[.regular].isEmpty)
        }
    }

    @Test func variationRetainsSignedZeroAndSpecialValues() throws {
        let file = ConfigurationFile("""
            font-variation=slnt=-0
            font-variation=wght=+Inf
            font-variation=wdth=-infinity
            font-variation=opsz=-NaN
            """, source: "special")
        let coordinates = file.fontVariations[.regular]
        try #require(coordinates.count == 4)
        #expect(coordinates[0].value.bitPattern == (-0.0 as Double).bitPattern)
        #expect(coordinates[1].value == .infinity)
        #expect(coordinates[2].value == -.infinity)
        #expect(coordinates[3].value.isNaN)
    }

    @Test func variationAcceptsOnlyLineEndWhitespaceFromTheScanner() {
        let text = "font-variation=wght=700\r\nfont-variation=wdth=90\u{0b}\n"
        let file = ConfigurationFile(text, source: "lines")
        #expect(file.errors == [.init(origin: .init(source: "lines", line: 2),
                                      issue: .fontVariation(.regular, .invalidValue))])
        #expect(file.fontVariations[.regular].map(\.value) == [700])
    }
}

extension FontVariationTests {
    @Test func longHexadecimalCoordinatesMatchTheEngineAtItsPrecisionBoundary() throws {
        let cases: [(String, Double)] = [
            ("0x1.977086357484990p+8", 407.4395478639095),
            ("0x1.9770863574849906p+8", 407.43954786390947),
            ("0x1.977086357484990635p+8", 407.43954786390947),
            ("-0x1.977086357484990635p+0", -1.5915607338433964),
            ("0x1.fffffffffffffffffp+8", 511.99999999999994),
            ("0x1.00000000000000001p+8", 256),
            ("0x3.000000000000100p+0", 3),
            ("0x3.00000000000010000p+0", 3.0000000000000004),
            ("0x00003.0000000000001_0000p+7", 384.00000000000006),
            ("0x0.000300000000000010000p+23", 384.00000000000006),
            ("0x0000000001.977086357484990p+8", 407.4395478639095),
            ("0x1977086357484990635p-64", 407.43954786390947),
            ("+0X001.977086357484990635P+8", 407.43954786390947)
        ]
        for (literal, expected) in cases {
            let file = ConfigurationFile("font-variation=wght=\(literal)", source: "hex")
            let coordinate = try #require(file.fontVariations[.regular].first)
            #expect(file.errors.isEmpty)
            #expect(coordinate.value.bitPattern == expected.bitPattern, "\(literal)")
        }
    }
}

extension FontVariationTests {
    @Test func variationRejectsSignalingNanButKeepsTheRegularNanSpelling() {
        let file = ConfigurationFile("""
            font-variation=wght=500
            font-variation=wght=snan
            font-variation=wght=+sNaN
            font-variation=wght=-SNAN
            font-variation=wght=nan
            font-variation=wght=+nan
            font-variation=wght=-nan
            font-variation=wght=inf
            """, source: "coordinates")
        #expect(file.errors.map(\.origin.line) == [2, 3, 4])
        let values = file.fontVariations[.regular].map(\.value)
        #expect(values.count == 5)
        #expect(values.first == 500)
        #expect(values.filter(\.isNaN).count == 3)
        #expect(values.last == .infinity)
    }
}
