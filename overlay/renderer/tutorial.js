/**
 * Built-in Starter Guide & Interactive Tutorial for PoE2 Companion (Open-Source BYOK Edition).
 */

const TUTORIAL_SLIDES = [
  {
    id: 'overview',
    title: 'Welcome to PoE2 Companion!',
    subtitle: 'API key is 100% optional! Use your own local AI agent (Claude Code, Antigravity, Gemini CLI, Codex) via a local Inbox folder OR connect any API key.',
    svg: `<svg viewBox="0 0 640 190" xmlns="http://www.w3.org/2000/svg">
      <rect width="640" height="190" rx="10" fill="#121012" stroke="#d4a24c" stroke-opacity="0.45"/>
      <rect x="14" y="14" width="612" height="162" rx="6" fill="#1b1817" stroke="#2c2623"/>
      <text x="320" y="96" text-anchor="middle" fill="#4f473e" font-size="15" font-weight="700">PATH OF EXILE 2 (Windowed Fullscreen)</text>
      <rect x="24" y="24" width="194" height="68" rx="6" fill="#131720" stroke="#66b3ff" stroke-width="1.5"/>
      <text x="34" y="42" fill="#a9d0ff" font-size="10.5" font-weight="700">ACT 1 · THE RED VALE</text>
      <text x="34" y="57" fill="#ece6dc" font-size="9.5">→ Next: The Grelwood + Boss Tips</text>
      <text x="34" y="72" fill="#f5d48e" font-size="9.5">★ 3 Obelisks → Rust King</text>
      <rect x="422" y="24" width="194" height="64" rx="6" fill="#1b1713" stroke="#d4a24c" stroke-width="1.5"/>
      <text x="432" y="42" fill="#8fe3a3" font-size="10" font-weight="700">YOUR AI · ANY PLATFORM</text>
      <text x="432" y="57" fill="#ece6dc" font-size="9.5">• Gemini · OpenAI · Claude · Grok</text>
      <text x="432" y="71" fill="#ece6dc" font-size="9.5">• OpenRouter · Free Local Ollama</text>
      <rect x="24" y="114" width="242" height="50" rx="6" fill="#1f1914" stroke="#f0c35c" stroke-width="1.5"/>
      <text x="34" y="131" fill="#f5d48e" font-size="10" font-weight="700">TRADE WHISPER · Buyer99 (15 ex)</text>
      <rect x="34" y="138" width="44" height="16" rx="3" fill="#a3722a"/><text x="56" y="149" text-anchor="middle" fill="#fff" font-size="9">Invite</text>
      <rect x="84" y="138" width="40" height="16" rx="3" fill="#322c28"/><text x="104" y="149" text-anchor="middle" fill="#ddd" font-size="9">1 min</text>
      <rect x="130" y="138" width="38" height="16" rx="3" fill="#322c28"/><text x="149" y="149" text-anchor="middle" fill="#ddd" font-size="9">Sold</text>
      <rect x="174" y="138" width="30" height="16" rx="3" fill="#322c28"/><text x="189" y="149" text-anchor="middle" fill="#ddd" font-size="9">Ty</text>
      <rect x="404" y="114" width="212" height="50" rx="6" fill="#181515" stroke="#d4a24c"/>
      <text x="416" y="135" fill="#f5d48e" font-size="10.5" font-weight="700">TIP: Press {priceCheck} Anytime!</text>
      <text x="416" y="151" fill="#ccc" font-size="9.5">Auto-pauses PoE2 &amp; opens overlay</text>
    </svg>`,
    bullets: [
      '<b>Your Main Price Check Key:</b> Press <b>{priceCheck}</b> on any hovered item (or Ritual/chat item) to open &amp; price check!{{WASD_KEY_NOTE}}',
      '<b>No API Key Needed by Default:</b> Drops questions (with screenshots, items &amp; voice) into a local Inbox folder for your own AI agent — with a 1-click "Copy Setup Prompt" so your agent wires up its own watcher! Or switch to Direct API Key mode anytime.',
      '<b>Smart 6-Act Quest Tracker &amp; 📖 PoE2 Guide Tab:</b> Tracks your quest step per character (never reverts in town!), searchable Boss Directory &amp; Permanent Buffs Checklist, and auto-updates Act 5 &amp; Act 6 details with NO reinstall required.',
      '<b>Auto-Pause on Open &amp; Zero Injection:</b> Attempts to pause PoE2 (Esc or P) before opening and warns when pause cannot be confirmed. Keep watching the game in combat.',
      '<b>Older or 16 GB PC?</b> Enable Slim Mode and expand the PC Requirements below to compare all three tiers. Slim Mode removes blur and animations, makes Build Lab manual-only and skips automatic Ask AI calculations and Auto-Pause OCR.',
    ],
    actionButton: { id: 'open-ai-setup', label: '🔑 Set Up My AI Provider & API Key Now' },
  },
  {
    id: 'ai-byok',
    title: 'Step 1 of 4 — Connect Any AI Platform & Live Models',
    subtitle: 'Pick your platform, paste your API key, and choose from every model your account has access to.',
    svg: `<svg viewBox="0 0 640 190" xmlns="http://www.w3.org/2000/svg">
      <rect width="640" height="190" rx="10" fill="#121012" stroke="#d4a24c" stroke-opacity="0.45"/>
      <rect x="24" y="20" width="592" height="150" rx="8" fill="#181515" stroke="#d4a24c"/>
      <text x="40" y="45" fill="#f5d48e" font-size="12" font-weight="700">🔑 AI Setup Tab — Pick Provider → Paste Key → Pick Live Model</text>
      <rect x="40" y="60" width="265" height="28" rx="5" fill="#0d0b0c" stroke="#66553b"/><text x="50" y="78" fill="#eee" font-size="10.5">Platform: Google Gemini / OpenAI / Claude ▾</text>
      <rect x="320" y="60" width="280" height="28" rx="5" fill="#0d0b0c" stroke="#66553b"/><text x="330" y="78" fill="#8fe3a3" font-size="10.5">Model: Live dropdown fetched from API ▾</text>
      <rect x="40" y="102" width="128" height="24" rx="12" fill="#3b2e19" stroke="#d4a24c"/><text x="104" y="118" text-anchor="middle" fill="#f5d48e" font-size="10">⚔ Item ({itemAsk})</text>
      <rect x="176" y="102" width="136" height="24" rx="12" fill="#3b2e19" stroke="#d4a24c"/><text x="244" y="118" text-anchor="middle" fill="#f5d48e" font-size="10">📷 Screen ({screenAsk})</text>
      <rect x="320" y="102" width="126" height="24" rx="12" fill="#3b2e19" stroke="#d4a24c"/><text x="383" y="118" text-anchor="middle" fill="#f5d48e" font-size="10">⚡ Both ({bothAsk})</text>
      <text x="40" y="152" fill="#a9d0ff" font-size="10">★ Click "Save to Knowledge Base" on any answer to make repeat lookups instant &amp; $0!</text>
    </svg>`,
    bullets: [
      '<b>{itemAsk}</b> grabs the hovered item. <b>{screenAsk}</b> snaps your screen. <b>{bothAsk}</b> grabs BOTH together.',
      '<b>Auto-Tracked Character:</b> Your character name, class, level, and furthest Act update automatically from PoE2\'s log so the AI knows your build stage.',
      '<b>Built-In PoE2 Knowledge Base:</b> Pre-loaded with PoE2 campaign buffs &amp; mechanics — and you can save any AI answer for instant $0 lookups later.',
    ],
  },
  {
    id: 'price-regex',
    title: 'Step 2 of 4 — Price Check, Waystone Danger & Regex Creator',
    subtitle: '{priceCheck} checks live PoE2 Trade prices (including chat-linked items!) and shows Waystone Danger right underneath.',
    svg: `<svg viewBox="0 0 640 190" xmlns="http://www.w3.org/2000/svg">
      <rect width="640" height="190" rx="10" fill="#121012" stroke="#d4a24c" stroke-opacity="0.45"/>
      <rect x="20" y="16" width="295" height="102" rx="6" fill="#1a1716" stroke="#f0d067"/>
      <text x="32" y="34" fill="#f0d067" font-size="11" font-weight="700">Waystone (Tier 16) · Drop +420%</text>
      <text x="32" y="52" fill="#8fe3a3" font-size="10" font-weight="700">Median: 25 exalted (Official PoE2 Trade)</text>
      <rect x="32" y="62" width="270" height="22" rx="4" fill="#3d1818" stroke="#e05252"/><text x="40" y="77" fill="#ffb8b8" font-size="9.5" font-weight="700">[RISK] Players cannot Regenerate Life/Mana/ES</text>
      <rect x="20" y="126" width="295" height="48" rx="6" fill="#3a1616" stroke="#e05252" stroke-width="1.5"/>
      <text x="32" y="146" fill="#ffb4b4" font-size="10.5" font-weight="700">⚠ DANGER WAYSTONE (Underneath Price Check)</text>
      <text x="32" y="163" fill="#ffd2d2" font-size="9.5">Edit Danger Filter · Copy Safe Stash Regex</text>
      <rect x="330" y="16" width="290" height="158" rx="6" fill="#1a1716" stroke="#d4a24c"/>
      <text x="342" y="36" fill="#f5d48e" font-size="11" font-weight="700">Custom Regex Filter Creator</text>
      <text x="342" y="60" fill="#a9d0ff" font-size="10">🔎 Live Search + Organized Item Dropdowns</text>
      <text x="342" y="84" fill="#ccc" font-size="9.5">• Waystones, Boots, Weapons, Caster, Salvage</text>
      <text x="342" y="104" fill="#ccc" font-size="9.5">• Save multiple custom Waystone Danger Filters</text>
      <text x="342" y="128" fill="#ffb4b4" font-size="9.5">⚠ Auto-warns at PoE2's 250-char search limit!</text>
    </svg>`,
    bullets: [
      '<b>Works on Chat Items Too:</b> Hover any item in inventory, stash, or PoE2 chat and press <b>{priceCheck}</b>.',
      '<b>Custom Regex Creator:</b> Search or browse item-type dropdowns with shortest safe phrasings, 250-char limit warnings, and multiple saved Waystone Danger Filters.',
    ],
  },
  {
    id: 'zone-guide',
    title: 'Step 3 of 4 — Zone Guide, Boss Dodge Tips & Chase Drops',
    subtitle: 'Auto-detects your exact PoE2 zone across all 6 Campaign Acts & Endgame!',
    svg: `<svg viewBox="0 0 640 190" xmlns="http://www.w3.org/2000/svg">
      <rect width="640" height="190" rx="10" fill="#121012" stroke="#d4a24c" stroke-opacity="0.45"/>
      <rect x="20" y="18" width="292" height="154" rx="8" fill="#141822" stroke="#66b3ff" stroke-width="1.5"/>
      <text x="34" y="38" fill="#a9d0ff" font-size="11.5" font-weight="700">ACT 1 · CLEARFELL</text>
      <text x="34" y="58" fill="#ece6dc" font-size="10">Fast path: skip Mud Burrow → kill Beira → Grelwood</text>
      <text x="34" y="76" fill="#a9d0ff" font-size="10.5" font-weight="700">→ Next: The Grelwood (Top-Right Corner)</text>
      <rect x="32" y="88" width="268" height="24" rx="4" fill="#3a2f18" stroke="#f5d48e"/><text x="42" y="104" fill="#f5d48e" font-size="10" font-weight="700">★ Beira: +10% Permanent Cold Resistance</text>
      <rect x="32" y="120" width="268" height="38" rx="4" fill="#2c1616" stroke="#e05252"/><text x="42" y="136" fill="#ffb8b8" font-size="9.5" font-weight="700">☠ BOSS TIPS: Watch &amp; Dodge slams &amp; cones</text>
      <text x="42" y="151" fill="#ffd2d2" font-size="9">Press {connectedZones} anytime to peek connected zones!</text>
      <rect x="330" y="18" width="290" height="154" rx="8" fill="#211b10" stroke="#ffcf5c" stroke-width="2"/>
      <text x="344" y="38" fill="#ffcf5c" font-size="11.5" font-weight="700">🔥 SPECIAL BOSS DROP MAP</text>
      <text x="344" y="56" fill="#fff" font-size="12" font-weight="700">THE JADE ISLES · Manoki, the Chosen</text>
      <rect x="342" y="70" width="264" height="46" rx="5" fill="#3b2c12" stroke="#f5d48e"/>
      <text x="352" y="89" fill="#f5d48e" font-size="10.5" font-weight="700">★ Rakiata's Flow (Tier 0 Lineage Support!)</text>
      <text x="352" y="106" fill="#f5d48e" font-size="10">★ Tawhoa's Tending (Lineage Support)</text>
      <text x="344" y="142" fill="#d7c7ff" font-size="10">Also alerts on Sealed Vault, Derelict Mansion,</text>
      <text x="344" y="157" fill="#d7c7ff" font-size="10">Sacred Reservoir &amp; Iron/Copper/Stone Citadels!</text>
    </svg>`,
    bullets: [
      '<b>Fastest Campaign Path &amp; Permanent Buffs:</b> Highlights every permanent buff (Spirit, Resistances, Passive Points) with a gold ★.',
      '<b>Boss Mechanics &amp; Dodge Tips:</b> Shows what attacks to dodge and special mechanics for campaign bosses &amp; endgame chase maps.',
      '<b>Connected Zones ({connectedZones}):</b> Toggle connected-zone rewards anytime without opening the full popup.',
    ],
  },
  {
    id: 'hud-macros',
    title: 'Step 4 of 4 — Move HUD ({editHud}), Custom Hotkeys & Trade Bar',
    subtitle: 'Drag & resize every floating HUD block, customize F5–F8 chat commands, and reply to trade whispers in 1 click.',
    svg: `<svg viewBox="0 0 640 190" xmlns="http://www.w3.org/2000/svg">
      <rect width="640" height="190" rx="10" fill="#121012" stroke="#d4a24c" stroke-opacity="0.45"/>
      <rect x="24" y="20" width="286" height="150" rx="8" fill="#1b1818" stroke="#f5d48e" stroke-width="2" stroke-dasharray="6,4"/>
      <rect x="34" y="30" width="266" height="24" rx="4" fill="#3a2f1b"/><text x="44" y="46" fill="#f5d48e" font-size="10.5" font-weight="700">✋ {editHud}: Drag Headers &amp; Resize Corners</text>
      <text x="44" y="78" fill="#ccc" font-size="10">Click empty space or press Esc to lock.</text>
      <text x="44" y="98" fill="#ccc" font-size="10">Turn any block on/off anytime in Settings.</text>
      <rect x="330" y="20" width="286" height="150" rx="8" fill="#1a1716" stroke="#d4a24c"/>
      <text x="344" y="42" fill="#f5d48e" font-size="11.5" font-weight="700">Customizable PoE2 Chat Hotkeys</text>
      <text x="344" y="66" fill="#ece6dc" font-size="10.5">F5 → /hideout · F6 → /deaths · F7 → /remaining</text>
      <text x="344" y="94" fill="#f5d48e" font-size="11.5" font-weight="700">Customizable Trade Whisper Bar</text>
      <text x="344" y="116" fill="#8fe3a3" font-size="10">1-click [Invite] [1 min] [Sold] [Ty] — edit in Settings!</text>
      <text x="344" y="148" fill="#aaa" font-size="9.5">Reopen this guide anytime via ? Guide or the system tray icon.</text>
    </svg>`,
    bullets: [
      'Press <b>{editHud}</b> to drag and resize any floating HUD widget; click outside or press <b>Esc</b> to lock.',
      'Customize <b>F5 / F6 / F7 / F8</b> chat hotkeys and all 4 Trade Whisper quick-reply buttons in Settings.',
    ],
    actionButton: { id: 'try-hud-edit', label: '✋ Try Moving & Resizing HUD Now!' },
  },
];

window.POE2_TUTORIAL_SLIDES = TUTORIAL_SLIDES;
