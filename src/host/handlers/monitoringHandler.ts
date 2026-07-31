import * as net from "net";
import * as vscode from "vscode";
import {
  buildPacket,
  parseResponse,
  detectXmlError,
  buildAddWatchRequest,
  buildDeleteWatchRequest,
  buildReadWatchesRequest,
  buildForceValueRequest,
  buildTriggerEventRequest,
  parseWatchesResponse,
} from "../deploy/protocol";
import { readSettingsFromVsCodeConfig } from "../settingsManager";
import type { Logger } from "../logging";
import type { SysModel } from "../../shared/models/sysModel";
import { t } from "../../shared/i18n";

const POLLING_INTERVAL_MS = 500;

export class MonitoringSession {
  private socket?: net.Socket;
  private requestId = 1;
  private pollTimer?: NodeJS.Timeout;
  private pollInProgress = false;
  private pollingErrorHandled = false;
  private watched = new Map<string, { resource: string; source: string }>();
  private sendQueue = Promise.resolve();

  constructor(
    private readonly panel: vscode.WebviewPanel,
    private readonly getModel: () => SysModel | undefined,
    private readonly logger: Logger,
  ) {}

  async start(): Promise<void> {
    if (this.socket) return;

    this.pollingErrorHandled = false;
    const settings = readSettingsFromVsCodeConfig();
    const socket = new net.Socket();
    this.socket = socket;

    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("error", reject);
        socket.connect(settings.deploy.port, settings.deploy.host, () => {
          socket.removeListener("error", reject);
          resolve();
        });
      });
    } catch (err) {
      socket.destroy();
      this.socket = undefined;
      this.handleError(err);
      return;
    }

    this.pollTimer = setInterval(() => {
      void this.pollWatches();
    }, POLLING_INTERVAL_MS);

    this.panel.webview.postMessage({ type: "monitoring:started" });
    this.logger.info(`Monitoring started (${POLLING_INTERVAL_MS}ms polling)`);
  }

  async stop(): Promise<void> {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = undefined;

    try {
      this.socket?.destroy();
    } catch {}
    this.socket = undefined;
    this.watched.clear();

    try {
      this.panel.webview.postMessage({ type: "monitoring:stopped" });
    } catch {
      // Panel can already be disposed.
    }
    this.logger.info("Monitoring stopped");
  }

  async addWatch(nodeId: string, portName: string): Promise<void> {
    await this.start();

    const key = `${nodeId}.${portName}`;

    if (!this.socket) {
      return;
    }

    try {
      const target = this.resolveTarget(nodeId, portName);
      if (this.watched.has(key)) {
        this.panel.webview.postMessage({ type: "monitoring:watch-added", portId: key });
        return;
      }

      await this.enqueueSend(
        target.resource,
        buildAddWatchRequest(this.nextId(), target.source),
      );
      this.watched.set(key, target);
      this.logger.info(`Watch enabled: ${key} (resource: ${target.resource})`);
      this.panel.webview.postMessage({ type: "monitoring:watch-added", portId: key });
    } catch (err) {
      this.notifyWatchError(key, "add", err);
    }
  }

  async deleteWatch(nodeId: string, portName: string): Promise<void> {
    const key = `${nodeId}.${portName}`;
    const target = this.watched.get(key);
    if (!target) {
      this.panel.webview.postMessage({ type: "monitoring:watch-deleted", portId: key });
      return;
    }

    try {
      await this.enqueueSend(target.resource, buildDeleteWatchRequest(this.nextId(), target.source));
      this.watched.delete(key);
      this.logger.info(`Watch disabled: ${key} (resource: ${target.resource})`);
      this.panel.webview.postMessage({ type: "monitoring:watch-deleted", portId: key });
    } catch (err) {
      this.notifyWatchError(key, "delete", err);
    }
  }

  async forceValue(nodeId: string, portName: string, value: string, force: boolean): Promise<void> {
    await this.start();
    const target = this.resolveTarget(nodeId, portName);
    await this.enqueueSend(target.resource, buildForceValueRequest(this.nextId(), value, target.source, force));
  }

  async triggerEvent(nodeId: string, portName: string): Promise<void> {
    await this.start();
    const target = this.resolveTarget(nodeId, portName);
    await this.enqueueSend(target.resource, buildTriggerEventRequest(this.nextId(), target.source));
  }

  private async readWatches(): Promise<void> {
    if (!this.socket || this.watched.size === 0) return;

    const xml = await this.enqueueSend("", buildReadWatchesRequest(this.nextId()));
    const values = parseWatchesResponse(xml);

    this.panel.webview.postMessage({
      type: "monitoring:values",
      payload: { values },
    });
  }

  private async pollWatches(): Promise<void> {
    if (this.pollInProgress) return;

    this.pollInProgress = true;
    try {
      await this.readWatches();
    } catch (err) {
      this.postError(err);
    } finally {
      this.pollInProgress = false;
    }
  }

  private resolveTarget(nodeId: string, portName: string): { resource: string; source: string } {
    const model = this.getModel();
    if (!model) throw new Error("No SYS model loaded");

    const qualifiedFb = nodeId.includes(".") ? nodeId : `${model.applicationName}.${nodeId}`;
    const mapping = model.mappings.find(
      (m) => m.fbInstance === qualifiedFb || m.fbInstance.endsWith(`.${nodeId}`),
    );

    if (!mapping) {
      throw new Error(`No mapping for ${nodeId}. Save and deploy the SYS first.`);
    }

    return {
      resource: mapping.resource,
      source: `${mapping.fbInstance}.${portName}`,
    };
  }

  private enqueueSend(resource: string, xml: string): Promise<string> {
    const job = this.sendQueue.then(() => this.send(resource, xml));
    this.sendQueue = job.then(() => undefined, () => undefined);
    return job;
  }

  private async send(resource: string, xml: string): Promise<string> {
    if (!this.socket) throw new Error("Monitoring socket is not connected");

    const socket = this.socket;
    const packet = buildPacket(resource, xml);
    socket.write(packet);

    const response = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let totalLen = 0;

      const cleanup = () => {
        clearTimeout(timer);
        socket.removeListener("data", onData);
        socket.removeListener("error", onError);
      };

      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("Timeout waiting for monitoring response"));
      }, 5000);

      const onError = (err: Error) => {
        cleanup();
        reject(err);
      };

      const onData = (chunk: Buffer) => {
        chunks.push(chunk);
        totalLen += chunk.length;

        const buf = Buffer.concat(chunks, totalLen);
        if (buf.length < 3) return;

        const lenXml = buf.readUInt16BE(1);
        if (buf.length < 3 + lenXml) return;

        cleanup();
        resolve(parseResponse(buf.slice(0, 3 + lenXml)));
      };

      socket.on("data", onData);
      socket.on("error", onError);
    });

    const error = detectXmlError(response);
    if (error.isError) throw new Error(error.message || response);

    const requestId = xml.match(/<Request\b[^>]*\bID\s*=\s*"([^"]+)"/i)?.[1];
    const responseId = response.match(/<Response\b[^>]*\bID\s*=\s*"([^"]+)"/i)?.[1];
    if (!requestId || responseId !== requestId) {
      throw new Error(`Monitoring response ID mismatch: expected ${requestId ?? "unknown"}, received ${responseId ?? "missing"}`);
    }

    return response;
  }

  private nextId(): number {
    return this.requestId++;
  }

  private getErrorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  private notifyWatchError(portId: string, operation: "add" | "delete", err: unknown): void {
    const language = readSettingsFromVsCodeConfig().uiLanguage;
    const message = t(
      language,
      operation === "add" ? "monitoring.enableFailed" : "monitoring.disableFailed",
      { portId, error: this.getErrorMessage(err) },
    );
    this.logger.error(message, err);
    this.panel.webview.postMessage({
      type: "monitoring:error",
      portId,
      operation,
      error: message,
    });
    void vscode.window.showErrorMessage(message);
    this.pollingErrorHandled = true;
    void this.stop().catch((stopError) => {
      this.logger.error("Failed to stop monitoring after watch error", stopError);
    });
  }

  private handleError(err: unknown): void {
    if (this.pollingErrorHandled) return;

    this.pollingErrorHandled = true;
    this.logger.error("Monitoring error", err);
    const message = this.getErrorMessage(err);
    try {
      this.panel.webview.postMessage({ type: "monitoring:error", error: message });
    } catch {
      // Panel can already be disposed.
    }
    void vscode.window.showErrorMessage(t(
      readSettingsFromVsCodeConfig().uiLanguage,
      "monitoring.stoppedWithError",
      { error: message },
    ));
    void this.stop().catch((stopError) => {
      this.logger.error("Failed to stop monitoring after polling error", stopError);
    });
  }

  private postError(err: unknown): void {
    this.handleError(err);
  }
}
