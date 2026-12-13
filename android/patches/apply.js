#!/usr/bin/env node
/**
 * Apply the LATENT protocol patches to a NekoBoxForAndroid checkout.
 *
 * Usage:
 *   node apply.js /path/to/NekoBoxForAndroid [--check]
 *
 * --check = dry run: verify every `old` matches exactly once, write nothing.
 * Without --check: apply all replacements in order, with a .bak backup.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const root = process.argv[2];
const checkOnly = process.argv.includes('--check');
if (!root) {
  console.error('Usage: node apply.js /path/to/NekoBoxForAndroid [--check]');
  process.exit(1);
}

const spec = JSON.parse(fs.readFileSync(path.join(__dirname, 'patches.json'), 'utf8'));
let problems = 0;

for (const p of spec.patches) {
  const file = path.join(root, p.file);
  if (!fs.existsSync(file)) {
    console.log(`[MISSING] ${p.file}`);
    problems++;
    continue;
  }
  let text = fs.readFileSync(file, 'utf8');
  const original = text;
  for (let i = 0; i < p.edits.length; i++) {
    const { old: o, new: n } = p.edits[i];
    const count = text.split(o).length - 1;
    if (count !== 1) {
      console.log(`[MATCH x${count}] ${p.file} edit#${i + 1}: ${JSON.stringify(o.slice(0, 60))}`);
      problems++;
      continue;
    }
    text = text.replace(o, n);
  }
  if (!checkOnly && text !== original) {
    fs.writeFileSync(file + '.bak', original);
    fs.writeFileSync(file, text);
    console.log(`[APPLIED] ${p.file} (${p.edits.length} edits, backup .bak)`);
  } else if (checkOnly) {
    console.log(`[CHECKED] ${p.file}`);
  }
}

if (problems) {
  console.log(`\n${problems} problem(s). NekoBox version may differ — adjust patches.json ` +
    `old strings to match your checkout.`);
  process.exit(1);
}
console.log(checkOnly ? '\nAll patches match. Ready to apply.' : '\nAll patches applied.');
