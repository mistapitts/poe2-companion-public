const fs = require('fs');
const path = require('path');
const { ensureDir, atomicWriteJson } = require('./config');

const POE_NINJA_POE2 = 'https://poe.ninja/poe2/api/economy/exchange/current/overview';
const USER_AGENT = 'poe2-companion/0.2.0 (local-squad-overlay)';
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes

const KEY_CURRENCIES = [
  'Mirror of Kalandra',
  'Divine Orb',
  "Perfect Jeweller's Orb",
  "Greater Jeweller's Orb",
  'Orb of Annulment',
  'Orb of Chance',
  'Chaos Orb',
  'Vaal Orb',
  'Orb of Alchemy',
  'Regal Orb',
  "Lesser Jeweller's Orb",
  "Artificer's Orb",
  "Gemcutter's Prism",
  "Glassblower's Bauble",
];

class CurrencyRatesClient {
  constructor(cacheDir) {
    this.cacheDir = path.resolve(cacheDir);
    ensureDir(this.cacheDir);
  }

  _cachePath(league) {
    const safe = String(league || 'Conquerors of Wraeclast').replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(this.cacheDir, `currency_${safe}.json`);
  }

  async getRates(league = 'Conquerors of Wraeclast') {
    const p = this._cachePath(league);
    if (fs.existsSync(p)) {
      try {
        const cached = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (Date.now() - (cached.savedAt || 0) < CACHE_TTL_MS) {
          return { ...cached.data, cached: true };
        }
      } catch {
        // ignore bad cache
      }
    }

    try {
      const url = `${POE_NINJA_POE2}?league=${encodeURIComponent(league)}&type=Currency`;
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();

      const itemMeta = new Map();
      for (const it of [...(json?.core?.items || []), ...(json?.items || [])]) {
        if (it?.id) itemMeta.set(it.id, it);
      }

      const byName = new Map();
      for (const line of json?.lines || []) {
        const meta = itemMeta.get(line.id);
        const name = meta?.name || line.id;
        const val = Number(line.primaryValue || 0);
        if (name && val > 0) {
          byName.set(name.toLowerCase(), {
            name,
            exaltedValue: val >= 10 ? Number(val.toFixed(1)) : Number(val.toFixed(2)),
            changePct: line?.sparkline?.totalChange ?? null,
            icon: meta?.image || null,
          });
        }
      }

      // Also include Divine from core.rates if missing from lines
      if (!byName.has('divine orb') && json?.core?.rates?.divine > 0) {
        const divInEx = Number((1 / json.core.rates.divine).toFixed(1));
        byName.set('divine orb', {
          name: 'Divine Orb',
          exaltedValue: divInEx,
          changePct: null,
          icon: itemMeta.get('divine')?.image || null,
        });
      }

      const divineInEx = byName.get('divine orb')?.exaltedValue
        || (json?.core?.rates?.divine > 0 ? Number((1 / json.core.rates.divine).toFixed(1)) : null);

      const prioritized = [];
      for (const target of KEY_CURRENCIES) {
        const hit = byName.get(target.toLowerCase());
        if (hit) prioritized.push(hit);
      }
      for (const item of byName.values()) {
        if (!prioritized.some((pItem) => pItem.name === item.name)) {
          prioritized.push(item);
        }
        if (prioritized.length >= 16) break;
      }

      const enriched = prioritized.map((item) => {
        if (divineInEx && divineInEx > 0 && item.exaltedValue >= divineInEx) {
          const rawDiv = item.exaltedValue / divineInEx;
          const divineValue = rawDiv >= 10 ? Number(rawDiv.toFixed(1)) : Number(rawDiv.toFixed(2));
          return { ...item, divineValue };
        }
        return item;
      });

      const payload = {
        league,
        source: 'poe.ninja (PoE2)',
        updatedAt: new Date().toISOString(),
        divineExaltedRate: divineInEx,
        rates: enriched,
      };
      if (enriched.length) {
        atomicWriteJson(p, { savedAt: Date.now(), data: payload });
      }
      return { ...payload, cached: false };
    } catch (err) {
      return {
        league,
        source: 'offline-fallback',
        updatedAt: new Date().toISOString(),
        error: `Live currency API unavailable (${err.message}). Refresh when online.`,
        rates: [],
      };
    }
  }
}

module.exports = { CurrencyRatesClient };
