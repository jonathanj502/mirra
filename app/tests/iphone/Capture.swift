#if !targetEnvironment(simulator)
#error("These tests require a disposable iOS Simulator.")
#endif

import XCTest

final class Capture: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "org.example.mirra.captures")

    @discardableResult
    private func find(_ label: String, contains: Bool = false) -> XCUIElement {
        let match = NSPredicate(format: contains ? "label CONTAINS[c] %@" : "label ==[c] %@", label)
        let control = app.descendants(matching: .any).matching(match).firstMatch
        XCTAssertTrue(control.waitForExistence(timeout: 24), "Could not find \(label)")
        return control
    }

    private func save(_ name: String) {
        // Wait for navigation, layout and the keyboard to settle.
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 5))
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 6))
        Thread.sleep(forTimeInterval: 0.8)
        let picture = XCTAttachment(data: XCUIScreen.main.screenshot().pngRepresentation,
                                    uniformTypeIdentifier: "public.png")
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }

    func testConversationJourney() {
        continueAfterFailure = false
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        find("I understand and allow AI").tap()
        find("Open latest debrief")
        app.terminate()
        app.launch()
        find("Open latest debrief")
        save("01-Record")

        find("Open latest debrief").tap()
        find("Coffee with a friend")
        find("One thing to try")
        save("02-Debrief")

        find("Reflect with Mirra", contains: true).tap()
        find("Help me practice a follow-up")
        find("Coffee with a friend")
        save("06-Reflect")
        find("Help me practice a follow-up").tap()
        find("Stay with that moment", contains: true)
        save("QA-ExampleReply")
        find("Back").tap()
        find("Go back").tap()
        find("Search conversations").tap()
        let field = app.textFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 15))
        field.tap()
        field.typeText("team\n")
        find("3 matches")
        save("03-Search")
        find("A walk with Maya", contains: true).tap()
        find("Read in context")
        save("04-Passage")
        find("Read in context").tap()
        find("Hide transcript")

        find("Progress").tap()
        find("Minutes recorded each day")
        save("05-Progress")
    }
}
