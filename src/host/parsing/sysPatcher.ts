/**
 * SYS file patcher — applies model changes to the original XML
 * preserving all untracked attributes (VersionInfo, dx1/dx2/dy,
 * Comment, Attribute.Type, Resource x/y, etc.).
 *
 * Approach:
 *  1. Parse the original .sys XML (full fidelity via fast-xml-parser)
 *  2. Walk the parsed JS tree, applying diffs from the webview model
 *  3. Serialize back to XML via XMLBuilder
 */

import * as fs from "fs";
import { XMLBuilder } from "fast-xml-parser";
import { createXmlParser } from "./xmlParserFactory";
import { SysModel, SUBAPP_INTERFACE_BLOCK } from "../../shared/models/sysModel";
import { asArray } from "../../shared/utils/arrayUtils";
import {
  isStartConnection,
  qualifyApplicationBlock,
  resolveMappedResource,
} from "../../shared/resourceMapping";

export interface NormParams {
  minX: number;
  minY: number;
  scale: number;
  offsetX: number;
  offsetY: number;
}

export interface PatchOptions {
  model: SysModel;
  nodes: Array<{ id: string; x: number; y: number }>;
  normParams?: NormParams;
}

/**
 * Read the original .sys file, apply changes from the webview model,
 * and return the patched XML string.
 */
export function patchSysFile(originalPath: string, opts: PatchOptions): string {
  const originalXml = fs.readFileSync(originalPath, "utf8");

  const parser = createXmlParser({
    commentPropName: "__comment",
    isArray: (tagName: string) => {
      const arrayTags = new Set([
        "FB", "SubApp", "Connection", "Parameter", "Attribute",
        "Device", "Resource", "Mapping", "VersionInfo",
      ]);
      return arrayTags.has(tagName);
    },
  });

  const doc = parser.parse(originalXml);
  const system = doc?.System;
  if (!system) {
    throw new Error("patchSysFile: no <System> in original XML");
  }

  const app = system.Application;
  if (!app) {
    throw new Error("patchSysFile: no <Application> in original XML");
  }

  const network =
  app.SubAppNetwork && typeof app.SubAppNetwork === "object"
    ? app.SubAppNetwork
    : {};

  // Очистка вложенных SubAppNetwork
  if (network.SubAppNetwork) {
    console.log("[patchSysFile] Removing nested SubAppNetwork");
    delete network.SubAppNetwork;
  }

  app.SubAppNetwork = network;

  const { model, nodes, normParams } = opts;

  //  Patch blocks
  const xmlBlocks = asArray(network.FB);
  const xmlBlocksByName = new Map<string, any>();
  for (const fb of xmlBlocks) {
    if (fb?.Name) xmlBlocksByName.set(fb.Name, fb);
  }

  for (const modelBlock of model.subAppNetwork.blocks) {
    // Skip START and E_RESTART system blocks - they are built-in and not persisted
    if (modelBlock.id === "START" || modelBlock.id.toUpperCase().endsWith(".START") || modelBlock.typeShort?.toUpperCase() === "E_RESTART") {
      continue;
    }

    const xmlFb = xmlBlocksByName.get(modelBlock.id);

    // Denormalize coordinates from screen to original XML scale
    const nodePos = nodes.find(n => n.id === modelBlock.id);

    if (xmlFb) {
      //  Existing block: update in-place 
      if (nodePos && normParams && normParams.scale) {
        xmlFb.x = String(Math.round(
          (nodePos.x - normParams.offsetX) / normParams.scale + normParams.minX
        ));
        xmlFb.y = String(Math.round(
          (nodePos.y - normParams.offsetY) / normParams.scale + normParams.minY
        ));
      }

      // Patch parameters
      patchParameters(xmlFb, modelBlock.parameters || []);
    } else {
      //  New block: append to SubAppNetwork 
      const newFb: any = {
        Name: modelBlock.id,
        Type: modelBlock.typeLong,
        x: "0",
        y: "0",
      };
      if (nodePos && normParams && normParams.scale) {
        newFb.x = String(Math.round(
          (nodePos.x - normParams.offsetX) / normParams.scale + normParams.minX
        ));
        newFb.y = String(Math.round(
          (nodePos.y - normParams.offsetY) / normParams.scale + normParams.minY
        ));
      }
      if (modelBlock.parameters && modelBlock.parameters.length > 0) {
        newFb.Parameter = modelBlock.parameters.map(p => {
          const param: any = { Name: p.name, Value: p.value };
          if (p.attributes && p.attributes.length > 0) {
            param.Attribute = p.attributes.map(a => ({ Name: a.name, Value: a.value }));
          }
          return param;
        });
      }
      xmlBlocks.push(newFb);
    }
  }

  // Remove blocks that were deleted from the model
  const modelBlockIds = new Set(model.subAppNetwork.blocks.map(b => b.id));
  const survivingBlocks = xmlBlocks.filter((fb: any) => modelBlockIds.has(fb.Name));
  network.FB = survivingBlocks.length > 0 ? survivingBlocks : undefined;

  // Patch connections 
  patchConnections(network, model);

  // Patch mappings 
  // Build set of model mapping keys (From values)
  const modelMappingFroms = new Set(model.mappings.map(m => m.fbInstance));

  // Start from XML mappings, remove deleted, add new
  let xmlMappings = asArray(system.Mapping);
  xmlMappings = xmlMappings.filter((m: any) => modelMappingFroms.has(m.From));

  const existingFroms = new Set(xmlMappings.map((m: any) => m.From));
  for (const mapping of model.mappings) {
    if (!existingFroms.has(mapping.fbInstance)) {
      xmlMappings.push({
        From: mapping.fbInstance,
        To: mapping.target || `${mapping.device}.${mapping.resource}`,
      });
    }
  }
  system.Mapping = xmlMappings.length > 0 ? xmlMappings : undefined;

  patchResourceConnections(system, model);

  const builder = new XMLBuilder({
    ignoreAttributes: false,
    attributeNamePrefix: "",
    format: true,
    indentBy: "\t",
    suppressEmptyNode: true,
    suppressBooleanAttributes: false,
    commentPropName: "__comment",
    processEntities: true,
  });

  // Produce XML string with declaration
  let xml: string = builder.build(doc);

  // Ensure XML declaration at top
  if (!xml.startsWith("<?xml")) {
    xml = `<?xml version="1.0" encoding="UTF-8"?>\n` + xml;
  }

  return xml;
}



function patchParameters(xmlFb: any, modelParams: Array<{
  fbName: string;
  name: string;
  value: string;
  attributes?: Array<{ name: string; value: string }>;
}>): void {
  const existing = asArray(xmlFb.Parameter);
  const existingByName = new Map<string, any>();
  for (const p of existing) {
    if (p?.Name) existingByName.set(p.Name, p);
  }

  for (const mp of modelParams) {
    const xmlParam = existingByName.get(mp.name);
    if (xmlParam) {
      // Update value (preserves Comment and other attrs)
      xmlParam.Value = mp.value;

      // Patch OPC attributes
      patchOpcAttributes(xmlParam, mp.attributes || []);
    } else {
      // New parameter
      const newParam: any = { Name: mp.name, Value: mp.value };
      if (mp.attributes && mp.attributes.length > 0) {
        newParam.Attribute = mp.attributes.map(a => ({ Name: a.name, Value: a.value }));
      }
      existing.push(newParam);
    }
  }

  xmlFb.Parameter = existing.length > 0 ? existing : undefined;
}

function patchOpcAttributes(xmlParam: any, modelAttrs: Array<{ name: string; value: string }>): void {
  const existing = asArray(xmlParam.Attribute);

  // Check if model has OpcMapping
  const xmlOpcIdx = existing.findIndex((a: any) => a.Name === "OpcMapping");

  const opcAttr = modelAttrs.find(a => a.name === "OpcMapping");

  if (opcAttr) {
    // Model has OpcMapping attribute — add or update
    if (xmlOpcIdx !== -1) {
      existing[xmlOpcIdx] = { ...existing[xmlOpcIdx], Value: String(opcAttr.value) };
    } else {
      existing.push({ Name: "OpcMapping", Value: String(opcAttr.value) });
    }
  }

  xmlParam.Attribute = existing.length > 0 ? existing : undefined;
}



function formatEndpoint(block: string, port: string): string {
  if (block === SUBAPP_INTERFACE_BLOCK) return port;
  return `${block}.${port}`;
}

function updateConnectionContainer(
  network: any,
  containerName: "EventConnections" | "DataConnections",
  connections: any[],
): void {
  if (connections.length > 0) {
    if (
      !network[containerName] ||
      typeof network[containerName] !== "object"
    ) {
      network[containerName] = {};
    }
    network[containerName].Connection = connections;
    return;
  }

  const container = network[containerName];
  if (!container) return;
  if (typeof container !== "object") {
    delete network[containerName];
    return;
  }

  delete container.Connection;
  const hasMetadata = Object.values(container).some(
    value => value !== undefined && value !== null,
  );
  if (!hasMetadata) {
    delete network[containerName];
  }
}

function patchConnections(network: any, model: SysModel): void {
  let xmlConnections = asArray(network.EventConnections?.Connection || []);

  // START-связи должны находиться только в Resource.
  xmlConnections = xmlConnections.filter((c: any) => {
    const source = c.Source || "";
    return !source.startsWith("START.") && !source.includes(".START.");
  });

  // Добавляем только не-START EventConnections из модели.
  const modelConnections = (model.subAppNetwork.connections || [])
    .filter(c => {
      const fromBlock = c.fromBlock || "";
      return c.type === "event" &&
        fromBlock !== "START" &&
        !fromBlock.toUpperCase().endsWith(".START");
    })
    .map(c => ({
      Source: formatEndpoint(c.fromBlock, c.fromPort),
      Destination: formatEndpoint(c.toBlock, c.toPort),
    }));

  // Удаляем отсутствующие в модели связи и дубликаты.
  const modelEventKeys = new Set(modelConnections.map(c => `${c.Source}->${c.Destination}`));
  const seenEventKeys = new Set<string>();
  xmlConnections = xmlConnections.filter((connection: any) => {
    const key = `${connection.Source}->${connection.Destination}`;
    if (!modelEventKeys.has(key) || seenEventKeys.has(key)) return false;
    seenEventKeys.add(key);
    return true;
  });

  // Дедупликация
  const existingKeys = new Set(xmlConnections.map((c: any) => `${c.Source}->${c.Destination}`));
  for (const conn of modelConnections) {
    const key = `${conn.Source}->${conn.Destination}`;
    if (!existingKeys.has(key)) {
      xmlConnections.push(conn);
      existingKeys.add(key);
    }
  }

  updateConnectionContainer(network, "EventConnections", xmlConnections);

  let xmlDataConnections = asArray(network.DataConnections?.Connection || []);
  const modelDataConnections = (model.subAppNetwork.connections || [])
    .filter(c => {
      const fromBlock = c.fromBlock || "";
      return c.type === "data" &&
        fromBlock !== "START" &&
        !fromBlock.toUpperCase().endsWith(".START");
    })
    .map(c => ({
      Source: formatEndpoint(c.fromBlock, c.fromPort),
      Destination: formatEndpoint(c.toBlock, c.toPort),
    }));

  // Для DataConnections применяем те же правила сохранения.
  const modelDataKeys = new Set(modelDataConnections.map(c => `${c.Source}->${c.Destination}`));
  const seenDataKeys = new Set<string>();
  xmlDataConnections = xmlDataConnections.filter((c: any) => {
    const key = `${c.Source}->${c.Destination}`;
    if (!modelDataKeys.has(key) || seenDataKeys.has(key)) return false;
    seenDataKeys.add(key);
    return true;
  });

  const existingDataKeys = new Set(
    xmlDataConnections.map((c: any) => `${c.Source}->${c.Destination}`),
  );
  for (const connection of modelDataConnections) {
    const key = `${connection.Source}->${connection.Destination}`;
    if (!existingDataKeys.has(key)) {
      xmlDataConnections.push(connection);
      existingDataKeys.add(key);
    }
  }

  updateConnectionContainer(network, "DataConnections", xmlDataConnections);
}

function patchResourceConnections(system: any, model: SysModel): void {
  const startConnectionsByResource = new Map<string, Array<{
    Source: string;
    Destination: string;
  }>>();

  // Для удаления последней START-связи учитываем каждый Resource.
  for (const device of model.devices || []) {
    for (const resource of device.resources || []) {
      startConnectionsByResource.set(`${device.name}.${resource.name}`, []);
    }
  }

  // Учитываем новое и старое место хранения START.
  const allModelConnections = [
    ...(model.subAppNetwork.connections || []),
    ...(model.devices || []).flatMap(device =>
      (device.resources || []).flatMap(resource => resource.connections || []),
    ),
  ];

  // Mapping целевого FB определяет Resource для сохранения.
  for (const connection of allModelConnections) {
    if (!isStartConnection(connection)) continue;
    if (!connection.fromPort || !connection.toPort) {
      throw new Error("START connection has an empty source or destination port");
    }

    const mapped = resolveMappedResource(model, connection.toBlock);
    const resourceKey = `${mapped.device.name}.${mapped.resource.name}`;
    const xmlConnection = {
      Source: `START.${connection.fromPort}`,
      Destination: `${qualifyApplicationBlock(
        model.applicationName,
        connection.toBlock,
      )}.${connection.toPort}`,
    };
    const resourceConnections = startConnectionsByResource.get(resourceKey);
    if (!resourceConnections) {
      throw new Error(`Cannot save START connection to missing Resource "${resourceKey}"`);
    }

    const connectionKey = `${xmlConnection.Source}->${xmlConnection.Destination}`;
    if (!resourceConnections.some(item =>
      `${item.Source}->${item.Destination}` === connectionKey
    )) {
      resourceConnections.push(xmlConnection);
    }
  }

  const xmlDevices = asArray(system.Device);
  for (const modelDevice of model.devices || []) {
    const xmlDevice = xmlDevices.find((item: any) => item?.Name === modelDevice.name);
    if (!xmlDevice) {
      throw new Error(`Cannot save START connections: Device "${modelDevice.name}" not found in XML`);
    }

    const xmlResources = asArray(xmlDevice.Resource);
    for (const modelResource of modelDevice.resources || []) {
      const resourceKey = `${modelDevice.name}.${modelResource.name}`;
      const xmlResource = xmlResources.find((item: any) => item?.Name === modelResource.name);
      if (!xmlResource) {
        throw new Error(`Cannot save START connections: Resource "${resourceKey}" not found in XML`);
      }

      const eventConnections = xmlResource.FBNetwork?.EventConnections;
      const existingConnections = asArray(eventConnections?.Connection || []);
      const startConnections = startConnectionsByResource.get(resourceKey) || [];
      const startConnectionsByKey = new Map(
        startConnections.map(connection => [
          `${connection.Source}->${connection.Destination}`,
          connection,
        ]),
      );
      const addedStartKeys = new Set<string>();
      const xmlConnections: any[] = [];

      // Сохраняем порядок и дополнительные XML-атрибуты существующих связей.
      for (const connection of existingConnections) {
        const source = String(connection?.Source || "");
        const sourceUpper = source.toUpperCase();
        const isStart =
          sourceUpper.startsWith("START.") ||
          sourceUpper.includes(".START.");
        if (!isStart) {
          xmlConnections.push(connection);
          continue;
        }

        const sourcePort = source.split(".").pop();
        const key = `START.${sourcePort}->${connection.Destination}`;
        if (startConnectionsByKey.has(key) && !addedStartKeys.has(key)) {
          xmlConnections.push(connection);
          addedStartKeys.add(key);
        }
      }

      for (const [key, connection] of startConnectionsByKey) {
        if (!addedStartKeys.has(key)) {
          xmlConnections.push(connection);
        }
      }

      if (xmlConnections.length > 0) {
        if (!xmlResource.FBNetwork) xmlResource.FBNetwork = {};
        if (!xmlResource.FBNetwork.EventConnections) {
          xmlResource.FBNetwork.EventConnections = {};
        }
        xmlResource.FBNetwork.EventConnections.Connection = xmlConnections;
      } else if (eventConnections) {
        delete eventConnections.Connection;
        if (Object.keys(eventConnections).length === 0) {
          delete xmlResource.FBNetwork.EventConnections;
        }
      }
    }
  }
}