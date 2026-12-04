import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { chromium, type Browser, type Page } from 'playwright';
import { createServer } from 'vite';

import { createFakeBase } from './fake-base.ts';

/**
 * Generates Session Weaver's 5 keynote-style 16:10 (2560 × 1600) plugin gallery slides in `plugin/assets/`,
 * inspired by Follow-up's gallery cards while using Session Weaver's own midnight-indigo + periwinkle/violet
 * + mint-node palette and fresh real UI captures from `plugin/preview`.
 *
 * Run from `plugin/`:
 *   node preview/make-slides.ts
 */

const ASSETS_DIR = resolve(import.meta.dirname, '..', 'assets');
const CLOCK = new Date('2026-12-01T09:30:00');
const ICON_DATA_URI = 'data:image/png;base64,' + readFileSync(join(ASSETS_DIR, 'icon.png')).toString('base64');

async function settle(page: Page): Promise<void> {
  for (let last = '', seen = '', tries = 0; tries < 25; tries += 1) {
    seen = await page.evaluate(() => `${document.body.innerText.includes('Loading…')} ${document.body.innerText.length} ${document.documentElement.scrollHeight}`);
    if (seen === last && !seen.startsWith('true') && !seen.startsWith('false 0 ')) return;
    last = seen;
    await page.waitForTimeout(180);
  }
}

async function captureSurface(
  browser: Browser,
  address: string,
  opts: { screen: string; width: number; height: number; params?: Record<string, string>; clicks?: Array<string | { text: string; exact?: boolean }> },
): Promise<string> {
  const page = await browser.newPage({ viewport: { width: opts.width, height: opts.height }, deviceScaleFactor: 2 });
  page.on('pageerror', err => console.error(`[pageerror ${opts.screen}]`, err.message));
  page.on('console', msg => { if (msg.type() === 'error') console.error(`[console ${opts.screen}]`, msg.text()); });
  try {
    await page.clock.setFixedTime(CLOCK);
    const search = new URLSearchParams({
      screen: opts.screen,
      theme: 'dark',
      layout: 'desktop',
      bare: '1',
      ...Object.fromEntries(Object.entries(opts.params ?? {}).map(([k, v]) => ['p.' + k, v])),
    });
    await page.goto(`${address}?${search.toString()}`);
    await settle(page);
    for (const target of opts.clicks ?? []) {
      const text = typeof target === 'string' ? target : target.text;
      const exact = typeof target === 'string' ? true : (target.exact ?? true);
      await page.getByText(text, { exact }).first().click();
      await settle(page);
    }
    const buf = await page.screenshot({ type: 'png' });
    return 'data:image/png;base64,' + buf.toString('base64');
  } finally {
    await page.close();
  }
}

function slideShell(opts: {
  leadWhite: string;
  leadAccent: string;
  subtitle: string;
  bodyHtml: string;
  flushBottom?: boolean;
}): string {
  const { leadWhite, leadAccent, subtitle, bodyHtml, flushBottom = true } = opts;
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1280px;
    height: 800px;
    overflow: hidden;
    background: #080a13;
    color: #f3f5fc;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "Segoe UI", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .canvas {
    position: relative;
    width: 1280px;
    height: 800px;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 36px 56px ${flushBottom ? '0' : '42px'};
    background:
      radial-gradient(64% 46% at 50% 6%, rgba(128, 162, 255, 0.22) 0%, rgba(164, 132, 255, 0.11) 42%, rgba(8, 10, 19, 0) 76%),
      radial-gradient(38% 30% at 50% 2%, rgba(96, 224, 184, 0.10) 0%, rgba(8, 10, 19, 0) 70%),
      linear-gradient(180deg, #0b0e1b 0%, #070911 100%);
  }
  .grid {
    position: absolute;
    inset: 0;
    background-image:
      linear-gradient(to right, rgba(160, 178, 255, 0.036) 1px, transparent 1px),
      linear-gradient(to bottom, rgba(160, 178, 255, 0.036) 1px, transparent 1px);
    background-size: 40px 40px;
    mask-image: radial-gradient(85% 75% at 50% 35%, rgba(0,0,0,1) 0%, rgba(0,0,0,0.35) 68%, rgba(0,0,0,0) 100%);
    pointer-events: none;
  }
  .header {
    position: relative;
    z-index: 2;
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 12px;
    margin-bottom: 26px;
  }
  .brand {
    display: inline-flex;
    align-items: center;
    gap: 10px;
  }
  .brand-icon {
    width: 30px;
    height: 30px;
    border-radius: 7.5px;
    border: 1px solid rgba(255,255,255,0.14);
    box-shadow: 0 4px 16px rgba(0,0,0,0.55);
  }
  .brand-name {
    font-size: 16.5px;
    font-weight: 600;
    letter-spacing: -0.015em;
    color: #eceff8;
  }
  h1 {
    font-size: 62px;
    line-height: 1.04;
    font-weight: 700;
    letter-spacing: -0.038em;
    color: #f6f7fb;
    white-space: nowrap;
  }
  h1 .accent {
    background: linear-gradient(96deg, #8db3ff 0%, #b799ff 58%, #7be6c4 100%);
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
  }
  .subtitle {
    font-family: "SF Mono", ui-monospace, Menlo, Monaco, Consolas, monospace;
    font-size: 15px;
    line-height: 1.45;
    color: #9ba3bc;
    letter-spacing: -0.005em;
    max-width: 960px;
  }
  .stage {
    position: relative;
    z-index: 2;
    width: 100%;
    flex: 1;
    min-height: 0;
    display: flex;
    justify-content: center;
    align-items: ${flushBottom ? 'flex-end' : 'center'};
  }
  .frame {
    width: 100%;
    max-width: 1120px;
    ${flushBottom ? 'height: 100%; border-radius: 16px 16px 0 0; border-bottom: none;' : 'border-radius: 16px;'}
    overflow: hidden;
    background: #131316;
    border: 1px solid rgba(152, 174, 255, 0.24);
    box-shadow:
      0 28px 90px rgba(0, 0, 0, 0.78),
      0 0 48px rgba(124, 156, 255, 0.14),
      0 1px 0 rgba(255, 255, 255, 0.08) inset;
  }
  .frame img.shot {
    display: block;
    width: 100%;
    height: auto;
  }
</style>
</head>
<body>
  <div class="canvas">
    <div class="grid"></div>
    <div class="header">
      <div class="brand">
        <img class="brand-icon" src="${ICON_DATA_URI}" alt="Session Weaver" />
        <span class="brand-name">Session Weaver</span>
      </div>
      <h1>${leadWhite} <span class="accent">${leadAccent}</span></h1>
      <p class="subtitle">${subtitle}</p>
    </div>
    <div class="stage">
      ${bodyHtml}
    </div>
  </div>
</body>
</html>`;
}

async function renderSlide(browser: Browser, html: string, outPath: string): Promise<void> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  try {
    await page.setContent(html, { waitUntil: 'load' });
    await page.waitForTimeout(120);
    await page.screenshot({ path: outPath, type: 'png' });
    console.log('wrote', outPath);
  } finally {
    await page.close();
  }
}

async function main(): Promise<void> {
  const server = await createServer({ configFile: join(import.meta.dirname, 'vite.config.ts'), logLevel: 'warn' });
  await server.listen();
  const address = server.resolvedUrls!.local[0];
  const fake = createFakeBase(CLOCK);
  const homeRes = await fake.invoke('base.home', { language: 'en' }) as { value: { lines: Array<{ project_id: string; title: string }> } };
  const tidewater = homeRes.value.lines.find(l => l.title === 'Tidewater offline sync') ?? homeRes.value.lines[0]!;
  const sessionsRes = await fake.invoke('base.sessions', { project: tidewater.project_id }) as { value: Array<{ title: string; agent: { agentId: string } | null }> };
  const replayAgentId = sessionsRes.value.find(s => s.title === 'Relay replay ordering')?.agent?.agentId
    ?? sessionsRes.value.find(s => s.agent)?.agent?.agentId
    ?? 'agent-new';

  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    // 1. Capture live preview surfaces at exact target widths
    const sessionMapShot = await captureSurface(browser, address, {
      screen: 'preview-agent',
      width: 1120,
      height: 580,
      params: { agent: replayAgentId },
      clicks: ['Map'],
    });

    const homeShot = await captureSurface(browser, address, {
      screen: 'base-home',
      width: 1280,
      height: 690,
    });

    const projectShot = await captureSurface(browser, address, {
      screen: 'base-project',
      width: 1120,
      height: 640,
      params: { id: tidewater.project_id },
    });

    const reviewShot = await captureSurface(browser, address, {
      screen: 'base-review',
      width: 780,
      height: 700,
      clicks: [{ text: 'Start review ·', exact: false }],
    });

    // Slide 1: Live Session Map
    await renderSlide(
      browser,
      slideShell({
        leadWhite: 'Every session,',
        leadAccent: 'mapped live.',
        subtitle: 'Auto-following chapters, turn headers, and one-click jump anchors beside every chat.',
        bodyHtml: `<div class="frame"><img class="shot" src="${sessionMapShot}" /></div>`,
      }),
      join(ASSETS_DIR, 'session-map.png'),
    );

    // Slide 2: Home Dashboard & Multi-Host Filtering
    await renderSlide(
      browser,
      slideShell({
        leadWhite: 'Every host,',
        leadAccent: 'one project board.',
        subtitle: 'Focus & Later across all your machines — filtered by Areas, Hosts, and Templates.',
        bodyHtml: `<div class="frame"><img class="shot" src="${homeShot}" /></div>`,
      }),
      join(ASSETS_DIR, 'home-areas.png'),
    );

    // Slide 3: Modular Project Pages
    await renderSlide(
      browser,
      slideShell({
        leadWhite: 'Modular boards',
        leadAccent: 'with receipts.',
        subtitle: 'Six project templates with clickable source citations, field locks, and one-click undo.',
        bodyHtml: `<div class="frame"><img class="shot" src="${projectShot}" /></div>`,
      }),
      join(ASSETS_DIR, 'project-page.png'),
    );

    // Slide 4: Weekly Review & Ask Steward (split live Review + cited Steward Q&A)
    await renderSlide(
      browser,
      slideShell({
        leadWhite: 'Review & ask',
        leadAccent: 'across projects.',
        subtitle: 'Audit every AI edit weekly — or ask Steward with clickable source citations.',
        bodyHtml: `
          <div style="width:100%; max-width:1140px; height:100%; display:grid; grid-template-columns: 1.24fr 0.92fr; gap: 18px; align-items: stretch;">
            <div class="frame" style="max-width:none; height:100%;">
              <img class="shot" src="${reviewShot}" />
            </div>
            <div class="frame" style="max-width:none; height:100%; padding: 22px 24px; display:flex; flex-direction:column; gap:16px; background:#14151a;">
              <div style="display:flex; align-items:center; justify-content:space-between; border-bottom:1px solid #2b2d36; padding-bottom:13px;">
                <div style="display:flex; align-items:center; gap:9px;">
                  <div style="width:24px; height:24px; border-radius:6px; background:rgba(138,164,255,0.16); border:1px solid rgba(138,164,255,0.35); display:flex; align-items:center; justify-content:center; color:#8aa4ff; font-size:13px; font-weight:700;">✦</div>
                  <span style="font-size:15px; font-weight:600; color:#f0f2f8;">Ask Steward</span>
                </div>
                <span style="font-size:11.5px; color:#6ee7b7; background:rgba(79,196,141,0.12); border:1px solid rgba(79,196,141,0.32); padding:3px 9px; border-radius:999px;">Cited · Confirm before action</span>
              </div>

              <div style="background:#1c1d24; border:1px solid #2f313c; border-radius:10px; padding:13px 15px; display:flex; flex-direction:column; gap:5px;">
                <span style="font-size:11.5px; color:#8f94a6; font-weight:500;">You</span>
                <span style="font-size:14.5px; color:#f2f3f7; font-weight:500;">What’s blocking Tidewater offline sync right now?</span>
              </div>

              <div style="display:flex; flex-direction:column; gap:11px; font-size:14px; line-height:1.58; color:#d9dce6;">
                <p>Two active blockers need attention before rollout:</p>
                <div style="display:flex; flex-direction:column; gap:9px; padding-left:2px;">
                  <div style="display:flex; gap:8px; align-items:flex-start;">
                    <span style="width:7px; height:7px; border-radius:4px; background:#e2b04a; margin-top:8px; flex-shrink:0;"></span>
                    <div><strong style="color:#f3f5fc;">Catch-up spike</strong> is waiting for tool permission on <span style="font-family:ui-monospace,Menlo,monospace; font-size:12px; color:#9db8ff; background:rgba(138,164,255,0.13); border:1px solid rgba(138,164,255,0.3); padding:1px 6px; border-radius:5px;">mac-mini</span> <span style="font-family:ui-monospace,Menlo,monospace; font-size:11.5px; color:#b799ff; background:rgba(183,153,255,0.12); border:1px solid rgba(183,153,255,0.28); padding:1px 6px; border-radius:5px;">s:3c6e#14</span></div>
                  </div>
                  <div style="display:flex; gap:8px; align-items:flex-start;">
                    <span style="width:7px; height:7px; border-radius:4px; background:#f0736a; margin-top:8px; flex-shrink:0;"></span>
                    <div><strong style="color:#f3f5fc;">Relay replay ordering</strong> passes 3/5 cases; the reconnect-storm case still fails in <span style="font-family:ui-monospace,Menlo,monospace; font-size:11.5px; color:#b799ff; background:rgba(183,153,255,0.12); border:1px solid rgba(183,153,255,0.28); padding:1px 6px; border-radius:5px;">s:9e37#59</span></div>
                  </div>
                </div>
                <div style="margin-top:4px; background:#181a22; border:1px solid rgba(138,164,255,0.28); border-radius:10px; padding:11px 13px; display:flex; align-items:center; justify-content:space-between; gap:10px;">
                  <div style="display:flex; flex-direction:column; gap:2px;">
                    <span style="font-size:12.5px; font-weight:600; color:#eef0f8;">Queue follow-up message to Relay replay ordering?</span>
                    <span style="font-size:11.5px; color:#8f94a6;">Explicit confirmation required before messaging any agent</span>
                  </div>
                  <span style="font-size:12px; font-weight:600; color:#0d1230; background:#8aa4ff; padding:6px 12px; border-radius:7px; white-space:nowrap;">Approve</span>
                </div>
              </div>
            </div>
          </div>
        `,
      }),
      join(ASSETS_DIR, 'weekly-review.png'),
    );

    // Slide 5: Multi-Host Architecture & Zero-Key Paseo Models
    await renderSlide(
      browser,
      slideShell({
        leadWhite: 'One primary host,',
        leadAccent: 'every machine.',
        subtitle: 'Zero-key Paseo models (Claude, Codex, OpenCode, Antigravity) & one-click sw-pair:// sync.',
        flushBottom: false,
        bodyHtml: `
          <div style="width:100%; max-width:1120px; display:grid; grid-template-columns: 1fr 1fr; gap: 20px; align-items: stretch;">
            <div class="frame" style="max-width:none; padding: 24px 26px; display:flex; flex-direction:column; gap:16px; background:#14151a;">
              <div style="display:flex; align-items:center; justify-content:space-between;">
                <span style="font-size:13px; font-weight:600; letter-spacing:0.04em; text-transform:uppercase; color:#9ba3bc;">Operating Mode &amp; Pairing</span>
                <span style="font-size:11.5px; font-weight:600; color:#6ee7b7; background:rgba(79,196,141,0.12); border:1px solid rgba(79,196,141,0.34); padding:3px 10px; border-radius:999px;">● Pairing ready</span>
              </div>

              <div style="background:#1a1c24; border:1.5px solid #8aa4ff; border-radius:12px; padding:15px 16px; display:flex; flex-direction:column; gap:7px;">
                <div style="display:flex; align-items:center; justify-content:space-between;">
                  <span style="font-size:15px; font-weight:600; color:#f4f6fc;">Host Mode (Primary)</span>
                  <span style="font-size:11.5px; color:#6ee7b7; background:#121318; border:1px solid rgba(79,196,141,0.45); padding:2px 8px; border-radius:999px;">Active · mac-mini</span>
                </div>
                <span style="font-size:12.5px; line-height:1.5; color:#9da2b3;">Runs the single SQLite database, session collectors, analysis models, and unified dashboard across all hosts.</span>
                <div style="margin-top:4px; display:flex; align-items:center; justify-content:space-between; background:#111218; border:1px solid #2d303d; border-radius:8px; padding:8px 11px;">
                  <span style="font-family:ui-monospace,Menlo,monospace; font-size:12px; color:#9db8ff;">sw-pair://eyJ1cmwiOiJodHRwOi8vMTAw…</span>
                  <span style="font-size:11.5px; font-weight:600; color:#f0f2f8; background:#252836; border:1px solid #383d52; padding:3px 9px; border-radius:6px;">Copy code</span>
                </div>
              </div>

              <div style="background:#17181f; border:1px solid #2d303a; border-radius:12px; padding:15px 16px; display:flex; flex-direction:column; gap:6px;">
                <div style="display:flex; align-items:center; justify-content:space-between;">
                  <span style="font-size:15px; font-weight:600; color:#e9ecf5;">Client Mode (Companion)</span>
                  <span style="font-size:11.5px; color:#9db8ff; background:rgba(138,164,255,0.12); border:1px solid rgba(138,164,255,0.3); padding:2px 8px; border-radius:999px;">laptop · gpu-box</span>
                </div>
                <span style="font-size:12.5px; line-height:1.5; color:#9da2b3;">Zero local DB or duplicate tokens. Auto-pushes local sessions, hides duplicate sidebar, adds native Map pills.</span>
              </div>

              <div style="display:flex; align-items:center; gap:8px; font-size:12px; color:#8f95a8; padding-top:2px;">
                <span style="color:#6ee7b7;">✓</span>
                <span>2-minute Setup Guide walks fresh installs through Mode, Sources &amp; Models</span>
              </div>
            </div>

            <div class="frame" style="max-width:none; padding: 24px 26px; display:flex; flex-direction:column; gap:16px; background:#14151a;">
              <div style="display:flex; align-items:center; justify-content:space-between;">
                <span style="font-size:13px; font-weight:600; letter-spacing:0.04em; text-transform:uppercase; color:#9ba3bc;">Paseo Native Models</span>
                <span style="font-size:11.5px; font-weight:600; color:#9db8ff; background:rgba(138,164,255,0.14); border:1px solid rgba(138,164,255,0.34); padding:3px 10px; border-radius:999px;">No extra API key</span>
              </div>

              <div style="background:#1a1c24; border:1px solid #2e3240; border-radius:12px; padding:15px 16px; display:flex; flex-direction:column; gap:11px;">
                <div style="display:flex; align-items:center; justify-content:space-between;">
                  <div>
                    <div style="font-size:15px; font-weight:600; color:#f4f6fc;">Paseo</div>
                    <div style="font-size:12px; color:#9da2b3;">48 selectable models inherited from ready host providers</div>
                  </div>
                  <div style="width:40px; height:23px; border-radius:12px; background:#8aa4ff; padding:2.5px; display:flex; justify-content:flex-end;">
                    <div style="width:18px; height:18px; border-radius:9px; background:#0d1230;"></div>
                  </div>
                </div>
                <div style="display:flex; flex-wrap:wrap; gap:7px;">
                  <span style="font-size:12px; font-weight:500; color:#eef1fa; background:#242736; border:1px solid #8aa4ff; padding:4px 10px; border-radius:999px;">Claude · 19</span>
                  <span style="font-size:12px; font-weight:500; color:#d5daf0; background:#20222d; border:1px solid #35394a; padding:4px 10px; border-radius:999px;">Codex · 8</span>
                  <span style="font-size:12px; font-weight:500; color:#d5daf0; background:#20222d; border:1px solid #35394a; padding:4px 10px; border-radius:999px;">OpenCode · 13</span>
                  <span style="font-size:12px; font-weight:500; color:#d5daf0; background:#20222d; border:1px solid #35394a; padding:4px 10px; border-radius:999px;">Antigravity · 8</span>
                </div>
              </div>

              <div style="background:#17181f; border:1px solid #2d303a; border-radius:12px; padding:14px 16px; display:flex; flex-direction:column; gap:9px; font-size:12.5px;">
                <div style="display:flex; justify-content:space-between; align-items:center;">
                  <span style="color:#9da2b3;">Session digest &amp; Maps</span>
                  <span style="color:#eef1fa; font-weight:500;">Claude · Haiku 4.5</span>
                </div>
                <div style="height:1px; background:#262832;"></div>
                <div style="display:flex; justify-content:space-between; align-items:center;">
                  <span style="color:#9da2b3;">Project curator &amp; Review</span>
                  <span style="color:#eef1fa; font-weight:500;">Codex · GPT-5.4</span>
                </div>
                <div style="height:1px; background:#262832;"></div>
                <div style="display:flex; justify-content:space-between; align-items:center;">
                  <span style="color:#9da2b3;">Ask Steward</span>
                  <span style="color:#eef1fa; font-weight:500;">Antigravity · Gemini 2.5 Pro</span>
                </div>
              </div>

              <div style="display:flex; align-items:center; gap:8px; font-size:12px; color:#6ee7b7; padding-top:2px;">
                <span>✓</span>
                <span>Tool-call probe passed · Ephemeral analysis workspaces auto-archived</span>
              </div>
            </div>
          </div>
        `,
      }),
      join(ASSETS_DIR, 'multi-host.png'),
    );
  } finally {
    await browser.close();
    await server.close();
  }
}

void main();
