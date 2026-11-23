# Chrome Web Store: privacy practices answers

Paste these into the developer dashboard ("Privacy practices" tab).

**Single purpose description**
Reads the current web page aloud with a neural voice that runs entirely on the user's computer,
with sentence highlighting and a floating player.

**Permission justifications**: use the paragraphs in `PERMISSIONS.md` (activeTab, scripting,
offscreen, storage, unlimitedStorage).

**Are you using remote code?** No. All JavaScript and WebAssembly are bundled in the package. The
extension downloads model weights and voice vectors (data, not code) from huggingface.co after the
user clicks Download; they are executed by the bundled ONNX Runtime.

**Data usage: what user data do you collect?** None of the listed categories.

Reasoning: page text ("Website content") is processed in memory on the user's device to produce
speech and is never transmitted, stored or logged. Preferences are stored with chrome.storage and
synced only by Chrome itself. No data is sent to the developer or any third party.

> Judgment call for the publisher: some reviewers expect "Website content" to be ticked whenever an
> extension reads page text, even locally. If the review asks, tick it and state "processed locally
> on the device only, never transmitted". Either way the three certifications below hold.

**Certifications** (all true):
- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

**Privacy policy URL**: https://m-bekheet.github.io/read-sparrow/privacy.html (publish
`docs/privacy.html` with GitHub Pages from the `docs/` folder).
