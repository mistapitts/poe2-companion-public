# Contributing to PoE2 Companion (Public Edition)

Thanks for helping make **PoE2 Companion** better for the *Path of Exile 2* community! Whether you're fixing a boss tip, improving Path of Building 2 calculations, squashing a bug, or adding a new feature, contributions are always welcome.

---

## Core Non-Negotiable Rules

Every contribution to this repository **must** follow these rules:

1. **100% GGG Third-Party Policy Compliant:**
   - Zero game memory reading, DLL injection, packet sniffing, or gameplay automation.
   - Any chat hotkey must remain strictly **1 keypress = 1 server-side action**.
2. **Strictly Read-Only on Path of Exile 2 Files:**
   - Never write to or modify `poe2_production_Config.ini`, `Client.txt`, or any Path of Exile 2 installation/config files.
3. **Zero Silent Phone-Home & 100% Local-First:**
   - Never add analytics, tracking pixels, telemetry, or hidden network requests.
   - API keys stay local on the user's machine and are only sent to the AI provider the user configured.
   - Never include personal paths, private tokens, or third-party secrets in code or tests.
4. **Path of Exile 2 Only:**
   - Keep all zone guides, boss tips, permanent buffs, and build coaching strictly accurate for *Path of Exile 2* (never mix in PoE 1 mechanics).

---

## Easy Ways to Contribute

- **Bug Reports & Feature Ideas:** Open a [GitHub Issue](https://github.com/mistapitts/poe2-companion-public/issues) (include screenshots, steps to reproduce, or what Build Coach/Shopper showed vs. what you expected).
- **Questions, Builds & General Ideas:** Start a thread in [GitHub Discussions](https://github.com/mistapitts/poe2-companion-public/discussions).
- **Boss Tips & Zone Guide Corrections:** Edit `kb/campaign_zones.json` and open a Pull Request! (Please cross-check PoE 2 mechanics before submitting.)

---

## Submitting a Pull Request (Code Changes)

1. **Fork** this repository on GitHub and clone your fork locally.
2. Install dependencies with [Node.js](https://nodejs.org/) **22.12.0 or newer** and build the local unsigned dev Windows helper (Windows contributors):
   ```powershell
   npm install
   $env:ALLOW_UNSIGNED_DEV='1'; npm run build:helper
   ```
   *(Official release builds enforce mandatory code signing via `REQUIRE_CODE_SIGN=1`.)*
3. Create a branch for your change:
   ```bash
   git checkout -b fix/your-short-description
   ```
4. Make your changes and add or update unit tests in `tests/` when changing behavior.
5. Run the full test suite before opening your PR — **all tests (including the public hygiene check) must pass**:
   ```bash
   npm test
   ```
   Start every new test file with `require('./helpers/isolated-env');` before loading any app code. It gives the test a temporary home and agent inbox and blocks internet access, so tests never touch your real files or call paid services. `npm test` downloads the Electron runtime the first time.
6. Open a **Pull Request** against `main` with a short, plain-English summary of what changed and how you tested it.

---

## Building a Release (Maintainers)

1. `npm run dist:win` builds and signs the x64 installer, portable app and `.zip`. It first downloads the x64 Electron runtime if it is missing (on an ARM64 PC it replaces the ARM64 one). It never publishes. It then compares every file with the source tree, checks the signatures, creates the download names used in the README, and writes their checksums to `dist/SHA256SUMS.txt`.
2. Run `npm run verify:dist` again right before uploading, and upload only `SHA256SUMS.txt` and the files it lists.

Both commands stop with an error on any missing, unsigned, changed or unexpected file.

---

## Credits & Community Tools

PoE2 Companion integrates with the user's local installation of **[Path of Building Community (PoE2)](https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2)** (MIT License) for real local DPS/EHP calculations. Huge thanks to the PoB2 maintainers and contributors!
