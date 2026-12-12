# PoE2 Companion (Open-Source BYOK Edition)

A sleek, **100% GGG-safe read-only desktop overlay** for **Path of Exile 2** — bring your own AI API key from any major platform (no subscriptions, no middleman servers, zero DLL injection).

## Supported AI Platforms (Bring Your Own Key)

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
- **Automatic Zone Guide, Permanent Buffs & Boss Dodge Tips:** Silently reads PoE2's plain-text `Client.txt` log (auto-detected from the running game on any drive) across Acts 1–4, Interludes, and Endgame chase-drop maps (*The Jade Isles → Rakiata's Flow*, Citadels, etc.), showing fast-path objectives, permanent buffs, exit directions, and Boss Mechanics & Dodge Tips.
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

## License
MIT License — see [LICENSE](LICENSE). Not affiliated with Grinding Gear Games.
