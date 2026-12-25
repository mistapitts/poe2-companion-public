# PoE2 Companion (Open-Source BYOK Edition)

> *This product isn't affiliated with or endorsed by Grinding Gear Games in any way.*

A free community desktop overlay for **Path of Exile 2 (1.0 Conquerors of Wraeclast)**. It reads plain-text game logs, uses manual focused-window actions, and can save Build Planner files for you to copy into the game.

> **You need Windows 10 or 11 and Path of Exile 2 set to English.** The app reads items, the game log and the pause menu as English text, so price checks, zone tracking and Auto-Pause do not work with another game language. The Steam version and GGG's own version of the game are both supported.

**Works 100% free with zero AI** (local Headless Path of Building 2, offline PoB2 math Upgrade Shopper blueprints & Trade search links, Price Check + Rare Auto-Pricer, Acts 1–6 Zone/Boss Guide, Regex Creator, Economy Overview (Data via poe.ninja), and Trade Bar) — plus optional AI & live Upgrade Shopper Trade listing enrichment via your own **Local AI Agent Inbox (no API key needed)** or **Bring Your Own Key (Gemini, OpenAI, Claude, Grok, OpenRouter, or offline Ollama)**.

## What’s new in 1.3.32

- Ask AI answers everyday damage questions, skill questions with extra context, more minion skills, and permanent reward lookups more reliably, and avoids falling back to another skill when the named skill is turned off or missing.
- Triggered spells and Build Coach skill checks now measure the right damaging spell, label average hit accurately, and require matching gem names when testing swaps.
- Raised maximum resistances, swap-weapon Bonded bonuses, Must Keep protection in Local Agent Inbox, Spirit-reserving skill protection, sanctification warnings, Clan Relic lookups, Forgemaster's Bench notes, and Act 6 Dream cocoon tracking are all more reliable.

## What’s new in 1.3.31

- Ask AI measures the named skill more reliably, including minions and triggered spells.
- Build Coach keeps complete advice, checks skill trade-offs, and uses the right weapon set.
- Mirrored rare items can be priced separately. Campaign answers and saved Waystone rules are more reliable.

## What’s new in 1.3.30

- Build Coach checks which stats are active and keeps its useful advice when a suggested skill change has not been verified.
- Asking about a switched-off skill no longer shows the damage of another skill.
- Saved Waystone filters, campaign rewards, and the previous-version finder are more reliable.

## What’s new in 1.3.29
- Revert to the previous stable version from the Windows tray, even when the overlay will not open.
- Clearer campaign answers and more reliable character tracking and build calculations.

## What’s new in 1.3.28
- The offline knowledge base now covers Patch 1.0.0c Hotfix 5, with verified campaign and mechanics notes.
- Ask AI can use numbers calculated from your saved build by Path of Building 2. This is off by default and unavailable in Slim Mode. The build file stays on your PC; only the resulting numbers accompany the question.

## Two Ways to Power AI (API Key Is 100% Optional!)

### Option A: Local AI Agent Inbox Folder (Default — No API Key Required!)
Already use **Google Antigravity**, **Claude Code**, **Gemini CLI**, **OpenAI Codex CLI**, **Cursor**, or another local AI agent?
1. Pick any local folder (defaults to `Documents\PoE2-Companion-Inbox\`) in **🔑 AI Setup**.
2. Click **📋 Copy Setup Prompt for My Agent** and paste it into your agent — your agent reads our local self-setup API (`http://127.0.0.1:4829/api/agent/instructions` + `AGENT_INSTRUCTIONS.md`) and sets up its own watcher!
3. Every question sent to your agent saves a neat subfolder (`questions/<id>/` with `question.json`, `question.md`, `screenshot.png`, `item.txt`, and `voice.webm`).
4. When your agent writes `answers/<id>.json` (or `.md`) or `POST`s to `/api/agent/questions/<id>/answer`, PoE2 Companion automatically pops the answer onto your in-game HUD and saves it to your Knowledge Base!

> **Use a private local folder.** Any program or person that can write to your inbox or answer folders can put text on your HUD as an "AI answer", and that text can be saved to your Knowledge Base. Programs already running on your PC can do the same through the local API, which has no password for local agents. Don't use a shared or cloud-synced folder, and check answers before acting on them.

*(Note: Cloud-only web chats like ChatGPT Web or Grok Web cannot run local background watchers; use Codex CLI or Option B below instead.)*

### Option B: Direct API Key (Bring Your Own Key + Live Model Dropdown)

Pick your preferred platform in the **🔑 AI Setup** tab, paste your API key, and choose any available model directly from the live model dropdown:

| Platform | Text | Screenshots (Vision) | Voice Recording | Live Model Dropdown | Extra Perks |
|---|:---:|:---:|:---:|:---:|---|
| **Google Gemini** | ✅ | ✅ | ✅ Native | ✅ | Optional live Google Search grounding |
| **OpenAI (ChatGPT)** | ✅ | ✅ | ✅ Turned into text | ✅ | Supports GPT-4o, GPT-5, o1/o3/o4 models |
| **Anthropic (Claude)** | ✅ | ✅ | — | ✅ | Live Claude model list |
| **xAI (Grok)** | ✅ | ✅ | — | ✅ | Live Grok model list |
| **OpenRouter** | ✅ | ✅ | — | ✅ | 100+ models with search filter |
| **Ollama / Local AI** | ✅ | ✅ | — | ✅ | 100% free & offline (Ollama, LM Studio, vLLM) |

> **Privacy:** Your saved API keys are protected by OS-backed Electron safeStorage where available, with session-only key storage otherwise. Requests authenticate directly to your chosen AI provider. Review the [Privacy Notice](docs/PRIVACY_NOTICE.md) and the provider terms before configuring a service, especially Gemini.

---

## Core Features

- **Build Advisor & Local Headless Path of Building 2 (Zero AI Required):** Imports your character via PoB2 and runs real local PoB2 calculations for top support gems (with gem tier tags), passive/anoint picks, and gear bottlenecks — plus build-filtered socketable runes & soul cores. It uses the free Path of Building 2 program on your PC; if you don't have it, the app can download its official installer for you (about 450 MB).
- **Upgrade Shopper (A/B/C/D) & Whisper Price-Fix Risk %:** Works offline at `$0` with local PoB2 math upgrade blueprints and pre-filtered Trade search links — and when an AI key or Local Agent is connected, enriches each option with live PoE 2 Trade listings, PoB2 DPS/EHP & resistance diffs, **Instant Hideout vs. Direct Whisper** filtering, seller-specific Trade links, and heuristic **Whisper Price-Fix Risk %** scoring (collapsing likely price-fixers automatically).
- **Optional AI Build Coach & Quick Ask AI (`Alt+Q` / `Alt+S` / `Alt+A`, or `F9` / `F10` / `F11` with WASD):** Voice or text questions with hovered item stats, `Ctrl+V` screenshot paste, and PoB2 + Upgrade Shopper context. Review attached images before sending. Save any answer to your built-in **Personal PoE2 Knowledge Base** for instant `$0` repeat lookups.
- **Awakened-Style Price Check & Waystone Danger Scanner (`Ctrl+D` or `F2` on WASD):** Press `Ctrl+D` (automatically defaults to `F2` when PoE 2 WASD movement is detected — customizable anytime in Settings) on any item (including Magic items, Relics, Forgemarks, chat-linked items, or Waystones) to check live official PoE2 Trade listings with seller-specific Trade links, Weapon DPS / Waystone stats, and dangerous Waystone mods highlighted in red. Press the hotkey without hovering an item to reopen your last tab.
- **Smart 6-Act Quest & Zone GPS + 📖 PoE2 1.0 Guide:** Tracks your visited zones & active quest **per character** across all **6 PoE2 1.0 Acts** (Acts 1–4 + Act 5 Oriath + Act 6 The Beast & Nexus + Endgame Atlas & Conquerors Castles). Includes collapsible boss attack tips (with lethal cues), Permanent Buffs checklist, Ascendancy Trials, and Act 4 Verisium guide — auto-syncs fresh 1.0 guide updates from GitHub with **no reinstall required**.
- **Economy Overview (Data via poe.ninja) & Custom Regex Filter Creator:** PoE2 economy categories from poe.ninja with instant cross-tab search, plus a shortest-safe-phrasing Regex Filter Creator with 250-character warning and saved Waystone Danger presets.
- **Customizable Trade Whisper Bar & `F5`–`F8` Chat Hotkeys:** 1-click `[Invite] [1 min] [Sold] [Ty]` replies and customizable `/hideout`, `/deaths`, `/remaining` hotkeys (only active while Path of Exile 2 is focused).
- **Auto-Pause Safety & Movable HUD (`Alt+L`):** Optional 1-action auto-pause on overlay open + visible `"WARNING: GAME NOT PAUSED!"` banner when opened in combat without pausing. 100% frameless click-through HUD that auto-hides outside PoE2.

---

## PC Requirements & Slim Mode

These are suggested tiers for running the overlay alongside PoE 2 1.0. Enable Slim Mode on the Starter Guide or in Settings to disable blur and animations, make Build Lab manual-only, and skip Auto-Pause OCR.

| Tier | CPU | RAM | GPU | Storage |
|---|---|---|---|---|
| Slim Mode Minimum (Older / 16 GB PCs) | 4-core CPU | 16 GB RAM | Any PoE 2 1.0-capable GPU | SSD |
| Standard Mode Minimum | 6-core CPU | 16 GB RAM (close heavy browser tabs) | 6–8 GB VRAM GPU | SSD |
| Recommended (Full Suite + Live Build Coach + Multi-Step Sims) | 8-core+ CPU | 32 GB RAM | 8–12 GB+ VRAM GPU | NVMe SSD |

## Quick Start

### Option 1: Windows Installer / Portable `.zip` (Microsoft Code-Signed)
1. Download **`PoE2-Companion-Setup.exe`**, **`PoE2-Companion-Portable.exe`**, or **`PoE2-Companion-Portable-Win64.zip`** from [**Releases**](https://github.com/mistapitts/poe2-companion-public/releases/latest).
   *(Signed with a verified Microsoft Azure Artifact Signing certificate — verify the Authenticode signature under Windows File Properties → Digital Signatures. Windows SmartScreen requires ~50–200 downloads to build publisher reputation, so you may see a "More info → Run anyway" prompt on early builds — or build directly from source below.)*
2. Set Path of Exile 2 to **Windowed Fullscreen** in Graphics Settings.
3. Launch **PoE2 Companion**, review and accept the Terms of Use and Privacy Notice, then start the Setup Guide. Open **🔑 AI Setup** if you want to connect a local agent, API key or local Ollama model.

### Option 2: Run From Source
You need [Node.js](https://nodejs.org/) **22.12.0 or newer** (required by Electron 45). The first `npm start` or `npm test` downloads the Electron runtime once, so be online for it.
```powershell
git clone https://github.com/mistapitts/poe2-companion-public.git
cd poe2-companion-public
npm install
$env:ALLOW_UNSIGNED_DEV='1'; npm run build:helper  # local unsigned dev build on Windows
npm start
```

Build your own Windows installers locally (release builds require signing credentials; pass `ALLOW_UNSIGNED_DEV=1` only for unsigned local development testing):
```powershell
$env:ALLOW_UNSIGNED_DEV='1'; npm run dist:win
```
The installer, portable app and `.zip` land in `dist\` with the version in their names. The build never uploads anything, and it stops with an error if the finished files don't match your source.

---

## Hotkeys

| Hotkey | Action |
|---|---|
| `Ctrl + D` *(auto-switches to `F2` with WASD)* | Open overlay / Price Check hovered item (or chat-linked item) + Waystone Danger |
| `Alt + Q` *(auto-switches to `F9` with WASD)* | Grab hovered item → Ask AI |
| `Alt + S` *(auto-switches to `F10` with WASD)* | Snap screenshot → Ask AI |
| `Alt + A` *(auto-switches to `F11` with WASD)* | Grab BOTH hovered item + screenshot → Ask AI |
| `Alt + C` | Toggle Connected Zone Rewards on the Zone HUD |
| `Alt + L` | Move & Resize any floating HUD widget |
| `Alt + H` | Open Knowledge Base, Regex Creator, Trials & Settings |
| `F5` / `F6` / `F7` / `F8` | Customizable PoE2-only chat commands (`/hideout`, `/deaths`, `/remaining`) |

Hotkeys only work while Path of Exile 2 or the overlay is the active window, so other programs keep their keys. (`Alt+H` works everywhere if you turn off *Only show floating HUD while Path of Exile 2 is active* in Settings.) With WASD movement, holding `Alt` to see items on the ground and then walking would open Ask AI, which is why those three keys switch to function keys. You can choose your own price-check, Ask AI and chat keys in Settings.

---

## Game interaction and third-party terms
- **Game data:** The overlay reads PoE2's plain-text `Client.txt` log file, relevant keybind settings and clipboard item text. It does not inject code into the game or read game process memory. Build exports are written to `Documents\PoE2 Companion Exports`, never into the game's own folders. To use one in game, copy the `.build` file into the game's BuildPlanner folder yourself.
- **1-action-per-keypress rule:** Auto-pause, `F5`–`F8` chat commands, and Trade Whisper buttons each send at most one single game action per user keypress/click and only fire while Path of Exile 2 is the active window.

Review the [GGG Terms of Use](https://www.pathofexile.com/legal/terms-of-use-and-privacy-policy) and [Developer Docs](https://www.pathofexile.com/developer/docs). GGG has not endorsed or certified this application, and users are responsible for their own use.

## Credits & Acknowledgements
PoE2 Companion is written from scratch in Electron & Node.js, standing on the shoulders of the incredible Path of Exile open-source and community ecosystem:
- **[Path of Building Community (PoE2)](https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2)** — Local headless DPS/EHP calculation engine & open-source PoE 2 build planner (MIT License).
- **[Exiled Exchange 2](https://github.com/Kvan7/Exiled-Exchange-2)** (Kvan7) & **[Awakened PoE Trade](https://github.com/SnosMe/awakened-poe-trade)** (SnosMe) — Design inspiration for the `Ctrl+D` price-checking UX, mod filtering workflow, and passive overlay design.
- **[poe.re](https://poe.re/)** (veiset) — Inspiration for the shortest-safe-phrasing vendor & stash Regex Filter Creator.
- **[PoE2DB](https://poe2db.tw/)** (Chuanhsing), **[PoE2 Wiki](https://www.poe2wiki.net/)**, and **[PathOfExile.gg](https://pathofexile.gg/)** — Community-maintained Path of Exile 2 campaign, boss, and item databases.
- **[poe.ninja](https://poe.ninja/poe2)** — Live Path of Exile 2 Currency Exchange rates API.
- **Grinding Gear Games** — Official Path of Exile 2 Trade API (`pathofexile.com/api/trade2`) and `Client.txt` log format.
- **Open-Source Runtime & Tooling:** Electron, Express, and electron-builder.

## Contributing & Community
Contributions, boss tip fixes, bug reports, and ideas are welcome!
- Read **[CONTRIBUTING.md](CONTRIBUTING.md)** for setup, testing (`npm test`), and our game-interaction guidelines.
- Join **[GitHub Discussions](https://github.com/mistapitts/poe2-companion-public/discussions)** for questions, build tips, and feature ideas, or open a **[GitHub Issue](https://github.com/mistapitts/poe2-companion-public/issues)** to report a bug.

## License
MIT License — see [LICENSE](LICENSE) and [Third-Party Notices](THIRD_PARTY_NOTICES.txt). See the [Terms of Use](docs/TERMS_OF_USE.md) and [Privacy Notice](docs/PRIVACY_NOTICE.md). This product isn't affiliated with or endorsed by Grinding Gear Games in any way.
