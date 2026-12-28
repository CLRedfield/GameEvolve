import electron = require('electron')
const { contextBridge, ipcRenderer } = electron
import type { Desktop } from './shared.js'
const call =
  (name: string) =>
  (...args: unknown[]) =>
    ipcRenderer.invoke('ge:' + name, ...args)
function listen<T extends unknown[]>(name: string, callback: (...args: T) => void) {
  const handler = (_: Electron.IpcRendererEvent, ...args: T) => callback(...args)
  ipcRenderer.on(name, handler)
  return () => {
    ipcRenderer.removeListener(name, handler)
  }
}
const api: Desktop = {
  brief: call('brief'),
  planChange: call('planChange'),
  applyChange: call('applyChange'),
  labOptions: call('labOptions'),
  experiment: call('experiment'),
  studyProgress: (fn) => listen('ge:study-progress', fn),
  inspect: call('inspect'),
  tours: call('tours'),
  recordTour: call('recordTour'),
  saveTour: call('saveTour'),
  deleteTour: call('deleteTour'),
  testTour: call('testTour'),
  promoteTour: call('promoteTour'),
  cancelStudy: call('cancelStudy'),
  projectInfo: call('projectInfo'),
  patterns: call('patterns'),
  lessons: call('lessons'),
  draftSkill: call('draftSkill'),
  installSkill: call('installSkill'),
  copy: call('copy'),
  forgetThread: call('forgetThread'),
  manage: call('manage'),
  retry: call('retry'),
  snapshot: call('snapshot'),
  example: call('example'),
  chooseSite: call('chooseSite'),
  sources: call('sources'),
  chooseConfig: call('chooseConfig'),
  forget: call('forget'),
  preferences: call('preferences'),
  transfer: call('transfer'),
  cleanStorage: call('cleanStorage'),
  exportPrefs: call('exportPrefs'),
  importPrefs: call('importPrefs'),
  clearRecent: call('clearRecent'),
  chooseData: call('chooseData'),
  openData: call('openData'),
  inspectData: call('inspectData'),
  info: call('info'),
  diagnose: call('diagnose'),
  accounts: call('accounts'),
  apiConnections: call('apiConnections'),
  saveApi: call('saveApi'),
  removeApi: call('removeApi'),
  logout: call('logout'),
  models: call('models'),
  testModel: call('testModel'),
  imageModels: call('imageModels'),
  skills: call('skills'),
  openSkills: call('openSkills'),
  login: call('login'),
  respond: call('respond'),
  authEvent: (fn) => listen('ge:auth', fn),
  reference: call('reference'),
  start: call('start'),
  entryCandidate: call('entryCandidate'),
  fork: call('fork'),
  continueThread: call('continueThread'),
  stop: call('stop'),
  control: call('control'),
  post: call('post'),
  revise: call('revise'),
  diff: call('diff'),
  concept: call('concept'),
  progress: (fn) => listen('ge:progress', fn),
  track: (fn) => listen('ge:job', fn),
  summary: call('summary'),
  frame: call('frame'),
  buttonFrames: call('buttonFrames'),
  reveal: call('reveal'),
  exportProject: call('exportProject'),
  preview: call('preview'),
}
contextBridge.exposeInMainWorld('gameevolve', api)
