// ------------------------------------------------------------
// Which of a screen's sections fit in the top bar, and which go into
// its "Mais" menu. Pure, so the rule can be tested without a browser.
//
// The sections keep their order. When some do not fit, room is kept
// for the "Mais" button, and the selected section is always among the
// visible ones: if it would fall into the menu, it takes the place of
// the last section that fits, so the bar never hides where you are.
// ------------------------------------------------------------

export function fitSections(a: {
  /** Each section's pill width, in order. */
  widths: number[];
  /** Width the track may use. */
  available: number;
  /** Width of the "Mais" button. */
  moreWidth: number;
  /** Space between pills. */
  gap: number;
  /** Index of the selected section; -1 when none. */
  activeIndex: number;
}): { visible: number[]; overflow: number[] } {
  const { widths, available, moreWidth, gap, activeIndex } = a
  const all = widths.map((_, i) => i)
  const total = widths.reduce((sum, w) => sum + w, 0) + gap * Math.max(0, widths.length - 1)
  if (total <= available) return { visible: all, overflow: [] }

  // Fill up to what is left beside the "Mais" button.
  const room = available - moreWidth - gap
  let count = 0
  let used = 0
  for (const w of widths) {
    const next = used + (count > 0 ? gap : 0) + w
    if (next > room) break
    used = next
    count++
  }

  let visible = all.slice(0, count)
  if (activeIndex >= count && activeIndex < widths.length) {
    // The selected one replaces sections from the end until it fits.
    while (visible.length > 0) {
      const width =
        visible.reduce((sum, i) => sum + widths[i]!, 0) +
        widths[activeIndex]! +
        gap * visible.length
      if (width <= room) break
      visible = visible.slice(0, -1)
    }
    visible = [...visible, activeIndex]
  }
  const shown = new Set(visible)
  return { visible, overflow: all.filter((i) => !shown.has(i)) }
}
