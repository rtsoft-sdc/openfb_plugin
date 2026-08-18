import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { patchSysFile } from "../parsing/sysPatcher";
import type { WebviewMessage, MessageContext } from "../messageRouter";
import { readSettingsFromVsCodeConfig } from "../settingsManager";
import { t } from "../../shared/i18n";
import { validateStartConnectionMappings } from "../../shared/resourceMapping";

export async function handleSaveSys(
  m: WebviewMessage & { type: "save-sys" },
  ctx: MessageContext,
): Promise<boolean> {
  try {
    if (!m.model) {
      ctx.logger.warn("save-sys: no model in message");
      ctx.panel.webview.postMessage({
        type: "save-sys-result",
        payload: {
          success: false,
          error: t(readSettingsFromVsCodeConfig().uiLanguage, "saveSys.noModel"),
        },
      });
      return true;
    }

    // Подготавливаем отдельную модель, не меняя активное состояние до записи.
    const updatedModel = structuredClone(m.model);
    const nodes: Array<{ id: string; x: number; y: number }> = m.nodes || [];
    const normParams = m.normParams;
    const requestedTargetPath = m.targetPath?.trim();
    const targetUri = requestedTargetPath ? vscode.Uri.file(requestedTargetPath) : undefined;
    const saveMode = m.saveMode ?? "save-as";
    let saveUri = targetUri || ctx.uri;

    if (!requestedTargetPath && saveMode === "save-as") {
      const selected = await vscode.window.showSaveDialog({
        defaultUri: ctx.uri,
        filters: { "IEC 61499 System": ["sys"] },
        saveLabel: "Save",
        title: "Save SYS As",
      });
      if (!selected) {
        ctx.logger.info("Save cancelled by user");
        return true;
      }
      saveUri = selected;
    }

    const savePath = saveUri.fsPath;
    const sourcePath = ctx.uri.fsPath || savePath;
    const nodePositionMap = new Map(nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
    for (const block of updatedModel.subAppNetwork?.blocks || []) {
      const pos = nodePositionMap.get(block.id);
      if (pos) {
        block.x = pos.x;
        block.y = pos.y;
      }
    }

    // START нельзя автоматически направлять в первый Resource.
    validateStartConnectionMappings(updatedModel);

    // Ensure all blocks have a mapping entry.
    const appName = updatedModel.applicationName || "App";
    if (updatedModel.subAppNetwork?.blocks && updatedModel.devices?.length > 0) {
      const mappings = updatedModel.mappings || [];
      const mappedInstances = new Set(mappings.map((mp) => mp.fbInstance));
      const defaultDevice = updatedModel.devices[0].name || "FORTE_PC";
      const defaultResource =
        updatedModel.devices[0].resources?.[0]?.name || "EMB_RES";

      for (const block of updatedModel.subAppNetwork.blocks) {
        const qualifiedName = `${appName}.${block.id}`;
        if (!mappedInstances.has(qualifiedName)) {
          mappings.push({
            fbInstance: qualifiedName,
            device: defaultDevice,
            resource: defaultResource,
          });
          ctx.logger.info(
            `Auto-mapped new block "${qualifiedName}" -> ${defaultDevice}.${defaultResource}`,
          );
        }
      }

      updatedModel.mappings = mappings;
    }

    const xml = patchSysFile(sourcePath, {
      model: updatedModel,
      nodes,
      normParams,
    });

    const parentDir = path.dirname(savePath);
    if (parentDir && !fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true });
    }

    fs.writeFileSync(savePath, xml, "utf8");

    const currentPath = path.resolve(ctx.uri.fsPath);
    const targetPath = path.resolve(savePath);
    const isNewProjectPath = process.platform === "win32"
      ? targetPath.toLowerCase() !== currentPath.toLowerCase()
      : targetPath !== currentPath;

    // Активный контекст меняем только после успешной записи и загрузки.
    if (isNewProjectPath) {
      await ctx.switchProject(saveUri);
    } else {
      ctx.shared.model = updatedModel;
    }

    const panelTitle = path.parse(savePath).name;
    ctx.uri = saveUri;
    ctx.basePanelTitle = panelTitle;
    ctx.panel.title = panelTitle;

    if (isNewProjectPath) {
      await ctx.panel.webview.postMessage({
        type: "load-diagram",
        payload: ctx.shared.model,
        fbTypes: Array.from(ctx.shared.fbTypeMap.entries()),
      });
    }

    ctx.logger.info("SYS file saved to", savePath);

    vscode.window.showInformationMessage(
      t(readSettingsFromVsCodeConfig().uiLanguage, "saveSys.saved", {
        path: savePath,
      }),
    );

    ctx.panel.webview.postMessage({
      type: "save-sys-result",
      payload: {
        success: true,
        filePath: savePath,
      },
    });
  } catch (err) {
    ctx.logger.error("Failed to save SYS file", err);
    vscode.window.showErrorMessage(
      t(readSettingsFromVsCodeConfig().uiLanguage, "saveSys.saveFailed", {
        error: String(err),
      }),
    );
    ctx.panel.webview.postMessage({
      type: "save-sys-result",
      payload: {
        success: false,
        error: String(err),
      },
    });
  }

  return true;
}
