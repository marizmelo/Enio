// Preload script: the only bridge between the sandboxed renderer and the
// main process. Deliberately minimal — no fs, no child_process, no direct
// node: module access is exposed. The renderer talks to the agent server
// over plain fetch() (it's just an HTTP client), so it doesn't need IPC for
// that; IPC here is only for backend lifecycle status and opening links.
"use strict";

const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("maple", {
  /** Subscribe to backend status pushes. Returns an unsubscribe function. */
  onStatus(callback) {
    const handler = (_event, status) => callback(status);
    ipcRenderer.on("backend-status", handler);
    return () => ipcRenderer.removeListener("backend-status", handler);
  },

  /** Pull the current status on demand (e.g. right after the page loads). */
  getStatus() {
    return ipcRenderer.invoke("get-status");
  },

  /** The API key for the agent endpoint, read from disk by the main process. */
  getToken() {
    return ipcRenderer.invoke("get-token");
  },

  /**
   * Opens the face builder in a window of its own. That window gets no
   * bridge: it is a page the agent serves, and it can reach only the agent's
   * /avatar paths. Resolves { ok, message }.
   */
  openFaceBuilder() {
    return ipcRenderer.invoke("open-face-builder");
  },
  /**
   * Told when a face was put on or deleted in the builder, and when its
   * window closes, so the face shown can be read again. It says only that:
   * which face is read from the agent.
   */
  onFaceChanged(callback) {
    const handler = () => callback();
    ipcRenderer.on("avatar-face-changed", handler);
    return () => ipcRenderer.removeListener("avatar-face-changed", handler);
  },

  /**
   * Opens the Automations editor in a window of its own, on a draft or a
   * plan's steps when one is given. The same page as this one, asked to
   * draw the editor only. Resolves { ok, message }.
   */
  openAutomations(draft) {
    return ipcRenderer.invoke("open-automations", draft ?? null);
  },
  /** In the editor's window: what it was opened on, once. Null for the list. */
  automationsDraft() {
    return ipcRenderer.invoke("automations-draft");
  },
  /** In the editor's window: something to open, sent while it is already up. */
  onAutomationsDraft(callback) {
    const handler = (_event, draft) => callback(draft);
    ipcRenderer.on("automations-draft", handler);
    return () => ipcRenderer.removeListener("automations-draft", handler);
  },
  /** In the editor's window: steps handed back to the card they came from,
   *  or word that a save kept the card's run. */
  automationsToChat(name, detail) {
    ipcRenderer.send("automations-to-chat", name, detail);
  },
  /** In the main window: what the editor's window handed back. */
  onAutomationsToChat(callback) {
    const handler = (_event, name, detail) => callback(name, detail);
    ipcRenderer.on("automations-to-chat", handler);
    return () => ipcRenderer.removeListener("automations-to-chat", handler);
  },

  /** One-time voice setup, run from the composer's not-yet-installed mic. */
  installVoice() {
    return ipcRenderer.invoke("install-voice");
  },
  /** One-click install of a named add-on (voice, avatar); resolves {ok, output}. */
  installAddon(name) {
    return ipcRenderer.invoke("install-addon", name);
  },

  /**
   * Native file picker. Returns names the agent can address: a file already
   * inside one of the project's attached folders comes back as its alias
   * path (a reference), anything else is copied into the workspace first.
   */
  pickFiles(conversationId, projectRoots) {
    return ipcRenderer.invoke("pick-files", conversationId, projectRoots);
  },

  /** Folder/file picker for project attachments. Absolute paths, no copying —
   *  the server's guards decide whether each one is attachable. */
  pickProjectPaths(title) {
    return ipcRenderer.invoke("pick-project-paths", title);
  },

  /** Tell the main process which project roots are open, so previews,
   *  Save as… and Reveal work for project files too. */
  setProjectRoots(roots, outDir) {
    return ipcRenderer.invoke("set-project-roots", roots, outDir);
  },

  /** Create an empty text file (the Browse tab's New file). */
  createFile(relPath) {
    return ipcRenderer.invoke("create-file", relPath);
  },

  /** Write the canvas editor's buffer back to a workspace file. */
  saveFileContent(relPath, text) {
    return ipcRenderer.invoke("save-file-content", relPath, text);
  },

  /** Discard a canvas draft to the macOS Trash (Put Back works). */
  trashFile(relPath) {
    return ipcRenderer.invoke("trash-file", relPath);
  },

  /** Open a workspace file in the system's default app for it. */
  openInDefaultApp(relPath) {
    return ipcRenderer.invoke("open-in-default-app", relPath);
  },

  /** Pick an application and open the file in it (a real Open With…). */
  openWithApp(relPath) {
    return ipcRenderer.invoke("open-with-app", relPath);
  },

  /** Modification time, for noticing edits made in external editors. */
  statFile(relPath) {
    return ipcRenderer.invoke("stat-file", relPath);
  },

  /** Media (image/svg/video/audio) as a data URL for the canvas preview. */
  readMedia(relPath) {
    return ipcRenderer.invoke("read-media", relPath);
  },

  /** Save pasted or dropped image bytes into the workspace. */
  saveImage(name, base64, conversationId) {
    return ipcRenderer.invoke("save-image", { name, base64, conversationId });
  },

  /** Copy a workspace file out to wherever the user points the save panel. */
  saveFileAs(relPath) {
    return ipcRenderer.invoke("save-file-as", relPath);
  },

  /** Show a workspace file in Finder. */
  revealFile(relPath) {
    return ipcRenderer.invoke("reveal-file", relPath);
  },

  /** Show a project attachment in Finder — absolute path, because
   *  attachments live wherever the user attached them. */
  revealProjectPath(absolutePath) {
    return ipcRenderer.invoke("reveal-project-path", absolutePath);
  },

  /** A file's contents for the viewer: an image data URL, decoded text, or a
   *  kind saying why neither is on offer. */
  readFilePreview(relPath) {
    return ipcRenderer.invoke("read-file-preview", relPath);
  },

  /** Open a PDF in its own window, which is where Chromium's viewer lives. */
  openPdf(relPath) {
    return ipcRenderer.invoke("open-pdf", relPath);
  },

  /**
   * The real path behind a dropped File. Electron removed File.path from the
   * renderer, and webUtils is the supported replacement — it must be called
   * here, in the preload, because the renderer is sandboxed.
   */
  filePath(file) {
    try {
      return webUtils.getPathForFile(file) || null;
    } catch {
      return null;
    }
  },

  /** A workspace image as a data URL, or null if it is not previewable. */
  readAttachment(name) {
    return ipcRenderer.invoke("read-attachment", name);
  },

  /** Copy an already-on-disk file into the workspace. */
  importFile(sourcePath, conversationId) {
    return ipcRenderer.invoke("import-file", sourcePath, conversationId);
  },

  /**
   * The terminal panel: a shell of the person's own, in the main process.
   * Open answers { id, cwd, shell } or { error }.
   */
  terminalOpen(opts) {
    return ipcRenderer.invoke("terminal-open", opts);
  },
  terminalInput(id, data) {
    ipcRenderer.send("terminal-input", id, data);
  },
  terminalResize(id, cols, rows) {
    ipcRenderer.send("terminal-resize", id, cols, rows);
  },
  terminalClose(id) {
    return ipcRenderer.invoke("terminal-close", id);
  },
  /** What runs in each terminal: [{ id, running, ports, serving }]. */
  terminalState() {
    return ipcRenderer.invoke("terminal-state");
  },
  /** Output and endings for every open terminal; returns the way to stop listening. */
  onTerminal(onData, onExit) {
    const data = (_event, payload) => onData(payload);
    const exit = (_event, payload) => onExit(payload);
    ipcRenderer.on("terminal-data", data);
    ipcRenderer.on("terminal-exit", exit);
    return () => {
      ipcRenderer.removeListener("terminal-data", data);
      ipcRenderer.removeListener("terminal-exit", exit);
    };
  },

  /**
   * Whether Enio is kept running with its window closed and started at
   * login. Resolves { on, atLogin }: atLogin is false in a build that
   * cannot register a login item (an unpackaged one).
   */
  getBackground() {
    return ipcRenderer.invoke("get-background");
  },
  setBackground(on) {
    return ipcRenderer.invoke("set-background", on === true);
  },

  /** "system", "light" or "dark": how the window is drawn. */
  getAppearance() {
    return ipcRenderer.invoke("get-appearance");
  },
  setAppearance(value) {
    return ipcRenderer.invoke("set-appearance", value);
  },

  /** Put text on the system clipboard. */
  copyText(text) {
    return ipcRenderer.invoke("copy-text", text);
  },

  /** Speak text through the system voice. macOS only; false elsewhere. */
  speak(text) {
    return ipcRenderer.invoke("speak", text);
  },

  /** Cut off whatever is being spoken. */
  stopSpeaking() {
    return ipcRenderer.invoke("stop-speaking");
  },

  /**
   * Bring this window in front of whatever app is being used: the wake word
   * was heard. Sent and not awaited, because a woken turn must not wait on
   * a window.
   */
  bringToFront() {
    ipcRenderer.send("bring-to-front");
  },

  /** Open a link in the user's default browser instead of navigating in-app. */
  openExternal(url) {
    return ipcRenderer.invoke("open-external", url);
  },

  /**
   * Where an export is to be written: the save panel's answer, a whole
   * path, or null when it was cancelled. The agent writes the file.
   */
  pickExportFile(suggested) {
    return ipcRenderer.invoke("pick-export-file", suggested);
  },
  /** An export to load: the open panel's answer, a whole path, or null. */
  pickImportFile() {
    return ipcRenderer.invoke("pick-import-file");
  },

  /** Show a file find_file located (absolute path, home-bounded) in Finder. */
  revealFoundFile(absPath) {
    return ipcRenderer.invoke("reveal-found-file", absPath);
  },

  /** Open a located file in its default app. Refuses executables. */
  openFoundFile(absPath) {
    return ipcRenderer.invoke("open-found-file", absPath);
  },

  /** Whether macOS trusts this app for Accessibility. Null off macOS. */
  accessibilityStatus() {
    return ipcRenderer.invoke("accessibility-status");
  },

  /**
   * Raise the system permission request, and open the Accessibility pane when
   * it is still missing. macOS only shows its dialog once per app ever, so the
   * pane is the part that reliably gives the user somewhere to go.
   */
  requestAccessibility() {
    return ipcRenderer.invoke("request-accessibility");
  },
});
