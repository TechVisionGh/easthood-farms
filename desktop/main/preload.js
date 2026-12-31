const { contextBridge, ipcRenderer } = require("electron");
const invoke = (name) => (...args) => ipcRenderer.invoke(name, ...args);

// The only things the page can ask for. The sign-in token is never among them.
contextBridge.exposeInMainWorld("ef", {
  boot: invoke("boot"),
  api: invoke("api"),
  login: invoke("login"),
  logout: invoke("logout"),
  clockIn: invoke("clock-in"),
  pickWorkplace: invoke("pick-workplace"),
  clockOut: invoke("clock-out"),
  submitKyc: invoke("submit-kyc"),
  image: invoke("image"),
  report: invoke("report"),
  setLock: invoke("set-lock"),
  unlock: invoke("unlock"),
  setPin: invoke("set-pin"),
  clearPin: invoke("clear-pin"),
  unlockPin: invoke("unlock-pin"),
  update: invoke("update"),
  openMap: invoke("open-map"),
  openLocationSettings: invoke("open-location-settings"),
  copy: invoke("copy"),
  saveText: invoke("save-text"),
  print: invoke("print"),
  on: (handler) => ipcRenderer.on("event", (_e, type, data) => handler(type, data)),
});
