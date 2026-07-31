import {
  SysConnection,
  SysDevice,
  SysModel,
  SysResource,
} from "./models/sysModel";

export interface MappedResource {
  device: SysDevice;
  resource: SysResource;
  qualifiedBlock: string;
}

export function isStartConnection(connection: SysConnection): boolean {
  const fromBlock = (connection.fromBlock || "").toUpperCase();
  return fromBlock === "START" || fromBlock.endsWith(".START");
}

export function qualifyApplicationBlock(
  applicationName: string,
  blockName: string,
): string {
  if (!applicationName || blockName.includes(".")) return blockName;
  return `${applicationName}.${blockName}`;
}

export function resolveMappedResource(
  model: SysModel,
  blockName: string,
): MappedResource {
  const qualifiedBlock = qualifyApplicationBlock(model.applicationName, blockName);
  const mappings = (model.mappings || []).filter(
    mapping =>
      mapping.fbInstance === blockName ||
      mapping.fbInstance === qualifiedBlock,
  );

  if (mappings.length === 0) {
    throw new Error(
      `START connection target "${qualifiedBlock}" has no Mapping`,
    );
  }

  const targets = new Map(
    mappings.map(mapping => [
      `${mapping.device}.${mapping.resource}`,
      mapping,
    ]),
  );
  if (targets.size !== 1) {
    throw new Error(
      `START connection target "${qualifiedBlock}" has ambiguous Mapping: ${[
        ...targets.keys(),
      ].join(", ")}`,
    );
  }

  const mapping = [...targets.values()][0];
  if (!mapping.device || !mapping.resource) {
    throw new Error(
      `Mapping for "${qualifiedBlock}" does not specify both Device and Resource`,
    );
  }

  const device = (model.devices || []).find(
    item => item.name === mapping.device,
  );
  if (!device) {
    throw new Error(
      `Mapping for "${qualifiedBlock}" points to missing Device "${mapping.device}"`,
    );
  }

  const resource = (device.resources || []).find(
    item => item.name === mapping.resource,
  );
  if (!resource) {
    throw new Error(
      `Mapping for "${qualifiedBlock}" points to missing Resource "${mapping.device}.${mapping.resource}"`,
    );
  }

  return { device, resource, qualifiedBlock };
}

function isSameStartConnection(
  model: SysModel,
  connection: SysConnection,
  expected: SysConnection,
): boolean {
  return isStartConnection(connection) &&
    connection.fromPort === expected.fromPort &&
    qualifyApplicationBlock(model.applicationName, connection.toBlock) === expected.toBlock &&
    connection.toPort === expected.toPort;
}

export function updateStartConnection(
  model: SysModel,
  connection: SysConnection,
  operation: "add" | "remove",
): SysModel {
  const mapped = resolveMappedResource(model, connection.toBlock);
  const normalizedConnection: SysConnection = {
    ...connection,
    fromBlock: "START",
    toBlock: mapped.qualifiedBlock,
    type: "event",
  };

  const devices = model.devices.map(device => ({
    ...device,
    resources: device.resources.map(resource => {
      // Старые копии START могли остаться в неверном Resource.
      const connections = (resource.connections || []).filter(item =>
        !isSameStartConnection(model, item, normalizedConnection),
      );
      const isMappedResource =
        device.name === mapped.device.name &&
        resource.name === mapped.resource.name;

      return {
        ...resource,
        connections:
          operation === "add" && isMappedResource
            ? [...connections, normalizedConnection]
            : connections,
      };
    }),
  }));

  // Удаляем START из старого места хранения модели.
  const subAppConnections = (model.subAppNetwork.connections || []).filter(
    item => !isSameStartConnection(model, item, normalizedConnection),
  );

  return {
    ...model,
    devices,
    subAppNetwork: {
      ...model.subAppNetwork,
      connections: subAppConnections,
    },
  };
}

export function validateStartConnectionMappings(model: SysModel): void {
  const connections = [
    ...(model.subAppNetwork.connections || []),
    ...(model.devices || []).flatMap(device =>
      (device.resources || []).flatMap(resource => resource.connections || []),
    ),
  ];

  for (const connection of connections) {
    if (isStartConnection(connection)) {
      resolveMappedResource(model, connection.toBlock);
    }
  }
}
