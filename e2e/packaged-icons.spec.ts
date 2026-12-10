import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { type ElectronApplication, _electron as electron, expect, test } from '@playwright/test'
import { makeUserDataDir, packagedExecutablePath, removeUserDataDir } from './packaged-executable'

// Slice A of #106: the packaged app must carry its own icon, not Electron's default.

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/**
 * The executable inside the unpacked stock Electron (`node_modules/electron/dist`),
 * i.e. the binary electron-builder copies when no icon is configured. `require('electron')`
 * resolves it per platform and lazily downloads the binary when `pnpm install` has not.
 */
const stockElectronExecutable = (): string => {
  const requireFromRoot = createRequire(join(process.cwd(), 'package.json'))
  const executable = requireFromRoot('electron') as unknown
  if (typeof executable !== 'string' || !existsSync(executable)) {
    throw new Error(`The stock Electron binary is missing under node_modules/electron/dist`)
  }
  return executable
}

const withPackagedApp = async <T>(read: (app: ElectronApplication) => Promise<T>): Promise<T> => {
  const userDataDir = makeUserDataDir()
  try {
    const app = await electron.launch({
      executablePath: packagedExecutablePath(),
      args: [`--user-data-dir=${userDataDir}`],
    })
    try {
      return await read(app)
    } finally {
      await app.close()
    }
  } finally {
    removeUserDataDir(userDataDir)
  }
}

interface PackagedIcons {
  /** `app.getFileIcon` of the packaged app (its `process.execPath`), as PNG bytes. */
  readonly packaged: Buffer
  /** `app.getFileIcon(...)` of the stock Electron binary, asked of the same running app. */
  readonly stock: Buffer
}

const readPackagedIcons = (): Promise<PackagedIcons> =>
  withPackagedApp(async (app) => {
    // Both icons come from the same OS call in the same process, so any
    // difference is the binary's own icon and not a rendering difference.
    const result = await app.evaluate(async ({ app: electronApp }, stockExecutable) => {
      const packaged = await electronApp.getFileIcon(process.execPath)
      const stock = await electronApp.getFileIcon(stockExecutable)
      return {
        packaged: packaged.toPNG().toString('base64'),
        stock: stock.toPNG().toString('base64'),
      }
    }, stockElectronExecutable())
    return {
      packaged: Buffer.from(result.packaged, 'base64'),
      stock: Buffer.from(result.stock, 'base64'),
    }
  })

interface WindowIcon {
  readonly size: { readonly width: number; readonly height: number }
  readonly edge: readonly number[]
  readonly face: readonly number[]
  readonly eye: readonly number[]
}

// app.getFileIcon needs a platform shell integration that Linux/X does not
// provide, so the window icon is read without it and this probe runs everywhere.
const readWindowIcon = (): Promise<WindowIcon> =>
  withPackagedApp(async (app) =>
    app.evaluate(async ({ nativeImage }) => {
      const icon = nativeImage.createFromPath(`${process.resourcesPath}/icon.png`)
      const size = icon.getSize()
      const bitmap = icon.toBitmap()
      // toBitmap() is platform-dependent: RGBA on macOS, BGRA on Windows/Linux.
      const red = process.platform === 'darwin' ? 0 : 2
      const blue = process.platform === 'darwin' ? 2 : 0
      const rgba = (x: number, y: number) => {
        const index = (y * size.width + x) * 4
        const channel = (offset: number) => bitmap[index + offset] ?? 0
        return [channel(red), channel(1), channel(blue), channel(3)]
      }
      return {
        size,
        // The top edge: inside the rounded tile, on the dark canvas.
        edge: rgba(Math.floor(size.width / 2), 2),
        face: rgba(Math.floor(size.width / 2), Math.floor(size.height / 4)),
        // The left eye of the 1024px source is x 275-450, y 437-587.
        eye: rgba(181, 256),
      }
    }),
  )

// getFileIcon only tells the packaged icon from Electron's where it reads the
// icon embedded in the executable: Windows. On macOS it was measured to return
// the generic "application" icon for any bundle LaunchServices has not
// registered (the packaged .app, stock Electron.app and even Calendar.app came
// back byte-identical), so macOS is proved by the bundle's icon.icns below. On
// Linux it asks the desktop theme about the file's MIME type, not the binary
// (expected, not measured). Those platforms still assert a real PNG comes back.
const comparesWithStockElectron = process.platform === 'win32'

/** The 256px PNG inside build/icon.ico, byte-for-byte as electron-builder embeds it. */
const largestIcoImage = (): Buffer => {
  const ico = readFileSync(join(process.cwd(), 'build/icon.ico'))
  const count = ico.readUInt16LE(4)
  let largest: Buffer | undefined
  let largestWidth = 0
  for (let index = 0; index < count; index += 1) {
    const entry = 6 + index * 16
    const width = ico[entry] || 256
    if (width > largestWidth) {
      largestWidth = width
      const offset = ico.readUInt32LE(entry + 12)
      largest = ico.subarray(offset, offset + ico.readUInt32LE(entry + 8))
    }
  }
  if (!largest || largestWidth !== 256) throw new Error('build/icon.ico has no 256px image')
  return largest
}

test.describe('packaged app icon', () => {
  test('the packaged window icon is the face on a dark background', async () => {
    const windowIcon = await readWindowIcon()

    expect(windowIcon.size).toEqual({ width: 512, height: 512 })
    // Every probe is opaque: a transparent pixel (alpha 0) must not pass as dark.
    for (const probe of [windowIcon.edge, windowIcon.face, windowIcon.eye]) {
      expect(probe[3]).toBe(255)
    }
    // The edge and the eye sit on the dark canvas and pupil; the face is near-white.
    expect(windowIcon.edge.slice(0, 3).every((channel) => channel < 40)).toBe(true)
    expect(windowIcon.face.slice(0, 3).every((channel) => channel > 200)).toBe(true)
    expect(windowIcon.eye.slice(0, 3).every((channel) => channel < 40)).toBe(true)
  })

  test(
    comparesWithStockElectron
      ? 'the packaged executable has its own file icon, not the Electron default'
      : '[skipped: Windows only] app.getFileIcon needs Windows shell integration',
    async () => {
      test.skip(
        process.platform !== 'win32',
        'app.getFileIcon needs Windows shell integration; the window icon is proved from resources/icon.png',
      )
      const { packaged, stock } = await readPackagedIcons()

      expect(packaged.length).toBeGreaterThan(0)
      expect(packaged.subarray(0, 8)).toEqual(PNG_SIGNATURE)
      expect(stock.subarray(0, 8)).toEqual(PNG_SIGNATURE)

      if (comparesWithStockElectron) {
        expect(
          packaged.equals(stock),
          'the packaged app icon is byte-identical to the stock Electron icon',
        ).toBe(false)
        // getFileIcon can hand back a generic shell fallback, so also prove the
        // executable embeds our icon: Windows RT_ICON stores the ICO image verbatim.
        expect(readFileSync(packagedExecutablePath()).includes(largestIcoImage())).toBe(true)
      }
    },
  )

  test(
    process.platform === 'darwin'
      ? 'the app bundle carries Contents/Resources/icon.icns, different from Electron'
      : '[skipped: macOS only] the app bundle carries Contents/Resources/icon.icns',
    async () => {
      test.skip(process.platform !== 'darwin', 'Contents/Resources/icon.icns exists on macOS only')

      // <app>.app/Contents/MacOS/<exe> -> <app>.app/Contents
      const bundleIcon = join(dirname(dirname(packagedExecutablePath())), 'Resources', 'icon.icns')
      // node_modules/electron/dist/Electron.app/Contents/MacOS/Electron -> .../Contents
      const stockIcon = join(
        dirname(dirname(stockElectronExecutable())),
        'Resources',
        'electron.icns',
      )

      expect(existsSync(bundleIcon), `${bundleIcon} must exist`).toBe(true)
      expect(existsSync(stockIcon), `${stockIcon} must exist`).toBe(true)
      expect(readFileSync(bundleIcon).equals(readFileSync(stockIcon))).toBe(false)
    },
  )

  // Not asserted here: where the AppImage and .deb targets place the icon.
  // They need an installable build (`pnpm dist:linux`), not the unpacked
  // directory this suite launches.
  test(
    process.platform === 'linux'
      ? 'the packaged app ships resources/icon.png for the window icon'
      : '[skipped: linux only] the packaged app ships resources/icon.png',
    async () => {
      test.skip(process.platform !== 'linux', 'resources/icon.png is asserted on linux only')

      const userDataDir = makeUserDataDir()
      try {
        const app = await electron.launch({
          executablePath: packagedExecutablePath(),
          args: [`--user-data-dir=${userDataDir}`],
        })
        try {
          const resourcesPath = await app.evaluate(() => process.resourcesPath)
          const windowIcon = join(resourcesPath, 'icon.png')

          expect(existsSync(windowIcon), `${windowIcon} must exist`).toBe(true)
          expect(readFileSync(windowIcon).subarray(0, 8)).toEqual(PNG_SIGNATURE)
        } finally {
          await app.close()
        }
      } finally {
        removeUserDataDir(userDataDir)
      }
    },
  )
})
