import type { HostNetworkDraft, HostVolumeDraft } from './clientConfig.ts';

export const DEFAULT_HOST_VOLUME_PATH_PREFIX = '/opt/nomad-deck/nomad/volumes/';

export const HOST_VOLUME_CHECKBOX_LABELS = {
  readOnly: { zh: '只读', en: 'Read-only' },
  autoCreate: { zh: '自动创建', en: 'Auto-create' },
} as const;

export const LOOPBACK_HOST_NETWORK: HostNetworkDraft = {
  name: 'loopback',
  cidr: '127.0.0.1/32',
  interface: '',
  reserved_ports: '',
};

/** Creates a blank Host Volume draft entry ready for inline editing. */
export function createEmptyHostVolume(): HostVolumeDraft {
  return {
    name: '',
    path: DEFAULT_HOST_VOLUME_PATH_PREFIX,
    read_only: false,
    create: true,
    customPath: false,
  };
}

/** Updates a Host Volume draft's name and keeps default path in sync unless customized. */
export function updateHostVolumeName(item: HostVolumeDraft, nextName: string): HostVolumeDraft {
  const autoPath = nextName.trim()
    ? `${DEFAULT_HOST_VOLUME_PATH_PREFIX}${nextName.trim()}`
    : DEFAULT_HOST_VOLUME_PATH_PREFIX;
  return {
    ...item,
    name: nextName,
    path: item.customPath ? item.path : autoPath,
  };
}

/** Adds an index to the per-row editing set without duplicates. */
export function addEditingIndex(editing: readonly number[], index: number): number[] {
  return editing.includes(index) ? [...editing] : [...editing, index];
}

/** Toggles whether a row index is currently in edit mode. */
export function toggleEditingIndex(editing: readonly number[], index: number): number[] {
  return editing.includes(index) ? editing.filter((i) => i !== index) : [...editing, index];
}

/** Shifts editing row indices after deleting a row at `removedIndex`. */
export function removeEditingIndex(editing: readonly number[], removedIndex: number): number[] {
  return editing.filter((i) => i !== removedIndex).map((i) => (i > removedIndex ? i - 1 : i));
}

/** Reports whether a Host Networks list already includes a loopback or 127.0.0.1/32 entry. */
export function hasLoopbackHostNetwork(networks: readonly HostNetworkDraft[]): boolean {
  return networks.some(
    (n) => n.name.trim().toLowerCase() === 'loopback' || n.cidr.trim() === '127.0.0.1/32',
  );
}

/** Appends a loopback (127.0.0.1/32) Host Network preset if not already present. */
export function appendLoopbackHostNetwork(networks: readonly HostNetworkDraft[]): HostNetworkDraft[] {
  if (hasLoopbackHostNetwork(networks)) return [...networks];
  return [...networks, { ...LOOPBACK_HOST_NETWORK }];
}
