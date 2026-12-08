// Test-only Electron child. The real updater is driven against the parent's loopback feed.
const { app } = require('electron')
const { AppImageUpdater } = require('electron-updater')
const { ElectronHttpExecutor } = require('electron-updater/out/electronHttpExecutor')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

// Electron leaves Chromium switches in argv, even when they precede the script.
const scriptIndex = process.argv.indexOf(__filename)
const [feed, directory, servicePath] = process.argv.slice(scriptIndex + 1)
if (scriptIndex < 0 || !feed || !directory || !servicePath) {
  process.stderr.write('updater-runner requires feed URL, directory, and service path arguments\n')
  process.exit(1)
}
const adapter = {
  version: '0.2.0-alpha.1',
  name: 'test-updater',
  isPackaged: true,
  appUpdateConfigPath: path.join(directory, 'app-update.yml'),
  userDataPath: directory,
  baseCachePath: directory,
  whenReady: () => app.whenReady(),
  relaunch: () => {},
  quit: () => {},
  onQuit: () => {},
}
process.env.APPIMAGE = path.join(directory, 'old.AppImage')
app.whenReady().then(async () => {
  const engine = new AppImageUpdater(null, adapter)
  engine.httpExecutor = new ElectronHttpExecutor()
  engine.logger = null
  engine.disableDifferentialDownload = true
  engine._testOnlyOptions = { platform: 'linux' }
  const realSetFeedURL = engine.setFeedURL.bind(engine)
  // Only this test fixture replaces the validated placeholder with a loopback feed.
  engine.setFeedURL = () => realSetFeedURL(feed)
  const events = []
  engine.on('update-available', () => events.push('update-available'))
  engine.on('update-downloaded', () => events.push('update-downloaded'))
  engine.on('error', () => {})
  const { createUpdater } = await import(pathToFileURL(servicePath).href)
  const updater = createUpdater(engine, {
    feedUrl: 'https://feed.invalid',
    getChannel: () => 'alpha',
    setChannel: () => {},
  })
  process.stdout.write('READY\n')
  process.stdin.once('data', async () => {
    try {
      const checked = await updater.check()
      const downloaded = await updater.download()
      process.stdout.write(`RESULT ${JSON.stringify({ checked, downloaded, events })}\n`)
    } catch (error) {
      process.stdout.write(`RESULT ${JSON.stringify({ error: String(error), events })}\n`)
    }
    app.exit(0)
  })
})
