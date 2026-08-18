/**
 * Panel utilities — port section builder and re-exports.
 */

import { buildCollapsibleSectionHtml } from "./components/collapsible";
import { tr } from "../i18nService";
export type { CollapsibleSectionOptions } from "./components/collapsible";
export { buildCollapsibleSectionHtml } from "./components/collapsible";

export interface PortBuilderOptions {
  nodeId: string;
  sectionIdSuffix: string;
  title: string;
  toggleTitle: string;
  ports: any[];
  nodeParamMap: Map<string, string>;
  opcMappingSet?: Set<string>;
  showValueWhenTruthyOnly: boolean;
  portColorMap: (port: any) => string;
  textMutedColor: string;
  /** When true, render editable <input> for data input values and enabled OPC checkboxes */
  editable?: boolean;
  monitoringEnabled?: boolean;
}

const WATCH_ICON = `<svg class="monitor-control-icon" viewBox="0 0 16 16" aria-hidden="true">
  <path d="M2.5 8.5 4 3.5h2l1 5M13.5 8.5 12 3.5h-2l-1 5M6.5 7.5h3"/>
  <circle cx="4.5" cy="10.5" r="3"/><circle cx="11.5" cy="10.5" r="3"/>
</svg>`;

const FORCE_ICON = `<svg class="monitor-control-icon" viewBox="0 0 16 16" aria-hidden="true">
  <path d="M3 11.5V14h2.5L13 6.5 10.5 4 3 11.5Z"/>
  <path d="m9.75 4.75 2.5 2.5"/>
</svg>`;

const TRIGGER_ICON = `<svg class="monitor-control-icon monitor-trigger-icon" viewBox="0 0 16 16" aria-hidden="true">
  <path d="M9 1 3.5 9h4L7 15l5.5-8h-4L9 1Z"/>
</svg>`;

export function buildPortSectionHtml(options: PortBuilderOptions): string {
  const {
    nodeId,
    sectionIdSuffix,
    title,
    toggleTitle,
    ports,
    nodeParamMap,
    opcMappingSet,
    showValueWhenTruthyOnly,
    portColorMap,
    textMutedColor,
    editable = false,
    monitoringEnabled = false,
  } = options;

  if (ports.length === 0) return "";

  const sectionId = `node-${nodeId}-${sectionIdSuffix}`;
  let contentHtml = "";

  for (const port of ports) {
    const portColor = portColorMap(port);
    const paramValue = nodeParamMap.get(port.name);
    const portType = (port as any).type
      ? ` <span class="port-type-annotation" style="color: ${textMutedColor};">(${(port as any).type})</span>`
      : "";

    contentHtml += '<div class="sidepanel-item sidepanel-port-item">';
    contentHtml += '<div class="sidepanel-port-main">';
    contentHtml += `<span class="sidepanel-label"><span class="port-dot" style="background-color: ${portColor}"></span>${port.name}${portType}</span>`;

    // Editable input for data input ports, read-only span for others
    const isDataInput = port.kind === "data" && port.direction === "input";
    if (editable && isDataInput) {
      const val = paramValue ?? "";
      const portDataType = (port as any).type || "";
      contentHtml += `<input type="text" class="param-value-input" data-node-id="${nodeId}" data-port-name="${port.name}" data-port-type="${portDataType}" value="${val.replace(/"/g, '&quot;')}" />`;
    } else if (showValueWhenTruthyOnly ? !!paramValue : paramValue !== undefined) {
      const displayValue = paramValue ? `= ${paramValue}` : "";
      if (displayValue) {
        contentHtml += `<span class="sidepanel-value">${displayValue}</span>`;
      }
    }

    // OPC Mapping checkbox for data input ports
    if (opcMappingSet && isDataInput) {
      const checked = opcMappingSet.has(port.name) ? "checked" : "";
      const disabledAttr = editable ? "" : "disabled";
      contentHtml += `<label class="opc-mapping-label" title="OPC UA Mapping" style="margin-left: auto;"><input type="checkbox" class="opc-mapping-checkbox" data-node-id="${nodeId}" data-port-name="${port.name}" ${checked} ${disabledAttr} /> OPC</label>`;
    }

    const showMonitoring = monitoringEnabled && nodeId !== "START";
    if (showMonitoring && !isDataInput) {
      contentHtml += `<div class="monitor-port-actions">`;
      if (port.kind === "event" && port.direction === "input") {
        contentHtml += `<button type="button" class="monitor-icon-btn monitor-trigger-btn" data-node-id="${nodeId}" data-port-name="${port.name}" title="${tr("monitoring.triggerTooltip")}" aria-label="${tr("monitoring.triggerTooltip")}">${TRIGGER_ICON}</button>`;
      }
      contentHtml += `<button type="button" class="monitor-icon-btn monitor-watch-btn" data-node-id="${nodeId}" data-port-name="${port.name}" title="${tr("monitoring.watchTooltip")}" aria-label="${tr("monitoring.watchTooltip")}">${WATCH_ICON}</button>`;
      contentHtml += `</div>`;
    }
    contentHtml += `</div>`;

    if (showMonitoring && isDataInput) {
      contentHtml += `<div class="monitor-control-row monitor-control-row--data">`;
      contentHtml += `<span class="monitor-control-label">${tr("monitoring.label")}</span>`;
      contentHtml += `<input type="text" class="monitor-force-input" placeholder="${tr("monitoring.forcePlaceholder")}" data-node-id="${nodeId}" data-port-name="${port.name}" />`;
      contentHtml += `<button type="button" class="monitor-icon-btn monitor-force-btn" data-node-id="${nodeId}" data-port-name="${port.name}" title="${tr("monitoring.forceTooltip")}" aria-label="${tr("monitoring.forceTooltip")}">${FORCE_ICON}</button>`;
      contentHtml += `<button type="button" class="monitor-icon-btn monitor-watch-btn" data-node-id="${nodeId}" data-port-name="${port.name}" title="${tr("monitoring.watchTooltip")}" aria-label="${tr("monitoring.watchTooltip")}">${WATCH_ICON}</button>`;
      contentHtml += `</div>`;
    }
    contentHtml += "</div>";
  }

  return buildCollapsibleSectionHtml({
    sectionId,
    title,
    toggleTitle,
    containerClass: "sidepanel-ports-container",
    itemsCount: ports.length,
    contentHtml,
    wrapperClass: "sidepanel-section",
    buttonClass: "device-toggle side-toggle",
    expandedByDefault: true,
  });
}
