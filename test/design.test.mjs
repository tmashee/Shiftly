// Design-spec enforcement (DESIGN.md): one spacing scale, Apple type sizes,
// radius scale, 44px targets, contrast-safe filled accent.
// Run: node test/design.test.mjs
import fs from "node:fs";
const css = fs.readFileSync(new URL("../styles.css", import.meta.url), "utf8");
let passed = 0, failed = 0;
function ok(cond, label) {
  if (cond) { passed++; console.log("PASS", label); }
  else { failed++; console.log("FAIL", label); }
}

const SPACING = new Set([0, 2, 4, 6, 8, 10, 12, 16, 20, 24, 32, 40, 48, 64, 80]);
const FONT = new Set([11, 12, 13, 14, 15, 16, 17, 20, 22, 24, 28, 32, 34]);
const RADIUS = new Set([0, 4, 8, 10, 12, 16, 20, 24, 999]);

function declarations(propPattern) {
  const out = [];
  for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const decl of rule[2].matchAll(/([a-z-]+)\s*:\s*([^;{}]+)/g)) {
      if (propPattern.test(decl[1])) out.push({ selector: rule[1].trim(), prop: decl[1], value: decl[2] });
    }
  }
  return out;
}
function pxValues(value) {
  // ignore calc(...) segments (safe-area clearances) and clamp() bounds are checked separately
  const plain = value.replace(/calc\([^)]*\)/g, "");
  return [...plain.matchAll(/(-?\d+(?:\.\d+)?)px/g)].map(m => parseFloat(m[1]));
}

const spacingBad = declarations(/^(margin|padding|gap|row-gap|column-gap)(-|$)/)
  .flatMap(d => pxValues(d.value).filter(v => !SPACING.has(Math.abs(v)) && !(Math.abs(v) > 80 && Math.abs(v) % 8 === 0))
    .map(v => `${d.selector} ${d.prop}:${v}px`));
ok(spacingBad.length === 0, "spacing: every margin/padding/gap on the single scale" + (spacingBad.length ? " — " + spacingBad.join("; ") : ""));

const fontBad = declarations(/^font-size$/)
  .filter(d => !/badge|fab|brand-tile/.test(d.selector)) // symbol glyphs, DESIGN.md §2
  .flatMap(d => pxValues(d.value).filter(v => !FONT.has(v)).map(v => `${d.selector} ${v}px`));
ok(fontBad.length === 0, "type: only spec sizes, nothing readable below 11px" + (fontBad.length ? " — " + fontBad.join("; ") : ""));

const radiusBad = declarations(/^border-radius$/)
  .flatMap(d => pxValues(d.value).filter(v => !RADIUS.has(v)).map(v => `${d.selector} ${v}px`));
ok(radiusBad.length === 0, "radius: only spec values" + (radiusBad.length ? " — " + radiusBad.join("; ") : ""));

ok(!/background:var\(--accent\);color:#fff/.test(css), "contrast: white text never on --accent (3.16:1), filled accent is --accent-2");
ok(css.includes("--faint:#9c9ca3"), "contrast: faint text passes 4.5:1 on bg/surface/surface-2");
ok(css.includes("--content-max:600px"), "layout: 600px content cap token");
ok(css.includes("prefers-reduced-motion"), "accessibility: reduced motion honoured");
ok(css.includes(":focus-visible"), "accessibility: visible keyboard focus");
ok(fs.existsSync(new URL("../DESIGN.md", import.meta.url)), "spec: DESIGN.md present in repo");

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
