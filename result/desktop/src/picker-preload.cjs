// Device chooser window preload: device list in, one choice out ("" = cancel).
"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("picker", {
  onDevices: (cb) => ipcRenderer.on("picker:devices", (_e, list) => cb(list)),
  choose: (id) => ipcRenderer.send("picker:choose", String(id ?? "")),
});
