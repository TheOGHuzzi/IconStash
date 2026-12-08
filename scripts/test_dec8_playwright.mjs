import { chromium } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const DIST = path.join(process.cwd(), 'dist');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      let filePath = path.join(DIST, urlPath);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
        filePath = path.join(filePath, 'index.html');
      }
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

let passed = 0;
let failed = 0;
function assert(cond, msg) {
  if (cond) {
    passed++;
    console.log(`  [PASS] ${msg}`);
  } else {
    failed++;
    console.error(`  [FAIL] ${msg}`);
  }
}

async function auditContrastAndLayout(page, theme) {
  const report = await page.evaluate((currentTheme) => {
    function parseRgb(str) {
      const m = str.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/);
      if (!m) return null;
      return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
    }
    function relLum({ r, g, b }) {
      const [rs, gs, bs] = [r, g, b].map(v => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * rs + 0.7152 * gs + 0.0722 * bs;
    }
    function contrast(fg, bg) {
      const l1 = relLum(fg);
      const l2 = relLum(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    }
    function getEffectiveBg(el) {
      let cur = el;
      while (cur) {
        const bg = parseRgb(getComputedStyle(cur).backgroundColor);
        if (bg && bg.a > 0.85) return bg;
        cur = cur.parentElement;
      }
      return currentTheme === 'light' ? { r: 250, g: 250, b: 250, a: 1 } : { r: 10, g: 10, b: 10, a: 1 };
    }

    const selectors = [
      '.article-hero h1',
      '.article-hero .tag',
      '.article-meta',
      '.article-meta a',
      '.breadcrumb a',
      '.breadcrumb .current',
      '.article-main h2',
      '.article-main h3',
      '.article-main p',
      '.article-main li',
      '.article-main a',
      '.featured-summary p',
      '.featured-summary li',
      '.formula-title',
      '.formula-body',
      '.formula-desc',
      '.stats-readout-box .stat-label',
      '.stats-readout-box .stat-val',
      '.stats-readout-box .stat-val.highlight',
      '.control-row label',
      '.checkbox-pill',
      '.toc-nav a',
      '.sidebar-title',
      '.cta-sidebar-box .cta-title',
      '.cta-sidebar-box p',
      '.takeaway-box h3',
      '.warning-box .warning-title',
      '.warning-box p',
      '.footer-brand',
      '.footer-desc',
      '.footer-nav-title',
      '.site-footer a',
      'button.copy-btn',
      'button.secondary-btn',
      'a.header-cta',
      '.data-table th',
      '.data-table td',
      '.faq-question',
      '.faq-answer',
      'pre code'
    ];

    const contrastFailures = [];
    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        if (!el.textContent.trim()) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const fg = parseRgb(cs.color);
        const bg = getEffectiveBg(el);
        if (!fg || !bg) continue;
        const ratio = contrast(fg, bg);
        const fontSize = parseFloat(cs.fontSize) || 16;
        const fontWeight = parseInt(cs.fontWeight, 10) || 400;
        const isLarge = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
        const minRequired = isLarge ? 3.0 : 4.5;
        if (ratio < minRequired) {
          contrastFailures.push(`${sel} contrast ${ratio.toFixed(2)} < ${minRequired} (fg=${cs.color}, bg=rgb(${bg.r},${bg.g},${bg.b}))`);
          break;
        }
      }
    }

    const bodyStyle = getComputedStyle(document.body);
    const statItem = document.querySelector('.stats-readout-box .stat-item');
    const statItemCs = statItem ? getComputedStyle(statItem) : null;
    const copyBtn = document.querySelector('button.copy-btn');
    const copyBtnRect = copyBtn ? copyBtn.getBoundingClientRect() : null;
    const nestedSvg = document.querySelector('.nested-preview-svg');
    const nestedRect = nestedSvg ? nestedSvg.getBoundingClientRect() : null;
    const sidebarCard = document.querySelector('.article-sidebar .sidebar-card');
    const sidebarOverflow = sidebarCard ? getComputedStyle(sidebarCard).overflow : '';
    const heroImg = document.querySelector('img[src*="/assets/articles/"]');

    return {
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      bodyOverflowY: bodyStyle.overflowY,
      statItemMinHeight: statItemCs ? statItemCs.minHeight : '',
      statItemBg: statItemCs ? statItemCs.backgroundColor : '',
      copyBtnWidth: copyBtnRect ? copyBtnRect.width : 0,
      nestedSvgSize: nestedRect ? `${Math.round(nestedRect.width)}x${Math.round(nestedRect.height)}` : 'missing',
      heroImgState: heroImg ? `${heroImg.complete ? 'loaded' : 'incomplete'}:${heroImg.naturalWidth}x${heroImg.naturalHeight}` : 'missing',
      sidebarOverflow,
      contrastFailures
    };
  }, theme);

  assert(!report.overflowX, `[${theme}] Zero horizontal overflow (${report.scrollWidth} <= ${report.innerWidth})`);
  assert(report.bodyOverflowY === 'auto', `[${theme}] body overflow-y is auto (got ${report.bodyOverflowY})`);
  assert(report.statItemMinHeight === '0px', `[${theme}] .stat-item min-height override works (${report.statItemMinHeight})`);
  assert(report.copyBtnWidth > 0 && report.copyBtnWidth < 400, `[${theme}] button.copy-btn width not 100% (${Math.round(report.copyBtnWidth)}px)`);
  assert(report.sidebarOverflow === 'visible', `[${theme}] .sidebar-card overflow is visible (${report.sidebarOverflow})`);
  assert(report.nestedSvgSize !== 'missing' && !report.nestedSvgSize.startsWith('0x'), `[${theme}] .nested-preview-svg rendered (${report.nestedSvgSize})`);
  assert(report.heroImgState === 'loaded:1200x675', `[${theme}] Hero AI image loaded 1200x675 (${report.heroImgState})`);
  assert(report.contrastFailures.length === 0, `[${theme}] WCAG 2.2 AA contrast passed (${report.contrastFailures.join('; ') || 'all >= 4.5:1 / 3:1'})`);
}

const { server, baseUrl } = await startServer();
let browser;
for (const launchOpts of [
  { headless: true, channel: 'chrome', args: ['--no-sandbox'] },
  { headless: true, channel: 'msedge', args: ['--no-sandbox'] },
  { headless: true, args: ['--no-sandbox'] }
]) {
  try {
    browser = await chromium.launch(launchOpts);
    break;
  } catch (_) {}
}
if (!browser) throw new Error('No Chromium/Chrome/Edge browser executable available');

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const runtimeErrors = [];
  page.on('pageerror', err => runtimeErrors.push(err.message));
  page.on('console', msg => {
    if (msg.type() === 'error') {
      runtimeErrors.push(msg.text());
    }
  });
  page.on('response', res => {
    if (res.status() >= 400) {
      runtimeErrors.push(`HTTP ${res.status()} ${res.url()}`);
    }
  });

  // 1. Page 1 E2E
  console.log('\n--- Playwright E2E & WCAG Audit: Page 1 (Converter) ---');
  await page.goto(`${baseUrl}/articles/convert-svg-to-jpg-webp-and-avif-guide/`, { waitUntil: 'networkidle' });
  await auditContrastAndLayout(page, 'dark');
  await page.click('#theme-toggle');
  await page.waitForTimeout(250);
  await auditContrastAndLayout(page, 'light');
  await page.click('#theme-toggle');
  await page.waitForTimeout(250);

  await page.selectOption('#conv-matte-select', 'transparent');
  await page.selectOption('#conv-format-select', 'image/jpeg');
  await page.waitForTimeout(300);
  const jpgMatte = await page.textContent('#conv-stat-matte');
  assert(jpgMatte.includes('Auto #FFFFFF'), `Page 1 JPEG transparent auto-matte guard active (${jpgMatte})`);
  const [jpgDl] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#conv-download-btn')
  ]);
  const jpgPath = await jpgDl.path();
  const jpgHeader = fs.readFileSync(jpgPath).subarray(0, 2).toString('hex');
  assert(jpgDl.suggestedFilename().endsWith('.jpg') && jpgHeader === 'ffd8', `Page 1 downloaded valid JPEG binary (${jpgDl.suggestedFilename()}, header=${jpgHeader})`);

  await page.selectOption('#conv-format-select', 'image/webp');
  await page.waitForTimeout(350);
  const webpMatte = await page.textContent('#conv-stat-matte');
  const outBytes = await page.textContent('#conv-stat-out-bytes');
  assert(webpMatte.includes('Transparent'), `Page 1 WebP supports transparent alpha (${webpMatte})`);
  assert(outBytes && !outBytes.includes('NaN'), `Page 1 real Canvas toBlob output bytes computed (${outBytes})`);

  await page.selectOption('#conv-matte-select', 'custom');
  await page.fill('#conv-matte-hex', '#111827');
  await page.waitForTimeout(250);
  const customInk = await page.evaluate(() => document.querySelector('#conv-live-canvas .nested-preview-svg')?.style.color);
  assert(customInk === 'rgb(193, 221, 45)', `Page 1 custom dark hex matte switches currentColor ink to high-contrast lime (${customInk})`);

  await page.setInputFiles('#conv-file-input', {
    name: 'upload-no-xmlns.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg viewBox="0 0 32 32"><circle cx="16" cy="16" r="10" fill="#C1DD2D"/></svg>')
  });
  await page.waitForTimeout(350);
  const [webpDl] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#conv-download-btn')
  ]);
  const webpBuf = fs.readFileSync(await webpDl.path());
  assert(webpDl.suggestedFilename().endsWith('.webp') && webpBuf.subarray(0, 4).toString('ascii') === 'RIFF', `Page 1 file upload + WebP Blob download valid (${webpDl.suggestedFilename()}, ${webpBuf.length} B)`);

  await page.setViewportSize({ width: 390, height: 844 });
  const mob1 = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  assert(mob1, 'Page 1 mobile 390px zero horizontal overflow');
  await page.setViewportSize({ width: 1440, height: 900 });

  // 2. Page 2 E2E
  console.log('\n--- Playwright E2E & WCAG Audit: Page 2 (SVG Editor) ---');
  await page.goto(`${baseUrl}/articles/svg-editor-online-and-vector-workbench-guide/`, { waitUntil: 'networkidle' });
  await auditContrastAndLayout(page, 'dark');
  await page.click('#theme-toggle');
  await page.waitForTimeout(250);
  await auditContrastAndLayout(page, 'light');
  await page.click('#theme-toggle');
  await page.waitForTimeout(250);

  await page.selectOption('#ed-preset-select', 'multitone-badge');
  await page.click('#ed-currentcolor-btn');
  await page.click('#ed-rot-cw-btn');
  await page.click('#ed-add-circle-btn');
  const edits1 = await page.textContent('#ed-stat-edits');
  assert(parseInt(edits1, 10) >= 3, `Page 2 edits applied counter updated (${edits1})`);
  const xmlAfterAdd = await page.inputValue('#ed-code-input');
  assert(xmlAfterAdd.includes('currentColor') && xmlAfterAdd.includes('rotate(90'), 'Page 2 currentColor + rotate(90) reflected in XML');
  await page.click('#ed-undo-btn');
  const xmlAfterUndo = await page.inputValue('#ed-code-input');
  assert(xmlAfterUndo !== xmlAfterAdd, 'Page 2 Undo restored prior XML state');
  await page.click('#ed-redo-btn');
  const xmlAfterRedo = await page.inputValue('#ed-code-input');
  assert(xmlAfterRedo === xmlAfterAdd, 'Page 2 Redo re-applied XML state');

  // Regression checks: exact color token swap, +Rect non-square Y, Unwrap preserves transform, +Text JSX camelCase
  await page.setInputFiles('#ed-file-input', {
    name: 'nonsquare.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40" fill="#111827"><rect x="10" y="10" width="20" height="20" fill="#111"/></svg>')
  });
  await page.waitForTimeout(200);
  await page.selectOption('#ed-color-target', '#111');
  await page.fill('#ed-color-replace', '#C1DD2D');
  await page.click('#ed-apply-color-btn');
  const swappedXml = await page.inputValue('#ed-code-input');
  assert(swappedXml.includes('#111827') && !swappedXml.includes('#C1DD2D827'), 'Page 2 exact swatch swap preserves #111827 without prefix corruption');
  await page.click('#ed-add-rect-btn');
  await page.click('#ed-add-text-btn');
  await page.click('#ed-rot-cw-btn');
  await page.click('#ed-unwrap-btn');
  const afterUnwrapXml = await page.inputValue('#ed-code-input');
  assert(afterUnwrapXml.includes('y="13.0"') && afterUnwrapXml.includes('rotate(90'), 'Page 2 +Rect centered on non-square viewBox & Unwrap preserves transform <g>');
  const jsxCopied = await page.evaluate(() => {
    let out = '';
    navigator.clipboard.writeText = (t) => { out = t; return Promise.resolve(); };
    document.getElementById('ed-copy-jsx-btn').click();
    return out;
  });
  assert(jsxCopied.includes('fontFamily=') && jsxCopied.includes('fontSize=') && !jsxCopied.includes('font-family='), 'Page 2 React JSX export camelCases fontFamily/fontSize/fontWeight cleanly');
  const [svgEdDl] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#ed-download-btn')
  ]);
  assert(svgEdDl.suggestedFilename() === 'iconstash-edited.svg', `Page 2 .svg Blob download valid (${svgEdDl.suggestedFilename()})`);

  await page.setViewportSize({ width: 390, height: 844 });
  const mob2 = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  assert(mob2, 'Page 2 mobile 390px zero horizontal overflow');
  await page.setViewportSize({ width: 1440, height: 900 });

  // 3. Page 3 E2E
  console.log('\n--- Playwright E2E & WCAG Audit: Page 3 (Crop SVG) ---');
  await page.goto(`${baseUrl}/articles/crop-svg-and-resize-viewbox-online-guide/`, { waitUntil: 'networkidle' });
  await auditContrastAndLayout(page, 'dark');
  await page.click('#theme-toggle');
  await page.waitForTimeout(250);
  await auditContrastAndLayout(page, 'light');
  await page.click('#theme-toggle');
  await page.waitForTimeout(250);

  const removedPct = await page.textContent('#crop-stat-removed');
  assert(parseFloat(removedPct) > 70, `Page 3 real DOM getBBox() trimmed bloated artboard (${removedPct})`);
  await page.selectOption('#crop-preset-select', 'thick-stroke');
  const vbProtected = await page.textContent('#crop-stat-new-vb');
  await page.uncheck('#crop-stroke-protect-toggle');
  const vbUnprotected = await page.textContent('#crop-stat-new-vb');
  assert(vbProtected !== vbUnprotected, `Page 3 stroke-width/2 protection changes cropped viewBox (${vbProtected} vs ${vbUnprotected})`);
  await page.check('#crop-stroke-protect-toggle');
  await page.selectOption('#crop-preset-select', 'wide-wordmark');
  await page.check('#crop-square-fit-toggle');
  const arSq = await page.textContent('#crop-stat-ar');
  assert(arSq === '1.00 : 1', `Page 3 Square-Fit centering normalizes aspect ratio to 1.00 : 1 (${arSq})`);
  await page.uncheck('#crop-square-fit-toggle');

  // Regression check: root <svg stroke-width="6"> with no width attr
  await page.setInputFiles('#crop-file-input', {
    name: 'root-stroke.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" stroke-width="6"><circle cx="60" cy="60" r="20" fill="none" stroke="#C1DD2D"/></svg>')
  });
  await page.waitForTimeout(250);
  const rootStrokeVb = await page.textContent('#crop-stat-new-vb');
  assert(rootStrokeVb === '33 33 54 54', `Page 3 root <svg stroke-width="6"> protected cleanly (newVb=${rootStrokeVb})`);
  const [cropDl] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#crop-download-btn')
  ]);
  const croppedFileStr = fs.readFileSync(await cropDl.path(), 'utf8');
  assert(croppedFileStr.includes('stroke-width="6"') && croppedFileStr.includes('width="256"') && !croppedFileStr.includes('stroke-width="256"'), `Page 3 downloaded cropped .svg preserves stroke-width="6" and sets width="256"`);

  await page.setViewportSize({ width: 390, height: 844 });
  const mob3 = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  assert(mob3, 'Page 3 mobile 390px zero horizontal overflow');

  assert(runtimeErrors.length === 0, `Zero JS console/page errors across all 3 pages (${runtimeErrors.join('; ') || 'none'})`);
} finally {
  await browser.close();
  server.close();
}

console.log(`\n=== PLAYWRIGHT SUMMARY: ${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
