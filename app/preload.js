'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/*
 * 最小的权限桥：只暴露任务 CRUD、窗口形态、拖拽、显隐这些必要能力。
 * 渲染进程拿不到 fs / ipcRenderer 原件。
 */
contextBridge.exposeInMainWorld('api', {
  load: () => ipcRenderer.invoke('store:load'),
  save: (payload) => ipcRenderer.invoke('store:save', payload),

  getState: () => ipcRenderer.invoke('win:get-state'),
  collapse: (payload) => ipcRenderer.invoke('win:collapse', payload),
  setMode: (mode, opts) => ipcRenderer.invoke('win:set-mode', mode, opts),
  motion2Begin: (payload) => ipcRenderer.invoke('motion2:begin', payload),
  motion2End: (payload) => ipcRenderer.invoke('motion2:end', payload),
  peek: (on) => ipcRenderer.invoke('win:peek', on),
  railPlan: () => ipcRenderer.invoke('win:rail-plan'),

  dragStart: (p) => ipcRenderer.send('win:drag-start', p),
  dragMove: (p) => ipcRenderer.send('win:drag-move', p),
  dragEnd: () => ipcRenderer.send('win:drag-end'),

  railDrag: (p) => ipcRenderer.send('win:rail-drag', p),
  railDragEnd: () => ipcRenderer.send('win:rail-drag-end'),
  onRailSide: (cb) => ipcRenderer.on('win:rail-side', (_e, side) => cb(side)),

  hide: () => ipcRenderer.send('win:hide'),
  quit: () => ipcRenderer.send('app:quit'),
  revealData: () => ipcRenderer.invoke('app:reveal-data'),
  exportList: () => ipcRenderer.invoke('list:export'),
  importList: () => ipcRenderer.invoke('list:import'),
  setHotkey: (accel) => ipcRenderer.invoke('hotkey:set', accel),
  setAutostart: (on) => ipcRenderer.invoke('app:set-autostart', on),
  setReducedMotion: (on) => ipcRenderer.send('app:reduced-motion', on),

  onState: (cb) => ipcRenderer.on('win:state', (_e, s) => cb(s)),
  onWriteState: (cb) => ipcRenderer.on('store:write-state', (_e, s) => cb(s)),
  onOpenSettings: (cb) => ipcRenderer.on('app:open-settings', () => cb()),
  onTrayShape: (cb) => ipcRenderer.on('app:tray-shape', (_e, p) => cb(p)),
  onPeekEnd: (cb) => ipcRenderer.on('app:peek-end', () => cb())
});
