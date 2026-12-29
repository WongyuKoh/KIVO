'use strict'

const { contextBridge } = require('electron')

// No IPC or privileged operations are exposed to the renderer.
contextBridge.exposeInMainWorld('kivoDesktop', true)
