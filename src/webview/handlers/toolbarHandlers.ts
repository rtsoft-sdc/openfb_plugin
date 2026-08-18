import type { WebviewLogger } from "../logging";
import { tr } from "../i18nService";

interface HostApi {
  postMessage(message: unknown): void;
}

interface ToolbarHandlersDeps {
  logger: WebviewLogger;
  vscode?: HostApi;
  openSettingsPanel: () => void;
  openNewFBDialog: () => void;
  openPalettePanel: () => void;
  getSaveData: () => { model: any; nodes: any[]; normParams: any } | undefined;
}

export interface ToolbarController {
  setMonitoringEnabled: (enabled: boolean) => void;
  refreshLabels: () => void;
}

export function setupToolbarHandlers(deps: ToolbarHandlersDeps): ToolbarController {
  const { logger, vscode, openSettingsPanel, openNewFBDialog, openPalettePanel, getSaveData } = deps;

  /** Bind a button to post a simple message to the extension host. */
  function bindMessageButton(id: string, messageType: string): void {
    const btn = document.getElementById(id) as HTMLButtonElement | null;
    if (!btn) { logger.warn(`${id} not found in DOM`); return; }
    btn.addEventListener("click", () => {
      logger.debug(`${id} clicked`);
      try {
        if (vscode) {
          vscode.postMessage({ type: messageType });
        } else {
          logger.warn(`vscode.postMessage not available for ${messageType}`);
        }
      } catch (err) {
        logger.error(`Failed to post ${messageType} message`, err);
      }
    });
  }

  /** Bind a button to a simple callback. */
  function bindCallbackButton(id: string, callback: () => void): void {
    const btn = document.getElementById(id) as HTMLButtonElement | null;
    if (!btn) { logger.warn(`${id} not found in DOM`); return; }
    btn.addEventListener("click", () => {
      logger.debug(`${id} clicked`);
      callback();
    });
  }

  bindMessageButton("deployBtn", "deploy");
  bindMessageButton("generateFbootBtn", "generateFboot");
  bindCallbackButton("settingsBtn", openSettingsPanel);
  bindCallbackButton("createBlockBtn", openNewFBDialog);
  bindCallbackButton("addBlockBtn", openPalettePanel);

  const saveCurrentDiagram = (saveMode: "save" | "save-as") => {
    logger.debug(saveMode === "save" ? "Saving current diagram" : "Saving diagram as a new project");
    try {
      if (vscode) {
        const saveData = getSaveData();
        if (!saveData) {
          logger.warn("No model available for saving");
          return;
        }
        vscode.postMessage({
          type: "save-sys",
          model: saveData.model,
          nodes: saveData.nodes,
          normParams: saveData.normParams,
          saveMode,
        });
      } else {
        logger.warn("vscode.postMessage not available for save");
      }
    } catch (err) {
      logger.error("Failed to post save-sys message", err);
    }
  };

  const saveBtn = document.getElementById("saveBtn") as HTMLButtonElement | null;
  const saveMenuBtn = document.getElementById("saveMenuBtn") as HTMLButtonElement | null;
  const saveMenu = document.getElementById("saveMenu") as HTMLDivElement | null;
  const saveAsBtn = document.getElementById("saveAsBtn") as HTMLButtonElement | null;

  const setSaveMenuOpen = (open: boolean): void => {
    if (!saveMenu || !saveMenuBtn) return;
    saveMenu.hidden = !open;
    saveMenuBtn.setAttribute("aria-expanded", String(open));
  };

  saveBtn?.addEventListener("click", () => saveCurrentDiagram("save"));
  saveMenuBtn?.addEventListener("click", (event) => {
    event.stopPropagation();
    setSaveMenuOpen(saveMenu?.hidden ?? true);
  });
  saveAsBtn?.addEventListener("click", () => {
    setSaveMenuOpen(false);
    saveCurrentDiagram("save-as");
  });
  document.addEventListener("click", (event) => {
    const splitGroup = document.getElementById("saveSplitGroup");
    if (splitGroup && !splitGroup.contains(event.target as Node)) {
      setSaveMenuOpen(false);
    }
  });

  window.addEventListener("keydown", (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      setSaveMenuOpen(false);
      return;
    }
    const isSaveShortcut = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s";
      if (!isSaveShortcut) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      saveCurrentDiagram("save");
    });

    let monitoringEnabled = false;

    const monitoringBtn = document.getElementById("monitoringToggleBtn") as HTMLButtonElement | null;
    const setMonitoringEnabled = (enabled: boolean): void => {
      monitoringEnabled = enabled;
      if (monitoringBtn) {
        monitoringBtn.textContent = tr(monitoringEnabled ? "toolbar.stopMonitor" : "toolbar.monitor");
      }
    };

    if (monitoringBtn) {
      monitoringBtn.addEventListener("click", () => {
        setMonitoringEnabled(!monitoringEnabled);

        vscode?.postMessage({
          type: monitoringEnabled ? "monitoring:start" : "monitoring:stop",
        });
      });
    }

    return {
      setMonitoringEnabled,
      refreshLabels: () => {
        setMonitoringEnabled(monitoringEnabled);
        if (saveMenuBtn) {
          saveMenuBtn.title = tr("toolbar.saveAs");
          saveMenuBtn.setAttribute("aria-label", tr("toolbar.saveAs"));
        }
      },
    };
  }
