// Shared pure AI shopping assistant & catalog recommendation engine for YIDA Computers.
// Works 100% offline/locally against the live Firestore catalog with ZERO invented
// products, prices, specs, or stock. Also used server-side by /api/ai/recommend to
// ground optional Gemini responses strictly in real available inventory.

export const USE_CASES = Object.freeze([
  { id: 'student', label: 'Student / College', keywords: ['student', 'college', 'school', 'study', 'online class', 'assignment', 'notes'], idealRam: 8, idealSsd: 512, needsGpu: false },
  { id: 'office', label: 'Office Work', keywords: ['office', 'excel', 'word', 'tally', 'accounting', 'work', 'email', 'zoom', 'meetings', 'typing', 'home use'], idealRam: 8, idealSsd: 512, needsGpu: false },
  { id: 'business', label: 'Business / Multitasking', keywords: ['business', 'corporate', 'executive', 'professional', 'multitask', 'presentation', 'travel', 'portable'], idealRam: 16, idealSsd: 512, needsGpu: false },
  { id: 'programming', label: 'Programming / Coding', keywords: ['programming', 'coding', 'developer', 'dev', 'software', 'python', 'java', 'web', 'docker', 'vscode', 'android studio', 'ai', 'ml', 'data science'], idealRam: 16, idealSsd: 512, needsGpu: false },
  { id: 'gaming', label: 'Gaming', keywords: ['gaming', 'game', 'games', 'fps', 'valorant', 'gta', 'rtx', 'gtx', 'esports', 'stream', 'streaming', '144hz', 'rgb'], idealRam: 16, idealSsd: 512, needsGpu: true },
  { id: 'video-editing', label: 'Video Editing', keywords: ['video', 'editing', 'premiere', 'resolve', 'davinci', 'after effects', '4k', 'render', 'rendering', 'youtube', 'film'], idealRam: 16, idealSsd: 512, needsGpu: true },
  { id: 'graphic-design', label: 'Graphic Design / CAD', keywords: ['graphic', 'design', 'photoshop', 'illustrator', 'figma', 'canva', 'autocad', 'blender', '3d', 'cad', 'creator', 'photo editing'], idealRam: 16, idealSsd: 512, needsGpu: true },
]);

export const BUDGET_PRESETS = Object.freeze([
  { id: 'under30', label: 'Under ₹30,000', min: 0, max: 30000 },
  { id: '30to50', label: '₹30,000 – ₹50,000', min: 30000, max: 50000 },
  { id: '50to75', label: '₹50,000 – ₹75,000', min: 50000, max: 75000 },
  { id: '75to100', label: '₹75,000 – ₹1,00,000', min: 75000, max: 100000 },
  { id: 'over100', label: 'Above ₹1,00,000', min: 100000, max: 0 },
]);

function combinedText(p) {
  if (!p || typeof p !== 'object') return '';
  const specsText = p.specs && typeof p.specs === 'object' ? Object.entries(p.specs).map(([k, v]) => `${k}: ${v}`).join(' ') : '';
  const hlText = Array.isArray(p.highlights) ? p.highlights.join(' ') : '';
  const tagText = Array.isArray(p.tags) ? p.tags.join(' ') : '';
  return [p.name, p.brand, p.category, hlText, specsText, tagText, p.desc].filter(Boolean).join(' ');
}

export function extractProcessorFamily(p) {
  const txt = combinedText(p);
  const specProc = p && p.specs && (p.specs.Processor || p.specs.CPU || p.specs.processor || p.specs.cpu);
  if (specProc && typeof specProc === 'string') {
    const clean = specProc.trim();
    if (/i9/i.test(clean)) return 'Intel Core i9';
    if (/i7/i.test(clean)) return 'Intel Core i7';
    if (/i5/i.test(clean)) return 'Intel Core i5';
    if (/i3/i.test(clean)) return 'Intel Core i3';
    if (/ryzen\s*9/i.test(clean)) return 'AMD Ryzen 9';
    if (/ryzen\s*7/i.test(clean)) return 'AMD Ryzen 7';
    if (/ryzen\s*5/i.test(clean)) return 'AMD Ryzen 5';
    if (/ryzen\s*3/i.test(clean)) return 'AMD Ryzen 3';
    if (/m[1-4]\b/i.test(clean)) return 'Apple Silicon';
    if (/celeron|pentium|athlon/i.test(clean)) return 'Entry Dual-Core';
    return clean.slice(0, 32);
  }
  if (/\bcore\s*i9\b|\bi9[- ]?\d{4,5}/i.test(txt)) return 'Intel Core i9';
  if (/\bcore\s*i7\b|\bi7[- ]?\d{4,5}/i.test(txt)) return 'Intel Core i7';
  if (/\bcore\s*i5\b|\bi5[- ]?\d{4,5}/i.test(txt)) return 'Intel Core i5';
  if (/\bcore\s*i3\b|\bi3[- ]?\d{4,5}/i.test(txt)) return 'Intel Core i3';
  if (/\bryzen\s*9\b/i.test(txt)) return 'AMD Ryzen 9';
  if (/\bryzen\s*7\b/i.test(txt)) return 'AMD Ryzen 7';
  if (/\bryzen\s*5\b/i.test(txt)) return 'AMD Ryzen 5';
  if (/\bryzen\s*3\b/i.test(txt)) return 'AMD Ryzen 3';
  if (/\bapple\s*m[1-4]\b|\bm[1-4]\s*(pro|max|chip)\b/i.test(txt)) return 'Apple Silicon';
  if (/\bceleron\b|\bpentium\b|\bathlon\b/i.test(txt)) return 'Entry Dual-Core';
  return '';
}

export function extractGpuSummary(p) {
  const specGpu = p && p.specs && (p.specs.Graphics || p.specs.GPU || p.specs.graphics || p.specs.gpu);
  if (specGpu && typeof specGpu === 'string' && specGpu.trim()) return specGpu.trim().slice(0, 60);
  const txt = combinedText(p);
  const m = txt.match(/\b(RTX\s*\d{4}(?:\s*Ti|\s*Super)?|GTX\s*\d{4}(?:\s*Ti)?|RX\s*\d{3,4}(?:\s*XT)?|Arc\s*A\d{3}|Iris\s*Xe|Radeon\s*(?:Vega|\d+M?)|Intel\s*UHD)\b/i);
  return m ? m[1].replace(/\s+/g, ' ').trim() : '';
}

export function hasDedicatedGpu(p) {
  const gpu = extractGpuSummary(p) + ' ' + combinedText(p);
  return /\b(RTX|GTX|RX\s*\d{3,4}|GeForce|Quadro|Dedicated|Discrete)\b/i.test(gpu);
}

export function explainSpecsSimple(p) {
  const proc = extractProcessorFamily(p) || (p.specs && (p.specs.Processor || p.specs.CPU)) || '';
  const ram = Number(p.ram) || 0;
  const ssd = Number(p.ssd) || 0;
  const gpu = extractGpuSummary(p);
  const out = [];

  if (proc) {
    let meaning = 'handles everyday apps smoothly';
    if (/i9|ryzen\s*9/i.test(proc)) meaning = 'flagship speed for heavy rendering, 4K editing & demanding games';
    else if (/i7|ryzen\s*7|apple\s*silicon/i.test(proc)) meaning = 'fast multi-core power for heavy multitasking, coding & editing';
    else if (/i5|ryzen\s*5/i.test(proc)) meaning = 'sweet-spot speed for office work, college, coding & light editing';
    else if (/i3|ryzen\s*3/i.test(proc)) meaning = 'reliable everyday speed for browsing, Office, classes & Tally';
    out.push({ part: 'Processor', value: proc, simple: meaning });
  }
  if (ram > 0) {
    let meaning = 'good for basic browsing and single-task office work';
    if (ram >= 32) meaning = 'massive memory for 4K editing, 3D renders, VMs & heavy dev work';
    else if (ram >= 16) meaning = 'smooth multitasking with many tabs, coding tools & modern games';
    else if (ram >= 8) meaning = 'comfortable for study, Office apps, Zoom & everyday browsing';
    out.push({ part: 'RAM', value: `${ram} GB`, simple: meaning });
  }
  if (gpu) {
    const ded = hasDedicatedGpu(p);
    out.push({
      part: 'Graphics (GPU)',
      value: gpu,
      simple: ded ? 'dedicated graphics card — great for gaming, video editing & 3D apps' : 'built-in graphics — great for movies, study, office & light photo editing',
    });
  }
  if (ssd > 0) {
    const label = ssd >= 1000 ? `${ssd / 1000} TB SSD` : `${ssd} GB SSD`;
    const meaning = ssd >= 1000
      ? 'fast boot times plus generous space for games, videos & large projects'
      : ssd >= 512
        ? 'fast boot times with plenty of space for apps, docs & photos'
        : 'fast boot times suited for everyday documents and cloud storage';
    out.push({ part: 'Storage', value: label, simple: meaning });
  }
  return out;
}

function parseAmountToken(raw) {
  const clean = String(raw || '').toLowerCase().replace(/[,₹\s]/g, '');
  if (!clean) return 0;
  const lk = clean.match(/^(\d+(?:\.\d+)?)\s*(l|lakh|lac)$/);
  if (lk) return Math.round(Number(lk[1]) * 100000);
  const km = clean.match(/^(\d+(?:\.\d+)?)\s*k$/);
  if (km) return Math.round(Number(km[1]) * 1000);
  const num = Number(clean);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : 0;
}

export function parseUserQuery(query = '', overrides = {}, knownBrands = []) {
  const q = String(query || '').toLowerCase();
  let useCase = overrides.useCase || '';
  if (!useCase) {
    for (const uc of USE_CASES) {
      if (uc.keywords.some((kw) => q.includes(kw))) { useCase = uc.id; break; }
    }
  }

  let budgetMin = Math.max(0, Math.round(Number(overrides.budgetMin) || 0));
  let budgetMax = Math.max(0, Math.round(Number(overrides.budgetMax) || 0));

  if (!budgetMin && !budgetMax) {
    const rangeMatch = q.match(/(?:between\s*)?₹?\s*([\d,.]+\s*(?:k|lakh|lac|l)?)\s*(?:to|-|–)\s*₹?\s*([\d,.]+\s*(?:k|lakh|lac|l)?)/i);
    if (rangeMatch) {
      const a = parseAmountToken(rangeMatch[1]);
      const b = parseAmountToken(rangeMatch[2]);
      if (a > 0 && b > 0) { budgetMin = Math.min(a, b); budgetMax = Math.max(a, b); }
    } else {
      const underMatch = q.match(/(?:under|below|max|within|upto|up to|budget(?: of| is)?)\s*₹?\s*([\d,.]+\s*(?:k|lakh|lac|l)?)/i);
      if (underMatch) {
        const amt = parseAmountToken(underMatch[1]);
        if (amt >= 500) budgetMax = amt;
      } else {
        const aboveMatch = q.match(/(?:above|over|min|minimum|at least)\s*₹?\s*([\d,.]+\s*(?:k|lakh|lac|l)?)/i);
        if (aboveMatch) {
          const amt = parseAmountToken(aboveMatch[1]);
          if (amt >= 500) budgetMin = amt;
        }
      }
    }
  }

  let category = overrides.category || '';
  if (!category) {
    if (/\blaptops?\b|\bnotebook\b/.test(q)) category = 'laptops';
    else if (/\bgaming pc\b|\bgaming rig\b|\bcustom pc\b/.test(q)) category = 'gaming';
    else if (/\bdesktops?\b|\ball[- ]in[- ]one\b|\baio\b/.test(q)) category = 'desktops';
    else if (/\brefurbished\b|\bsecond hand\b|\breconditioned\b/.test(q)) category = 'refurbished';
    else if (/\bprinters?\b/.test(q)) category = 'printers';
    else if (/\baccessories\b|\bkeyboard\b|\bmouse\b|\bheadset\b/.test(q)) category = 'accessories';
    else if (/\bcctv\b|\bcamera\b/.test(q)) category = 'cctv';
  }

  let brand = overrides.brand || '';
  if (!brand && Array.isArray(knownBrands)) {
    const found = knownBrands.find((b) => b && q.includes(String(b).toLowerCase()));
    if (found) brand = found;
  }

  let priority = overrides.priority || '';
  if (!priority) {
    if (/\bcheap|budget|value|affordable|low price|best price\b/.test(q)) priority = 'value';
    else if (/\bfast|powerful|high performance|heavy|pro|best performance\b/.test(q)) priority = 'performance';
    else if (/\blight|portable|slim|thin|battery|travel\b/.test(q)) priority = 'portable';
    else priority = 'balanced';
  }

  return { useCase, budgetMin, budgetMax, category, brand, priority, rawQuery: String(query || '').trim() };
}

function scoreProduct(p, prefs) {
  const txt = combinedText(p).toLowerCase();
  const ucObj = USE_CASES.find((u) => u.id === prefs.useCase) || null;
  const price = Number(p.price) || 0;
  const mrp = Number(p.mrp) || price;
  const ram = Number(p.ram) || 0;
  const ssd = Number(p.ssd) || 0;
  const dedGpu = hasDedicatedGpu(p);
  const discPct = mrp > price && mrp > 0 ? Math.round(((mrp - price) / mrp) * 100) : 0;
  let score = 10;
  const reasons = [];

  if (prefs.category && p.category === prefs.category) {
    score += 24;
    reasons.push(`Matches your ${prefs.category} preference`);
  }
  if (prefs.brand && String(p.brand || '').toLowerCase() === prefs.brand.toLowerCase()) {
    score += 20;
    reasons.push(`From your preferred brand (${p.brand})`);
  }

  // Budget fit (strict boost inside budget, gentle penalty slightly above)
  if (prefs.budgetMax > 0) {
    if (price <= prefs.budgetMax && price >= prefs.budgetMin) {
      score += 30;
      reasons.push(`Fits within your ₹${prefs.budgetMax.toLocaleString('en-IN')} budget`);
    } else if (price <= prefs.budgetMax * 1.12) {
      score += 6;
    } else {
      score -= 35;
    }
  } else if (prefs.budgetMin > 0 && price >= prefs.budgetMin) {
    score += 15;
  }

  // Use-case fit
  if (ucObj) {
    if (ucObj.needsGpu) {
      if (dedGpu || p.category === 'gaming') {
        score += 28;
        reasons.push(`Includes dedicated/gaming graphics suited for ${ucObj.label}`);
      } else {
        score -= 10;
      }
    } else if (ucObj.id === 'student' || ucObj.id === 'office') {
      if (p.category === 'laptops' || p.category === 'desktops' || p.category === 'refurbished') score += 12;
      if (price <= 55000) score += 8;
    } else if (ucObj.id === 'programming' || ucObj.id === 'business') {
      if (ram >= 16) score += 16;
      if (ssd >= 512) score += 10;
      if (p.category === 'laptops' || p.category === 'desktops') score += 10;
    }

    if (ram >= ucObj.idealRam) {
      score += 14;
      reasons.push(`${ram} GB RAM comfortably handles ${ucObj.label}`);
    } else if (ram > 0 && ram < ucObj.idealRam) {
      score -= 6;
    }

    if (ssd >= ucObj.idealSsd) {
      score += 10;
      reasons.push(`Fast ${ssd >= 1000 ? `${ssd / 1000} TB` : `${ssd} GB`} SSD storage`);
    }
    if (ucObj.keywords.some((kw) => txt.includes(kw))) score += 10;
  }

  // Priority fit
  if (prefs.priority === 'value') {
    score += Math.min(20, discPct * 0.6);
    if (discPct >= 15) reasons.push(`Strong value (${discPct}% off MRP)`);
  } else if (prefs.priority === 'performance') {
    score += Math.min(20, ram * 0.8 + (dedGpu ? 12 : 0) + (/i7|i9|ryzen\s*7|ryzen\s*9/i.test(extractProcessorFamily(p)) ? 12 : 0));
  } else if (prefs.priority === 'portable') {
    if (p.category === 'laptops') score += 14;
    if (/thin|light|slim|ultrabook|14"/i.test(txt)) { score += 10; reasons.push('Portable form factor for travel & carry'); }
  }

  // Keyword overlap from free-text query
  if (prefs.rawQuery) {
    const tokens = prefs.rawQuery.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
    for (const t of tokens) {
      if (txt.includes(t)) score += 3;
    }
  }

  // Live stock boost
  if (Number(p.stock) >= 3) score += 4;
  if (!reasons.length) {
    const proc = extractProcessorFamily(p);
    if (proc) reasons.push(`Powered by ${proc}`);
    if (Number(p.stock) > 0) reasons.push(`Currently in stock (${p.stock} available)`);
  }

  return { score, reasons: reasons.slice(0, 3) };
}

/**
 * Generates strictly grounded recommendations from the real catalog array.
 * NEVER invents products, prices, specs, or stock.
 */
export function recommendProducts(catalog = [], query = '', overrides = {}, limit = 3) {
  const list = Array.isArray(catalog) ? catalog : [];
  const available = list.filter((p) => p && p.id && p.active !== false && Number(p.stock) > 0);
  const knownBrands = [...new Set(available.map((p) => p.brand).filter(Boolean))];
  const prefs = parseUserQuery(query, overrides, knownBrands);

  if (available.length === 0) {
    return {
      engine: 'catalog',
      prefs,
      exactMatches: false,
      usedAlternatives: false,
      summary: 'There are currently no in-stock products available in the live catalog. Please contact Sales (9921949444) or check back soon.',
      followUpQuestions: ['Would you like to check our Service Desk or contact Sales on WhatsApp?'],
      recommendations: [],
      comparison: [],
    };
  }

  const scoredAll = available
    .map((p) => ({ product: p, ...scoreProduct(p, prefs) }))
    .sort((a, b) => b.score - a.score || (Number(a.product.price) || 0) - (Number(b.product.price) || 0));

  let filtered = scoredAll;
  let exactMatches = true;
  let usedAlternatives = false;

  if (prefs.category) {
    const catPool = filtered.filter((x) => x.product.category === prefs.category);
    if (catPool.length > 0) filtered = catPool;
    else { exactMatches = false; usedAlternatives = true; }
  }
  if (prefs.brand) {
    const brandPool = filtered.filter((x) => String(x.product.brand || '').toLowerCase() === prefs.brand.toLowerCase());
    if (brandPool.length > 0) filtered = brandPool;
    else { exactMatches = false; usedAlternatives = true; }
  }
  if (prefs.budgetMax > 0) {
    const budgetPool = filtered.filter((x) => (Number(x.product.price) || 0) <= prefs.budgetMax && (Number(x.product.price) || 0) >= prefs.budgetMin);
    if (budgetPool.length > 0) {
      filtered = budgetPool;
    } else {
      exactMatches = false;
      usedAlternatives = true;
      filtered = scoredAll.slice().sort((a, b) =>
        Math.abs((Number(a.product.price) || 0) - prefs.budgetMax) - Math.abs((Number(b.product.price) || 0) - prefs.budgetMax)
      );
    }
  } else if (prefs.budgetMin > 0) {
    const minPool = filtered.filter((x) => (Number(x.product.price) || 0) >= prefs.budgetMin);
    if (minPool.length > 0) filtered = minPool;
    else { exactMatches = false; usedAlternatives = true; }
  }

  const topN = Math.max(1, Math.min(5, Number(limit) || 3));
  const picks = filtered.slice(0, topN).map(({ product: p, score, reasons }) => ({
    id: p.id,
    sku: p.sku || '',
    name: p.name,
    brand: p.brand || '',
    category: p.category || '',
    price: Number(p.price) || 0,
    mrp: Number(p.mrp) || Number(p.price) || 0,
    stock: Math.floor(Number(p.stock) || 0),
    image: Array.isArray(p.images) && p.images[0] ? p.images[0] : 'favicon.svg',
    link: `#p=${encodeURIComponent(p.id)}`,
    score,
    reasons,
    specGuide: explainSpecsSimple(p),
    processor: extractProcessorFamily(p),
    ram: Number(p.ram) || 0,
    ssd: Number(p.ssd) || 0,
    gpu: extractGpuSummary(p),
  }));

  const comparison = picks.map((r) => ({
    id: r.id,
    name: r.name,
    price: r.price,
    stock: r.stock,
    brand: r.brand || '—',
    processor: r.processor || '—',
    ram: r.ram ? `${r.ram} GB` : '—',
    storage: r.ssd ? (r.ssd >= 1000 ? `${r.ssd / 1000} TB` : `${r.ssd} GB`) : '—',
    gpu: r.gpu || '—',
  }));

  const ucLabel = (USE_CASES.find((u) => u.id === prefs.useCase) || {}).label;
  let summary = '';
  if (usedAlternatives) {
    summary = `No exact in-stock match met every filter${prefs.budgetMax ? ` under ₹${prefs.budgetMax.toLocaleString('en-IN')}` : ''}${prefs.brand ? ` for ${prefs.brand}` : ''}. Here are the closest available in-stock alternatives from our live catalog:`;
  } else {
    summary = `Found ${picks.length} in-stock match${picks.length > 1 ? 'es' : ''} from the live Yida Computers catalog`;
    if (ucLabel) summary += ` for ${ucLabel}`;
    if (prefs.budgetMax) summary += ` within ₹${prefs.budgetMax.toLocaleString('en-IN')}`;
    if (prefs.brand) summary += ` from ${prefs.brand}`;
    summary += '. Click any card to view full specs, or confirm Add to Cart directly.';
  }

  const followUpQuestions = [];
  if (!prefs.useCase) followUpQuestions.push('What will you mainly use this computer for (Gaming, Office, Programming, Video Editing, Design, Business, or Student)?');
  if (!prefs.budgetMax && !prefs.budgetMin) followUpQuestions.push('What is your comfortable budget range?');
  if (!prefs.brand && knownBrands.length > 1) followUpQuestions.push(`Do you prefer a specific brand (available in stock: ${knownBrands.slice(0, 6).join(', ')})?`);

  return {
    engine: 'catalog',
    prefs,
    exactMatches,
    usedAlternatives,
    summary,
    followUpQuestions,
    recommendations: picks,
    comparison,
  };
}

if (typeof window !== 'undefined') {
  window.YidaAiAssistant = Object.freeze({
    USE_CASES,
    BUDGET_PRESETS,
    extractProcessorFamily,
    extractGpuSummary,
    hasDedicatedGpu,
    explainSpecsSimple,
    parseUserQuery,
    recommendProducts,
  });
}
