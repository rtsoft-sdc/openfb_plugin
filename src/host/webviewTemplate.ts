import * as vscode from "vscode";
import { getLogger } from "./logging";
import { EXTENSION_COLORS } from "../shared/colorScheme";
import { buildLayoutStyles } from "./webviewStyles/layoutStyles";
import { buildModalStyles } from "./webviewStyles/modalStyles";
import { buildComponentStyles } from "./webviewStyles/componentStyles";
import { t } from "../shared/i18n";
import type { UiLanguage } from "../shared/pluginSettings";

/**
 * Generate the full HTML document for the webview panel.
 * Contains all CSS styles and the skeleton DOM structure.
 */
export function getWebviewHtml(webview: vscode.Webview, extUri: vscode.Uri, language: UiLanguage): string {
  const logger = getLogger();
  const scriptUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extUri, "out", "webview", "main.js"),
  );

  logger.debug("Script URI", scriptUri.toString());

  return `
<!DOCTYPE html>
<html data-lang="${language}">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; script-src ${webview.cspSource}; style-src 'unsafe-inline';">
  <style>
${buildStyles()}
  </style>
</head>
<body>
${buildBodyHtml(scriptUri, language)}
</body>
</html>`;
}

function buildStyles(): string {
  return [
    buildLayoutStyles(),
    buildModalStyles(),
    buildComponentStyles(),
  ].join("\n");
}

function buildBodyHtml(scriptUri: vscode.Uri, language: UiLanguage): string {
  const tr = (key: string) => t(language, key);
  return `
  <div id="toolbar">
    <div id="saveSplitGroup" class="toolbar-save-group toolbar-group">
      <button id="saveBtn">&#128190; <span id="saveBtnLabel">${tr("toolbar.save")}</span></button>
      <button id="saveMenuBtn" aria-haspopup="menu" aria-expanded="false" aria-label="${tr("toolbar.saveAs")}" title="${tr("toolbar.saveAs")}">▾</button>
      <div id="saveMenu" class="toolbar-save-menu" role="menu" hidden>
        <button id="saveAsBtn" role="menuitem"><span id="saveAsBtnLabel">${tr("toolbar.saveAs")}</span>…</button>
      </div>
    </div>
    <div class="toolbar-middle">
      <div class="toolbar-create-group toolbar-group">
        <button id="createBlockBtn">${tr("toolbar.createFb")}</button>
        <button id="addBlockBtn">${tr("toolbar.addFb")}</button>
      </div>
      <div class="toolbar-actions-group toolbar-group">
        <button id="generateFbootBtn">${tr("toolbar.generateFboot")}</button>
        <button id="deployBtn">${tr("toolbar.deploy")}</button>
        <button id="monitoringToggleBtn">${tr("toolbar.monitor")}</button>
      </div>
    </div>
    <div class="toolbar-right toolbar-group">
      <button id="settingsBtn" title="${tr("toolbar.settingsTooltip")}" aria-label="${tr("toolbar.settings")}">⚙</button>
    </div>
  </div>
  
  <div id="left-sidepanel">
    <div id="left-sidepanel-header">${tr("panel.typeLibrary.title")}</div>
    <div id="left-sidepanel-content">
      <div class="sidepanel-empty">${tr("panel.typeLibrary.closed")}</div>
    </div>
  </div>
  
  <canvas id="canvas"></canvas>
  
  <div id="sidepanel">
    <div id="sidepanel-tabs">
      <button id="tab-devices" class="sidepanel-tab active">${tr("panel.devices.title")}</button>
      <button id="tab-blockinfo" class="sidepanel-tab">${tr("panel.blockInfo.title")}</button>
    </div>
    <div id="sidepanel-header">${tr("panel.devices.title")}</div>
    <div id="sidepanel-content">
      <div class="sidepanel-empty">${tr("panel.devices.empty")}</div>
    </div>
  </div>
  
  <div id="settings-modal" class="modal-overlay">
    <div class="modal-content">
      <div id="settings-modal-header"></div>
      <div id="settings-modal-body"></div>
    </div>
  </div>

  <div id="newfb-modal" class="modal-overlay">
    <div class="modal-content">
      <div id="newfb-modal-header"></div>
      <div id="newfb-modal-body"></div>
    </div>
  </div>
  
  <script type="module" src="${scriptUri}"></script>`;
}
