/**
 * Text that is hard to read, in both themes: every visible piece of text on the page against the color
 * really behind it (4.5:1, or 3:1 for large text). Disabled controls are exempt, as in WCAG 2.
 */
function measure() {
  const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const seen = new Map();
  const rgba = (color) => {
    if (seen.has(color)) return seen.get(color);
    paint.canvas.width = paint.canvas.height = 1;
    paint.clearRect(0, 0, 1, 1);
    paint.fillStyle = color;
    paint.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
    seen.set(color, [r, g, b, a / 255]);
    return seen.get(color);
  };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const light = ([r, g, b]) => [r, g, b].map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const behind = (el) => {
    const layers = [];
    for (let at = el; at; at = at.parentElement) {
      const color = rgba(getComputedStyle(at).backgroundColor);
      if (color[3] > 0) layers.push(color);
      if (color[3] >= 0.999) break;
    }
    return layers.reverse().reduce((under, layer) => over(layer, under), rgba(getComputedStyle(document.body).backgroundColor));
  };
  const bad = new Map();
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const text = walk.currentNode.textContent.trim();
    const el = walk.currentNode.parentElement;
    if (!text || !el || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || el.closest('script, style, option, :disabled, [aria-disabled="true"], .sr-only, [aria-hidden="true"]')) continue;
    const style = getComputedStyle(el);
    const back = behind(el);
    const [a, b] = [light(over(rgba(style.color), back)), light(back)];
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const size = parseFloat(style.fontSize);
    if (ratio < (size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700) ? 3 : 4.5)) {
      const key = `${style.color} on ${back.slice(0, 3).map(Math.round)}`;
      if (!bad.has(key)) bad.set(key, `${ratio.toFixed(1)}:1 "${text.slice(0, 40)}" (${key}; ${String(el.className).slice(0, 80)})`);
    }
  }
  return [...bad.values()];
}

async function hardToRead(page) {
  const was = await page.evaluate(() => document.documentElement.classList.contains('light'));
  // Buttons fade between colors; measure the end of the fade.
  const still = await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; }' });
  const found = [];
  try {
    for (const theme of ['dark', 'light']) {
      await page.evaluate((on) => document.documentElement.classList.toggle('light', on), theme === 'light');
      found.push(...(await page.evaluate(measure)).map((line) => `${theme}: ${line}`));
    }
  } finally {
    await page.evaluate((on) => document.documentElement.classList.toggle('light', on), was).catch(() => {});
    await still.evaluate((node) => node.remove()).catch(() => {});
  }
  return found;
}

module.exports = { hardToRead };
