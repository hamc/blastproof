# Design: say-what-the-browser-reported

## D1: Evidence, never a verdict

The lines are read once, after a test has failed, and go only to the reports. Given to the judge, an error a user never sees could fail a correct page, and the judge decides on what a user sees. Given to the acting model, text the page wrote to its console would be one more way to influence it. A listener that throws is ignored, so an event it cannot read never ends a test.

## D2: The steps before it too

A click closes its step, the request behind it answers 500, and the check in the next step fails. Restricted to the failing step, the report would be empty in the case it exists for. So the earlier steps' failed requests and exceptions are listed after the failing step's own, the nearest first, at most three, each naming its step. Their console lines are left out: they are the noisiest kind and the furthest from the failure. A report from before the first step, while the page opened, belongs to the first step.

## D3: The browser context, and the allowed origins

The listeners are on the context, not on each page. A popup's first requests come before Playwright hands the page over, and a listener added then misses them. Each test has its own context, so tests running concurrently do not mix.

A report belongs to the origin of the request, or of the script that threw or logged; one with no web address belongs to its page. Outside the allowed origins only the origin and a count are shown. An analytics script blocked by the network is noise, but an API on an undeclared host that answers 500 is the cause, and naming the host is enough to look there.

## D4: Bounded by kind

Three distinct reports are kept per step for each kind, repeated ones are counted, and the rest is a number. With one limit for everything, a page that logs five framework warnings would hide the 500 after them. Text is cut at 200 characters.

Two reports are dropped because they say nothing new: `net::ERR_ABORTED`, which a navigation gives every request it cancels, and Chromium's `Failed to load resource` line, which repeats a response already listed.

## D5: Masked, then cut

The mask finds a secret only when it is whole, so it runs before the query is removed and before the text is shortened. A request's path is decoded first: `URL` encodes some characters and not others, a form the mask does not register.

The query and fragment are dropped because they carry session tokens and signed links the run was never told about. That holds for addresses inside a message too, where the pattern takes a redaction label, which holds a space, as part of the word; otherwise the rest of the query would survive after it. A token in a path, or logged in plain text, is not recognised. The docs say so.

Control and text-direction characters are replaced, and each report is one line, so a page cannot write to the terminal or start a line with a CI command.

## D6: Where it shows

In JUnit it goes in the body of `<failure>` and not in `message`, which CI systems show as the reason. The HTML lists it between the reason and the steps. The console prints it between the reason and the screenshot.
