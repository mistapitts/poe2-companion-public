# PoE2 Companion (Open-Source BYOK Edition)

> *This product isn't affiliated with or endorsed by Grinding Gear Games in any way.*

A sleek, **100% GGG-safe read-only desktop overlay** for **Path of Exile 2** — use your own local AI agent via a **Local Agent Inbox Folder (no API key needed!)** OR bring your own API key from any major AI platform.

## Two Ways to Power AI (API Key Is 100% Optional!)

### Option A: Local AI Agent Inbox Folder (Default — No API Key Required!)
Already use **Google Antigravity**, **Claude Code**, **Gemini CLI**, **OpenAI Codex CLI**, **Cursor**, or another local AI agent?
1. Pick any local folder (defaults to `Documents\PoE2-Companion-Inbox\`) in **🔑 AI Setup**.
2. Click **📋 Copy Setup Prompt for My Agent** and paste it into your agent — your agent reads our local self-setup API (`http://127.0.0.1:4829/api/agent/instructions` + `AGENT_INSTRUCTIONS.md`) and sets up its own watcher!
3. Every question saves a neat subfolder (`questions/<id>/` with `question.json`, `question.md`, `screenshot.png`, `item.txt`, and `voice.webm`).
4. When your agent writes `answers/<id>.json` (or `.md`) or `POST`s to `/api/agent/questions/<id>/answer`, PoE2 Companion automatically pops the answer onto your in-game HUD and saves it to your Knowledge Base!
*(Note: Cloud-only web chats like ChatGPT Web or Grok Web cannot run local background watchers; use Codex CLI or Option B below instead.)*

### Option B: Direct API Key (Bring Your Own Key + Live Model Dropdown)

Pick your preferred platform in the **🔑 AI Setup** tab, paste your API key, and choose any available model directly from the live model dropdown:

| Platform | Text | Screenshots (Vision) | Voice Recording | Live Model Dropdown | Extra Perks |
|---|:---:|:---:|:---:|:---:|---|
| **Google Gemini** | ✅ | ✅ | ✅ Native | ✅ | Optional live Google Search grounding |
| **OpenAI (ChatGPT)** | ✅ | ✅ | ✅ Whisper | ✅ | Supports GPT-4o, GPT-5, o1/o3/o4 models |
| **Anthropic (Claude)** | ✅ | ✅ | — | ✅ | Live Claude model list |
| **xAI (Grok)** | ✅ | ✅ | — | ✅ | Live Grok model list |
| **OpenRouter** | ✅ | ✅ | — | ✅ | 100+ models with search filter |
| **Ollama / Local AI** | ✅ | ✅ | — | ✅ | 100% free & offline (Ollama, LM Studio, vLLM) |

> **Privacy:** Your API keys are saved strictly locally on your PC (`%APPDATA%\poe2-companion-public\data\settings.json`) and sent directly from your machine to your chosen AI provider.

---

## Core Features

- **Auto-Pause PoE2 on Overlay Open:** Opening the overlay (`Ctrl+D`, `Alt+Q`, `Alt+S`, `Alt+A`, `Alt+H`) automatically sends 1 Pause key press (`Esc` or `P`, configurable or toggleable in Settings) *after* grabbing your hovered item or screenshot, so you never get hit mid-fight.
- **Voice, Item & Screenshot AI (`Alt+Q` / `Alt+S` / `Alt+A`):** Ask Path of Exile 2 questions with your hovered item stats, screen capture, voice clip, and auto-tracked character level/class/Act attached automatically. Save any answer to your built-in **Personal PoE2 Knowledge Base** for instant `$0` repeat lookups.
- **Awakened-Style Price Check & Waystone Danger Scanner (`Ctrl+D`):** Press `Ctrl+D` on any item, chat-linked item, or Waystone to check live official PoE2 Trade API listings (with Weapon DPS / Waystone stats) and highlight dangerous Waystone mods in red right underneath. Press `Ctrl+D` without hovering an item anytime to open the overlay.
- **Custom Regex Filter Creator:** Organized item-type dropdowns with live search, shortest safe phrasings, 250-character PoE2 search limit warning, and multiple saved Waystone Danger Filters.
- **Smart 6-Act Quest & Zone Tracker + 📖 PoE2 Guide Tab:** Tracks your visited zones & active quest **per character** across all **6 PoE2 1.0 Acts** (Acts 1–4 + Act 5 Oriath + Act 6 The Beast & Nexus) so revisiting town shows your *current* quest step instead of reverting to step 1! Includes a searchable **📖 PoE2 Guide** tab (Zones & Quests, Boss Directory, and Permanent Buffs Checklist) that auto-syncs fresh 1.0 Act 5 & Act 6 updates from GitHub with **no reinstall required**.
- **Customizable Trade Whisper Bar & `F5`–`F8` Chat Hotkeys:** 1-click `[Invite] [1 min] [Sold] [Ty]` replies and customizable `/hideout`, `/deaths`, `/remaining` hotkeys (only active while Path of Exile 2 is focused).
- **Ascendancy Trials Cheat Sheets & Live Currency Rates:** Quick Sekhema & Chaos Trial boon/affliction cheat sheets + live `poe.ninja` PoE2 Currency Exchange rates.
- **Auto-Hides Outside PoE2 & Drag/Resize HUD (`Alt+L`):** 100% frameless click-through HUD that hides whenever you alt-tab away from PoE2.

---

## Quick Start

### Option 1: Windows Installer / Plain `.zip`
1. Download the latest **`PoE2-Companion-Setup.exe`** or **`PoE2-Companion-win-x64.zip`** (unzip & run `PoE2 Companion.exe`) from [**Releases**](https://github.com/mistapitts/poe2-companion-public/releases/latest).
2. Set Path of Exile 2 to **Windowed Fullscreen** in Graphics Settings.
3. Launch **PoE2 Companion**, open **🔑 AI Setup**, pick your AI platform, paste your API key, click **Fetch Available Models**, choose a model, and click **Save AI Settings**.

### Option 2: Run From Source
```bash
git clone https://github.com/mistapitts/poe2-companion-public.git
cd poe2-companion-public
npm install
npm start
```

Build your own Windows installers locally:
```bash
npm run dist:win
```

---

## Hotkeys

| Hotkey | Action |
|---|---|
| `Ctrl + D` | Open overlay / Price Check hovered item (or chat-linked item) + Waystone Danger |
| `Alt + Q` | Grab hovered item → Ask AI |
| `Alt + S` | Snap screenshot → Ask AI |
| `Alt + A` | Grab BOTH hovered item + screenshot → Ask AI |
| `Alt + C` | Toggle Connected Zone Rewards on the Zone HUD |
| `Alt + L` | Move & Resize any floating HUD widget |
| `Alt + H` | Open Knowledge Base, Regex Creator, Trials & Settings |
| `F5` / `F6` / `F7` / `F8` | Customizable PoE2-only chat commands (`/hideout`, `/deaths`, `/remaining`) |

---

## GGG Terms of Service Safety
- **Zero game injection or memory reading:** Only reads PoE2's plain-text `Client.txt` log file and standard clipboard (`Ctrl+C`) text.
- **1-action-per-keypress rule:** Auto-pause, `F5`–`F8` chat commands, and Trade Whisper buttons each send at most one single game action per user keypress/click and only fire while Path of Exile 2 is the active window.

## Credits & Acknowledgements
PoE2 Companion is written from scratch in Electron & Node.js, standing on the shoulders of the incredible Path of Exile open-source and community ecosystem:
- **[Path of Building Community (PoE2)](https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2)** — Local headless DPS/EHP calculation engine & open-source PoE 2 build planner (MIT License).
- **[Exiled Exchange 2](https://github.com/Kvan7/Exiled-Exchange-2)** (Kvan7) & **[Awakened PoE Trade](https://github.com/SnosMe/awakened-poe-trade)** (SnosMe) — Design inspiration for the `Ctrl+D` price-checking UX, mod filtering workflow, and GGG ToS-safe read-only overlay philosophy.
- **[poe.re](https://poe.re/)** (veiset) — Inspiration for the shortest-safe-phrasing vendor & stash Regex Filter Creator.
- **[PoE2DB](https://poe2db.tw/)** (Chuanhsing), **[PoE2 Wiki](https://www.poe2wiki.net/)**, and **[PathOfExile.gg](https://pathofexile.gg/)** — Community-maintained Path of Exile 2 campaign, boss, and item databases.
- **[poe.ninja](https://poe.ninja/poe2)** — Live Path of Exile 2 Currency Exchange rates API.
- **Grinding Gear Games** — Official Path of Exile 2 Trade API (`pathofexile.com/api/trade2`) and `Client.txt` log format.
- **Open-Source Runtime & Tooling:** Electron, Express, and electron-builder.

## Contributing & Community
Contributions, boss tip fixes, bug reports, and ideas are welcome!
- Read **[CONTRIBUTING.md](CONTRIBUTING.md)** for setup, testing (`npm test`), and our strict read-only / GGG-compliant rules.
- Join **[GitHub Discussions](https://github.com/mistapitts/poe2-companion-public/discussions)** for questions, build tips, and feature ideas, or open a **[GitHub Issue](https://github.com/mistapitts/poe2-companion-public/issues)** to report a bug.

## License
MIT License — see [LICENSE](LICENSE). This product isn't affiliated with or endorsed by Grinding Gear Games in any way.
