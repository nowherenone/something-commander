import { cssColorToHex } from './css-color'

const hex2 = (n: number): string =>
  Math.min(255, Math.max(0, Math.round(n))).toString(16).padStart(2, '0')

/**
 * Hex for a *computed* color string. Chromium reports the result of
 * `color-mix()` as `color(srgb r g b / a)` with 0..1 channels, which the
 * plain rgb()/hex parser reads as black — handle it here, then fall back.
 */
export function computedColorToHex(value: string): string {
  const v = value.trim()
  const m = /^color\(\s*srgb\s+([\d.eE+-]+%?)\s+([\d.eE+-]+%?)\s+([\d.eE+-]+%?)/.exec(v)
  if (m) {
    const ch = (t: string): number =>
      t.endsWith('%') ? (parseFloat(t) / 100) * 255 : parseFloat(t) * 255
    const [r, g, b] = [ch(m[1]), ch(m[2]), ch(m[3])]
    if ([r, g, b].every(Number.isFinite)) return `#${hex2(r)}${hex2(g)}${hex2(b)}`
  }
  return cssColorToHex(v)
}

/**
 * The color a CSS variable actually paints with. Reading the custom property
 * gives its source text (e.g. `color-mix(in srgb, #0071e3 18%, #fff)`), not a
 * color — so let the browser resolve it on a probe element.
 */
export function resolveCssVarColor(variable: string, doc: Document = document): string {
  const probe = doc.createElement('span')
  probe.style.cssText = `position:absolute;visibility:hidden;pointer-events:none;background-color:var(${variable})`
  doc.documentElement.appendChild(probe)
  try {
    const computed = getComputedStyle(probe).backgroundColor
    if (computed && computed !== 'rgba(0, 0, 0, 0)' && computed !== 'transparent') {
      return computedColorToHex(computed)
    }
  } finally {
    probe.remove()
  }
  // Probe gave nothing usable (no layout engine): fall back to the raw value.
  return cssColorToHex(getComputedStyle(doc.documentElement).getPropertyValue(variable))
}
