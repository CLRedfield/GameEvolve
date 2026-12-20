import { app, dialog } from 'electron'
import { join } from 'node:path'
import { initialize, directory } from '../storage/layout.js'

export const legacyProfile = join(app.getPath('appData'), 'GameEvolve')
try {
  const paths = initialize()
  app.setPath('temp', paths.temp)
  app.setPath('userData', paths.desktop)
  app.setPath('sessionData', paths.desktop)
  app.setPath('crashDumps', directory(join(paths.logs, 'Crashpad')))
  app.setAppLogsPath(paths.logs)
  app.commandLine.appendSwitch('disk-cache-dir', directory(join(paths.desktop, 'Cache')))
  app.commandLine.appendSwitch('disk-cache-size', '134217728')
} catch (error) {
  dialog.showErrorBox('GameEvolve', String(error))
  app.exit(1)
  throw error
}
