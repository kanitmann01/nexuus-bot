import {
  type ElectronApplication,
  _electron as electron,
  expect,
  type Page,
  test,
} from '@playwright/test'
import { enterDesk } from './onboarding'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'

// Slice C of #106: the first real-browser check of the ported face (B1 tokens + B2 behaviour), in the
// PACKAGED app, where the Tailwind build has run. jsdom cannot see computed styles, real layout or a
// real pointer, so these are the checks that prove the face CSS survived the build and that the eyes
// actually follow the mouse.

const RAIL = '[data-face-slot="rail"]'

/** What AgentFace writes: the eyes' inline `transform` is `translate(x px, y px) rotate() scale()`. */
const LOOK = /translate\((-?\d+(?:\.\d+)?)px,\s*(-?\d+(?:\.\d+)?)px\)/

/** The few renderer globals the evaluate callbacks touch (the e2e tsconfig has no DOM lib). */
interface RendererGlobals {
  readonly matchMedia: (query: string) => { readonly matches: boolean }
  readonly document: {
    readonly activeElement: { blur: () => void } | null
    readonly styleSheets: ArrayLike<{
      readonly cssRules: ArrayLike<{ readonly conditionText?: string; readonly cssText: string }>
    }>
  }
}

/**
 * Launches the packaged app on a fresh profile and takes it past Arrival to the desk,
 * where the rail lives. The renderer lives at the returned page.
 */
const enterTheDesk = async (userDataDir: string): Promise<[ElectronApplication, Page]> => {
  const app = await electron.launch({
    executablePath: packagedExecutablePath(),
    args: [`--user-data-dir=${userDataDir}`],
  })
  const page = await app.firstWindow()
  await enterDesk(page, 'sk-e2e-face-rail')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Desk')
  await expect(page.locator(RAIL)).toHaveCount(1)
  return [app, page]
}

/** The horizontal look of the left eye (the `translate` x the brain writes inline), or null. */
const lookX = async (page: Page): Promise<number | null> => {
  const style = await page.locator(`${RAIL} .face-eye-left`).getAttribute('style')
  const match = LOOK.exec(style ?? '')
  return match?.[1] === undefined ? null : Number(match[1])
}

/** Centre of the rail face's box in viewport CSS px. */
const faceCentre = async (page: Page): Promise<{ x: number; y: number }> => {
  const box = await page.locator(`${RAIL} .face-box`).boundingBox()
  if (!box) throw new Error('the rail face has no layout box')
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('the packaged rail shows the real face: structure, computed tokens, size, order, screenshot', async ({}, testInfo) => {
  const userDataDir = makeUserDataDir()
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;[app, page] = await enterTheDesk(userDataDir)

    const slot = page.locator(RAIL)
    const box = slot.locator('.face-box')
    await expect(slot).toHaveAttribute('aria-hidden', 'true')
    await expect(slot.locator('.face-eye')).toHaveCount(2)
    await expect(box).toHaveCount(1)
    await expect(slot.locator('[tabindex], a, button, input, select, textarea')).toHaveCount(0)

    // 32 x 32 CSS px. The box can be briefly tilted by an idle "curious" pose, whose bounding rect is
    // larger, so poll for the rest pose rather than read once; the layout size is exact regardless.
    await expect(box).toHaveCSS('width', '32px')
    await expect(box).toHaveCSS('height', '32px')
    await expect
      .poll(
        async () => {
          const rect = await box.boundingBox()
          return rect ? [rect.width, rect.height].map((n) => Math.round(n * 100) / 100) : null
        },
        { message: 'face-box getBoundingClientRect() settles at 32 x 32', timeout: 5000 },
      )
      .toEqual([32, 32])

    // The face is the first child of the brand row, before the wordmark, which reads "Nexuus Bot".
    const row = slot.locator('xpath=..')
    await expect(row.locator(':scope > *').first()).toHaveAttribute('data-face-slot', 'rail')
    const wordmark = row.locator(':scope > *').nth(1)
    await expect(wordmark).toHaveText('Nexuus Bot')
    const slotRect = await slot.boundingBox()
    const wordmarkRect = await wordmark.boundingBox()
    expect((slotRect?.x ?? 0) + (slotRect?.width ?? 0)).toBeLessThanOrEqual(wordmarkRect?.x ?? 0)

    // COMPUTED colours match the tokens: proves the Tailwind build kept the face CSS and its order.
    await expect(box).toHaveCSS('background-color', 'rgb(251, 251, 251)')
    for (const eye of await slot.locator('.face-eye').all()) {
      await expect(eye).toHaveCSS('background-color', 'rgb(6, 6, 9)')
    }

    // No old gradient anywhere in the rail.
    await expect(page.locator('aside [class*="radial-gradient"]')).toHaveCount(0)

    // A real Tab from the top of the document lands on the first nav button, not on the face.
    const elementSummary = (el: Element | null): string | null =>
      el ? `${el.tagName.toLowerCase()}${el.getAttribute('data-starter-source') ? `[starter:${el.getAttribute('data-starter-source')}]` : ''} ${(el.textContent ?? '').trim().slice(0, 40)}` : null
    const preBlur = await page.evaluate((summary) => {
      const fn = new Function(`return (${summary})`)() as (el: Element | null) => string | null
      return { active: fn(document.activeElement), body: fn(document.body) }
    }, elementSummary.toString())
    await page.evaluate(() =>
      (globalThis as unknown as RendererGlobals).document.activeElement?.blur(),
    )
    const postBlur = await page.evaluate((summary) => {
      const fn = new Function(`return (${summary})`)() as (el: Element | null) => string | null
      return fn(document.activeElement)
    }, elementSummary.toString())
    await page.keyboard.press('Tab')
    const tabDebug = await page.evaluate(([summary, pre]) => {
      const fn = new Function(`return (${summary})`)() as (el: Element | null) => string | null
      const all = [...document.querySelectorAll<HTMLElement>('button, input, a[href], [tabindex]')]
      return {
        hasFocus: document.hasFocus(),
        visibility: document.visibilityState,
        preBlur: pre,
        active: fn(document.activeElement),
        activeIndex: all.indexOf(document.activeElement as HTMLElement),
        starters: all.filter((n) => n.hasAttribute('data-starter-source')).map((n) => fn(n)),
        all: all.map((n, i) => `${i}: ${fn(n)}`),
        inertCount: document.querySelectorAll('[inert]').length,
        dialogCount: document.querySelectorAll('[role="dialog"]').length,
      }
    }, [elementSummary.toString(), preBlur])
    await testInfo.attach('tab-debug.json', {
      body: JSON.stringify({ ...tabDebug, postBlur }, null, 2),
      contentType: 'application/json',
    })
    await expect(page.getByRole('button', { name: 'Desk', exact: true })).toBeFocused()

    // Park the real mouse well away so the screenshot shows the face at rest, then attach it.
    await page.mouse.move(700, 500)
    const shotPath = testInfo.outputPath('rail-face.png')
    await page.locator('aside').screenshot({ path: shotPath })
    await testInfo.attach('rail-face.png', { path: shotPath, contentType: 'image/png' })
  } finally {
    await app?.close()
    removeUserDataDir(userDataDir)
  }
})

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('the packaged face eyes follow the real pointer, to either side', async ({}) => {
  const userDataDir = makeUserDataDir()
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;[app, page] = await enterTheDesk(userDataDir)

    // Rest: nothing has moved the pointer over the page yet; the eyes only drift a little at idle.
    const rest = await lookX(page)
    expect(
      rest,
      'the eyes carry an inline translate(x, y) transform written by the brain',
    ).not.toBeNull()
    expect(Math.abs(rest as number)).toBeLessThan(2.8)

    const centre = await faceCentre(page)

    // Pointer well to the right of the face (inside the 380 px tracking range): eyes move right.
    await page.mouse.move(centre.x + 60, centre.y + 4)
    await page.mouse.move(centre.x + 220, centre.y, { steps: 8 })
    await expect
      .poll(async () => lookX(page), {
        message: 'eyes move toward a pointer on the right',
        timeout: 3000,
      })
      .toBeGreaterThan(1)
    const toRight = (await lookX(page)) as number
    expect(toRight).toBeGreaterThan((rest as number) + 0.5)

    // The opposite side: the pointer just left of the face centre (the face hugs the window edge).
    await page.mouse.move(Math.max(1, centre.x - 40), centre.y, { steps: 8 })
    await expect
      .poll(async () => lookX(page), {
        message: 'eyes move back toward a pointer on the left',
        timeout: 3000,
      })
      .toBeLessThan(-0.1)
    const toLeft = (await lookX(page)) as number
    expect(toLeft).toBeLessThan(toRight - 1.5)
    test.info().annotations.push({
      type: 'eye look x (px)',
      description: `rest ${rest}, pointer right ${toRight}, pointer left ${toLeft}`,
    })
  } finally {
    await app?.close()
    removeUserDataDir(userDataDir)
  }
})

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the fixtures argument to be destructured.
test('under reduced motion the face has no transitions and stops following the pointer', async ({}) => {
  const userDataDir = makeUserDataDir()
  let app: ElectronApplication | undefined
  try {
    let page: Page
    ;[app, page] = await enterTheDesk(userDataDir)

    // Does this Electron Page honour media emulation at all? Say so rather than assume.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const matches = await page.evaluate(
      () =>
        (globalThis as unknown as RendererGlobals).matchMedia('(prefers-reduced-motion: reduce)')
          .matches,
    )
    expect(matches, 'page.emulateMedia({ reducedMotion }) takes effect in the Electron page').toBe(
      true,
    )

    // The spec's assertion: the computed transition-duration of .face-box is 0s.
    await expect(page.locator(`${RAIL} .face-box`)).toHaveCSS('transition-duration', '0s')

    // The computed value alone is also 0s without the rule (nothing else sets a transition), so
    // prove the media rule itself survived the build: a prefers-reduced-motion block that sets
    // `transition: none` on .face-box and .face-eye.
    const reducedRules = await page.evaluate(() => {
      const found: string[] = []
      const { styleSheets } = (globalThis as unknown as RendererGlobals).document
      for (const sheet of Array.from(styleSheets)) {
        for (const rule of Array.from(sheet.cssRules)) {
          if (
            rule.conditionText?.includes('prefers-reduced-motion') &&
            /\.face-box/.test(rule.cssText)
          ) {
            found.push(rule.cssText)
          }
        }
      }
      return found
    })
    expect(
      reducedRules.length,
      'a prefers-reduced-motion rule covering .face-box is in the built CSS',
    ).toBeGreaterThan(0)
    expect(reducedRules.join('\n')).toMatch(/\.face-eye/)
    expect(reducedRules.join('\n')).toMatch(/transition:\s*none/)

    // Behaviour: the brain reads the preference when it mounts, so reload, then move the mouse.
    await page.reload()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Desk')
    await expect(page.locator(RAIL)).toHaveCount(1)
    const before = await lookX(page)
    const centre = await faceCentre(page)
    await page.mouse.move(centre.x + 60, centre.y + 4)
    await page.mouse.move(centre.x + 220, centre.y, { steps: 8 })
    // Give a following face its 3 s to move; a reduced-motion face must hold still throughout.
    await page.waitForTimeout(1500)
    const after = await lookX(page)
    test.info().annotations.push({
      type: 'eye look x (px), reduced motion',
      description: `before ${before}, after pointer moved right ${after}`,
    })
    expect(after).toBe(before)
    await expect(page.locator(`${RAIL} .face-box`)).toHaveCSS('transition-duration', '0s')
  } finally {
    await app?.close()
    removeUserDataDir(userDataDir)
  }
})
