import XCTest
@testable import TavixCore

final class PairingQRTests: XCTestCase {
    func testNormalizeAcceptsCodesInAnyCaseWithOrWithoutDash() {
        XCTAssertEqual(PairingQR.normalize("abcd2345"), "ABCD-2345")
        XCTAssertEqual(PairingQR.normalize(" ABCD-2345 "), "ABCD-2345")
    }

    func testNormalizeRejectsLookalikesAndWrongLengths() {
        XCTAssertNil(PairingQR.normalize("ABCO-2345"))   // O is not in the alphabet
        XCTAssertNil(PairingQR.normalize("ABCD-234"))
        XCTAssertNil(PairingQR.normalize("https://evil.example"))
    }

    func testLinkMatchesWhatThePhoneParses() {
        XCTAssertEqual(PairingQR.link(code: "abcd2345"), "tavix://pair?code=ABCD-2345")
        XCTAssertNil(PairingQR.link(code: "nope"))
    }

    func testImageIsGeneratedForAValidCodeOnly() {
        let img = PairingQR.image(code: "ABCD-2345", scale: 4)
        XCTAssertNotNil(img)
        XCTAssertGreaterThan(img?.width ?? 0, 40)
        XCTAssertNil(PairingQR.image(code: "bad"))
    }

    func testParseCodeFromHelperOutput() {
        XCTAssertEqual(NodeInstaller.parseCode("Approve in the Hermes app: code ABCD-2345"), "ABCD-2345")
    }
}
