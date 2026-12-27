import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  USE_CASES,
  BUDGET_PRESETS,
  extractProcessorFamily,
  extractGpuSummary,
  explainSpecsSimple,
  parseUserQuery,
  recommendProducts,
} from '../js/ai-assistant-engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const SAMPLE_CATALOG = [
  {
    id: 'lap-student',
    name: 'HP 15s Core i3 Laptop',
    brand: 'HP',
    category: 'laptops',
    price: 36990,
    mrp: 45990,
    stock: 4,
    active: true,
    ram: 8,
    ssd: 512,
    specs: { Processor: 'Intel Core i3-1215U', Graphics: 'Intel UHD', RAM: '8 GB', Storage: '512 GB SSD' },
  },
  {
    id: 'lap-coding',
    name: 'Lenovo ThinkPad Ryzen 5 Laptop',
    brand: 'Lenovo',
    category: 'laptops',
    price: 58990,
    mrp: 72990,
    stock: 3,
    active: true,
    ram: 16,
    ssd: 512,
    specs: { Processor: 'AMD Ryzen 5 7530U', Graphics: 'Radeon Graphics', RAM: '16 GB', Storage: '512 GB SSD' },
  },
  {
    id: 'lap-gaming',
    name: 'ASUS TUF Gaming F15 RTX 4060',
    brand: 'ASUS',
    category: 'gaming',
    price: 89990,
    mrp: 109990,
    stock: 2,
    active: true,
    ram: 16,
    ssd: 1000,
    specs: { Processor: 'Intel Core i7-13620H', Graphics: 'NVIDIA RTX 4060 8GB', RAM: '16 GB', Storage: '1 TB SSD' },
  },
  {
    id: 'lap-oos',
    name: 'Dell Inspiron Out Of Stock RTX 3050',
    brand: 'Dell',
    category: 'gaming',
    price: 62990,
    mrp: 74990,
    stock: 0,
    active: true,
    ram: 16,
    ssd: 512,
    specs: { Processor: 'Intel Core i5-13420H', Graphics: 'RTX 3050', RAM: '16 GB', Storage: '512 GB SSD' },
  },
  {
    id: 'lap-archived',
    name: 'Acer Archived Laptop',
    brand: 'Acer',
    category: 'laptops',
    price: 42000,
    mrp: 50000,
    stock: 10,
    active: false,
    ram: 16,
    ssd: 512,
    specs: { Processor: 'Intel Core i5-1235U' },
  },
];

test('AI assistant exposes use cases, budget presets, processor & GPU extraction, and plain-English spec explanations', () => {
  assert.ok(USE_CASES.length >= 6);
  assert.ok(BUDGET_PRESETS.length >= 4);
  assert.equal(extractProcessorFamily(SAMPLE_CATALOG[0]), 'Intel Core i3');
  assert.equal(extractProcessorFamily(SAMPLE_CATALOG[1]), 'AMD Ryzen 5');
  assert.equal(extractProcessorFamily(SAMPLE_CATALOG[2]), 'Intel Core i7');
  assert.match(extractGpuSummary(SAMPLE_CATALOG[2]), /RTX 4060/i);

  const explanations = explainSpecsSimple(SAMPLE_CATALOG[2]);
  assert.ok(explanations.some((e) => e.part === 'Processor'));
  assert.ok(explanations.some((e) => e.part === 'RAM'));
  assert.ok(explanations.some((e) => e.part === 'Graphics (GPU)'));
  assert.ok(explanations.some((e) => e.part === 'Storage'));
});

test('parseUserQuery extracts use case, budget, brand, and category requirements', () => {
  const knownBrands = [...new Set(SAMPLE_CATALOG.map((p) => p.brand))];
  const parsed = parseUserQuery('Best Lenovo laptop for coding under ₹60,000 with 16GB RAM', {}, knownBrands);
  assert.equal(parsed.useCase, 'programming');
  assert.equal(parsed.budgetMax, 60000);
  assert.equal(parsed.brand, 'Lenovo');
  assert.equal(parsed.category, 'laptops');
});

test('recommendProducts strictly grounds results in active in-stock catalog and never invents products', () => {
  const res = recommendProducts(SAMPLE_CATALOG, 'Best coding laptop under ₹60,000 with 16GB RAM', {}, 3);
  assert.ok(res.recommendations.length >= 1);
  assert.equal(res.recommendations[0].id, 'lap-coding');
  assert.equal(res.exactMatches, true);

  for (const r of res.recommendations) {
    const real = SAMPLE_CATALOG.find((p) => p.id === r.id);
    assert.ok(real, 'Every recommended ID must exist in live catalog');
    assert.ok(real.active !== false, 'Archived products must never be recommended');
    assert.ok(real.stock > 0, 'Out-of-stock products must never be recommended');
  }
});

test('recommendProducts offers in-stock alternatives when strict budget yields no exact matches', () => {
  const res = recommendProducts(SAMPLE_CATALOG, 'RTX gaming laptop under ₹30,000', {}, 3);
  assert.equal(res.exactMatches, false);
  assert.equal(res.usedAlternatives, true);
  assert.ok(res.recommendations.length >= 1);
  assert.ok(res.recommendations.every((r) => {
    const p = SAMPLE_CATALOG.find((x) => x.id === r.id);
    return p && p.active !== false && p.stock > 0;
  }));
  assert.match(res.summary, /no exact|closest|alternative/i);
});

test('server API route and repo are ERPNext-free and keep Gemini key strictly server-side', async () => {
  const [serverJs, fsRules] = await Promise.all([
    fs.readFile(path.join(ROOT, 'server.js'), 'utf8'),
    fs.readFile(path.join(ROOT, 'firestore.rules'), 'utf8'),
  ]);
  assert.ok(serverJs.includes("app.post('/api/ai/recommend'"));
  assert.ok(serverJs.includes('gemini-helium'));
  assert.ok(serverJs.includes('store: false'));
  assert.ok(serverJs.includes("'aistudio-build'"));
  assert.ok(!fsRules.includes('erpnextEnabled'));

  await assert.rejects(fs.access(path.join(ROOT, 'js', 'erpnext-adapter.js')));
});
