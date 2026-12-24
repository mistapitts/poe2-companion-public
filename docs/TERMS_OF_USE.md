# PoE2 Companion Terms of Use

**Version 1.0.0 — Public Edition**

## 1. Acceptance and age eligibility

These terms govern use of the free Public Edition of PoE2 Companion. Read this document and the [Privacy Notice](PRIVACY_NOTICE.md) before accepting. If you decline, close the application. Acceptance does not give the application blanket permission to use optional AI or media capabilities.

You must be at least 13 to use this application. If you are under the age of majority in your jurisdiction, obtain your parent or legal guardian's permission and meet applicable age requirements for Path of Exile 2 and each external service you choose. Google Gemini API use is restricted to people aged 18 or older and subject to Google's additional eligibility and use requirements. Optional AI is not required for the core application.

Project maintainer contact and source code: https://github.com/mistapitts/poe2-companion-public

## 2. Non-affiliation and trademarks

**This product isn't affiliated with or endorsed by Grinding Gear Games in any way.**

PoE2 Companion is an independent community project. Grinding Gear Games (GGG) owns its game, trademarks and applicable game assets. GGG makes its own decisions about third-party tools and account enforcement. Path of Building Community (PoE2), poe.ninja and other community tools are independent projects. Their names identify integrations or credits and do not imply endorsement, sponsorship or affiliation.

## 3. Game interaction and GGG terms

PoE2 Companion passively reads the game's plain-text Client.txt log and, where needed, local game configuration such as keybinds. It checks foreground-window focus to display the HUD and does not inject into the game or read game process memory. Manually invoked shortcuts, chat replies, item copying and optional auto-pause are designed around the one-manual-input/one-game-action principle, subject to the game being in focus. They can fail due to game state, focus, latency, configuration or game changes.

The Build Planner export feature writes build-guide data only on your request. It saves .build files to Documents/PoE2 Companion Exports and does not write to the game's own folders. To use a file in the game, copy it into the game's BuildPlanner folder yourself. If you choose to add to an existing .build file in the exports folder, the application backs it up and then updates it. Keep your own copies before replacing files in the game's folder.

Build calculations run the Lua runtime and modules from your own locally installed Path of Building Community (PoE2) in a headless background process. The import guide can intentionally open your separate PoB2 application so you can import your character and copy or save the build yourself. PoE2 Companion recognizes the saved build or share code and reads login-status indicators locally. The independent application handles its own account sign-in. PoB2 itself is not bundled with PoE2 Companion.

You must comply with the applicable GGG [Terms of Use](https://www.pathofexile.com/legal/terms-of-use-and-privacy-policy) and [Developer Docs](https://www.pathofexile.com/developer/docs). Check these rules before using third-party tools and make your own decision about use. GGG may enforce its policies independently.

## 4. AI outputs and bring-your-own-key (BYOK) billing

When you use the optional AI features, you interact with an AI system or a local agent you configure. AI-generated guidance can be inaccurate, outdated or fabricated. It may recommend actions that are unsuitable for your build or current game version. Verify any recommendation in game before acting. This is a transparency notice consistent with [Article 50 of Regulation (EU) 2024/1689](https://eur-lex.europa.eu/eli/reg/2024/1689/oj/eng).

You choose your AI service and are responsible for its terms, account security, API charges, model limits and billing settings. PoE2 Companion itself has a zero purchase price. A third-party provider may charge you independently, including for model calls, image or audio processing, and web grounding. Set spending limits at the provider and monitor usage. Results and third-party model availability vary.

Google requires Gemini API users to be at least 18, limits developer use to specified professional/business purposes and has regional and paid-service restrictions. Only configure Gemini where your intended use satisfies Google's [Gemini API Additional Terms](https://ai.google.dev/gemini-api/terms). See the Privacy Notice before providing a key or sending content.

## 5. User content, screenshots and recording consent

You are responsible for the content you choose to attach, copy, submit, export or provide to a configured AI service or agent. Review each image or item-text preview before sending. A manually pasted or snipped image may contain information outside the game. Avoid providing passwords, credentials, confidential material or third-party personal information. Only record or share another person's audio, messages, identity or images if you have the permissions and all-party consent required by law and the affected people. Do not use this tool for unauthorized recording or sharing.

## 6. MIT license and third-party notices

The PoE2 Companion source code is distributed under the MIT License, found in [LICENSE](../LICENSE). These terms describe use of the application and its integrations and do not restrict the rights granted under the open-source license. Third-party packages retain their own license terms. See [THIRD_PARTY_NOTICES.txt](../THIRD_PARTY_NOTICES.txt) and the Electron and Chromium notices (LICENSE.electron.txt and LICENSES.chromium.html in the Windows distribution). Path of Building Community (PoE2) is independently licensed under the MIT License, subject to its own component licenses. See its [upstream license notices](https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/blob/dev/LICENSE.md).

## 7. NO WARRANTY — "AS IS" BETA

**TO THE FULLEST EXTENT PERMITTED BY APPLICABLE LAW, POE2 COMPANION IS PROVIDED "AS IS" AND "AS AVAILABLE", WITHOUT EXPRESS OR IMPLIED WARRANTIES, INCLUDING MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.** NO WARRANTY IS MADE THAT THE APPLICATION WILL BE ACCURATE, RELIABLE, SECURE, UNINTERRUPTED OR ERROR-FREE. THIS DISCLAIMER IS INTENDED TO BE CONSPICUOUS FOR PURPOSES INCLUDING UCC § 2-316 WHERE APPLICABLE.

AUTO-PAUSE IS A HEURISTIC, NOT A GAME-SAFETY GUARANTEE. THE GAME MAY REMAIN ACTIVE OR FAIL TO PAUSE IN TIME. HARDCORE CHARACTER DEATH, ITEM LOSS OR OTHER GAME LOSSES MAY BE PERMANENT. CHECK THE GAME YOURSELF BEFORE OPENING AN OVERLAY IN DANGEROUS SITUATIONS.

DO NOT RELY ON ESTIMATED DAMAGE, CRAFTING ODDS, TRADE PRICES, MARKET DATA, PRICE-FIX RISK SCORES OR AI OUTPUT AS GUARANTEES. ITEMS AND CURRENCY CAN BE LOST, PRICES MAY BE INACCURATE OR MANIPULATED, AND AI CAN HALLUCINATE. GAME UPDATES CAN MAKE GUIDES, CALCULATIONS AND SUGGESTIONS WRONG.

## 8. Limitation of liability

To the fullest extent allowed by law, the contributors and maintainers are not liable for indirect, incidental, consequential, special or punitive damages arising from the application, including lost characters, virtual goods or currency, lost data, provider charges or account consequences. Where liability may lawfully be limited, total liability for all claims arising from the application is limited to the greater of the amount paid to this project for the application (USD $0.00) or USD $10.00.

Nothing in these terms excludes or limits liability for fraud, willful injury, gross negligence, intentional misconduct, violations of law, death or personal injury, or other liability to the extent it cannot lawfully be excluded, including under [California Civil Code § 1668](https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=CIV&sectionNum=1668.) or mandatory local consumer-protection law. Your non-waivable rights and remedies remain available.

The public code is supplied as a free, non-commercial open-source project. Article 2(2) and Recital 14 of the [EU Product Liability Directive (EU) 2024/2853](https://eur-lex.europa.eu/legal-content/EN/ALL/?uri=CELEX%3A32024L2853) exclude free and open-source software developed or supplied outside commercial activity from that directive's scope. This exclusion is conditional on the circumstances of development and supply. It is not an exclusion of any other applicable law or mandatory right.

## 9. Material changes and local acceptance

The app records the accepted terms and privacy versions, acceptance time and app version locally. Material revisions will be presented in-app for affirmative acceptance before use continues. You may decline and stop using the installed application. The Privacy Notice and these terms remain available in Settings after onboarding.
